# tenancy/test_subscriptions.py
"""
Tenants get a trial subscription at signup (and via ensure_subscriptions).

Run with: DISABLE_TENANT_ROUTER=1 python manage.py test tenancy.test_subscriptions
"""

from datetime import date, timedelta
from decimal import Decimal
from io import StringIO

from django.conf import settings
from django.core.management import call_command
from django.test import TestCase, override_settings
from tenancy.models import Subscription, SubscriptionPlan, Tenant
from tenancy.subscriptions import resolve_signup_plan, start_trial_subscription

SIGNUP_URL = "/api/v1/users/auth/signup/"


def _make_tenant(name):
    db = settings.DATABASES["default"]
    return Tenant.objects.create(
        name=name,
        slug=name.lower(),
        subdomain=name.lower(),
        db_name=db["NAME"],
        db_user=db.get("USER", "postgres"),
        db_password=db.get("PASSWORD", ""),
        db_host=db.get("HOST", "localhost"),
        db_port=db.get("PORT", 5432),
    )


class _Plans(TestCase):
    def setUp(self):
        self.trial_plan = SubscriptionPlan.objects.create(
            name="Trial", slug="t-trial", price=0, is_trial=True, sort_order=0
        )
        self.starter = SubscriptionPlan.objects.create(
            name="Starter", slug="t-starter", price=Decimal("299"), sort_order=1
        )
        self.growth = SubscriptionPlan.objects.create(
            name="Growth", slug="t-growth", price=Decimal("599"), sort_order=2
        )


@override_settings(SUBSCRIPTION_TRIAL_DAYS=14)
class StartTrialTests(_Plans):
    def test_starts_trial_on_given_plan(self):
        tenant = _make_tenant("Alpha")
        sub = start_trial_subscription(tenant, self.growth)

        self.assertEqual(sub.plan, self.growth)
        self.assertEqual(sub.status, "TRIAL")
        self.assertEqual(sub.trial_end_date, date.today() + timedelta(days=14))
        self.assertEqual(sub.end_date, sub.trial_end_date)

    def test_existing_subscription_left_alone(self):
        tenant = _make_tenant("Beta")
        first = start_trial_subscription(tenant, self.growth)
        again = start_trial_subscription(tenant, self.starter)

        self.assertEqual(again.pk, first.pk)
        self.assertEqual(again.plan, self.growth)

    def test_plan_resolution(self):
        self.assertEqual(resolve_signup_plan(self.growth.id), self.growth)
        self.assertEqual(resolve_signup_plan(str(self.growth.id)), self.growth)
        # Missing, junk, or inactive → cheapest paid plan
        self.assertEqual(resolve_signup_plan(None), self.starter)
        self.assertEqual(resolve_signup_plan("abc"), self.starter)
        self.growth.is_active = False
        self.growth.save()
        self.assertEqual(resolve_signup_plan(self.growth.id), self.starter)


class EnsureSubscriptionsCommandTests(_Plans):
    def test_backfills_only_tenants_without_one(self):
        has_one = _make_tenant("Gamma")
        start_trial_subscription(has_one, self.growth)
        missing = _make_tenant("Delta")

        call_command("ensure_subscriptions", stdout=StringIO())

        self.assertEqual(Subscription.objects.count(), 2)
        self.assertEqual(Subscription.objects.get(tenant=has_one).plan, self.growth)
        self.assertEqual(Subscription.objects.get(tenant=missing).plan, self.starter)

    def test_dry_run_changes_nothing(self):
        _make_tenant("Epsilon")
        call_command("ensure_subscriptions", "--dry-run", stdout=StringIO())
        self.assertFalse(Subscription.objects.exists())


class SignupCreatesSubscriptionTests(_Plans):
    def _signup(self, **extra):
        data = {
            "company_name": "Signup Co",
            "subdomain": "signupco",
            "username": "owner",
            "email": "owner@example.com",
            "password": "s3cure-pass!",  # nosec B105 - test value
            "confirm_password": "s3cure-pass!",  # nosec B105 - test value
        }
        data.update(extra)
        return self.client.post(SIGNUP_URL, data, content_type="application/json")

    def test_signup_starts_trial_on_chosen_plan(self):
        resp = self._signup(subscription_plan_id=self.growth.id)

        self.assertLess(resp.status_code, 300, resp.content)
        sub = Subscription.objects.get(tenant__subdomain="signupco")
        self.assertEqual(sub.plan, self.growth)
        self.assertEqual(sub.status, "TRIAL")

    def test_signup_without_plan_uses_default(self):
        resp = self._signup()

        self.assertLess(resp.status_code, 300, resp.content)
        sub = Subscription.objects.get(tenant__subdomain="signupco")
        self.assertEqual(sub.plan, self.starter)
