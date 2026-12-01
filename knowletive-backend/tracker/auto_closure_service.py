"""
Auto-Closure Service for Knowletive TimeTracker.
Authoritative implementation of per-employee dynamic workday cutoffs in Asia/Kolkata (IST).

Rules:
1. Per-Employee Shift Window: Resolved dynamically via `get_employee_shift_for_date(user, ist_date)`
   using TimesheetEntry snapshots (historical) -> User profile fields -> system defaults (10:00 AM - 7:00 PM IST, 5m grace).
2. Workday Cutoff: Each employee's `slot_out_dt` (e.g. 5:00 PM IST for an 8:00 AM shift, 7:00 PM IST for 10:00 AM).
3. Automatic Closure:
   - At or after the employee's `slot_out_dt`, any active attendance, open task work segment, and break segment
     for that workday are closed using the exact `slot_out_dt` timestamp, NEVER the scheduler execution time.
   - Saves final durations and writes an END_WORK event stamped with `slot_out_dt`.
   - Status becomes 'Ended' ("Workday Ended").
   - Tasks and projects are NOT automatically marked COMPLETED; unfinished tasks stay IN_PROGRESS.
   - Manual End Workday and Sign Out before `slot_out_dt` are preserved with their actual timestamps.
4. Enforcement:
   - Idempotent and thread/worker-safe.
   - Runs via background scheduler AND just-in-time on tracking reads/writes.
   - Blocks new tracking actions after `slot_out_dt` until the next scheduled shift.
"""

import logging
import threading
import time as pytime
from datetime import datetime, date, time, timedelta, timezone
from zoneinfo import ZoneInfo
from django.db import transaction
from django.core.cache import cache

from .constants import DEFAULT_SLOT_IN_TIME, DEFAULT_SLOT_OUT_TIME, DEFAULT_GRACE_MINUTES
from .shift_utils import get_employee_shift_for_date

logger = logging.getLogger(__name__)

IST_TZ = ZoneInfo("Asia/Kolkata")
CUTOFF_TIME = DEFAULT_SLOT_OUT_TIME       # Default 7:00:00 PM IST
OFFICE_START_TIME = DEFAULT_SLOT_IN_TIME  # Default 10:00:00 AM IST
GRACE_CUTOFF_TIME = (
    datetime.combine(date(2000, 1, 1), DEFAULT_SLOT_IN_TIME) + timedelta(minutes=DEFAULT_GRACE_MINUTES)
).time()

# For deterministic testing overrides
_MOCK_NOW_OVERRIDE = None
_MOCK_NOW_LOCK = threading.Lock()


def set_mock_ist_time(dt):
    """Override current time for deterministic testing. Pass None to reset."""
    global _MOCK_NOW_OVERRIDE
    with _MOCK_NOW_LOCK:
        if dt is None:
            _MOCK_NOW_OVERRIDE = None
        elif isinstance(dt, datetime):
            if dt.tzinfo is None:
                _MOCK_NOW_OVERRIDE = dt.replace(tzinfo=IST_TZ)
            else:
                _MOCK_NOW_OVERRIDE = dt.astimezone(IST_TZ)


def get_current_ist_time():
    """Returns the current datetime in Asia/Kolkata (IST), respecting mock override if set."""
    with _MOCK_NOW_LOCK:
        if _MOCK_NOW_OVERRIDE is not None:
            return _MOCK_NOW_OVERRIDE
    return datetime.now(timezone.utc).astimezone(IST_TZ)


def get_workday_cutoff_ist(target_date, user=None):
    """
    Returns the employee's cutoff datetime in IST on `target_date`.
    Falls back to the system default cutoff (19:00:00 IST) if `user` is omitted.
    """
    if isinstance(target_date, str):
        target_date = date.fromisoformat(target_date)
    if user is not None:
        return get_employee_shift_for_date(user, target_date).slot_out_dt
    return datetime.combine(target_date, CUTOFF_TIME, tzinfo=IST_TZ)


def get_workday_cutoff_utc(target_date, user=None):
    """Returns the UTC equivalent of the employee's workday cutoff on `target_date`."""
    return get_workday_cutoff_ist(target_date, user=user).astimezone(timezone.utc)


