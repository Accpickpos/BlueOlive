"""
Give every tenant without a subscription a free trial, so it can see and
pay for its plan on the Billing page.

Tenants created before signup started creating subscriptions have none.

    python manage.py ensure_subscriptions --dry-run
    python manage.py ensure_subscriptions
    python manage.py ensure_subscriptions --plan starter --trial-days 30
"""

from django.core.management.base import BaseCommand, CommandError
from tenancy.models import Subscription, SubscriptionPlan, Tenant
from tenancy.subscriptions import default_signup_plan, start_trial_subscription


class Command(BaseCommand):
    help = "Start a free-trial subscription for every tenant that has none"

    def add_arguments(self, parser):
        parser.add_argument("--dry-run", action="store_true")
        parser.add_argument(
            "--plan", help="Plan slug (default: cheapest active paid plan)"
        )
        parser.add_argument(
            "--trial-days",
            type=int,
            help="Trial length in days (default: SUBSCRIPTION_TRIAL_DAYS)",
        )

    def handle(self, *args, **options):
        if options["plan"]:
            plan = SubscriptionPlan.objects.filter(slug=options["plan"]).first()
            if plan is None:
                raise CommandError(f"No plan with slug '{options['plan']}'")
        else:
            plan = default_signup_plan()
            if plan is None:
                raise CommandError(
                    "No subscription plans exist. Run: python manage.py seed_subscriptions"
                )

        with_sub = Subscription.objects.values_list("tenant_id", flat=True)
        tenants = Tenant.objects.exclude(id__in=with_sub).order_by("id")
        if not tenants:
            self.stdout.write("Every tenant already has a subscription.")
            return

        for tenant in tenants:
            if options["dry_run"]:
                self.stdout.write(f"Would start trial on '{plan.slug}' for {tenant}")
                continue
            sub = start_trial_subscription(tenant, plan, options["trial_days"])
            self.stdout.write(
                self.style.SUCCESS(
                    f"{tenant}: trial on '{plan.slug}' until {sub.trial_end_date}"
                )
            )
