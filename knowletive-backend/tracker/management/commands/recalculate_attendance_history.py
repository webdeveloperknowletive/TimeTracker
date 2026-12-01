"""
Historical attendance recalculation management command for individual employee shift schedules.

Usage:
    python manage.py recalculate_attendance_history --dry-run
    python manage.py recalculate_attendance_history
    python manage.py recalculate_attendance_history --user-id 12 --from-date 2026-11-01
"""

import uuid
from datetime import date, datetime, time, timedelta, timezone
from django.core.cache import cache
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from tracker.auto_closure_service import (
    IST_TZ,
    close_single_user_at_cutoff,
    get_current_ist_time,
)
from tracker.models import (
    AuditLog,
    ProjectAuditHistory,
    ProjectTask,
    TaskLog,
    TimeEvent,
    TimesheetEntry,
    User,
    WorkSession,
)
from tracker.shift_utils import get_employee_shift_for_date
from tracker.storage_adapter import storage
from tracker.views import calculate_day_metrics, parse_iso_utc

LEGACY_CUTOFF_TIME = time(19, 30, 0)
AUTO_CUTOFF_SOURCES = {"auto_cutoff", "scheduler", "past_cutoff_sync"}


def _fmt_duration(seconds):
    sec = max(0, int(seconds or 0))
    h = sec // 3600
    m = (sec % 3600) // 60
    s = sec % 60
    return f"{h:02d}:{m:02d}:{s:02d}"


def _fmt_ist_time(ts_str):
    if not ts_str:
        return "-"
    dt = parse_iso_utc(ts_str)
    if not dt:
        return str(ts_str)
    return dt.astimezone(IST_TZ).strftime("%I:%M:%S %p")


def _classify_status(metrics, shift, day_date, today_ist):
    status = metrics.get("status", "Not Started")
    if status == "Not Started":
        return "No Record"
    if status in ("Working", "On Break"):
        if day_date == today_ist:
            return f"Active ({status})"
        return "Unclosed (Manual Review)"

    start_iso = metrics.get("start_time")
    is_late = False
    if start_iso:
        start_dt = parse_iso_utc(start_iso)
        if start_dt and start_dt.astimezone(IST_TZ) > shift.grace_cutoff_dt:
            is_late = True

    work_sec = int(metrics.get("total_work_seconds") or 0)
    punctuality = "Late" if is_late else "On Time"
    day_type = "Full Day (8h+)" if work_sec >= shift.required_work_seconds else "Half Day (<8h)"
    return f"{punctuality} | {day_type}"


def _is_legacy_730_auto_cutoff_event(ev, day_date):
    """
    Identifies a system-generated 7:30 PM IST auto-cutoff END_WORK event safely.
    Employee-generated events ('web', 'manual', 'extension', 'SIGN_OUT') are never touched.
    """
    if ev.get("event_type") != "END_WORK":
        return False
    source = (ev.get("source") or "").strip()
    if source not in AUTO_CUTOFF_SOURCES:
        return False
    ev_dt = parse_iso_utc(ev.get("timestamp"))
    if not ev_dt:
        return False
    ev_ist = ev_dt.astimezone(IST_TZ)
    legacy_cutoff_ist = datetime.combine(day_date, LEGACY_CUTOFF_TIME, tzinfo=IST_TZ)
    return abs((ev_ist - legacy_cutoff_ist).total_seconds()) <= 60