def parse_iso_utc(ts_str):
    if not ts_str:
        return None
    cleaned = str(ts_str).replace("Z", "+00:00")
    try:
        dt = datetime.fromisoformat(cleaned)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except Exception:
        return None


def is_tracking_action_allowed(user=None, now_ist=None):
    """
    Checks if time-tracking actions (START_WORK, START_BREAK, RESUME_WORK, task start/resume)
    are permitted at the given IST time according to the user's resolved shift schedule.

    Returns: (is_allowed: bool, reason: str, code: str)
    """
    if now_ist is None:
        now_ist = get_current_ist_time()

    today_date = now_ist.date()
    shift = get_employee_shift_for_date(user, today_date)

    # Allow continuing an active overnight shift started yesterday if still before its cutoff
    if user and getattr(user, 'id', None):
        from .storage_adapter import storage
        from .views import calculate_day_metrics

        events = storage.get_events_for_user(user.id)
        yesterday = today_date - timedelta(days=1)
        prev_shift = get_employee_shift_for_date(user, yesterday)
        if prev_shift.is_overnight and now_ist < prev_shift.slot_out_dt:
            y_events = [
                e for e in events
                if parse_iso_utc(e.get('timestamp')) and parse_iso_utc(e['timestamp']).astimezone(IST_TZ).date() == yesterday
            ]
            if y_events:
                y_metrics = calculate_day_metrics(y_events, now_ist.astimezone(timezone.utc), user=user, target_date=yesterday, shift=prev_shift)
                if y_metrics.get('status') in ['Working', 'On Break']:
                    return True, "", ""

        today_events = [
            e for e in events
            if parse_iso_utc(e.get('timestamp')) and parse_iso_utc(e['timestamp']).astimezone(IST_TZ).date() == today_date
        ]
        metrics = calculate_day_metrics(today_events, now_ist.astimezone(timezone.utc), user=user, target_date=today_date, shift=shift)
        if metrics.get('status') == 'Ended':
            return False, "Your workday has already ended for today. New tracking is closed until the next scheduled workday.", "WORKDAY_ENDED"

    # Block after the employee's scheduled shift cutoff (`slot_out_dt`)
    if now_ist >= shift.slot_out_dt:
        cutoff_label = shift.slot_out_dt.strftime("%I:%M %p IST").lstrip("0")
        start_label = shift.slot_in_dt.strftime("%I:%M %p IST").lstrip("0")
        return (
            False,
            f"Workday ended at {cutoff_label}. Tracking is closed until the next scheduled workday at {start_label}.",
            "WORKDAY_CUTOFF",
        )

    return True, "", ""


