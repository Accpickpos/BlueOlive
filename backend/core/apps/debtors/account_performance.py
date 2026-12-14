"""
Debtors Reports > Account Performance.

* sales_gp: per account, sales, profit and GP% for the month to date and
  the year to date (calendar year) up to the report date.
* ytd_sales: per account, sales for each month January..December of the
  report date's year, the current (report) month, the total and average
  of the months before it.

Sales are account sales lines (see department_analysis.sales_lines):
posted invoices, legacy movements imported with a debtor and credit notes
refunded to an account, excluding VAT. The salesman is the one the
account is allocated to.
"""

import calendar
from collections import defaultdict
from datetime import date
from decimal import Decimal

from .department_analysis import _pct, sales_lines

ZERO = Decimal("0")


def _account_sales(debtor_ids, start, end):
    """{debtor id: [lines]} for the given accounts' sales start..end."""
    ids = set(debtor_ids)
    by = defaultdict(list)
    for ln in sales_lines(start, end):
        if ln["debtor_id"] in ids:
            by[ln["debtor_id"]].append(ln)
    return by


def _value_profit(lines):
    value = sum((ln["value"] for ln in lines), ZERO)
    return value, value - sum((ln["cost"] for ln in lines), ZERO)


def sales_gp_report(
    debtors,
    report_date,
    salesman_keys=None,
    start_dno=None,
    stop_dno=None,
    skip_zero_mtd=False,
):
    """
    MTD and YTD sales, profit and GP% per account, in account number order.

    salesman_keys: only accounts whose salesman key ('u:<user id>',
    'a:<area>', '' for unallocated) is listed; None = all. start_dno /
    stop_dno: account number range (either may be blank). skip_zero_mtd:
    leave out accounts with no sales and no profit this month. Inactive
    accounts are listed only when they have sales this year.
    """
    from .summary_reports import _salesman_of, salesmen_for_debtors

    if start_dno is not None and stop_dno is not None and start_dno > stop_dno:
        raise ValueError("The start account must not be after the stop account")
    if start_dno is not None:
        debtors = debtors.filter(dno__gte=start_dno)
    if stop_dno is not None:
        debtors = debtors.filter(dno__lte=stop_dno)
    area_names = {s["number"]: s["name"] for s in salesmen_for_debtors(debtors)}
    accounts = [
        d
        for d in debtors.order_by("dno")
        if salesman_keys is None or _salesman_of(d, area_names)[0] in salesman_keys
    ]

    month_start = report_date.replace(day=1)
    sales = _account_sales(
        [d.id for d in accounts], date(report_date.year, 1, 1), report_date
    )

    rows = []
    for d in accounts:
        lines = sales.get(d.id, [])
        sales_ytd, profit_ytd = _value_profit(lines)
        sales_mtd, profit_mtd = _value_profit(
            [ln for ln in lines if ln["date"] >= month_start]
        )
        if not d.is_active and not lines:
            continue
        if skip_zero_mtd and not sales_mtd and not profit_mtd:
            continue
        rows.append(
            {
                "dno": d.dno,
                "name": d.dname,
                "salesman": _salesman_of(d, area_names)[1],
                "sales_mtd": sales_mtd,
                "profit_mtd": profit_mtd,
                "gp_pct_mtd": _pct(profit_mtd, sales_mtd),
                "sales_ytd": sales_ytd,
                "profit_ytd": profit_ytd,
                "gp_pct_ytd": _pct(profit_ytd, sales_ytd),
            }
        )

    totals = {
        f: sum((r[f] for r in rows), ZERO)
        for f in ("sales_mtd", "profit_mtd", "sales_ytd", "profit_ytd")
    }
    totals["gp_pct_mtd"] = _pct(totals["profit_mtd"], totals["sales_mtd"])
    totals["gp_pct_ytd"] = _pct(totals["profit_ytd"], totals["sales_ytd"])
    return {
        "month_start": month_start,
        "year_start": date(report_date.year, 1, 1),
        "report_date": report_date,
        "rows": rows,
        "count": len(rows),
        "totals": totals,
    }


def ytd_sales_report(debtors, report_date, ignore_inactive=True, sort="numeric"):
    """
    Sales per account for each month of the report date's year.

    current: the report month's sales; total_past / ave_past: the total and
    average of the months before it (January has none). Months after the
    report month are zero. ignore_inactive: leave out inactive accounts.
    """
    from .summary_reports import _sort_debtors

    if sort not in ("alpha", "numeric"):
        raise ValueError("sort must be 'alpha' or 'numeric'")
    if ignore_inactive:
        debtors = debtors.filter(is_active=True)
    accounts = list(_sort_debtors(debtors, sort))
    sales = _account_sales(
        [d.id for d in accounts], date(report_date.year, 1, 1), report_date
    )

    current_month = report_date.month
    past_months = current_month - 1
    rows = []
    for d in accounts:
        months = [ZERO] * 12
        for ln in sales.get(d.id, []):
            months[ln["date"].month - 1] += ln["value"]
        total_past = sum(months[:past_months], ZERO)
        rows.append(
            {
                "dno": d.dno,
                "name": d.dname,
                "current": months[current_month - 1],
                "total_past": total_past,
                "ave_past": (
                    (total_past / past_months).quantize(Decimal("0.01"))
                    if past_months
                    else ZERO
                ),
                "months": months,
            }
        )

    month_totals = [sum((r["months"][i] for r in rows), ZERO) for i in range(12)]
    total_past = sum(month_totals[:past_months], ZERO)
    return {
        "year": report_date.year,
        "report_date": report_date,
        "current_month": current_month,
        "month_labels": [calendar.month_abbr[m] for m in range(1, 13)],
        "rows": rows,
        "count": len(rows),
        "totals": {
            "current": month_totals[current_month - 1],
            "total_past": total_past,
            "ave_past": (
                (total_past / past_months).quantize(Decimal("0.01"))
                if past_months
                else ZERO
            ),
            "months": month_totals,
        },
    }
