from django.core.management.base import BaseCommand, CommandError
from tenancy.backups import BackupError, run_backup


class Command(BaseCommand):
    help = (
        "Back up the platform database, every tenant database and uploaded "
        "media into a new timestamped folder under BACKUP_DIR, then prune old "
        "backups. Exits non-zero if anything failed, so cron/monitoring notices."
    )

    def add_arguments(self, parser):
        parser.add_argument("--dir", help="Backup root (default: BACKUP_DIR)")
        parser.add_argument(
            "--tenant",
            action="append",
            dest="tenants",
            metavar="SLUG",
            help="Only back up this tenant (repeatable). Skips the platform DB "
            "unless --with-platform is also given.",
        )
        parser.add_argument("--with-platform", action="store_true")
        parser.add_argument("--no-media", action="store_true")
        parser.add_argument(
            "--no-upload", action="store_true", help="Skip BACKUP_UPLOAD_COMMAND"
        )
        parser.add_argument("--no-prune", action="store_true")

    def handle(self, *args, **opts):
        tenants = opts.get("tenants")
        try:
            result = run_backup(
                root=opts.get("dir"),
                tenant_slugs=tenants,
                include_platform=not tenants or opts["with_platform"],
                include_media=False if opts["no_media"] else None,
                upload=not opts["no_upload"],
                prune=not opts["no_prune"],
            )
        except BackupError as exc:
            raise CommandError(str(exc))

        for entry in result.entries:
            if entry["status"] == "ok":
                size_mb = entry["size"] / 1024 / 1024
                self.stdout.write(
                    f"  ok      {entry['label']:<40} {size_mb:8.1f} MB  {entry['duration_s']}s"
                )
            else:
                self.stdout.write(
                    self.style.ERROR(f"  FAILED  {entry['label']:<40} {entry['error']}")
                )
        if result.upload:
            self.stdout.write(f"  upload: {result.upload['status']}")
        for name in result.pruned:
            self.stdout.write(f"  pruned old backup {name}")

        if result.ok:
            self.stdout.write(self.style.SUCCESS(f"Backup {result.name} complete"))
        else:
            raise CommandError(
                f"Backup {result.name} finished with status '{result.status}' - see above"
            )
