"""
Debtors Reports > Department Analysis: sales by sales department.

Sales lines come from two places so cash and account sales can be told apart:

* Account: posted POS invoices (``InvoiceLine``; invoices post no stock
  movement), legacy stock movements imported with a debtor (``stran`` DNO),
  and POS credit notes refunded to an account.
* Cash: every other SALE / SALE_RETURN stock movement - POS cash sales, cash
  returns, cash refunds and their cancellations, plus legacy cash sales.

Each line also carries the user who processed it (the salesman, as in the
Stock Control salesman enquiry) and the stock item's supplier.

Values are excluding VAT. VAT on a stock movement isn't stored, so it is
worked out from the line's (else the item's) tax code rate; invoice lines
carry their own VAT.
"""

import calendar
from collections import defaultdict
from datetime import date
from decimal import Decimal

from django.utils import timezone

ZERO = Decimal("0")
SALE_TYPES = ("SALE", "SALE_RETURN")


def _d(value):
    return Decimal(value or 0)


def _pct(part, whole):
    return round(float(part / whole) * 100, 2) if whole else 0.0


def _gp(value, cost):
    return value - cost, _pct(value - cost, value)


def _dept_key(dept):
    return (dept.number, dept.name, dept.id) if dept else (None, "Unassigned", None)


def sales_lines(start, end, debtor_id=None):
    """
    Every sales line dated start..end (inclusive), as dicts. debtor_id:
    only that account's lines.
    """
    from apps.pos.models import CreditNote, InvoiceLine
    from apps.stock_control.models import StockItem, StockTransaction

    from .models import Debtor

    lines = []

    # --- Account: POS invoices -------------------------------------------
    inv_qs = (
        InvoiceLine.objects.filter(
            invoice__is_posted=True,
            invoice__invoice_date__gte=start,
            invoice__invoice_date__lte=end,
        )
        .exclude(invoice__status__in=["CANCELLED", "VOID"])
        .select_related("invoice", "invoice__debtor")
    )
    if debtor_id:
        inv_qs = inv_qs.filter(invoice__debtor_id=debtor_id)
    inv_lines = list(inv_qs)
    items = {
        i.stock_code: i
        for i in StockItem.objects.filter(
            stock_code__in={ln.stock_code for ln in inv_lines if ln.stock_code}
        ).select_related("department")
    }
    for ln in inv_lines:
        inv = ln.invoice
        item = items.get(ln.stock_code)
        qty = _d(ln.quantity)
        cost = _d(ln.line_cost) or qty * _d(ln.cost_price)
        created = getattr(inv, "created_at", None)
        lines.append(
            {
                "kind": "account",
                "dept": item.department if item else None,
                "date": inv.invoice_date,
                "time": (
                    timezone.localtime(created).strftime("%H:%M") if created else ""
                ),
                "doc": inv.invoice_number,
                "doc_type": "IN",
                "debtor_id": inv.debtor_id,
                "customer": (
                    f"{inv.debtor.dno} {inv.debtor.dname}" if inv.debtor else ""
                ),
                "stock_code": ln.stock_code,
                "description": ln.description,
                "user": inv.created_by or "",
                "supplier_id": item.supplier_id if item else None,
                "qty": qty,
                "value": _d(ln.line_total),
                "vat": _d(ln.vat_amount),
                "cost": cost,
            }
        )

    # --- Stock movements (cash, legacy account, account credit notes) ----
    st_qs = StockTransaction.objects.filter(
        transaction_type__in=SALE_TYPES,
        transaction_date__gte=start,
        transaction_date__lte=end,
    ).select_related(
        "stock_item",
        "stock_item__department",
        "stock_item__tax_code",
        "department",
        "tax_code",
        "debtor",
    )
    moves = list(st_qs)

    # Credit notes refunded to an account post a SALE_RETURN with the credit
    # number in comments (a cancellation posts "CANC-<number>").
    refs = {
        (m.comments or "").removeprefix("CANC-")
        for m in moves
        if not m.debtor_id and m.comments
    }
    account_credits = {
        cn.credit_number: cn.debtor_account
        for cn in CreditNote.objects.filter(
            credit_number__in=refs, refund_type="ACCOUNT"
        )
    }
    debtors_by_no = {
        str(d.dno): d
        for d in Debtor.objects.filter(
            dno__in=[int(n) for n in account_credits.values() if str(n).isdigit()]
        )
    }

    for m in moves:
        item = m.stock_item
        ref = (m.comments or "").removeprefix("CANC-")
        debtor = m.debtor
        if debtor is None and ref in account_credits:
            debtor = debtors_by_no.get(str(account_credits[ref]))
            kind = "account"
        else:
            kind = "account" if debtor else "cash"
        if debtor_id and (debtor is None or debtor.id != debtor_id):
            continue

        is_return = m.transaction_type == "SALE_RETURN"
        sign = Decimal("-1") if is_return else Decimal("1")
        qty = _d(m.quantity_out) - _d(m.quantity_in)
        value = sign * _d(m.value)
        tax = m.tax_code or (item.tax_code if item else None)
        rate = _d(getattr(tax, "rate", 0))
        lines.append(
            {
                "kind": kind,
                "dept": m.department or (item.department if item else None),
                "date": m.transaction_date,
                "time": (
                    m.transaction_time.strftime("%H:%M") if m.transaction_time else ""
                ),
                "doc": m.comments
                or (
                    str(m.transaction_number)
                    if m.transaction_number is not None
                    else ""
                ),
                "doc_type": (
                    "CN"
                    if is_return and kind == "account"
                    else ("RT" if is_return else "CS")
                ),
                "debtor_id": debtor.id if debtor else None,
                "customer": f"{debtor.dno} {debtor.dname}" if debtor else "Cash sale",
                "stock_code": item.stock_code if item else "",
                "description": item.description if item else "",
                "user": m.created_by or "",
                "supplier_id": item.supplier_id if item else None,
                "qty": qty,
                "value": value,
                "vat": (value * rate / 100).quantize(Decimal("0.01")),
                "cost": _d(m.unit_cost) * qty,
            }
        )
    return lines


