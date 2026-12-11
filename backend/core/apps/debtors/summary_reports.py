"""
Total Debtors Summary enquiry: weekly age analysis, monthly age analysis and
the control enquiry.

Each function takes a Debtor queryset that the caller has already scoped
(shop filtering happens in the view), so the reports never see accounts the
user isn't allowed to.
"""

from datetime import date, timedelta
from decimal import Decimal

from django.db.models import Count, Q, Sum
from django.db.models.functions import Abs

from .models import DebtorTransaction

ZERO = Decimal("0.00")

# Transaction types that increase / decrease what the debtor owes.
DEBIT_TYPES = ["IN", "CS", "JD", "INT"]
CREDIT_TYPES = ["CN", "CR", "RF", "PM", "RCP", "JC"]

# Drafts were never posted and voids were cancelled: neither is a real
# movement on the account (same rule as DebtorService.get_debtor_statement).
EXCLUDED_STATUSES = ["draft", "void"]

AGE_FIELDS = ["dcrnt", "d30", "d60", "d90", "d120", "d150", "d180"]


def _posted_transactions(debtors):
    return DebtorTransaction.objects.filter(debtor__in=debtors).exclude(
        status__in=EXCLUDED_STATUSES
    )


def _sort_debtors(debtors, sort):
    if sort == "numeric":
        return debtors.order_by("dno")
    return debtors.order_by("dname", "dno")


def _filter_salesman(debtors, salesman=None, salesman_user=None):
    """
    salesman_user (a user id) / salesman (legacy DAREA number, for accounts
    with no user allocated): limit to that salesman's accounts.
    """
    if salesman not in (None, ""):
        debtors = debtors.filter(darea=int(salesman), salesman_user_id__isnull=True)
    if salesman_user not in (None, ""):
        debtors = debtors.filter(salesman_user_id=int(salesman_user))
    return debtors


def weekly_age_analysis(
    debtors,
    as_of=None,
    sort="alpha",
    include_no_transactions=True,
    salesman=None,
    salesman_user=None,
):
    """
    Age each account's balance into Week 1..Week 4 and Older.

    Week 1 is the 7 days ending on `as_of`, Week 2 the 7 days before that,
    and so on. The balance is treated as balance-forward: payments and
    credits settle the oldest debt first, so whatever is still owed sits in
    the most recent debits. The balance is therefore filled from Week 1
    backwards, each week taking at most the debits posted in it, and the
    remainder lands in Older. That keeps every row summing exactly to the
    account's Total Due, including balances that were imported without
    transaction history. A credit (or zero) balance is shown in Week 1.

    include_no_transactions=False drops accounts with no posted
    transactions in the four-week window. salesman / salesman_user: see
    _filter_salesman.

    Each row also carries contact, telephone and last payment details for
    reports printed with a second line per account.
    """
    debtors = _filter_salesman(debtors, salesman, salesman_user)
    as_of = as_of or date.today()
    window_start = as_of - timedelta(days=27)

    week_ranges = []
    for k in range(4):
        end = as_of - timedelta(days=7 * k)
        start = end - timedelta(days=6)
        week_ranges.append((start, end))

    annotations = {
        "window_count": Count(
            "id",
            filter=Q(transaction_date__gte=window_start, transaction_date__lte=as_of),
        )
    }
    for idx, (start, end) in enumerate(week_ranges, start=1):
        annotations[f"w{idx}"] = Sum(
            Abs("total_amount"),
            filter=Q(
                transaction_type__in=DEBIT_TYPES,
                transaction_date__gte=start,
                transaction_date__lte=end,
            ),
        )

    activity = {
        row["debtor_id"]: row
        for row in _posted_transactions(debtors)
        .values("debtor_id")
        .annotate(**annotations)
    }

    rows = []
    totals = {
        key: ZERO for key in ["total_due", "week1", "week2", "week3", "week4", "older"]
    }

    for debtor in _sort_debtors(debtors, sort):
        act = activity.get(debtor.pk, {})
        if not include_no_transactions and not act.get("window_count"):
            continue

        total_due = debtor.total_balance
        weeks = [ZERO, ZERO, ZERO, ZERO]
        if total_due <= 0:
            weeks[0] = total_due
            older = ZERO
        else:
            remaining = total_due
            for i in range(4):
                portion = min(remaining, act.get(f"w{i + 1}") or ZERO)
                weeks[i] = portion
                remaining -= portion
            older = remaining

        row = {
            "dno": debtor.dno,
            "name": debtor.dname,
            "total_due": total_due,
            "week1": weeks[0],
            "week2": weeks[1],
            "week3": weeks[2],
            "week4": weeks[3],
            "older": older,
            "contact": debtor.dcontact,
            "telephone": debtor.dtel,
            "credit_limit": debtor.dclimit,
            "last_payment_amount": debtor.damtlpd,
            "last_payment_date": debtor.ddatlpd,
        }
        rows.append(row)
        for key in totals:
            totals[key] += row[key]

    return {
        "as_of": as_of,
        "weeks": [
            {"label": f"Week {i}", "start": s, "end": e}
            for i, (s, e) in enumerate(week_ranges, start=1)
        ],
        "rows": rows,
        "totals": totals,
        "count": len(rows),
    }


