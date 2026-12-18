# tenancy/test_shop_billing.py
"""
Shop-based pricing: extra shops at the Starter price, the plan ladder
(3 shops -> Growth, 5 -> Business), paying for an extra shop before adding
it, and plan switches taking effect at the end of the paid period.

Run with: DISABLE_TENANT_ROUTER=1 python manage.py test tenancy.test_shop_billing
"""

import hashlib
import hmac
import json
import time
from datetime import date, timedelta
from decimal import Decimal
from types import SimpleNamespace
from unittest import mock

from django.conf import settings
from django.test import TestCase, override_settings
from rest_framework.test import APIClient
from tenancy.models import (
    Shop,
    Subscription,
    SubscriptionPayment,
    SubscriptionPlan,
    Tenant,
)
from tenancy.payment_gateway import (
    PayFastGateway,
    after_shop_count_changed,
    extend_subscription,
)
from tenancy.pricing import (
    needs_payment_for_new_shop,
    next_charge,
    period_amount,
    plan_for_shop_count,
)

PAYFAST_SETTINGS = dict(
    PAYFAST_MERCHANT_ID="10000100",
    PAYFAST_MERCHANT_KEY="46f0cd694581a",
    PAYFAST_PASSPHRASE="test-passphrase",  # nosec B106 - test value
    PAYFAST_TESTING=True,
    PAYFAST_NOTIFY_URL="https://api.example.com/api/v1/subscription/webhooks/payfast/",
    PAYFAST_RETURN_URL="https://app.example.com/dashboard/admin/billing?payment=success",
    PAYFAST_CANCEL_URL="https://app.example.com/dashboard/admin/billing?payment=cancelled",
)
STRIPE_SECRET = "whsec_test_secret"  # nosec B105 - test value


class _Plans(TestCase):
    def setUp(self):
        mk = SubscriptionPlan.objects.create
        self.trial = mk(name="Trial", slug="trial", price=0, is_trial=True, max_shops=1)
        self.starter = mk(
            name="Starter",
            slug="starter",
            price=Decimal("299"),
            max_shops=1,
            sort_order=1,
        )
        self.growth = mk(
            name="Growth",
            slug="growth",
            price=Decimal("599"),
            max_shops=3,
            sort_order=2,
        )
        self.business = mk(
            name="Business",
            slug="business",
            price=Decimal("899"),
            max_shops=5,
            sort_order=3,
        )
        self.enterprise = mk(
            name="Enterprise",
            slug="enterprise",
            price=Decimal("1499"),
            max_shops=999,
            sort_order=4,
        )
        db = settings.DATABASES["default"]
        self.tenant = Tenant.objects.create(
            name="Shops Co",
            slug="shopsco",
            subdomain="shopsco",
            email="owner@shops.example",
            country="ZA",
            db_name=db["NAME"],
            db_user=db.get("USER", "postgres"),
            db_password=db.get("PASSWORD", ""),
            db_host=db.get("HOST", "localhost"),
            db_port=db.get("PORT", 5432),
        )
        self.today = date.today()

    def _shops(self, n):
        start = Shop.objects.filter(tenant=self.tenant).count()
        for i in range(start, start + n):
            with mock.patch("tenancy.signals.transaction.on_commit"):
                Shop.objects.create(
                    tenant=self.tenant,
                    name=f"Shop {i}",
                    code=f"S{i}",
                    schema_name=f"shop_s{i}",
                )

    def _sub(self, plan, status="ACTIVE", **extra):
        return Subscription.objects.create(
            tenant=self.tenant,
            plan=plan,
            status=status,
            start_date=self.today - timedelta(days=10),
            end_date=self.today + timedelta(days=20),
            trial_end_date=(
                (self.today + timedelta(days=20)) if status == "TRIAL" else None
            ),
            **extra,
        )


class PricingRulesTests(_Plans):
    def test_period_amount_table(self):
        expected = {
            # shops: (plan the ladder puts them on, amount)
            1: (self.starter, Decimal("299")),
            2: (self.starter, Decimal("598")),
            3: (self.growth, Decimal("599")),
            4: (self.growth, Decimal("898")),
            5: (self.business, Decimal("899")),
            6: (self.business, Decimal("1198")),
        }
        for shops, (plan, amount) in expected.items():
            chosen = plan_for_shop_count(self.starter, shops)
            self.assertEqual(chosen, plan, shops)
            self.assertEqual(period_amount(chosen, shops), amount, shops)

    def test_ladder_never_moves_down_and_enterprise_only_by_choice(self):
        self.assertEqual(plan_for_shop_count(self.business, 1), self.business)
        self.assertEqual(plan_for_shop_count(self.starter, 50), self.business)
        self.assertEqual(plan_for_shop_count(self.enterprise, 2), self.enterprise)

    def test_extra_shop_price_follows_starter(self):
        self.starter.price = Decimal("349")
        self.starter.save()
        self.assertEqual(period_amount(self.growth, 4), Decimal("599") + Decimal("349"))


