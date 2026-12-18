# tenancy/subscription_lifecycle.py
"""
What happens to subscriptions over time, without anyone clicking anything.

- effective_status(): the one rule for "is this tenant paid up", used by
  the daily job to update statuses and by SubscriptionMiddleware to block
  access (so a missed job run can't hand out free access).
- process_subscriptions(): the daily job. Ends lapsed trials and periods,
  and emails reminders (trial ending, renewal due, payment overdue,
  expired, ended).
- sync_plan_price(): after a plan's price changes, moves subscribers'
  recurring billing at PayFast/Stripe to the new price and tells them.

Timeline for a paid period ending on end_date (G = SUBSCRIPTION_GRACE_DAYS):

    ... end_date            ACTIVE (reminders 7/3/1 days before if paying manually)
    end_date+1 .. +G        PAST_DUE: still has access, "payment overdue" email
    after end_date+G        EXPIRED: access blocked until they pay
    cancelled (no renew)    CANCELLED the day after end_date

A trial goes straight from TRIAL to EXPIRED the day after trial_end_date.
"""

import logging
from datetime import date, timedelta

from django.conf import settings
from django.core.mail import send_mail

from .models import Subscription, SubscriptionPlan

logger = logging.getLogger(__name__)

REMINDER_DAYS = (7, 3, 1)
BLOCKED_STATUSES = ("EXPIRED", "CANCELLED", "SUSPENDED")


def _grace_days():
    return getattr(settings, "SUBSCRIPTION_GRACE_DAYS", 3)


def _trial_end(subscription):
    return subscription.trial_end_date or subscription.end_date


def effective_status(subscription, today=None):
    """
    The status the subscription should have today, from its dates. Only
    moves forward (TRIAL/ACTIVE → PAST_DUE → EXPIRED/CANCELLED); paying is
    what moves it back to ACTIVE, via the payment webhooks.
    """
    today = today or date.today()
    status = subscription.status

    if status in BLOCKED_STATUSES:
        return status

    if status == "TRIAL":
        return "EXPIRED" if _trial_end(subscription) < today else "TRIAL"

    # ACTIVE / PAST_DUE
    if subscription.end_date >= today:
        return status
    if not subscription.auto_renew:
        return "CANCELLED"
    if today > subscription.end_date + timedelta(days=_grace_days()):
        return "EXPIRED"
    return "PAST_DUE"


# ---------------------------------------------------------------------------
# Emails
# ---------------------------------------------------------------------------


def _billing_url():
    base = getattr(settings, "TENANT_FRONTEND_URL", "").rstrip("/")
    return f"{base}/dashboard/admin/billing"


def _money(plan):
    return f"{plan.currency} {plan.price:,.2f}"


def _next_charge_text(subscription):
    """e.g. 'ZAR 898.00 (Growth + 1 extra shop)': the next period's real price."""
    from .pricing import next_charge

    charge = next_charge(subscription)
    plan = charge["plan"]
    text = f"{plan.currency} {charge['amount']:,.2f} ({plan.name}"
    if charge["extra_shops"]:
        n = charge["extra_shops"]
        text += f" + {n} extra shop{'s' if n != 1 else ''}"
    return text + ")"


def _email(subscription, kind, about_date, subject, body):
    """
    Send one billing email to the tenant, once per (kind, about_date).
    Returns True if it was sent now.
    """
    key = f"{kind}:{about_date.isoformat()}"
    sent = subscription.reminders_sent or {}
    if key in sent:
        return False

    recipient = (subscription.tenant.email or "").strip()
    if not recipient:
        logger.warning(
            "Tenant %s has no email; skipped '%s' billing email",
            subscription.tenant_id,
            kind,
        )
        return False

    message = (
        f"Hello {subscription.tenant.name},\n\n{body}\n\n"
        f"Manage your subscription: {_billing_url()}\n\n"
        "BlueOlive"
    )
    try:
        send_mail(
            subject,
            message,
            getattr(settings, "DEFAULT_FROM_EMAIL", None),
            [recipient],
            fail_silently=False,
        )
    except Exception:
        logger.exception(
            "Could not send '%s' billing email to tenant %s",
            kind,
            subscription.tenant_id,
        )
        return False

    sent[key] = date.today().isoformat()
    subscription.reminders_sent = sent
    subscription.save(update_fields=["reminders_sent"])
    return True


def _send_due_emails(subscription, today):
    """The email (if any) the subscription is due today, given its status."""
    plan = subscription.plan
    status = subscription.status

    if status == "TRIAL":
        end = _trial_end(subscription)
        days = (end - today).days
        if days in REMINDER_DAYS:
            _email(
                subscription,
                f"trial_ending_{days}",
                end,
                f"Your BlueOlive trial ends in {days} day{'s' if days != 1 else ''}",
                f"Your free trial of the {plan.name} plan ends on {end:%d %B %Y}. "
                f"Subscribe for {_next_charge_text(subscription)} to keep using BlueOlive "
                "without interruption.",
            )
        return

    if status == "ACTIVE":
        days = (subscription.end_date - today).days
        if days not in REMINDER_DAYS:
            return
        if not subscription.auto_renew:
            _email(
                subscription,
                f"ending_{days}",
                subscription.end_date,
                f"Your BlueOlive subscription ends in {days} day{'s' if days != 1 else ''}",
                f"You cancelled your {plan.name} subscription, so it ends on "
                f"{subscription.end_date:%d %B %Y}. Subscribe again any time to keep access.",
            )
        elif not subscription.gateway_subscription_id:
            # Paying manually: nothing will charge them automatically.
            _email(
                subscription,
                f"renewal_due_{days}",
                subscription.end_date,
                f"Your BlueOlive subscription renews in {days} day{'s' if days != 1 else ''}",
                f"Your {plan.name} subscription is paid until {subscription.end_date:%d %B %Y}. "
                f"Pay {_next_charge_text(subscription)} before then to avoid interruption.",
            )
        return

    if status == "PAST_DUE":
        _email(
            subscription,
            "payment_overdue",
            subscription.end_date,
            "Action needed: your BlueOlive payment is overdue",
            "We couldn't collect your latest subscription payment. Please pay now "
            "to keep access; your account will be paused if it stays unpaid.",
        )
        return

    if status == "EXPIRED":
        _email(
            subscription,
            "expired",
            subscription.end_date,
            "Your BlueOlive subscription has expired",
            "Your subscription has expired and access to BlueOlive is paused. "
            "Your data is kept safe: pay now to pick up where you left off.",
        )
        return

    if status == "CANCELLED":
        _email(
            subscription,
            "cancelled",
            subscription.end_date,
            "Your BlueOlive subscription has ended",
            "Your cancelled subscription has now ended. Your data is kept safe: "
            "subscribe again any time to restore access.",
        )