def salesmen_for_debtors(debtors):
    """
    Salesmen to offer in the Monthly summary's "specific salesman" choice.

    A debtor only stores a salesman number (DAREA). Names for those numbers
    can live in the debtors DAREA table (filled by legacy imports) or in the
    settings Sales Areas table, so both are merged, and any number that is
    in use on a debtor but named in neither table is still listed. Each
    entry carries the count of accounts allocated to it.
    """
    from apps.settings.models import SalesArea

    from .models import Darea

    names = {}
    for code, name in Darea.objects.values_list("darea", "dareaname"):
        if str(code).strip().isdigit() and name:
            names[int(code)] = name.strip()
    for number, name in SalesArea.objects.values_list("number", "name"):
        if name:
            names.setdefault(number, name.strip())

    counts = {
        row["darea"]: row["n"]
        for row in debtors.exclude(darea__isnull=True)
        .values("darea")
        .annotate(n=Count("id"))
    }

    numbers = sorted(set(names) | set(counts))
    return [
        {
            "number": n,
            "name": names.get(n, f"Salesman {n}"),
            "accounts": counts.get(n, 0),
        }
        for n in numbers
    ]


def salesman_users(debtors, request_user):
    """
    Active users of the requesting user's tenant, offered as salesmen, each
    with the number of accounts allocated to them.
    """
    from django.contrib.auth import get_user_model

    users = get_user_model().objects.filter(is_active=True)
    if not request_user.is_superuser:
        users = users.filter(tenant_id=request_user.tenant_id)

    counts = {
        row["salesman_user_id"]: row["n"]
        for row in debtors.exclude(salesman_user_id__isnull=True)
        .values("salesman_user_id")
        .annotate(n=Count("id"))
    }
    return [
        {
            "id": u.id,
            "username": u.username,
            "name": u.get_full_name() or u.username,
            "accounts": counts.get(u.id, 0),
        }
        for u in users.order_by("first_name", "last_name", "username")
    ]


def monthly_age_analysis(
    debtors, sort="alpha", skip_zero=False, salesman=None, salesman_user=None
):
    """
    Monthly age analysis from the stored ageing buckets (Current, 30 .. 180
    days), per account.

    sort: "alpha" (name), "numeric" (account number) or "value" (highest
    amount owing first). salesman_user: a user id; only accounts allocated
    to that salesman are listed. salesman: the legacy numeric salesman
    (DAREA) for accounts allocated before salesmen were users. Any balance brought forward is
    returned separately as `bbf` so Total Due still equals the sum of the
    columns.
    """
    if salesman not in (None, ""):
        debtors = debtors.filter(darea=int(salesman))
    if salesman_user not in (None, ""):
        debtors = debtors.filter(salesman_user_id=int(salesman_user))

    if sort == "value":
        ordered = sorted(debtors, key=lambda d: (-d.total_balance, d.dno))
    else:
        ordered = list(_sort_debtors(debtors, sort))

    keys = ["total_due", "bbf", "current", "d30", "d60", "d90", "d120", "d150", "d180"]
    rows = []
    totals = {key: ZERO for key in keys}

    for debtor in ordered:
        total_due = debtor.total_balance
        if skip_zero and total_due == 0:
            continue
        row = {
            "dno": debtor.dno,
            "name": debtor.dname,
            "salesman": debtor.darea,
            "salesman_name": debtor.salesman_name,
            "total_due": total_due,
            "bbf": debtor.dbalbfwd,
            "current": debtor.dcrnt,
            "d30": debtor.d30,
            "d60": debtor.d60,
            "d90": debtor.d90,
            "d120": debtor.d120,
            "d150": debtor.d150,
            "d180": debtor.d180,
        }
        rows.append(row)
        for key in keys:
            totals[key] += row[key]

    return {
        "rows": rows,
        "totals": totals,
        "count": len(rows),
        "has_bbf": totals["bbf"] != 0 or any(r["bbf"] != 0 for r in rows),
    }


