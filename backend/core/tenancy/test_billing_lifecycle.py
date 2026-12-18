# tenancy/test_billing_lifecycle.py
"""
Subscription lifecycle (daily job + enforcement), cancel, change plan,
and plan price changes reaching subscribers.

Run with: DISABLE_TENANT_ROUTER=1 python manage.py test tenancy.test_billing_lifecycle
"""

from datetime import date, timedelta
from decimal import Decimal
from types import SimpleNamespace
from unittest import mock

from django.conf import settings
from django.core import mail
from django.http import HttpResponse
from django.test import RequestFactory, TestCase, override_settings
from rest_framework.test import APIClient
from tenancy.middleware import SubscriptionMiddleware
from tenancy.models import Subscription, SubscriptionPlan, Tenant
from tenancy.subscription_lifecycle import (
    effective_status,
    process_subscriptions,
    sync_plan_price,
)

TODAY = date.today()


class _Fixture(TestCase):
    def setUp(self):
        db = settings.DATABASES["default"]
        self.tenant = Tenant.objects.create(
            name="Life Co",
            slug="lifeco",
            subdomain="lifeco",
            email="owner@lifeco.example",
            country="ZA",
            db_name=db["NAME"],
            db_user=db.get("USER", "postgres"),
            db_password=db.get("PASSWORD", ""),
            db_host=db.get("HOST", "localhost"),
            db_port=db.get("PORT", 5432),
        )
        self.starter = SubscriptionPlan.objects.create(
            name="Starter", slug="l-starter", price=Decimal("299.00"), sort_order=1
        )
        self.growth = SubscriptionPlan.objects.create(
            name="Growth", slug="l-growth", price=Decimal("599.00"), sort_order=2
        )

    def _sub(self, status="ACTIVE", end_offset=10, trial=False, **extra):
        end = TODAY + timedelta(days=end_offset)
        return Subscription.objects.create(
            tenant=self.tenant,
            plan=self.starter,
            status=status,
            start_date=TODAY - timedelta(days=20),
            end_date=end,
            trial_end_date=end if trial else None,
            **extra,
        )


@override_settings(SUBSCRIPTION_GRACE_DAYS=3)
class EffectiveStatusTests(_Fixture):
    def test_trial(self):
        sub = self._sub("TRIAL", end_offset=0, trial=True)
        self.assertEqual(effective_status(sub, TODAY), "TRIAL")
        self.assertEqual(effective_status(sub, TODAY + timedelta(days=1)), "EXPIRED")

    def test_paid_period_grace_then_expired(self):
        sub = self._sub("ACTIVE", end_offset=0)
        self.assertEqual(effective_status(sub, TODAY), "ACTIVE")
        self.assertEqual(effective_status(sub, TODAY + timedelta(days=1)), "PAST_DUE")
        self.assertEqual(effective_status(sub, TODAY + timedelta(days=3)), "PAST_DUE")
        self.assertEqual(effective_status(sub, TODAY + timedelta(days=4)), "EXPIRED")

    def test_cancelled_ends_after_period(self):
        sub = self._sub("ACTIVE", end_offset=0, auto_renew=False)
        self.assertEqual(effective_status(sub, TODAY), "ACTIVE")
        self.assertEqual(effective_status(sub, TODAY + timedelta(days=1)), "CANCELLED")


@override_settings(SUBSCRIPTION_GRACE_DAYS=3, TENANT_FRONTEND_URL="https://app.x")
class ProcessSubscriptionsTests(_Fixture):
    def test_trial_reminders_once_each(self):
        sub = self._sub("TRIAL", end_offset=7, trial=True)

        process_subscriptions(TODAY)
        process_subscriptions(TODAY)  # same day again: no duplicate

        self.assertEqual(len(mail.outbox), 1)
        self.assertIn("7 days", mail.outbox[0].subject)
        self.assertEqual(mail.outbox[0].to, ["owner@lifeco.example"])
        self.assertIn("https://app.x/dashboard/admin/billing", mail.outbox[0].body)

        process_subscriptions(TODAY + timedelta(days=4))  # 3 days left
        self.assertEqual(len(mail.outbox), 2)
        sub.refresh_from_db()
        self.assertEqual(sub.status, "TRIAL")

    def test_expired_trial_is_expired_and_told(self):
        sub = self._sub("TRIAL", end_offset=-1, trial=True)

        summary = process_subscriptions(TODAY)

        sub.refresh_from_db()
        self.assertEqual(sub.status, "EXPIRED")
        self.assertEqual(summary["TRIAL->EXPIRED"], 1)
        self.assertIn("expired", mail.outbox[0].subject)

    def test_lapsed_paid_goes_past_due_then_expired(self):
        sub = self._sub("ACTIVE", end_offset=-1, gateway_subscription_id="tok")

        process_subscriptions(TODAY)
        sub.refresh_from_db()
        self.assertEqual(sub.status, "PAST_DUE")
        self.assertIn("overdue", mail.outbox[-1].subject)

        process_subscriptions(TODAY + timedelta(days=3))
        sub.refresh_from_db()
        self.assertEqual(sub.status, "EXPIRED")

    def test_manual_payer_gets_renewal_reminder_but_auto_payer_does_not(self):
        self._sub("ACTIVE", end_offset=3)  # no gateway: pays manually
        process_subscriptions(TODAY)
        self.assertEqual(len(mail.outbox), 1)
        self.assertIn("renews in 3 days", mail.outbox[0].subject)

        Subscription.objects.update(gateway_subscription_id="tok", reminders_sent={})
        mail.outbox.clear()
        process_subscriptions(TODAY)
        self.assertEqual(len(mail.outbox), 0)