def close_single_user_at_cutoff(user_id, target_date, cutoff_utc=None, source="auto_cutoff"):
    """
    Closes active attendance, active work sessions, and active task logs for user_id on target_date
    using the exact `cutoff_utc` timestamp (defaulting to the employee's `slot_out_dt`).

    Guarantees:
    - Atomically executed with lock protection.
    - Idempotent: repeated calls do nothing if already closed at cutoff.
    - Preserves tasks/projects as IN_PROGRESS (does NOT mark them COMPLETED).
    - Writes END_WORK event stamped with cutoff_utc.
    """
    from .models import User, WorkSession, TaskLog, TimeEvent, ProjectAuditHistory
    from .storage_adapter import storage
    from .views import calculate_day_metrics

    user_id = int(user_id)
    if isinstance(target_date, str):
        target_date = date.fromisoformat(target_date)
    target_date_str = target_date.isoformat()

    with storage._lock:
        with transaction.atomic():
            user = User.objects.filter(id=user_id).first()
            if not user or user.role != 'EMPLOYEE':
                return {'closed': False, 'reason': 'not_employee'}

            shift = get_employee_shift_for_date(user, target_date)
            if cutoff_utc is None:
                cutoff_utc = shift.slot_out_dt.astimezone(timezone.utc)
            cutoff_utc_str = cutoff_utc.isoformat().replace("+00:00", "Z")
            cutoff_label = shift.slot_out_dt.strftime("%I:%M %p IST").lstrip("0")

            # Check if user already clocked out for target_date
            events = storage.get_events_for_user(user_id)
            today_events = [
                e for e in events
                if parse_iso_utc(e.get('timestamp')) and parse_iso_utc(e['timestamp']).astimezone(IST_TZ).date() == target_date
            ]
            today_events.sort(key=lambda x: x['timestamp'])
            metrics = calculate_day_metrics(today_events, cutoff_utc, user=user, target_date=target_date, shift=shift)

            is_already_ended = (metrics.get('status') == 'Ended')
            attendance_was_active = metrics.get('status') in ['Working', 'On Break']

            # 1. Close any running or paused Project WorkSessions for target_date (or earlier)
            active_sessions = WorkSession.objects.filter(
                user_id=user_id,
                date__lte=target_date_str,
                status__in=['IN_PROGRESS', 'PAUSED']
            ).select_related('task', 'task__project')

            for s in active_sessions:
                seg_sec = 0
                if s.status == 'IN_PROGRESS':
                    seg_start_str = s.current_segment_start or s.start_time
                    if seg_start_str:
                        s_dt = parse_iso_utc(seg_start_str)
                        if s_dt and s_dt < cutoff_utc:
                            seg_sec = max(0, int((cutoff_utc - s_dt).total_seconds()))
                        else:
                            seg_sec = 0

                    s.duration_seconds += seg_sec
                    if s.task:
                        s.task.total_duration_seconds += seg_sec
                        # Unfinished tasks remain IN_PROGRESS; cutoff must not mark them completed
                        if s.task.status != 'COMPLETED':
                            s.task.status = 'IN_PROGRESS'
                        s.task.save(update_fields=['total_duration_seconds', 'status', 'updated_at'])

                    segs = list(s.work_segments or [])
                    segs.append({
                        'start_time': seg_start_str,
                        'end_time': cutoff_utc_str,
                        'duration_seconds': seg_sec
                    })
                    s.work_segments = segs

                s.current_segment_start = None
                s.end_time = cutoff_utc_str
                s.status = 'ENDED'
                s.updated_at = cutoff_utc_str
                s.save()

                if s.task_log_id:
                    TaskLog.objects.filter(task_id=s.task_log_id).update(
                        duration_seconds=s.duration_seconds,
                        work_segments=s.work_segments,
                        current_segment_start=None,
                        end_time=cutoff_utc_str,
                        status='ENDED',
                        is_explicit_completed=False,
                        updated_at=cutoff_utc_str
                    )

                if s.task and s.task.project:
                    actor_name = f"{user.first_name} {user.last_name}".strip() or user.username
                    ProjectAuditHistory.objects.create(
                        project=s.task.project,
                        task=s.task,
                        action='SESSION_STOPPED',
                        actor=user,
                        actor_name=actor_name,
                        details={'reason': f'Automatic workday cutoff at {cutoff_label} ({source})'}
                    )

            # 2. Close any lingering generic TaskLogs for target_date (or earlier)
            unclosed_tasklogs = TaskLog.objects.filter(
                user_id=user_id,
                status__in=['IN_PROGRESS', 'PAUSED']
            )
            for tl in unclosed_tasklogs:
                tl_date = None
                if tl.start_time:
                    tl_start_dt = parse_iso_utc(tl.start_time)
                    if tl_start_dt:
                        tl_date = tl_start_dt.astimezone(IST_TZ).date()

                if tl_date is None or tl_date <= target_date:
                    seg_sec = 0
                    if tl.status == 'IN_PROGRESS':
                        seg_start_str = tl.current_segment_start or tl.start_time
                        if seg_start_str:
                            s_dt = parse_iso_utc(seg_start_str)
                            if s_dt and s_dt < cutoff_utc:
                                seg_sec = max(0, int((cutoff_utc - s_dt).total_seconds()))
                            else:
                                seg_sec = 0
                        tl.duration_seconds += seg_sec
                        segs = list(tl.work_segments or [])
                        segs.append({
                            'start_time': seg_start_str,
                            'end_time': cutoff_utc_str,
                            'duration_seconds': seg_sec
                        })
                        tl.work_segments = segs

                    tl.current_segment_start = None
                    tl.end_time = cutoff_utc_str
                    tl.status = 'ENDED'
                    tl.is_explicit_completed = False
                    tl.updated_at = cutoff_utc_str
                    tl.save()

            # 3. Write attendance END_WORK event if attendance was active
            event_created = None
            if attendance_was_active:
                has_end_for_shift = any(
                    e.get('event_type') == 'END_WORK'
                    and parse_iso_utc(e.get('timestamp'))
                    and parse_iso_utc(e['timestamp']) >= parse_iso_utc(today_events[0]['timestamp'])
                    for e in events
                ) if today_events else False

                if not has_end_for_shift:
                    event_created = storage.record_event(
                        user_id=user_id,
                        event_type='END_WORK',
                        source=source,
                        timestamp=cutoff_utc
                    )
            elif not is_already_ended and today_events:
                last_ev = today_events[-1]
                if last_ev.get('event_type') in ['START_WORK', 'START_BREAK', 'RESUME_WORK']:
                    event_created = storage.record_event(
                        user_id=user_id,
                        event_type='END_WORK',
                        source=source,
                        timestamp=cutoff_utc
                    )

            cache.clear()
            return {
                'closed': True,
                'user_id': user_id,
                'cutoff_utc': cutoff_utc_str,
                'event': event_created,
                'status': 'Ended'
            }