def control_enquiry(debtors, start_date=None, end_date=None):
    """
    Debtors control account for a period: opening balance, the total and
    number of entries for each kind of movement, and the closing balance.

    Payments are the cash actually received. A receipt with settlement
    discount clears amount-due on the account (see
    DebtorService.post_receipt), so the discount is split out of the receipt
    total and shown on its own line.

    The opening balance is worked back from today's account balances by
    removing every movement dated on or after start_date, so it agrees with
    the balances the rest of the system shows.
    """
    today = date.today()
    end_date = end_date or today
    start_date = start_date or end_date.replace(day=1)

    txns = _posted_transactions(debtors)

    def signed_sum(qs):
        agg = qs.aggregate(
            debit=Sum(Abs("total_amount"), filter=Q(transaction_type__in=DEBIT_TYPES)),
            credit=Sum(
                Abs("total_amount"), filter=Q(transaction_type__in=CREDIT_TYPES)
            ),
        )
        return (agg["debit"] or ZERO) - (agg["credit"] or ZERO)

    current_total = ZERO
    for debtor in debtors:
        current_total += debtor.total_balance

    opening_balance = current_total - signed_sum(
        txns.filter(transaction_date__gte=start_date)
    )

    period = txns.filter(
        transaction_date__gte=start_date, transaction_date__lte=end_date
    )

    def line(types):
        agg = period.filter(transaction_type__in=types).aggregate(
            total=Sum(Abs("total_amount")), entries=Count("id")
        )
        return agg["total"] or ZERO, agg["entries"]

    invoices_total, invoices_n = line(["IN", "CS"])
    credits_total, credits_n = line(["CN", "CR", "RF"])
    receipts_total, receipts_n = line(["PM", "RCP"])
    debit_j_total, debit_j_n = line(["JD"])
    credit_j_total, credit_j_n = line(["JC"])
    interest_total, interest_n = line(["INT"])

    disc = period.filter(
        transaction_type__in=["PM", "RCP"], settlement_discount__gt=0
    ).aggregate(total=Sum("settlement_discount"), entries=Count("id"))
    discount_total = disc["total"] or ZERO
    discount_n = disc["entries"]
    payments_total = receipts_total - discount_total

    lines = [
        {
            "key": "invoices",
            "label": "Invoices",
            "sign": 1,
            "total": invoices_total,
            "entries": invoices_n,
        },
        {
            "key": "credit_notes",
            "label": "Credit Notes",
            "sign": -1,
            "total": credits_total,
            "entries": credits_n,
        },
        {
            "key": "payments",
            "label": "Payments",
            "sign": -1,
            "total": payments_total,
            "entries": receipts_n,
        },
        {
            "key": "settlement_discount",
            "label": "Settlement Discount",
            "sign": -1,
            "total": discount_total,
            "entries": discount_n,
        },
        {
            "key": "debit_journals",
            "label": "Debit Journals",
            "sign": 1,
            "total": debit_j_total,
            "entries": debit_j_n,
        },
        {
            "key": "credit_journals",
            "label": "Credit Journals",
            "sign": -1,
            "total": credit_j_total,
            "entries": credit_j_n,
        },
        {
            "key": "interest",
            "label": "Interest Charged",
            "sign": 1,
            "total": interest_total,
            "entries": interest_n,
        },
    ]

    net_movement = sum((ln["sign"] * ln["total"] for ln in lines), ZERO)

    return {
        "start_date": start_date,
        "end_date": end_date,
        "opening_balance": opening_balance,
        "lines": lines,
        "total_entries": sum(
            ln["entries"] for ln in lines if ln["key"] != "settlement_discount"
        ),
        "net_movement": net_movement,
        "closing_balance": opening_balance + net_movement,
    }


