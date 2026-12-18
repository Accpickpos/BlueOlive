# tenancy/payment_gateway.py
"""
Payment Gateway Integration for Subscription Payments

Supports multiple payment gateways:
- PayFast (South African payment gateway)
- Stripe (International)

Gateway selection logic:
- Tenant country == 'ZA' → PayFast (default)
- Tenant country != 'ZA' → Stripe
- Can be overridden manually per tenant/subscription
"""

import hashlib
import hmac
import ipaddress
import json
import logging
import urllib.parse
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal

import requests
from django.conf import settings
from django.db import transaction
from django.utils import timezone

logger = logging.getLogger(__name__)


def extend_subscription(subscription):
    """
    Push the subscription forward by one billing period and mark it ACTIVE.

    Extends from whichever is later, the current end date or today, so a
    tenant paying after their subscription lapsed gets a full period from
    the day they paid instead of a period that already ended.

    The new period is on the plan the payment was for (see
    tenancy.pricing.next_charge: a scheduled switch, moved up the shop
    ladder if needed) and covers the shops the tenant has now.
    """
    from tenancy.pricing import next_charge

    charge = next_charge(subscription)
    subscription.plan = charge["plan"]
    subscription.pending_plan = None
    subscription.billed_shops = max(charge["plan"].max_shops, charge["shops"])

    period_days = subscription.plan.billing_period_days
    today = date.today()
    base = (
        subscription.end_date
        if subscription.end_date and subscription.end_date > today
        else today
    )
    new_end = base + timedelta(days=period_days)
    if subscription.status != "ACTIVE" or not subscription.current_period_start:
        subscription.current_period_start = today
    subscription.end_date = new_end
    subscription.current_period_end = new_end
    subscription.status = "ACTIVE"
    # A gateway payment always comes with recurring billing (PayFast
    # recurring / Stripe subscription), so paying again after cancelling
    # turns renewal back on.
    subscription.auto_renew = True
    subscription.cancelled_at = None
    subscription.save(
        update_fields=[
            "end_date",
            "current_period_start",
            "current_period_end",
            "status",
            "auto_renew",
            "cancelled_at",
            "plan",
            "pending_plan",
            "billed_shops",
        ]
    )


def apply_extra_shop_payment(payment):
    """
    An extra-shop payment went through: the tenant may now run that many
    more shops this period, and the recurring charge is updated so those
    shops are billed from the next renewal.
    """
    subscription = payment.subscription
    from tenancy.pricing import shops_covered

    subscription.billed_shops = shops_covered(subscription) + payment.quantity
    subscription.save(update_fields=["billed_shops"])
    logger.info(
        "Subscription %s: +%s paid shop(s), now covers %s",
        subscription.id,
        payment.quantity,
        subscription.billed_shops,
    )


# ---------------------------------------------------------------------------
# Exceptions
# ---------------------------------------------------------------------------


class PaymentGatewayError(Exception):
    """Base exception for payment gateway errors."""


class PaymentVerificationError(PaymentGatewayError):
    """Raised when payment verification fails."""


class GatewayNotConfiguredError(PaymentGatewayError):
    """Raised when a gateway's credentials/URLs haven't been set yet."""


def _with_query(url: str, query: str) -> str:
    """Append a query-string fragment to a URL that may already have one."""
    return f"{url}{'&' if '?' in url else '?'}{query}"


# ---------------------------------------------------------------------------
# Base Gateway
# ---------------------------------------------------------------------------


class PaymentGateway:
    """Abstract base payment gateway."""

    def is_configured(self) -> bool:
        """True when the credentials this gateway needs are all set."""
        return not self.missing_settings()

    def missing_settings(self) -> list:
        """Names of the settings this gateway still needs before it can take payments."""
        raise NotImplementedError

    def create_payment(
        self,
        subscription,
        amount,
        description="",
        purpose="SUBSCRIPTION",
        quantity=1,
        plan=None,
    ):
        """
        Create a payment session / hosted-checkout link.

        purpose SUBSCRIPTION starts recurring billing of `amount` per period
        of `plan` (default: the subscription's plan); EXTRA_SHOP is a
        one-off charge for `quantity` extra shops this period.

        Returns:
            dict: {
                'payment_url': str,
                'payment_id':  str,   # our internal SubscriptionPayment.id
                'gateway':     str,
            }
        """
        raise NotImplementedError

    def verify_payment(self, payment_id, data):
        """
        Verify an inbound callback / webhook from the gateway.

        Returns:
            dict: { 'status': 'success' | 'failed' | 'pending', ... }
        """
        raise NotImplementedError

    def create_subscription(self, subscription, payment_token=None):
        """
        Register a recurring subscription with the gateway.

        Returns:
            dict: { 'subscription_id': str, ... }
        """
        raise NotImplementedError

    def cancel_subscription(self, gateway_subscription_id):
        """
        Cancel an active recurring subscription with the gateway.

        Returns:
            bool: True on success
        """
        raise NotImplementedError

    def refund_payment(self, gateway_payment_id, amount=None, reason=""):
        """
        Refund a completed payment (full or partial).

        Args:
            gateway_payment_id: The gateway's own payment / charge ID.
            amount: Decimal amount to refund; None means full refund.
            reason: Optional reason string.

        Returns:
            dict: { 'refund_id': str, 'status': str }
        """
        raise NotImplementedError


# ---------------------------------------------------------------------------
# PayFast Gateway
# ---------------------------------------------------------------------------


