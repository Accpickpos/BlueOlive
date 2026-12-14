"""
Turn StockItem changes into outbound webhook events.

StockItem's quantity is changed from many places (POS sales/returns, GRNs,
stock transactions, stock takes, gas rentals) and they all go through
.save(), so model signals are the one place that sees every change.
QuerySet.update() bypasses signals and is not reported.

Two rules keep this from ever hurting the transaction that changed stock:
- the diff uses a snapshot taken at load time (post_init), so no extra
  queries run inside the caller's transaction;
- all webhook work happens in transaction.on_commit, after the change is
  safely committed, and any error there is logged and swallowed.
"""

import logging
from decimal import Decimal, InvalidOperation

from apps.stock_control.models import StockItem
from django.db import transaction
from django.db.models.signals import post_delete, post_init, post_save
from django.dispatch import receiver

from . import events, services

logger = logging.getLogger(__name__)

_DEFERRED = object()
_DECIMAL_FIELDS = {
    f
    for f in events.STOCK_ITEM_TRACKED_FIELDS
    if f.startswith("quantity_") or f.startswith("selling_price_")
}


def _normalise(field, value):
    if field in _DECIMAL_FIELDS and value is not None:
        try:
            return Decimal(str(value))
        except (InvalidOperation, ValueError):
            return value
    return value


def _snapshot(instance):
    deferred = instance.get_deferred_fields()
    return {
        f: (_DEFERRED if f in deferred else _normalise(f, getattr(instance, f, None)))
        for f in events.STOCK_ITEM_TRACKED_FIELDS
    }


def _changed_fields(instance, update_fields):
    before = getattr(instance, "_webhook_snapshot", None) or {}
    after = _snapshot(instance)
    changed = []
    for field in events.STOCK_ITEM_TRACKED_FIELDS:
        old = before.get(field, _DEFERRED)
        if old is _DEFERRED:
            # Not loaded, so we can't diff it; trust an explicit update_fields.
            if update_fields and field in update_fields:
                changed.append(field)
        elif after[field] is not _DEFERRED and old != after[field]:
            changed.append(field)
    instance._webhook_snapshot = after
    return changed


def _dispatch_after_commit(event_type, data, using):
    tenant, shop_schema = services.current_context()

    def _run():
        try:
            services.dispatch_event(
                event_type, data, using=using, tenant=tenant, shop_schema=shop_schema
            )
        except Exception:
            logger.exception("Webhook dispatch failed for %s", event_type)

    transaction.on_commit(_run, using=using)


@receiver(post_init, sender=StockItem)
def snapshot_stock_item(sender, instance, **kwargs):
    instance._webhook_snapshot = _snapshot(instance)


@receiver(post_save, sender=StockItem)
def stock_item_saved(sender, instance, created, raw=False, using=None, **kwargs):
    if raw:  # loaddata / fixtures
        return
    using = using or instance._state.db or "default"
    if created:
        instance._webhook_snapshot = _snapshot(instance)
        _dispatch_after_commit(
            events.STOCK_ITEM_CREATED, events.stock_item_data(instance), using
        )
        return

    changed = _changed_fields(instance, kwargs.get("update_fields"))
    if not changed:
        return
    _dispatch_after_commit(
        events.STOCK_ITEM_UPDATED,
        events.stock_item_data(instance, changed_fields=changed),
        using,
    )


@receiver(post_delete, sender=StockItem)
def stock_item_deleted(sender, instance, using=None, **kwargs):
    using = using or instance._state.db or "default"
    _dispatch_after_commit(
        events.STOCK_ITEM_DELETED,
        {"stock_code": instance.stock_code, "description": instance.description},
        using,
    )
