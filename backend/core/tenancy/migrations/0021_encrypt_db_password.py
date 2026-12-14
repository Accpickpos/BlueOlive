from django.db import migrations

from tenancy.crypto import encrypt_columns_migration


class Migration(migrations.Migration):

    dependencies = [
        ("tenancy", "0020_shop_setup_error_tenant_setup_error"),
    ]

    operations = [
        encrypt_columns_migration("tenancy", "Tenant", ["db_password"]),
    ]