@override_settings(SUBSCRIPTION_GRACE_DAYS=3, SUBSCRIPTION_ENFORCEMENT_ENABLED=True)
class MiddlewareTests(_Fixture):
    def _call(self, path, sub_status=None, **sub_kwargs):
        if sub_status:
            self._sub(sub_status, **sub_kwargs)
        request = RequestFactory().get(path)
        request.tenant = self.tenant
        request.user = SimpleNamespace(is_authenticated=True, is_superuser=False)
        return SubscriptionMiddleware(lambda r: HttpResponse("ok"))(request)

    def test_active_allowed(self):
        self.assertEqual(self._call("/api/v1/pos/invoices/", "ACTIVE").status_code, 200)

    def test_expired_blocked_with_marker(self):
        resp = self._call("/api/v1/pos/invoices/", "EXPIRED")
        self.assertEqual(resp.status_code, 403)
        self.assertIn(b"SUBSCRIPTION_BLOCKED", resp.content)

    def test_lapsed_trial_blocked_even_before_job_runs(self):
        resp = self._call("/api/v1/pos/invoices/", "TRIAL", end_offset=-400, trial=True)
        self.assertEqual(resp.status_code, 403)

    def test_blocked_tenant_can_still_log_in_and_pay(self):
        self._sub("EXPIRED")
        for path in (
            "/api/v1/users/auth/login/",
            "/api/v1/users/auth/profile/",
            "/api/v1/subscription/billing/",
            "/api/v1/subscription/checkout/",
            "/api/v1/tenants/branding/",
        ):
            self.assertEqual(self._call(path).status_code, 200, path)

    @override_settings(SUBSCRIPTION_ENFORCEMENT_ENABLED=False)
    def test_kill_switch(self):
        self.assertEqual(
            self._call("/api/v1/pos/invoices/", "EXPIRED").status_code, 200
        )


class _TenantApi(_Fixture):
    def setUp(self):
        super().setUp()
        self.api = APIClient()
        self.api.force_authenticate(
            user=SimpleNamespace(is_authenticated=True, role="ADMIN", pk=1, id=1)
        )
        patcher = mock.patch(
            "tenancy.payment_views._request_tenant", return_value=self.tenant
        )
        patcher.start()
        self.addCleanup(patcher.stop)


class CancelTests(_TenantApi):
    def test_cancel_payfast_keeps_access_until_period_end(self):
        sub = self._sub("ACTIVE", gateway_subscription_id="pf-token")
        with mock.patch(
            "tenancy.payment_gateway.PayFastGateway.cancel_subscription",
            return_value=True,
        ) as cancel:
            resp = self.api.post("/api/v1/subscription/cancel/")

        self.assertEqual(resp.status_code, 200)
        cancel.assert_called_once_with("pf-token")
        sub.refresh_from_db()
        self.assertFalse(sub.auto_renew)
        self.assertEqual(sub.status, "ACTIVE")

    def test_cancel_stripe_uses_period_end(self):
        self._sub("ACTIVE", gateway_subscription_id="sub_abc")
        with mock.patch(
            "tenancy.payment_gateway.StripeGateway.cancel_at_period_end",
            return_value=True,
        ) as cancel:
            resp = self.api.post("/api/v1/subscription/cancel/")
        self.assertEqual(resp.status_code, 200)
        cancel.assert_called_once_with("sub_abc")

    def test_gateway_refusal_changes_nothing(self):
        sub = self._sub("ACTIVE", gateway_subscription_id="pf-token")
        with mock.patch(
            "tenancy.payment_gateway.PayFastGateway.cancel_subscription",
            return_value=False,
        ):
            resp = self.api.post("/api/v1/subscription/cancel/")
        self.assertEqual(resp.status_code, 502)
        sub.refresh_from_db()
        self.assertTrue(sub.auto_renew)

    def test_paying_again_turns_renewal_back_on(self):
        from tenancy.payment_gateway import extend_subscription

        sub = self._sub("ACTIVE", auto_renew=False)
        extend_subscription(sub)
        sub.refresh_from_db()
        self.assertTrue(sub.auto_renew)


