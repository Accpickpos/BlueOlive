"""
Debtors Reports > Items Sold: stock items sold on account.

* mtd: per stock item sold between two dates - qty, sales value and
  optionally profit/GP% - for one account or all, limited to a department
  and supplier range, sorted as asked.
* history: per stock item, the qty sold in each of the last 3 or 12
  complete months before the report month, their total and monthly
  average, and the qty sold so far this month ("current").

Lines are account sales (department_analysis.sales_lines with kind
"account"): posted invoices, legacy movements imported with a debtor and
credit notes back to an account. Values exclude VAT.
"""

from collections import defaultdict
from datetime import date
from decimal import Decimal

from .department_analysis import _gp, _in_dept_range, sales_lines

ZERO = Decimal("0")
SORTS = ("supplier", "department", "qty", "value", "profit")


def _account_lines(start, end, debtor_id=None):
    return [
        ln
        for ln in sales_lines(start, end, debtor_id=debtor_id)
        if ln["kind"] == "account"
    ]


def _suppliers(ids):
    from apps.creditors.models import Creditor

    return {c.id: c for c in Creditor.objects.filter(id__in=[i for i in ids if i])}


def _dept_label(dept):
    return f"{dept.number} – {dept.name}" if dept else "Unassigned"


def mtd_report(
    start,
    end,
    debtor_id=None,
    start_dept=None,
    end_dept=None,
    start_supplier=None,
    end_supplier=None,
    sort="department",
):
    """
    Items sold start..end. start_dept / end_dept: department numbers;
    start_supplier / end_supplier: supplier numbers (compared as text, the
    way they sort). Either end of a range may be blank. sort: supplier,
    department, qty, value or profit (the last three largest first).
    """
    if sort not in SORTS:
        raise ValueError(f"sort must be one of: {', '.join(SORTS)}")
    if start_dept is not None and end_dept is not None and start_dept > end_dept:
        raise ValueError("The start department must not be after the end department")
    if start_supplier and end_supplier and start_supplier > end_supplier:
        raise ValueError("The start supplier must not be after the end supplier")

    lines = _account_lines(start, end, debtor_id)
    suppliers = _suppliers({ln["supplier_id"] for ln in lines})

    def supplier_ok(sid):
        if not start_supplier and not end_supplier:
            return True
        sup = suppliers.get(sid)
        if sup is None:  # no supplier only shows on an unbounded report
            return False
        no = sup.supplier_number or ""
        return (not start_supplier or no >= start_supplier) and (
            not end_supplier or no <= end_supplier
        )

    items = {}
    for ln in lines:
        d = ln["dept"]
        if not _in_dept_range((d.number if d else None,), start_dept, end_dept):
            continue
        if not supplier_ok(ln["supplier_id"]):
            continue
        key = ln["stock_code"] or ln["description"]
        row = items.get(key)
        if row is None:
            sup = suppliers.get(ln["supplier_id"])
            row = items[key] = {
                "stock_code": ln["stock_code"],
                "description": ln["description"],
                "dept_number": d.number if d else None,
                "department": _dept_label(d),
                "supplier_number": sup.supplier_number if sup else "",
                "supplier": sup.name if sup else "",
                "qty": ZERO,
                "value": ZERO,
                "cost": ZERO,
            }
        row["qty"] += ln["qty"]
        row["value"] += ln["value"]
        row["cost"] += ln["cost"]

    rows = list(items.values())
    for r in rows:
        r["gp"], r["gp_pct"] = _gp(r["value"], r["cost"])

    by_code = lambda r: r["stock_code"]  # noqa: E731
    if sort == "supplier":
        rows.sort(
            key=lambda r: (
                r["supplier"] == "",
                r["supplier"].lower(),
                r["supplier_number"],
                by_code(r),
            )
        )
    elif sort == "department":
        rows.sort(
            key=lambda r: (r["dept_number"] is None, r["dept_number"] or 0, by_code(r))
        )
    else:
        field = {"qty": "qty", "value": "value", "profit": "gp"}[sort]
        rows.sort(key=lambda r: (-r[field], by_code(r)))

    value = sum((r["value"] for r in rows), ZERO)
    cost = sum((r["cost"] for r in rows), ZERO)
    gp, gp_pct = _gp(value, cost)
    return {
        "start_date": start,
        "end_date": end,
        "sort": sort,
        "rows": rows,
        "count": len(rows),
        "totals": {
            "qty": sum((r["qty"] for r in rows), ZERO),
            "value": value,
            "cost": cost,
            "gp": gp,
            "gp_pct": gp_pct,
        },
    }


def _month_start(year, month):
    while month < 1:
        month += 12
        year -= 1
    return date(year, month, 1)


def history_report(report_date, months=3, debtor_id=None):
    """
    Qty sold per stock item in each of the `months` (3 or 12) complete
    months before the report month, oldest first, with their total and
    average per month, and the qty sold this month up to the report date.
    """
    if months not in (3, 12):
        raise ValueError("months must be 3 or 12")
    this_month = report_date.replace(day=1)
    periods = [
        _month_start(report_date.year, report_date.month - n)
        for n in range(months, 0, -1)
    ]
    index = {(p.year, p.month): i for i, p in enumerate(periods)}

    items = {}
    for ln in _account_lines(periods[0], report_date, debtor_id):
        key = ln["stock_code"] or ln["description"]
        row = items.get(key)
        if row is None:
            row = items[key] = {
                "stock_code": ln["stock_code"],
                "description": ln["description"],
                "department": _dept_label(ln["dept"]),
                "months": [ZERO] * months,
                "current": ZERO,
            }
        if ln["date"] >= this_month:
            row["current"] += ln["qty"]
        else:
            row["months"][index[(ln["date"].year, ln["date"].month)]] += ln["qty"]

    rows = sorted(items.values(), key=lambda r: (r["stock_code"], r["description"]))
    for r in rows:
        r["total"] = sum(r["months"], ZERO)
        r["average"] = (r["total"] / months).quantize(Decimal("0.01"))

    month_totals = [sum((r["months"][i] for r in rows), ZERO) for i in range(months)]
    total = sum(month_totals, ZERO)
    return {
        "report_date": report_date,
        "months": [
            {"year": p.year, "month": p.month, "label": p.strftime("%b %Y")}
            for p in periods
        ],
        "rows": rows,
        "count": len(rows),
        "totals": {
            "months": month_totals,
            "total": total,
            "average": (total / months).quantize(Decimal("0.01")),
            "current": sum((r["current"] for r in rows), ZERO),
        },
    }
