"""
RFC (Return For Credit) controls — manual "RFC Controls":

  1. Send stock to supplier      → RFCWriteSerializer (status PE; stock leaves on line save)
  2. Update supplier returns:
       a. Credit granted          → record_rfc_credit()       (supplier credit note, no stock move)
       b. Stock replaced          → record_rfc_replacement()  (replacement stock comes back in)
  3. View RFC status              → rfc_status_report()       (per stock item or per supplier)
  4. Value of stock on RFC        → rfc_value_report()        (current or a month, by department)
"""

from collections import OrderedDict
from datetime import date
from decimal import Decimal

from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from .models import (
    RFC,
    CreditorCreditNote,
    CreditorCreditNoteLineItem,
    RFCLineItem,
)

TWO = Decimal("0.01")


def _d(value, field):
    try:
        return Decimal(str(value))
    except Exception:
        raise ValidationError({field: f"Invalid number: {value!r}"})


def _locked_lines(creditor, line_ids):
    lines = {
        line.id: line
        for line in RFCLineItem.objects.select_for_update()
        .select_related("rfc", "stock_item")
        .filter(id__in=line_ids)
    }
    for line_id in line_ids:
        line = lines.get(line_id)
        if not line:
            raise ValidationError({"lines": f"RFC line {line_id} not found."})
        if line.rfc.creditor_id != creditor.id:
            raise ValidationError(
                {"lines": f"RFC line {line_id} belongs to a different supplier."}
            )
        if line.rfc.status != "PE":
            raise ValidationError(
                {"lines": f"RFC {line.rfc.rfc_number} is no longer pending."}
            )
    return lines


def _check_qty(line, qty):
    if qty <= 0:
        raise ValidationError({"lines": "Quantities must be greater than zero."})
    if qty > line.quantity_outstanding:
        raise ValidationError(
            {
                "lines": (
                    f"{line.stock_item.stock_code}: only {line.quantity_outstanding} "
                    f"still outstanding on RFC {line.rfc.rfc_number}."
                )
            }
        )


def record_rfc_credit(**kwargs):
    """See _record_rfc_credit. Runs on the supplier's own (tenant) DB alias —
    a bare transaction.atomic() would only open a transaction on "default"
    and select_for_update() would fail there (see debtors/services.py)."""
    alias = kwargs["creditor"]._state.db or "default"
    with transaction.atomic(using=alias):
        return _record_rfc_credit(**kwargs)


def _record_rfc_credit(
    *,
    creditor,
    credit_date,
    document_number,
    lines,
    inclusive_exclusive="EXC",
    additional_reference="",
    user="",
):
    """
    Credit Granted: the supplier issued a credit note for RFC stock.
    Creates a CreditorCreditNote (reduces the supplier balance) whose lines
    are linked to the RFC lines, so the credit-note signal does NOT move
    stock a second time. `lines`: [{rfc_line, quantity, unit_cost (excl), tax_code}].
    """
    if not lines:
        raise ValidationError({"lines": "Select at least one RFC item."})
    from apps.settings.models import TaxCode

    line_ids = [int(item["rfc_line"]) for item in lines]
    rfc_lines = _locked_lines(creditor, line_ids)

    cn = CreditorCreditNote.objects.create(
        creditor=creditor,
        transaction_date=credit_date,
        supplier_credit_note_number=document_number,
        inclusive_exclusive=inclusive_exclusive,
        additional_reference=additional_reference,
        transaction_reference=document_number[:20],
        created_by_user=user[:20] if user else "",
    )
    touched = set()
    for n, item in enumerate(lines, start=1):
        rfc_line = rfc_lines[int(item["rfc_line"])]
        qty = _d(item.get("quantity"), "quantity")
        _check_qty(rfc_line, qty)
        unit_cost = _d(item.get("unit_cost", rfc_line.unit_cost), "unit_cost").quantize(
            TWO
        )
        tax_code = TaxCode.objects.get(pk=item.get("tax_code") or rfc_line.tax_code_id)

        CreditorCreditNoteLineItem.objects.create(
            credit_note=cn,
            line_number=n,
            stock_item=rfc_line.stock_item,
            rfc_line=rfc_line,
            quantity_returned=qty,
            unit_cost=unit_cost,
            tax_code=tax_code,
        )
        rfc_line.quantity_credited = (rfc_line.quantity_credited or 0) + qty
        rfc_line.save(update_fields=["quantity_credited"])
        touched.add(rfc_line.rfc)

    for rfc in touched:
        rfc.refresh_status(resolved_on=credit_date)
    cn.refresh_from_db()
    return cn