TOP_ACCOUNT_KEYS = ["sales_mtd", "profit_mtd", "sales_ytd", "profit_ytd"]


def _performance_totals(rows):
    totals = {key: ZERO for key in TOP_ACCOUNT_KEYS}
    for row in rows:
        for key in TOP_ACCOUNT_KEYS:
            totals[key] += row[key]
    return totals


def top_accounts_report(
    debtors, by_salesman=False, skip_no_sales=True, salesman=None, salesman_user=None
):
    """
    Debtors Account Performance (Top Accounts): every account ranked by
    sales for the year, with sales and profit for the month and the year.

    by_salesman: group the accounts under their salesman/area, each group
    ranked on its own and given its own subtotal. An account's salesman is
    its allocated user, else its legacy salesman number (DAREA); accounts
    with neither go under "Unallocated". The grand totals at the bottom
    always cover every listed account.

    skip_no_sales: leave out accounts with no sales or profit this year or
    month.

    salesman_user (a user id) / salesman (legacy DAREA number): only list
    that salesman's accounts.
    """
    if salesman not in (None, ""):
        debtors = debtors.filter(darea=int(salesman), salesman_user_id__isnull=True)
    if salesman_user not in (None, ""):
        debtors = debtors.filter(salesman_user_id=int(salesman_user))

    area_names = {s["number"]: s["name"] for s in salesmen_for_debtors(debtors)}

    rows = []
    for d in debtors:
        row = {
            "id": d.id,
            "dno": d.dno,
            "name": d.dname,
            "sales_mtd": d.dsalesm,
            "profit_mtd": d.dprofitm,
            "sales_ytd": d.dsalesy,
            "profit_ytd": d.dprofity,
        }
        if skip_no_sales and not any(row[k] for k in TOP_ACCOUNT_KEYS):
            continue
        if d.salesman_user_id:
            row["salesman_key"] = f"u:{d.salesman_user_id}"
            row["salesman"] = d.salesman_name or f"User {d.salesman_user_id}"
        elif d.darea is not None:
            row["salesman_key"] = f"a:{d.darea}"
            row["salesman"] = (
                f"{d.darea} – {area_names.get(d.darea, f'Salesman {d.darea}')}"
            )
        else:
            row["salesman_key"] = ""
            row["salesman"] = "Unallocated"
        rows.append(row)

    rank_key = lambda r: (-r["sales_ytd"], -r["sales_mtd"], r["dno"])  # noqa: E731
    rows.sort(key=rank_key)

    groups = []
    if by_salesman:
        by_key = {}
        for row in rows:
            by_key.setdefault(row["salesman_key"], []).append(row)
        for key, group_rows in by_key.items():
            for i, row in enumerate(group_rows, start=1):
                row["rank"] = i
            groups.append(
                {
                    "key": key,
                    "salesman": group_rows[0]["salesman"],
                    "rows": group_rows,
                    "totals": _performance_totals(group_rows),
                    "count": len(group_rows),
                }
            )
        # Biggest salesman first; Unallocated always last.
        groups.sort(
            key=lambda g: (g["key"] == "", -g["totals"]["sales_ytd"], g["salesman"])
        )
    else:
        for i, row in enumerate(rows, start=1):
            row["rank"] = i
        groups.append(
            {
                "key": "all",
                "salesman": None,
                "rows": rows,
                "totals": _performance_totals(rows),
                "count": len(rows),
            }
        )

    return {
        "by_salesman": by_salesman,
        "groups": groups,
        "totals": _performance_totals(rows),
        "count": len(rows),
    }