class AddingShopsTests(_Plans):
    def setUp(self):
        super().setUp()
        self.api = APIClient()
        self.api.force_authenticate(
            user=SimpleNamespace(
                is_authenticated=True, role="ADMIN", pk=1, id=1, is_superuser=False
            )
        )
        patcher = mock.patch(
            "tenancy.views.get_current_tenant", return_value=self.tenant
        )
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_paid_tenant_at_limit_must_pay_first(self):
        self._sub(self.starter)
        self._shops(1)
        resp = self.api.post("/api/v1/shops/", {"name": "Second"}, format="json")

        self.assertEqual(resp.status_code, 402)
        self.assertEqual(resp.data["error"], "SHOP_PAYMENT_REQUIRED")
        self.assertEqual(resp.data["extra_shop_price"], "299.00")
        self.assertEqual(Shop.objects.filter(tenant=self.tenant).count(), 1)

    def test_paid_shop_unlocks_adding(self):
        sub = self._sub(self.starter, billed_shops=2)
        self._shops(1)
        self.assertFalse(needs_payment_for_new_shop(sub))

    def test_trial_tenant_adds_freely_and_moves_up_immediately(self):
        sub = self._sub(self.starter, status="TRIAL")
        self._shops(3)
        self.assertFalse(needs_payment_for_new_shop(sub))

        after_shop_count_changed(self.tenant)

        sub.refresh_from_db()
        self.assertEqual(sub.plan, self.growth)
        self.assertIsNone(sub.pending_plan)

    def test_paid_tenant_reaching_3_shops_moves_to_growth_next_period(self):
        sub = self._sub(self.starter, billed_shops=3)
        self._shops(3)

        after_shop_count_changed(self.tenant)

        sub.refresh_from_db()
        self.assertEqual(sub.plan, self.starter)  # this period is already paid
        self.assertEqual(sub.pending_plan, self.growth)
        self.assertEqual(next_charge(sub)["amount"], Decimal("599"))

    def test_recurring_charge_follows_shop_count(self):
        self._sub(self.growth, billed_shops=4, gateway_subscription_id="pf-token")
        self._shops(4)
        with mock.patch(
            "tenancy.payment_gateway.PayFastGateway.update_recurring_charge"
        ) as update:
            after_shop_count_changed(self.tenant)
        update.assert_called_once()
        _, plan, shops = update.call_args.args
        self.assertEqual((plan, shops), (self.growth, 4))


class RenewalAppliesScheduledPlanTests(_Plans):
    def test_renewal_applies_pending_plan_and_resets_billed_shops(self):
        sub = self._sub(self.starter, pending_plan=self.growth, billed_shops=3)
        self._shops(3)
        old_end = sub.end_date

        extend_subscription(sub)

        sub.refresh_from_db()
        self.assertEqual(sub.plan, self.growth)
        self.assertIsNone(sub.pending_plan)
        self.assertEqual(sub.billed_shops, 3)
        self.assertEqual(sub.end_date, old_end + timedelta(days=30))