def record_rfc_replacement(**kwargs):
    """See _record_rfc_replacement (same tenant-alias transaction as above)."""
    alias = kwargs["creditor"]._state.db or "default"
    with transaction.atomic(using=alias):
        return _record_rfc_replacement(**kwargs)


def _record_rfc_replacement(*, creditor, replacement_date, document_number, lines):
    """
    Stock Replaced: the supplier sent replacement stock for RFC items.
    Brings the quantity back into normal stock. `lines`: [{rfc_line, quantity}].
    """
    if not lines:
        raise ValidationError({"lines": "Select at least one RFC item."})
    from apps.stock_control.models import StockTransaction
    from apps.stock_control.services import StockTransactionService

    line_ids = [int(item["rfc_line"]) for item in lines]
    rfc_lines = _locked_lines(creditor, line_ids)

    touched = set()
    for item in lines:
        rfc_line = rfc_lines[int(item["rfc_line"])]
        qty = _d(item.get("quantity"), "quantity")
        _check_qty(rfc_line, qty)

        StockTransaction.objects.create(
            transaction_type="RFC_OUT",
            stock_item=rfc_line.stock_item,
            quantity_in=qty,
            unit_cost=rfc_line.unit_cost,
            supplier=creditor,
            transaction_date=replacement_date,
            comments=f"RFC {rfc_line.rfc.rfc_number} RE {document_number}"[:30],
        )
        StockTransactionService.adjust_quantity_on_hand(rfc_line.stock_item, qty)

        rfc_line.quantity_replaced = (rfc_line.quantity_replaced or 0) + qty
        rfc_line.replacement_reference = document_number[:20]
        rfc_line.replacement_date = replacement_date
        rfc_line.save(
            update_fields=[
                "quantity_replaced",
                "replacement_reference",
                "replacement_date",
            ]
        )
        touched.add(rfc_line.rfc)

    for rfc in touched:
        rfc.refresh_status(resolved_on=replacement_date)
    return [rfc_lines[i] for i in line_ids]


# ----------------------------------------------------------------------------
# Reports
# ----------------------------------------------------------------------------


def line_row(line):
    rfc = line.rfc
    item = line.stock_item
    outstanding = line.quantity_outstanding
    return {
        "rfc_line": line.id,
        "rfc_id": rfc.id,
        "rfc_number": rfc.rfc_number,
        "status": rfc.status,
        "status_display": rfc.get_status_display(),
        "creditor": rfc.creditor_id,
        "supplier_number": rfc.creditor.supplier_number,
        "supplier_name": rfc.creditor.name,
        "date_sent": rfc.date_sent or rfc.return_date,
        "date_returned": rfc.date_returned,
        "stock_code": item.stock_code,
        "description": item.description,
        "department": item.department_id,
        "department_name": getattr(item.department, "name", ""),
        "quantity_returned": line.quantity_returned,
        "quantity_credited": line.quantity_credited or Decimal("0"),
        "quantity_replaced": line.quantity_replaced or Decimal("0"),
        "quantity_outstanding": outstanding,
        "unit_cost": line.unit_cost,
        "tax_code": line.tax_code_id,
        "tax_rate": line.tax_code.rate,
        "value_returned": line.line_value_exclusive,
        "value_outstanding": (outstanding * line.unit_cost).quantize(TWO),
        "reason": line.reason,
        "purchase_date": line.original_transaction_date,
        "supplier_reference": line.supplier_reference_number,
        "replacement_reference": line.replacement_reference,
    }