ADDRESS_CHOICES = ("postal", "delivery", "both", "none")


def _salesman_of(debtor, area_names):
    """(group key, label) for a debtor's salesman: user, else DAREA, else Unallocated."""
    if debtor.salesman_user_id:
        return (
            f"u:{debtor.salesman_user_id}",
            debtor.salesman_name or f"User {debtor.salesman_user_id}",
        )
    if debtor.darea is not None:
        name = area_names.get(debtor.darea, f"Salesman {debtor.darea}")
        return f"a:{debtor.darea}", f"{debtor.darea} – {name}"
    return "", "Unallocated"


def _lines(*values):
    return [v.strip() for v in values if v and v.strip()]


def account_details_report(
    debtors,
    address="both",
    sort="alpha",
    include_credit_limit=True,
    by_salesman=False,
    salesman=None,
    salesman_user=None,
):
    """
    Debtors Account Details report: account number, name, contact,
    telephone, VAT number and salesman for every active account.

    address: which address to print - "postal", "delivery", "both" or
    "none". sort: "alpha" (name) or "numeric" (account number).
    include_credit_limit: add the credit limit column.

    by_salesman: group the accounts under their salesman (allocated user,
    else legacy DAREA number, else "Unallocated"), each group in the chosen
    order. salesman_user (a user id) / salesman (legacy DAREA number): only
    list that salesman's accounts.
    """
    if address not in ADDRESS_CHOICES:
        raise ValueError("address must be one of: " + ", ".join(ADDRESS_CHOICES))
    if sort not in ("alpha", "numeric"):
        raise ValueError("sort must be 'alpha' or 'numeric'")

    debtors = debtors.filter(is_active=True)
    if salesman not in (None, ""):
        debtors = debtors.filter(darea=int(salesman), salesman_user_id__isnull=True)
    if salesman_user not in (None, ""):
        debtors = debtors.filter(salesman_user_id=int(salesman_user))

    area_names = {s["number"]: s["name"] for s in salesmen_for_debtors(debtors)}
    show_postal = address in ("postal", "both")
    show_delivery = address in ("delivery", "both")

    rows = []
    for d in _sort_debtors(debtors, sort):
        key, label = _salesman_of(d, area_names)
        row = {
            "id": d.id,
            "dno": d.dno,
            "name": d.dname,
            "contact": d.dcontact,
            "telephone": d.dtel,
            "vat": d.vatref,
            "salesman_key": key,
            "salesman": label,
        }
        if show_postal:
            row["postal_address"] = _lines(
                d.address_line1, d.address_line2, d.address_line3, d.postal_code
            )
        if show_delivery:
            row["delivery_address"] = _lines(
                d.delivery_address1,
                d.delivery_address2,
                d.delivery_address3,
                d.delivery_address4,
            )
        if include_credit_limit:
            row["credit_limit"] = d.dclimit
        rows.append(row)

    def credit_total(group_rows):
        if not include_credit_limit:
            return None
        return sum((r["credit_limit"] for r in group_rows), ZERO)

    groups = []
    if by_salesman:
        by_key = {}
        for row in rows:
            by_key.setdefault(row["salesman_key"], []).append(row)
        for key, group_rows in by_key.items():
            groups.append(
                {
                    "key": key,
                    "salesman": group_rows[0]["salesman"],
                    "rows": group_rows,
                    "count": len(group_rows),
                    "credit_limit_total": credit_total(group_rows),
                }
            )
        # Salesmen by name; Unallocated always last.
        groups.sort(key=lambda g: (g["key"] == "", g["salesman"].lower()))
    else:
        groups.append(
            {
                "key": "all",
                "salesman": None,
                "rows": rows,
                "count": len(rows),
                "credit_limit_total": credit_total(rows),
            }
        )

    return {
        "address": address,
        "sort": sort,
        "include_credit_limit": include_credit_limit,
        "by_salesman": by_salesman,
        "groups": groups,
        "count": len(rows),
        "credit_limit_total": credit_total(rows),
    }