def _evaluate_legacy_cutoff_correction(day_events, day_date, new_shift):
    """
    Checks whether a legacy 7:30 PM IST system auto-cutoff END_WORK event can be safely
    corrected to `new_shift.slot_out_dt`.

    Rules:
    - Never extend work duration beyond originally recorded cutoff (Example B: 11 AM - 8 PM keeps 7:30 PM).
    - Never modify employee-generated TimeEvents.
    - If manual events occurred at or after `new_shift.slot_out_dt`, flag for manual review instead.
    """
    legacy_candidates = [ev for ev in day_events if _is_legacy_730_auto_cutoff_event(ev, day_date)]
    if not legacy_candidates:
        return None, None

    target_ev = legacy_candidates[-1]
    ev_dt = parse_iso_utc(target_ev.get("timestamp"))
    if not ev_dt:
        return None, None

    ev_ist = ev_dt.astimezone(IST_TZ)
    if new_shift.slot_out_dt >= ev_ist:
        # Never extend duration beyond the originally recorded cutoff
        return None, None

    # Check if employee manually triggered events at or after the new shift cutoff
    for ev in day_events:
        if ev.get("event_id") == target_ev.get("event_id"):
            continue
        other_dt = parse_iso_utc(ev.get("timestamp"))
        if other_dt and other_dt.astimezone(IST_TZ) >= new_shift.slot_out_dt:
            return None, (
                f"Legacy 7:30 PM auto-cutoff found on {day_date}, but employee activity occurred at "
                f"{other_dt.astimezone(IST_TZ).strftime('%I:%M:%S %p IST')} (>= new shift end "
                f"{new_shift.slot_out_dt.strftime('%I:%M %p IST')})."
            )

    return {
        "event_id": target_ev["event_id"],
        "old_timestamp": target_ev["timestamp"],
        "new_timestamp": new_shift.slot_out_dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z"),
        "source": target_ev.get("source"),
    }, None


def _apply_auto_cutoff_correction(user, day_date, correction):
    """
    Updates the legacy system auto-cutoff END_WORK timestamp and adjusts any matching
    WorkSession / TaskLog segments that were closed at the legacy 7:30 PM timestamp.
    """
    old_ts = correction["old_timestamp"]
    new_ts = correction["new_timestamp"]
    old_dt = parse_iso_utc(old_ts)
    new_dt = parse_iso_utc(new_ts)

    TimeEvent.objects.filter(event_id=correction["event_id"]).update(timestamp=new_ts)

    def _clamp_segments(segments):
        changed = False
        delta = 0
        updated = []
        for seg in (segments or []):
            if isinstance(seg, dict):
                st = seg.get("start_time") or seg.get("start")
                et = seg.get("end_time") or seg.get("end")
                et_dt = parse_iso_utc(et)
                st_dt = parse_iso_utc(st)
                if et_dt and old_dt and abs((et_dt - old_dt).total_seconds()) <= 60 and st_dt:
                    old_seg_sec = int(seg.get("duration_seconds") or max(0, int((et_dt - st_dt).total_seconds())))
                    new_seg_sec = max(0, int((new_dt - st_dt).total_seconds())) if new_dt > st_dt else 0
                    delta += (new_seg_sec - old_seg_sec)
                    new_seg = dict(seg)
                    new_seg["end_time"] = new_ts
                    new_seg["duration_seconds"] = new_seg_sec
                    updated.append(new_seg)
                    changed = True
                    continue
            updated.append(seg)
        return updated, changed, delta

    # Adjust associated TaskLog entries for this user on day_date
    day_str = day_date.isoformat()
    task_logs = TaskLog.objects.filter(user_id=user.id, date=day_str)
    for tl in task_logs:
        tl_end_dt = parse_iso_utc(tl.end_time) if tl.end_time else None
        matches_end = bool(tl_end_dt and old_dt and abs((tl_end_dt - old_dt).total_seconds()) <= 60)
        new_segs, segs_changed, seg_delta = _clamp_segments(tl.work_segments)
        if matches_end or segs_changed:
            if segs_changed:
                tl.work_segments = new_segs
                tl.duration_seconds = max(0, int(tl.duration_seconds or 0) + seg_delta)
            if matches_end:
                tl.end_time = new_ts
            tl.updated_at = new_ts
            tl.save()

    # Adjust associated WorkSession entries for this user on day_date
    sessions = WorkSession.objects.filter(user_id=user.id, date=day_str).select_related("task")
    for ws in sessions:
        ws_end_dt = parse_iso_utc(ws.end_time) if ws.end_time else None
        matches_end = bool(ws_end_dt and old_dt and abs((ws_end_dt - old_dt).total_seconds()) <= 60)
        new_segs, segs_changed, seg_delta = _clamp_segments(ws.work_segments)
        if matches_end or segs_changed:
            if segs_changed:
                ws.work_segments = new_segs
                ws.duration_seconds = max(0, int(ws.duration_seconds or 0) + seg_delta)
                if ws.task:
                    ws.task.total_duration_seconds = max(0, int(ws.task.total_duration_seconds or 0) + seg_delta)
                    ws.task.save(update_fields=["total_duration_seconds", "updated_at"])
            if matches_end:
                ws.end_time = new_ts
            ws.updated_at = new_ts
            ws.save()


