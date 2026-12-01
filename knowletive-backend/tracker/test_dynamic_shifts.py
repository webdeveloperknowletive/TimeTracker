from datetime import datetime, date, timedelta, timezone
from zoneinfo import ZoneInfo
from django.test import TestCase, Client
from rest_framework.authtoken.models import Token

from tracker.models import User, TimesheetEntry, TimeEvent, AuditLog
from tracker.storage_adapter import storage
from tracker.shift_utils import get_employee_shift_for_date, calculate_slot_out_from_in
from tracker.auto_closure_service import (
    IST_TZ,
    set_mock_ist_time,
    close_all_active_sessions_at_cutoff,
    is_tracking_action_allowed,
)
from tracker.views import calculate_day_metrics, calculate_monthly_attendance_summary


class DynamicPerEmployeeShiftTests(TestCase):
    def setUp(self):
        set_mock_ist_time(None)
        self.admin = User.objects.create_superuser(
            username='shift_admin',
            email='shift_admin@knowletive.com',
            password='AdminPassword123!',
            role='ADMIN',
        )
        self.admin_token = Token.objects.create(user=self.admin)
        self.admin_client = Client()
        self.admin_client.defaults['HTTP_AUTHORIZATION'] = f'Token {self.admin_token.key}'

        # Employee 1: Morning shift 08:00 AM - 05:00 PM IST (5m grace)
        self.emp_morning = User.objects.create_user(
            username='emp_morning',
            email='morning@knowletive.com',
            password='Password123!',
            role='EMPLOYEE',
            first_name='Morning',
            last_name='Worker',
            employee_id='EMP_MORN_01',
            slot_in_time='08:00',
            slot_out_time='17:00',
            grace_minutes=5,
        )
        self.emp_morning_token = Token.objects.create(user=self.emp_morning)
        self.morning_client = Client()
        self.morning_client.defaults['HTTP_AUTHORIZATION'] = f'Token {self.emp_morning_token.key}'

        # Employee 2: No custom shift -> system default fallback 10:00 AM - 07:00 PM IST, 5m grace
        self.emp_default = User.objects.create_user(
            username='emp_default',
            email='default@knowletive.com',
            password='Password123!',
            role='EMPLOYEE',
            first_name='Default',
            last_name='Worker',
            employee_id='EMP_DEF_01',
        )
        self.emp_default_token = Token.objects.create(user=self.emp_default)
        self.default_client = Client()
        self.default_client.defaults['HTTP_AUTHORIZATION'] = f'Token {self.emp_default_token.key}'

    def tearDown(self):
        set_mock_ist_time(None)

    def test_morning_shift_8am_to_5pm_with_1h_break_auto_cutoff_at_5pm(self):
        """
        Employee assigned 08:00 AM - 05:00 PM clocks in at 08:00 AM, takes 1h break (12:00 PM - 01:00 PM),
        and stays active until 05:00 PM:
        - Auto-cutoff fires at 05:00 PM IST (not 07:00 PM or 07:30 PM)
        - total_work_seconds == 28800 (8h)
        - total_break_seconds == 3600 (1h)
        - full_day_completed == True
        """
        t_start = datetime(2026, 11, 10, 8, 0, 0, tzinfo=IST_TZ)
        t_break_start = datetime(2026, 11, 10, 12, 0, 0, tzinfo=IST_TZ)
        t_resume = datetime(2026, 11, 10, 13, 0, 0, tzinfo=IST_TZ)
        t_cutoff = datetime(2026, 11, 10, 17, 0, 0, tzinfo=IST_TZ)
        t_check = datetime(2026, 11, 10, 17, 15, 0, tzinfo=IST_TZ)  # 5:15 PM IST

        set_mock_ist_time(t_start)
        res = self.morning_client.post('/api/tracker/action/', {'action': 'START_WORK'}, content_type='application/json')
        self.assertEqual(res.status_code, 200)

        set_mock_ist_time(t_break_start)
        self.morning_client.post('/api/tracker/action/', {'action': 'START_BREAK'}, content_type='application/json')

        set_mock_ist_time(t_resume)
        self.morning_client.post('/api/tracker/action/', {'action': 'RESUME_WORK'}, content_type='application/json')

        # Before 5:00 PM (4:59 PM), session is still active
        set_mock_ist_time(datetime(2026, 11, 10, 16, 59, 0, tzinfo=IST_TZ))
        res_before = self.morning_client.get('/api/tracker/status/').json()
        self.assertEqual(res_before['status'], 'Working')
        self.assertEqual(res_before['shift_in_time'], '08:00')
        self.assertEqual(res_before['shift_out_time'], '17:00')
        self.assertEqual(res_before['required_work_seconds'], 28800)

        # At 5:15 PM (past 5:00 PM cutoff, before 7:00 PM / 7:30 PM), auto-cutoff closes at exact 5:00 PM
        set_mock_ist_time(t_check)
        status_after = self.morning_client.get('/api/tracker/status/').json()
        self.assertEqual(status_after['status'], 'Ended')
        self.assertEqual(status_after['end_time'], t_cutoff.astimezone(timezone.utc).isoformat().replace('+00:00', 'Z'))
        self.assertEqual(status_after['total_work_seconds'], 28800)
        self.assertEqual(status_after['total_break_seconds'], 3600)
        self.assertTrue(status_after['full_day_completed'])
        self.assertEqual(status_after['remaining_work_seconds'], 0)

        # New tracking is rejected at 5:15 PM for morning employee
        allowed, _, code = is_tracking_action_allowed(self.emp_morning, now_ist=t_check)
        self.assertFalse(allowed)
        self.assertIn(code, ['WORKDAY_CUTOFF', 'WORKDAY_ENDED'])

        # Meanwhile default-shift (10:00-19:00) employee is still allowed at 5:15 PM
        allowed_def, _, _ = is_tracking_action_allowed(self.emp_default, now_ist=t_check)
        self.assertTrue(allowed_def)

    def test_default_shift_excess_break_excludes_breaks_and_fails_8h(self):
        """
        Employee on default 10:00 AM - 07:00 PM shift who takes a 1h 30m break logs only 7h 30m
        of dedicated work by 07:00 PM -> full_day_completed == False, half day in team overview.
        """
        t_start = datetime(2026, 11, 11, 10, 0, 0, tzinfo=IST_TZ)
        t_break = datetime(2026, 11, 11, 13, 0, 0, tzinfo=IST_TZ)
        t_resume = datetime(2026, 11, 11, 14, 30, 0, tzinfo=IST_TZ)  # 1h 30m break
        t_after_cutoff = datetime(2026, 11, 11, 19, 10, 0, tzinfo=IST_TZ)

        storage.record_event(self.emp_default.id, 'START_WORK', timestamp=t_start)
        storage.record_event(self.emp_default.id, 'START_BREAK', timestamp=t_break)
        storage.record_event(self.emp_default.id, 'RESUME_WORK', timestamp=t_resume)

        set_mock_ist_time(t_after_cutoff)
        data = self.default_client.get('/api/tracker/status/').json()
        self.assertEqual(data['status'], 'Ended')
        self.assertEqual(data['total_work_seconds'], 27000)   # 7h 30m
        self.assertEqual(data['total_break_seconds'], 5400)   # 1h 30m
        self.assertFalse(data['full_day_completed'])
        self.assertEqual(data['remaining_work_seconds'], 1800)

        overview = self.admin_client.get(
            f'/api/admin/team-overview/?period=specific_date&date=2026-11-11&employee_id={self.emp_default.id}'
        ).json()
        emp_row = overview['employee_activity'][0]
        self.assertEqual(emp_row['eight_hour_days_count'], 0)
        self.assertEqual(emp_row['half_days_count'], 1)

    def test_historical_snapshot_preserved_when_admin_changes_shift(self):
        """
        Verify past dates keep the shift snapshot active when START_WORK occurred,
        even after admin changes the user's shift via PATCH /api/admin/users/<id>/ (with +9h auto out time).
        """
        day1 = date(2026, 11, 12)
        day2 = date(2026, 11, 13)

        # On Day 1: emp_default has 10:00 - 19:00 (5m grace). Clocks in at 10:03 AM -> On Time!
        d1_in = datetime(2026, 11, 12, 10, 3, 0, tzinfo=IST_TZ)
        d1_out = datetime(2026, 11, 12, 19, 0, 0, tzinfo=IST_TZ)
        storage.record_event(self.emp_default.id, 'START_WORK', timestamp=d1_in)
        storage.record_event(self.emp_default.id, 'END_WORK', timestamp=d1_out)

        snap = TimesheetEntry.objects.filter(user_id=self.emp_default.id, date=day1.isoformat()).first()
        self.assertIsNotNone(snap)
        self.assertEqual(snap.slot_in_time, '10:00')
        self.assertEqual(snap.slot_out_time, '19:00')
        self.assertEqual(snap.grace_minutes, 5)

        # Admin updates emp_default's shift to 08:00 (supplying only slot_in_time -> auto-computes 17:00)
        patch_res = self.admin_client.patch(
            f'/api/admin/users/{self.emp_default.id}/',
            {'slot_in_time': '08:00', 'grace_minutes': 5},
            content_type='application/json',
        )
        self.assertEqual(patch_res.status_code, 200)
        self.emp_default.refresh_from_db()
        self.assertEqual(self.emp_default.slot_in_time, '08:00')
        self.assertEqual(self.emp_default.slot_out_time, '17:00')

        # Verify audit log captured shift change
        audit = AuditLog.objects.filter(action='ADMIN_SHIFT_UPDATED').order_by('-timestamp').first()
        self.assertIsNotNone(audit)
        self.assertEqual(audit.details['old_shift']['slot_in_time'], '')
        self.assertEqual(audit.details['new_shift']['slot_in_time'], '08:00')
        self.assertEqual(audit.details['new_shift']['slot_out_time'], '17:00')

        # On Day 2: clocks in at 08:10 AM -> Late under new 08:00 (5m grace) shift!
        d2_in = datetime(2026, 11, 13, 8, 10, 0, tzinfo=IST_TZ)
        d2_out = datetime(2026, 11, 13, 17, 0, 0, tzinfo=IST_TZ)
        storage.record_event(self.emp_default.id, 'START_WORK', timestamp=d2_in)
        storage.record_event(self.emp_default.id, 'END_WORK', timestamp=d2_out)

        summary = calculate_monthly_attendance_summary(self.emp_default, 2026, 11, now_utc=datetime(2026, 11, 14, 12, 0, tzinfo=timezone.utc))
        d1_row = next(d for d in summary['days'] if d['date'] == '2026-11-12')
        d2_row = next(d for d in summary['days'] if d['date'] == '2026-11-13')

        # Day 1 retained 10:00 - 19:00 snapshot -> 10:03 AM was ON TIME
        self.assertFalse(d1_row['is_late'])
        self.assertEqual(d1_row['slot_in_time'], '10:00')
        # Day 2 used 08:00 - 17:00 -> 08:10 AM was LATE
        self.assertTrue(d2_row['is_late'])
        self.assertEqual(d2_row['slot_in_time'], '08:00')

    def test_overnight_shift_midnight_rollover_and_auto_closure(self):
        """Overnight shift 21:00 - 06:00 stays open past midnight and auto-closes at 06:00 AM next day."""
        emp_night = User.objects.create_user(
            username='emp_night',
            email='night@knowletive.com',
            password='Password123!',
            role='EMPLOYEE',
            slot_in_time='21:00',
            slot_out_time='06:00',
            grace_minutes=5,
        )
        shift = get_employee_shift_for_date(emp_night, date(2026, 11, 15))
        self.assertTrue(shift.is_overnight)
        self.assertEqual(shift.slot_in_dt, datetime(2026, 11, 15, 21, 0, 0, tzinfo=IST_TZ))
        self.assertEqual(shift.slot_out_dt, datetime(2026, 11, 16, 6, 0, 0, tzinfo=IST_TZ))

        # Start at 9:00 PM Nov 15
        storage.record_event(emp_night.id, 'START_WORK', timestamp=datetime(2026, 11, 15, 21, 0, 0, tzinfo=IST_TZ))

        # At 2:00 AM Nov 16: still allowed, still working
        t_2am = datetime(2026, 11, 16, 2, 0, 0, tzinfo=IST_TZ)
        allowed, _, _ = is_tracking_action_allowed(emp_night, now_ist=t_2am)
        self.assertTrue(allowed)

        res_2am = close_all_active_sessions_at_cutoff(now_ist=t_2am)
        self.assertNotIn(emp_night.id, res_2am['closed_users'])

        # At 6:05 AM Nov 16: scheduler closes the Nov 15 shift at 6:00 AM Nov 16
        t_605am = datetime(2026, 11, 16, 6, 5, 0, tzinfo=IST_TZ)
        res_6am = close_all_active_sessions_at_cutoff(now_ist=t_605am)
        self.assertIn(emp_night.id, res_6am['closed_users'])

        end_ev = TimeEvent.objects.filter(user_id=emp_night.id, event_type='END_WORK').first()
        self.assertIsNotNone(end_ev)
        self.assertEqual(
            end_ev.timestamp,
            datetime(2026, 11, 16, 6, 0, 0, tzinfo=IST_TZ).astimezone(timezone.utc).isoformat().replace('+00:00', 'Z'),
        )