def enforce_user_workday_cutoff(user_id, now_ist=None):
    """
    Checks if `user_id` has any unclosed sessions that are past their dynamic shift `slot_out_dt`.
    Closes them immediately and deterministically at the employee's `slot_out_dt`.
    """
    if now_ist is None:
        now_ist = get_current_ist_time()

    today_date = now_ist.date()

    from .models import User
    from .storage_adapter import storage

    user = User.objects.filter(id=int(user_id)).first()
    if not user or user.role != 'EMPLOYEE':
        return

    # 1. Check for past unclosed dates
    events = storage.get_events_for_user(user_id)
    if events:
        last_dt = parse_iso_utc(events[-1]['timestamp'])
        if last_dt:
            last_date = last_dt.astimezone(IST_TZ).date()
            if last_date < today_date and events[-1].get('event_type') in ['START_WORK', 'START_BREAK', 'RESUME_WORK']:
                old_shift = get_employee_shift_for_date(user, last_date)
                if now_ist >= old_shift.slot_out_dt:
                    close_single_user_at_cutoff(
                        user_id,
                        last_date,
                        old_shift.slot_out_dt.astimezone(timezone.utc),
                        source="past_cutoff_sync",
                    )

    # 2. Check today's shift cutoff for this user
    today_shift = get_employee_shift_for_date(user, today_date)
    if now_ist >= today_shift.slot_out_dt:
        close_single_user_at_cutoff(
            user_id,
            today_date,
            today_shift.slot_out_dt.astimezone(timezone.utc),
            source="auto_cutoff",
        )


