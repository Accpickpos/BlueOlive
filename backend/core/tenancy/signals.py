# tenancy/signals.py
"""
Signal handlers for automatic tenant database and shop schema setup.
"""

import logging
from contextlib import contextmanager
from contextvars import ContextVar

from django.db import transaction
from django.db.models.signals import post_save, pre_delete, pre_save
from django.dispatch import receiver
from tenancy.models import Shop, SubscriptionPlan, Tenant
from tenancy.shop_manager import delete_shop_schema

logger = logging.getLogger(__name__)

_setup_inline = ContextVar("tenancy_setup_inline", default=False)


@contextmanager
def setup_inline():
    """
    Don't queue the background setup tasks for tenants/shops created inside
    this block: the caller sets them up itself, in-process. Without this, a
    command that provisions synchronously races the Celery task doing the
    same CREATE DATABASE / migrations (and, with the in-memory dev broker,
    the task never runs, so setup_status stays 'pending').
    """
    token = _setup_inline.set(True)
    try:
        yield
    finally:
        _setup_inline.reset(token)


@receiver(post_save, sender=Tenant)
def setup_tenant_database(sender, instance, created, **kwargs):
    """
    Queue async physical database creation + core migrations when a new
    tenant is created. Runs via Celery (see
    tenancy.tasks.setup_tenant_database_async) so the request that created
    the tenant isn't blocked on CREATE DATABASE + migrations.
    Callers should poll Tenant.setup_status ('pending' -> 'db_ready'/'ready'/
    'failed') before relying on the tenant's database.
    """
    if not created or _setup_inline.get():
        return

    tenant = instance
    logger.info(f"🚀 Queuing database setup for new tenant: {tenant.name}")

    from tenancy.tasks import setup_tenant_database_async

    transaction.on_commit(lambda: setup_tenant_database_async.delay(tenant.pk))


@receiver(post_save, sender=Shop)
def setup_shop_schema(sender, instance, created, **kwargs):
    """
    Queue async shop schema creation and migration when a new shop is created.
    Runs via Celery (see tenancy.tasks.setup_shop_schema_async) so the request
    that created the shop isn't blocked on schema creation + app migrations.
    Callers should poll Shop.setup_status ('pending' -> 'ready'/'failed') via
    the check_setup_status endpoint before relying on the shop's schema.
    """
    if not created or _setup_inline.get():
        return

    shop = instance
    logger.info(f"🚀 Queuing schema setup for shop: {shop.name} ({shop.schema_name})")

    from tenancy.tasks import setup_shop_schema_async

    transaction.on_commit(lambda: setup_shop_schema_async.delay(shop.pk))


@receiver(pre_delete, sender=Shop)
def cleanup_shop_schema(sender, instance, **kwargs):
    """
    Optionally delete the schema when a shop is deleted.

    SECURITY NOTE: This is commented out by default to prevent accidental data loss.
    Uncomment only if you want automatic schema deletion.
    """
    shop = instance
    shop.tenant

    logger.warning(f"⚠️  Shop being deleted: {shop.name} ({shop.schema_name})")

    # UNCOMMENT BELOW TO ENABLE AUTOMATIC SCHEMA DELETION
    # WARNING: This will permanently delete ALL shop data!

    # try:
    #     delete_shop_schema(tenant, shop.schema_name, cascade=True)
    #     logger.info(f"✓ Schema deleted for shop: {shop.name}")
    # except Exception as e:
    #     logger.error(f"Failed to delete schema for shop {shop.name}: {str(e)}")
    #     # Don't raise - allow shop deletion to proceed

    logger.info(f"Schema '{shop.schema_name}' preserved (automatic deletion disabled)")


# ---------------------------------------------------------------------------
# Subscription plan price changes
# ---------------------------------------------------------------------------


@receiver(pre_save, sender=SubscriptionPlan)
def remember_old_plan_price(sender, instance, **kwargs):
    instance._old_price = None
    if instance.pk:
        instance._old_price = (
            SubscriptionPlan.objects.filter(pk=instance.pk)
            .values_list("price", flat=True)
            .first()
        )


@receiver(post_save, sender=SubscriptionPlan)
def sync_changed_plan_price(sender, instance, created, **kwargs):
    """
    A plan's price changed: once saved, move its subscribers' recurring
    billing (PayFast/Stripe) to the new price and email them
    (tenancy.subscription_lifecycle.sync_plan_price).
    """
    old_price = getattr(instance, "_old_price", None)
    if created or old_price is None or old_price == instance.price:
        return
    from tenancy.tasks import sync_plan_price_task

    plan_id = instance.pk
    transaction.on_commit(lambda: sync_plan_price_task.delay(plan_id, str(old_price)))
    logger.info(
        "Plan %s price %s -> %s: queued subscriber sync",
        instance.slug,
        old_price,
        instance.price,
    )