class ChangePlanTests(_TenantApi):
    def test_without_recurring_billing_just_switches(self):
        sub = self._sub("TRIAL", trial=True)
        resp = self.api.post(
            "/api/v1/subscription/change-plan/", {"plan_id": self.growth.id}
        )
        self.assertEqual(resp.status_code, 200)
        sub.refresh_from_db()
        self.assertEqual(sub.plan, self.growth)

    def test_paid_period_switch_is_scheduled_for_period_end(self):
        sub = self._sub("ACTIVE", gateway_subscription_id="pf-token")
        with mock.patch(
            "tenancy.payment_gateway.PayFastGateway.update_recurring_charge"
        ) as update:
            resp = self.api.post(
                "/api/v1/subscription/change-plan/", {"plan_id": self.growth.id}
            )
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.data["outcome"], "scheduled")
        self.assertEqual(resp.data["effective_date"], sub.end_date)
        # The gateway bills Growth from the next renewal...
        update.assert_called_once()
        self.assertEqual(update.call_args.args[1], self.growth)
        # ...but this paid period stays on Starter.
        sub.refresh_from_db()
        self.assertEqual(sub.plan, self.starter)
        self.assertEqual(sub.pending_plan, self.growth)

    def test_choosing_current_plan_cancels_scheduled_switch(self):
        sub = self._sub("ACTIVE", pending_plan=self.growth)
        resp = self.api.post(
            "/api/v1/subscription/change-plan/", {"plan_id": self.starter.id}
        )
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.data["outcome"], "unscheduled")
        sub.refresh_from_db()
        self.assertIsNone(sub.pending_plan)

    def test_rejects_trial_and_unknown_plans(self):
        self._sub("ACTIVE")
        trial = SubscriptionPlan.objects.create(
            name="T", slug="l-trial", price=0, is_trial=True
        )
        for plan_id in (trial.id, 99999, "x"):
            resp = self.api.post(
                "/api/v1/subscription/change-plan/", {"plan_id": plan_id}
            )
            self.assertEqual(resp.status_code, 400, plan_id)

    def test_summary_lists_paid_plans_only(self):
        self._sub("ACTIVE")
        SubscriptionPlan.objects.create(
            name="T", slug="l-trial", price=0, is_trial=True
        )
        resp = self.api.get("/api/v1/subscription/billing/")
        self.assertEqual(
            [p["name"] for p in resp.data["available_plans"]], ["Starter", "Growth"]
        )


class PriceSyncTests(_Fixture):
    def test_price_change_queues_sync(self):
        with mock.patch("tenancy.tasks.sync_plan_price_task.delay") as delay:
            with self.captureOnCommitCallbacks(execute=True):
                self.starter.price = Decimal("349.00")
                self.starter.save()
        delay.assert_called_once_with(self.starter.id, "299.00")

    def test_other_edits_do_not_queue_sync(self):
        with mock.patch("tenancy.tasks.sync_plan_price_task.delay") as delay:
            with self.captureOnCommitCallbacks(execute=True):
                self.starter.description = "new copy"
                self.starter.save()
        delay.assert_not_called()

    def test_sync_updates_recurring_subscribers_and_emails(self):
        self._sub("ACTIVE", gateway_subscription_id="pf-token")
        SubscriptionPlan.objects.filter(id=self.starter.id).update(
            price=Decimal("349.00"), stripe_price_id="price_old"
        )
        with mock.patch(
            "tenancy.payment_gateway.PayFastGateway.update_recurring_charge"
        ) as update:
            result = sync_plan_price(self.starter.id, Decimal("299.00"))

        self.assertEqual(result["updated"], 1)
        self.assertEqual(result["emailed"], 1)
        update.assert_called_once()
        self.assertIn("349.00", mail.outbox[0].body)
        self.starter.refresh_from_db()
        self.assertEqual(self.starter.stripe_price_id, "")  # new Price on next use
