# tenancy/payment_views.py
"""
Subscription payment endpoints.

Tenant-facing (logged-in tenant ADMIN):
    GET  /api/v1/subscription/billing/      plan, status, plans, recent payments
    POST /api/v1/subscription/checkout/     start a payment, returns payment_url
    POST /api/v1/subscription/cancel/       stop renewing at the end of the period
    POST /api/v1/subscription/change-plan/  {"plan_id": n}
    POST /api/v1/subscription/shop-checkout/ {"quantity": 1} pay for extra shop(s)

Gateway callbacks (called by PayFast / Stripe servers, no login):
    POST /api/v1/subscription/webhooks/payfast/   PayFast ITN
    POST /api/v1/subscription/webhooks/stripe/    Stripe webhook

The callbacks trust nothing in the request until the gateway module has
verified it (PayFast: signature + source IP + server-side validation;
Stripe: signed payload). They live under /api/v1/subscription/, which the
subscription middleware exempts, so a tenant whose subscription lapsed can
still pay to reactivate it.
"""

import logging

from django.conf import settings
from django.db import transaction
from django.http import HttpResponse, JsonResponse
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_POST
from rest_framework import status
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView
from tenancy.permissions import IsAdmin
from tenancy.tenant_context import get_current_tenant

from .models import Subscription, SubscriptionPayment, SubscriptionPlan
from .payment_gateway import (
    GatewayNotConfiguredError,
    PaymentGatewayError,
    change_subscription_plan,
    create_extra_shop_payment,
    create_subscription_payment,
    get_payment_gateway,
    has_active_recurring_billing,
    process_payment_callback,
    resolve_gateway_for_tenant,
    stop_recurring_billing,
)
from .pricing import (
    PlanNotAllowedError,
    active_shop_count,
    extra_shop_price,
    needs_payment_for_new_shop,
    next_charge,
    period_amount,
    plan_for_shop_count,
    shops_covered,
)
from .subscription_lifecycle import effective_status

logger = logging.getLogger(__name__)


def _request_tenant(request):
    return getattr(request, "tenant", None) or get_current_tenant()


def _tenant_subscription(request, for_update=False):
    """(subscription, error Response): exactly one of them is None."""
    tenant = _request_tenant(request)
    if tenant is None:
        return None, Response(
            {"error": "No tenant context"}, status=status.HTTP_400_BAD_REQUEST
        )
    qs = Subscription.objects.select_related("plan", "tenant")
    if for_update:
        qs = qs.select_for_update()
    subscription = qs.filter(tenant=tenant).first()
    if subscription is None:
        return None, Response(
            {"error": "No subscription found"}, status=status.HTTP_404_NOT_FOUND
        )
    return subscription, None


def _plan_json(plan):
    return {
        "id": plan.id,
        "name": plan.name,
        "description": plan.description,
        "price": str(plan.price),
        "currency": plan.currency,
        "billing_period_days": plan.billing_period_days,
        "is_trial": plan.is_trial,
        "max_shops": plan.max_shops,
        "max_users": plan.max_users,
    }


def _client_ip(request):
    """
    The caller's real IP behind our reverse proxies. Uses the same rule as
    DRF (REST_FRAMEWORK["NUM_PROXIES"]): count that many hops from the END
    of X-Forwarded-For, the part a client can't forge.
    """
    num_proxies = settings.REST_FRAMEWORK.get("NUM_PROXIES")
    xff = request.META.get("HTTP_X_FORWARDED_FOR")
    if num_proxies and xff:
        addrs = [a.strip() for a in xff.split(",") if a.strip()]
        if addrs:
            return addrs[-min(num_proxies, len(addrs))]
    return request.META.get("REMOTE_ADDR", "")


# ---------------------------------------------------------------------------
# Tenant-facing
# ---------------------------------------------------------------------------


