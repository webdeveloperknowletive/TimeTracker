"""
Monthly Date-Wise Hourly Employee Task Report builder and Excel (.xlsx) exporter.

Produces a multi-sheet openpyxl workbook for a given (year, month) in the configured
workspace timezone (default Asia/Kolkata):
  - Sheet 1: MONTHLY SUMMARY (per-employee KPIs + overall summary row)
  - Sheet 2: DAILY HOURLY TASK REPORT (date-wise sections covering every calendar
             day in the month with hourly slot rows)

Uses bulk database queries (no N+1 queries) across TaskLog, WorkSession,
ProjectTask, Project, TimesheetEntry, TimeEvent, and User.
"""

import calendar
import io
import zoneinfo
from datetime import date, datetime, timedelta, timezone

import openpyxl
from django.db import models
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side

from .constants import REQUIRED_WORK_SECONDS
from .storage_adapter import storage
from .models import Project, ProjectTask, TaskLog, TimeEvent, TimesheetEntry, User, WorkSession
from .shift_utils import IST_TZ, get_employee_shift_for_date

HALF_DAY_THRESHOLD_SECONDS = 5 * 3600  # 5 hours (18,000 seconds)


def _safe_parse_utc(ts_str):
    if not ts_str:
        return None
    cleaned = str(ts_str).replace("Z", "+00:00")
    try:
        dt = datetime.fromisoformat(cleaned)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except Exception:
        return None


def _format_duration(sec):
    sec = max(0, int(sec or 0))
    h = sec // 3600
    m = (sec % 3600) // 60
    s = sec % 60
    if h > 0:
        if m > 0 and s > 0:
            return f"{h} hr {m} min {s} sec"
        if m > 0:
            return f"{h} hr {m} min"
        if s > 0:
            return f"{h} hr {s} sec"
        return f"{h} hr"
    if m > 0:
        if s > 0:
            return f"{m} min {s} sec"
        return f"{m} min"
    return f"{s} sec"


def _merge_intervals(intervals):
    valid = [(s, e) for s, e in intervals if s and e and e > s]
    if not valid:
        return []
    valid.sort(key=lambda x: x[0])
    merged = [[valid[0][0], valid[0][1]]]
    for s, e in valid[1:]:
        if s <= merged[-1][1]:
            if e > merged[-1][1]:
                merged[-1][1] = e
        else:
            merged.append([s, e])
    return [(a, b) for a, b in merged]


def _subtract_intervals(base_intervals, break_intervals):
    """Subtracts break intervals from base work intervals, preserving order."""
    merged_base = _merge_intervals(base_intervals)
    if not merged_base:
        return []
    breaks = _merge_intervals(break_intervals)
    if not breaks:
        return merged_base

    result = []
    for s, e in merged_base:
        cur_s = s
        for bs, be in breaks:
            if be <= cur_s:
                continue
            if bs >= e:
                break
            if bs > cur_s:
                result.append((cur_s, bs))
            cur_s = max(cur_s, be)
            if cur_s >= e:
                break
        if cur_s < e:
            result.append((cur_s, e))
    return result


def _format_slot_hour(hr):
    v = hr % 12
    if v == 0:
        v = 12
    ap = "AM" if (hr < 12 or hr == 24) else "PM"
    return f"{v}:00 {ap}"


def _build_user_attendance_for_month(
    scoped_users,
    entries_by_user_date,
    month_start_utc,
    month_end_utc,
    now_utc,
    ws_tz,
):
    """
    Bulk-fetches TimeEvent rows once for all scoped users and extracts:
    - user_works_all[uid]: merged active attendance work intervals (UTC)
    - user_breaks_all[uid]: merged break intervals (UTC) to exclude from task spans
    - user_month_break_seconds[uid]: clipped break seconds inside [month_start_utc, month_end_utc]
    - user_work_dates[uid]: set of local dates with START_WORK inside the target month
    - user_end_work_times[uid][local_date]: latest END_WORK UTC timestamp for that shift date
    """
    user_ids = [u.id for u in scoped_users]
    users_by_id = {u.id: u for u in scoped_users}

    user_works_all = {uid: [] for uid in user_ids}
    user_breaks_all = {uid: [] for uid in user_ids}
    user_month_break_seconds = {uid: 0 for uid in user_ids}
    user_work_dates = {uid: set() for uid in user_ids}
    user_end_work_times = {uid: {} for uid in user_ids}

    if not user_ids:
        return user_works_all, user_breaks_all, user_month_break_seconds, user_work_dates, user_end_work_times

    # Fetch from 1 day prior to month_start up to 1 day after month_end to capture overnight boundaries cleanly
    query_start_iso = (month_start_utc - timedelta(days=1)).isoformat()
    query_end_iso = (month_end_utc + timedelta(days=1)).isoformat()

    events_qs = TimeEvent.objects.filter(
        user_id__in=user_ids,
        timestamp__gte=query_start_iso,
        timestamp__lte=query_end_iso,
    ).order_by("timestamp")

    events_by_user = {uid: [] for uid in user_ids}
    for ev in events_qs:
        dt = _safe_parse_utc(ev.timestamp)
        if dt:
            events_by_user.setdefault(ev.user_id, []).append((dt, ev.event_type))

    for uid, ev_list in events_by_user.items():
        ev_list.sort(key=lambda x: x[0])
        u = users_by_id.get(uid)
        state = "IDLE"
        work_start = None
        break_start = None
        active_shift_date = None
        raw_works = []
        raw_breaks = []

        for dt, ev_type in ev_list:
            ev_local_date = dt.astimezone(ws_tz).date()
            if ev_type == "START_WORK":
                if month_start_utc <= dt < month_end_utc:
                    user_work_dates[uid].add(ev_local_date)
                active_shift_date = ev_local_date
                if state == "BREAK" and break_start and dt > break_start:
                    raw_breaks.append((break_start, dt))
                break_start = None
                if state != "WORKING" or work_start is None:
                    work_start = dt
                state = "WORKING"
            elif ev_type == "START_BREAK":
                if state == "WORKING" and work_start and dt > work_start:
                    raw_works.append((work_start, dt))
                work_start = None
                if state == "BREAK" and break_start and dt > break_start:
                    raw_breaks.append((break_start, dt))
                break_start = dt
                state = "BREAK"
            elif ev_type == "RESUME_WORK":
                if state == "BREAK" and break_start and dt > break_start:
                    raw_breaks.append((break_start, dt))
                break_start = None
                if state != "WORKING" or work_start is None:
                    work_start = dt
                state = "WORKING"
            elif ev_type == "END_WORK":
                if state == "WORKING" and work_start and dt > work_start:
                    raw_works.append((work_start, dt))
                work_start = None
                if state == "BREAK" and break_start and dt > break_start:
                    raw_breaks.append((break_start, dt))
                break_start = None
                state = "IDLE"
                shift_date = active_shift_date or ev_local_date
                prev_end = user_end_work_times[uid].get(shift_date)
                if prev_end is None or dt > prev_end:
                    user_end_work_times[uid][shift_date] = dt

        # Cap open WORK or BREAK segment at min(now_utc, shift.slot_out_dt)
        if state == "WORKING" and work_start and u is not None:
            w_date = active_shift_date or work_start.astimezone(ws_tz).date()
            w_shift = get_employee_shift_for_date(
                u, w_date, entry_override=entries_by_user_date.get((uid, w_date.isoformat()), {})
            )
            w_cap = min(now_utc, w_shift.slot_out_dt.astimezone(timezone.utc))
            if w_cap > work_start:
                raw_works.append((work_start, w_cap))
        elif state == "BREAK" and break_start and u is not None:
            b_date = active_shift_date or break_start.astimezone(ws_tz).date()
            b_shift = get_employee_shift_for_date(
                u, b_date, entry_override=entries_by_user_date.get((uid, b_date.isoformat()), {})
            )
            b_cap = min(now_utc, b_shift.slot_out_dt.astimezone(timezone.utc))
            if b_cap > break_start:
                raw_breaks.append((break_start, b_cap))

        user_works_all[uid] = _merge_intervals(raw_works)
        merged_breaks = _merge_intervals(raw_breaks)
        user_breaks_all[uid] = merged_breaks

        month_break_secs = 0
        for bs, be in merged_breaks:
            cs = max(bs, month_start_utc)
            ce = min(be, month_end_utc)
            if ce > cs:
                month_break_secs += int((ce - cs).total_seconds())
        user_month_break_seconds[uid] = month_break_secs

    return user_works_all, user_breaks_all, user_month_break_seconds, user_work_dates, user_end_work_times


