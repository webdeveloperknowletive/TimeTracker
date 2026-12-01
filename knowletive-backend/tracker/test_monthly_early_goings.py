import uuid
from datetime import datetime, timedelta, timezone
from django.test import TestCase
from rest_framework.test import APIClient
from rest_framework.authtoken.models import Token
from tracker.models import User, TimeEvent, TimesheetEntry
from tracker.views import IST_TZ, calculate_monthly_attendance_summary


def create_event(user_id, event_type, timestamp_ist, source='web'):
    return TimeEvent.objects.create(
        event_id=f"EVT-{uuid.uuid4().hex[:10].upper()}",
        user_id=user_id,
        event_type=event_type,
        timestamp=timestamp_ist.astimezone(timezone.utc).isoformat(),
        source=source,
    )


class MonthlyEarlyGoingsTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.admin = User.objects.create_superuser(
            username='eg_admin',
            email='eg_admin@knowletive.test',
            password='AdminPassword123!',
            role='ADMIN',
        )
        self.token_admin = Token.objects.create(user=self.admin)

        self.emp_10_19 = User.objects.create_user(
            username='emp_10_19',
            email='emp1019@knowletive.test',
            password='Password123!',
            role='EMPLOYEE',
            first_name='Aarav',
            last_name='Sharma',
            employee_id='EMP_EG_01',
            slot_in_time='10:00',
            slot_out_time='19:00',
            grace_minutes=5,
        )
        self.emp_14_23 = User.objects.create_user(
            username='emp_14_23',
            email='emp1423@knowletive.test',
            password='Password123!',
            role='EMPLOYEE',
            first_name='Bhavna',
            last_name='Verma',
            employee_id='EMP_EG_02',
            slot_in_time='14:00',
            slot_out_time='23:00',
            grace_minutes=5,
        )
        self.emp_08_17 = User.objects.create_user(
            username='emp_08_17',
            email='emp0817@knowletive.test',
            password='Password123!',
            role='EMPLOYEE',
            first_name='Chetan',
            last_name='Patel',
            employee_id='EMP_EG_03',
            slot_in_time='08:00',
            slot_out_time='17:00',
            grace_minutes=5,
        )
        self.emp_night = User.objects.create_user(
            username='emp_night',
            email='empnight@knowletive.test',
            password='Password123!',
            role='EMPLOYEE',
            first_name='Deepak',
            last_name='Nair',
            employee_id='EMP_EG_04',
            slot_in_time='21:00',
            slot_out_time='06:00',
            grace_minutes=5,
        )

    def test_10_to_7_early_exact_and_overtime_clockouts(self):
        """
        Scenarios 1-3:
        - Shift 10:00 AM - 7:00 PM, clock-out 5:00 PM -> Early Going (1)
        - Shift 10:00 AM - 7:00 PM, clock-out 7:00 PM -> Not early (0)
        - Shift 10:00 AM - 7:00 PM, clock-out 7:30 PM -> Not early (0)
        """
        year, month = 2026, 10
        now_utc = datetime(year, month, 25, 12, 0, tzinfo=IST_TZ).astimezone(timezone.utc)

        # Day 1: out at 5:00 PM (2h early)
        create_event(self.emp_10_19.id, 'START_WORK', datetime(year, month, 1, 10, 0, tzinfo=IST_TZ))
        create_event(self.emp_10_19.id, 'END_WORK', datetime(year, month, 1, 17, 0, tzinfo=IST_TZ), source='web')

        # Day 2: out at 7:00 PM exact
        create_event(self.emp_10_19.id, 'START_WORK', datetime(year, month, 2, 10, 0, tzinfo=IST_TZ))
        create_event(self.emp_10_19.id, 'END_WORK', datetime(year, month, 2, 19, 0, tzinfo=IST_TZ), source='web')

        # Day 3: out at 7:30 PM
        create_event(self.emp_10_19.id, 'START_WORK', datetime(year, month, 3, 10, 0, tzinfo=IST_TZ))
        create_event(self.emp_10_19.id, 'END_WORK', datetime(year, month, 3, 19, 30, tzinfo=IST_TZ), source='web')

        summary = calculate_monthly_attendance_summary(self.emp_10_19, year, month, now_utc=now_utc)
        self.assertEqual(summary['early_goings_count'], 1)

        d1 = next(d for d in summary['days'] if d['date'] == '2026-10-01')
        d2 = next(d for d in summary['days'] if d['date'] == '2026-10-02')
        d3 = next(d for d in summary['days'] if d['date'] == '2026-10-03')

        self.assertTrue(d1['is_early_going'])
        self.assertEqual(d1['early_going_minutes'], 120)
        self.assertEqual(d1['early_going_duration_formatted'], '2h 00m')
        self.assertEqual(d1['expected_shift_end'], '07:00 PM')
        self.assertEqual(d1['clock_out_source'], 'web')
        self.assertEqual(d1['clock_out_source_label'], 'Employee Clock-Out (Early)')

        self.assertFalse(d2['is_early_going'])
        self.assertEqual(d2['early_going_minutes'], 0)
        self.assertFalse(d3['is_early_going'])
        self.assertEqual(d3['early_going_minutes'], 0)

    def test_late_afternoon_and_early_morning_individual_shifts(self):
        """
        Scenarios 4-5 + per-date TimesheetEntry snapshot:
        - Shift 2:00 PM - 11:00 PM, clock-out 10:00 PM -> Early Going (1, 60m)
        - Shift 8:00 AM - 5:00 PM, clock-out 4:00 PM -> Early Going (1, 60m)
        """
        year, month = 2026, 10
        now_utc = datetime(year, month, 25, 12, 0, tzinfo=IST_TZ).astimezone(timezone.utc)

        # 2 PM - 11 PM shift, out 10 PM
        create_event(self.emp_14_23.id, 'START_WORK', datetime(year, month, 5, 14, 0, tzinfo=IST_TZ))
        create_event(self.emp_14_23.id, 'END_WORK', datetime(year, month, 5, 22, 0, tzinfo=IST_TZ))

        # 8 AM - 5 PM shift, out 4 PM
        create_event(self.emp_08_17.id, 'START_WORK', datetime(year, month, 5, 8, 0, tzinfo=IST_TZ))
        create_event(self.emp_08_17.id, 'END_WORK', datetime(year, month, 5, 16, 0, tzinfo=IST_TZ))

        # Historical per-date TimesheetEntry override (employee had 09:00-18:00 on Oct 6, left at 17:30)
        TimesheetEntry.objects.create(
            user_id=self.emp_08_17.id,
            date='2026-10-06',
            slot_in_time='09:00',
            slot_out_time='18:00',
            grace_minutes=5,
        )
        create_event(self.emp_08_17.id, 'START_WORK', datetime(year, month, 6, 9, 0, tzinfo=IST_TZ))
        create_event(self.emp_08_17.id, 'END_WORK', datetime(year, month, 6, 17, 30, tzinfo=IST_TZ))

        sum_14_23 = calculate_monthly_attendance_summary(self.emp_14_23, year, month, now_utc=now_utc)
        sum_08_17 = calculate_monthly_attendance_summary(self.emp_08_17, year, month, now_utc=now_utc)

        self.assertEqual(sum_14_23['early_goings_count'], 1)
        d5_14 = next(d for d in sum_14_23['days'] if d['date'] == '2026-10-05')
        self.assertTrue(d5_14['is_early_going'])
        self.assertEqual(d5_14['early_going_minutes'], 60)
        self.assertEqual(d5_14['expected_shift_end'], '11:00 PM')

        self.assertEqual(sum_08_17['early_goings_count'], 2)
        d5_08 = next(d for d in sum_08_17['days'] if d['date'] == '2026-10-05')
        self.assertTrue(d5_08['is_early_going'])
        self.assertEqual(d5_08['early_going_minutes'], 60)
        self.assertEqual(d5_08['expected_shift_end'], '05:00 PM')

        d6_08 = next(d for d in sum_08_17['days'] if d['date'] == '2026-10-06')
        self.assertTrue(d6_08['is_early_going'])
        self.assertEqual(d6_08['early_going_minutes'], 30)
        self.assertEqual(d6_08['expected_shift_end'], '06:00 PM')

    def test_still_working_and_missing_clockout_not_counted(self):
        """
        Scenarios 6-7:
        - Still working today (no END_WORK) -> Not early (0)
        - Past date with START_WORK and missing END_WORK -> Not early (0), flagged for manual review
        - Absent day with no events -> Not early (0)
        """
        year, month = 2026, 10
        # Past day Oct 7: clocked in, never clocked out
        create_event(self.emp_10_19.id, 'START_WORK', datetime(year, month, 7, 10, 0, tzinfo=IST_TZ))
        # Today Oct 10 at 3:00 PM IST: clocked in and still working
        now_utc = datetime(year, month, 10, 15, 0, tzinfo=IST_TZ).astimezone(timezone.utc)
        create_event(self.emp_10_19.id, 'START_WORK', datetime(year, month, 10, 10, 0, tzinfo=IST_TZ))

        summary = calculate_monthly_attendance_summary(self.emp_10_19, year, month, now_utc=now_utc)
        self.assertEqual(summary['early_goings_count'], 0)

        d7 = next(d for d in summary['days'] if d['date'] == '2026-10-07')
        self.assertFalse(d7['is_early_going'])
        self.assertTrue(d7['needs_manual_review'])

        d8 = next(d for d in summary['days'] if d['date'] == '2026-10-08')
        self.assertFalse(d8['is_early_going'])
        self.assertFalse(d8['has_record'])

        d10 = next(d for d in summary['days'] if d['date'] == '2026-10-10')
        self.assertFalse(d10['is_early_going'])
        self.assertEqual(d10['final_clock_out'], 'Working')
        self.assertFalse(d10['needs_manual_review'])

    def test_system_auto_cutoff_excluded_from_early_goings(self):
        """
        Scenario 8:
        - System auto-cutoff END_WORK ('auto_cutoff', 'scheduler', 'past_cutoff_sync')
          must NEVER be counted as employee-initiated early going.
        """
        year, month = 2026, 10
        now_utc = datetime(year, month, 25, 12, 0, tzinfo=IST_TZ).astimezone(timezone.utc)

        for idx, src in enumerate(['auto_cutoff', 'scheduler', 'past_cutoff_sync'], start=11):
            create_event(self.emp_10_19.id, 'START_WORK', datetime(year, month, idx, 10, 0, tzinfo=IST_TZ))
            # Even if timestamp were earlier than 19:00, system cutoff source is excluded
            create_event(self.emp_10_19.id, 'END_WORK', datetime(year, month, idx, 18, 55, tzinfo=IST_TZ), source=src)

        summary = calculate_monthly_attendance_summary(self.emp_10_19, year, month, now_utc=now_utc)
        self.assertEqual(summary['early_goings_count'], 0)
        for day_num in (11, 12, 13):
            row = next(d for d in summary['days'] if d['date'] == f'2026-10-{day_num}')
            self.assertFalse(row['is_early_going'])
            self.assertEqual(row['clock_out_source_label'], 'System Auto-Cutoff')

    def test_multiple_end_work_events_same_date(self):
        """
        Scenario 9:
        - Duplicate early END_WORK on same attendance date -> max 1 early going.
        - Early session END_WORK followed by resumed/new START_WORK and on-time END_WORK -> 0 early goings.
        """
        year, month = 2026, 10
        now_utc = datetime(year, month, 25, 12, 0, tzinfo=IST_TZ).astimezone(timezone.utc)

        # Oct 14: Duplicate END_WORK (5:00 PM and 5:05 PM) -> counts as 1 early going (5:05 PM = 115m early)
        create_event(self.emp_10_19.id, 'START_WORK', datetime(year, month, 14, 10, 0, tzinfo=IST_TZ))
        create_event(self.emp_10_19.id, 'END_WORK', datetime(year, month, 14, 17, 0, tzinfo=IST_TZ), source='web')
        create_event(self.emp_10_19.id, 'END_WORK', datetime(year, month, 14, 17, 5, tzinfo=IST_TZ), source='web')

        # Oct 15: Ended session 1 at 2:00 PM, restarted at 3:00 PM, final clock-out at 7:05 PM -> NOT early
        create_event(self.emp_10_19.id, 'START_WORK', datetime(year, month, 15, 10, 0, tzinfo=IST_TZ))
        create_event(self.emp_10_19.id, 'END_WORK', datetime(year, month, 15, 14, 0, tzinfo=IST_TZ), source='web')
        create_event(self.emp_10_19.id, 'START_WORK', datetime(year, month, 15, 15, 0, tzinfo=IST_TZ))
        create_event(self.emp_10_19.id, 'END_WORK', datetime(year, month, 15, 19, 5, tzinfo=IST_TZ), source='web')

        summary = calculate_monthly_attendance_summary(self.emp_10_19, year, month, now_utc=now_utc)
        self.assertEqual(summary['early_goings_count'], 1)

        d14 = next(d for d in summary['days'] if d['date'] == '2026-10-14')
        d15 = next(d for d in summary['days'] if d['date'] == '2026-10-15')
        self.assertTrue(d14['is_early_going'])
        self.assertEqual(d14['early_going_minutes'], 115)
        self.assertFalse(d15['is_early_going'])

    def test_midnight_crossing_shift_early_and_ontime(self):
        """
        Scenario 10:
        - Overnight shift 9:00 PM - 6:00 AM IST:
          * Oct 16 21:00 -> Oct 17 05:00 IST: 1 early going on Oct 16 (60 mins before Oct 17 06:00), 0 on Oct 17
          * Oct 18 21:00 -> Oct 19 06:00 IST: 0 early goings
        """
        year, month = 2026, 10
        now_utc = datetime(year, month, 25, 12, 0, tzinfo=IST_TZ).astimezone(timezone.utc)

        # Early night departure
        create_event(self.emp_night.id, 'START_WORK', datetime(year, month, 16, 21, 0, tzinfo=IST_TZ))
        create_event(self.emp_night.id, 'END_WORK', datetime(year, month, 17, 5, 0, tzinfo=IST_TZ), source='web')

        # On-time night departure
        create_event(self.emp_night.id, 'START_WORK', datetime(year, month, 18, 21, 0, tzinfo=IST_TZ))
        create_event(self.emp_night.id, 'END_WORK', datetime(year, month, 19, 6, 0, tzinfo=IST_TZ), source='web')

        summary = calculate_monthly_attendance_summary(self.emp_night, year, month, now_utc=now_utc)
        self.assertEqual(summary['early_goings_count'], 1)

        d16 = next(d for d in summary['days'] if d['date'] == '2026-10-16')
        d17 = next(d for d in summary['days'] if d['date'] == '2026-10-17')
        d18 = next(d for d in summary['days'] if d['date'] == '2026-10-18')

        self.assertTrue(d16['is_early_going'])
        self.assertEqual(d16['early_going_minutes'], 60)
        self.assertEqual(d16['expected_shift_end'], '06:00 AM')
        self.assertEqual(d16['final_clock_out'], '05:00 AM (Next Day)')

        self.assertFalse(d17['is_early_going'])
        self.assertFalse(d18['is_early_going'])

    def test_admin_monthly_summary_api_contract(self):
        """
        Verify /api/admin/attendance/monthly-summary/ returns all required fields:
        employee_id, employee_name, assigned_shift_start, assigned_shift_end,
        late_arrivals_count, early_goings_count, completed_8_hours_count.
        """
        year, month = 2026, 10
        create_event(self.emp_10_19.id, 'START_WORK', datetime(year, month, 20, 10, 0, tzinfo=IST_TZ))
        create_event(self.emp_10_19.id, 'END_WORK', datetime(year, month, 20, 18, 15, tzinfo=IST_TZ), source='web')

        self.client.credentials(HTTP_AUTHORIZATION=f'Token {self.token_admin.key}')
        res = self.client.get(f'/api/admin/attendance/monthly-summary/?year={year}&month={month}')
        self.assertEqual(res.status_code, 200)

        emp_row = next(e for e in res.data['employees'] if e['employee_id'] == 'EMP_EG_01')
        self.assertEqual(emp_row['employee_name'], 'Aarav Sharma')
        self.assertEqual(emp_row['assigned_shift_start'], '10:00')
        self.assertEqual(emp_row['assigned_shift_end'], '19:00')
        self.assertEqual(emp_row['early_goings_count'], 1)
        self.assertEqual(emp_row['late_arrivals_count'], 0)
        self.assertEqual(emp_row['completed_8_hours_count'], 1)

        day_row = next(d for d in emp_row['days'] if d['date'] == '2026-10-20')
        self.assertTrue(day_row['is_early_going'])
        self.assertEqual(day_row['early_going_minutes'], 45)
        self.assertEqual(day_row['early_going_duration_formatted'], '45m')
        self.assertEqual(day_row['expected_shift_end'], '07:00 PM')
        self.assertEqual(day_row['clock_out_source'], 'web')
