import uuid
from django.test import TestCase
from django.contrib.auth import get_user_model
from rest_framework.test import APIClient
from datetime import datetime, date, timedelta, time as dt_time, timezone
from zoneinfo import ZoneInfo
from tracker.models import TimeEvent, TaskLog, EmployeeProjectStatus, Project, ProjectTask

User = get_user_model()
IST_TZ = ZoneInfo("Asia/Kolkata")


class TeamOverviewTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.admin_user = User.objects.create_user(
            username='admin_test',
            email='admin@knowletive.com',
            password='Password@123',
            role='ADMIN',
            first_name='Admin',
            last_name='User'
        )
        self.emp1 = User.objects.create_user(
            username='ayush',
            email='ayush@knowletive.com',
            password='Password@123',
            role='EMPLOYEE',
            first_name='Ayush',
            last_name='Kadam',
            employee_id='EMP001',
            department='Engineering'
        )
        self.emp2 = User.objects.create_user(
            username='aman',
            email='aman@knowletive.com',
            password='Password@123',
            role='EMPLOYEE',
            first_name='Aman',
            last_name='Bendkule',
            employee_id='EMP002',
            department='QA'
        )

    def test_permission_denied_for_non_admin(self):
        self.client.force_authenticate(user=self.emp1)
        res = self.client.get('/api/admin/team-overview/')
        self.assertEqual(res.status_code, 403)

    def test_admin_team_overview_success(self):
        self.client.force_authenticate(user=self.admin_user)
        res = self.client.get('/api/admin/team-overview/')
        if res.status_code != 200:
            print("ERROR RES CONTENT:", res.content.decode('utf-8'))
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertIn('summary', data)
        self.assertIn('daily_work_break', data)
        self.assertIn('task_status', data)
        self.assertIn('work_time_by_employee', data)
        self.assertIn('tasks_by_hour', data)
        self.assertIn('employee_activity', data)

        # Check 11 hourly slots from 9AM to 7PM
        self.assertEqual(len(data['tasks_by_hour']), 11)
        expected_slots = ['9AM', '10AM', '11AM', '12PM', '1PM', '2PM', '3PM', '4PM', '5PM', '6PM', '7PM']
        actual_slots = [s['slot_label'] for s in data['tasks_by_hour']]
        self.assertEqual(actual_slots, expected_slots)

    def test_attendance_work_excludes_breaks_and_calculates_late(self):
        self.client.force_authenticate(user=self.admin_user)
        
        # Create attendance events for emp1 on a specific day
        # Arrived at 10:40 AM IST (late, since cutoff is 10:35:00 AM IST)
        # Worked 10:40 AM to 1:00 PM (2h 20m = 8400s)
        # Break 1:00 PM to 2:00 PM (1h break = 3600s)
        # Worked 2:00 PM to 7:00 PM (5h = 18000s)
        # Total work = 26400s (7h 20m), Break = 3600s (1h 00m)
        test_day = date(2026, 11, 4)
        t_clockin = datetime(2026, 11, 4, 10, 40, 0, tzinfo=IST_TZ).astimezone(timezone.utc)
        t_breakin = datetime(2026, 11, 4, 13, 0, 0, tzinfo=IST_TZ).astimezone(timezone.utc)
        t_resume = datetime(2026, 11, 4, 14, 0, 0, tzinfo=IST_TZ).astimezone(timezone.utc)
        t_clockout = datetime(2026, 11, 4, 19, 0, 0, tzinfo=IST_TZ).astimezone(timezone.utc)

        TimeEvent.objects.create(event_id=str(uuid.uuid4()), user_id=self.emp1.id, event_type='START_WORK', timestamp=t_clockin.isoformat())
        TimeEvent.objects.create(event_id=str(uuid.uuid4()), user_id=self.emp1.id, event_type='START_BREAK', timestamp=t_breakin.isoformat())
        TimeEvent.objects.create(event_id=str(uuid.uuid4()), user_id=self.emp1.id, event_type='RESUME_WORK', timestamp=t_resume.isoformat())
        TimeEvent.objects.create(event_id=str(uuid.uuid4()), user_id=self.emp1.id, event_type='END_WORK', timestamp=t_clockout.isoformat())

        # Also create a task for emp1
        TaskLog.objects.create(
            task_id=f"TASK-{uuid.uuid4().hex[:6].upper()}",
            user_id=self.emp1.id,
            employee_id=self.emp1.employee_id,
            employee_name=f"{self.emp1.first_name} {self.emp1.last_name}",
            task_name='Frontend Development',
            project_name='Time Tracker',
            status='IN_PROGRESS',
            date='2026-11-04',
            start_time=t_clockin.isoformat(),
            end_time=t_breakin.isoformat(),
            duration_seconds=8400
        )
        EmployeeProjectStatus.objects.create(
            user=self.emp1,
            project_name='Time Tracker',
            status='IN_PROGRESS'
        )

        res = self.client.get(f'/api/admin/team-overview/?period=specific_date&date=2026-11-04')
        self.assertEqual(res.status_code, 200)
        data = res.json()

        # Summary
        self.assertEqual(data['summary']['late_arrivals_count'], 1)
        self.assertEqual(data['summary']['total_work_formatted'], '7h 20m')

        # Employee activity
        emp1_row = next(r for r in data['employee_activity'] if r['user_id'] == self.emp1.id)
        self.assertEqual(emp1_row['work_formatted'], '7h 20m')
        self.assertEqual(emp1_row['late_days_count'], 1)
        self.assertEqual(emp1_row['nine_hour_days_count'], 0) # 7h 20m < 9h
        self.assertEqual(emp1_row['reported_project_status'], 'IN_PROGRESS')

    def test_csv_export(self):
        self.client.force_authenticate(user=self.admin_user)
        res = self.client.get('/api/admin/team-overview/export/?period=monthly')
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res['Content-Type'], 'text/csv')
        csv_text = res.content.decode('utf-8')
        self.assertIn('TIMETRACKER TEAM OVERVIEW REPORT', csv_text)
        self.assertIn('Absent Days (Period):', csv_text)
        self.assertIn('Half Days (Period):', csv_text)
        self.assertIn('Absent Days', csv_text)
        self.assertIn('Half Days', csv_text)
        self.assertIn('Days With 8h Work', csv_text)

    def test_half_day_and_absent_days_calculation(self):
        self.client.force_authenticate(user=self.admin_user)

        # 2026-11-04 was a Wednesday (working day)
        # 2026-11-05 was a Thursday (working day)
        # Set joining date of emp1 to before 2026-11-01
        self.emp1.date_joined = datetime(2026, 10, 1, 0, 0, 0, tzinfo=IST_TZ)
        self.emp1.save()

        # On 2026-11-04: emp1 clocks in at 10:30 AM and clocks out at 3:30 PM (15:30 IST).
        # This is between 1:00 PM (13:00) and 7:30 PM (19:30) IST, so it is a HALF DAY.
        # It must NOT be counted as Absent.
        t_clockin = datetime(2026, 11, 4, 10, 30, 0, tzinfo=IST_TZ).astimezone(timezone.utc)
        t_clockout = datetime(2026, 11, 4, 15, 30, 0, tzinfo=IST_TZ).astimezone(timezone.utc)
        TimeEvent.objects.create(event_id=str(uuid.uuid4()), user_id=self.emp1.id, event_type='START_WORK', timestamp=t_clockin.isoformat())
        TimeEvent.objects.create(event_id=str(uuid.uuid4()), user_id=self.emp1.id, event_type='END_WORK', timestamp=t_clockout.isoformat())

        # On 2026-11-05: emp1 has NO attendance records at all.
        # It is a Thursday, in the past, after joining date -> ABSENT DAY.

        # Query custom range from 2026-11-04 to 2026-11-05 for emp1 only
        res = self.client.get(f'/api/admin/team-overview/?period=custom&start_date=2026-11-04&end_date=2026-11-05&employee_id={self.emp1.id}')
        self.assertEqual(res.status_code, 200)
        data = res.json()

        self.assertEqual(data['summary']['half_days_count'], 1)
        self.assertEqual(data['summary']['absent_days_count'], 1)

        emp_row = data['employee_activity'][0]
        self.assertEqual(emp_row['half_days_count'], 1)
        self.assertEqual(emp_row['absent_days_count'], 1)

        # Verify detailed_days
        days = emp_row['detailed_days']
        self.assertEqual(len(days), 2)

        day_half = next(d for d in days if d['date'] == '2026-11-04')
        self.assertTrue(day_half['is_half_day'])
        self.assertFalse(day_half['is_absent'])

        day_absent = next(d for d in days if d['date'] == '2026-11-05')
        self.assertFalse(day_absent['is_half_day'])
        self.assertTrue(day_absent['is_absent'])
        self.assertEqual(day_absent['status'], 'Absent')

    def test_previous_month_filter(self):
        self.client.force_authenticate(user=self.admin_user)
        res = self.client.get('/api/admin/team-overview/?period=previous_month')
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data['period'], 'previous_month')
        self.assertIn('summary', data)
        self.assertIn('absent_days_count', data['summary'])
        self.assertIn('half_days_count', data['summary'])