def address_labels(
    debtors, sort="alpha", salesman_keys=None, start_dno=None, stop_dno=None
):
    """
    Postal address labels for active accounts.

    sort: "alpha" (name) or "numeric". salesman_keys: only accounts whose
    salesman key ('u:<user id>', 'a:<area>', '' for unallocated, see
    _salesman_of) is listed; None = all. start_dno / stop_dno: print from
    the start account to the stop account in the chosen order (either may
    be blank).
    """
    if sort not in ("alpha", "numeric"):
        raise ValueError("sort must be 'alpha' or 'numeric'")
    debtors = debtors.filter(is_active=True)
    area_names = {s["number"]: s["name"] for s in salesmen_for_debtors(debtors)}
    ordered = [
        d
        for d in _sort_debtors(debtors, sort)
        if salesman_keys is None or _salesman_of(d, area_names)[0] in salesman_keys
    ]

    def position(dno, which):
        for i, d in enumerate(ordered):
            if d.dno == dno:
                return i
        raise ValueError(f"{which} account {dno} is not among the selected accounts")

    first = position(start_dno, "Start") if start_dno is not None else 0
    last = position(stop_dno, "Stop") if stop_dno is not None else len(ordered) - 1
    if first > last:
        raise ValueError("The start account comes after the stop account in this order")

    return [
        {
            "dno": d.dno,
            "name": d.dname,
            "contact": d.dcontact,
            "lines": _lines(
                d.address_line1, d.address_line2, d.address_line3, d.postal_code
            ),
        }
        for d in ordered[first : last + 1]
    ]


# Age in days of each stored ageing bucket.
BUCKET_AGES = [
    ("dcrnt", 0),
    ("d30", 30),
    ("d60", 60),
    ("d90", 90),
    ("d120", 120),
    ("d150", 150),
    ("d180", 180),
]
BUCKET_LABELS = {
    0: "Current",
    30: "30 days",
    60: "60 days",
    90: "90 days",
    120: "120 days",
    150: "150 days",
    180: "180+ days",
}


def credit_limit_warning(
    debtors, basis="limit", sort="alpha", salesman=None, salesman_user=None
):
    """
    Accounts needing attention, on one of two bases:

    "limit": the balance owing is over a credit limit (accounts without a
    limit are skipped). "terms": part of the balance is older than the
    account's payment terms - every ageing bucket older than `terms` days
    counts as overdue (30-day terms: 60 days and older).
    """
    if basis not in ("limit", "terms"):
        raise ValueError("basis must be 'limit' or 'terms'")
    if sort not in ("alpha", "numeric"):
        raise ValueError("sort must be 'alpha' or 'numeric'")
    debtors = debtors.filter(is_active=True)
    if salesman not in (None, ""):
        debtors = debtors.filter(darea=int(salesman), salesman_user_id__isnull=True)
    if salesman_user not in (None, ""):
        debtors = debtors.filter(salesman_user_id=int(salesman_user))

    rows = []
    for d in _sort_debtors(debtors, sort):
        balance = d.total_balance
        row = {
            "dno": d.dno,
            "name": d.dname,
            "contact": d.dcontact,
            "telephone": d.dtel,
            "balance": balance,
            "credit_limit": d.dclimit,
            "terms": d.terms,
            "last_payment_amount": d.damtlpd,
            "last_payment_date": d.ddatlpd,
            "blocked": d.blockflag not in ("0", "N", ""),
        }
        if basis == "limit":
            if d.dclimit <= 0 or balance <= d.dclimit:
                continue
            row["over_by"] = balance - d.dclimit
        else:
            overdue = [
                (age, getattr(d, f))
                for f, age in BUCKET_AGES
                if age > d.terms and getattr(d, f) > 0
            ]
            amount = sum((v for _, v in overdue), ZERO)
            if amount <= 0:
                continue
            row["overdue"] = amount
            row["oldest"] = BUCKET_LABELS[max(age for age, _ in overdue)]
        rows.append(row)

    key = "over_by" if basis == "limit" else "overdue"
    return {
        "basis": basis,
        "rows": rows,
        "count": len(rows),
        "totals": {
            "balance": sum((r["balance"] for r in rows), ZERO),
            key: sum((r[key] for r in rows), ZERO),
        },
    }
