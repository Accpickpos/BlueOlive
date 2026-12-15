"""
Run the subscription lifecycle now (normally Celery beat runs it daily at
06:00): end lapsed trials/periods and send the billing reminders due today.

    python manage.py process_subscriptions
"""

from django.core.management.base import BaseCommand
from tenancy.subscription_lifecycle import process_subscriptions


class Command(BaseCommand):
    help = "End lapsed trials/subscriptions and send billing reminders"

    def handle(self, *args, **options):
        summary = process_subscriptions()
        self.stdout.write(self.style.SUCCESS(str(summary)))
