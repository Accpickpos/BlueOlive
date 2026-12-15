# tenancy/subscriptions.py
"""Creating a tenant's subscription (at signup, or backfilled for older tenants)."""

import logging
from datetime import date, timedelta

from django.conf import settings

from .models import Subscription, SubscriptionPlan

logger = logging.getLogger(__name__)


def default_signup_plan():
    """The cheapest active paid plan, used when signup didn't pick a valid one."""
    return (
        SubscriptionPlan.objects.filter(is_active=True, is_trial=False)
        .order_by("sort_order", "price")
        .first()
    ) or SubscriptionPlan.objects.filter(is_active=True).order_by("sort_order").first()


def resolve_signup_plan(plan_id):
    """The active plan the user chose at signup, or the default one."""
    if plan_id not in (None, ""):
        try:
            plan = SubscriptionPlan.objects.filter(
                id=int(plan_id), is_active=True
            ).first()
        except (TypeError, ValueError):
            plan = None
        if plan is not None:
            return plan
        logger.warning("Signup plan %r is not an active plan; using default", plan_id)
    return default_signup_plan()


def start_trial_subscription(tenant, plan=None, trial_days=None):
    """
    Give `tenant` a free-trial subscription on `plan` (default: see
    default_signup_plan). The tenant uses the plan for free until the trial
    ends, then pays for it from the Billing page.

    Returns the tenant's subscription: an existing one is returned
    unchanged, and None is returned if no plans exist yet.
    """
    existing = Subscription.objects.filter(tenant=tenant).first()
    if existing is not None:
        return existing

    plan = plan or default_signup_plan()
    if plan is None:
        logger.error(
            "No subscription plans exist; tenant %s has no subscription. "
            "Run: python manage.py seed_subscriptions",
            tenant.id,
        )
        return None

    if trial_days is None:
        trial_days = getattr(settings, "SUBSCRIPTION_TRIAL_DAYS", 14)
    today = date.today()
    trial_end = today + timedelta(days=trial_days)

    subscription = Subscription.objects.create(
        tenant=tenant,
        plan=plan,
        status="TRIAL",
        start_date=today,
        end_date=trial_end,
        trial_end_date=trial_end,
        current_period_start=today,
        current_period_end=trial_end,
    )
    logger.info(
        "Started %s-day trial on plan %s for tenant %s",
        trial_days,
        plan.slug,
        tenant.id,
    )
    return subscription
