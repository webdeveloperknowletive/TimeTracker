"""
Per-employee dynamic shift resolution utilities for Knowletive TimeTracker.
Single source of truth for resolving an employee's shift start/end/grace
on any IST calendar date.
"""

from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
import zoneinfo

from .constants import (
    BREAK_DURATION_SECONDS,
    DEFAULT_GRACE_MINUTES,
    DEFAULT_SLOT_IN_TIME,
    DEFAULT_SLOT_OUT_TIME,
    EXPECTED_OFFICE_HOURS,
    REQUIRED_WORK_SECONDS,
)

IST_TZ = zoneinfo.ZoneInfo("Asia/Kolkata")


@dataclass(frozen=True)
class EmployeeShift:
    ist_date: date
    slot_in_dt: datetime
    slot_out_dt: datetime
    grace_minutes: int
    grace_cutoff_dt: datetime
    slot_in_str: str
    slot_out_str: str
    shift_display: str
    required_work_seconds: int = REQUIRED_WORK_SECONDS
    break_allowance_seconds: int = BREAK_DURATION_SECONDS
    is_overnight: bool = False
    source: str = "default"


def parse_hhmm_time(val):
    """
    Parses a 'HH:MM' or 'HH:MM:SS' string into (time_obj, is_24_hour_end).
    Returns (None, False) if empty or invalid.
    """
    if not val:
        return None, False
    raw = str(val).strip()
    if not raw:
        return None, False
    parts = raw.split(":")
    if len(parts) < 2:
        return None, False
    try:
        hour = int(parts[0])
        minute = int(parts[1])
        second = int(parts[2]) if len(parts) >= 3 else 0
        if hour == 24 and minute == 0 and second == 0:
            return time(0, 0, 0), True
        if 0 <= hour <= 23 and 0 <= minute <= 59 and 0 <= second <= 59:
            return time(hour, minute, second), False
    except (ValueError, TypeError):
        return None, False
    return None, False


def validate_hhmm_str(val):
    """Returns normalized 'HH:MM' string if valid, else None."""
    t_obj, is_24h = parse_hhmm_time(val)
    if t_obj is None:
        return None
    if is_24h:
        return "24:00"
    return f"{t_obj.hour:02d}:{t_obj.minute:02d}"


def calculate_slot_out_from_in(slot_in_str, span_hours=EXPECTED_OFFICE_HOURS):
    """
    Given a valid 'HH:MM' start string, computes the shift end 'HH:MM' string
    span_hours (default 9 hours: 8h work + 1h break) later.
    """
    in_t, _ = parse_hhmm_time(slot_in_str)
    if in_t is None:
        return None
    base_dt = datetime.combine(date(2000, 1, 1), in_t)
    end_dt = base_dt + timedelta(hours=span_hours)
    return end_dt.strftime("%H:%M")


def _extract_entry_shift_fields(entry):
    if entry is None:
        return "", "", None
    if isinstance(entry, dict):
        return (
            (entry.get("slot_in_time") or "").strip(),
            (entry.get("slot_out_time") or "").strip(),
            entry.get("grace_minutes"),
        )
    return (
        (getattr(entry, "slot_in_time", "") or "").strip(),
        (getattr(entry, "slot_out_time", "") or "").strip(),
        getattr(entry, "grace_minutes", None),
    )


def get_employee_shift_for_date(user, ist_date, entry_override=None):
    """
    Resolves the employee's shift schedule for `ist_date` (Asia/Kolkata).

    Resolution priority:
    1. Existing TimesheetEntry snapshot for `(user, ist_date)` when `slot_in_time`
       or `slot_out_time` is populated (preserves historical accuracy when admin
       edits a user's shift later).
    2. User's current profile fields (`user.slot_in_time`, `user.slot_out_time`,
       `user.grace_minutes`).
    3. System defaults from `constants.py` (`10:00 AM - 7:00 PM IST`, 5m grace,
       8h / 28,800s required work).
    """
    from .models import TimesheetEntry, User

    if isinstance(ist_date, datetime):
        ist_date = ist_date.astimezone(IST_TZ).date()
    elif isinstance(ist_date, str):
        ist_date = date.fromisoformat(ist_date.strip())

    user_obj = user
    if isinstance(user, int):
        user_obj = User.objects.filter(id=user).first()

    date_str = ist_date.isoformat()

    # 1. Check TimesheetEntry snapshot first
    entry = entry_override
    if entry is None and user_obj is not None and getattr(user_obj, "id", None) is not None:
        entry = TimesheetEntry.objects.filter(user_id=user_obj.id, date=date_str).first()

    snap_in, snap_out, snap_grace = _extract_entry_shift_fields(entry)

    raw_in = ""
    raw_out = ""
    raw_grace = None
    source = "default"

    if snap_in or snap_out:
        raw_in = snap_in
        raw_out = snap_out
        raw_grace = snap_grace
        source = "snapshot"
    elif user_obj is not None:
        prof_in = (getattr(user_obj, "slot_in_time", "") or "").strip()
        prof_out = (getattr(user_obj, "slot_out_time", "") or "").strip()
        if prof_in or prof_out:
            raw_in = prof_in
            raw_out = prof_out
            raw_grace = getattr(user_obj, "grace_minutes", None)
            source = "profile"

    in_time, _ = parse_hhmm_time(raw_in)
    if in_time is None:
        in_time = DEFAULT_SLOT_IN_TIME

    slot_in_dt = datetime.combine(ist_date, in_time, tzinfo=IST_TZ)

    out_time, out_is_24h = parse_hhmm_time(raw_out)
    if out_is_24h:
        slot_out_dt = datetime.combine(ist_date + timedelta(days=1), time(0, 0, 0), tzinfo=IST_TZ)
        is_overnight = True
    elif out_time is not None:
        is_overnight = out_time <= in_time
        out_date = ist_date + timedelta(days=1) if is_overnight else ist_date
        slot_out_dt = datetime.combine(out_date, out_time, tzinfo=IST_TZ)
    else:
        # Auto-calculate 9-hour span (8h work + 1h break) from slot_in_dt
        if source == "default":
            out_time = DEFAULT_SLOT_OUT_TIME
            is_overnight = False
            slot_out_dt = datetime.combine(ist_date, out_time, tzinfo=IST_TZ)
        else:
            slot_out_dt = slot_in_dt + timedelta(hours=EXPECTED_OFFICE_HOURS)
            is_overnight = slot_out_dt.date() > ist_date

    if raw_grace is not None:
        try:
            grace_minutes = max(0, int(raw_grace))
        except (ValueError, TypeError):
            grace_minutes = DEFAULT_GRACE_MINUTES
    else:
        grace_minutes = DEFAULT_GRACE_MINUTES

    grace_cutoff_dt = slot_in_dt + timedelta(minutes=grace_minutes)

    slot_in_str = slot_in_dt.strftime("%H:%M")
    slot_out_str = "24:00" if out_is_24h else slot_out_dt.strftime("%H:%M")
    shift_display = f"{slot_in_dt.strftime('%I:%M %p')} – {slot_out_dt.strftime('%I:%M %p')}"

    return EmployeeShift(
        ist_date=ist_date,
        slot_in_dt=slot_in_dt,
        slot_out_dt=slot_out_dt,
        grace_minutes=grace_minutes,
        grace_cutoff_dt=grace_cutoff_dt,
        slot_in_str=slot_in_str,
        slot_out_str=slot_out_str,
        shift_display=shift_display,
        required_work_seconds=REQUIRED_WORK_SECONDS,
        break_allowance_seconds=BREAK_DURATION_SECONDS,
        is_overnight=is_overnight,
        source=source,
    )
