from datetime import date
from django.core.management.base import BaseCommand
from tracker.auto_closure_service import (
    close_all_active_sessions_at_cutoff,
    get_current_ist_time,
)


class Command(BaseCommand):
    help = "Enforces per-employee dynamic shift automatic workday closure in Asia/Kolkata (IST)."

    def add_arguments(self, parser):
        parser.add_argument(
            '--force',
            action='store_true',
            help='Force closure of active sessions using each employee shift cutoff even if executed before shift end.',
        )
        parser.add_argument(
            '--date',
            type=str,
            default=None,
            help='Specific target date (YYYY-MM-DD) to close sessions for. Defaults to today.',
        )

    def handle(self, *args, **options):
        force = options['force']
        target_date_str = options['date']
        target_date = date.fromisoformat(target_date_str) if target_date_str else None
        now_ist = get_current_ist_time()

        self.stdout.write(self.style.NOTICE("================================================================="))
        self.stdout.write(self.style.NOTICE(" TIMETRACKER DYNAMIC PER-EMPLOYEE WORKDAY AUTO-CLOSURE PIPELINE"))
        self.stdout.write(self.style.NOTICE("================================================================="))
        self.stdout.write(f"Current Server Time (IST): {now_ist.strftime('%Y-%m-%d %I:%M:%S %p')}")

        result = close_all_active_sessions_at_cutoff(target_date=target_date, now_ist=now_ist, force=force)
        closed_count = result.get('closed_count', 0)

        self.stdout.write(self.style.SUCCESS(
            f"Successfully verified & closed {closed_count} employee session(s) at their shift cutoffs."
        ))
        self.stdout.write(f"Checked At (IST): {result.get('checked_at_ist', now_ist.isoformat())}")
        if result.get('closed_users'):
            self.stdout.write(f"Affected User IDs: {result['closed_users']}")
