from datetime import time

# ============================================================
# TIME & ATTENDANCE POLICY CONSTANTS
# ============================================================

# Working hours requirements (Centralized Source of Truth):
# - Required working hours: 8 hours (480 minutes / 28,800 seconds) of valid working time.
# - Break duration: 1 hour (60 minutes / 3,600 seconds).
# - Total expected office duration: 9 hours (8 working hours + 1-hour break).

REQUIRED_WORKING_HOURS = 8
REQUIRED_WORKING_MINUTES = 480  # 8 hours = 480 minutes
REQUIRED_WORK_SECONDS = REQUIRED_WORKING_MINUTES * 60  # 28,800 seconds

BREAK_DURATION_MINUTES = 60  # 1 hour
BREAK_DURATION_SECONDS = BREAK_DURATION_MINUTES * 60  # 3,600 seconds
EXPECTED_OFFICE_HOURS = 9    # 8h work + 1h break = 9h expected shift span

# Default per-employee fallback shift (Asia/Kolkata IST)
DEFAULT_SLOT_IN_TIME_STR = '10:00'
DEFAULT_SLOT_OUT_TIME_STR = '19:00'
DEFAULT_SLOT_IN_TIME = time(10, 0, 0)
DEFAULT_SLOT_OUT_TIME = time(19, 0, 0)
DEFAULT_GRACE_MINUTES = 5

# Backwards-compatible aliases
OFFICE_START_TIME_STR = DEFAULT_SLOT_IN_TIME_STR
OFFICE_CUTOFF_TIME_STR = DEFAULT_SLOT_OUT_TIME_STR
OFFICE_GRACE_CUTOFF_TIME_STR = '10:05:00'
