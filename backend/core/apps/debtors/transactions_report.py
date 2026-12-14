"""
Debtors Reports > Transactions: debtor ledger transactions for a date range,
grouped by kind, detailed (each transaction) or totals (per kind).

Kinds map onto ledger types, with two that need more than the type:

* Laybye sales are invoices converted from a laybye (Invoice.laybye_number);
  every other invoice is an ordinary invoice.
* Settle discount is the settlement discount given on a receipt, listed as
  its own line next to the receipt.

Drafts and voided transactions are left out. Amounts are shown as positive
values: the kind says whether it is a debit or a credit.
"""

from decimal import Decimal

from .models import DebtorTransaction

ZERO = Decimal("0.00")

# (key, label, ledger types), in report order.
KINDS = [
    ("invoices", "Invoices", ["IN"]),
    ("credit_notes", "Credit Notes", ["CN"]),
    ("cash_sales", "Cash Sales", ["CS"]),
    ("cash_returns", "Cash Returns", ["CR"]),
    ("receipts", "Receipts", ["RCP", "PM"]),
    ("settle_discount", "Settle Discount", ["RCP", "PM"]),
    ("interest", "Interest Charges", ["INT"]),
    ("debit_journals", "Debit Journals", ["JD"]),
    ("credit_journals", "Credit Journals", ["JC"]),
    ("laybye_sales", "Laybye Sales", ["IN"]),
    ("refunds", "Refunds", ["RF"]),
]
KIND_KEYS = [k for k, _, _ in KINDS]
LABELS = {k: label for k, label, _ in KINDS}


def _abs(value):
    return abs(Decimal(value or 0))


def transactions_report(debtors, start, end, kinds=None, mode="detailed"):
    """
    debtors: Debtor queryset already scoped to the user. kinds: KIND_KEYS
    to include (None/empty = all). mode: "detailed" or "totals".
    """
    from apps.pos.models import Invoice

    kinds = [k for k in KIND_KEYS if not kinds or k in kinds]
    if mode not in ("detailed", "totals"):
        raise ValueError("mode must be 'detailed' or 'totals'")

    types = {t for key, _, ts in KINDS if key in kinds for t in ts}
    txns = list(
        DebtorTransaction.objects.filter(
            debtor__in=debtors,
            transaction_type__in=types,
            transaction_date__gte=start,
            transaction_date__lte=end,
        )
        .exclude(status__in=["draft", "void"])
        .select_related("debtor")
        .order_by("transaction_date", "transaction_time", "transaction_number", "id")
    )

    laybye_invoices = set()
    if "invoices" in kinds or "laybye_sales" in kinds:
        refs = {
            t.source_reference
            for t in txns
            if t.transaction_type == "IN" and t.source_reference
        }
        laybye_invoices = set(
            Invoice.objects.filter(invoice_number__in=refs)
            .exclude(laybye_number="")
            .values_list("invoice_number", flat=True)
        )

    grouped = {k: [] for k in kinds}

    def add(kind, t, excl, vat, total):
        if kind not in grouped:
            return
        grouped[kind].append(
            {
                "date": t.transaction_date,
                "time": (
                    t.transaction_time.strftime("%H:%M") if t.transaction_time else ""
                ),
                "number": t.transaction_number,
                "dno": t.debtor.dno,
                "name": t.debtor.dname,
                "reference": t.source_reference
                or t.customer_reference
                or t.order_number
                or "",
                "excl": excl,
                "vat": vat,
                "total": total,
            }
        )

    for t in txns:
        excl, vat, total = _abs(t.subtotal), _abs(t.vat_amount), _abs(t.total_amount)
        tt = t.transaction_type
        if tt == "IN":
            add(
                "laybye_sales" if t.source_reference in laybye_invoices else "invoices",
                t,
                excl,
                vat,
                total,
            )
        elif tt in ("RCP", "PM"):
            add("receipts", t, excl, vat, total)
            discount = _abs(t.settlement_discount)
            if discount:
                add("settle_discount", t, discount, ZERO, discount)
        else:
            kind = next(k for k, _, ts in KINDS if tt in ts)
            add(kind, t, excl, vat, total)

    sections = []
    for key in kinds:
        rows = grouped[key]
        totals = {f: sum((r[f] for r in rows), ZERO) for f in ("excl", "vat", "total")}
        sections.append(
            {
                "kind": key,
                "label": LABELS[key],
                "count": len(rows),
                "totals": totals,
                "rows": rows if mode == "detailed" else [],
            }
        )
    return {
        "start_date": start,
        "end_date": end,
        "mode": mode,
        "kinds": kinds,
        "sections": sections,
        "count": sum(s["count"] for s in sections),
    }
