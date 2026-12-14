from django.db import migrations

from tenancy.crypto import encrypt_columns_migration


class Migration(migrations.Migration):

    dependencies = [
        ("stockfinder", "0004_connection_key_and_auto_actions"),
    ]

    operations = [
        encrypt_columns_migration(
            "stockfinder",
            "StockFinderConfig",
            ["api_key", "api_secret", "webhook_secret"],
        ),
    ]
