"""
Debtors Reports > Area/User Report.

* ytd: each salesman's sales per month, January to the report month.
* detailed: who sold what between two dates, for a range of salesmen.
* masterfile: month and year-to-date sales and profit from the debtor
  master file, totalled per area/salesman the accounts are allocated to.

The salesman on a sale (ytd, detailed) is the user who processed it - the
cashier on a cash sale, the user who posted an invoice - the same rule as
the Stock Control salesman enquiry. Sales with no user are "Unassigned".
"""

import calendar
from collections import defaultdict
from datetime import date
from decimal import Decimal

from .department_analysis import _gp, _pct, sales_lines

ZERO = Decimal("0")
UNASSIGNED = "Unassigned"


def user_names(usernames):
    """{username: display name}; names are cosmetic, usernames are the fallback."""
    from django.contrib.auth import get_user_model

    names = {}
    for u in get_user_model().objects.filter(username__in=[n for n in usernames if n]):
        names[u.username] = u.get_full_name() or u.username
    return names


def _label(username, names):
    return names.get(username, username) if username else UNASSIGNED


def _order(username, names):
    return (username == "", _label(username, names).lower(), username)


def ytd_report(report_date, include_zero=False, all_usernames=()):
    """
    Per salesman: sales value for each month Jan..report month, the YTD
    total, and grand totals per month. include_zero adds every salesman in
    all_usernames even with no sales.
    """
    months = list(range(1, report_date.month + 1))
    by = defaultdict(lambda: {m: ZERO for m in months})
    for ln in sales_lines(date(report_date.year, 1, 1), report_date):
        by[ln["user"]][ln["date"].month] += ln["value"]
    if include_zero:
        for username in all_usernames:
            by[username]
    names = user_names(by)
    rows = []
    for username in sorted(by, key=lambda u: _order(u, names)):
        values = [by[username][m] for m in months]
        rows.append(
            {
                "username": username,
                "salesman": _label(username, names),
                "months": values,
                "total": sum(values, ZERO),
            }
        )
    month_totals = [
        sum((r["months"][i] for r in rows), ZERO) for i in range(len(months))
    ]
    return {
        "start_date": date(report_date.year, 1, 1),
        "end_date": report_date,
        "months": [{"month": m, "label": calendar.month_abbr[m]} for m in months],
        "rows": rows,
        "month_totals": month_totals,
        "grand_total": sum(month_totals, ZERO),
    }


def _sum(rows):
    value = sum((r["value"] for r in rows), ZERO)
    cost = sum((r["cost"] for r in rows), ZERO)
    gp, gp_pct = _gp(value, cost)
    return {
        "qty": sum((r["qty"] for r in rows), ZERO),
        "value": value,
        "cost": cost,
        "gp": gp,
        "gp_pct": gp_pct,
    }


