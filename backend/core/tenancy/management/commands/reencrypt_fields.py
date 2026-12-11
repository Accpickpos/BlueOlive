"""
Rewrite every EncryptedCharField value with the current first key in
FIELD_ENCRYPTION_KEYS. Covers the platform DB and every shop schema in every
tenant DB.

Use it after rotating keys (see tenancy/crypto.py). The migrations already
encrypt old signed/plain values, so it isn't needed for the upgrade itself.

    python manage.py reencrypt_fields --dry-run
    python manage.py reencrypt_fields
    python manage.py reencrypt_fields --print-derived-key
"""

from django.apps import apps
from django.conf import settings
from django.core.management.base import BaseCommand, CommandError
from django.db import connections
from tenancy.crypto import derived_key, reencrypt_table
from tenancy.models import EncryptedCharField, Tenant
from tenancy.utils import register_tenant_connection


def encrypted_tables():
    """{app_label: [(table, [columns])]} for every model with encrypted fields."""
    found = {}
    for model in apps.get_models():
        cols = [
            f.column
            for f in model._meta.concrete_fields
            if isinstance(f, EncryptedCharField)
        ]
        if cols and not model._meta.proxy:
            found.setdefault(model._meta.app_label, []).append(
                (model._meta.db_table, cols)
            )
    return found


def table_exists(connection, schema, table):
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT 1 FROM information_schema.tables "
            "WHERE table_schema = %s AND table_name = %s",
            [schema, table],
        )
        return cursor.fetchone() is not None


class Command(BaseCommand):
    help = "Re-encrypt stored secrets with the current FIELD_ENCRYPTION_KEYS key"

    def add_arguments(self, parser):
        parser.add_argument("--dry-run", action="store_true")
        parser.add_argument("--tenant", help="Only this tenant slug")
        parser.add_argument(
            "--print-derived-key",
            action="store_true",
            help="Print the key derived from SECRET_KEY (used when "
            "FIELD_ENCRYPTION_KEYS is empty) and exit",
        )

    def handle(self, *args, **opts):
        if opts["print_derived_key"]:
            self.stdout.write(derived_key(settings.SECRET_KEY).decode())
            return

        dry = opts["dry_run"]
        shop_labels = set(getattr(settings, "SHOP_APP_LABELS", []))
        tables = encrypted_tables()
        platform = [
            t for label, ts in tables.items() if label not in shop_labels for t in ts
        ]
        shop = [t for label, ts in tables.items() if label in shop_labels for t in ts]
        total = failures = 0

        if not opts["tenant"]:
            conn = connections["default"]
            for table, cols in platform:
                n = reencrypt_table(conn, table, cols, dry_run=dry)
                total += n
                self.stdout.write(f"platform / {table}: {n}")

        tenants = Tenant.objects.filter(setup_status__in=("db_ready", "ready"))
        if opts["tenant"]:
            tenants = tenants.filter(slug=opts["tenant"])
            if not tenants.exists():
                raise CommandError(f"No ready tenant with slug {opts['tenant']!r}")

        for tenant in tenants:
            try:
                register_tenant_connection(tenant, public_only=True)
                conn = connections[tenant.db_alias]
                for shop_obj in tenant.shops.all():
                    schema = shop_obj.schema_name
                    for table, cols in shop:
                        if not table_exists(conn, schema, table):
                            continue
                        n = reencrypt_table(
                            conn, table, cols, schema=schema, dry_run=dry
                        )
                        total += n
                        if n:
                            self.stdout.write(
                                f"{tenant.slug} / {schema} / {table}: {n}"
                            )
            except Exception as exc:  # one broken tenant shouldn't stop the rest
                failures += 1
                self.stderr.write(self.style.ERROR(f"{tenant.slug}: {exc}"))
            finally:
                if tenant.db_alias in connections.databases:
                    connections[tenant.db_alias].close()

        verb = "would re-encrypt" if dry else "re-encrypted"
        self.stdout.write(self.style.SUCCESS(f"Done: {verb} {total} value(s)"))
        if failures:
            raise CommandError(f"{failures} tenant(s) failed; see above")
