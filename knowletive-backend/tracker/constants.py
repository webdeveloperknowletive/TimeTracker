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
EXPECTED_OFFICE_HOURS = 9    # 8h work + 1h break = 9h expected total duration

# Office timing defaults (Asia/Kolkata IST)
OFFICE_START_TIME_STR = '10:30'
OFFICE_CUTOFF_TIME_STR = '19:30'
OFFICE_GRACE_CUTOFF_TIME_STR = '10:35:00'