# ---------------------------------------------------------------------------
# The daily job
# ---------------------------------------------------------------------------


def process_subscriptions(today=None):
    """
    Bring every subscription's status in line with its dates and send the
    reminders due today. Safe to run more than once a day.

    Returns counts: {'checked': n, 'changed': n, 'TRIAL->EXPIRED': n, ...}
    """
    today = today or date.today()
    summary = {"checked": 0, "changed": 0}

    subscriptions = Subscription.objects.select_related("tenant", "plan").exclude(
        status="SUSPENDED"
    )
    for subscription in subscriptions.iterator():
        summary["checked"] += 1
        new_status = effective_status(subscription, today)
        if new_status != subscription.status:
            transition = f"{subscription.status}->{new_status}"
            summary[transition] = summary.get(transition, 0) + 1
            summary["changed"] += 1
            logger.info("Subscription %s: %s", subscription.id, transition)
            subscription.status = new_status
            subscription.save(update_fields=["status"])
        try:
            _send_due_emails(subscription, today)
        except Exception:
            logger.exception(
                "Billing emails failed for subscription %s", subscription.id
            )

    return summary


# ---------------------------------------------------------------------------
# Plan price changes
# ---------------------------------------------------------------------------


def sync_plan_price(plan_id, old_price=None):
    """
    After a plan's price changed: update every affected subscriber's
    recurring charge at their gateway (from their next charge), and email
    the tenants on (or switching to) that plan.

    Affected: subscribers on the plan or switching to it, plus, when it's
    the extra-shop plan (Starter), everyone paying for extra shops.

    Returns {'updated': n, 'failed': [subscription ids], 'emailed': n}.
    """
    from django.db.models import Q

    from .payment_gateway import (
        PaymentGatewayError,
        has_active_recurring_billing,
        sync_recurring_charge,
    )
    from .pricing import (
        active_shop_count,
        extra_shop_plan,
        extra_shops,
        next_period_plan,
    )

    plan = SubscriptionPlan.objects.get(id=plan_id)
    result = {"updated": 0, "failed": [], "emailed": 0}

    # The Stripe Price saved on the plan is for the old amount; the next
    # Stripe call creates one for the new amount.
    if plan.stripe_price_id:
        plan.stripe_price_id = ""
        plan.save(update_fields=["stripe_price_id"])

    live = Subscription.objects.select_related("tenant", "plan", "pending_plan").filter(
        status__in=("TRIAL", "ACTIVE", "PAST_DUE")
    )
    is_extra_shop_plan = extra_shop_plan() == plan
    if not is_extra_shop_plan:
        live = live.filter(Q(plan=plan) | Q(pending_plan=plan))

    for subscription in live:
        on_plan = plan in (subscription.plan, subscription.pending_plan)
        pays_extras = is_extra_shop_plan and extra_shops(
            next_period_plan(subscription), active_shop_count(subscription.tenant)
        )
        if not (on_plan or pays_extras):
            continue

        if has_active_recurring_billing(subscription):
            try:
                sync_recurring_charge(subscription)
                result["updated"] += 1
            except PaymentGatewayError:
                logger.exception(
                    "Could not move subscription %s to the new %s price",
                    subscription.id,
                    plan.slug,
                )
                result["failed"].append(subscription.id)

        was = f" from {plan.currency} {old_price:,.2f}" if old_price is not None else ""
        when = (
            "when your trial ends"
            if subscription.status == "TRIAL"
            else f"from your next payment after {subscription.end_date:%d %B %Y}"
        )
        if on_plan:
            subject = f"Your BlueOlive {plan.name} plan price is changing"
            body = (
                f"The price of the {plan.name} plan changes{was} to {_money(plan)} per period, "
                f"{when}. You don't need to do anything."
            )
        else:
            subject = "The price of extra shops on BlueOlive is changing"
            body = (
                f"Each shop beyond your plan's included shops is billed at the {plan.name} "
                f"price, which changes{was} to {_money(plan)} per period, {when}. "
                "You don't need to do anything."
            )
        if _email(
            subscription,
            f"price_change_{plan.slug}_{plan.price}",
            date.today(),
            subject,
            body,
        ):
            result["emailed"] += 1

    if result["failed"]:
        logger.error(
            "Plan %s price sync: %s subscription(s) still on the old price at their gateway: %s",
            plan.slug,
            len(result["failed"]),
            result["failed"],
        )
    return result
