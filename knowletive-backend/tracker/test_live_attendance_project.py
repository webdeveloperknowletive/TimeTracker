import uuid
from datetime import datetime
from django.db import connection
from django.test import TestCase, Client
from django.test.utils import CaptureQueriesContext
from rest_framework.authtoken.models import Token

from tracker.models import User, Project, ProjectTask, WorkSession, TaskLog
from tracker.auto_closure_service import IST_TZ, set_mock_ist_time
from tracker.storage_adapter import storage


class AdminLiveAttendanceProjectTests(TestCase):
    def setUp(self):
        set_mock_ist_time(None)
        self.admin = User.objects.create_superuser(
            username='live_admin',
            email='live_admin@knowletive.com',
            password='AdminPassword123!',
            role='ADMIN',
        )
        self.admin_client = Client()
        self.admin_client.defaults['HTTP_AUTHORIZATION'] = f'Token {Token.objects.create(user=self.admin).key}'

        self.emp1 = User.objects.create_user(
            username='emp_proj_1',
            email='emp1@knowletive.com',
            password='Password123!',
            role='EMPLOYEE',
            first_name='Alice',
            last_name='Dev',
            employee_id='EMP_P1',
            slot_in_time='10:00',
            slot_out_time='19:00',
            grace_minutes=5,
        )
        self.emp1_client = Client()
        self.emp1_client.defaults['HTTP_AUTHORIZATION'] = f'Token {Token.objects.create(user=self.emp1).key}'

        self.emp2 = User.objects.create_user(
            username='emp_proj_2',
            email='emp2@knowletive.com',
            password='Password123!',
            role='EMPLOYEE',
            first_name='Bob',
            last_name='QA',
            employee_id='EMP_P2',
            slot_in_time='10:00',
            slot_out_time='19:00',
            grace_minutes=5,
        )
        self.emp2_client = Client()
        self.emp2_client.defaults['HTTP_AUTHORIZATION'] = f'Token {Token.objects.create(user=self.emp2).key}'

        self.emp3 = User.objects.create_user(
            username='emp_proj_3',
            email='emp3@knowletive.com',
            password='Password123!',
            role='EMPLOYEE',
            first_name='Charlie',
            last_name='Idle',
            employee_id='EMP_P3',
            slot_in_time='10:00',
            slot_out_time='19:00',
            grace_minutes=5,
        )

        self.proj_a = Project.objects.create(name='Project Alpha', status='IN_PROGRESS')
        self.proj_b = Project.objects.create(name='Project Beta', status='IN_PROGRESS')

        # Simulate 11:00 AM IST on a fixed date
        set_mock_ist_time(datetime(2026, 12, 1, 11, 0, 0, tzinfo=IST_TZ))

    def tearDown(self):
        set_mock_ist_time(None)

    def _get_row(self, user_id):
        res = self.admin_client.get('/api/admin/dashboard/')
        self.assertEqual(res.status_code, 200)
        return next(u for u in res.json()['users'] if u['id'] == user_id)

    def test_live_attendance_project_states_switching_break_end_and_unassigned(self):
        # 1. Not clocked in -> all current project/task fields None (UI shows '-')
        row1 = self._get_row(self.emp1.id)
        self.assertEqual(row1['status'], 'Not Started')
        self.assertIsNone(row1['current_project_name'])
        self.assertIsNone(row1['current_task_id'])

        # 2. Clocked in without an active task -> Working + no active task (UI shows 'No Active Project')
        self.assertEqual(
            self.emp1_client.post('/api/tracker/action/', {'action': 'START_WORK'}, content_type='application/json').status_code,
            200,
        )
        row1 = self._get_row(self.emp1.id)
        self.assertEqual(row1['status'], 'Working')
        self.assertIsNone(row1['current_project_name'])
        self.assertIsNone(row1['current_task_status'])

        # 3. Employee 1 starts task on Project Alpha -> displays Project Alpha
        start_a = self.emp1_client.post(
            '/api/tasks/start/',
            {'project_name': 'Project Alpha', 'task_name': 'Build API', 'description': 'Initial'},
            content_type='application/json',
        )
        self.assertEqual(start_a.status_code, 201)
        tl_a_id = start_a.json()['task']['task_log_id']

        row1 = self._get_row(self.emp1.id)
        self.assertEqual(row1['status'], 'Working')
        self.assertEqual(row1['current_project_id'], self.proj_a.project_id)
        self.assertEqual(row1['current_project_name'], 'Project Alpha')
        self.assertEqual(row1['current_task_name'], 'Build API')
        self.assertEqual(row1['current_task_status'], 'IN_PROGRESS')
        self.assertIsNotNone(row1['current_task_id'])

        # 4. Multiple employees display their respective projects accurately
        self.assertEqual(
            self.emp2_client.post('/api/tracker/action/', {'action': 'START_WORK'}, content_type='application/json').status_code,
            200,
        )
        # Employee 2 has an unassigned TaskLog (no project associated)
        TaskLog.objects.create(
            task_id=f"TSK-{uuid.uuid4().hex[:6].upper()}",
            user_id=self.emp2.id,
            date='2026-12-01',
            project_name='',
            task_name='Ad-hoc Research',
            status='IN_PROGRESS',
            start_time=datetime(2026, 12, 1, 11, 0, 0, tzinfo=IST_TZ).isoformat(),
            current_segment_start=datetime(2026, 12, 1, 11, 0, 0, tzinfo=IST_TZ).isoformat(),
        )
        dash = self.admin_client.get('/api/admin/dashboard/').json()
        r1 = next(u for u in dash['users'] if u['id'] == self.emp1.id)
        r2 = next(u for u in dash['users'] if u['id'] == self.emp2.id)
        r3 = next(u for u in dash['users'] if u['id'] == self.emp3.id)

        self.assertEqual(r1['current_project_name'], 'Project Alpha')
        self.assertEqual(r2['current_project_name'], 'Unassigned')
        self.assertEqual(r2['current_task_name'], 'Ad-hoc Research')
        self.assertEqual(r3['status'], 'Not Started')
        self.assertIsNone(r3['current_project_name'])

        # 5. Employee 1 switches to Project Beta -> displays Project Beta automatically
        set_mock_ist_time(datetime(2026, 12, 1, 11, 30, 0, tzinfo=IST_TZ))
        start_b = self.emp1_client.post(
            '/api/tasks/start/',
            {'project_name': 'Project Beta', 'task_name': 'Fix UI', 'description': 'Switch'},
            content_type='application/json',
        )
        self.assertEqual(start_b.status_code, 201)
        tl_b_id = start_b.json()['task']['task_log_id']

        row1 = self._get_row(self.emp1.id)
        self.assertEqual(row1['current_project_id'], self.proj_b.project_id)
        self.assertEqual(row1['current_project_name'], 'Project Beta')
        self.assertEqual(row1['current_task_name'], 'Fix UI')
        self.assertEqual(row1['current_task_status'], 'IN_PROGRESS')

        # 6. Employee 1 goes ON BREAK -> still displays last active project (Project Beta) with PAUSED task status
        set_mock_ist_time(datetime(2026, 12, 1, 12, 0, 0, tzinfo=IST_TZ))
        self.assertEqual(
            self.emp1_client.post('/api/tracker/action/', {'action': 'START_BREAK'}, content_type='application/json').status_code,
            200,
        )
        row1 = self._get_row(self.emp1.id)
        self.assertEqual(row1['status'], 'On Break')
        self.assertEqual(row1['current_project_name'], 'Project Beta')
        self.assertEqual(row1['current_task_status'], 'PAUSED')

        # 7. Employee resumes work and ends the task -> clears active project back to None ('No Active Project')
        set_mock_ist_time(datetime(2026, 12, 1, 12, 30, 0, tzinfo=IST_TZ))
        self.emp1_client.post('/api/tracker/action/', {'action': 'RESUME_WORK'}, content_type='application/json')
        self.assertEqual(
            self.emp1_client.post(
                '/api/tasks/end/', {'task_log_id': tl_b_id, 'is_completed': True}, content_type='application/json'
            ).status_code,
            200,
        )
        row1 = self._get_row(self.emp1.id)
        self.assertEqual(row1['status'], 'Working')
        self.assertIsNone(row1['current_project_name'])
        self.assertIsNone(row1['current_task_id'])

        # 8. Even if employee ended task BEFORE going on break, ON BREAK falls back to last active project today
        set_mock_ist_time(datetime(2026, 12, 1, 12, 45, 0, tzinfo=IST_TZ))
        self.emp1_client.post('/api/tracker/action/', {'action': 'START_BREAK'}, content_type='application/json')
        row1 = self._get_row(self.emp1.id)
        self.assertEqual(row1['status'], 'On Break')
        self.assertEqual(row1['current_project_name'], 'Project Beta')

    def test_no_n_plus_1_queries_in_admin_dashboard(self):
        """Ensure adding more employees does not linearly increase DB query count."""
        storage.get_settings()
        with CaptureQueriesContext(connection) as ctx_small:
            res_small = self.admin_client.get('/api/admin/dashboard/')
            self.assertEqual(res_small.status_code, 200)

        for idx in range(5):
            u = User.objects.create_user(
                username=f'extra_emp_{idx}',
                email=f'extra{idx}@knowletive.com',
                password='Password123!',
                role='EMPLOYEE',
            )
            TaskLog.objects.create(
                task_id=f"TSK-EXTRA-{idx}",
                user_id=u.id,
                date='2026-12-01',
                project_name='Project Alpha',
                task_name=f'Task {idx}',
                status='IN_PROGRESS',
                start_time=datetime(2026, 12, 1, 10, 30, 0, tzinfo=IST_TZ).isoformat(),
                current_segment_start=datetime(2026, 12, 1, 10, 30, 0, tzinfo=IST_TZ).isoformat(),
            )

        with CaptureQueriesContext(connection) as ctx_large:
            res = self.admin_client.get('/api/admin/dashboard/')
            self.assertEqual(res.status_code, 200)
            self.assertEqual(len(res.json()['users']), 8)

        # Constant query count: scaling from 3 to 8 employees executes exact same number of queries
        self.assertEqual(len(ctx_small), len(ctx_large))
        self.assertLessEqual(len(ctx_large), 15)