def close_all_active_sessions_at_cutoff(target_date=None, now_ist=None, force=False):
    """
    Iterates over all active employee accounts and closes any sessions whose resolved
    per-employee shift cutoff (`slot_out_dt`) has been reached.
    Uses batch queries to avoid N+1 database queries during polling/scheduling.
    """
    if now_ist is None:
        now_ist = get_current_ist_time()

    today_date = now_ist.date()
    effective_date = target_date or today_date

    from .models import User, WorkSession, TaskLog, TimesheetEntry
    from .storage_adapter import storage
    from .views import calculate_day_metrics

    employees = list(User.objects.filter(role='EMPLOYEE', is_active=True))
    closed_users = []
    if not employees:
        return {
            'closed_count': 0,
            'closed_users': closed_users,
            'checked_at_ist': now_ist.isoformat(),
        }

    emp_ids = [emp.id for emp in employees]
    dates_to_check = [effective_date]
    if target_date is None:
        yesterday_date = effective_date - timedelta(days=1)
        if yesterday_date not in dates_to_check:
            dates_to_check.insert(0, yesterday_date)
    date_strs = [d.isoformat() for d in dates_to_check]
    max_date_str = max(date_strs)

    # Preload events, TimesheetEntry snapshots, and active WorkSession/TaskLog rows in 4 batched queries
    events_by_user = {}
    for ev in storage.get_all_events():
        uid = int(ev.get('user_id', -1))
        events_by_user.setdefault(uid, []).append(ev)

    entries_by_user_date = {}
    for entry in TimesheetEntry.objects.filter(
        user_id__in=emp_ids, date__in=date_strs
    ).values('user_id', 'date', 'slot_in_time', 'slot_out_time', 'grace_minutes'):
        entries_by_user_date[(int(entry['user_id']), entry['date'])] = entry

    active_ws_dates_by_user = {}
    for uid, d_str in WorkSession.objects.filter(
        user_id__in=emp_ids, date__lte=max_date_str, status__in=['IN_PROGRESS', 'PAUSED']
    ).values_list('user_id', 'date'):
        active_ws_dates_by_user.setdefault(int(uid), []).append(d_str or '')

    active_tl_dates_by_user = {}
    for uid, d_str in TaskLog.objects.filter(
        user_id__in=emp_ids, date__lte=max_date_str, status__in=['IN_PROGRESS', 'PAUSED']
    ).values_list('user_id', 'date'):
        active_tl_dates_by_user.setdefault(int(uid), []).append(d_str or '')

    for emp in employees:
        events = events_by_user.get(emp.id, [])
        for check_date in dates_to_check:
            check_date_str = check_date.isoformat()
            emp_shift = get_employee_shift_for_date(
                emp, check_date, entry_override=entries_by_user_date.get((emp.id, check_date_str), {})
            )
            cutoff_dt = emp_shift.slot_out_dt
            cutoff_utc = cutoff_dt.astimezone(timezone.utc)

            if not force and now_ist < cutoff_dt:
                continue

            day_events = [
                e for e in events
                if parse_iso_utc(e.get('timestamp')) and parse_iso_utc(e['timestamp']).astimezone(IST_TZ).date() == check_date
            ]
            metrics = calculate_day_metrics(day_events, cutoff_utc, user=emp, target_date=check_date, shift=emp_shift)
            has_active_attendance = metrics.get('status') in ['Working', 'On Break']

            has_active_work_sessions = any(
                (not d_s or d_s <= check_date_str) for d_s in active_ws_dates_by_user.get(emp.id, [])
            )
            has_active_task_logs = any(
                (not d_s or d_s <= check_date_str) for d_s in active_tl_dates_by_user.get(emp.id, [])
            )

            if has_active_attendance or has_active_work_sessions or has_active_task_logs:
                res = close_single_user_at_cutoff(emp.id, check_date, cutoff_utc, source="scheduler")
                if res.get('closed') and emp.id not in closed_users:
                    closed_users.append(emp.id)

    return {
        'closed_count': len(closed_users),
        'closed_users': closed_users,
        'checked_at_ist': now_ist.isoformat(),
    }


run_auto_closure_check = close_all_active_sessions_at_cutoff


# Background Scheduler Thread Management
_SCHEDULER_THREAD = None
_SCHEDULER_RUNNING = False
_SCHEDULER_LOCK = threading.Lock()


def _background_scheduler_loop():
    """
    Background daemon loop that checks every 30 seconds across all employee shifts.
    Any active employee whose current IST time >= their `slot_out_dt` is closed
    at their exact shift cutoff timestamp.
    """
    global _SCHEDULER_RUNNING
    logger.info("TimeTracker Dynamic Per-Employee Workday Auto-Cutoff Scheduler started.")
    while _SCHEDULER_RUNNING:
        try:
            lock_acquired = cache.add("auto_cutoff_tick_lock", "locked", timeout=25)
            if lock_acquired:
                now_ist = get_current_ist_time()
                result = close_all_active_sessions_at_cutoff(now_ist=now_ist)
                if result.get('closed_count', 0) > 0:
                    logger.info(
                        f"Auto-Cutoff Scheduler closed {result['closed_count']} employee workdays at per-employee shift cutoffs: {result['closed_users']}"
                    )
        except Exception as e:
            logger.error(f"Error in auto-cutoff scheduler loop: {e}", exc_info=True)
        pytime.sleep(30)


def start_background_scheduler():
    """Starts the in-process background daemon scheduler if not already running."""
    global _SCHEDULER_THREAD, _SCHEDULER_RUNNING
    with _SCHEDULER_LOCK:
        if _SCHEDULER_RUNNING:
            return
        _SCHEDULER_RUNNING = True
        _SCHEDULER_THREAD = threading.Thread(target=_background_scheduler_loop, daemon=True, name="AutoCutoffScheduler")
        _SCHEDULER_THREAD.start()


def stop_background_scheduler():
    """Stops the in-process background daemon scheduler."""
    global _SCHEDULER_RUNNING
    with _SCHEDULER_LOCK:
        _SCHEDULER_RUNNING = False