class BillingSummaryView(APIView):
    """The tenant's subscription, which gateway it pays through, and recent payments."""

    permission_classes = [IsAuthenticated, IsAdmin]

    def get(self, request):
        tenant = _request_tenant(request)
        if tenant is None:
            return Response(
                {"error": "No tenant context"}, status=status.HTTP_400_BAD_REQUEST
            )

        subscription = (
            Subscription.objects.select_related("plan", "pending_plan", "tenant")
            .filter(tenant=tenant)
            .first()
        )
        if subscription is None:
            return Response(
                {"error": "No subscription found"}, status=status.HTTP_404_NOT_FOUND
            )

        shop_count = active_shop_count(tenant)
        charge = next_charge(subscription, shop_count)
        current_status = effective_status(subscription)
        gateway_name = resolve_gateway_for_tenant(tenant)
        try:
            gateway_ready = get_payment_gateway(gateway_name).is_configured()
        except PaymentGatewayError:
            gateway_ready = False

        plan = subscription.plan
        payments = SubscriptionPayment.objects.filter(
            subscription=subscription
        ).order_by("-created_at")[:12]
        plans = SubscriptionPlan.objects.filter(
            is_active=True, is_trial=False
        ).order_by("sort_order", "price")

        def plan_option(p):
            data = _plan_json(p)
            # What this plan would cost for the shops they run now, and
            # whether the shop ladder allows it (too few included shops
            # would just move them straight back up).
            data["price_for_your_shops"] = str(period_amount(p, shop_count))
            data["allowed"] = plan_for_shop_count(p, shop_count) == p
            return data

        charge_date = (
            subscription.trial_end_date
            if current_status == "TRIAL" and subscription.trial_end_date
            else subscription.end_date
        )

        return Response(
            {
                "subscription": {
                    # From the dates, so it's right even before today's
                    # lifecycle job has run.
                    "status": current_status,
                    "start_date": subscription.start_date,
                    "end_date": subscription.end_date,
                    "trial_end_date": subscription.trial_end_date,
                    "auto_renew": subscription.auto_renew,
                    "has_recurring_billing": has_active_recurring_billing(subscription),
                    "cancelled_at": subscription.cancelled_at,
                },
                "plan": _plan_json(plan),
                "pending_plan": (
                    _plan_json(subscription.pending_plan)
                    if subscription.pending_plan
                    else None
                ),
                "available_plans": [plan_option(p) for p in plans],
                "shops": {
                    "count": shop_count,
                    "included": plan.max_shops,
                    "covered": shops_covered(subscription),
                    "extra_shop_price": str(extra_shop_price()),
                    "needs_payment_for_new_shop": needs_payment_for_new_shop(
                        subscription, shop_count
                    ),
                },
                "next_charge": {
                    "amount": str(charge["amount"]),
                    "plan": _plan_json(charge["plan"]),
                    "extra_shops": charge["extra_shops"],
                    "date": charge_date,
                },
                "gateway": gateway_name,
                "can_pay": gateway_ready
                and charge["amount"] > 0
                and not charge["plan"].is_trial,
                "payments": [
                    {
                        "id": p.id,
                        "amount": str(p.amount),
                        "currency": p.currency,
                        "status": p.status,
                        "payment_method": p.payment_method,
                        "purpose": p.purpose,
                        "quantity": p.quantity,
                        "paid_at": p.paid_at,
                        "created_at": p.created_at,
                    }
                    for p in payments
                ],
            }
        )


