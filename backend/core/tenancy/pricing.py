# tenancy/pricing.py
"""
How much a tenant pays, from their plan and how many shops they run.

    period amount = plan price + (shops beyond the plan's included shops) x extra-shop price

The extra-shop price is the Starter plan's price (EXTRA_SHOP_PLAN_SLUG).

Reaching a bigger plan's included shop count moves the tenant to that
plan, which is always cheaper than paying for the extra shops:

    1 shop   Starter            R299
    2 shops  Starter + 1 extra  R598
    3 shops  Growth             R599   (includes 3)
    4 shops  Growth  + 1 extra  R898
    5 shops  Business           R899   (includes 5)
    6 shops  Business + 1 extra R1198

Plans never move down automatically; the tenant can choose a smaller plan
as long as the shop ladder above wouldn't immediately move them back up.

Timing: a paid period is never re-priced. Plan switches (chosen or by the
ladder) take effect when the current period ends (Subscription.pending_plan);
an extra shop added mid-period is paid for there and then (one Starter
price) and is part of the monthly charge from the next renewal.
"""

from decimal import Decimal

from django.conf import settings

from .models import Shop, SubscriptionPlan

PAID_PERIOD_STATUSES = ("ACTIVE", "PAST_DUE")


class PlanNotAllowedError(Exception):
    """The requested plan doesn't fit the tenant's number of shops."""


def extra_shop_plan():
    slug = getattr(settings, "EXTRA_SHOP_PLAN_SLUG", "starter")
    return (
        SubscriptionPlan.objects.filter(slug=slug).first()
        or SubscriptionPlan.objects.filter(is_active=True, is_trial=False)
        .order_by("price")
        .first()
    )


def extra_shop_price() -> Decimal:
    plan = extra_shop_plan()
    return plan.price if plan else Decimal("0")


def active_shop_count(tenant) -> int:
    return Shop.objects.using("default").filter(tenant=tenant, is_active=True).count()


def extra_shops(plan, shop_count: int) -> int:
    return max(0, shop_count - plan.max_shops)


def period_amount(plan, shop_count: int) -> Decimal:
    """What one period of `plan` costs for `shop_count` shops."""
    return plan.price + extra_shops(plan, shop_count) * extra_shop_price()


def plan_for_shop_count(plan, shop_count: int):
    """
    `plan`, or the biggest paid plan whose included shops `shop_count` has
    reached if that's bigger than `plan` (the upgrade ladder).
    """
    bigger = (
        SubscriptionPlan.objects.filter(
            is_active=True,
            is_trial=False,
            max_shops__lte=shop_count,
            max_shops__gt=plan.max_shops,
        )
        .order_by("-max_shops", "price")
        .first()
    )
    return bigger or plan


def next_period_plan(subscription):
    return subscription.pending_plan or subscription.plan


def shops_covered(subscription) -> int:
    """Shops the tenant may run this period without paying more."""
    return max(subscription.plan.max_shops, subscription.billed_shops)


def next_charge(subscription, shop_count=None):
    """The next period's plan and price, as things stand now."""
    if shop_count is None:
        shop_count = active_shop_count(subscription.tenant)
    plan = plan_for_shop_count(next_period_plan(subscription), shop_count)
    return {
        "plan": plan,
        "shops": shop_count,
        "extra_shops": extra_shops(plan, shop_count),
        "extra_shop_price": extra_shop_price(),
        "amount": period_amount(plan, shop_count),
    }


def needs_payment_for_new_shop(subscription, shop_count=None) -> bool:
    """
    True when a paid-up tenant adding one more shop must pay for it first.
    Trial tenants add shops freely (they pay for them when they subscribe).
    """
    if subscription.status not in PAID_PERIOD_STATUSES:
        return False
    if shop_count is None:
        shop_count = active_shop_count(subscription.tenant)
    return shop_count >= shops_covered(subscription)