class Command(BaseCommand):
    help = (
        "Recalculates historical attendance records and TimesheetEntry snapshots "
        "according to each employee's newly assigned individual shift schedule."
    )

    def add_arguments(self, parser):
        parser.add_argument(
            "--dry-run",
            action="store_true",
            help="Preview proposed recalculations without modifying any database or audit records.",
        )
        parser.add_argument(
            "--user-id",
            type=int,
            default=None,
            help="Restrict recalculation to a single employee user ID.",
        )
        parser.add_argument(
            "--from-date",
            type=str,
            default=None,
            help="Restrict recalculation to attendance dates >= YYYY-MM-DD (IST).",
        )

    def handle(self, *args, **options):
        dry_run = bool(options.get("dry_run"))
        target_user_id = options.get("user_id")
        from_date_str = options.get("from_date")

        from_date = None
        if from_date_str:
            try:
                from_date = date.fromisoformat(from_date_str.strip())
            except ValueError as exc:
                raise CommandError(f"Invalid --from-date '{from_date_str}'. Expected YYYY-MM-DD.") from exc

        if target_user_id is not None:
            employees_qs = User.objects.filter(id=target_user_id, role="EMPLOYEE")
            if not employees_qs.exists():
                raise CommandError(f"Employee with user_id={target_user_id} not found.")
        else:
            employees_qs = User.objects.filter(role="EMPLOYEE").order_by("id")

        employees = list(employees_qs)
        now_ist = get_current_ist_time()
        now_utc = now_ist.astimezone(timezone.utc)
        today_ist = now_ist.date()

        mode_label = "DRY-RUN (READ-ONLY PREVIEW)" if dry_run else "LIVE EXECUTION"
        self.stdout.write(self.style.NOTICE("=" * 90))
        self.stdout.write(self.style.NOTICE(f" SHIFT LOGIC HISTORICAL RECALCULATION [{mode_label}]"))
        self.stdout.write(self.style.NOTICE(f" Server IST Time: {now_ist.strftime('%Y-%m-%d %I:%M:%S %p IST')}"))
        self.stdout.write(self.style.NOTICE("=" * 90))

        summary = {
            "employees_processed": 0,
            "dates_evaluated": 0,
            "records_updated": 0,
            "records_created": 0,
            "auto_cutoff_corrections": [],
            "live_sessions_closed": [],
            "live_sessions_preserved": [],
            "skipped_records": [],
            "manual_review_records": [],
            "errors": [],
        }

        for emp in employees:
            summary["employees_processed"] += 1
            emp_code = emp.employee_id or f"EMP{emp.id:03d}"
            emp_name = f"{emp.first_name} {emp.last_name}".strip() or emp.username

            all_events = list(TimeEvent.objects.filter(user_id=emp.id).order_by("timestamp").values())
            events_by_date = {}
            for ev in all_events:
                dt = parse_iso_utc(ev.get("timestamp"))
                if not dt:
                    summary["manual_review_records"].append({
                        "employee_id": emp_code,
                        "employee_name": emp_name,
                        "date": "unknown",
                        "reason": f"Unparseable TimeEvent timestamp on event_id={ev.get('event_id')}",
                    })
                    continue
                ev_date = dt.astimezone(IST_TZ).date()
                if from_date and ev_date < from_date:
                    continue
                events_by_date.setdefault(ev_date, []).append(ev)

            if not events_by_date:
                continue

            for day_date in sorted(events_by_date.keys()):
                summary["dates_evaluated"] += 1
                day_str = day_date.isoformat()
                day_events = sorted(events_by_date[day_date], key=lambda x: x["timestamp"])

                try:
                    existing_entry = TimesheetEntry.objects.filter(user_id=emp.id, date=day_str).first()
                    prev_shift = get_employee_shift_for_date(emp, day_date, entry_override=existing_entry)
                    new_shift = get_employee_shift_for_date(emp, day_date, entry_override={})

                    prev_eval_now = now_utc if day_date == today_ist else None
                    prev_metrics = calculate_day_metrics(
                        day_events, prev_eval_now, user=emp, target_date=day_date, shift=prev_shift
                    )
                    prev_status = _classify_status(prev_metrics, prev_shift, day_date, today_ist)

                    # Detect manual review conditions (past unclosed day, invalid event order)
                    if day_date < today_ist and prev_metrics.get("status") in ("Working", "On Break"):
                        summary["manual_review_records"].append({
                            "employee_id": emp_code,
                            "employee_name": emp_name,
                            "date": day_str,
                            "reason": "Past attendance date has no END_WORK clock-out event; requires manual admin review.",
                        })

                    # Evaluate legacy 7:30 PM auto-cutoff correction
                    proposed_correction, review_msg = _evaluate_legacy_cutoff_correction(day_events, day_date, new_shift)
                    if review_msg:
                        summary["manual_review_records"].append({
                            "employee_id": emp_code,
                            "employee_name": emp_name,
                            "date": day_str,
                            "reason": review_msg,
                        })

                    # Simulate updated events list for accurate new duration preview
                    simulated_events = [dict(ev) for ev in day_events]
                    if proposed_correction:
                        for sev in simulated_events:
                            if sev.get("event_id") == proposed_correction["event_id"]:
                                sev["timestamp"] = proposed_correction["new_timestamp"]

                    # Live session protection for today's date
                    live_action = None
                    if day_date == today_ist and prev_metrics.get("status") in ("Working", "On Break"):
                        if now_ist < new_shift.slot_out_dt:
                            # Scenario A: Active within new shift -> preserve open session, snapshot new shift
                            live_action = "PRESERVED_ACTIVE"
                            summary["live_sessions_preserved"].append({
                                "employee_id": emp_code,
                                "user_id": emp.id,
                                "date": day_str,
                                "status": prev_metrics.get("status"),
                                "new_shift_end": new_shift.slot_out_dt.strftime("%I:%M %p IST"),
                            })
                        else:
                            # Scenario B: Active session is now past new shift end -> execute auto-cutoff
                            live_action = "CUTOFF_AT_SHIFT_END"
                            cutoff_utc_iso = new_shift.slot_out_dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
                            simulated_events.append({
                                "event_id": "proposed_cutoff",
                                "user_id": emp.id,
                                "event_type": "END_WORK",
                                "timestamp": cutoff_utc_iso,
                                "source": "auto_cutoff",
                            })
                            summary["live_sessions_closed"].append({
                                "employee_id": emp_code,
                                "user_id": emp.id,
                                "date": day_str,
                                "cutoff_timestamp": cutoff_utc_iso,
                            })

                    new_eval_now = now_utc if (day_date == today_ist and live_action != "CUTOFF_AT_SHIFT_END") else new_shift.slot_out_dt.astimezone(timezone.utc)
                    new_metrics = calculate_day_metrics(
                        simulated_events,
                        new_eval_now if day_date == today_ist else None,
                        user=emp,
                        target_date=day_date,
                        shift=new_shift,
                    )
                    new_status = _classify_status(new_metrics, new_shift, day_date, today_ist)

                    needs_entry_create = existing_entry is None
                    needs_entry_update = bool(
                        existing_entry
                        and (
                            (existing_entry.slot_in_time or "") != new_shift.slot_in_str
                            or (existing_entry.slot_out_time or "") != new_shift.slot_out_str
                            or existing_entry.grace_minutes != new_shift.grace_minutes
                        )
                    )

                    correction_note = "-"
                    if proposed_correction:
                        correction_note = (
                            f"System END_WORK {_fmt_ist_time(proposed_correction['old_timestamp'])} -> "
                            f"{_fmt_ist_time(proposed_correction['new_timestamp'])}"
                        )
                        summary["auto_cutoff_corrections"].append({
                            "employee_id": emp_code,
                            "user_id": emp.id,
                            "date": day_str,
                            "event_id": proposed_correction["event_id"],
                            "original_timestamp": proposed_correction["old_timestamp"],
                            "corrected_timestamp": proposed_correction["new_timestamp"],
                            "source": proposed_correction["source"],
                        })
                    elif live_action == "CUTOFF_AT_SHIFT_END":
                        correction_note = f"Auto-cutoff active session at {new_shift.slot_out_dt.strftime('%I:%M %p IST')}"
                    elif live_action == "PRESERVED_ACTIVE":
                        correction_note = f"Live session preserved (shift ends {new_shift.slot_out_dt.strftime('%I:%M %p IST')})"

                    self.stdout.write(
                        f"[{emp_code}] {emp_name} | {day_str} | "
                        f"In: {_fmt_ist_time(prev_metrics.get('start_time'))} | "
                        f"Out: {_fmt_ist_time(prev_metrics.get('end_time'))} -> {_fmt_ist_time(new_metrics.get('end_time'))} | "
                        f"Shift: {new_shift.shift_display} ({new_shift.grace_minutes}m grace) | "
                        f"Work: {_fmt_duration(prev_metrics.get('total_work_seconds'))} -> {_fmt_duration(new_metrics.get('total_work_seconds'))} | "
                        f"Break: {_fmt_duration(prev_metrics.get('total_break_seconds'))} -> {_fmt_duration(new_metrics.get('total_break_seconds'))} | "
                        f"Status: [{prev_status}] -> [{new_status}] | "
                        f"Action: {correction_note}"
                    )

                    if dry_run:
                        if needs_entry_create:
                            summary["records_created"] += 1
                        elif needs_entry_update or proposed_correction or live_action == "CUTOFF_AT_SHIFT_END":
                            summary["records_updated"] += 1
                        else:
                            summary["skipped_records"].append({
                                "employee_id": emp_code,
                                "date": day_str,
                                "reason": "Already up to date",
                            })
                        continue

                    # Live atomic write
                    with transaction.atomic():
                        did_mutate = False

                        if proposed_correction:
                            _apply_auto_cutoff_correction(emp, day_date, proposed_correction)
                            did_mutate = True

                        if needs_entry_create:
                            TimesheetEntry.objects.create(
                                entry_id=str(uuid.uuid4()),
                                user_id=emp.id,
                                date=day_str,
                                slot_in_time=new_shift.slot_in_str,
                                slot_out_time=new_shift.slot_out_str,
                                grace_minutes=new_shift.grace_minutes,
                            )
                            summary["records_created"] += 1
                            did_mutate = True
                        elif needs_entry_update:
                            existing_entry.slot_in_time = new_shift.slot_in_str
                            existing_entry.slot_out_time = new_shift.slot_out_str
                            existing_entry.grace_minutes = new_shift.grace_minutes
                            existing_entry.save(update_fields=["slot_in_time", "slot_out_time", "grace_minutes"])
                            summary["records_updated"] += 1
                            did_mutate = True
                        elif did_mutate:
                            summary["records_updated"] += 1

                        if live_action == "CUTOFF_AT_SHIFT_END":
                            close_single_user_at_cutoff(
                                emp.id,
                                day_date,
                                new_shift.slot_out_dt.astimezone(timezone.utc),
                                source="auto_cutoff",
                            )
                            if not needs_entry_create and not needs_entry_update and not proposed_correction:
                                summary["records_updated"] += 1
                            did_mutate = True

                        if not did_mutate:
                            summary["skipped_records"].append({
                                "employee_id": emp_code,
                                "date": day_str,
                                "reason": "Already up to date",
                            })

                except Exception as exc:
                    err_msg = f"Error processing user_id={emp.id} ({emp_code}) on {day_str}: {exc}"
                    summary["errors"].append(err_msg)
                    self.stderr.write(self.style.ERROR(err_msg))

        if summary["manual_review_records"]:
            self.stdout.write(self.style.WARNING("\n--- RECORDS REQUIRING MANUAL REVIEW ---"))
            for mr in summary["manual_review_records"]:
                self.stdout.write(self.style.WARNING(
                    f"  • [{mr['employee_id']}] {mr['employee_name']} on {mr['date']}: {mr['reason']}"
                ))

        self.stdout.write(self.style.NOTICE("\n" + "=" * 90))
        self.stdout.write(f"Employees Processed:       {summary['employees_processed']}")
        self.stdout.write(f"Attendance Dates Evaluated:{summary['dates_evaluated']}")
        self.stdout.write(f"Timesheet Records Created: {summary['records_created']}")
        self.stdout.write(f"Records Updated:           {summary['records_updated']}")
        self.stdout.write(f"Auto-Cutoff Corrections:   {len(summary['auto_cutoff_corrections'])}")
        self.stdout.write(f"Live Sessions Preserved:   {len(summary['live_sessions_preserved'])}")
        self.stdout.write(f"Live Sessions Closed:      {len(summary['live_sessions_closed'])}")
        self.stdout.write(f"Skipped (Already Synced):  {len(summary['skipped_records'])}")
        self.stdout.write(f"Manual Review Flagged:     {len(summary['manual_review_records'])}")
        self.stdout.write(f"Errors:                    {len(summary['errors'])}")

        if dry_run:
            self.stdout.write(self.style.WARNING("DRY-RUN COMPLETE: Zero database or audit changes were written."))
            return

        execution_result = "SUCCESS_WITH_ERRORS" if summary["errors"] else "SUCCESS"
        AuditLog.objects.create(
            log_id=str(uuid.uuid4()),
            action="SHIFT_LOGIC_RECALCULATION",
            actor="manage.py recalculate_attendance_history",
            timestamp=datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            details={
                "execution_timestamp": now_ist.isoformat(),
                "command_arguments": {
                    "dry_run": False,
                    "user_id": target_user_id,
                    "from_date": from_date_str,
                },
                "employees_processed": summary["employees_processed"],
                "dates_evaluated": summary["dates_evaluated"],
                "records_updated": summary["records_updated"],
                "records_created": summary["records_created"],
                "auto_cutoff_corrections": summary["auto_cutoff_corrections"],
                "live_sessions_preserved": summary["live_sessions_preserved"],
                "live_sessions_closed": summary["live_sessions_closed"],
                "skipped_records_count": len(summary["skipped_records"]),
                "manual_review_records": summary["manual_review_records"],
                "errors": summary["errors"],
                "result": execution_result,
            },
        )
        cache.clear()
        self.stdout.write(self.style.SUCCESS(
            f"RECALCULATION COMPLETE [{execution_result}] & AuditLog (SHIFT_LOGIC_RECALCULATION) recorded."
        ))
