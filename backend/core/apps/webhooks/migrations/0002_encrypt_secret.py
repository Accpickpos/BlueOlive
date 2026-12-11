from django.db import migrations

from tenancy.crypto import encrypt_columns_migration


class Migration(migrations.Migration):

    dependencies = [
        ("webhooks", "0001_initial"),
    ]

    operations = [
        encrypt_columns_migration("webhooks", "WebhookEndpoint", ["secret"]),
    ]
