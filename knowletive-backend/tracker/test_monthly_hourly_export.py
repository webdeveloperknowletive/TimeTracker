import io
import time as py_time
import uuid
from datetime import datetime, timedelta, timezone
from django.test import TestCase
from rest_framework.test import APIClient
from rest_framework.authtoken.models import Token
import openpyxl

from tracker.models import Project, ProjectModule, ProjectTask, TaskLog, TimeEvent, User, WorkSession
from tracker.monthly_hourly_export import (
    build_monthly_hourly_report_data,
    generate_monthly_hourly_workbook_bytes,
)
from tracker.shift_utils import IST_TZ


def iso_utc(ist_dt):
    return ist_dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


class MonthlyHourlyTaskReportExportTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.admin = User.objects.create_superuser(
            username="mhr_admin",
            email="mhr_admin@knowletive.test",
            password="AdminPassword123!",
            role="ADMIN",
        )
        self.admin_token = Token.objects.create(user=self.admin)

        self.emp_alice = User.objects.create_user(
            username="mhr_alice",
            email="alice@knowletive.test",
            password="Password123!",
            role="EMPLOYEE",
            first_name="Alice",
            last_name="Verma",
            employee_id="MHR001",
            department="Engineering",
            designation="Senior Engineer",
            slot_in_time="10:00",
            slot_out_time="19:00",
            grace_minutes=5,
        )
        self.emp_alice_token = Token.objects.create(user=self.emp_alice)

        self.emp_bob = User.objects.create_user(
            username="mhr_bob",
            email="bob@knowletive.test",
            password="Password123!",
            role="EMPLOYEE",
            first_name="Bob",
            last_name="Mehta",
            employee_id="MHR002",
            department="Product",
            designation="Analyst",
            slot_in_time="08:00",
            slot_out_time="17:00",
            grace_minutes=5,
        )

        self.proj_alpha = Project.objects.create(name="Alpha Analytics")
        self.proj_beta = Project.objects.create(name="Beta Mobile")

    def test_full_month_coverage_split_boundaries_multiple_tasks_and_breaks(self):
        """
        Verifies:
        - Every calendar date (1..31 for Oct 2026) has its own section in Sheet 2.
        - Multi-task within same hour (25m + 35m in 10-11 AM) represented as separate rows.
        - Hourly boundary crossing session (10:30 AM - 11:45 AM) splits into 30m + 45m.
        - Break interval (START_BREAK 1:00 PM - RESUME_WORK 2:00 PM) excluded from work and counted in Total Break Duration.
        - Timer pause/stop does not inflate Tasks Completed; explicit completion counts once.
        - Standalone WorkSession without TaskLog is also included cleanly.
        """
        year, month = 2026, 10
        now_utc = datetime(year, month, 20, 12, 0, tzinfo=IST_TZ).astimezone(timezone.utc)

        # Oct 1: Alice works 2 tasks in 10-11 AM + 1 task crossing 11-12 PM with break 1-2 PM
        # Attendance events for Oct 1
        TimeEvent.objects.create(
            event_id=f"EV-{uuid.uuid4().hex[:8]}",
            user_id=self.emp_alice.id,
            event_type="START_WORK",
            timestamp=iso_utc(datetime(year, month, 1, 10, 0, tzinfo=IST_TZ)),
        )
        TimeEvent.objects.create(
            event_id=f"EV-{uuid.uuid4().hex[:8]}",
            user_id=self.emp_alice.id,
            event_type="START_BREAK",
            timestamp=iso_utc(datetime(year, month, 1, 13, 0, tzinfo=IST_TZ)),
        )
        TimeEvent.objects.create(
            event_id=f"EV-{uuid.uuid4().hex[:8]}",
            user_id=self.emp_alice.id,
            event_type="RESUME_WORK",
            timestamp=iso_utc(datetime(year, month, 1, 14, 0, tzinfo=IST_TZ)),
        )
        TimeEvent.objects.create(
            event_id=f"EV-{uuid.uuid4().hex[:8]}",
            user_id=self.emp_alice.id,
            event_type="END_WORK",
            timestamp=iso_utc(datetime(year, month, 1, 19, 0, tzinfo=IST_TZ)),
        )

        # Task A: 10:00 - 10:25 AM (25m, paused/stopped, NOT completed) under module "Core Auth"
        mod_auth = ProjectModule.objects.create(project=self.proj_alpha, name="Core Auth")
        mod_ingest = ProjectModule.objects.create(project=self.proj_alpha, name="Data Ingestion")
        mod_mobile = ProjectModule.objects.create(project=self.proj_beta, name="Mobile Shell")

        pt_a = ProjectTask.objects.create(
            project=self.proj_alpha,
            module=mod_auth,
            module_name=mod_auth.name,
            title="API Schema Design",
            assigned_to=self.emp_alice,
            status="IN_PROGRESS",
        )
        TaskLog.objects.create(
            task_id="tl-a-oct1",
            user_id=self.emp_alice.id,
            employee_id="MHR001",
            employee_name="Alice Verma",
            date="2026-10-01",
            project_id=self.proj_alpha.project_id,
            project_task_id=pt_a.task_id,
            project_name=self.proj_alpha.name,
            module_id=mod_auth.module_id,
            module_name=mod_auth.name,
            task_name=pt_a.title,
            description="Draft schema",
            status="ENDED",
            start_time=iso_utc(datetime(year, month, 1, 10, 0, tzinfo=IST_TZ)),
            end_time=iso_utc(datetime(year, month, 1, 10, 25, tzinfo=IST_TZ)),
            duration_seconds=1500,
            work_segments=[{
                "start_time": iso_utc(datetime(year, month, 1, 10, 0, tzinfo=IST_TZ)),
                "end_time": iso_utc(datetime(year, month, 1, 10, 25, tzinfo=IST_TZ)),
                "duration_seconds": 1500,
            }],
            is_explicit_completed=False,
        )

        # Task B: 10:25 - 11:45 AM (35m in 10-11 AM, 45m in 11-12 PM; completed at 11:45 AM) under module "Data Ingestion"
        comp_b_dt = datetime(year, month, 1, 11, 45, tzinfo=IST_TZ)
        pt_b = ProjectTask.objects.create(
            project=self.proj_alpha,
            module=mod_ingest,
            module_name=mod_ingest.name,
            title="ETL Pipeline Fix",
            assigned_to=self.emp_alice,
            status="COMPLETED",
            completed_at=comp_b_dt.astimezone(timezone.utc),
        )
        TaskLog.objects.create(
            task_id="tl-b-oct1",
            user_id=self.emp_alice.id,
            employee_id="MHR001",
            employee_name="Alice Verma",
            date="2026-10-01",
            project_id=self.proj_alpha.project_id,
            project_task_id=pt_b.task_id,
            project_name=self.proj_alpha.name,
            module_id=mod_ingest.module_id,
            module_name=mod_ingest.name,
            task_name=pt_b.title,
            description="Split across hours",
            status="COMPLETED",
            start_time=iso_utc(datetime(year, month, 1, 10, 25, tzinfo=IST_TZ)),
            end_time=iso_utc(comp_b_dt),
            duration_seconds=4800,
            work_segments=[{
                "start_time": iso_utc(datetime(year, month, 1, 10, 25, tzinfo=IST_TZ)),
                "end_time": iso_utc(comp_b_dt),
                "duration_seconds": 4800,
            }],
            completed_at=iso_utc(comp_b_dt),
            is_explicit_completed=True,
        )

        # Task C (legacy fallback span 12:30 PM - 2:30 PM WITHOUT work_segments, overlaps 1-2 PM break, NO module -> "Unassigned")
        # Break 1:00 PM - 2:00 PM MUST be excluded -> 30m in 12-1 PM + 0m in 1-2 PM + 30m in 2-3 PM = 1 hr total!
        TaskLog.objects.create(
            task_id="tl-c-oct1",
            user_id=self.emp_alice.id,
            employee_id="MHR001",
            employee_name="Alice Verma",
            date="2026-10-01",
            project_id=self.proj_beta.project_id,
            project_name=self.proj_beta.name,
            task_name="Legacy Sync Review",
            description="Includes lunch break overlap",
            status="ENDED",
            start_time=iso_utc(datetime(year, month, 1, 12, 30, tzinfo=IST_TZ)),
            end_time=iso_utc(datetime(year, month, 1, 14, 30, tzinfo=IST_TZ)),
            duration_seconds=3600,
            work_segments=[],
        )

        # Oct 2: Bob (shift 08:00-17:00) has standalone WorkSession 08:15 AM - 09:00 AM (45m) under "Mobile Shell"
        pt_bob = ProjectTask.objects.create(
            project=self.proj_beta,
            module=mod_mobile,
            module_name=mod_mobile.name,
            title="iOS Build",
            assigned_to=self.emp_bob,
            status="IN_PROGRESS",
        )
        WorkSession.objects.create(
            session_id="SES-BOB-1",
            task=pt_bob,
            user=self.emp_bob,
            date="2026-10-02",
            start_time=iso_utc(datetime(year, month, 2, 8, 15, tzinfo=IST_TZ)),
            end_time=iso_utc(datetime(year, month, 2, 9, 0, tzinfo=IST_TZ)),
            duration_seconds=2700,
            work_segments=[{
                "start_time": iso_utc(datetime(year, month, 2, 8, 15, tzinfo=IST_TZ)),
                "end_time": iso_utc(datetime(year, month, 2, 9, 0, tzinfo=IST_TZ)),
                "duration_seconds": 2700,
            }],
            status="ENDED",
            task_log_id=None,
        )

        report_data = build_monthly_hourly_report_data(year=year, month=month, now_utc=now_utc)
        self.assertEqual(len(report_data["daily_sections"]), 31)

        # Sheet 1 summary verification for Alice:
        # Oct 1 worked = 25m (1500s) + 80m (4800s) + 60m (3600s) = 9900s (2 hr 45 min)
        # Oct 1 break = 1 hr (3600s)
        alice_sum = next(r for r in report_data["summary_rows"] if r["employee_id"] == "MHR001")
        self.assertEqual(alice_sum["total_worked_seconds"], 9900)
        self.assertEqual(alice_sum["total_worked_formatted"], "2 hr 45 min")
        self.assertEqual(alice_sum["total_break_seconds"], 3600)
        self.assertEqual(alice_sum["total_break_formatted"], "1 hr")
        self.assertEqual(alice_sum["total_tasks"], 3)
        self.assertEqual(alice_sum["tasks_completed"], 1)
        self.assertEqual(alice_sum["tasks_in_progress"], 2)
        self.assertEqual(alice_sum["total_projects"], 2)

        # Sheet 2 Oct 1 slot checks
        oct1 = next(s for s in report_data["daily_sections"] if s["date"] == "2026-10-01")
        self.assertTrue(oct1["has_activity"])
        self.assertEqual(oct1["total_worked_seconds"], 9900)
        self.assertEqual(oct1["tasks_worked_count"], 3)
        self.assertEqual(oct1["tasks_completed_count"], 1)

        s10 = next(sl for sl in oct1["slots"] if sl["slot_index"] == 10)
        self.assertEqual(len(s10["tasks"]), 2)
        task_a_s10 = next(t for t in s10["tasks"] if t["task_name"] == "API Schema Design")
        task_b_s10 = next(t for t in s10["tasks"] if t["task_name"] == "ETL Pipeline Fix")
        self.assertEqual(task_a_s10["worked_seconds"], 1500)
        self.assertEqual(task_b_s10["worked_seconds"], 2100)
        self.assertEqual(task_b_s10["completed"], "No")  # Completed in 11-12, NOT 10-11

        s11 = next(sl for sl in oct1["slots"] if sl["slot_index"] == 11)
        self.assertEqual(s11["tasks"][0]["worked_seconds"], 2700)
        self.assertEqual(s11["tasks"][0]["completed"], "Yes")

        # 1-2 PM break hour must have 0 worked seconds for Task C!
        s13 = next(sl for sl in oct1["slots"] if sl["slot_index"] == 13)
        self.assertEqual(len(s13["tasks"]), 0)

        # Oct 2 Bob's 8:00 AM - 9:00 AM slot must appear cleanly!
        oct2 = next(s for s in report_data["daily_sections"] if s["date"] == "2026-10-02")
        s8 = next(sl for sl in oct2["slots"] if sl["slot_index"] == 8)
        self.assertEqual(len(s8["tasks"]), 1)
        self.assertEqual(s8["tasks"][0]["employee_id"], "MHR002")
        self.assertEqual(s8["tasks"][0]["worked_seconds"], 2700)
        self.assertIn("WorkSession", s8["tasks"][0]["source_info"])

        # Empty date (Oct 3)
        oct3 = next(s for s in report_data["daily_sections"] if s["date"] == "2026-10-03")
        self.assertFalse(oct3["has_activity"])
        self.assertEqual(oct3["total_worked_seconds"], 0)

        # Render workbook & parse with openpyxl to verify Excel sheets & structure
        wb_bytes = generate_monthly_hourly_workbook_bytes(report_data)
        wb = openpyxl.load_workbook(io.BytesIO(wb_bytes))
        self.assertEqual(wb.sheetnames, ["MONTHLY SUMMARY", "DAILY HOURLY TASK REPORT"])

        ws1 = wb["MONTHLY SUMMARY"]
        s1_headers = [c.value for c in ws1[4]]
        self.assertEqual(
            s1_headers,
            [
                "Employee ID",
                "Employee Name",
                "Department",
                "Designation",
                "Total Working Days",
                "Total Absent Days",
                "Total Half Days",
                "Total Worked Hours",
                "Total Tasks",
                "Tasks Completed",
                "Tasks In Progress",
                "Total Projects Worked On",
                "Total Break Duration",
            ],
        )
        # Between Oct 1 and Oct 20 (now_utc), there are 14 elapsed Mon-Fri weekdays (excludes weekends & future Oct 21-31).
        # Alice worked Oct 1 (8h attendance + 1h break = 9h presence -> Full Day) -> 1 working day, 0 half days, 13 absent days.
        # Bob only has 45m task on Oct 2 (< 5h threshold) -> 0 working days, 0 half days, 14 absent days.
        self.assertEqual(alice_sum["total_working_days"], 1)
        self.assertEqual(alice_sum["total_half_days"], 0)
        self.assertEqual(alice_sum["total_absent_days"], 13)
        bob_sum = next(r for r in report_data["summary_rows"] if r["employee_id"] == "MHR002")
        self.assertEqual(bob_sum["total_working_days"], 0)
        self.assertEqual(bob_sum["total_half_days"], 0)
        self.assertEqual(bob_sum["total_absent_days"], 14)

        ws2 = wb["DAILY HOURLY TASK REPORT"]
        col1_vals = [ws2.cell(row=r, column=1).value for r in range(1, ws2.max_row + 1)]
        date_banners = [v for v in col1_vals if isinstance(v, str) and v.startswith("DATE (Asia/Kolkata):")]
        self.assertEqual(len(date_banners), 31)
        self.assertEqual(date_banners[0], "DATE (Asia/Kolkata): 2026-10-01")
        self.assertEqual(date_banners[-1], "DATE (Asia/Kolkata): 2026-10-31")

        # Verify Sheet 2 header sequence: Project -> Module Name -> Task Name -> GBTT -> Task Description
        header_row_num = next(r for r in range(1, ws2.max_row + 1) if ws2.cell(row=r, column=1).value == "Sr. No.")
        s2_headers = [ws2.cell(row=header_row_num, column=c).value for c in range(1, 15)]
        self.assertEqual(
            s2_headers,
            [
                "Sr. No.",
                "Time Slot",
                "Employee ID",
                "Employee Name",
                "Department",
                "Project",
                "Module Name",
                "Task Name",
                "GBTT",
                "Task Description",
                "Worked Duration",
                "Completed",
                "Task Status",
                "Tracking Accuracy / Record Source",
            ],
        )

        # Inspect populated Module Name cells in Sheet 2
        row_tuples = [
            tuple(ws2.cell(row=r, column=c).value for c in range(1, 11))
            for r in range(1, ws2.max_row + 1)
        ]
        # Multiple modules within Alpha Analytics
        auth_rows = [rt for rt in row_tuples if rt[5] == "Alpha Analytics" and rt[7] == "API Schema Design"]
        self.assertEqual(len(auth_rows), 1)
        self.assertEqual(auth_rows[0][6], "Core Auth")

        # Cross-hour task retains module "Data Ingestion" across both 10-11 AM and 11-12 PM slots
        ingest_rows = [rt for rt in row_tuples if rt[5] == "Alpha Analytics" and rt[7] == "ETL Pipeline Fix"]
        self.assertEqual(len(ingest_rows), 2)
        self.assertTrue(all(rt[6] == "Data Ingestion" for rt in ingest_rows))

        # Task without module shows "Unassigned"
        unassigned_rows = [rt for rt in row_tuples if rt[7] == "Legacy Sync Review"]
        self.assertGreaterEqual(len(unassigned_rows), 1)
        self.assertTrue(all(rt[6] == "Unassigned" for rt in unassigned_rows))

        # Standalone WorkSession inherits ProjectTask.module -> "Mobile Shell"
        ws_rows = [rt for rt in row_tuples if rt[7] == "iOS Build"]
        self.assertEqual(len(ws_rows), 1)
        self.assertEqual(ws_rows[0][6], "Mobile Shell")

    def test_active_session_caps_at_export_time_and_shift_end(self):
        """
        Active IN_PROGRESS session must count only up to export generation timestamp
        and never spill past the employee's scheduled shift end.
        """
        year, month = 2026, 10
        # Shift 10:00 AM - 7:00 PM. Session starts at 2:00 PM IST.
        TaskLog.objects.create(
            task_id="tl-active-1",
            user_id=self.emp_alice.id,
            employee_id="MHR001",
            employee_name="Alice Verma",
            date="2026-10-05",
            project_id=self.proj_alpha.project_id,
            project_name=self.proj_alpha.name,
            task_name="Live Session Task",
            status="IN_PROGRESS",
            start_time=iso_utc(datetime(year, month, 5, 14, 0, tzinfo=IST_TZ)),
            current_segment_start=iso_utc(datetime(year, month, 5, 14, 0, tzinfo=IST_TZ)),
            work_segments=[],
        )

        # Case A: Export at 3:30 PM same day -> 1 hr 30 min (5400s)
        now_330 = datetime(year, month, 5, 15, 30, tzinfo=IST_TZ).astimezone(timezone.utc)
        rep_a = build_monthly_hourly_report_data(year=year, month=month, employee_id=str(self.emp_alice.id), now_utc=now_330)
        oct5_a = next(s for s in rep_a["daily_sections"] if s["date"] == "2026-10-05")
        self.assertEqual(oct5_a["total_worked_seconds"], 5400)

        # Case B: Export 5 days later (Oct 10) -> capped at Oct 5 7:00 PM shift end = 5 hours (18000s), NOT 120 hours!
        now_later = datetime(year, month, 10, 12, 0, tzinfo=IST_TZ).astimezone(timezone.utc)
        rep_b = build_monthly_hourly_report_data(year=year, month=month, employee_id=str(self.emp_alice.id), now_utc=now_later)
        oct5_b = next(s for s in rep_b["daily_sections"] if s["date"] == "2026-10-05")
        self.assertEqual(oct5_b["total_worked_seconds"], 18000)

    def test_filters_permissions_and_endpoint_response(self):
        """
        Verifies:
        - Employee calling endpoint gets 403 Forbidden.
        - Invalid month/year returns 400.
        - Employee filter & Project filter scope both Sheet 1 and Sheet 2 accurately.
        """
        year, month = 2026, 10
        TaskLog.objects.create(
            task_id="tl-filt-1",
            user_id=self.emp_alice.id,
            date="2026-10-07",
            project_id=self.proj_alpha.project_id,
            project_name=self.proj_alpha.name,
            task_name="Alpha Feature",
            status="COMPLETED",
            start_time=iso_utc(datetime(year, month, 7, 10, 0, tzinfo=IST_TZ)),
            end_time=iso_utc(datetime(year, month, 7, 11, 0, tzinfo=IST_TZ)),
            duration_seconds=3600,
            work_segments=[{
                "start_time": iso_utc(datetime(year, month, 7, 10, 0, tzinfo=IST_TZ)),
                "end_time": iso_utc(datetime(year, month, 7, 11, 0, tzinfo=IST_TZ)),
                "duration_seconds": 3600,
            }],
            completed_at=iso_utc(datetime(year, month, 7, 11, 0, tzinfo=IST_TZ)),
            is_explicit_completed=True,
        )
        TaskLog.objects.create(
            task_id="tl-filt-2",
            user_id=self.emp_bob.id,
            date="2026-10-07",
            project_id=self.proj_beta.project_id,
            project_name=self.proj_beta.name,
            task_name="Beta Feature",
            status="ENDED",
            start_time=iso_utc(datetime(year, month, 7, 9, 0, tzinfo=IST_TZ)),
            end_time=iso_utc(datetime(year, month, 7, 10, 0, tzinfo=IST_TZ)),
            duration_seconds=3600,
            work_segments=[{
                "start_time": iso_utc(datetime(year, month, 7, 9, 0, tzinfo=IST_TZ)),
                "end_time": iso_utc(datetime(year, month, 7, 10, 0, tzinfo=IST_TZ)),
                "duration_seconds": 3600,
            }],
        )

        # Employee denied
        self.client.credentials(HTTP_AUTHORIZATION=f"Token {self.emp_alice_token.key}")
        res_403 = self.client.get("/api/admin/tasks/hourly-report/monthly-export/?year=2026&month=10")
        self.assertEqual(res_403.status_code, 403)

        # Admin invalid month
        self.client.credentials(HTTP_AUTHORIZATION=f"Token {self.admin_token.key}")
        res_bad_m = self.client.get("/api/admin/tasks/hourly-report/monthly-export/?year=2026&month=13")
        self.assertEqual(res_bad_m.status_code, 400)

        # Filter by project_id = proj_beta -> only Bob & Beta Feature appear
        res_proj = self.client.get(
            f"/api/admin/tasks/hourly-report/monthly-export/?year=2026&month=10&project={self.proj_beta.project_id}"
        )
        self.assertEqual(res_proj.status_code, 200)
        self.assertIn("attachment; filename=\"monthly_hourly_task_report_2026_10.xlsx\"", res_proj["Content-Disposition"])

        wb_proj = openpyxl.load_workbook(io.BytesIO(res_proj.content))
        ws1_proj = wb_proj["MONTHLY SUMMARY"]
        emp_names = [ws1_proj.cell(row=r, column=2).value for r in range(5, ws1_proj.max_row)]
        self.assertEqual(emp_names, ["Bob Mehta"])

        # Filter by employee_id = MHR001 -> only Alice appears
        res_emp = self.client.get(
            "/api/admin/tasks/hourly-report/monthly-export/?year=2026&month=10&employee_id=MHR001"
        )
        self.assertEqual(res_emp.status_code, 200)
        wb_emp = openpyxl.load_workbook(io.BytesIO(res_emp.content))
        ws1_emp = wb_emp["MONTHLY SUMMARY"]
        emp_names_e = [ws1_emp.cell(row=r, column=2).value for r in range(5, ws1_emp.max_row)]
        self.assertEqual(emp_names_e, ["Alice Verma"])

    def test_large_monthly_dataset_export_and_query_efficiency(self):
        """
        Creates 400 TaskLog records across 20 workdays and verifies export succeeds quickly
        with bounded DB queries (no N+1 per day/employee).
        """
        year, month = 2026, 9
        bulk_logs = []
        for day in range(1, 21):
            for h_idx, h in enumerate([10, 11, 14, 15]):
                s_dt = datetime(year, month, day, h, 0, tzinfo=IST_TZ)
                e_dt = datetime(year, month, day, h, 45, tzinfo=IST_TZ)
                for emp in (self.emp_alice, self.emp_bob):
                    bulk_logs.append(
                        TaskLog(
                            task_id=f"tl-bulk-{emp.id}-{day}-{h_idx}",
                            user_id=emp.id,
                            employee_id=emp.employee_id,
                            employee_name=f"{emp.first_name} {emp.last_name}",
                            date=f"2026-09-{day:02d}",
                            project_id=self.proj_alpha.project_id,
                            project_name=self.proj_alpha.name,
                            task_name=f"Task {day}-{h_idx}",
                            status="ENDED",
                            start_time=iso_utc(s_dt),
                            end_time=iso_utc(e_dt),
                            duration_seconds=2700,
                            work_segments=[{
                                "start_time": iso_utc(s_dt),
                                "end_time": iso_utc(e_dt),
                                "duration_seconds": 2700,
                            }],
                        )
                    )
        TaskLog.objects.bulk_create(bulk_logs)

        # Ensure SystemSettings row exists before measuring constant query count
        self.client.credentials(HTTP_AUTHORIZATION=f"Token {self.admin_token.key}")
        t0 = py_time.monotonic()
        with self.assertNumQueries(9):  # 1 auth + 7 bulk queries + 1 audit log insert (constant regardless of 30 days / 400 rows)
            res = self.client.get("/api/admin/tasks/hourly-report/monthly-export/?year=2026&month=9")
        elapsed = py_time.monotonic() - t0

        self.assertEqual(res.status_code, 200)
        self.assertLess(elapsed, 10.0)
        wb = openpyxl.load_workbook(io.BytesIO(res.content))
        ws1 = wb["MONTHLY SUMMARY"]
        alice_row = next(r for r in range(5, ws1.max_row) if ws1.cell(row=r, column=1).value == "MHR001")
        # 20 days * 4 * 45m = 60 hours
        self.assertEqual(ws1.cell(row=alice_row, column=8).value, "60 hr")

    def test_module_name_api_lifecycle_and_daily_export(self):
        """
        End-to-end check:
        - /api/tasks/start/ persists ProjectModule + TaskLog.module_name + ProjectTask.module
        - /api/projects/modules/ returns created modules for the project
        - /api/tasks/<id>/ PATCH updates module_name cleanly
        - Both daily hourly export and monthly hourly export show updated Module Name right after Project
        """
        now_ist = datetime.now(IST_TZ)
        # Ensure test runs within a safe non-blocked clock window by using a shift covering current hour
        self.emp_alice.slot_in_time = "00:00"
        self.emp_alice.slot_out_time = "23:59"
        self.emp_alice.save(update_fields=["slot_in_time", "slot_out_time"])

        self.client.credentials(HTTP_AUTHORIZATION=f"Token {self.emp_alice_token.key}")
        res_start = self.client.post(
            "/api/tasks/start/",
            {
                "project_name": "Alpha Analytics",
                "module_name": "Reporting Engine",
                "task_name": "Build Pivot Table",
                "description": "Quarterly metrics",
            },
            format="json",
        )
        self.assertEqual(res_start.status_code, 201)
        tl_id = res_start.data["task"]["task_log_id"]
        self.assertEqual(res_start.data["task"]["module_name"], "Reporting Engine")

        # Modules listing API
        res_mods = self.client.get("/api/projects/modules/?project_name=Alpha%20Analytics")
        self.assertEqual(res_mods.status_code, 200)
        mod_names = [m["name"] for m in res_mods.data["modules"]]
        self.assertIn("Reporting Engine", mod_names)

        # Update module via PATCH /api/tasks/<id>/
        res_patch = self.client.patch(
            f"/api/tasks/{tl_id}/",
            {"module_name": "Export Subsystem"},
            format="json",
        )
        self.assertEqual(res_patch.status_code, 200)
        self.assertEqual(res_patch.data["task"]["module_name"], "Export Subsystem")

        # Close task with explicit 30-min work segment so it appears in hourly slots cleanly
        s_dt = datetime(now_ist.year, now_ist.month, now_ist.day, 11, 0, tzinfo=IST_TZ)
        e_dt = datetime(now_ist.year, now_ist.month, now_ist.day, 11, 30, tzinfo=IST_TZ)
        TaskLog.objects.filter(task_id=tl_id).update(
            status="ENDED",
            start_time=iso_utc(s_dt),
            end_time=iso_utc(e_dt),
            duration_seconds=1800,
            work_segments=[{"start_time": iso_utc(s_dt), "end_time": iso_utc(e_dt), "duration_seconds": 1800}],
        )

        # Verify Admin daily hourly Excel export has Module Name right after Project Name
        self.client.credentials(HTTP_AUTHORIZATION=f"Token {self.admin_token.key}")
        today_str = now_ist.date().isoformat()
        res_daily = self.client.get(f"/api/admin/tasks/hourly-report/export/?date={today_str}&format=xlsx")
        self.assertEqual(res_daily.status_code, 200)
        wb_daily = openpyxl.load_workbook(io.BytesIO(res_daily.content))
        ws_daily = wb_daily.active
        daily_headers = [c.value for c in ws_daily[4]]
        self.assertEqual(daily_headers[5:9], ["Project Name", "Module Name", "Task Name", "Work Description"])
        matched_daily = [
            [ws_daily.cell(row=r, column=c).value for c in range(6, 10)]
            for r in range(5, ws_daily.max_row + 1)
            if ws_daily.cell(row=r, column=8).value == "Build Pivot Table"
        ]
        self.assertEqual(len(matched_daily), 1)
        self.assertEqual(matched_daily[0], ["Alpha Analytics", "Export Subsystem", "Build Pivot Table", "Quarterly metrics"])

        # Verify Admin monthly hourly Excel export has the updated Module Name right after Project
        res_monthly = self.client.get(
            f"/api/admin/tasks/hourly-report/monthly-export/?year={now_ist.year}&month={now_ist.month}"
        )
        self.assertEqual(res_monthly.status_code, 200)
        wb_monthly = openpyxl.load_workbook(io.BytesIO(res_monthly.content))
        ws2 = wb_monthly["DAILY HOURLY TASK REPORT"]
        matched_monthly = [
            [ws2.cell(row=r, column=c).value for c in range(6, 11)]
            for r in range(1, ws2.max_row + 1)
            if ws2.cell(row=r, column=8).value == "Build Pivot Table"
        ]
        self.assertEqual(len(matched_monthly), 1)
        self.assertEqual(matched_monthly[0], ["Alpha Analytics", "Export Subsystem", "Build Pivot Table", "-", "Quarterly metrics"])

    def test_monthly_summary_full_half_absent_days_presence_rules(self):
        """
        Verifies Sheet 1 Total Half Days, Total Working Days, Total Absent Days & TOTAL row:
        - 9h presence (8h work + 1h break) -> Full Day
        - 6h presence (5h work + 1h break, or 6h work) -> Half Day
        - 4h presence (3h work + 1h break, or 4h work) -> Absent (NOT half day / NOT working day)
        """
        year, month = 2026, 10
        now_utc = datetime(year, month, 20, 12, 0, tzinfo=IST_TZ).astimezone(timezone.utc)

        def add_attendance(user, day, work_h, break_h):
            s = datetime(year, month, day, 10, 0, tzinfo=IST_TZ)
            TimeEvent.objects.create(event_id=f"EV-{uuid.uuid4().hex[:8]}", user_id=user.id, event_type="START_WORK", timestamp=iso_utc(s))
            if break_h > 0:
                b_s = s + timedelta(hours=work_h)
                b_e = b_s + timedelta(hours=break_h)
                TimeEvent.objects.create(event_id=f"EV-{uuid.uuid4().hex[:8]}", user_id=user.id, event_type="START_BREAK", timestamp=iso_utc(b_s))
                TimeEvent.objects.create(event_id=f"EV-{uuid.uuid4().hex[:8]}", user_id=user.id, event_type="RESUME_WORK", timestamp=iso_utc(b_e))
                end_dt = b_e
            else:
                end_dt = s + timedelta(hours=work_h)
            TimeEvent.objects.create(event_id=f"EV-{uuid.uuid4().hex[:8]}", user_id=user.id, event_type="END_WORK", timestamp=iso_utc(end_dt))

        # Alice:
        # Oct 1 (Thu): 8h work + 1h break = 9h presence -> Full Day
        add_attendance(self.emp_alice, 1, 8, 1)
        # Oct 2 (Fri): 5h work + 1h break = 6h presence -> Half Day
        add_attendance(self.emp_alice, 2, 5, 1)
        # Oct 5 (Mon): 3h work + 1h break = 4h presence -> Absent (< 5h)
        add_attendance(self.emp_alice, 5, 3, 1)
        # Oct 6 (Tue): 6h task work (no TimeEvent) -> Half Day
        s_oct6 = datetime(year, month, 6, 10, 0, tzinfo=IST_TZ)
        e_oct6 = datetime(year, month, 6, 16, 0, tzinfo=IST_TZ)
        TaskLog.objects.create(
            task_id="tl-half-oct6",
            user_id=self.emp_alice.id,
            date="2026-10-06",
            project_name=self.proj_alpha.name,
            task_name="Half Day Task",
            status="ENDED",
            start_time=iso_utc(s_oct6),
            end_time=iso_utc(e_oct6),
            duration_seconds=21600,
            work_segments=[{"start_time": iso_utc(s_oct6), "end_time": iso_utc(e_oct6), "duration_seconds": 21600}],
        )
        # Oct 7 (Wed): 4h task work (no TimeEvent) -> Absent (< 5h)
        s_oct7 = datetime(year, month, 7, 10, 0, tzinfo=IST_TZ)
        e_oct7 = datetime(year, month, 7, 14, 0, tzinfo=IST_TZ)
        TaskLog.objects.create(
            task_id="tl-abs-oct7",
            user_id=self.emp_alice.id,
            date="2026-10-07",
            project_name=self.proj_alpha.name,
            task_name="Short Task",
            status="ENDED",
            start_time=iso_utc(s_oct7),
            end_time=iso_utc(e_oct7),
            duration_seconds=14400,
            work_segments=[{"start_time": iso_utc(s_oct7), "end_time": iso_utc(e_oct7), "duration_seconds": 14400}],
        )

        # Bob: Oct 1 -> 9h presence (Full Day), Oct 2 -> 6h presence (Half Day)
        add_attendance(self.emp_bob, 1, 8, 1)
        add_attendance(self.emp_bob, 2, 5, 1)

        report_data = build_monthly_hourly_report_data(year=year, month=month, now_utc=now_utc)
        wb_bytes = generate_monthly_hourly_workbook_bytes(report_data)
        wb = openpyxl.load_workbook(io.BytesIO(wb_bytes))
        ws1 = wb["MONTHLY SUMMARY"]

        # Header order check
        self.assertEqual(ws1.cell(row=4, column=5).value, "Total Working Days")
        self.assertEqual(ws1.cell(row=4, column=6).value, "Total Absent Days")
        self.assertEqual(ws1.cell(row=4, column=7).value, "Total Half Days")

        # Elapsed weekdays Oct 1..20 = 14
        alice_row = next(r for r in range(5, ws1.max_row) if ws1.cell(row=r, column=1).value == "MHR001")
        self.assertEqual(ws1.cell(row=alice_row, column=5).value, 1)   # Full Days
        self.assertEqual(ws1.cell(row=alice_row, column=6).value, 11)  # Absent Days (Oct 5, 7 + 9 unlogged weekdays)
        self.assertEqual(ws1.cell(row=alice_row, column=7).value, 2)   # Half Days (Oct 2, Oct 6)

        bob_row = next(r for r in range(5, ws1.max_row) if ws1.cell(row=r, column=1).value == "MHR002")
        self.assertEqual(bob_row != alice_row, True)
        self.assertEqual(ws1.cell(row=bob_row, column=5).value, 1)
        self.assertEqual(ws1.cell(row=bob_row, column=6).value, 12)
        self.assertEqual(ws1.cell(row=bob_row, column=7).value, 1)

        # Bottom TOTAL row sums
        tot_row = ws1.max_row
        self.assertEqual(ws1.cell(row=tot_row, column=1).value, "TOTAL")
        self.assertEqual(ws1.cell(row=tot_row, column=5).value, 2)
        self.assertEqual(ws1.cell(row=tot_row, column=6).value, 23)
        self.assertEqual(ws1.cell(row=tot_row, column=7).value, 3)

    def test_gbtt_gap_between_two_tasks_scenarios(self):
        """
        Verifies Sheet 2 GBTT (Gap Between Two Tasks):
        - First task of employee's day -> '-'
        - Back-to-back (10:00 end -> 10:00 start) -> '0 sec'
        - 10:00 end -> 10:15 start -> '15 min'
        - 10:00 end -> 11:05 start -> '1 hr 5 min'
        - Seconds precision -> '12 min 30 sec' and '30 sec'
        - Overlapping task -> '0 sec' (no negative durations; no false idle gap for subsequent task)
        - 'No recorded activity' rows -> '-'
        - Independent per employee and per date
        """
        year, month = 2026, 10
        now_utc = datetime(year, month, 10, 12, 0, tzinfo=IST_TZ).astimezone(timezone.utc)

        def make_tl(tid, user, day, s_tuple, e_tuple, task_name):
            s_dt = datetime(year, month, day, *s_tuple, tzinfo=IST_TZ)
            e_dt = datetime(year, month, day, *e_tuple, tzinfo=IST_TZ)
            dur = int((e_dt - s_dt).total_seconds())
            TaskLog.objects.create(
                task_id=tid,
                user_id=user.id,
                employee_id=user.employee_id,
                employee_name=f"{user.first_name} {user.last_name}",
                date=f"2026-10-{day:02d}",
                project_name=self.proj_alpha.name,
                task_name=task_name,
                description=f"Desc for {task_name}",
                status="ENDED",
                start_time=iso_utc(s_dt),
                end_time=iso_utc(e_dt),
                duration_seconds=dur,
                work_segments=[{"start_time": iso_utc(s_dt), "end_time": iso_utc(e_dt), "duration_seconds": dur}],
            )

        # Oct 1 — Alice:
        make_tl("g1", self.emp_alice, 1, (9, 0, 0), (10, 0, 0), "Task 1 First")            # -> '-'
        make_tl("g2", self.emp_alice, 1, (10, 0, 0), (10, 10, 0), "Task 2 BackToBack")      # -> '0 sec'
        make_tl("g3", self.emp_alice, 1, (10, 25, 0), (10, 30, 0), "Task 3 FifteenMin")     # -> '15 min'
        make_tl("g4", self.emp_alice, 1, (11, 35, 0), (11, 40, 0), "Task 4 OneHrFive")      # -> '1 hr 5 min'
        make_tl("g5", self.emp_alice, 1, (11, 52, 30), (12, 10, 0), "Task 5 TwelveThirty")  # -> '12 min 30 sec'
        make_tl("g6", self.emp_alice, 1, (12, 5, 0), (12, 20, 0), "Task 6 Overlap")         # -> '0 sec' (overlaps Task 5)
        make_tl("g7", self.emp_alice, 1, (12, 20, 30), (12, 35, 0), "Task 7 ThirtySec")     # -> '30 sec' (from 12:20:00!)

        # Oct 1 — Bob (must NOT compute gap from Alice's tasks!)
        make_tl("gb1", self.emp_bob, 1, (10, 30, 0), (11, 0, 0), "Bob First")               # -> '-'
        make_tl("gb2", self.emp_bob, 1, (11, 15, 0), (11, 45, 0), "Bob Second")             # -> '15 min'

        # Oct 2 — Alice (new date -> resets to '-')
        make_tl("g8", self.emp_alice, 2, (10, 0, 0), (10, 45, 0), "Alice Next Day")         # -> '-'

        report_data = build_monthly_hourly_report_data(year=year, month=month, now_utc=now_utc)
        wb_bytes = generate_monthly_hourly_workbook_bytes(report_data)
        wb = openpyxl.load_workbook(io.BytesIO(wb_bytes))
        ws2 = wb["DAILY HOURLY TASK REPORT"]

        # Map task rows by (task_name) and check exact GBTT column (col 9, right after col 8 Task Name & before col 10 Task Description)
        gbtt_by_task = {}
        empty_row_gbtts = []
        for r in range(1, ws2.max_row + 1):
            t_name = ws2.cell(row=r, column=8).value
            emp_name = ws2.cell(row=r, column=4).value
            gbtt_val = ws2.cell(row=r, column=9).value
            desc_val = ws2.cell(row=r, column=10).value
            if emp_name in ("No recorded activity", "No recorded activity for this date"):
                empty_row_gbtts.append(gbtt_val)
            elif t_name and t_name != "Task Name":
                gbtt_by_task.setdefault(t_name, []).append((gbtt_val, desc_val))

        self.assertEqual(gbtt_by_task["Task 1 First"], [("-", "Desc for Task 1 First")])
        self.assertEqual(gbtt_by_task["Task 2 BackToBack"], [("0 sec", "Desc for Task 2 BackToBack")])
        self.assertEqual(gbtt_by_task["Task 3 FifteenMin"], [("15 min", "Desc for Task 3 FifteenMin")])
        self.assertEqual(gbtt_by_task["Task 4 OneHrFive"], [("1 hr 5 min", "Desc for Task 4 OneHrFive")])
        # Task 5 spans 11-12 PM and 12-1 PM -> both slot rows retain actual timestamp-derived GBTT '12 min 30 sec'
        self.assertEqual(
            gbtt_by_task["Task 5 TwelveThirty"],
            [("12 min 30 sec", "Desc for Task 5 TwelveThirty"), ("12 min 30 sec", "Desc for Task 5 TwelveThirty")],
        )
        self.assertEqual(gbtt_by_task["Task 6 Overlap"], [("0 sec", "Desc for Task 6 Overlap")])
        self.assertEqual(gbtt_by_task["Task 7 ThirtySec"], [("30 sec", "Desc for Task 7 ThirtySec")])

        self.assertEqual(gbtt_by_task["Bob First"], [("-", "Desc for Bob First")])
        self.assertEqual(gbtt_by_task["Bob Second"], [("15 min", "Desc for Bob Second")])
        self.assertEqual(gbtt_by_task["Alice Next Day"], [("-", "Desc for Alice Next Day")])

        self.assertGreater(len(empty_row_gbtts), 0)
        self.assertTrue(all(v == "-" for v in empty_row_gbtts))
