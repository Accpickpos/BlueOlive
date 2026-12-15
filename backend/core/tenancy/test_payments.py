# tenancy/test_payments.py
"""
Subscription payment webhooks and checkout.

Run with: DISABLE_TENANT_ROUTER=1 python manage.py test tenancy.test_payments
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
from tenancy.models import Subscription, SubscriptionPayment, SubscriptionPlan, Tenant
from tenancy.payment_gateway import PayFastGateway

PAYFAST_URL = "/api/v1/subscription/webhooks/payfast/"
STRIPE_URL = "/api/v1/subscription/webhooks/stripe/"
CHECKOUT_URL = "/api/v1/subscription/checkout/"
BILLING_URL = "/api/v1/subscription/billing/"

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
STRIPE_SETTINGS = dict(
    STRIPE_API_KEY="sk_test_dummy",
    STRIPE_WEBHOOK_SECRET=STRIPE_SECRET,
    STRIPE_SUCCESS_URL="https://app.example.com/dashboard/admin/billing?payment=success",
    STRIPE_CANCEL_URL="https://app.example.com/dashboard/admin/billing?payment=cancelled",
)


class _SubscriptionFixture(TestCase):
    def setUp(self):
        db = settings.DATABASES["default"]
        self.tenant = Tenant.objects.create(
            name="Pay Tenant",
            slug="paytenant",
            subdomain="paytenant",
            email="owner@example.com",
            country="ZA",
            db_name=db["NAME"],
            db_user=db.get("USER", "postgres"),
            db_password=db.get("PASSWORD", ""),
            db_host=db.get("HOST", "localhost"),
            db_port=db.get("PORT", 5432),
        )
        self.plan = SubscriptionPlan.objects.create(
            name="Pro", slug="pro-test", price=Decimal("299.00"), currency="ZAR"
        )
        self.today = date.today()
        self.subscription = Subscription.objects.create(
            tenant=self.tenant,
            plan=self.plan,
            status="TRIAL",
            start_date=self.today - timedelta(days=10),
            end_date=self.today + timedelta(days=4),
        )

    def _pending_payment(self, method="PAYFAST"):
        return SubscriptionPayment.objects.create(
            subscription=self.subscription,
            amount=self.plan.price,
            currency="ZAR",
            payment_method=method,
            status="PENDING",
        )


# ---------------------------------------------------------------------------
# PayFast ITN
# ---------------------------------------------------------------------------


def _valid_response():
    return SimpleNamespace(text="VALID", raise_for_status=lambda: None)


@override_settings(**PAYFAST_SETTINGS)
class PayFastITNTests(_SubscriptionFixture):
    def _itn(self, payment, **overrides):
        data = {
            "m_payment_id": str(payment.id),
            "pf_payment_id": "1089250",
            "payment_status": "COMPLETE",
            "item_name": "Pro",
            "item_description": "",
            "amount_gross": "299.00",
            "amount_fee": "-6.88",
            "amount_net": "292.12",
            "custom_str1": str(self.tenant.id),
            "custom_int1": str(self.subscription.id),
            "name_first": "Test",
            "email_address": "owner@example.com",
            "merchant_id": "10000100",
            "token": "dc0521d3-55fe-269b-fa00-b647310d760f",  # nosec B105 - test value
        }
        data.update(overrides)
        data["signature"] = PayFastGateway()._generate_signature(
            data, include_blank=True
        )
        return data

    @mock.patch("tenancy.payment_gateway.requests.post", return_value=_valid_response())
    def test_complete_itn_activates_subscription(self, validate):
        payment = self._pending_payment()
        resp = self.client.post(PAYFAST_URL, self._itn(payment))

        self.assertEqual(resp.status_code, 200)
        validate.assert_called_once()
        payment.refresh_from_db()
        self.subscription.refresh_from_db()
        self.assertEqual(payment.status, "SUCCEEDED")
        self.assertEqual(payment.gateway_payment_id, "1089250")
        self.assertEqual(self.subscription.status, "ACTIVE")
        self.assertEqual(
            self.subscription.end_date, self.today + timedelta(days=4 + 30)
        )
        self.assertEqual(
            self.subscription.gateway_subscription_id,
            "dc0521d3-55fe-269b-fa00-b647310d760f",
        )

    @mock.patch("tenancy.payment_gateway.requests.post", return_value=_valid_response())
    def test_repeated_itn_does_not_extend_twice(self, _):
        payment = self._pending_payment()
        itn = self._itn(payment)
        self.client.post(PAYFAST_URL, itn)
        resp = self.client.post(PAYFAST_URL, itn)

        self.assertEqual(resp.status_code, 200)
        self.subscription.refresh_from_db()
        self.assertEqual(
            self.subscription.end_date, self.today + timedelta(days=4 + 30)
        )
        self.assertEqual(SubscriptionPayment.objects.count(), 1)

    @mock.patch("tenancy.payment_gateway.requests.post", return_value=_valid_response())
    def test_recurring_itn_records_new_payment_and_extends(self, _):
        payment = self._pending_payment()
        self.client.post(PAYFAST_URL, self._itn(payment))
        resp = self.client.post(
            PAYFAST_URL, self._itn(payment, pf_payment_id="1099999")
        )

        self.assertEqual(resp.status_code, 200)
        self.assertEqual(
            SubscriptionPayment.objects.filter(status="SUCCEEDED").count(), 2
        )
        self.subscription.refresh_from_db()
        self.assertEqual(
            self.subscription.end_date, self.today + timedelta(days=4 + 60)
        )

    @mock.patch("tenancy.payment_gateway.requests.post")
    def test_forged_signature_rejected_without_touching_records(self, validate):
        payment = self._pending_payment()
        itn = self._itn(payment)
        itn["amount_gross"] = "1.00"  # tampered after signing

        resp = self.client.post(PAYFAST_URL, itn)

        self.assertEqual(resp.status_code, 400)
        validate.assert_not_called()
        payment.refresh_from_db()
        self.assertEqual(payment.status, "PENDING")
        self.subscription.refresh_from_db()
        self.assertEqual(self.subscription.status, "TRIAL")

    @mock.patch("tenancy.payment_gateway.requests.post", return_value=_valid_response())
    def test_amount_mismatch_rejected(self, _):
        payment = self._pending_payment()
        resp = self.client.post(PAYFAST_URL, self._itn(payment, amount_gross="1.00"))

        self.assertEqual(resp.status_code, 400)
        self.subscription.refresh_from_db()
        self.assertEqual(self.subscription.status, "TRIAL")

    @mock.patch(
        "tenancy.payment_gateway.requests.post",
        return_value=SimpleNamespace(text="INVALID", raise_for_status=lambda: None),
    )
    def test_payfast_says_invalid(self, _):
        payment = self._pending_payment()
        resp = self.client.post(PAYFAST_URL, self._itn(payment))

        self.assertEqual(resp.status_code, 400)
        payment.refresh_from_db()
        self.assertEqual(payment.status, "PENDING")

    @override_settings(PAYFAST_TESTING=False)
    @mock.patch("tenancy.payment_gateway.requests.post", return_value=_valid_response())
    def test_live_mode_rejects_unknown_source_ip(self, validate):
        payment = self._pending_payment()
        resp = self.client.post(
            PAYFAST_URL, self._itn(payment), REMOTE_ADDR="203.0.113.9"
        )

        self.assertEqual(resp.status_code, 400)
        validate.assert_not_called()

    @override_settings(PAYFAST_TESTING=False)
    @mock.patch("tenancy.payment_gateway.requests.post", return_value=_valid_response())
    def test_live_mode_accepts_payfast_ip(self, _):
        payment = self._pending_payment()
        resp = self.client.post(
            PAYFAST_URL, self._itn(payment), REMOTE_ADDR="197.97.145.150"
        )

        self.assertEqual(resp.status_code, 200)
        self.subscription.refresh_from_db()
        self.assertEqual(self.subscription.status, "ACTIVE")

    @override_settings(PAYFAST_MERCHANT_ID="", PAYFAST_MERCHANT_KEY="")
    def test_not_configured_returns_503(self):
        resp = self.client.post(PAYFAST_URL, {"m_payment_id": "1"})
        self.assertEqual(resp.status_code, 503)

    def test_checkout_signature_uses_field_order_not_alphabetical(self):
        gw = PayFastGateway()
        data = {"merchant_id": "10000100", "amount": "10.00", "item_name": "X"}
        reordered = {"amount": "10.00", "item_name": "X", "merchant_id": "10000100"}
        self.assertNotEqual(
            gw._generate_signature(data), gw._generate_signature(reordered)
        )


# ---------------------------------------------------------------------------
# Stripe webhook
# ---------------------------------------------------------------------------


def _stripe_headers(payload: bytes, secret: str = STRIPE_SECRET):
    ts = int(time.time())
    sig = hmac.new(
        secret.encode(), f"{ts}.".encode() + payload, hashlib.sha256
    ).hexdigest()
    return {"HTTP_STRIPE_SIGNATURE": f"t={ts},v1={sig}"}


@override_settings(**STRIPE_SETTINGS)
class StripeWebhookTests(_SubscriptionFixture):
    def _post(self, event, secret=STRIPE_SECRET):
        payload = json.dumps(event).encode()
        return self.client.post(
            STRIPE_URL,
            data=payload,
            content_type="application/json",
            **_stripe_headers(payload, secret),
        )

    def _checkout_event(self, payment):
        return {
            "id": "evt_1",
            "type": "checkout.session.completed",
            "data": {
                "object": {
                    "id": "cs_test_1",
                    "payment_status": "paid",
                    "subscription": "sub_123",
                    "customer": "cus_123",
                    "invoice": "in_first",
                    "metadata": {"payment_id": str(payment.id)},
                }
            },
        }

    def test_checkout_completed_activates_subscription(self):
        payment = self._pending_payment("STRIPE")
        resp = self._post(self._checkout_event(payment))

        self.assertEqual(resp.status_code, 200)
        payment.refresh_from_db()
        self.subscription.refresh_from_db()
        self.assertEqual(payment.status, "SUCCEEDED")
        self.assertEqual(self.subscription.status, "ACTIVE")
        self.assertEqual(self.subscription.gateway_subscription_id, "sub_123")
        self.assertEqual(
            self.subscription.end_date, self.today + timedelta(days=4 + 30)
        )

    def test_redelivered_checkout_event_does_not_extend_twice(self):
        payment = self._pending_payment("STRIPE")
        self._post(self._checkout_event(payment))
        self._post(self._checkout_event(payment))

        self.subscription.refresh_from_db()
        self.assertEqual(
            self.subscription.end_date, self.today + timedelta(days=4 + 30)
        )

    def test_bad_signature_rejected(self):
        payment = self._pending_payment("STRIPE")
        resp = self._post(
            self._checkout_event(payment), secret="whsec_wrong"
        )  # nosec B106 - test value

        self.assertEqual(resp.status_code, 400)
        payment.refresh_from_db()
        self.assertEqual(payment.status, "PENDING")

    def test_missing_signature_rejected(self):
        resp = self.client.post(STRIPE_URL, data=b"{}", content_type="application/json")
        self.assertEqual(resp.status_code, 400)

    def _invoice_event(self, event_type, invoice_id, billing_reason, new_shape=True):
        invoice = {
            "id": invoice_id,
            "amount_paid": 29900,
            "currency": "zar",
            "billing_reason": billing_reason,
        }
        if new_shape:
            invoice["parent"] = {"subscription_details": {"subscription": "sub_123"}}
        else:
            invoice["subscription"] = "sub_123"
        return {
            "id": f"evt_{event_type}",
            "type": event_type,
            "data": {"object": invoice},
        }

    def test_renewal_invoice_extends_once_across_both_event_types(self):
        self.subscription.gateway_subscription_id = "sub_123"
        self.subscription.status = "ACTIVE"
        self.subscription.save()

        self._post(self._invoice_event("invoice.paid", "in_2", "subscription_cycle"))
        self._post(
            self._invoice_event(
                "invoice.payment_succeeded", "in_2", "subscription_cycle", False
            )
        )

        self.assertEqual(
            SubscriptionPayment.objects.filter(gateway_reference="in_2").count(), 1
        )
        self.subscription.refresh_from_db()
        self.assertEqual(
            self.subscription.end_date, self.today + timedelta(days=4 + 30)
        )

    def test_first_invoice_left_to_checkout_event(self):
        self.subscription.gateway_subscription_id = "sub_123"
        self.subscription.save()

        self._post(self._invoice_event("invoice.paid", "in_1", "subscription_create"))

        self.assertFalse(SubscriptionPayment.objects.exists())

    def test_failed_renewal_marks_past_due(self):
        self.subscription.gateway_subscription_id = "sub_123"
        self.subscription.status = "ACTIVE"
        self.subscription.save()

        resp = self._post(
            self._invoice_event("invoice.payment_failed", "in_3", "subscription_cycle")
        )

        self.assertEqual(resp.status_code, 200)
        self.subscription.refresh_from_db()
        self.assertEqual(self.subscription.status, "PAST_DUE")

    def test_subscription_deleted_cancels(self):
        self.subscription.gateway_subscription_id = "sub_123"
        self.subscription.status = "ACTIVE"
        self.subscription.save()

        self._post(
            {
                "id": "evt_del",
                "type": "customer.subscription.deleted",
                "data": {"object": {"id": "sub_123"}},
            }
        )

        self.subscription.refresh_from_db()
        self.assertEqual(self.subscription.status, "CANCELLED")

    @override_settings(
        STRIPE_API_KEY="", STRIPE_WEBHOOK_SECRET=""
    )  # nosec B106 - test value
    def test_not_configured_returns_503(self):
        resp = self.client.post(STRIPE_URL, data=b"{}", content_type="application/json")
        self.assertEqual(resp.status_code, 503)


# ---------------------------------------------------------------------------
# Tenant checkout
# ---------------------------------------------------------------------------


class CheckoutTests(_SubscriptionFixture):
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

    @override_settings(PAYFAST_MERCHANT_ID="", PAYFAST_MERCHANT_KEY="")
    def test_checkout_503_until_keys_are_set(self):
        resp = self.api.post(CHECKOUT_URL)
        self.assertEqual(resp.status_code, 503)
        self.assertFalse(SubscriptionPayment.objects.exists())

    @override_settings(**PAYFAST_SETTINGS)
    def test_checkout_returns_payfast_url_and_pending_payment(self):
        resp = self.api.post(CHECKOUT_URL)

        self.assertEqual(resp.status_code, 201)
        self.assertEqual(resp.data["gateway"], "payfast")
        self.assertTrue(
            resp.data["payment_url"].startswith(
                "https://sandbox.payfast.co.za/eng/process?"
            )
        )
        payment = SubscriptionPayment.objects.get()
        self.assertEqual(payment.status, "PENDING")
        self.subscription.refresh_from_db()
        self.assertEqual(
            self.subscription.status, "TRIAL"
        )  # only the webhook activates

    @override_settings(**PAYFAST_SETTINGS)
    def test_trial_plan_cannot_check_out(self):
        self.plan.is_trial = True
        self.plan.save()
        resp = self.api.post(CHECKOUT_URL)
        self.assertEqual(resp.status_code, 400)

    def test_non_admin_forbidden(self):
        self.api.force_authenticate(
            user=SimpleNamespace(is_authenticated=True, role="CASHIER", pk=2, id=2)
        )
        self.assertEqual(self.api.post(CHECKOUT_URL).status_code, 403)

    @override_settings(**PAYFAST_SETTINGS)
    def test_billing_summary(self):
        resp = self.api.get(BILLING_URL)

        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.data["gateway"], "payfast")
        self.assertTrue(resp.data["can_pay"])
        self.assertEqual(resp.data["plan"]["price"], "299.00")
