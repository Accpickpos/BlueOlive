# tenancy/management/commands/create_dev_tenant.py
"""
Create a development tenant for local testing.

Usage:
    python manage.py create_dev_tenant
    python manage.py create_dev_tenant --name "My Company" --slug mycompany --create-shop

Everything is set up in this process, in order: database -> shop schema ->
admin user. The background setup tasks that normally run when a Tenant/Shop
is saved are switched off for the rows created here (tenancy.signals.
setup_inline), so the two never race each other. Safe to re-run: every step
is idempotent and finishes whatever an earlier run left undone.
"""

from django.conf import settings
from django.contrib.auth.hashers import make_password
from django.core.management.base import BaseCommand, CommandError
from tenancy.models import Shop, Tenant
from tenancy.shop_manager import create_shop_schema, migrate_tenant_database
from tenancy.signals import setup_inline
from tenancy.utils import create_tenant_database_postgres, register_tenant_connection


class Command(BaseCommand):
    help = "Create a development tenant for localhost testing"

    def add_arguments(self, parser):
        parser.add_argument(
            "--name", type=str, default="Development Tenant", help="Tenant name"
        )
        parser.add_argument(
            "--slug",
            type=str,
            default="dev",
            help="Tenant slug (must match DEFAULT_TENANT_SLUG in settings)",
        )
        parser.add_argument(
            "--db-name", type=str, default="tenant_dev", help="Database name"
        )
        parser.add_argument(
            "--create-shop", action="store_true", help="Also create a default shop"
        )
        parser.add_argument(
            "--skip-existing",
            action="store_true",
            default=True,
            help="Reuse the tenant if it already exists (default: True, safe for Docker)",
        )

    def handle(self, *args, **options):
        name = options["name"]
        slug = options["slug"]

        self.stdout.write("\n" + "=" * 80)
        self.stdout.write("CREATE DEVELOPMENT TENANT")
        self.stdout.write("=" * 80 + "\n")

        tenant = self._get_or_create_tenant(name, slug, options["db_name"])
        self._ensure_database(tenant)
        if options["create_shop"]:
            self._ensure_shop(tenant, name)
        self._ensure_admin(tenant, slug)
        self._print_instructions(slug, options["create_shop"])

    # ------------------------------------------------------------------ steps

    def _get_or_create_tenant(self, name, slug, db_name):
        tenant = Tenant.objects.filter(slug=slug).first()
        if tenant:
            self.stdout.write(
                self.style.WARNING(f"Tenant '{slug}' already exists, reusing it.")
            )
            self.stdout.write(f"  Name: {tenant.name}")
            self.stdout.write(f"  Database: {tenant.db_name}")
            return tenant

        self.stdout.write("Creating tenant...")
        default_db = settings.DATABASES["default"]
        with setup_inline():
            tenant = Tenant.objects.create(
                name=name,
                slug=slug,
                subdomain=slug,
                db_name=db_name,
                db_host=default_db["HOST"],
                db_port=default_db["PORT"],
                db_user=default_db["USER"],
                db_password=default_db.get("PASSWORD", "postgres"),
                is_active=True,
            )
        self.stdout.write(self.style.SUCCESS(f"[OK] Tenant created: {tenant.name}"))
        return tenant

    def _ensure_database(self, tenant):
        """Create the tenant DB if missing and apply its core migrations."""
        self.stdout.write(f"\nSetting up database '{tenant.db_name}'...")
        default_db = settings.DATABASES["default"]
        try:
            create_tenant_database_postgres(
                tenant,
                {
                    "host": default_db["HOST"],
                    "port": default_db["PORT"],
                    "user": default_db["USER"],
                    "password": default_db["PASSWORD"],
                    "dbname": "postgres",
                },
            )
            register_tenant_connection(tenant, public_only=True)
            migrate_tenant_database(tenant)
        except Exception as exc:
            tenant.setup_status = "failed"
            tenant.setup_error = str(exc)
            tenant.save(update_fields=["setup_status", "setup_error"])
            raise CommandError(f"Database setup failed: {exc}") from exc

        if tenant.setup_status in ("pending", "failed"):
            tenant.setup_status = "db_ready"
            tenant.setup_error = ""
            tenant.save(update_fields=["setup_status", "setup_error"])
        self.stdout.write(self.style.SUCCESS("[OK] Database ready"))

    def _ensure_shop(self, tenant, name):
        self.stdout.write("\nSetting up default shop...")
        shop = Shop.objects.filter(tenant=tenant, code="MS001").first()
        if shop:
            self.stdout.write(self.style.WARNING("Shop 'MS001' already exists."))
        else:
            with setup_inline():
                shop = Shop.objects.create(
                    tenant=tenant,
                    name=f"{name} - Main Shop",
                    code="MS001",
                    schema_name="shop_main",
                    is_active=True,
                    is_head_office=True,
                )
            self.stdout.write(self.style.SUCCESS(f"[OK] Shop created: {shop.name}"))

        self.stdout.write(f"Creating/migrating schema '{shop.schema_name}'...")
        try:
            register_tenant_connection(tenant, shop=shop)
            create_shop_schema(tenant, shop.schema_name)
        except Exception as exc:
            shop.setup_status = "failed"
            shop.setup_error = str(exc)
            shop.save(update_fields=["setup_status", "setup_error"])
            raise CommandError(f"Shop schema setup failed: {exc}") from exc

        shop.setup_status = "ready"
        shop.setup_error = ""
        shop.save(update_fields=["setup_status", "setup_error"])
        self.stdout.write(self.style.SUCCESS("[OK] Shop schema ready"))

    def _ensure_admin(self, tenant, slug):
        from shop_users.models import ShopUser

        self.stdout.write("\nCreating admin user...")
        register_tenant_connection(tenant, public_only=True)  # shop_users is public
        username = f"admin@{slug}"
        users = ShopUser.objects.using(tenant.db_alias)
        if users.filter(username=username).exists():
            self.stdout.write(
                self.style.WARNING(f"Admin user '{username}' already exists, skipping.")
            )
        else:
            users.create(
                username=username,
                email=username,
                first_name="Admin",
                password=make_password("admin123"),  # dev only
                is_staff=True,
                is_superuser=False,
                role="ADMIN",
                tenant_id=tenant.id,
                is_active=True,
            )
            self.stdout.write(
                self.style.SUCCESS(f"[OK] Admin user created: {username}")
            )
            self.stdout.write(
                self.style.WARNING(
                    "  Default password: admin123 (CHANGE IN PRODUCTION!)"
                )
            )

        if tenant.setup_status == "db_ready":
            tenant.setup_status = "ready"
            tenant.save(update_fields=["setup_status"])

    def _print_instructions(self, slug, create_shop):
        default_slug = getattr(settings, "DEFAULT_TENANT_SLUG", None)
        if default_slug != slug:
            self.stdout.write(
                self.style.WARNING(
                    f"\nDEFAULT_TENANT_SLUG in settings is '{default_slug}'; "
                    f"set it to '{slug}' to use this tenant on localhost."
                )
            )

        self.stdout.write("\n" + "=" * 80)
        self.stdout.write("ACCESS")
        self.stdout.write("=" * 80)
        self.stdout.write("  http://127.0.0.1:8000/")
        self.stdout.write(f"  http://127.0.0.1:8000/?tenant={slug}")
        if create_shop:
            self.stdout.write(f"  http://127.0.0.1:8000/?tenant={slug}&shop=main")
        self.stdout.write("\nAdmin: http://127.0.0.1:8000/admin/")
        self.stdout.write(self.style.SUCCESS("\n✅ Development tenant ready!"))