@override_settings(**PAYFAST_SETTINGS)
class ExtraShopPaymentTests(_Plans):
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

    def test_shop_checkout_is_a_once_off_starter_price(self):
        self._sub(self.starter)
        resp = self.api.post("/api/v1/subscription/shop-checkout/", {"quantity": 2})

        self.assertEqual(resp.status_code, 201)
        payment = SubscriptionPayment.objects.get()
        self.assertEqual((payment.purpose, payment.quantity), ("EXTRA_SHOP", 2))
        self.assertEqual(payment.amount, Decimal("598"))
        self.assertNotIn("subscription_type", resp.data["payment_url"])  # not recurring

    def test_trial_tenant_cannot_buy_extra_shops(self):
        self._sub(self.starter, status="TRIAL")
        resp = self.api.post("/api/v1/subscription/shop-checkout/", {"quantity": 1})
        self.assertEqual(resp.status_code, 400)

    @mock.patch(
        "tenancy.payment_gateway.requests.post",
        return_value=SimpleNamespace(text="VALID", raise_for_status=lambda: None),
    )
    def test_confirmed_shop_payment_adds_covered_shop_without_extending(self, _):
        sub = self._sub(self.starter, gateway_subscription_id="pf-token")
        self._shops(1)
        payment = SubscriptionPayment.objects.create(
            subscription=sub,
            amount=Decimal("299"),
            currency="ZAR",
            payment_method="PAYFAST",
            status="PENDING",
            purpose="EXTRA_SHOP",
            quantity=1,
        )
        itn = {
            "m_payment_id": str(payment.id),
            "pf_payment_id": "555",
            "payment_status": "COMPLETE",
            "amount_gross": "299.00",
            "merchant_id": "10000100",
        }
        itn["signature"] = PayFastGateway()._generate_signature(itn, include_blank=True)

        with mock.patch(
            "tenancy.payment_gateway.PayFastGateway.update_recurring_charge"
        ) as update, self.captureOnCommitCallbacks(execute=True):
            resp = self.client.post("/api/v1/subscription/webhooks/payfast/", itn)

        self.assertEqual(resp.status_code, 200)
        sub.refresh_from_db()
        self.assertEqual(sub.billed_shops, 2)
        self.assertEqual(sub.end_date, self.today + timedelta(days=20))  # not extended
        self.assertFalse(needs_payment_for_new_shop(sub))
        update.assert_called_once()  # monthly charge recalculated

    def test_checkout_charges_ladder_plan_with_extras(self):
        self._sub(self.starter, status="TRIAL")
        self._shops(4)
        resp = self.api.post("/api/v1/subscription/checkout/")
        self.assertEqual(resp.status_code, 201)
        payment = SubscriptionPayment.objects.get()
        self.assertEqual(payment.amount, Decimal("898"))  # Growth + 1 extra shop

    def test_summary_reports_shops_next_charge_and_plan_prices(self):
        self._sub(self.starter, pending_plan=self.growth)
        self._shops(2)
        data = self.api.get("/api/v1/subscription/billing/").data

        self.assertEqual(data["shops"]["count"], 2)
        self.assertTrue(data["shops"]["needs_payment_for_new_shop"])
        self.assertEqual(data["pending_plan"]["name"], "Growth")
        self.assertEqual(data["next_charge"]["amount"], "599.00")
        options = {p["name"]: p for p in data["available_plans"]}
        self.assertEqual(options["Starter"]["price_for_your_shops"], "598.00")
        self.assertTrue(options["Starter"]["allowed"])

    def test_cannot_choose_plan_the_ladder_would_undo(self):
        self._sub(self.growth)
        self._shops(3)
        resp = self.api.post(
            "/api/v1/subscription/change-plan/", {"plan_id": self.starter.id}
        )
        self.assertEqual(resp.status_code, 400)
        self.assertIn("Growth", resp.data["error"])


@override_settings(
    STRIPE_API_KEY="sk_test_dummy",
    STRIPE_WEBHOOK_SECRET=STRIPE_SECRET,
    STRIPE_SUCCESS_URL="https://app.example.com/b?payment=success",
    STRIPE_CANCEL_URL="https://app.example.com/b?payment=cancelled",
)
class StripeExtraShopTests(_Plans):
    def test_extra_shop_checkout_completed(self):
        sub = self._sub(self.starter, gateway_subscription_id="sub_1")
        payment = SubscriptionPayment.objects.create(
            subscription=sub,
            amount=Decimal("299"),
            currency="ZAR",
            payment_method="STRIPE",
            status="PENDING",
            purpose="EXTRA_SHOP",
        )
        payload = json.dumps(
            {
                "id": "evt_x",
                "type": "checkout.session.completed",
                "data": {
                    "object": {
                        "id": "cs_x",
                        "payment_status": "paid",
                        "payment_intent": "pi_x",
                        "subscription": None,
                        "metadata": {
                            "payment_id": str(payment.id),
                            "purpose": "EXTRA_SHOP",
                        },
                    }
                },
            }
        ).encode()
        ts = int(time.time())
        sig = hmac.new(
            STRIPE_SECRET.encode(), f"{ts}.".encode() + payload, hashlib.sha256
        ).hexdigest()

        with mock.patch(
            "tenancy.payment_gateway.StripeGateway.update_recurring_charge"
        ), self.captureOnCommitCallbacks(execute=True):
            resp = self.client.post(
                "/api/v1/subscription/webhooks/stripe/",
                data=payload,
                content_type="application/json",
                HTTP_STRIPE_SIGNATURE=f"t={ts},v1={sig}",
            )

        self.assertEqual(resp.status_code, 200)
        sub.refresh_from_db()
        self.assertEqual(sub.billed_shops, 2)
        self.assertEqual(sub.gateway_subscription_id, "sub_1")  # untouched