def _resolve_scoped_employees(employee_filter_val):
    all_emps = User.objects.filter(role="EMPLOYEE").order_by("first_name", "last_name", "id")
    if employee_filter_val and employee_filter_val.lower() != "all":
        if employee_filter_val.isdigit():
            matched = all_emps.filter(
                models.Q(id=int(employee_filter_val)) | models.Q(employee_id=employee_filter_val)
            ).first()
        else:
            matched = all_emps.filter(employee_id__iexact=employee_filter_val).first()
        return ([matched] if matched else []), True
    # Default: all active employees (plus any historical inactive employees with logs added later)
    return list(all_emps), False


def build_monthly_hourly_report_data(
    year,
    month,
    employee_id=None,
    project=None,
    now_utc=None,
):
    """
    Builds structured monthly summary + date-wise hourly task report data for `(year, month)`.
    """
    try:
        settings_tz_str = storage.get_settings().get("timezone") or "Asia/Kolkata"
        ws_tz = zoneinfo.ZoneInfo(settings_tz_str)
    except Exception:
        settings_tz_str = "Asia/Kolkata"
        ws_tz = IST_TZ

    if now_utc is None:
        now_utc = datetime.now(timezone.utc)
    now_local = now_utc.astimezone(ws_tz)

    num_days = calendar.monthrange(year, month)[1]
    month_dates = [date(year, month, d) for d in range(1, num_days + 1)]
    month_start_str = month_dates[0].isoformat()
    month_end_str = month_dates[-1].isoformat()
    month_name = month_dates[0].strftime("%B %Y")

    month_start_local = datetime(year, month, 1, 0, 0, 0, tzinfo=ws_tz)
    month_end_local = month_start_local + timedelta(days=num_days)
    month_start_utc = month_start_local.astimezone(timezone.utc)
    month_end_utc = month_end_local.astimezone(timezone.utc)
    month_start_iso = month_start_utc.isoformat().replace("+00:00", "Z")
    month_end_iso = month_end_utc.isoformat().replace("+00:00", "Z")

    emp_filter_val = (employee_id or "").strip()
    project_filter_val = (project or "").strip()
    if project_filter_val.lower() == "all":
        project_filter_val = ""

    scoped_employees, is_single_emp_filter = _resolve_scoped_employees(emp_filter_val)
    scoped_user_ids = [u.id for u in scoped_employees]
    users_map = {u.id: u for u in scoped_employees}

    # Resolve project filter if a project_id or name was passed
    matched_project = None
    if project_filter_val:
        matched_project = Project.objects.filter(
            models.Q(project_id=project_filter_val) | models.Q(name__iexact=project_filter_val)
        ).first()

    # Bulk-load TimesheetEntry snapshots for the month (and 1 day before for overnight shifts)
    prev_day_str = (month_dates[0] - timedelta(days=1)).isoformat()
    ts_entries = TimesheetEntry.objects.filter(
        user_id__in=scoped_user_ids,
        date__gte=prev_day_str,
        date__lte=month_end_str,
    )
    entries_by_user_date = {(e.user_id, e.date): e for e in ts_entries}

    # Pre-resolve employee shifts for every date in month + prev_day (cached in memory, 0 DB hits)
    emp_shifts_by_user_date = {}
    for u in scoped_employees:
        prev_d = month_dates[0] - timedelta(days=1)
        emp_shifts_by_user_date[(u.id, prev_d)] = get_employee_shift_for_date(
            u, prev_d, entry_override=entries_by_user_date.get((u.id, prev_d.isoformat()), {})
        )
        for d_obj in month_dates:
            emp_shifts_by_user_date[(u.id, d_obj)] = get_employee_shift_for_date(
                u, d_obj, entry_override=entries_by_user_date.get((u.id, d_obj.isoformat()), {})
            )

    # Bulk-load TimeEvent attendance/breaks
    (
        user_works_all,
        user_breaks_all,
        user_month_break_seconds,
        user_work_dates,
        user_end_work_times,
    ) = _build_user_attendance_for_month(
        scoped_employees,
        entries_by_user_date,
        month_start_utc,
        month_end_utc,
        now_utc,
        ws_tz,
    )

    # Bulk-load TaskLog records overlapping the month
    if not scoped_user_ids:
        all_task_logs = []
        all_work_sessions = []
    else:
        tasks_qs = TaskLog.objects.filter(user_id__in=scoped_user_ids).filter(
            models.Q(date__gte=month_start_str, date__lte=month_end_str)
            | (
                models.Q(start_time__lt=month_end_iso)
                & (models.Q(end_time__isnull=True) | models.Q(end_time__gte=month_start_iso))
            )
            | models.Q(completed_at__gte=month_start_iso, completed_at__lt=month_end_iso)
        )
        if matched_project:
            tasks_qs = tasks_qs.filter(
                models.Q(project_id=matched_project.project_id)
                | models.Q(project_name__iexact=matched_project.name)
            )
        elif project_filter_val:
            tasks_qs = tasks_qs.filter(project_name__icontains=project_filter_val)
        all_task_logs = list(tasks_qs.order_by("start_time"))

        # Bulk-load WorkSession records overlapping the month
        ws_qs = WorkSession.objects.select_related("task", "task__project", "task__module", "user").filter(
            user_id__in=scoped_user_ids
        ).filter(
            models.Q(date__gte=month_start_str, date__lte=month_end_str)
            | (
                models.Q(start_time__lt=month_end_iso)
                & (models.Q(end_time__isnull=True) | models.Q(end_time__gte=month_start_iso))
            )
        )
        if matched_project:
            ws_qs = ws_qs.filter(
                models.Q(task__project_id=matched_project.project_id)
                | models.Q(task__project__name__iexact=matched_project.name)
            )
        elif project_filter_val:
            ws_qs = ws_qs.filter(task__project__name__icontains=project_filter_val)
        all_work_sessions = list(ws_qs.order_by("start_time"))

    # Index WorkSessions by task_log_id so we avoid duplicate counting while still enriching/including orphans
    ws_by_task_log_id = {}
    orphan_work_sessions = []
    seen_task_log_ids = {t.task_id for t in all_task_logs}
    for ws in all_work_sessions:
        if ws.task_log_id:
            ws_by_task_log_id[ws.task_log_id] = ws
            if ws.task_log_id not in seen_task_log_ids:
                orphan_work_sessions.append(ws)
        else:
            orphan_work_sessions.append(ws)

    # Also build ProjectTask lookup for status/completion accuracy in 1 query
    pt_ids = {t.project_task_id for t in all_task_logs if t.project_task_id}
    pt_ids.update(ws.task_id for ws in all_work_sessions if ws.task_id)
    project_tasks_map = {}
    if pt_ids:
        for p_task in ProjectTask.objects.select_related("project", "module").filter(task_id__in=pt_ids):
            project_tasks_map[p_task.task_id] = p_task

    def _compute_open_end_cap(uid, cur_start_dt):
        s_date = cur_start_dt.astimezone(ws_tz).date()
        u_obj = users_map.get(uid)
        shift_obj = emp_shifts_by_user_date.get((uid, s_date))
        if shift_obj is None and u_obj is not None:
            shift_obj = get_employee_shift_for_date(
                u_obj, s_date, entry_override=entries_by_user_date.get((uid, s_date.isoformat()), {})
            )
        cap = now_utc
        if shift_obj is not None:
            shift_out_utc = shift_obj.slot_out_dt.astimezone(timezone.utc)
            if cur_start_dt < shift_out_utc:
                cap = min(cap, shift_out_utc)
            else:
                # Active segment already past scheduled shift end -> do not fabricate post-shift hours
                return cur_start_dt
        end_work_dt = user_end_work_times.get(uid, {}).get(s_date)
        if end_work_dt and end_work_dt >= cur_start_dt:
            cap = min(cap, end_work_dt)
        return max(cur_start_dt, cap)

    def _build_prepared_record(
        uid,
        stable_id,
        project_name,
        module_name,
        task_name,
        description,
        status,
        raw_segments,
        start_str,
        end_str,
        cur_seg_start_str,
        duration_seconds,
        completed_at_str,
        is_explicit_completed,
        is_project_task,
        source_label,
        session_is_live=False,
    ):
        u = users_map.get(uid)
        emp_code = (u.employee_id if (u and u.employee_id) else None) or (
            f"EMP{uid:03d}" if uid else "-"
        )
        emp_name = (
            f"{u.first_name} {u.last_name}".strip() or u.username
            if u
            else f"User {uid}"
        )
        emp_dept = (u.department or "General") if u else "-"
        emp_desig = (getattr(u, "designation", "") or "-") if u else "-"

        user_breaks = user_breaks_all.get(uid, [])
        exact_intervals = []
        accuracy = "exact"
        has_live = False

        if isinstance(raw_segments, list):
            for seg in raw_segments:
                if isinstance(seg, dict):
                    s_dt = _safe_parse_utc(seg.get("start_time"))
                    e_dt = _safe_parse_utc(seg.get("end_time"))
                    if s_dt and e_dt and e_dt > s_dt:
                        exact_intervals.append((s_dt, e_dt))

        if session_is_live:
            cur_start_dt = _safe_parse_utc(cur_seg_start_str or start_str)
            if cur_start_dt:
                cur_end_dt = _compute_open_end_cap(uid, cur_start_dt)
                if cur_end_dt > cur_start_dt:
                    exact_intervals.append((cur_start_dt, cur_end_dt))
                    has_live = True

        final_intervals = []  # list of dicts: {start, end, ratio, accuracy, source_note}
        if exact_intervals:
            clean_intervals = _subtract_intervals(exact_intervals, user_breaks)
            note = (
                f"Exact (Live Session · {source_label})"
                if has_live
                else f"Exact (Recorded Segments · {source_label})"
            )
            for s_dt, e_dt in clean_intervals:
                final_intervals.append({
                    "start": s_dt,
                    "end": e_dt,
                    "ratio": 1.0,
                    "accuracy": "exact",
                    "source_note": note,
                })
        else:
            s_dt = _safe_parse_utc(start_str)
            e_dt = _safe_parse_utc(end_str)
            if not e_dt and s_dt and (duration_seconds or 0) > 0:
                shift_cap = _compute_open_end_cap(uid, s_dt)
                e_dt = min(s_dt + timedelta(seconds=duration_seconds), shift_cap)
            if s_dt and e_dt and e_dt > s_dt:
                clean_intervals = _subtract_intervals([(s_dt, e_dt)], user_breaks)
                clean_span = sum((b - a).total_seconds() for a, b in clean_intervals)
                dur_sec = duration_seconds or 0
                ratio = 1.0
                if dur_sec > 0 and clean_span > 0 and dur_sec < clean_span and abs(dur_sec - clean_span) > 60:
                    ratio = min(1.0, dur_sec / clean_span)
                accuracy = "estimated"
                for a_dt, b_dt in clean_intervals:
                    final_intervals.append({
                        "start": a_dt,
                        "end": b_dt,
                        "ratio": ratio,
                        "accuracy": accuracy,
                        "source_note": f"Estimated (Start/End Span · {source_label})",
                    })

        is_completed = False
        comp_dt = None
        if completed_at_str:
            comp_dt = _safe_parse_utc(completed_at_str)
            is_completed = bool(is_explicit_completed or status == "COMPLETED")
        elif status == "COMPLETED" and not is_project_task:
            comp_dt = _safe_parse_utc(end_str)
            is_completed = bool(comp_dt)

        clean_mod_name = (module_name or "").strip() or "Unassigned"

        return {
            "user_id": uid,
            "employee_id": emp_code,
            "employee_name": emp_name,
            "department": emp_dept,
            "designation": emp_desig,
            "stable_id": stable_id,
            "project_name": project_name or "General",
            "module_name": clean_mod_name,
            "task_name": task_name or "Untitled Task",
            "description": description or "",
            "status": status or "ENDED",
            "intervals": final_intervals,
            "is_completed": is_completed,
            "completion_dt": comp_dt,
            "source_label": source_label,
        }

    prepared_tasks = []
    for t in all_task_logs:
        linked_ws = ws_by_task_log_id.get(t.task_id)
        linked_pt = project_tasks_map.get(t.project_task_id) if t.project_task_id else None

        raw_segs = t.work_segments if isinstance(t.work_segments, list) and t.work_segments else (
            linked_ws.work_segments if (linked_ws and isinstance(linked_ws.work_segments, list)) else []
        )
        source_lbl = "WorkSession / TaskLog" if linked_ws else "TaskLog"

        # Prefer ProjectTask explicit completion / status when linked
        comp_at_str = t.completed_at
        is_exp_comp = t.is_explicit_completed
        eff_status = t.status
        mod_name_resolved = (t.module_name or "").strip()
        if linked_pt:
            if linked_pt.status == "COMPLETED" and linked_pt.completed_at:
                comp_at_str = comp_at_str or linked_pt.completed_at.isoformat()
                is_exp_comp = True
            proj_name_resolved = linked_pt.project.name if linked_pt.project else (t.project_name or "General")
            if not mod_name_resolved:
                mod_name_resolved = (
                    (linked_pt.module.name if linked_pt.module else "")
                    or (linked_pt.module_name or "")
                ).strip()
            task_name_resolved = t.task_name or linked_pt.title
            desc_resolved = t.description or linked_pt.description or ""
        else:
            proj_name_resolved = t.project_name or "General"
            task_name_resolved = t.task_name or "Untitled Task"
            desc_resolved = t.description or ""

        prepared_tasks.append(
            _build_prepared_record(
                uid=t.user_id,
                stable_id=t.project_task_id or t.task_id,
                project_name=proj_name_resolved,
                module_name=mod_name_resolved or "Unassigned",
                task_name=task_name_resolved,
                description=desc_resolved,
                status=eff_status,
                raw_segments=raw_segs,
                start_str=t.start_time,
                end_str=t.end_time,
                cur_seg_start_str=t.current_segment_start or (linked_ws.current_segment_start if linked_ws else None),
                duration_seconds=t.duration_seconds,
                completed_at_str=comp_at_str,
                is_explicit_completed=is_exp_comp,
                is_project_task=bool(t.project_task_id),
                source_label=source_lbl,
                session_is_live=(t.status == "IN_PROGRESS"),
            )
        )

    for ws in orphan_work_sessions:
        p_task = ws.task
        proj_name_resolved = p_task.project.name if (p_task and p_task.project) else "General"
        mod_name_resolved = (
            ((p_task.module.name if p_task.module else "") or (p_task.module_name or "")).strip()
            if p_task
            else ""
        )
        task_name_resolved = p_task.title if p_task else "Untitled Task"
        desc_resolved = p_task.description if p_task else ""
        comp_at_str = p_task.completed_at.isoformat() if (p_task and p_task.completed_at) else None
        is_exp_comp = bool(p_task and p_task.status == "COMPLETED")
        eff_status = p_task.status if p_task else ws.status
        prepared_tasks.append(
            _build_prepared_record(
                uid=ws.user_id,
                stable_id=ws.task_id or ws.session_id,
                project_name=proj_name_resolved,
                module_name=mod_name_resolved or "Unassigned",
                task_name=task_name_resolved,
                description=desc_resolved,
                status=eff_status,
                raw_segments=ws.work_segments if isinstance(ws.work_segments, list) else [],
                start_str=ws.start_time,
                end_str=ws.end_time,
                cur_seg_start_str=ws.current_segment_start,
                duration_seconds=ws.duration_seconds,
                completed_at_str=comp_at_str,
                is_explicit_completed=is_exp_comp,
                is_project_task=bool(ws.task_id),
                source_label="WorkSession",
                session_is_live=(ws.status == "IN_PROGRESS"),
            )
        )

    # Index prepared tasks by user for fast day & slot aggregation
    tasks_by_user = {uid: [] for uid in scoped_user_ids}
    for pt in prepared_tasks:
        tasks_by_user.setdefault(pt["user_id"], []).append(pt)

    # Employee-level monthly accumulators (for Sheet 1)
    today_local = now_local.date()

    emp_monthly = {}
    for u in scoped_employees:
        emp_monthly[u.id] = {
            "user_id": u.id,
            "employee_id": u.employee_id or f"EMP{u.id:03d}",
            "employee_name": f"{u.first_name} {u.last_name}".strip() or u.username,
            "department": u.department or "General",
            "designation": getattr(u, "designation", "") or "-",
            "is_active": u.is_active,
            "full_days": 0,
            "half_days": 0,
            "absent_days": 0,
            "working_dates": set(user_work_dates.get(u.id, set())) if not project_filter_val else set(),
            "attendance_dates": set(user_work_dates.get(u.id, set())),
            "worked_intervals_month": [],
            "worked_seconds_ratio_extra": 0,
            "tasks_worked_ids": set(),
            "tasks_completed_ids": set(),
            "projects_set": set(),
            "break_seconds": user_month_break_seconds.get(u.id, 0),
        }

    # Build date-wise sections (Sheet 2)
    daily_sections = []
    for day_date in month_dates:
        date_str = day_date.isoformat()
        day_start_local = datetime(day_date.year, day_date.month, day_date.day, 0, 0, 0, tzinfo=ws_tz)
        day_end_local = day_start_local + timedelta(days=1)
        day_start_utc = day_start_local.astimezone(timezone.utc)
        day_end_utc = day_end_local.astimezone(timezone.utc)

        # Collect tasks touching this day
        day_active_hours = set()
        day_user_day_intervals = {}  # uid -> list of exact/scaled clipped intervals on this day
        day_tasks_worked_ids = set()
        day_tasks_completed_ids = set()

        # Check all scoped tasks overlapping [day_start_utc, day_end_utc)
        candidate_tasks = []
        for pt in prepared_tasks:
            uid = pt["user_id"]
            touches_day = False
            day_ivs = []
            for iv in pt["intervals"]:
                cs = max(iv["start"], day_start_utc)
                ce = min(iv["end"], day_end_utc)
                if ce > cs:
                    touches_day = True
                    day_ivs.append({**iv, "start": cs, "end": ce})
                    # Record exact hours touched on this day
                    first_h = cs.astimezone(ws_tz).hour
                    last_dt_in = (ce - timedelta(microseconds=1)).astimezone(ws_tz)
                    last_h = last_dt_in.hour if last_dt_in.date() == day_date else 23
                    for hr in range(first_h, last_h + 1):
                        day_active_hours.add(hr)

            comp_dt = pt["completion_dt"]
            comp_today = bool(pt["is_completed"] and comp_dt and day_start_utc <= comp_dt < day_end_utc)
            if comp_today:
                touches_day = True
                day_active_hours.add(comp_dt.astimezone(ws_tz).hour)

            if touches_day:
                candidate_tasks.append((pt, day_ivs, comp_today))

        # Determine applicable shift hours on `day_date` across scoped employees
        shift_hours = set()
        active_or_shift_users = scoped_employees if not project_filter_val else [
            users_map[uid] for uid in {pt["user_id"] for pt, _, _ in candidate_tasks} if uid in users_map
        ]
        if is_single_emp_filter:
            active_or_shift_users = scoped_employees

        for u in active_or_shift_users:
            # Today's shift on day_date
            sh = emp_shifts_by_user_date.get((u.id, day_date))
            if sh:
                s_clip = max(sh.slot_in_dt, day_start_local)
                e_clip = min(sh.slot_out_dt, day_end_local)
                if e_clip > s_clip:
                    first_h = s_clip.hour
                    last_h = (e_clip - timedelta(microseconds=1)).hour
                    for hr in range(first_h, last_h + 1):
                        shift_hours.add(hr)
            # Previous day's overnight shift tail spilling into day_date
            prev_sh = emp_shifts_by_user_date.get((u.id, day_date - timedelta(days=1)))
            if prev_sh and prev_sh.is_overnight:
                s_clip = max(prev_sh.slot_in_dt, day_start_local)
                e_clip = min(prev_sh.slot_out_dt, day_end_local)
                if e_clip > s_clip:
                    first_h = s_clip.hour
                    last_h = (e_clip - timedelta(microseconds=1)).hour
                    for hr in range(first_h, last_h + 1):
                        shift_hours.add(hr)

        if not shift_hours:
            shift_hours = set(range(9, 20))

        slot_hours = sorted(shift_hours | day_active_hours)

        # Distribute tasks across slot_hours; aggregate by (hour, uid, stable_id) to avoid duplicate rows
        slots_out = []
        day_total_worked_seconds = 0
        # Track unique (uid, stable_id) interval unions per day for exact non-overlapping totals
        per_emp_raw_day_intervals = {}

        for pt, day_ivs, comp_today in candidate_tasks:
            uid = pt["user_id"]
            if pt["project_name"]:
                emp_monthly[uid]["projects_set"].add(pt["project_name"])
            if day_ivs:
                emp_monthly[uid]["working_dates"].add(day_date)
                emp_monthly[uid]["attendance_dates"].add(day_date)
                emp_monthly[uid]["tasks_worked_ids"].add(pt["stable_id"])
                day_tasks_worked_ids.add((uid, pt["stable_id"]))
            if comp_today:
                emp_monthly[uid]["tasks_worked_ids"].add(pt["stable_id"])
                emp_monthly[uid]["tasks_completed_ids"].add(pt["stable_id"])
                day_tasks_worked_ids.add((uid, pt["stable_id"]))
                day_tasks_completed_ids.add((uid, pt["stable_id"]))

            for iv in day_ivs:
                if iv["ratio"] == 1.0:
                    per_emp_raw_day_intervals.setdefault(uid, []).append((iv["start"], iv["end"]))
                    emp_monthly[uid]["worked_intervals_month"].append((iv["start"], iv["end"]))
                else:
                    # Estimated proportionally scaled duration
                    scaled_sec = int(round((iv["end"] - iv["start"]).total_seconds() * iv["ratio"]))
                    per_emp_raw_day_intervals.setdefault(f"{uid}_scaled", 0)
                    per_emp_raw_day_intervals[f"{uid}_scaled"] += scaled_sec
                    emp_monthly[uid]["worked_seconds_ratio_extra"] += scaled_sec

        # Compute exact non-overlapping day total worked seconds across employees
        # AND evaluate daily attendance classification (Full Day / Half Day / Absent) for elapsed days
        emp_day_task_work_secs = {}
        for uid in scoped_user_ids:
            merged_u_day = _merge_intervals(per_emp_raw_day_intervals.get(uid, []))
            u_task_secs = sum(int((b - a).total_seconds()) for a, b in merged_u_day)
            u_task_secs += per_emp_raw_day_intervals.get(f"{uid}_scaled", 0)
            day_total_worked_seconds += u_task_secs
            emp_day_task_work_secs[uid] = u_task_secs

        if day_date <= today_local:
            for uid in scoped_user_ids:
                # Clip attendance work & break intervals from TimeEvent to [day_start_utc, day_end_utc)
                att_w_clips = [
                    (max(s, day_start_utc), min(e, day_end_utc))
                    for s, e in user_works_all.get(uid, [])
                    if min(e, day_end_utc) > max(s, day_start_utc)
                ]
                att_work_secs = sum(int((b - a).total_seconds()) for a, b in _merge_intervals(att_w_clips))

                att_b_clips = [
                    (max(s, day_start_utc), min(e, day_end_utc))
                    for s, e in user_breaks_all.get(uid, [])
                    if min(e, day_end_utc) > max(s, day_start_utc)
                ]
                att_break_secs = sum(int((b - a).total_seconds()) for a, b in _merge_intervals(att_b_clips))

                task_secs = emp_day_task_work_secs.get(uid, 0)
                daily_work_secs = max(att_work_secs, task_secs)
                total_presence_secs = daily_work_secs + att_break_secs

                day_shift_obj = emp_shifts_by_user_date.get((uid, day_date))
                full_day_threshold = day_shift_obj.required_work_seconds if day_shift_obj else REQUIRED_WORK_SECONDS

                if total_presence_secs >= full_day_threshold:
                    emp_monthly[uid]["full_days"] += 1
                elif total_presence_secs >= HALF_DAY_THRESHOLD_SECONDS:
                    emp_monthly[uid]["half_days"] += 1
                elif day_date.weekday() < 5:
                    emp_monthly[uid]["absent_days"] += 1

        # Compute GBTT (Gap Between Two Tasks) per employee independently on this date,
        # sorted chronologically by actual task start timestamps (not Excel row order).
        emp_day_task_bounds = {}  # uid -> {stable_id: [min_start_utc, max_end_utc]}
        for pt, day_ivs, _ in candidate_tasks:
            if not day_ivs:
                continue
            uid = pt["user_id"]
            sid = pt["stable_id"]
            t_min_s = min(iv["start"] for iv in day_ivs)
            t_max_e = max(iv["end"] for iv in day_ivs)
            uid_map = emp_day_task_bounds.setdefault(uid, {})
            if sid not in uid_map:
                uid_map[sid] = [t_min_s, t_max_e]
            else:
                if t_min_s < uid_map[sid][0]:
                    uid_map[sid][0] = t_min_s
                if t_max_e > uid_map[sid][1]:
                    uid_map[sid][1] = t_max_e

        gbtt_by_user_task = {}
        for uid, sid_bounds in emp_day_task_bounds.items():
            ordered_tasks = sorted(
                ((bounds[0], bounds[1], sid) for sid, bounds in sid_bounds.items()),
                key=lambda item: (item[0], item[1], item[2]),
            )
            running_max_end = None
            for idx_t, (t_start, t_end, sid) in enumerate(ordered_tasks):
                if idx_t == 0 or running_max_end is None:
                    gbtt_by_user_task[(uid, sid)] = "-"
                    running_max_end = t_end
                else:
                    gap_secs = max(0, int((t_start - running_max_end).total_seconds()))
                    gbtt_by_user_task[(uid, sid)] = _format_duration(gap_secs)
                    if t_end > running_max_end:
                        running_max_end = t_end

        for h in slot_hours:
            slot_start_local = datetime(day_date.year, day_date.month, day_date.day, h, 0, 0, tzinfo=ws_tz)
            slot_end_local = slot_start_local + timedelta(hours=1)
            slot_start_utc = slot_start_local.astimezone(timezone.utc)
            slot_end_utc = slot_end_local.astimezone(timezone.utc)
            slot_label = f"{_format_slot_hour(h)}–{_format_slot_hour(h + 1)}"

            slot_grouped = {}  # (uid, stable_id) -> aggregated row
            for pt, day_ivs, comp_today in candidate_tasks:
                uid = pt["user_id"]
                task_slot_exact_ivs = []
                task_slot_scaled_sec = 0
                accuracies = set()
                source_notes = set()

                for iv in day_ivs:
                    ov_s = max(iv["start"], slot_start_utc)
                    ov_e = min(iv["end"], slot_end_utc)
                    if ov_e > ov_s:
                        if iv["ratio"] == 1.0:
                            task_slot_exact_ivs.append((ov_s, ov_e))
                        else:
                            task_slot_scaled_sec += int(round((ov_e - ov_s).total_seconds() * iv["ratio"]))
                        accuracies.add(iv["accuracy"])
                        source_notes.add(iv["source_note"])

                merged_task_slot = _merge_intervals(task_slot_exact_ivs)
                task_slot_seconds = (
                    sum(int((b - a).total_seconds()) for a, b in merged_task_slot) + task_slot_scaled_sec
                )

                is_completed_in_slot = bool(
                    comp_today and pt["completion_dt"] and slot_start_utc <= pt["completion_dt"] < slot_end_utc
                )

                if task_slot_seconds <= 0 and not is_completed_in_slot:
                    continue

                g_key = (uid, pt["stable_id"])
                if g_key not in slot_grouped:
                    slot_grouped[g_key] = {
                        "slot_label": slot_label,
                        "employee_id": pt["employee_id"],
                        "employee_name": pt["employee_name"],
                        "department": pt["department"],
                        "project_name": pt["project_name"],
                        "module_name": pt["module_name"],
                        "task_name": pt["task_name"],
                        "gbtt": gbtt_by_user_task.get(g_key, "-"),
                        "description": pt["description"] or "-",
                        "exact_ivs": list(merged_task_slot),
                        "scaled_sec": task_slot_scaled_sec,
                        "completed_in_slot": is_completed_in_slot,
                        "status": pt["status"],
                        "source_notes": set(source_notes) or {f"Exact ({pt['source_label']})"},
                    }
                else:
                    grp = slot_grouped[g_key]
                    if grp.get("module_name") in (None, "", "Unassigned") and pt.get("module_name") not in (None, "", "Unassigned"):
                        grp["module_name"] = pt["module_name"]
                    grp["exact_ivs"].extend(merged_task_slot)
                    grp["scaled_sec"] += task_slot_scaled_sec
                    grp["completed_in_slot"] = grp["completed_in_slot"] or is_completed_in_slot
                    if pt["status"] == "COMPLETED":
                        grp["status"] = "COMPLETED"
                    grp["source_notes"].update(source_notes)

            slot_rows = []
            for grp in sorted(
                slot_grouped.values(),
                key=lambda r: (r["employee_name"].lower(), r["project_name"].lower(), r["module_name"].lower(), r["task_name"].lower()),
            ):
                m_ivs = _merge_intervals(grp["exact_ivs"])
                secs = sum(int((b - a).total_seconds()) for a, b in m_ivs) + grp["scaled_sec"]
                slot_rows.append({
                    "slot_label": grp["slot_label"],
                    "employee_id": grp["employee_id"],
                    "employee_name": grp["employee_name"],
                    "department": grp["department"],
                    "project_name": grp["project_name"],
                    "module_name": grp["module_name"] or "Unassigned",
                    "task_name": grp["task_name"],
                    "gbtt": grp.get("gbtt") or "-",
                    "description": grp["description"],
                    "worked_seconds": secs,
                    "worked_duration_formatted": _format_duration(secs),
                    "completed": "Yes" if grp["completed_in_slot"] else "No",
                    "status": grp["status"],
                    "source_info": "; ".join(sorted(grp["source_notes"])),
                })

            slots_out.append({
                "slot_index": h,
                "slot_label": slot_label,
                "tasks": slot_rows,
            })

        day_has_activity = bool(day_total_worked_seconds > 0 or day_tasks_worked_ids or day_tasks_completed_ids)
        daily_sections.append({
            "date": date_str,
            "day_name": day_date.strftime("%A"),
            "has_activity": day_has_activity,
            "total_worked_seconds": day_total_worked_seconds,
            "total_worked_formatted": _format_duration(day_total_worked_seconds),
            "tasks_worked_count": len(day_tasks_worked_ids),
            "tasks_completed_count": len(day_tasks_completed_ids),
            "slots": slots_out,
        })

    # Finalize Sheet 1 employee summary rows
    summary_rows = []
    for uid in scoped_user_ids:
        rec = emp_monthly[uid]
        merged_month = _merge_intervals(rec["worked_intervals_month"])
        worked_secs = sum(int((b - a).total_seconds()) for a, b in merged_month) + rec["worked_seconds_ratio_extra"]
        total_tasks_cnt = len(rec["tasks_worked_ids"])
        completed_cnt = len(rec["tasks_completed_ids"])
        in_progress_cnt = len(rec["tasks_worked_ids"] - rec["tasks_completed_ids"])
        projects_cnt = len(rec["projects_set"])
        working_days_cnt = rec["full_days"]
        half_days_cnt = rec["half_days"]
        absent_days_cnt = rec["absent_days"]

        # Exclude inactive employees with zero activity in this month, and when project filter is active
        # (for All Employees) exclude employees with zero tasks on that project
        has_any_emp_activity = (worked_secs > 0 or total_tasks_cnt > 0 or working_days_cnt > 0 or half_days_cnt > 0)
        if not rec["is_active"] and not has_any_emp_activity and not is_single_emp_filter:
            continue
        if project_filter_val and not is_single_emp_filter and total_tasks_cnt == 0 and worked_secs == 0:
            continue

        summary_rows.append({
            "user_id": uid,
            "employee_id": rec["employee_id"],
            "employee_name": rec["employee_name"],
            "department": rec["department"],
            "designation": rec["designation"],
            "total_working_days": working_days_cnt,
            "total_absent_days": absent_days_cnt,
            "total_half_days": half_days_cnt,
            "total_worked_seconds": worked_secs,
            "total_worked_formatted": _format_duration(worked_secs),
            "total_tasks": total_tasks_cnt,
            "tasks_completed": completed_cnt,
            "tasks_in_progress": in_progress_cnt,
            "total_projects": projects_cnt,
            "total_break_seconds": rec["break_seconds"],
            "total_break_formatted": _format_duration(rec["break_seconds"]),
        })

    summary_rows.sort(key=lambda r: r["employee_name"].lower())

    overall_worked_secs = sum(r["total_worked_seconds"] for r in summary_rows)
    overall_break_secs = sum(r["total_break_seconds"] for r in summary_rows)
    all_projects_team = set()
    for r in summary_rows:
        all_projects_team.update(emp_monthly[r["user_id"]]["projects_set"])

    overall_summary = {
        "total_employees": len(summary_rows),
        "total_working_days": sum(r["total_working_days"] for r in summary_rows),
        "total_absent_days": sum(r["total_absent_days"] for r in summary_rows),
        "total_half_days": sum(r["total_half_days"] for r in summary_rows),
        "total_worked_seconds": overall_worked_secs,
        "total_worked_formatted": _format_duration(overall_worked_secs),
        "total_tasks": sum(r["total_tasks"] for r in summary_rows),
        "tasks_completed": sum(r["tasks_completed"] for r in summary_rows),
        "tasks_in_progress": sum(r["tasks_in_progress"] for r in summary_rows),
        "total_projects": len(all_projects_team),
        "total_break_seconds": overall_break_secs,
        "total_break_formatted": _format_duration(overall_break_secs),
    }

    return {
        "year": year,
        "month": month,
        "month_name": month_name,
        "timezone": settings_tz_str,
        "generated_at_local": now_local.strftime("%Y-%m-%d %I:%M %p IST"),
        "filter_employee": (
            f"{scoped_employees[0].first_name} {scoped_employees[0].last_name}".strip()
            if (is_single_emp_filter and scoped_employees)
            else ("No Matching Employee" if is_single_emp_filter else "All Employees")
        ),
        "filter_project": matched_project.name if matched_project else (project_filter_val or "All Projects"),
        "summary_rows": summary_rows,
        "overall_summary": overall_summary,
        "daily_sections": daily_sections,
    }