def detailed_report(
    start,
    end,
    start_user=None,
    end_user=None,
    mode="detailed",
    by_dept=False,
    values="both",
    supplier_id=None,
):
    """
    Sales per salesman for start..end.

    start_user / end_user: usernames bounding the salesmen, in name order
    (either may be blank). mode: "detailed" (each line: date, time, stock
    item, qty, value, GP, account) or "totals" (per stock item). by_dept:
    group each salesman's lines by department with subtotals. values:
    "cash", "account" or "both". supplier_id: only that supplier's items.
    """
    if mode not in ("detailed", "totals"):
        raise ValueError("mode must be 'detailed' or 'totals'")
    if values not in ("cash", "account", "both"):
        raise ValueError("values must be 'cash', 'account' or 'both'")

    lines = [
        ln
        for ln in sales_lines(start, end)
        if (values == "both" or ln["kind"] == values)
        and (supplier_id is None or ln["supplier_id"] == supplier_id)
    ]
    names = user_names(
        {ln["user"] for ln in lines} | {start_user or "", end_user or ""}
    )
    lo = _order(start_user, names) if start_user else None
    hi = _order(end_user, names) if end_user else None

    by_user = defaultdict(list)
    for ln in lines:
        key = _order(ln["user"], names)
        if (lo is None or key >= lo) and (hi is None or key <= hi):
            by_user[ln["user"]].append(ln)

    def item_rows(group):
        if mode == "totals":
            items = defaultdict(list)
            for ln in group:
                items[(ln["stock_code"], ln["description"])].append(ln)
            return [
                {"stock_code": code, "description": desc, **_sum(ls)}
                for (code, desc), ls in sorted(items.items())
            ]
        group = sorted(group, key=lambda ln: (ln["date"], ln["time"], ln["doc"]))
        return [
            {
                "date": ln["date"],
                "time": ln["time"],
                "stock_code": ln["stock_code"],
                "description": ln["description"],
                "doc": ln["doc"],
                "kind": ln["kind"],
                "account": ln["customer"],
                **_sum([ln]),
            }
            for ln in group
        ]

    salesmen = []
    for username in sorted(by_user, key=lambda u: _order(u, names)):
        group = by_user[username]
        if by_dept:
            depts = defaultdict(list)
            for ln in group:
                d = ln["dept"]
                depts[(d.number, d.name) if d else (None, "Unassigned")].append(ln)
            sections = [
                {
                    "department": f"{num} – {name}" if num is not None else name,
                    "rows": item_rows(ls),
                    "totals": _sum(ls),
                }
                for (num, name), ls in sorted(
                    depts.items(), key=lambda kv: (kv[0][0] is None, kv[0][0] or 0)
                )
            ]
        else:
            sections = [
                {"department": None, "rows": item_rows(group), "totals": _sum(group)}
            ]
        salesmen.append(
            {
                "username": username,
                "salesman": _label(username, names),
                "sections": sections,
                "totals": _sum(group),
            }
        )

    all_lines = [ln for u in by_user.values() for ln in u]
    return {
        "start_date": start,
        "end_date": end,
        "mode": mode,
        "by_dept": by_dept,
        "salesmen": salesmen,
        "totals": _sum(all_lines),
        "count": len(all_lines),
    }


def masterfile_report(debtors, keys=None):
    """
    Month and year-to-date sales and profit per area/salesman from the
    debtor master file. An account's salesman is its allocated user, else
    its legacy area number (DAREA), else Unallocated. keys: salesman keys
    to include ('u:<user id>', 'a:<area>', '' for Unallocated); None = all.
    """
    from .summary_reports import _salesman_of, salesmen_for_debtors

    debtors = debtors.filter(is_active=True)
    area_names = {s["number"]: s["name"] for s in salesmen_for_debtors(debtors)}
    fields = ("sales_mtd", "profit_mtd", "sales_ytd", "profit_ytd")
    by = {}
    for d in debtors:
        key, label = _salesman_of(d, area_names)
        if keys is not None and key not in keys:
            continue
        row = by.setdefault(
            key,
            {"key": key, "salesman": label, "accounts": 0, **{f: ZERO for f in fields}},
        )
        row["accounts"] += 1
        row["sales_mtd"] += d.dsalesm
        row["profit_mtd"] += d.dprofitm
        row["sales_ytd"] += d.dsalesy
        row["profit_ytd"] += d.dprofity
    rows = sorted(by.values(), key=lambda r: (r["key"] == "", r["salesman"].lower()))
    totals = {f: sum((r[f] for r in rows), ZERO) for f in fields}
    totals["accounts"] = sum(r["accounts"] for r in rows)
    for r in rows + [totals]:
        r["gp_pct_mtd"] = _pct(r["profit_mtd"], r["sales_mtd"])
        r["gp_pct_ytd"] = _pct(r["profit_ytd"], r["sales_ytd"])
    for r in rows:
        r["pct_of_ytd"] = _pct(r["sales_ytd"], totals["sales_ytd"])
    return {"rows": rows, "totals": totals}
