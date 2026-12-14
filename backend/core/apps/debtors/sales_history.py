"""
Account Sales History: the item lines sold to one debtor over a date range.

Each row is one item line, labelled with the ledger transaction it belongs to
(Invoice, Cash Sale, Credit Note, ...), that transaction's number, the stock
code and its sales department. The lines come from three places:

* POS invoices (``Invoice``/``InvoiceLine``), posted to the ledger as ``IN``.
* POS credit notes credited to the account (``CreditNote``/``CreditNoteLine``),
  posted as ``CN``. These rows are negative, so they net off the totals.
* Legacy stock movements imported from stran with a DNO (``StockTransaction``
  with ``debtor`` set). Their TRANO matches the debtor ledger's DTRANO, which
  gives the transaction type (``IN``, ``CS``, ...).

POS postings never set ``StockTransaction.debtor``, so a sale is never
counted twice across these sources.
"""

from decimal import Decimal

from apps.pos.models import CreditNoteLine, InvoiceLine
from apps.stock_control.models import StockItem, StockTransaction

from .models import DebtorTransaction

TYPE_LABELS = dict(DebtorTransaction.TRANSACTION_TYPE_CHOICES)

ZERO = Decimal("0")


def _num(value):
    return float(value or 0)


def _norm_trano(value):
    """'000123' and 123 must match: compare transaction numbers without leading zeros."""
    text = str(value or "").strip()
    return text.lstrip("0") or text


def _row(
    *,
    row_id,
    date,
    transaction_type,
    transaction_number,
    reference,
    stock_code,
    description,
    department,
    quantity,
    cost_price,
    selling_price,
    line_total,
):
    quantity = Decimal(quantity or 0)
    cost_total = quantity * Decimal(cost_price or 0)
    line_total = Decimal(line_total or 0)
    return {
        "id": row_id,
        "date": date.isoformat() if date else None,
        "transaction_type": transaction_type,
        "transaction_type_display": TYPE_LABELS.get(transaction_type, transaction_type),
        "transaction_number": transaction_number or "",
        "reference": reference or "",
        "stock_code": stock_code or "",
        "description": description or "",
        "department_number": department.number if department else None,
        "department_name": department.name if department else "",
        "quantity": _num(quantity),
        "cost_price": _num(cost_price),
        "selling_price": _num(selling_price),
        "line_total": _num(line_total),
        "gross_profit": _num(line_total - cost_total),
    }


def account_sales_history(debtor, start_date=None, end_date=None):
    """Return the debtor's sales lines, oldest first."""

    def in_range(qs, field):
        if start_date:
            qs = qs.filter(**{f"{field}__gte": start_date})
        if end_date:
            qs = qs.filter(**{f"{field}__lte": end_date})
        return qs

    # Ledger numbers for POS documents (Invoice.post()/credit note posting
    # store the document number as source_reference) and for legacy TRANOs.
    ledger = in_range(
        DebtorTransaction.objects.filter(debtor=debtor), "transaction_date"
    )
    by_source = {}
    by_trano = {}
    for trans_no, trans_type, source_ref in ledger.values_list(
        "transaction_number", "transaction_type", "source_reference"
    ):
        if source_ref:
            by_source[source_ref] = trans_no
        by_trano[_norm_trano(trans_no)] = trans_type

    invoice_lines = list(
        in_range(
            InvoiceLine.objects.filter(invoice__debtor=debtor, invoice__is_posted=True)
            .exclude(invoice__status__in=["CANCELLED", "VOID"])
            .select_related("invoice"),
            "invoice__invoice_date",
        )
    )
    credit_lines = list(
        in_range(
            CreditNoteLine.objects.filter(
                credit_note__debtor_account=str(debtor.dno),
                credit_note__refund_type="ACCOUNT",
                credit_note__is_posted=True,
                credit_note__is_cancelled=False,
            ).select_related("credit_note"),
            "credit_note__credit_date",
        )
    )

    codes = {ln.stock_code for ln in invoice_lines + credit_lines if ln.stock_code}
    items = {
        item.stock_code: item
        for item in StockItem.objects.filter(stock_code__in=codes).select_related(
            "department"
        )
    }

    rows = []

    for ln in invoice_lines:
        inv = ln.invoice
        item = items.get(ln.stock_code)
        rows.append(
            _row(
                row_id=f"IN-{ln.pk}",
                date=inv.invoice_date,
                transaction_type="IN",
                transaction_number=by_source.get(inv.invoice_number, ""),
                reference=inv.invoice_number,
                stock_code=ln.stock_code,
                description=ln.description,
                department=item.department if item else None,
                quantity=ln.quantity,
                cost_price=ln.cost_price,
                selling_price=ln.unit_price,
                line_total=ln.line_total,
            )
        )

    for ln in credit_lines:
        cn = ln.credit_note
        item = items.get(ln.stock_code)
        cost = (item.average_cost or item.cost_price) if item else ZERO
        rows.append(
            _row(
                row_id=f"CN-{ln.pk}",
                date=cn.credit_date,
                transaction_type="CN",
                transaction_number=by_source.get(cn.credit_number, ""),
                reference=cn.credit_number,
                stock_code=ln.stock_code,
                description=ln.description,
                department=item.department if item else None,
                quantity=-ln.quantity,
                cost_price=cost,
                selling_price=ln.unit_price,
                # CreditNoteLine.line_total is VAT-inclusive; report excl. VAT
                # like the invoice lines.
                line_total=-((ln.line_total or ZERO) - (ln.vat_amount or ZERO)),
            )
        )

    legacy = in_range(
        StockTransaction.objects.filter(
            debtor=debtor, transaction_type__in=["SALE", "SALE_RETURN"]
        ).select_related("stock_item", "department", "stock_item__department"),
        "transaction_date",
    )
    for st in legacy:
        is_return = st.transaction_type == "SALE_RETURN"
        sign = Decimal("-1") if is_return else Decimal("1")
        qty = (st.quantity_in if is_return else st.quantity_out) or ZERO
        value = st.value or ZERO
        trans_type = by_trano.get(_norm_trano(st.transaction_number)) or (
            "CN" if is_return else "IN"
        )
        rows.append(
            _row(
                row_id=f"ST-{st.pk}",
                date=st.transaction_date,
                transaction_type=trans_type,
                transaction_number=(
                    str(st.transaction_number)
                    if st.transaction_number is not None
                    else ""
                ),
                reference=st.comments or "",
                stock_code=st.stock_item.stock_code,
                description=st.stock_item.description,
                department=st.department or st.stock_item.department,
                quantity=sign * qty,
                cost_price=st.unit_cost,
                selling_price=(value / qty) if qty else st.unit_price,
                line_total=sign * value,
            )
        )

    rows.sort(key=lambda r: (r["date"] or "", r["transaction_number"], r["id"]))
    return rows