def generate_monthly_hourly_workbook_bytes(report_data):
    """
    Renders `build_monthly_hourly_report_data` output into a formatted Excel (.xlsx) workbook bytes buffer.
    """
    wb = openpyxl.Workbook()

    # Shared styles
    title_font = Font(name="Arial", size=14, bold=True, color="1E3A8A")
    section_title_font = Font(name="Arial", size=12, bold=True, color="1E3A8A")
    subtitle_font = Font(name="Arial", size=10, bold=True, color="0F172A")
    meta_font = Font(name="Arial", size=10, bold=False, color="334155")
    header_fill = PatternFill(start_color="1E3A8A", end_color="1E3A8A", fill_type="solid")
    header_font = Font(name="Arial", size=10, bold=True, color="FFFFFF")
    date_banner_fill = PatternFill(start_color="E0E7FF", end_color="E0E7FF", fill_type="solid")
    date_title_fill = PatternFill(start_color="EEF2FF", end_color="EEF2FF", fill_type="solid")
    zebra_fill = PatternFill(start_color="F8FAFC", end_color="F8FAFC", fill_type="solid")
    total_fill = PatternFill(start_color="DBEAFE", end_color="DBEAFE", fill_type="solid")
    empty_row_fill = PatternFill(start_color="F9FAFB", end_color="F9FAFB", fill_type="solid")
    total_font = Font(name="Arial", size=10, bold=True, color="1E3A8A")
    body_font = Font(name="Arial", size=10, color="0F172A")
    muted_font = Font(name="Arial", size=9, italic=True, color="64748B")
    completed_yes_font = Font(name="Arial", size=10, bold=True, color="047857")

    thin_side = Side(style="thin", color="CBD5E1")
    med_navy_side = Side(style="medium", color="1E3A8A")
    cell_border = Border(left=thin_side, right=thin_side, top=thin_side, bottom=thin_side)
    header_border = Border(left=thin_side, right=thin_side, top=thin_side, bottom=med_navy_side)

    # ==========================================================
    # SHEET 1: MONTHLY SUMMARY
    # ==========================================================
    ws1 = wb.active
    ws1.title = "MONTHLY SUMMARY"
    ws1.views.sheetView[0].showGridLines = True

    ws1.append([f"KNOWLETIVE MONTHLY EMPLOYEE TASK REPORT — {report_data['month_name'].upper()}"])
    ws1["A1"].font = title_font

    ws1.append([
        f"Timezone: {report_data['timezone']}",
        f"Employee Filter: {report_data['filter_employee']}",
        f"Project Filter: {report_data['filter_project']}",
        f"Generated: {report_data['generated_at_local']}",
    ])
    for col_idx in range(1, 5):
        ws1.cell(row=2, column=col_idx).font = meta_font

    ws1.append([])

    s1_headers = [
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
    ]
    ws1.append(s1_headers)
    header_row_idx = 4
    ws1.row_dimensions[header_row_idx].height = 26
    for cell in ws1[header_row_idx]:
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        cell.border = header_border

    summary_rows = report_data["summary_rows"]
    for idx, r in enumerate(summary_rows):
        row_values = [
            r["employee_id"],
            r["employee_name"],
            r["department"],
            r["designation"],
            r["total_working_days"],
            r["total_absent_days"],
            r["total_half_days"],
            r["total_worked_formatted"],
            r["total_tasks"],
            r["tasks_completed"],
            r["tasks_in_progress"],
            r["total_projects"],
            r["total_break_formatted"],
        ]
        ws1.append(row_values)
        cur_row = ws1.max_row
        ws1.row_dimensions[cur_row].height = 20
        for c_idx in range(1, len(s1_headers) + 1):
            c = ws1.cell(row=cur_row, column=c_idx)
            c.font = body_font
            c.border = cell_border
            if idx % 2 == 1:
                c.fill = zebra_fill
            if c_idx in (1, 5, 6, 7, 8, 9, 10, 11, 12, 13):
                c.alignment = Alignment(horizontal="center", vertical="center")
            else:
                c.alignment = Alignment(horizontal="left", vertical="center")

    last_emp_row = ws1.max_row
    if last_emp_row >= header_row_idx:
        ws1.auto_filter.ref = f"A{header_row_idx}:M{last_emp_row}"

    ov = report_data["overall_summary"]
    ws1.append([
        "TOTAL",
        f"Overall Summary ({ov['total_employees']} Employees)",
        "-",
        "-",
        ov["total_working_days"],
        ov["total_absent_days"],
        ov["total_half_days"],
        ov["total_worked_formatted"],
        ov["total_tasks"],
        ov["tasks_completed"],
        ov["tasks_in_progress"],
        ov["total_projects"],
        ov["total_break_formatted"],
    ])
    tot_row = ws1.max_row
    ws1.row_dimensions[tot_row].height = 24
    for c_idx in range(1, len(s1_headers) + 1):
        c = ws1.cell(row=tot_row, column=c_idx)
        c.fill = total_fill
        c.font = total_font
        c.border = header_border
        c.alignment = Alignment(
            horizontal="center" if c_idx in (1, 5, 6, 7, 8, 9, 10, 11, 12, 13) else "left",
            vertical="center",
        )

    ws1.freeze_panes = "A5"
    s1_widths = [18, 25, 20, 24, 22, 21, 19, 22, 16, 19, 20, 28, 23]
    for idx, w in enumerate(s1_widths, start=1):
        col_letter = openpyxl.utils.get_column_letter(idx)
        max_data = max(
            (len(str(ws1.cell(row=r_i, column=idx).value or "")) for r_i in range(4, ws1.max_row + 1)),
            default=10,
        )
        ws1.column_dimensions[col_letter].width = max(w, min(max_data + 5, 38))

    # ==========================================================
    # SHEET 2: DAILY HOURLY TASK REPORT
    # ==========================================================
    ws2 = wb.create_sheet(title="DAILY HOURLY TASK REPORT")
    ws2.views.sheetView[0].showGridLines = True

    # Row 1: Persistent top context bar (unmerged for safe Excel filtering/copying)
    ws2.append([
        f"KNOWLETIVE MONTHLY HOURLY REPORT — {report_data['month_name']}",
        f"Timezone: {report_data['timezone']}",
        f"Employee: {report_data['filter_employee']}",
        f"Project: {report_data['filter_project']}",
        f"Total Worked: {ov['total_worked_formatted']}",
        f"Tasks Worked: {ov['total_tasks']}",
        f"Tasks Completed: {ov['tasks_completed']}",
        f"Generated: {report_data['generated_at_local']}",
    ])
    ws2.row_dimensions[1].height = 22
    for c_idx in range(1, 15):
        c = ws2.cell(row=1, column=c_idx)
        c.fill = date_banner_fill
        c.font = subtitle_font if c_idx == 1 else meta_font
        c.border = header_border
        c.alignment = Alignment(horizontal="left", vertical="center")
    ws2.freeze_panes = "A2"

    ws2.append([])

    s2_headers = [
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
    ]

    for section in report_data["daily_sections"]:
        # 1. Section Header Title
        ws2.append(["KNOWLETIVE HOURLY EMPLOYEE TASK REPORT"])
        title_r = ws2.max_row
        ws2.row_dimensions[title_r].height = 22
        for c_idx in range(1, 15):
            c = ws2.cell(row=title_r, column=c_idx)
            c.fill = date_title_fill
            if c_idx == 1:
                c.font = section_title_font

        # 2. Date + Daily Summary Bar
        ws2.append([
            f"DATE ({report_data['timezone']}): {section['date']}",
            section["day_name"],
            f"Total Worked: {section['total_worked_formatted']}",
            f"Tasks Worked: {section['tasks_worked_count']}",
            f"Tasks Completed: {section['tasks_completed_count']}",
        ])
        meta_r = ws2.max_row
        ws2.row_dimensions[meta_r].height = 20
        for c_idx in range(1, 15):
            c = ws2.cell(row=meta_r, column=c_idx)
            c.fill = date_banner_fill
            c.font = subtitle_font
            c.border = header_border

        # 3. Hourly Table Header Row
        ws2.append(s2_headers)
        h_r = ws2.max_row
        ws2.row_dimensions[h_r].height = 24
        for cell in ws2[h_r]:
            cell.fill = header_fill
            cell.font = header_font
            cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
            cell.border = header_border

        # 4. Section Rows
        if not section["has_activity"]:
            ws2.append([
                1,
                "All Day",
                "-",
                "No recorded activity for this date",
                "-",
                "-",
                "-",
                "-",
                "-",
                "-",
                "0 sec",
                "No",
                "-",
                "-",
            ])
            e_r = ws2.max_row
            ws2.row_dimensions[e_r].height = 19
            for c_idx in range(1, 15):
                c = ws2.cell(row=e_r, column=c_idx)
                c.fill = empty_row_fill
                c.font = muted_font
                c.border = cell_border
                c.alignment = Alignment(
                    horizontal="center" if c_idx in (1, 9, 11, 12, 13) else "left",
                    vertical="center",
                )
        else:
            sr_no = 1
            for slot in section["slots"]:
                if not slot["tasks"]:
                    ws2.append([
                        sr_no,
                        slot["slot_label"],
                        "-",
                        "No recorded activity",
                        "-",
                        "-",
                        "-",
                        "-",
                        "-",
                        "-",
                        "-",
                        "No",
                        "-",
                        "-",
                    ])
                    r_idx = ws2.max_row
                    ws2.row_dimensions[r_idx].height = 18
                    for c_idx in range(1, 15):
                        c = ws2.cell(row=r_idx, column=c_idx)
                        c.fill = empty_row_fill
                        c.font = muted_font
                        c.border = cell_border
                        c.alignment = Alignment(
                            horizontal="center" if c_idx in (1, 9, 11, 12, 13) else "left",
                            vertical="center",
                        )
                    sr_no += 1
                else:
                    for t_row in slot["tasks"]:
                        ws2.append([
                            sr_no,
                            t_row["slot_label"],
                            t_row["employee_id"],
                            t_row["employee_name"],
                            t_row["department"],
                            t_row["project_name"],
                            t_row["module_name"],
                            t_row["task_name"],
                            t_row["gbtt"],
                            t_row["description"],
                            t_row["worked_duration_formatted"],
                            t_row["completed"],
                            t_row["status"],
                            t_row["source_info"],
                        ])
                        r_idx = ws2.max_row
                        ws2.row_dimensions[r_idx].height = 20
                        for c_idx in range(1, 15):
                            c = ws2.cell(row=r_idx, column=c_idx)
                            c.font = completed_yes_font if (c_idx == 12 and t_row["completed"] == "Yes") else body_font
                            c.border = cell_border
                            if sr_no % 2 == 0:
                                c.fill = zebra_fill
                            if c_idx in (1, 3, 9, 11, 12, 13):
                                c.alignment = Alignment(horizontal="center", vertical="center")
                            elif c_idx == 10:
                                c.alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)
                            else:
                                c.alignment = Alignment(horizontal="left", vertical="center")
                        sr_no += 1

        # Blank separator row between daily sections
        ws2.append([])

    # Set clean readable widths on Sheet 2 (capped cleanly for description/source)
    s2_min_widths = [8, 22, 14, 22, 16, 22, 20, 26, 16, 36, 18, 12, 15, 34]
    s2_max_widths = [10, 24, 18, 28, 22, 30, 28, 36, 20, 48, 22, 14, 18, 42]
    for col_idx in range(1, 15):
        col_letter = openpyxl.utils.get_column_letter(col_idx)
        max_len = 0
        for r_idx in range(2, ws2.max_row + 1):
            val = ws2.cell(row=r_idx, column=col_idx).value
            if val is not None:
                val_str = str(val)
                # Ignore banner text in col 1 when sizing Sr. No. column
                if col_idx == 1 and ("KNOWLETIVE" in val_str or "DATE (" in val_str):
                    continue
                if len(val_str) > max_len:
                    max_len = len(val_str)
        target_w = max(s2_min_widths[col_idx - 1], min(max_len + 3, s2_max_widths[col_idx - 1]))
        ws2.column_dimensions[col_letter].width = target_w

    stream = io.BytesIO()
    wb.save(stream)
    stream.seek(0)
    return stream.getvalue()