class PayFastGateway(PaymentGateway):
    """
    PayFast Payment Gateway Integration (South Africa).
    Documentation: https://developers.payfast.co.za/
    """

    def __init__(self):
        self.merchant_id = getattr(settings, "PAYFAST_MERCHANT_ID", "")
        self.merchant_key = getattr(settings, "PAYFAST_MERCHANT_KEY", "")
        self.passphrase = getattr(settings, "PAYFAST_PASSPHRASE", "")
        self.testing = getattr(settings, "PAYFAST_TESTING", True)

        self.base_url = (
            "https://sandbox.payfast.co.za"
            if self.testing
            else "https://www.payfast.co.za"
        )

    def missing_settings(self) -> list:
        required = {
            "PAYFAST_MERCHANT_ID": self.merchant_id,
            "PAYFAST_MERCHANT_KEY": self.merchant_key,
            "PAYFAST_NOTIFY_URL": getattr(settings, "PAYFAST_NOTIFY_URL", ""),
            "PAYFAST_RETURN_URL": getattr(settings, "PAYFAST_RETURN_URL", ""),
            "PAYFAST_CANCEL_URL": getattr(settings, "PAYFAST_CANCEL_URL", ""),
        }
        # A live PayFast account must have a passphrase set, otherwise anyone
        # who learns the merchant ID can forge a valid-looking signature.
        if not self.testing:
            required["PAYFAST_PASSPHRASE"] = self.passphrase
        return [name for name, value in required.items() if not value]

    # ------------------------------------------------------------------
    # Helpers
    # ------------------------------------------------------------------

    @staticmethod
    def _encode(value) -> str:
        # PHP urlencode(), which PayFast's reference code uses: spaces → '+',
        # upper-case hex escapes, and '~' escaped too.
        return urllib.parse.quote_plus(str(value).strip(), safe="").replace("~", "%7E")

    def _generate_signature(self, data: dict, include_blank: bool = False) -> str:
        """
        Build the MD5 signature PayFast expects.

        Fields are taken in the order they appear in `data` (NOT sorted):
        for checkout that is PayFast's documented attribute order, for an
        ITN it is the order PayFast posted them in. 'signature' itself is
        excluded and the passphrase, if any, is appended last.

        Checkout signatures skip blank fields; ITN signatures keep them,
        which matches PayFast's reference implementation for each.
        """
        param_string = "&".join(
            f"{k}={self._encode(v)}"
            for k, v in data.items()
            if k != "signature" and (include_blank or str(v) != "")
        )
        if self.passphrase:
            param_string += f"&passphrase={self._encode(self.passphrase)}"

        # PayFast's API mandates MD5 for this checksum (not used for
        # cryptographic security here, just protocol compliance).
        return hashlib.md5(
            param_string.encode("utf-8"), usedforsecurity=False
        ).hexdigest()

    def _verify_itn_signature(self, data: dict) -> bool:
        """Return True when the ITN signature matches."""
        received = data.get("signature", "")
        expected = self._generate_signature(data, include_blank=True)
        return hmac.compare_digest(received, expected)

    @staticmethod
    def _frequency_for_plan(plan) -> str:
        """PayFast recurring frequency code for the plan's billing period."""
        days = plan.billing_period_days
        if days <= 31:
            return "3"  # monthly
        if days <= 92:
            return "4"  # quarterly
        if days <= 184:
            return "5"  # biannually
        return "6"  # annual

    def _verify_itn_source_ip(self, source_ip: str) -> bool:
        """
        Confirm the ITN originated from a known PayFast IP range.
        PayFast publishes its valid IP ranges in their documentation.
        """
        valid_ips = getattr(
            settings,
            "PAYFAST_VALID_IPS",
            [
                "197.97.145.144/28",
                "41.74.179.192/27",
                "102.216.36.0/28",
                "102.216.36.128/28",
                "144.126.193.139/32",
            ],
        )

        try:
            client = ipaddress.ip_address(source_ip)
            for cidr in valid_ips:
                if client in ipaddress.ip_network(cidr, strict=False):
                    return True
        except ValueError:
            pass

        # In sandbox / testing mode, allow localhost
        if self.testing and source_ip in ("127.0.0.1", "::1"):
            return True

        return False

    def _verify_amount(self, payment, gross_amount: str) -> bool:
        """Ensure the amount PayFast reports matches what we expect."""
        try:
            return abs(payment.amount - Decimal(gross_amount)) < Decimal("0.01")
        except Exception:
            return False

    # ------------------------------------------------------------------
    # Public API
    # ------------------------------------------------------------------

    def create_payment(
        self,
        subscription,
        amount,
        description="",
        purpose="SUBSCRIPTION",
        quantity=1,
        plan=None,
    ):
        """Create a PayFast payment link: recurring subscription, or a once-off extra-shop charge."""
        from tenancy.models import SubscriptionPayment

        plan = plan or subscription.plan
        payment = SubscriptionPayment.objects.create(
            subscription=subscription,
            amount=amount,
            currency="ZAR",
            payment_method="PAYFAST",
            status="PENDING",
            purpose=purpose,
            quantity=quantity,
            description=description
            or f"Subscription payment for {subscription.tenant.name}",
        )

        data = {
            "merchant_id": self.merchant_id,
            "merchant_key": self.merchant_key,
            "return_url": getattr(settings, "PAYFAST_RETURN_URL", ""),
            "cancel_url": getattr(settings, "PAYFAST_CANCEL_URL", ""),
            "notify_url": getattr(settings, "PAYFAST_NOTIFY_URL", ""),
            "m_payment_id": str(payment.id),
            "amount": f"{amount:.2f}",
            "item_name": description or f"Subscription - {plan.name}",
            "item_description": f"BlueOlive for {subscription.tenant.name}",
            "custom_int1": str(subscription.id),
            "custom_str1": str(subscription.tenant.id),
        }
        if purpose == "SUBSCRIPTION":
            # Recurring billing: PayFast charges the card on every period
            # and sends us an ITN (with the same token) for each charge.
            data.update(
                {
                    "subscription_type": "1",  # 1 = recurring
                    "billing_date": date.today().strftime("%Y-%m-%d"),
                    "recurring_amount": f"{amount:.2f}",
                    "frequency": self._frequency_for_plan(plan),
                    "cycles": "0",  # 0 = indefinite
                }
            )

        data["signature"] = self._generate_signature(data)

        qs = "&".join(f"{k}={urllib.parse.quote_plus(str(v))}" for k, v in data.items())
        payment_url = f"{self.base_url}/eng/process?{qs}"

        logger.info("Created PayFast payment %s, amount: %s", payment.id, amount)

        return {
            "payment_url": payment_url,
            "payment_id": str(payment.id),
            "gateway": "payfast",
        }

    def verify_payment(self, payment_id, data, source_ip=None):
        """
        Verify a PayFast ITN (Instant Transaction Notification).

        Steps (as per PayFast documentation):
          1. Verify the signature (before touching any record, so a forged
             ITN can't change anything).
          2. Verify the source IP (live mode only; sandbox ITNs come from
             addresses PayFast doesn't publish).
          3. Verify it's for our merchant account and the amount matches.
          4. POST back to PayFast to confirm the data is genuine.
          5. Update payment + subscription records.

        PayFast sends one ITN for the first charge and another one, with
        the same m_payment_id and token but a new pf_payment_id, for every
        recurring charge after it. A repeat of an ITN we already processed
        (same pf_payment_id) changes nothing.
        """
        from tenancy.models import SubscriptionPayment

        # --- 1. Signature check --------------------------------------------
        if not self._verify_itn_signature(data):
            logger.error("PayFast ITN: invalid signature for payment %s", payment_id)
            return {"status": "failed", "error": "Invalid signature"}

        # --- 2. Source-IP check (live mode only) ---------------------------
        if not self.testing and not (
            source_ip and self._verify_itn_source_ip(source_ip)
        ):
            logger.error("PayFast ITN: untrusted source IP %s", source_ip)
            return {"status": "failed", "error": "Untrusted source IP"}

        # --- 3. Merchant + payment record + amount -------------------------
        if str(data.get("merchant_id", "")) != str(self.merchant_id):
            logger.error("PayFast ITN: merchant_id does not match ours")
            return {"status": "failed", "error": "Merchant mismatch"}

        try:
            payment = SubscriptionPayment.objects.select_related(
                "subscription", "subscription__plan"
            ).get(id=int(payment_id), payment_method="PAYFAST")
        except (SubscriptionPayment.DoesNotExist, TypeError, ValueError):
            logger.error("PayFast ITN: payment %s not found", payment_id)
            return {"status": "failed", "error": "Payment not found"}

        gross_amount = data.get("amount_gross", "0")
        # The first ITN for a payment must match what we asked for (guards a
        # tampered checkout link). Later ITNs on the same m_payment_id are
        # recurring charges, whose amount we set via the API when the plan
        # or shop count changed, so they legitimately differ.
        is_first_itn = payment.status != "SUCCEEDED"
        if is_first_itn and not self._verify_amount(payment, gross_amount):
            logger.error(
                "PayFast ITN: amount mismatch for payment %s (expected %s, got %s)",
                payment_id,
                payment.amount,
                gross_amount,
            )
            return {"status": "failed", "error": "Amount mismatch"}

        # --- 4. Server-side validation with PayFast ------------------------
        validation_body = "&".join(
            f"{k}={self._encode(v)}" for k, v in data.items() if k != "signature"
        )
        try:
            resp = requests.post(
                f"{self.base_url}/eng/query/validate",
                data=validation_body,
                headers={"Content-Type": "application/x-www-form-urlencoded"},
                timeout=30,
            )
            resp.raise_for_status()
        except requests.RequestException as exc:
            logger.error("PayFast ITN: validation request failed: %s", exc)
            return {"status": "error", "error": "Could not reach PayFast"}

        if resp.text.strip() != "VALID":
            logger.warning(
                "PayFast ITN: server validation returned '%s' for payment %s",
                resp.text,
                payment_id,
            )
            return {"status": "failed", "error": "PayFast validation failed"}

        # --- 5. Apply the result -------------------------------------------
        pf_payment_status = data.get("payment_status", "")
        pf_payment_id = data.get("pf_payment_id", "")
        token = data.get("token", "")

        with transaction.atomic():
            payment = SubscriptionPayment.objects.select_for_update().get(pk=payment.pk)
            subscription = payment.subscription

            if pf_payment_status == "COMPLETE":
                if SubscriptionPayment.objects.filter(
                    payment_method="PAYFAST",
                    gateway_payment_id=pf_payment_id,
                    status="SUCCEEDED",
                ).exists():
                    logger.info("PayFast ITN %s already processed", pf_payment_id)
                    return {"status": "success", "duplicate": True}

                if payment.purpose == "EXTRA_SHOP":
                    if payment.status == "SUCCEEDED":
                        return {"status": "success", "duplicate": True}
                    payment.status = "SUCCEEDED"
                    payment.paid_at = timezone.now()
                    payment.gateway_payment_id = pf_payment_id
                    payment.gateway_reference = data.get("m_payment_id", "")
                    payment.gateway_response = dict(data)
                    payment.save()
                    apply_extra_shop_payment(payment)
                    transaction.on_commit(
                        lambda: sync_recurring_charge_safely(subscription.pk)
                    )
                    return {"status": "success", "payment": payment}

                if payment.status == "SUCCEEDED":
                    # A recurring charge: record it as its own payment.
                    payment = SubscriptionPayment.objects.create(
                        subscription=subscription,
                        amount=Decimal(gross_amount),
                        currency="ZAR",
                        payment_method="PAYFAST",
                        status="SUCCEEDED",
                        description="PayFast automatic renewal",
                    )

                payment.status = "SUCCEEDED"
                payment.paid_at = timezone.now()
                payment.gateway_payment_id = pf_payment_id
                payment.gateway_reference = data.get("m_payment_id", "")
                payment.gateway_response = dict(data)
                payment.save()

                if token and subscription.gateway_subscription_id != token:
                    subscription.gateway_subscription_id = token
                    subscription.save(update_fields=["gateway_subscription_id"])

                extend_subscription(subscription)
                logger.info("PayFast payment %s succeeded", payment.id)
                return {"status": "success", "payment": payment}

            if pf_payment_status == "FAILED":
                if payment.status != "SUCCEEDED":
                    payment.status = "FAILED"
                    payment.failed_at = timezone.now()
                    payment.gateway_response = dict(data)
                    payment.save(
                        update_fields=["status", "failed_at", "gateway_response"]
                    )
                elif subscription.status == "ACTIVE":
                    # A recurring charge bounced; PayFast retries it.
                    subscription.status = "PAST_DUE"
                    subscription.save(update_fields=["status"])
                logger.warning("PayFast payment %s failed", payment.id)
                return {"status": "failed", "error": "Payment failed"}

            if pf_payment_status == "CANCELLED":
                # The recurring billing was cancelled (by the tenant on
                # PayFast's side, or by us). Access runs until end_date.
                # Ignore it for a token that's since been replaced by a
                # new subscription.
                if token and token != subscription.gateway_subscription_id:
                    return {"status": "ignored"}
                subscription.auto_renew = False
                subscription.save(update_fields=["auto_renew"])
                logger.info(
                    "PayFast recurring billing cancelled for subscription %s",
                    subscription.id,
                )
                return {"status": "cancelled"}

        logger.info("PayFast payment %s status: %s", payment.id, pf_payment_status)
        return {"status": "pending"}

    def create_subscription(self, subscription, payment_token=None):
        """
        For PayFast, the recurring token is returned in the ITN callback
        ('token' field) after the first successful payment.  We store it
        in verify_payment(); nothing more to do here unless a token was
        passed in explicitly (e.g. after a manual first payment).
        """
        if payment_token:
            subscription.gateway_subscription_id = payment_token
            subscription.save(update_fields=["gateway_subscription_id"])
            logger.info("Stored PayFast token for subscription %s", subscription.id)

        return {"subscription_id": subscription.gateway_subscription_id or ""}

    # ------------------------------------------------------------------
    # Subscriptions API (https://developers.payfast.co.za/api)
    # ------------------------------------------------------------------

    API_URL = "https://api.payfast.co.za"

    def _api_request(self, method, path, body=None):
        """
        Call PayFast's REST API. Every call is signed: the header fields,
        body fields and passphrase, sorted by name, URL-encoded, MD5'd.
        Sandbox calls go to the same host with ?testing=true.

        Returns the requests.Response; raises PaymentGatewayError if the
        call can't be made or PayFast doesn't answer 200.
        """
        body = {k: str(v) for k, v in (body or {}).items()}
        timestamp = timezone.localtime().isoformat(timespec="seconds")
        headers = {
            "merchant-id": str(self.merchant_id),
            "timestamp": timestamp,
            "version": "v1",
        }
        sig_fields = {**headers, **body}
        if self.passphrase:
            sig_fields["passphrase"] = self.passphrase
        sig_string = "&".join(
            f"{k}={self._encode(sig_fields[k])}" for k in sorted(sig_fields)
        )
        # PayFast's API mandates MD5 for this checksum (protocol compliance,
        # not cryptographic security).
        headers["signature"] = hashlib.md5(
            sig_string.encode("utf-8"), usedforsecurity=False
        ).hexdigest()

        url = f"{self.API_URL}{path}"
        if self.testing:
            url += "?testing=true"
        try:
            resp = requests.request(
                method, url, headers=headers, data=body or None, timeout=30
            )
        except requests.RequestException as exc:
            raise PaymentGatewayError(f"PayFast API unreachable: {exc}") from exc
        if resp.status_code != 200:
            raise PaymentGatewayError(
                f"PayFast API {method} {path} returned {resp.status_code}: {resp.text[:300]}"
            )
        return resp

    def cancel_subscription(self, gateway_subscription_id):
        """
        Stop PayFast's recurring charges for this token. Nothing further is
        charged; the tenant keeps what they already paid for.
        """
        if not gateway_subscription_id:
            logger.warning("PayFast cancel_subscription: no token provided")
            return False
        try:
            self._api_request("PUT", f"/subscriptions/{gateway_subscription_id}/cancel")
        except PaymentGatewayError as exc:
            logger.error("PayFast cancel %s failed: %s", gateway_subscription_id, exc)
            return False
        logger.info("Cancelled PayFast subscription %s", gateway_subscription_id)
        return True

    def cancel_at_period_end(self, gateway_subscription_id):
        # PayFast has no "at period end": cancelling stops future charges and
        # the tenant keeps access until the end_date they already paid for.
        return self.cancel_subscription(gateway_subscription_id)

    def update_recurring_charge(self, subscription, plan, shop_count):
        """
        From the next recurring charge on, bill `plan` for `shop_count`
        shops (tenancy.pricing.period_amount). PayFast takes cents.
        """
        from tenancy.pricing import period_amount

        token = subscription.gateway_subscription_id
        if not token:
            raise PaymentGatewayError("Subscription has no PayFast token")
        amount = period_amount(plan, shop_count)
        self._api_request(
            "PATCH",
            f"/subscriptions/{token}/update",
            {
                "amount": int(
                    (amount * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
                ),
                "frequency": self._frequency_for_plan(plan),
            },
        )
        logger.info(
            "PayFast subscription %s now bills %s (%s)", token, amount, plan.slug
        )

    def refund_payment(self, gateway_payment_id, amount=None, reason=""):
        """PayFast does not offer a programmatic refund API; refunds must be done via their merchant portal."""
        logger.warning(
            "PayFast does not support programmatic refunds. "
            "Please refund payment %s manually via the PayFast merchant portal.",
            gateway_payment_id,
        )
        raise PaymentGatewayError(
            "PayFast does not support programmatic refunds. "
            "Please process this refund via the PayFast merchant portal."
        )


# ---------------------------------------------------------------------------
# Stripe Gateway
# ---------------------------------------------------------------------------


class StripeGateway(PaymentGateway):
    """
    Stripe Payment Gateway Integration (International).
    Documentation: https://stripe.com/docs/api
    """

    def __init__(self):
        self.api_key = getattr(settings, "STRIPE_API_KEY", "")
        self.webhook_secret = getattr(settings, "STRIPE_WEBHOOK_SECRET", "")
        self._stripe = None  # lazy-loaded

    def missing_settings(self) -> list:
        required = {
            "STRIPE_API_KEY": self.api_key,
            "STRIPE_WEBHOOK_SECRET": self.webhook_secret,
            "STRIPE_SUCCESS_URL": getattr(settings, "STRIPE_SUCCESS_URL", ""),
            "STRIPE_CANCEL_URL": getattr(settings, "STRIPE_CANCEL_URL", ""),
        }
        return [name for name, value in required.items() if not value]

    # ------------------------------------------------------------------
    # Helpers
    # ------------------------------------------------------------------

    @property
    def stripe(self):
        """Lazy-load the stripe SDK."""
        if self._stripe is None:
            try:
                import stripe as _stripe

                _stripe.api_key = self.api_key
                self._stripe = _stripe
            except ImportError:
                raise PaymentGatewayError(
                    "The 'stripe' package is not installed. " "Run: pip install stripe"
                )
        return self._stripe

    def _verify_webhook_signature(self, payload: bytes, sig_header: str):
        """
        Verify the Stripe webhook signature.

        FIX #2: guard against missing webhook_secret; wrap SignatureVerificationError
        in our own PaymentGatewayError so callers get a consistent error surface.
        """
        if not self.webhook_secret:
            raise PaymentGatewayError(
                "webhook_secret is not configured. "
                "Set STRIPE_WEBHOOK_SECRET before verifying webhook signatures."
            )
        try:
            return self.stripe.Webhook.construct_event(
                payload, sig_header, self.webhook_secret
            )
        except self.stripe.SignatureVerificationError as exc:
            raise PaymentGatewayError(
                f"Webhook signature verification failed: {exc}"
            ) from exc

    def _interval_for_plan(self, plan):
        """Return ('month', 1) or ('year', 1) based on billing_period_days."""
        if plan.billing_period_days <= 31:
            return "month", 1
        elif plan.billing_period_days <= 92:
            return "month", 3
        elif plan.billing_period_days <= 184:
            return "month", 6
        else:
            return "year", 1

    def _get_or_create_price(self, plan):
        """
        Return a Stripe Price ID for the plan.
        Stores it on the plan to avoid creating duplicates.
        """
        stripe_price_id = getattr(plan, "stripe_price_id", None)
        if stripe_price_id:
            return stripe_price_id
        return self._create_price(plan)

    def _create_price(self, plan):
        """Create a Stripe Price for the plan's current price and save its ID on the plan."""
        interval, interval_count = self._interval_for_plan(plan)
        unit_amount = int(
            (plan.price * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
        )
        currency = (plan.currency or "ZAR").lower()
        price = self.stripe.Price.create(
            currency=currency,
            unit_amount=unit_amount,
            recurring={"interval": interval, "interval_count": interval_count},
            product_data={"name": plan.name},
            # Keyed on the amount too, so a price change makes a new Price
            # instead of Stripe replaying the old one for this key.
            idempotency_key=f"price-{plan.id}-{currency}-{unit_amount}-{interval}{interval_count}",
        )

        if hasattr(plan, "stripe_price_id"):
            plan.stripe_price_id = price.id
            plan.save(update_fields=["stripe_price_id"])

        return price.id

    def _get_or_create_customer(self, tenant):
        """
        Return a Stripe Customer ID for the tenant.
        Stores it on the tenant to avoid creating duplicates.
        """
        stripe_customer_id = getattr(tenant, "stripe_customer_id", None)
        if stripe_customer_id:
            return stripe_customer_id

        customer = self.stripe.Customer.create(
            email=tenant.email,
            name=tenant.name,
            metadata={"tenant_id": str(tenant.id)},
            idempotency_key=f"customer-{tenant.id}",
        )

        if hasattr(tenant, "stripe_customer_id"):
            tenant.stripe_customer_id = customer.id
            tenant.save(update_fields=["stripe_customer_id"])

        return customer.id

    # ------------------------------------------------------------------
    # Public API
    # ------------------------------------------------------------------

    def _extra_shop_price_id(self, plan):
        """
        The recurring Stripe Price for one extra shop, billed on `plan`'s
        interval. Found by lookup_key, so there's no ID to store and a new
        extra-shop price (Starter price change) simply gets a new key.
        """
        from tenancy.pricing import extra_shop_price

        interval, interval_count = self._interval_for_plan(plan)
        currency = (plan.currency or "ZAR").lower()
        unit_amount = int(
            (extra_shop_price() * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
        )
        lookup_key = (
            f"blueolive-extra-shop-{currency}-{unit_amount}-{interval}{interval_count}"
        )
        found = self.stripe.Price.list(lookup_keys=[lookup_key], limit=1)
        if found.data:
            return found.data[0].id
        price = self.stripe.Price.create(
            currency=currency,
            unit_amount=unit_amount,
            recurring={"interval": interval, "interval_count": interval_count},
            product_data={"name": "Extra shop"},
            lookup_key=lookup_key,
            idempotency_key=f"price-{lookup_key}",
        )
        return price.id

    def _subscription_line_items(self, plan, shop_count):
        from tenancy.pricing import extra_shops

        items = [{"price": self._get_or_create_price(plan), "quantity": 1}]
        extras = extra_shops(plan, shop_count)
        if extras:
            items.append({"price": self._extra_shop_price_id(plan), "quantity": extras})
        return items

    def create_payment(
        self,
        subscription,
        amount,
        description="",
        purpose="SUBSCRIPTION",
        quantity=1,
        plan=None,
    ):
        """
        Create a Stripe Checkout Session (hosted checkout page).

        SUBSCRIPTION: 'subscription' mode, so Stripe bills every period: one
        item for the plan plus an "Extra shop" item for shops beyond it.
        EXTRA_SHOP: 'payment' mode, a one-off charge for `quantity` shops.
        """
        from tenancy.models import SubscriptionPayment
        from tenancy.pricing import active_shop_count

        plan = plan or subscription.plan
        currency = (plan.currency or "ZAR").lower()
        payment = SubscriptionPayment.objects.create(
            subscription=subscription,
            amount=amount,
            currency=currency.upper(),
            payment_method="STRIPE",
            status="PENDING",
            purpose=purpose,
            quantity=quantity,
            description=description
            or f"Subscription payment for {subscription.tenant.name}",
        )

        try:
            customer_id = self._get_or_create_customer(subscription.tenant)
            if purpose == "EXTRA_SHOP":
                unit_amount = int(
                    (amount / quantity * 100).quantize(
                        Decimal("1"), rounding=ROUND_HALF_UP
                    )
                )
                mode = "payment"
                line_items = [
                    {
                        "price_data": {
                            "currency": currency,
                            "unit_amount": unit_amount,
                            "product_data": {"name": "Extra shop (this period)"},
                        },
                        "quantity": quantity,
                    }
                ]
            else:
                mode = "subscription"
                line_items = self._subscription_line_items(
                    plan, active_shop_count(subscription.tenant)
                )
            session = self.stripe.checkout.Session.create(
                customer=customer_id,
                payment_method_types=["card"],
                line_items=line_items,
                mode=mode,
                success_url=_with_query(
                    getattr(settings, "STRIPE_SUCCESS_URL", ""),
                    "session_id={CHECKOUT_SESSION_ID}",
                ),
                cancel_url=getattr(settings, "STRIPE_CANCEL_URL", ""),
                metadata={
                    "subscription_id": str(subscription.id),
                    "tenant_id": str(subscription.tenant.id),
                    "payment_id": str(payment.id),
                    "purpose": purpose,
                },
                idempotency_key=f"checkout-{payment.id}",
            )

            payment.gateway_reference = session.id
            payment.save(update_fields=["gateway_reference"])

            logger.info(
                "Created Stripe Checkout session %s for payment %s",
                session.id,
                payment.id,
            )

            return {
                "payment_url": session.url,
                "payment_id": str(payment.id),
                "gateway": "stripe",
            }

        except self.stripe.StripeError as exc:
            logger.error("Stripe error creating checkout session: %s", exc)
            payment.status = "FAILED"
            payment.failed_at = timezone.now()
            payment.save(update_fields=["status", "failed_at"])
            raise PaymentGatewayError(str(exc)) from exc

    def verify_payment(self, payment_id, data, raw_payload=None, sig_header=None):
        """
        Process a Stripe webhook event.

        `raw_payload` (the exact request body bytes) and `sig_header` (the
        Stripe-Signature header) are required: an event is only trusted
        after its signature checks out.

        Handled events:
          - checkout.session.completed       → activate subscription
          - invoice.paid /
            invoice.payment_succeeded        → renew subscription
          - invoice.payment_failed           → mark subscription past due
          - customer.subscription.deleted    → cancel subscription

        Stripe delivers each event at least once and may send it again, so
        every branch is safe to run twice.
        """
        from tenancy.models import Subscription, SubscriptionPayment

        # --- Webhook signature verification is mandatory, not optional -----
        # A forged "payment succeeded" event must never activate a free
        # subscription, so an event without a verifiable signature is
        # rejected outright.
        if not (raw_payload and sig_header):
            logger.error(
                "Stripe verify_payment called without raw_payload/sig_header — "
                "refusing to trust an unverified event."
            )
            return {
                "status": "failed",
                "error": "Webhook signature verification is required",
            }
        try:
            self._verify_webhook_signature(raw_payload, sig_header)
        except PaymentGatewayError as exc:
            logger.error("Stripe webhook signature verification failed: %s", exc)
            return {"status": "failed", "error": "Invalid webhook signature"}

        # The signature covers these exact bytes, so read the event from them
        # as plain JSON (stripe>=15 event objects aren't dicts).
        event = json.loads(raw_payload)
        event_type = event.get("type", "")
        obj = (event.get("data") or {}).get("object") or {}

        logger.info("Processing Stripe webhook event: %s", event_type)

        # ------------------------------------------------------------------
        if event_type == "checkout.session.completed":
            internal_payment_id = (obj.get("metadata") or {}).get("payment_id")
            if not internal_payment_id:
                return {"status": "ignored", "error": "No payment_id in metadata"}

            with transaction.atomic():
                try:
                    payment = (
                        SubscriptionPayment.objects.select_for_update()
                        .select_related("subscription", "subscription__plan")
                        .get(id=int(internal_payment_id), payment_method="STRIPE")
                    )
                except (SubscriptionPayment.DoesNotExist, ValueError):
                    return {"status": "failed", "error": "Payment not found"}

                if payment.status == "SUCCEEDED":
                    return {"status": "success", "duplicate": True}

                if obj.get("payment_status") not in ("paid", "no_payment_required"):
                    # e.g. a delayed payment method; a later event settles it.
                    return {"status": "pending"}

                if payment.purpose == "EXTRA_SHOP":
                    payment.status = "SUCCEEDED"
                    payment.paid_at = timezone.now()
                    payment.gateway_payment_id = obj.get("payment_intent") or ""
                    payment.gateway_reference = obj.get("id", "")
                    payment.gateway_response = {"event_id": event.get("id", "")}
                    payment.save()
                    apply_extra_shop_payment(payment)
                    sub_pk = payment.subscription_id
                    transaction.on_commit(lambda: sync_recurring_charge_safely(sub_pk))
                    return {"status": "success", "payment": payment}

                payment.status = "SUCCEEDED"
                payment.paid_at = timezone.now()
                payment.gateway_payment_id = (
                    obj.get("payment_intent") or obj.get("invoice") or ""
                )
                payment.gateway_reference = obj.get("id", "")
                payment.gateway_response = {"event_id": event.get("id", "")}
                payment.save()

                subscription = payment.subscription
                subscription.gateway_subscription_id = obj.get("subscription") or ""
                subscription.gateway_customer_id = obj.get("customer") or ""
                subscription.save(
                    update_fields=["gateway_subscription_id", "gateway_customer_id"]
                )

                extend_subscription(subscription)

            return {"status": "success", "payment": payment}

        # ------------------------------------------------------------------
        elif event_type in ("invoice.paid", "invoice.payment_succeeded"):
            # The first invoice is the checkout itself, already handled by
            # checkout.session.completed; only renewals are handled here.
            if obj.get("billing_reason") == "subscription_create":
                return {"status": "ignored"}

            stripe_sub_id = self._invoice_subscription_id(obj)
            if not stripe_sub_id:
                return {"status": "ignored"}

            with transaction.atomic():
                subscription = (
                    Subscription.objects.select_for_update()
                    .select_related("plan")
                    .filter(gateway_subscription_id=stripe_sub_id)
                    .first()
                )
                if subscription is None:
                    logger.warning(
                        "Stripe %s: subscription %s not found",
                        event_type,
                        stripe_sub_id,
                    )
                    return {"status": "ignored"}

                invoice_id = obj.get("id", "")
                # invoice.paid and invoice.payment_succeeded both arrive for
                # the same invoice: record it once.
                if SubscriptionPayment.objects.filter(
                    payment_method="STRIPE",
                    gateway_reference=invoice_id,
                    status="SUCCEEDED",
                ).exists():
                    return {"status": "success", "duplicate": True}

                amount_paid = Decimal(obj.get("amount_paid", 0)) / 100  # cents
                payment = SubscriptionPayment.objects.create(
                    subscription=subscription,
                    amount=amount_paid,
                    currency=(obj.get("currency") or "zar").upper(),
                    payment_method="STRIPE",
                    status="SUCCEEDED",
                    paid_at=timezone.now(),
                    gateway_payment_id=obj.get("payment_intent") or "",
                    gateway_reference=invoice_id,
                    gateway_response={"event_id": event.get("id", "")},
                    description="Stripe automatic renewal",
                )

                extend_subscription(subscription)

            logger.info("Stripe renewal succeeded for subscription %s", stripe_sub_id)
            return {"status": "success", "payment": payment}

        # ------------------------------------------------------------------
        elif event_type == "invoice.payment_failed":
            stripe_sub_id = self._invoice_subscription_id(obj)
            if stripe_sub_id:
                # Don't cancel — Stripe retries the charge. Flag as past due.
                updated = Subscription.objects.filter(
                    gateway_subscription_id=stripe_sub_id, status="ACTIVE"
                ).update(status="PAST_DUE")
                if updated:
                    logger.warning(
                        "Stripe payment failed for subscription %s", stripe_sub_id
                    )
            return {"status": "failed", "error": "Invoice payment failed"}

        # ------------------------------------------------------------------
        elif event_type == "customer.subscription.deleted":
            stripe_sub_id = obj.get("id")
            if stripe_sub_id:
                updated = (
                    Subscription.objects.filter(gateway_subscription_id=stripe_sub_id)
                    .exclude(status="CANCELLED")
                    .update(
                        status="CANCELLED",
                        cancelled_at=timezone.now(),
                        auto_renew=False,
                    )
                )
                if updated:
                    logger.info("Stripe subscription %s cancelled", stripe_sub_id)
            return {"status": "success"}

        # ------------------------------------------------------------------
        logger.debug("Stripe webhook: unhandled event type '%s'", event_type)
        return {"status": "ignored"}

    @staticmethod
    def _invoice_subscription_id(invoice: dict) -> str:
        """
        The Stripe subscription an invoice belongs to. Newer API versions
        (2025-03-31 onward) moved it from `invoice.subscription` to
        `invoice.parent.subscription_details.subscription`; the webhook
        payload follows whatever version the endpoint is set to, so read both.
        """
        sub = invoice.get("subscription")
        if not sub:
            parent = invoice.get("parent") or {}
            sub = (parent.get("subscription_details") or {}).get("subscription")
        if isinstance(sub, dict):
            sub = sub.get("id")
        return sub or ""

    def create_subscription(self, subscription, payment_token=None):
        """
        Directly create a Stripe subscription (without Checkout).
        Useful when a payment method token already exists.
        """
        customer_id = self._get_or_create_customer(subscription.tenant)
        price_id = self._get_or_create_price(subscription.plan)

        if payment_token:
            self.stripe.PaymentMethod.attach(
                payment_token,
                customer=customer_id,
            )
            self.stripe.Customer.modify(
                customer_id,
                invoice_settings={"default_payment_method": payment_token},
            )

        try:
            stripe_sub = self.stripe.Subscription.create(
                customer=customer_id,
                items=[{"price": price_id}],
                metadata={
                    "subscription_id": str(subscription.id),
                    "tenant_id": str(subscription.tenant.id),
                },
                idempotency_key=f"sub-{subscription.id}",
            )

            subscription.gateway_customer_id = customer_id
            subscription.gateway_subscription_id = stripe_sub.id
            subscription.save(
                update_fields=["gateway_customer_id", "gateway_subscription_id"]
            )

            logger.info("Created Stripe subscription %s", stripe_sub.id)
            return {
                "subscription_id": stripe_sub.id,
                "customer_id": customer_id,
            }

        except self.stripe.StripeError as exc:
            logger.error("Stripe error creating subscription: %s", exc)
            raise PaymentGatewayError(str(exc)) from exc

    def cancel_at_period_end(self, gateway_subscription_id):
        """
        Stop renewing: Stripe charges nothing more and ends the subscription
        when the paid period runs out (sending customer.subscription.deleted).
        """
        try:
            self.stripe.Subscription.modify(
                gateway_subscription_id, cancel_at_period_end=True
            )
        except self.stripe.StripeError as exc:
            logger.error(
                "Stripe cancel_at_period_end %s failed: %s",
                gateway_subscription_id,
                exc,
            )
            return False
        logger.info(
            "Stripe subscription %s ends at period end", gateway_subscription_id
        )
        return True

    def update_recurring_charge(self, subscription, plan, shop_count):
        """
        From the next renewal on, bill `plan` plus an "Extra shop" item for
        each shop beyond it (no proration: the current period is paid).
        """
        from tenancy.pricing import extra_shops

        sub_id = subscription.gateway_subscription_id
        try:
            stripe_sub = self.stripe.Subscription.retrieve(sub_id)
            plan_item, extra_item = None, None
            for item in stripe_sub["items"]["data"]:
                key = item["price"]["lookup_key"] or ""
                if key.startswith("blueolive-extra-shop-"):
                    extra_item = item
                else:
                    plan_item = plan_item or item
            if plan_item is None:
                raise PaymentGatewayError("Stripe subscription has no plan item")

            items = [{"id": plan_item["id"], "price": self._get_or_create_price(plan)}]
            extras = extra_shops(plan, shop_count)
            if extras:
                entry = {"price": self._extra_shop_price_id(plan), "quantity": extras}
                if extra_item is not None:
                    entry["id"] = extra_item["id"]
                items.append(entry)
            elif extra_item is not None:
                items.append({"id": extra_item["id"], "deleted": True})

            self.stripe.Subscription.modify(
                sub_id, items=items, proration_behavior="none"
            )
        except self.stripe.StripeError as exc:
            raise PaymentGatewayError(f"Stripe update failed: {exc}") from exc
        logger.info(
            "Stripe subscription %s now bills %s + %s extra shop(s)",
            sub_id,
            plan.slug,
            extras,
        )

    def cancel_subscription(self, gateway_subscription_id):
        """Cancel a Stripe subscription immediately."""
        try:
            self.stripe.Subscription.delete(
                gateway_subscription_id,
                idempotency_key=f"cancel-{gateway_subscription_id}",
            )
            logger.info("Cancelled Stripe subscription %s", gateway_subscription_id)
            return True
        except self.stripe.StripeError as exc:
            logger.error(
                "Stripe error cancelling subscription %s: %s",
                gateway_subscription_id,
                exc,
            )
            return False

    def refund_payment(self, gateway_payment_id, amount=None, reason=""):
        """
        Issue a full or partial refund on a Stripe PaymentIntent.

        Args:
            gateway_payment_id: Stripe PaymentIntent ID (pi_xxx).
            amount: Decimal in major currency units (e.g. 50.00 ZAR).
                    None = full refund.
            reason: 'duplicate' | 'fraudulent' | 'requested_by_customer'
        """
        refund_kwargs = {
            "payment_intent": gateway_payment_id,
            "idempotency_key": f"refund-{gateway_payment_id}",
        }
        if amount is not None:
            # FIX #6: use quantize to avoid floating-point drift on Decimal * 100
            refund_kwargs["amount"] = int(
                (amount * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
            )
        if reason:
            refund_kwargs["reason"] = reason

        try:
            refund = self.stripe.Refund.create(**refund_kwargs)
            logger.info(
                "Stripe refund %s created for payment %s (status: %s)",
                refund.id,
                gateway_payment_id,
                refund.status,
            )
            return {"refund_id": refund.id, "status": refund.status}
        except self.stripe.StripeError as exc:
            logger.error("Stripe error creating refund: %s", exc)
            raise PaymentGatewayError(str(exc)) from exc


# ---------------------------------------------------------------------------
# Gateway selection / routing
# ---------------------------------------------------------------------------


def resolve_gateway_for_tenant(tenant) -> str:
    """
    Determine the appropriate gateway for a tenant based on:
      1. Explicit override stored on the tenant  (tenant.preferred_gateway)
      2. Tenant's registered country             (ZA → PayFast, else Stripe)
      3. Django settings default                 (DEFAULT_PAYMENT_GATEWAY)

    Returns:
        str: 'payfast' | 'stripe'
    """
    preferred = getattr(tenant, "preferred_gateway", None)
    if preferred:
        return preferred.lower()

    country = getattr(tenant, "country", None) or ""
    if country.upper() == "ZA":
        return "payfast"
    elif country:
        return "stripe"

    return getattr(settings, "DEFAULT_PAYMENT_GATEWAY", "payfast")


def get_payment_gateway(gateway_name: str = None, tenant=None) -> PaymentGateway:
    """
    Factory — return the correct PaymentGateway instance.

    Args:
        gateway_name: Explicit override ('payfast' | 'stripe').
                      If None, auto-resolved from `tenant` or settings.
        tenant:       Tenant object used for auto-resolution.

    Returns:
        PaymentGateway instance
    """
    if gateway_name is None:
        if tenant is not None:
            gateway_name = resolve_gateway_for_tenant(tenant)
        else:
            gateway_name = getattr(settings, "DEFAULT_PAYMENT_GATEWAY", "payfast")

    registry = {
        "payfast": PayFastGateway,
        "stripe": StripeGateway,
    }

    gateway_class = registry.get(gateway_name.lower())
    if gateway_class is None:
        raise PaymentGatewayError(
            f"Unknown payment gateway: '{gateway_name}'. "
            f"Available: {', '.join(registry.keys())}"
        )

    return gateway_class()


# ---------------------------------------------------------------------------
# High-level helpers (called from views / tasks)
# ---------------------------------------------------------------------------


def _configured_gateway(tenant, gateway_name=None):
    gateway = get_payment_gateway(gateway_name=gateway_name, tenant=tenant)
    missing = gateway.missing_settings()
    if missing:
        raise GatewayNotConfiguredError(
            f"{type(gateway).__name__} is not configured; missing: {', '.join(missing)}"
        )
    return gateway


def create_subscription_payment(subscription, gateway_name=None):
    """
    Hosted-checkout link to pay for the next period and start recurring
    billing. The amount is the next period's plan (a scheduled switch,
    moved up the shop ladder if needed) for the shops the tenant runs now
    (tenancy.pricing.next_charge).

    Returns:
        dict: { 'payment_url': str, 'payment_id': str, 'gateway': str }
    """
    from tenancy.pricing import next_charge

    gateway = _configured_gateway(subscription.tenant, gateway_name)
    charge = next_charge(subscription)
    plan = charge["plan"]
    if plan.is_trial or charge["amount"] <= 0:
        raise PaymentGatewayError("This plan is free; there is nothing to pay.")
    description = f"{plan.name} - {subscription.tenant.name}"
    if charge["extra_shops"]:
        description += f" (+{charge['extra_shops']} extra shop{'s' if charge['extra_shops'] != 1 else ''})"
    return gateway.create_payment(
        subscription, charge["amount"], description, plan=plan
    )


def create_extra_shop_payment(subscription, quantity=1, gateway_name=None):
    """
    Hosted-checkout link for a one-off charge of `quantity` extra shops
    for the current period, at the extra-shop (Starter) price each.
    """
    from tenancy.pricing import extra_shop_price

    if subscription.status not in ("ACTIVE", "PAST_DUE"):
        raise PaymentGatewayError(
            "Extra shops are paid for mid-period; subscribe first."
        )
    gateway = _configured_gateway(subscription.tenant, gateway_name)
    unit = extra_shop_price()
    if unit <= 0:
        raise PaymentGatewayError("No extra-shop price is configured.")
    return gateway.create_payment(
        subscription,
        unit * quantity,
        f"{quantity} extra shop{'s' if quantity != 1 else ''} - {subscription.tenant.name}",
        purpose="EXTRA_SHOP",
        quantity=quantity,
    )


def process_payment_callback(gateway_name: str, data: dict, **kwargs):
    """
    Dispatch an inbound payment callback / webhook to the correct gateway.

    Extra kwargs are forwarded to verify_payment (e.g. raw_payload,
    sig_header for Stripe, or source_ip for PayFast).

    Returns:
        dict: { 'status': str, ... }
    """
    gateway = get_payment_gateway(gateway_name)

    if gateway_name.lower() == "payfast":
        payment_id = data.get("m_payment_id")
        return gateway.verify_payment(payment_id, data, **kwargs)

    elif gateway_name.lower() == "stripe":
        return gateway.verify_payment(None, data, **kwargs)

    return {"status": "error", "error": f"Unhandled gateway: {gateway_name}"}


def gateway_name_for_subscription(subscription):
    """
    Which gateway runs this subscription's recurring billing, from the ID we
    stored: Stripe subscription IDs start with 'sub_', PayFast tokens are UUIDs.
    """
    gw_id = subscription.gateway_subscription_id or ""
    if not gw_id:
        return None
    return "stripe" if gw_id.startswith("sub_") else "payfast"


def has_active_recurring_billing(subscription):
    """True while a gateway is set to charge this subscription again."""
    return bool(subscription.gateway_subscription_id) and subscription.auto_renew


def stop_recurring_billing(subscription):
    """
    The tenant cancels: no further charges, access continues until
    end_date, after which the daily lifecycle job marks it CANCELLED.

    Raises PaymentGatewayError if the gateway refuses, so the tenant isn't
    told "cancelled" while their card would still be charged.
    """
    gateway_name = gateway_name_for_subscription(subscription)
    if gateway_name and subscription.auto_renew:
        gateway = get_payment_gateway(gateway_name)
        if not gateway.cancel_at_period_end(subscription.gateway_subscription_id):
            raise PaymentGatewayError(
                "The payment provider did not confirm the cancellation."
            )
    subscription.auto_renew = False
    subscription.cancelled_at = timezone.now()
    subscription.save(update_fields=["auto_renew", "cancelled_at"])
    logger.info("Subscription %s will not renew", subscription.id)


def sync_recurring_charge(subscription):
    """
    Make the gateway's next recurring charge match the next period's plan
    and the shops the tenant runs now. No-op without recurring billing
    (manual payers are charged the right amount at checkout).

    Raises PaymentGatewayError if the gateway refuses.
    """
    from tenancy.pricing import next_charge

    if not has_active_recurring_billing(subscription):
        return False
    charge = next_charge(subscription)
    gateway = get_payment_gateway(gateway_name_for_subscription(subscription))
    gateway.update_recurring_charge(subscription, charge["plan"], charge["shops"])
    return True


def sync_recurring_charge_safely(subscription_id):
    """sync_recurring_charge for background use: logs failures instead of raising."""
    from tenancy.models import Subscription

    subscription = (
        Subscription.objects.select_related("plan", "pending_plan", "tenant")
        .filter(pk=subscription_id)
        .first()
    )
    if subscription is None:
        return False
    try:
        return sync_recurring_charge(subscription)
    except PaymentGatewayError:
        logger.exception(
            "Could not update the recurring charge for subscription %s; "
            "the next renewal may be for the old amount",
            subscription_id,
        )
        return False


def change_subscription_plan(subscription, plan):
    """
    Switch to `plan`.

    - On a free trial (or with no paid period running): immediately.
    - With a paid period running: at the end of it (pending_plan), so the
      period already paid for isn't re-priced; recurring billing charges
      the new plan from the next renewal. Choosing the current plan again
      cancels a scheduled switch.

    Raises PlanNotAllowedError if the shop ladder wouldn't allow `plan`
    (too few included shops for the shops the tenant runs), and
    PaymentGatewayError if the gateway refuses (nothing is changed).

    Returns 'immediate', 'scheduled' or 'unscheduled'.
    """
    from tenancy.pricing import (
        PAID_PERIOD_STATUSES,
        PlanNotAllowedError,
        active_shop_count,
        plan_for_shop_count,
    )

    shops = active_shop_count(subscription.tenant)
    required = plan_for_shop_count(plan, shops)
    if required != plan:
        raise PlanNotAllowedError(
            f"With {shops} shops you're on {required.name} or a bigger plan."
        )

    previous_pending = subscription.pending_plan
    if subscription.status not in PAID_PERIOD_STATUSES:
        subscription.plan = plan
        subscription.pending_plan = None
        outcome = "immediate"
    elif plan == subscription.plan:
        subscription.pending_plan = None
        outcome = "unscheduled"
    else:
        subscription.pending_plan = plan
        outcome = "scheduled"

    sync_recurring_charge(subscription)  # raises before anything is saved
    subscription.save(update_fields=["plan", "pending_plan"])
    logger.info(
        "Subscription %s plan change %s: %s (was pending %s)",
        subscription.id,
        outcome,
        plan.slug,
        previous_pending.slug if previous_pending else None,
    )
    return outcome


def after_shop_count_changed(tenant):
    """
    A tenant added or removed a shop. Move them up the plan ladder if
    they've reached a bigger plan's included shops (immediately on a
    trial, from the next period otherwise) and update the recurring charge
    so it covers the shops they now run. Never moves a plan down.
    """
    from tenancy.models import Subscription
    from tenancy.pricing import (
        PAID_PERIOD_STATUSES,
        active_shop_count,
        next_period_plan,
        plan_for_shop_count,
    )

    subscription = (
        Subscription.objects.select_related("plan", "pending_plan", "tenant")
        .filter(tenant=tenant)
        .first()
    )
    if subscription is None:
        return
    shops = active_shop_count(tenant)
    current = next_period_plan(subscription)
    target = plan_for_shop_count(current, shops)
    if target != current:
        if subscription.status in PAID_PERIOD_STATUSES:
            subscription.pending_plan = target
        else:
            subscription.plan = target
            subscription.pending_plan = None
        subscription.save(update_fields=["plan", "pending_plan"])
        logger.info(
            "Tenant %s reached %s shops: moving to %s", tenant.id, shops, target.slug
        )
    sync_recurring_charge_safely(subscription.pk)


def cancel_tenant_subscription(subscription):
    """
    Cancel a subscription on the correct gateway and mark it cancelled locally.

    Returns:
        bool: True if successfully cancelled on the gateway (or no gateway ID existed).
    """
    gw_sub_id = getattr(subscription, "gateway_subscription_id", None)
    gateway_name = getattr(subscription, "gateway", None) or resolve_gateway_for_tenant(
        subscription.tenant
    )
    gateway = get_payment_gateway(gateway_name)

    success = True
    if gw_sub_id:
        success = gateway.cancel_subscription(gw_sub_id)

    if success:
        subscription.status = "CANCELLED"
        subscription.cancelled_at = timezone.now()
        subscription.save(update_fields=["status", "cancelled_at"])
        logger.info("Subscription %s cancelled", subscription.id)

    return success
