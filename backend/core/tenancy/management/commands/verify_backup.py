from django.core.management.base import BaseCommand, CommandError
from tenancy.backups import (
    BackupError,
    latest_backup_age_hours,
    resolve_backup,
    restore_test,
    verify_checksums,
)


class Command(BaseCommand):
    help = (
        "Check a backup's files against its checksums and, with --restore-test, "
        "actually restore every dump into a throwaway database to prove it "
        "works. Exits non-zero on any problem, so it can drive alerts."
    )

    def add_arguments(self, parser):
        parser.add_argument("backup", nargs="?", default="latest")
        parser.add_argument("--dir", help="Backup root (default: BACKUP_DIR)")
        parser.add_argument("--restore-test", action="store_true")
        parser.add_argument(
            "--max-age-hours",
            type=float,
            help="Also fail if the newest successful backup is older than this",
        )

    def handle(self, *args, **opts):
        problems = []

        if opts.get("max_age_hours") is not None:
            age = latest_backup_age_hours(opts.get("dir"))
            if age is None:
                problems.append("no successful backup exists")
            elif age > opts["max_age_hours"]:
                problems.append(
                    f"newest successful backup is {age:.1f}h old "
                    f"(limit {opts['max_age_hours']}h)"
                )

        try:
            run_dir = resolve_backup(opts["backup"], opts.get("dir"))
        except BackupError as exc:
            raise CommandError("; ".join(problems + [str(exc)]))

        self.stdout.write(f"Verifying {run_dir.name}")
        problems += verify_checksums(run_dir)

        if opts["restore_test"] and not problems:
            for r in restore_test(run_dir):
                if r["status"] == "ok":
                    self.stdout.write(
                        f"  restore ok   {r['label']:<40} {r['tables']} tables"
                    )
                else:
                    problems.append(
                        f"{r['label']}: restore {r['status']} {r.get('error', '')}".strip()
                    )

        if problems:
            for p in problems:
                self.stdout.write(self.style.ERROR(f"  {p}"))
            raise CommandError(f"Backup verification failed ({len(problems)} problems)")
        self.stdout.write(self.style.SUCCESS("Backup verified"))
