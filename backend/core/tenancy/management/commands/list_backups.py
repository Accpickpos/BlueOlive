from django.core.management.base import BaseCommand
from tenancy.backups import backup_root, list_backups


class Command(BaseCommand):
    help = "List backup runs (newest first) with their status and contents."

    def add_arguments(self, parser):
        parser.add_argument("--dir", help="Backup root (default: BACKUP_DIR)")
        parser.add_argument(
            "--detail", action="store_true", help="Show every database in each run"
        )

    def handle(self, *args, **opts):
        runs = list_backups(opts.get("dir"))
        if not runs:
            self.stdout.write(f"No backups in {backup_root(opts.get('dir'))}")
            return
        for path, manifest in runs:
            if manifest is None:
                self.stdout.write(self.style.WARNING(f"{path.name}  (no manifest)"))
                continue
            entries = manifest.get("entries", [])
            ok = sum(1 for e in entries if e["status"] == "ok")
            size = sum(e.get("size", 0) for e in entries) / 1024 / 1024
            style = (
                self.style.SUCCESS if manifest["status"] == "ok" else self.style.ERROR
            )
            self.stdout.write(
                style(
                    f"{path.name}  {manifest['status']:<8} {ok}/{len(entries)} databases  {size:.1f} MB"
                )
            )
            if opts["detail"]:
                for e in entries:
                    self.stdout.write(
                        f"    {e['status']:<7} {e['label']:<40} {e.get('tenant_name', '')}"
                    )
