"""
Catalogue of outbound webhook event types and their payload builders.

To add an event: add it to EVENT_TYPES, build its `data` dict with a helper
here, and call services.dispatch_event() from wherever the change happens
(usually a signal - see signals.py).
"""

STOCK_ITEM_CREATED = "stock_item.created"
STOCK_ITEM_UPDATED = "stock_item.updated"
STOCK_ITEM_DELETED = "stock_item.deleted"
WEBHOOK_PING = "webhook.ping"

EVENT_TYPES = {
    STOCK_ITEM_CREATED: "A new stock item was added",
    STOCK_ITEM_UPDATED: (
        "A stock item's quantity, price, description, barcode or active "
        "status changed"
    ),
    STOCK_ITEM_DELETED: "A stock item was deleted",
    WEBHOOK_PING: "Test event sent from the 'Send test' button",
}

# Events a user can subscribe to (ping is always sent on request).
SUBSCRIBABLE_EVENTS = [e for e in EVENT_TYPES if e != WEBHOOK_PING]

# StockItem fields whose change raises stock_item.updated. Saves that touch
# only other fields (markups, last-sale dates, etc.) stay quiet so receivers
# aren't flooded with no-op updates.
STOCK_ITEM_TRACKED_FIELDS = (
    "description",
    "barcode",
    "is_active",
    "quantity_on_hand",
    "quantity_allocated",
    "quantity_sale_order",
    "selling_price_1",
    "selling_price_2",
    "selling_price_3",
)


def _dec(value):
    return None if value is None else str(value)


def stock_item_snapshot(item):
    """Tracked-field values as plain comparable data (used for diffing)."""
    return {f: getattr(item, f, None) for f in STOCK_ITEM_TRACKED_FIELDS}


def stock_item_data(item, changed_fields=None):
    qoh = item.quantity_on_hand or 0
    allocated = item.quantity_allocated or 0
    sale_order = item.quantity_sale_order or 0
    data = {
        "stock_code": item.stock_code,
        "description": item.description,
        "barcode": item.barcode or "",
        "supplier_code": getattr(item, "supplier_code", "") or "",
        "department": getattr(item, "department_id", None),
        "is_active": item.is_active,
        "quantity_on_hand": _dec(qoh),
        "quantity_allocated": _dec(allocated),
        "quantity_sale_order": _dec(sale_order),
        "quantity_available": _dec(max(qoh - allocated - sale_order, 0)),
        "selling_price_1": _dec(item.selling_price_1),
        "selling_price_2": _dec(item.selling_price_2),
        "selling_price_3": _dec(item.selling_price_3),
    }
    if changed_fields is not None:
        data["changed_fields"] = sorted(changed_fields)
    return data