class CheckoutView(APIView):
    """
    Start paying for the tenant's current plan. Returns the gateway's hosted
    checkout URL; the frontend redirects the browser there. The subscription
    is only activated later, by the verified webhook, never by this call or
    by the browser landing on the success page.
    """

    permission_classes = [IsAuthenticated, IsAdmin]

    def post(self, request):
        tenant = _request_tenant(request)
        if tenant is None:
            return Response(
                {"error": "No tenant context"}, status=status.HTTP_400_BAD_REQUEST
            )

        subscription = (
            Subscription.objects.select_related("plan", "tenant")
            .filter(tenant=tenant)
            .first()
        )
        if subscription is None:
            return Response(
                {"error": "No subscription found"}, status=status.HTTP_404_NOT_FOUND
            )
        if next_charge(subscription)["plan"].is_trial:
            return Response(
                {"error": "Choose a paid plan before checking out."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if (
            has_active_recurring_billing(subscription)
            and subscription.status == "ACTIVE"
        ):
            return Response(
                {"error": "This subscription is already paid by recurring billing."},
                status=status.HTTP_409_CONFLICT,
            )

        try:
            result = create_subscription_payment(subscription)
        except GatewayNotConfiguredError as exc:
            logger.error("Checkout unavailable for tenant %s: %s", tenant.id, exc)
            return Response(
                {"error": "Online payments are not available yet."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        except PaymentGatewayError as exc:
            logger.error("Checkout failed for tenant %s: %s", tenant.id, exc)
            return Response(
                {"error": "Could not start the payment. Please try again."},
                status=status.HTTP_502_BAD_GATEWAY,
            )

        return Response(result, status=status.HTTP_201_CREATED)


class CancelSubscriptionView(APIView):
    """
    Stop renewing. Nothing more is charged; the tenant keeps access until
    the end of the period already paid for (or the trial), then it ends.
    Subscribing again from the Billing page undoes it.
    """

    permission_classes = [IsAuthenticated, IsAdmin]

    def post(self, request):
        with transaction.atomic():
            subscription, error = _tenant_subscription(request, for_update=True)
            if error:
                return error
            if not subscription.auto_renew:
                return Response(
                    {"error": "This subscription is already cancelled."},
                    status=status.HTTP_409_CONFLICT,
                )
            try:
                stop_recurring_billing(subscription)
            except PaymentGatewayError as exc:
                logger.error(
                    "Cancel failed for subscription %s: %s", subscription.id, exc
                )
                return Response(
                    {
                        "error": "We couldn't cancel with the payment provider. "
                        "Nothing was changed; please try again or contact support."
                    },
                    status=status.HTTP_502_BAD_GATEWAY,
                )
        access_until = (
            subscription.trial_end_date
            if subscription.status == "TRIAL" and subscription.trial_end_date
            else subscription.end_date
        )
        return Response({"cancelled": True, "access_until": access_until})


class ChangePlanView(APIView):
    """
    Switch to another paid plan. With automatic billing running, the new
    price is charged from the next renewal on; otherwise it applies to the
    next payment. The current period isn't re-priced.
    """

    permission_classes = [IsAuthenticated, IsAdmin]

    def post(self, request):
        plan_id = str(request.data.get("plan_id", ""))
        plan = (
            SubscriptionPlan.objects.filter(
                id=int(plan_id), is_active=True, is_trial=False
            ).first()
            if plan_id.isdigit()
            else None
        )
        if plan is None:
            return Response(
                {"error": "Choose one of the available plans."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        with transaction.atomic():
            subscription, error = _tenant_subscription(request, for_update=True)
            if error:
                return error
            if subscription.plan_id == plan.id and subscription.pending_plan_id is None:
                return Response(
                    {"error": "You're already on this plan."},
                    status=status.HTTP_409_CONFLICT,
                )
            try:
                outcome = change_subscription_plan(subscription, plan)
            except PlanNotAllowedError as exc:
                return Response({"error": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
            except PaymentGatewayError as exc:
                logger.error(
                    "Plan change failed for subscription %s: %s", subscription.id, exc
                )
                return Response(
                    {
                        "error": "We couldn't update your plan with the payment provider. "
                        "Nothing was changed; please try again or contact support."
                    },
                    status=status.HTTP_502_BAD_GATEWAY,
                )
        return Response(
            {
                "plan": _plan_json(plan),
                # immediate | scheduled (from effective_date) | unscheduled
                "outcome": outcome,
                "effective_date": (
                    subscription.end_date if outcome == "scheduled" else None
                ),
            }
        )


class ShopCheckoutView(APIView):
    """
    Pay for extra shop(s) for the current period (the extra-shop price,
    i.e. Starter's, each). Once the gateway confirms it, the tenant can add
    the shop(s), and they're in the recurring charge from the next renewal.
    """

    permission_classes = [IsAuthenticated, IsAdmin]

    def post(self, request):
        quantity = str(request.data.get("quantity", "1"))
        if not quantity.isdigit() or not 1 <= int(quantity) <= 20:
            return Response(
                {"error": "Choose between 1 and 20 shops."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        subscription, error = _tenant_subscription(request)
        if error:
            return error
        if effective_status(subscription) not in ("ACTIVE", "PAST_DUE"):
            return Response(
                {
                    "error": "Extra shops are only paid for separately on an active "
                    "subscription. On a trial, just add the shop."
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            result = create_extra_shop_payment(subscription, int(quantity))
        except GatewayNotConfiguredError as exc:
            logger.error("Shop checkout unavailable: %s", exc)
            return Response(
                {"error": "Online payments are not available yet."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        except PaymentGatewayError as exc:
            logger.error(
                "Shop checkout failed for subscription %s: %s", subscription.id, exc
            )
            return Response(
                {"error": "Could not start the payment. Please try again."},
                status=status.HTTP_502_BAD_GATEWAY,
            )
        return Response(result, status=status.HTTP_201_CREATED)


# ---------------------------------------------------------------------------
# Gateway callbacks
# ---------------------------------------------------------------------------


@csrf_exempt
@require_POST
def payfast_itn(request):
    """
    PayFast ITN. PayFast expects a 200 to stop retrying; anything we reject
    as not genuinely from PayFast gets a 400, and a temporary failure (we
    couldn't reach PayFast to validate) a 503 so PayFast tries again.
    """
    gateway = get_payment_gateway("payfast")
    if not gateway.is_configured():
        logger.error("PayFast ITN received but PayFast is not configured")
        return HttpResponse(status=503)

    data = request.POST.dict()  # keeps PayFast's field order, needed for the signature
    try:
        result = process_payment_callback(
            "payfast", data, source_ip=_client_ip(request)
        )
    except Exception:
        logger.exception("PayFast ITN processing crashed")
        return HttpResponse(status=500)

    outcome = result.get("status")
    if outcome == "error":
        return HttpResponse(status=503)
    if outcome == "failed" and result.get("error") != "Payment failed":
        return HttpResponse(status=400)
    return HttpResponse("OK", status=200)


@csrf_exempt
@require_POST
def stripe_webhook(request):
    """
    Stripe webhook. 400 for anything whose signature doesn't verify, 500 if
    processing crashes (Stripe retries), 200 otherwise.
    """
    gateway = get_payment_gateway("stripe")
    if not gateway.is_configured():
        logger.error("Stripe webhook received but Stripe is not configured")
        return HttpResponse(status=503)

    raw_payload = request.body
    sig_header = request.META.get("HTTP_STRIPE_SIGNATURE", "")
    try:
        result = process_payment_callback(
            "stripe", {}, raw_payload=raw_payload, sig_header=sig_header
        )
    except Exception:
        logger.exception("Stripe webhook processing crashed")
        return HttpResponse(status=500)

    if result.get("error") in (
        "Invalid webhook signature",
        "Webhook signature verification is required",
    ):
        return JsonResponse({"error": "Invalid signature"}, status=400)
    return JsonResponse({"received": True}, status=200)