def _base_lines():
    return RFCLineItem.objects.select_related(
        "rfc", "rfc__creditor", "stock_item", "stock_item__department", "tax_code"
    ).order_by("rfc__date_sent", "rfc__rfc_number", "line_number")


def outstanding_lines(creditor_id):
    """Pending RFC lines for a supplier that still have quantity with the supplier."""
    rows = [
        line_row(line)
        for line in _base_lines().filter(rfc__creditor_id=creditor_id, rfc__status="PE")
    ]
    return [r for r in rows if r["quantity_outstanding"] > 0]


def rfc_status_report(*, stock_code=None, creditor_id=None):
    qs = _base_lines()
    if stock_code:
        qs = qs.filter(stock_item__stock_code=stock_code)
    if creditor_id:
        qs = qs.filter(rfc__creditor_id=creditor_id)
    rows = [line_row(line) for line in qs]
    return {
        "rows": rows,
        "totals": {
            "quantity_returned": sum(
                (r["quantity_returned"] for r in rows), Decimal("0")
            ),
            "quantity_outstanding": sum(
                (r["quantity_outstanding"] for r in rows), Decimal("0")
            ),
            "value_outstanding": sum(
                (r["value_outstanding"] for r in rows), Decimal("0")
            ),
        },
    }


def rfc_value_report(*, period="current", department_id=None):
    """
    Value of stock on RFC, grouped by department.
      period="current"  → everything still with suppliers right now (outstanding qty × cost)
      period="YYYY-MM"  → stock sent for credit in that month (qty/value sent, plus what is
                          still outstanding from it)
    """
    qs = _base_lines()
    if department_id:
        qs = qs.filter(stock_item__department_id=department_id)

    if period and period != "current":
        try:
            year, month = (int(x) for x in period.split("-"))
            start = date(year, month, 1)
        except (ValueError, TypeError):
            raise ValidationError({"period": "Use 'current' or YYYY-MM."})
        end = date(year + (month == 12), month % 12 + 1, 1)
        qs = qs.filter(rfc__date_sent__gte=start, rfc__date_sent__lt=end)
        rows = [line_row(line) for line in qs]
    else:
        rows = [
            r
            for r in (line_row(line) for line in qs.filter(rfc__status="PE"))
            if r["quantity_outstanding"] > 0
        ]

    groups = OrderedDict()
    for r in sorted(rows, key=lambda r: (r["department_name"] or "", r["stock_code"])):
        key = r["department"]
        g = groups.setdefault(
            key,
            {
                "department": key,
                "department_name": r["department_name"] or "No department",
                "rows": [],
                "quantity_returned": Decimal("0"),
                "value_returned": Decimal("0"),
                "quantity_outstanding": Decimal("0"),
                "value_outstanding": Decimal("0"),
            },
        )
        g["rows"].append(r)
        g["quantity_returned"] += r["quantity_returned"]
        g["value_returned"] += r["value_returned"]
        g["quantity_outstanding"] += r["quantity_outstanding"]
        g["value_outstanding"] += r["value_outstanding"]

    departments = list(groups.values())
    return {
        "period": period or "current",
        "generated_at": timezone.now(),
        "departments": departments,
        "totals": {
            "quantity_returned": sum(
                (g["quantity_returned"] for g in departments), Decimal("0")
            ),
            "value_returned": sum(
                (g["value_returned"] for g in departments), Decimal("0")
            ),
            "quantity_outstanding": sum(
                (g["quantity_outstanding"] for g in departments), Decimal("0")
            ),
            "value_outstanding": sum(
                (g["value_outstanding"] for g in departments), Decimal("0")
            ),
        },
    }


__all__ = [
    "RFC",
    "outstanding_lines",
    "record_rfc_credit",
    "record_rfc_replacement",
    "rfc_status_report",
    "rfc_value_report",
]
