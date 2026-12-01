import io
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, date, timedelta, timezone
from django.core.management import call_command
from django.db import connections
from django.test import TestCase, TransactionTestCase, Client
from rest_framework.authtoken.models import Token

from tracker.models import User, TimesheetEntry, TimeEvent, AuditLog, Project, ProjectTask, WorkSession, TaskLog
from tracker.storage_adapter import storage
from tracker.shift_utils import get_employee_shift_for_date
from tracker.auto_closure_service import (
    IST_TZ,
    set_mock_ist_time,
    close_single_user_at_cutoff,
    close_all_active_sessions_at_cutoff,
    enforce_user_workday_cutoff,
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

        # 1. Employee with 08:00 AM - 05:00 PM shift (5m grace)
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
        self.morning_client = Client()
        self.morning_client.defaults['HTTP_AUTHORIZATION'] = f'Token {Token.objects.create(user=self.emp_morning).key}'

        # 2. Employee without assigned shift (default 10:00 AM - 07:00 PM, 5m grace)
        self.emp_default = User.objects.create_user(
            username='emp_default',
            email='default@knowletive.com',
            password='Password123!',
            role='EMPLOYEE',
            first_name='Default',
            last_name='Worker',
            employee_id='EMP_DEF_01',
        )
        self.default_client = Client()
        self.default_client.defaults['HTTP_AUTHORIZATION'] = f'Token {Token.objects.create(user=self.emp_default).key}'

        # 3. Employee with 10:30 AM - 07:30 PM shift (15m grace)
        self.emp_1030 = User.objects.create_user(
            username='emp_1030',
            email='ten30@knowletive.com',
            password='Password123!',
            role='EMPLOYEE',
            first_name='TenThirty',
            last_name='Worker',
            employee_id='EMP_1030_01',
            slot_in_time='10:30',
            slot_out_time='19:30',
            grace_minutes=15,
        )

        # 4. Employee with 11:00 AM - 08:00 PM shift (0m grace)
        self.emp_1100 = User.objects.create_user(
            username='emp_1100',
            email='eleven@knowletive.com',
            password='Password123!',
            role='EMPLOYEE',
            first_name='Eleven',
            last_name='Worker',
            employee_id='EMP_1100_01',
            slot_in_time='11:00',
            slot_out_time='20:00',
            grace_minutes=0,
        )

    def tearDown(self):
        set_mock_ist_time(None)

    def test_status_api_contract_and_morning_8am_shift_auto_cutoff(self):
        """
        Tests 08 AM shift, 1h break exclusion, exactly 8h (28800s) work,
        automatic cutoff at 05:00 PM IST, and exact /api/tracker/status/ fields.
        """
        t_start = datetime(2026, 11, 10, 8, 0, 0, tzinfo=IST_TZ)
        t_break_start = datetime(2026, 11, 10, 12, 0, 0, tzinfo=IST_TZ)
        t_resume = datetime(2026, 11, 10, 13, 0, 0, tzinfo=IST_TZ)
        t_cutoff = datetime(2026, 11, 10, 17, 0, 0, tzinfo=IST_TZ)
        t_check = datetime(2026, 11, 10, 17, 15, 0, tzinfo=IST_TZ)

        set_mock_ist_time(t_start)
        self.assertEqual(
            self.morning_client.post('/api/tracker/action/', {'action': 'START_WORK'}, content_type='application/json').status_code,
            200,
        )
        set_mock_ist_time(t_break_start)
        self.morning_client.post('/api/tracker/action/', {'action': 'START_BREAK'}, content_type='application/json')
        set_mock_ist_time(t_resume)
        self.morning_client.post('/api/tracker/action/', {'action': 'RESUME_WORK'}, content_type='application/json')

        # Before 5 PM cutoff: active and returns all contract fields
        set_mock_ist_time(datetime(2026, 11, 10, 16, 59, 0, tzinfo=IST_TZ))
        res_before = self.morning_client.get('/api/tracker/status/').json()
        for key in [
            'shift_start_ist', 'shift_end_ist', 'grace_minutes',
            'required_work_seconds', 'total_work_seconds', 'total_break_seconds',
            'current_attendance_status', 'current_task_status', 'remaining_work_seconds',
        ]:
            self.assertIn(key, res_before)
        self.assertEqual(res_before['current_attendance_status'], 'Working')
        self.assertEqual(res_before['required_work_seconds'], 28800)
        self.assertEqual(res_before['grace_minutes'], 5)

        # Past 5 PM cutoff: auto-closes at exact 5:00 PM IST (repeated cutoff safe)
        set_mock_ist_time(t_check)
        res_after = self.morning_client.get('/api/tracker/status/').json()
        self.assertEqual(res_after['current_attendance_status'], 'Ended')
        self.assertEqual(res_after['end_time'], t_cutoff.astimezone(timezone.utc).isoformat().replace('+00:00', 'Z'))
        self.assertEqual(res_after['total_work_seconds'], 28800)
        self.assertEqual(res_after['total_break_seconds'], 3600)
        self.assertTrue(res_after['full_day_completed'])
        self.assertEqual(res_after['remaining_work_seconds'], 0)

        # Repeated cutoff execution must be idempotent (no duplicate END_WORK)
        close_single_user_at_cutoff(self.emp_morning.id, date(2026, 11, 10), source='scheduler')
        self.assertEqual(TimeEvent.objects.filter(user_id=self.emp_morning.id, event_type='END_WORK').count(), 1)

    def test_10am_1030am_11am_shifts_and_grace_periods(self):
        """Tests 10 AM, 10:30 AM (15m grace), 11 AM (0m grace), and default unconfigured shifts."""
        d = date(2026, 11, 14)

        # Default user -> 10:00 - 19:00, 5m grace. Clock-in 10:06 AM -> Late
        storage.record_event(self.emp_default.id, 'START_WORK', timestamp=datetime(2026, 11, 14, 10, 6, 0, tzinfo=IST_TZ))
        storage.record_event(self.emp_default.id, 'END_WORK', timestamp=datetime(2026, 11, 14, 19, 0, 0, tzinfo=IST_TZ))

        # 10:30 AM user -> 15m grace (cutoff 10:45 AM). Clock-in 10:44 AM -> On Time
        storage.record_event(self.emp_1030.id, 'START_WORK', timestamp=datetime(2026, 11, 14, 10, 44, 0, tzinfo=IST_TZ))
        storage.record_event(self.emp_1030.id, 'END_WORK', timestamp=datetime(2026, 11, 14, 19, 30, 0, tzinfo=IST_TZ))

        # 11:00 AM user -> 0m grace (cutoff 11:00 AM). Clock-in 11:00:01 AM -> Late
        storage.record_event(self.emp_1100.id, 'START_WORK', timestamp=datetime(2026, 11, 14, 11, 0, 1, tzinfo=IST_TZ))
        storage.record_event(self.emp_1100.id, 'END_WORK', timestamp=datetime(2026, 11, 14, 20, 0, 0, tzinfo=IST_TZ))

        s_def = calculate_monthly_attendance_summary(self.emp_default, 2026, 11)
        s_1030 = calculate_monthly_attendance_summary(self.emp_1030, 2026, 11)
        s_1100 = calculate_monthly_attendance_summary(self.emp_1100, 2026, 11)

        self.assertTrue(next(x for x in s_def['days'] if x['date'] == d.isoformat())['is_late'])
        self.assertFalse(next(x for x in s_1030['days'] if x['date'] == d.isoformat())['is_late'])
        self.assertTrue(next(x for x in s_1100['days'] if x['date'] == d.isoformat())['is_late'])

    def test_excess_break_and_less_than_8h_dedicated_work(self):
        """Employee with 1h 30m break logs 7h 30m dedicated work -> full_day_completed False, Half Day."""
        storage.record_event(self.emp_default.id, 'START_WORK', timestamp=datetime(2026, 11, 11, 10, 0, 0, tzinfo=IST_TZ))
        storage.record_event(self.emp_default.id, 'START_BREAK', timestamp=datetime(2026, 11, 11, 13, 0, 0, tzinfo=IST_TZ))
        storage.record_event(self.emp_default.id, 'RESUME_WORK', timestamp=datetime(2026, 11, 11, 14, 30, 0, tzinfo=IST_TZ))

        set_mock_ist_time(datetime(2026, 11, 11, 19, 10, 0, tzinfo=IST_TZ))
        data = self.default_client.get('/api/tracker/status/').json()
        self.assertEqual(data['total_work_seconds'], 27000)
        self.assertEqual(data['total_break_seconds'], 5400)
        self.assertFalse(data['full_day_completed'])

        overview = self.admin_client.get(
            f'/api/admin/team-overview/?period=specific_date&date=2026-11-11&employee_id={self.emp_default.id}'
        ).json()
        row = overview['employee_activity'][0]
        self.assertEqual(row['eight_hour_days_count'], 0)
        self.assertEqual(row['half_days_count'], 1)

    def test_invalid_and_duplicate_sequences_handled_safely(self):
        """Duplicate START_WORK / START_BREAK or out-of-order events never invent durations."""
        events = [
            {'event_type': 'START_BREAK', 'timestamp': datetime(2026, 11, 20, 9, 0, 0, tzinfo=IST_TZ).isoformat()},
            {'event_type': 'START_WORK', 'timestamp': datetime(2026, 11, 20, 10, 0, 0, tzinfo=IST_TZ).isoformat()},
            {'event_type': 'START_WORK', 'timestamp': datetime(2026, 11, 20, 10, 5, 0, tzinfo=IST_TZ).isoformat()},
            {'event_type': 'START_BREAK', 'timestamp': datetime(2026, 11, 20, 14, 0, 0, tzinfo=IST_TZ).isoformat()},
            {'event_type': 'START_BREAK', 'timestamp': datetime(2026, 11, 20, 14, 15, 0, tzinfo=IST_TZ).isoformat()},
            {'event_type': 'RESUME_WORK', 'timestamp': datetime(2026, 11, 20, 15, 0, 0, tzinfo=IST_TZ).isoformat()},
            {'event_type': 'END_WORK', 'timestamp': datetime(2026, 11, 20, 19, 0, 0, tzinfo=IST_TZ).isoformat()},
            {'event_type': 'END_WORK', 'timestamp': datetime(2026, 11, 20, 19, 30, 0, tzinfo=IST_TZ).isoformat()},
        ]
        m = calculate_day_metrics(events, user=self.emp_default, target_date=date(2026, 11, 20))
        self.assertEqual(m['total_work_seconds'], 8 * 3600)
        self.assertEqual(m['total_break_seconds'], 1 * 3600)

    def test_historical_snapshot_and_shift_modification_isolation(self):
        """Past snapshot preserved after Admin modifies shift; other employees unaffected."""
        d1_in = datetime(2026, 11, 12, 10, 3, 0, tzinfo=IST_TZ)
        d1_out = datetime(2026, 11, 12, 19, 0, 0, tzinfo=IST_TZ)
        storage.record_event(self.emp_default.id, 'START_WORK', timestamp=d1_in)
        storage.record_event(self.emp_default.id, 'END_WORK', timestamp=d1_out)

        patch_res = self.admin_client.patch(
            f'/api/admin/users/{self.emp_default.id}/',
            {'slot_in_time': '08:00', 'grace_minutes': 5},
            content_type='application/json',
        )
        self.assertEqual(patch_res.status_code, 200)
        self.emp_default.refresh_from_db()
        self.assertEqual(self.emp_default.slot_out_time, '17:00')

        # Other employee untouched
        self.emp_1030.refresh_from_db()
        self.assertEqual(self.emp_1030.slot_in_time, '10:30')

        # Day 2 uses new 08:00 shift
        storage.record_event(self.emp_default.id, 'START_WORK', timestamp=datetime(2026, 11, 13, 8, 10, 0, tzinfo=IST_TZ))
        storage.record_event(self.emp_default.id, 'END_WORK', timestamp=datetime(2026, 11, 13, 17, 0, 0, tzinfo=IST_TZ))

        summary = calculate_monthly_attendance_summary(self.emp_default, 2026, 11)
        d1_row = next(d for d in summary['days'] if d['date'] == '2026-11-12')
        d2_row = next(d for d in summary['days'] if d['date'] == '2026-11-13')
        self.assertFalse(d1_row['is_late'])
        self.assertTrue(d2_row['is_late'])

    def test_recalculate_attendance_history_dry_run_legacy_cutoff_and_live_protection(self):
        """
        Tests management command `recalculate_attendance_history`:
        - Dry-run writes zero DB records or AuditLogs
        - Legacy 7:30 PM auto-cutoff:
          * Example A (08 AM - 05 PM) corrected to 05:00 PM + TaskLog/WorkSession adjusted
          * Example B (11 AM - 08 PM) keeps 07:30 PM (never extended)
          * Example C (10 AM - 07 PM) corrected to 07:00 PM
          * Manual employee END_WORK at 7:30 PM NEVER modified
        - Live session within shift preserved & snapshot updated
        - Creates missing TimesheetEntry snapshots & logs SHIFT_LOGIC_RECALCULATION audit
        """
        past_date = date(2026, 11, 5)
        legacy_730_utc = datetime(2026, 11, 5, 19, 30, 0, tzinfo=IST_TZ).astimezone(timezone.utc)
        legacy_730_str = legacy_730_utc.isoformat().replace('+00:00', 'Z')

        # Example A: 08 AM - 05 PM employee with legacy 7:30 PM system cutoff + task log
        proj = Project.objects.create(name='Legacy Cleanup', status='IN_PROGRESS')
        ptask = ProjectTask.objects.create(project=proj, title='Task A', assigned_to=self.emp_morning, status='IN_PROGRESS', total_duration_seconds=41400)
        d_morn_start = datetime(2026, 11, 5, 8, 0, 0, tzinfo=IST_TZ).astimezone(timezone.utc)
        d_morn_start_str = d_morn_start.isoformat().replace('+00:00', 'Z')
        TimeEvent.objects.create(event_id='ev_a_in', user_id=self.emp_morning.id, event_type='START_WORK', timestamp=d_morn_start_str, source='web')
        TimeEvent.objects.create(event_id='ev_a_out', user_id=self.emp_morning.id, event_type='END_WORK', timestamp=legacy_730_str, source='auto_cutoff')
        TaskLog.objects.create(
            task_id='tl_a', user_id=self.emp_morning.id, date=past_date.isoformat(),
            project_name='Legacy Cleanup', task_name='Task A', status='ENDED',
            start_time=d_morn_start_str, end_time=legacy_730_str, duration_seconds=41400,
            work_segments=[{'start_time': d_morn_start_str, 'end_time': legacy_730_str, 'duration_seconds': 41400}],
        )
        WorkSession.objects.create(
            task=ptask, user=self.emp_morning, date=past_date.isoformat(), status='ENDED',
            start_time=d_morn_start_str, end_time=legacy_730_str, duration_seconds=41400, task_log_id='tl_a',
            work_segments=[{'start_time': d_morn_start_str, 'end_time': legacy_730_str, 'duration_seconds': 41400}],
        )

        # Example B: 11 AM - 08 PM employee with legacy 7:30 PM system cutoff -> MUST STAY 7:30 PM
        d_11_start = datetime(2026, 11, 5, 11, 0, 0, tzinfo=IST_TZ).astimezone(timezone.utc).isoformat().replace('+00:00', 'Z')
        TimeEvent.objects.create(event_id='ev_b_in', user_id=self.emp_1100.id, event_type='START_WORK', timestamp=d_11_start, source='web')
        TimeEvent.objects.create(event_id='ev_b_out', user_id=self.emp_1100.id, event_type='END_WORK', timestamp=legacy_730_str, source='scheduler')

        # Example C: 10 AM - 07 PM employee with legacy 7:30 PM system cutoff -> corrected to 7:00 PM
        d_def_start = datetime(2026, 11, 5, 10, 0, 0, tzinfo=IST_TZ).astimezone(timezone.utc).isoformat().replace('+00:00', 'Z')
        TimeEvent.objects.create(event_id='ev_c_in', user_id=self.emp_default.id, event_type='START_WORK', timestamp=d_def_start, source='web')
        TimeEvent.objects.create(event_id='ev_c_out', user_id=self.emp_default.id, event_type='END_WORK', timestamp=legacy_730_str, source='auto_cutoff')

        # Example D: Manual employee END_WORK at 7:30 PM on 08 AM shift -> MUST NEVER BE MODIFIED
        past_manual_date = date(2026, 11, 6)
        manual_730_str = datetime(2026, 11, 6, 19, 30, 0, tzinfo=IST_TZ).astimezone(timezone.utc).isoformat().replace('+00:00', 'Z')
        TimeEvent.objects.create(event_id='ev_d_in', user_id=self.emp_morning.id, event_type='START_WORK', timestamp=datetime(2026, 11, 6, 8, 0, 0, tzinfo=IST_TZ).astimezone(timezone.utc).isoformat().replace('+00:00', 'Z'), source='web')
        TimeEvent.objects.create(event_id='ev_d_out', user_id=self.emp_morning.id, event_type='END_WORK', timestamp=manual_730_str, source='web')

        # Live active session today (within shift: 12:00 PM IST on 10 AM - 7 PM employee)
        today_live_ist = datetime(2026, 11, 18, 12, 0, 0, tzinfo=IST_TZ)
        set_mock_ist_time(today_live_ist)
        TimeEvent.objects.create(
            event_id='ev_live_in', user_id=self.emp_default.id, event_type='START_WORK',
            timestamp=datetime(2026, 11, 18, 10, 0, 0, tzinfo=IST_TZ).astimezone(timezone.utc).isoformat().replace('+00:00', 'Z'),
            source='web',
        )

        # 1. Dry-run must make ZERO DB writes
        out_dry = io.StringIO()
        call_command('recalculate_attendance_history', '--dry-run', stdout=out_dry)
        dry_text = out_dry.getvalue()
        self.assertIn('DRY-RUN', dry_text)
        self.assertEqual(TimeEvent.objects.get(event_id='ev_a_out').timestamp, legacy_730_str)
        self.assertEqual(TimesheetEntry.objects.count(), 0)
        self.assertFalse(AuditLog.objects.filter(action='SHIFT_LOGIC_RECALCULATION').exists())

        # 2. Live execution
        out_live = io.StringIO()
        call_command('recalculate_attendance_history', stdout=out_live)

        # Verify Example A corrected to 05:00 PM + TaskLog/WorkSession adjusted (9h = 32400s)
        expected_5pm = datetime(2026, 11, 5, 17, 0, 0, tzinfo=IST_TZ).astimezone(timezone.utc).isoformat().replace('+00:00', 'Z')
        self.assertEqual(TimeEvent.objects.get(event_id='ev_a_out').timestamp, expected_5pm)
        self.assertEqual(TaskLog.objects.get(task_id='tl_a').duration_seconds, 32400)
        self.assertEqual(WorkSession.objects.get(task_log_id='tl_a').duration_seconds, 32400)

        # Verify Example B (11 AM - 08 PM) kept 07:30 PM
        self.assertEqual(TimeEvent.objects.get(event_id='ev_b_out').timestamp, legacy_730_str)

        # Verify Example C (10 AM - 07 PM) corrected to 07:00 PM
        expected_7pm = datetime(2026, 11, 5, 19, 0, 0, tzinfo=IST_TZ).astimezone(timezone.utc).isoformat().replace('+00:00', 'Z')
        self.assertEqual(TimeEvent.objects.get(event_id='ev_c_out').timestamp, expected_7pm)

        # Verify Example D (manual END_WORK) untouched
        self.assertEqual(TimeEvent.objects.get(event_id='ev_d_out').timestamp, manual_730_str)

        # Verify live session preserved (not closed) & TimesheetEntry snapshot created
        self.assertFalse(TimeEvent.objects.filter(user_id=self.emp_default.id, event_type='END_WORK', timestamp__startswith='2026-11-18').exists())
        live_entry = TimesheetEntry.objects.filter(user_id=self.emp_default.id, date='2026-11-18').first()
        self.assertIsNotNone(live_entry)
        self.assertEqual(live_entry.slot_in_time, '10:00')
        self.assertEqual(live_entry.slot_out_time, '19:00')

        # Verify raw START_WORK preserved
        self.assertEqual(TimeEvent.objects.get(event_id='ev_a_in').timestamp, d_morn_start_str)

        # Verify AuditLog created with SHIFT_LOGIC_RECALCULATION & original timestamps
        audit = AuditLog.objects.filter(action='SHIFT_LOGIC_RECALCULATION').first()
        self.assertIsNotNone(audit)
        self.assertEqual(len(audit.details['auto_cutoff_corrections']), 2)  # Example A and C

        # 3. Re-running must be idempotent (0 new creations/updates/corrections)
        out_rerun = io.StringIO()
        call_command('recalculate_attendance_history', stdout=out_rerun)
        latest_audit = AuditLog.objects.filter(action='SHIFT_LOGIC_RECALCULATION').order_by('-timestamp').first()
        self.assertEqual(latest_audit.details['records_created'], 0)
        self.assertEqual(latest_audit.details['records_updated'], 0)
        self.assertEqual(len(latest_audit.details['auto_cutoff_corrections']), 0)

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

        storage.record_event(emp_night.id, 'START_WORK', timestamp=datetime(2026, 11, 15, 21, 0, 0, tzinfo=IST_TZ))

        t_2am = datetime(2026, 11, 16, 2, 0, 0, tzinfo=IST_TZ)
        allowed, _, _ = is_tracking_action_allowed(emp_night, now_ist=t_2am)
        self.assertTrue(allowed)

        res_2am = close_all_active_sessions_at_cutoff(now_ist=t_2am)
        self.assertNotIn(emp_night.id, res_2am['closed_users'])

        t_605am = datetime(2026, 11, 16, 6, 5, 0, tzinfo=IST_TZ)
        res_6am = close_all_active_sessions_at_cutoff(now_ist=t_605am)
        self.assertIn(emp_night.id, res_6am['closed_users'])

        end_ev = TimeEvent.objects.filter(user_id=emp_night.id, event_type='END_WORK').first()
        self.assertIsNotNone(end_ev)
        self.assertEqual(
            end_ev.timestamp,
            datetime(2026, 11, 16, 6, 0, 0, tzinfo=IST_TZ).astimezone(timezone.utc).isoformat().replace('+00:00', 'Z'),
        )


class ConcurrentCutoffTests(TransactionTestCase):
    def tearDown(self):
        set_mock_ist_time(None)

    def test_concurrent_cutoff_enforcement_never_creates_duplicate_end_work(self):
        """Concurrent enforce_user_workday_cutoff calls result in a single END_WORK event."""
        emp = User.objects.create_user(
            username='emp_conc',
            email='conc@knowletive.com',
            password='Password123!',
            role='EMPLOYEE',
            slot_in_time='08:00',
            slot_out_time='17:00',
            grace_minutes=5,
        )
        storage.record_event(emp.id, 'START_WORK', timestamp=datetime(2026, 11, 21, 8, 0, 0, tzinfo=IST_TZ))
        cutoff_check = datetime(2026, 11, 21, 17, 5, 0, tzinfo=IST_TZ)

        def _run():
            try:
                enforce_user_workday_cutoff(emp.id, now_ist=cutoff_check)
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=4) as pool:
            futures = [pool.submit(_run) for _ in range(4)]
            for f in futures:
                f.result()

        self.assertEqual(TimeEvent.objects.filter(user_id=emp.id, event_type='END_WORK').count(), 1)