def _all_departments():
    from apps.settings.models import SalesDepartment

    return list(SalesDepartment.objects.all().order_by("number"))


def _in_dept_range(key, start_dept, end_dept):
    number = key[0]
    if start_dept is None and end_dept is None:
        return True
    if number is None:  # "Unassigned" only shows on an unbounded report
        return False
    return (start_dept is None or number >= start_dept) and (
        end_dept is None or number <= end_dept
    )


def _sort_key(key):
    return (key[0] is None, key[0] or 0, key[1])


def _totals(rows, keys):
    return {k: sum((r[k] for r in rows), ZERO) for k in keys}


def _dept_rows(lines, include_zero, start_dept=None, end_dept=None):
    """{dept key: {qty, value, vat, cost, cash, account}} incl. zero departments if asked."""
    by = defaultdict(
        lambda: {k: ZERO for k in ("qty", "value", "vat", "cost", "cash", "account")}
    )
    for ln in lines:
        b = by[_dept_key(ln["dept"])]
        b["qty"] += ln["qty"]
        b["value"] += ln["value"]
        b["vat"] += ln["vat"]
        b["cost"] += ln["cost"]
        b[ln["kind"]] += ln["value"]
    if include_zero:
        for dept in _all_departments():
            by[_dept_key(dept)]  # touch: adds a zero row
    return {k: v for k, v in by.items() if _in_dept_range(k, start_dept, end_dept)}


def month_bounds(report_date):
    return report_date.replace(day=1), report_date


def current_report(report_date, include_zero=False, include_vat=False, start_dept=None):
    """Department sales for the month to the report date."""
    start, end = month_bounds(report_date)
    by = _dept_rows(sales_lines(start, end), include_zero, start_dept=start_dept)
    rows = []
    for key in sorted(by, key=_sort_key):
        b = by[key]
        if not include_zero and not any(b[k] for k in ("qty", "value", "cost")):
            continue
        gp, gp_pct = _gp(b["value"], b["cost"])
        row = {
            "number": key[0],
            "name": key[1],
            "qty": b["qty"],
            "sales": b["value"],
            "cost": b["cost"],
            "gp": gp,
            "gp_pct": gp_pct,
        }
        if include_vat:
            row["vat"] = b["vat"]
            row["sales_incl"] = b["value"] + b["vat"]
        rows.append(row)
    keys = ["qty", "sales", "cost", "gp"] + (
        ["vat", "sales_incl"] if include_vat else []
    )
    totals = _totals(rows, keys)
    totals["gp_pct"] = _pct(totals["gp"], totals["sales"])
    for r in rows:
        r["pct_of_total"] = _pct(r["sales"], totals["sales"])
    return {
        "start_date": start,
        "end_date": end,
        "include_vat": include_vat,
        "rows": rows,
        "totals": totals,
    }


