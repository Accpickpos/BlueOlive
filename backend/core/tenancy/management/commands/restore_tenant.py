from django.core.management.base import BaseCommand, CommandError
from tenancy.backups import (
    PLATFORM_LABEL,
    BackupError,
    _platform_conn,
    replace_tenant_database,
    resolve_backup,
    restore_as_new_database,
    tenant_conn,
    tenant_label,
)


class Command(BaseCommand):
    help = (
        "Restore one tenant (or the platform DB) from a backup.\n\n"
        "  --as-new-db NAME  restore into a new database; nothing live changes.\n"
        "                    Use this to inspect or recover individual records.\n"
        "  --replace         swap the tenant's live DB for the backup. The current\n"
        "                    DB is kept as <name>__pre_restore_<timestamp>.\n"
        "                    Requires --yes. Tenants only."
    )

    def add_arguments(self, parser):
        parser.add_argument("backup", help="Backup folder name, or 'latest'")
        parser.add_argument(
            "--tenant",
            required=True,
            help=f"Tenant slug or id, or '{PLATFORM_LABEL}' for the platform DB",
        )
        parser.add_argument("--dir", help="Backup root (default: BACKUP_DIR)")
        mode = parser.add_mutually_exclusive_group(required=True)
        mode.add_argument("--as-new-db", metavar="NAME")
        mode.add_argument("--replace", action="store_true")
        parser.add_argument(
            "--yes", action="store_true", help="Confirm a --replace restore"
        )

    def handle(self, *args, **opts):
        try:
            run_dir = resolve_backup(opts["backup"], opts.get("dir"))
            if opts["tenant"] == PLATFORM_LABEL:
                if opts["replace"]:
                    raise CommandError(
                        "The platform DB can only be restored with --as-new-db; "
                        "then point DB_NAME at it and restart the app."
                    )
                name = restore_as_new_database(
                    run_dir, PLATFORM_LABEL, _platform_conn(), opts["as_new_db"]
                )
                self.stdout.write(
                    self.style.SUCCESS(f"Restored platform DB into '{name}'")
                )
                return

            tenant = self._get_tenant(opts["tenant"])
            if opts["as_new_db"]:
                name = restore_as_new_database(
                    run_dir,
                    tenant_label(tenant),
                    tenant_conn(tenant),
                    opts["as_new_db"],
                )
                self.stdout.write(
                    self.style.SUCCESS(
                        f"Restored {tenant.name} from {run_dir.name} into '{name}'. "
                        f"The live database '{tenant.db_name}' was not changed."
                    )
                )
                return

            if not opts["yes"]:
                raise CommandError(
                    f"This replaces ALL live data for '{tenant.name}' "
                    f"(database '{tenant.db_name}') with backup {run_dir.name}. "
                    f"Anything entered since then will only exist in the kept "
                    f"pre-restore copy. Re-run with --yes to proceed."
                )
            swapped = replace_tenant_database(run_dir, tenant)
        except BackupError as exc:
            raise CommandError(str(exc))

        self.stdout.write(
            self.style.SUCCESS(
                f"{tenant.name} restored from {run_dir.name}. Previous database kept "
                f"as '{swapped['previous']}'. To undo: rename '{swapped['live']}' "
                f"away and rename '{swapped['previous']}' back to '{swapped['live']}'."
            )
        )

    def _get_tenant(self, ident):
        from tenancy.models import Tenant

        qs = Tenant.objects.all()
        tenant = qs.filter(slug=ident).first()
        if tenant is None and ident.isdigit():
            tenant = qs.filter(id=int(ident)).first()
        if tenant is None:
            raise CommandError(f"Tenant '{ident}' not found")
        return tenant