def ytd_report(report_date, include_zero=False):
    """Each department's sales per month, January to the report date's month."""
    start = date(report_date.year, 1, 1)
    months = list(range(1, report_date.month + 1))
    by = defaultdict(lambda: {m: ZERO for m in months})
    for ln in sales_lines(start, report_date):
        by[_dept_key(ln["dept"])][ln["date"].month] += ln["value"]
    if include_zero:
        for dept in _all_departments():
            by[_dept_key(dept)]
    rows = []
    for key in sorted(by, key=_sort_key):
        values = by[key]
        total = sum(values.values(), ZERO)
        if not include_zero and not total and not any(values.values()):
            continue
        rows.append(
            {
                "number": key[0],
                "name": key[1],
                "months": [values[m] for m in months],
                "total": total,
            }
        )
    month_totals = [
        sum((r["months"][i] for r in rows), ZERO) for i in range(len(months))
    ]
    return {
        "start_date": start,
        "end_date": report_date,
        "months": [{"month": m, "label": calendar.month_abbr[m]} for m in months],
        "rows": rows,
        "month_totals": month_totals,
        "grand_total": sum(month_totals, ZERO),
    }


def detailed_report(
    report_date, start_dept=None, end_dept=None, mode="detailed", debtor_id=None
):
    """
    Stock items sold per department, month to the report date.

    mode "detailed": one row per sales line with its transaction, customer
    and date. mode "totals": one row per stock item. debtor_id: only that
    account's sales.
    """
    start, end = month_bounds(report_date)
    grouped = defaultdict(list)
    for ln in sales_lines(start, end, debtor_id=debtor_id):
        key = _dept_key(ln["dept"])
        if _in_dept_range(key, start_dept, end_dept):
            grouped[key].append(ln)

    def item_row(code, desc, qty, value, cost, **extra):
        gp, gp_pct = _gp(value, cost)
        return {
            "stock_code": code,
            "description": desc,
            "qty": qty,
            "value": value,
            "cost": cost,
            "gp": gp,
            "gp_pct": gp_pct,
            **extra,
        }

    departments = []
    for key in sorted(grouped, key=_sort_key):
        lines = grouped[key]
        if mode == "totals":
            items = defaultdict(lambda: [ZERO, ZERO, ZERO, ""])
            for ln in lines:
                it = items[ln["stock_code"]]
                it[0] += ln["qty"]
                it[1] += ln["value"]
                it[2] += ln["cost"]
                it[3] = it[3] or ln["description"]
            rows = [
                item_row(code, v[3], v[0], v[1], v[2])
                for code, v in sorted(items.items())
            ]
        else:
            lines.sort(key=lambda ln: (ln["date"], ln["time"], ln["doc"]))
            rows = [
                item_row(
                    ln["stock_code"],
                    ln["description"],
                    ln["qty"],
                    ln["value"],
                    ln["cost"],
                    doc_type=ln["doc_type"],
                    doc=ln["doc"],
                    customer=ln["customer"],
                    date=ln["date"],
                )
                for ln in lines
            ]
        t = _totals(rows, ["qty", "value", "cost", "gp"])
        t["gp_pct"] = _pct(t["gp"], t["value"])
        departments.append(
            {"number": key[0], "name": key[1], "rows": rows, "totals": t}
        )

    grand = {
        k: sum((d["totals"][k] for d in departments), ZERO)
        for k in ("qty", "value", "cost", "gp")
    }
    grand["gp_pct"] = _pct(grand["gp"], grand["value"])
    return {
        "start_date": start,
        "end_date": end,
        "mode": mode,
        "departments": departments,
        "totals": grand,
    }


def cash_account_report(start, end, include_qty=False):
    """Cash vs account sales per department for start..end."""
    by = _dept_rows(sales_lines(start, end), include_zero=False)
    rows = []
    for key in sorted(by, key=_sort_key):
        b = by[key]
        gp, gp_pct = _gp(b["value"], b["cost"])
        row = {
            "number": key[0],
            "name": key[1],
            "cash": b["cash"],
            "account": b["account"],
            "total": b["value"],
            "cost": b["cost"],
            "gp": gp,
            "gp_pct": gp_pct,
        }
        if include_qty:
            row["qty"] = b["qty"]
        rows.append(row)
    keys = ["cash", "account", "total", "cost", "gp"] + (["qty"] if include_qty else [])
    totals = _totals(rows, keys)
    totals["gp_pct"] = _pct(totals["gp"], totals["total"])
    for r in rows:
        r["pct_of_total"] = _pct(r["total"], totals["total"])
    return {
        "start_date": start,
        "end_date": end,
        "include_qty": include_qty,
        "rows": rows,
        "totals": totals,
    }
