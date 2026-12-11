"""
Creditors Reports & Enquiries — read-only, ad hoc aggregation endpoints.

Priority-gap audit: "The entire Reports menu (6 report types) has zero
backend implementation... 5 of 6 Enquiries screens... call unregistered
routes too." The frontend components (frontend/app/dashboard/admin/
creditors/{reports,enquiries}/) were built against a specific, fixed
response shape that was never implemented server-side — this module
supplies exactly that shape.

These are plain function-based views (not ViewSets) because each one
returns a bespoke aggregation payload, not a serialized model list — there
is no single queryset/serializer pair to hang a ViewSet off. All read-only;
no permission tier beyond authentication is needed since none of them
mutate data.
"""

from calendar import monthrange
from collections import defaultdict
from datetime import date as date_cls
from datetime import datetime, timedelta
from decimal import Decimal

from apps.pos.models import Payout as PosPayout
from apps.settings.models import ExpenseCategory
from django.db.models import Count, Prefetch, Q, Sum, prefetch_related_objects
from django.db.models.functions import ExtractMonth
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from .models import (
    Creditor,
    CreditorCreditNote,
    CreditorCreditNoteLineItem,
    CreditorInvoice,
    CreditorInvoiceLineItem,
    CreditorJournal,
    CreditorOpenItem,
    CreditorPayment,
    ExpenseCategoryMonthlyBalance,
    ExpenseCategoryTransaction,
    GoodsReceivedNote,
    OpenItemAllocation,
    SupplierLedgerEntry,
)

MONTH_NAMES = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
]
ZERO = Decimal("0")


def _bool(value, default=False):
    if value is None:
        return default
    return str(value).lower() in ("1", "true", "yes")


def _parse_date(value):
    if not value:
        return None
    if isinstance(value, date_cls):
        return value
    try:
        return datetime.strptime(value, "%Y-%m-%d").date()
    except ValueError:
        return None


def _today():
    return timezone.now().date()


def _account_number_key(number):
    """Sort key for supplier numbers (stored as text): 999 before 1001."""
    number = number.strip()
    return (0, int(number), "") if number.isdigit() else (1, 0, number)


def _accounts_for_report(qs, *, include_zero, sort, start_account="", stop_account=""):
    """
    Accounts a report covers, in print order. The account range is inclusive.
    Raises ValueError for bad options.
    """
    if sort not in ("alpha", "numeric"):
        raise ValueError("sort must be alpha or numeric.")
    first = _account_number_key(start_account) if start_account else None
    last = _account_number_key(stop_account) if stop_account else None
    if first and last and first > last:
        raise ValueError("Start account must not be after stop account.")

    # An inactive supplier that is still owed money belongs in the totals.
    if include_zero:
        qs = qs.filter(Q(is_active=True) | ~Q(total_outstanding_balance=0))
    else:
        qs = qs.exclude(total_outstanding_balance=0)

    creditors = [
        c
        for c in qs.order_by()
        if (first is None or _account_number_key(c.supplier_number) >= first)
        and (last is None or _account_number_key(c.supplier_number) <= last)
    ]
    if sort == "numeric":
        creditors.sort(key=lambda c: _account_number_key(c.supplier_number))
    else:
        creditors.sort(key=lambda c: c.name.lower())
    return creditors


def _balances_dict(obj):
    return {
        "current": obj.balance_current,
        "30_days": obj.balance_30_days,
        "60_days": obj.balance_60_days,
        "90_days": obj.balance_90_days,
        "120_days": obj.balance_120_days,
        "150_days": obj.balance_150_days,
        "180_days": obj.balance_180_days,
        "total": obj.total_outstanding_balance,
    }


# ============================================================================
# REPORTS
# ============================================================================


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def account_details_report(request):
    """
    ?address=  postal (default) | delivery | none
    ?sort=     alpha (default) | numeric
    ?banking=  yes | no (default)
    """
    address = request.query_params.get("address") or "postal"
    sort = request.query_params.get("sort") or "alpha"
    include_banking = _bool(request.query_params.get("banking"))
    if address not in ("postal", "delivery", "none"):
        return Response(
            {"detail": "address must be postal, delivery or none."}, status=400
        )
    if sort not in ("alpha", "numeric"):
        return Response({"detail": "sort must be alpha or numeric."}, status=400)

    creditors = list(Creditor.objects.filter(is_active=True))
    if sort == "numeric":
        creditors.sort(key=lambda c: _account_number_key(c.supplier_number))
    else:
        creditors.sort(key=lambda c: c.name.lower())

    address_prefix = {"postal": "postal", "delivery": "physical"}.get(address)
    accounts = []
    for c in creditors:
        row = {
            "id": c.id,
            "account_number": c.supplier_number,
            "name": c.name,
            "contact_person": c.contact_person,
            "telephone": c.telephone,
            "fax": c.fax,
            "email": c.email,
        }
        if address_prefix:
            lines = [getattr(c, f"{address_prefix}_address_line{n}") for n in (1, 2, 3)]
            row["address"] = [line for line in lines if line]
        if include_banking:
            row["banking_details"] = {
                "bank_name": c.bank_name,
                "branch_code": c.branch_code,
                "account_number": c.account_number,
            }
        accounts.append(row)

    return Response(
        {
            "address": address,
            "sort": sort,
            "include_banking": include_banking,
            "count": len(accounts),
            "accounts": accounts,
        }
    )


def _open_item_reference(item):
    """The supplier's own document number, or whatever reference was captured."""
    if item.grn:
        return item.grn.supplier_invoice_number or item.grn.transaction_reference
    if item.invoice:
        return (
            item.invoice.supplier_invoice_number or item.invoice.transaction_reference
        )
    if item.credit_note:
        return (
            item.credit_note.supplier_credit_note_number
            or item.credit_note.transaction_reference
        )
    if item.journal:
        return item.journal.transaction_reference
    if item.ledger_entry:
        return item.ledger_entry.reference
    return ""


def _outstanding_transactions(creditor):
    """
    Outstanding open items that make up the account balance, oldest first.
    Any part of the balance with no open item behind it (e.g. an imported
    balance brought forward) is listed first, so the rows always add up to
    the account total.
    """
    rows = [
        {
            "date": item.transaction_date.isoformat(),
            "due_date": item.due_date.isoformat() if item.due_date else None,
            "type_label": _TYPE_LABELS.get(
                item.transaction_type, item.transaction_type
            ),
            "transaction_number": item.transaction_number,
            "reference": _open_item_reference(item) or "",
            "amount": item.balance_due,
        }
        for item in creditor.outstanding_items
    ]
    difference = creditor.total_outstanding_balance - sum(
        (r["amount"] for r in rows), ZERO
    )
    if difference:
        rows.insert(
            0,
            {
                "date": None,
                "due_date": None,
                "type_label": "Balance brought forward",
                "transaction_number": "",
                "reference": "",
                "amount": difference,
            },
        )
    return rows


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def age_analysis_report(request):
    """
    ?report=        balances (default) | transactions
    ?sort=          alpha (default) | numeric
    ?include_zero=  yes | no (default)

    report=balances only:
    ?report_date=   YYYY-MM-DD printed on the report (default today). Balances
                    are always the current ones; see balances_as_at.
    ?last_paid=     yes | no (default) — last payment and terms
    ?banking=       yes | no (default) — our account number and supplier banking

    report=transactions only:
    ?start_account= / ?stop_account=  inclusive account number range
    """
    params = request.query_params
    report = params.get("report") or "balances"
    sort = params.get("sort") or "alpha"
    include_zero = _bool(params.get("include_zero"))
    if report not in ("balances", "transactions"):
        return Response(
            {"detail": "report must be balances or transactions."}, status=400
        )
    with_transactions = report == "transactions"

    today = timezone.localdate()
    report_date = today
    include_last_paid = include_banking = False
    start_account = stop_account = ""
    if with_transactions:
        start_account = (params.get("start_account") or "").strip()
        stop_account = (params.get("stop_account") or "").strip()
    else:
        if params.get("report_date"):
            report_date = _parse_date(params["report_date"])
            if report_date is None:
                return Response(
                    {"detail": "report_date must be YYYY-MM-DD."}, status=400
                )
        include_last_paid = _bool(params.get("last_paid"))
        include_banking = _bool(params.get("banking"))

    try:
        creditors = _accounts_for_report(
            Creditor.objects.select_related("credit_terms"),
            include_zero=include_zero,
            sort=sort,
            start_account=start_account,
            stop_account=stop_account,
        )
    except ValueError as e:
        return Response({"detail": str(e)}, status=400)

    if with_transactions:
        prefetch_related_objects(
            creditors,
            Prefetch(
                "open_items",
                queryset=CreditorOpenItem.objects.filter(is_fully_allocated=False)
                .exclude(balance_due=0)
                .select_related(
                    "grn", "invoice", "credit_note", "journal", "ledger_entry"
                )
                .order_by("transaction_date", "id"),
                to_attr="outstanding_items",
            ),
        )

    totals = {key: ZERO for key, _f, _a in _AGE_BUCKETS}
    totals["total"] = ZERO
    accounts = []
    for c in creditors:
        balances = _balances_dict(c)
        for key in totals:
            totals[key] += balances[key]
        row = {
            "id": c.id,
            "account_number": c.supplier_number,
            "name": c.name,
            "balances": balances,
        }
        if include_last_paid:
            row["last_paid_amount"] = c.last_paid_amount
            row["last_paid_date"] = (
                c.last_paid_date.isoformat() if c.last_paid_date else None
            )
            row["terms_days"] = c.get_effective_terms_days()
        if include_banking:
            row["our_account_number"] = c.our_account_number
            row["banking_details"] = {
                "bank_name": c.bank_name,
                "branch_code": c.branch_code,
                "account_number": c.account_number,
            }
        if with_transactions:
            row["transactions"] = _outstanding_transactions(c)
        accounts.append(row)

    return Response(
        {
            "report": report,
            "report_date": report_date.isoformat(),
            "balances_as_at": today.isoformat(),
            "sort": sort,
            "include_zero": include_zero,
            "include_last_paid": include_last_paid,
            "include_banking": include_banking,
            "start_account": start_account,
            "stop_account": stop_account,
            "count": len(accounts),
            "accounts": accounts,
            "totals": totals,
        }
    )


def _remittance_advice(creditor, entries, periods, include_ageing):
    """
    One supplier's remittance. `entries` must hold every transaction from the
    first period's start onwards: the opening balance is worked back from the
    live account balance, so it also holds for accounts whose older history
    was imported as a balance only.
    """
    before_entries = creditor.total_outstanding_balance - sum(
        (e["signed"] for e in entries), ZERO
    )
    sections = []
    for label, start, end in periods:
        opening = before_entries + sum(
            (e["signed"] for e in entries if e["date"] < start), ZERO
        )
        running = opening
        charges = credits = ZERO
        lines = []
        for e in entries:
            if e["date"] < start or (end and e["date"] > end):
                continue
            running += e["signed"]
            increases = e["signed"] >= 0
            if increases:
                charges += e["amount"]
            else:
                credits += e["amount"]
            lines.append(
                {
                    "date": e["date"].isoformat(),
                    "type_label": e["type_label"],
                    "transaction_number": e["transaction_number"],
                    "reference": e["reference"],
                    "additional_reference": e["additional_reference"],
                    "charges": e["amount"] if increases else ZERO,
                    "credits": ZERO if increases else e["amount"],
                    "balance": running,
                }
            )
        sections.append(
            {
                "label": label,
                "opening_balance": opening,
                "lines": lines,
                "total_charges": charges,
                "total_credits": credits,
                "closing_balance": running,
            }
        )

    postal, physical = (
        [
            line
            for n in (1, 2, 3)
            if (line := getattr(creditor, f"{prefix}_address_line{n}"))
        ]
        for prefix in ("postal", "physical")
    )
    return {
        "supplier": {
            "id": creditor.id,
            "account_number": creditor.supplier_number,
            "name": creditor.name,
            "our_account_number": creditor.our_account_number,
            "address": postal or physical,
        },
        "sections": sections,
        "ageing": _balances_dict(creditor) if include_ageing else None,
    }


def _month_end(first_day):
    return first_day.replace(day=monthrange(first_day.year, first_day.month)[1])


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def remittance_advices_report(request):
    """
    ?type=current (default) — this month's transactions, one advice per account
        ?remittance_date=     YYYY-MM-DD printed on the advice (default today)
        ?additional_reference= yes | no (default)
        ?include_zero=        yes | no (default)
        ?sort=                alpha (default) | numeric
        ?start_account= / ?stop_account=  inclusive account number range
    ?type=historical — one account, any dates, every period
        ?supplier_id= &start_date= &end_date=
    ?type=monthly — one account, a section per completed month
        ?supplier_id= &start_month= &end_month=   YYYY-MM
        ?include_current=     yes | no (default) — current period at the bottom
    """
    params = request.query_params
    type_ = params.get("type") or "current"
    today = timezone.localdate()
    current_start = today.replace(day=1)
    # No end date: anything already captured for later is part of the balance.
    current_period = ("Current period", current_start, None)
    remittance_date = today
    include_additional = False

    def bad(detail):
        return Response({"detail": detail}, status=400)

    if type_ == "current":
        if params.get("remittance_date"):
            remittance_date = _parse_date(params["remittance_date"])
            if remittance_date is None:
                return bad("remittance_date must be YYYY-MM-DD.")
        include_additional = _bool(params.get("additional_reference"))
        try:
            creditors = _accounts_for_report(
                Creditor.objects.all(),
                include_zero=_bool(params.get("include_zero")),
                sort=params.get("sort") or "alpha",
                start_account=(params.get("start_account") or "").strip(),
                stop_account=(params.get("stop_account") or "").strip(),
            )
        except ValueError as e:
            return bad(str(e))
        periods = [current_period]
        include_ageing = True
    elif type_ in ("historical", "monthly"):
        creditor = _get_creditor(request)
        if creditor is None:
            return bad("Select a creditor account.")
        creditors = [creditor]
        include_ageing = False
        if type_ == "historical":
            start = _parse_date(params.get("start_date"))
            end = _parse_date(params.get("end_date"))
            if start is None or end is None:
                return bad("start_date and end_date are required (YYYY-MM-DD).")
            if start > end:
                return bad("Start date must be on or before the end date.")
            periods = [(f"{start.isoformat()} to {end.isoformat()}", start, end)]
        else:
            start = _parse_date(f"{params.get('start_month', '')}-01")
            end = _parse_date(f"{params.get('end_month', '')}-01")
            if start is None or end is None:
                return bad("start_month and end_month are required (YYYY-MM).")
            if start > end:
                return bad("Start month must be on or before the end month.")
            if end >= current_start:
                return bad(
                    "End month must be a completed month. "
                    "Use include current period for this month."
                )
            periods = []
            month = start
            while month <= end:
                last_day = _month_end(month)
                label = f"{MONTH_NAMES[month.month - 1]} {month.year}"
                periods.append((label, month, last_day))
                month = last_day + timedelta(days=1)
            if _bool(params.get("include_current")):
                periods.append(current_period)
                include_ageing = True
    else:
        return bad("type must be current, historical or monthly.")

    entries = _entries_by_supplier([c.id for c in creditors], periods[0][1])
    advices = [
        _remittance_advice(c, entries[c.id], periods, include_ageing) for c in creditors
    ]
    return Response(
        {
            "type": type_,
            "remittance_date": remittance_date.isoformat(),
            "include_additional_reference": include_additional,
            "count": len(advices),
            "advices": advices,
        }
    )


_TRANSACTION_MODELS = [
    (GoodsReceivedNote, "GRN"),
    (CreditorInvoice, "Invoice"),
    (CreditorCreditNote, "Credit Note"),
    (CreditorPayment, "Payment"),
    (CreditorJournal, "Journal"),
]


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def transactions_report(request):
    start_date = request.query_params.get("start_date")
    end_date = request.query_params.get("end_date")
    report_type = request.query_params.get("report_type", "detailed")

    rows = []
    for model, type_label in _TRANSACTION_MODELS:
        qs = model.objects.select_related("creditor")
        if start_date:
            qs = qs.filter(transaction_date__gte=start_date)
        if end_date:
            qs = qs.filter(transaction_date__lte=end_date)
        for t in qs:
            total = t.total_amount
            vat = getattr(t, "total_vat", ZERO) or ZERO
            rows.append(
                {
                    "date": t.transaction_date.isoformat(),
                    "supplier": t.creditor.name,
                    "type": type_label,
                    "amount_vat_exclusive": total - vat,
                    "amount_vat": vat,
                    "amount_total": total,
                }
            )
    rows.sort(key=lambda r: r["date"])

    totals = {
        "amount_vat_exclusive": sum((r["amount_vat_exclusive"] for r in rows), ZERO),
        "amount_vat": sum((r["amount_vat"] for r in rows), ZERO),
        "amount_total": sum((r["amount_total"] for r in rows), ZERO),
        "transaction_count": len(rows),
    }

    return Response(
        {
            "report_title": "Creditors Transactions",
            "period_from": start_date,
            "period_to": end_date,
            "totals": totals,
            "transactions": [] if report_type == "totals_only" else rows,
        }
    )


def _captured_expense_tax(transactions):
    """
    Tax on each expense posting, as {posting id: tax}.

    Postings captured in the app don't store their tax (only DBF imports do),
    so it is read from the invoice / credit note line the posting came from.
    Don't "fix" this by storing it: the VAT report adds invoice VAT and posting
    VAT together, so it would claim the same input VAT twice.
    """
    missing = [t for t in transactions if not t.input_vat_amount]
    numbers = {t.transaction_number for t in missing}
    line_tax = defaultdict(list)
    for number, category_id, amount, tax in (
        CreditorInvoiceLineItem.objects.filter(invoice__transaction_number__in=numbers)
        .order_by("id")
        .values_list(
            "invoice__transaction_number", "expense_category_id", "amount", "tax_amount"
        )
    ):
        line_tax[(number, category_id, amount)].append(tax)
    for number, category_id, amount, tax in (
        CreditorCreditNoteLineItem.objects.filter(
            credit_note__transaction_number__in=numbers, expense_category__isnull=False
        )
        .order_by("id")
        .values_list(
            "credit_note__transaction_number",
            "expense_category_id",
            "line_subtotal",
            "tax_amount",
        )
    ):
        line_tax[(number, category_id, -amount)].append(-tax)

    result = {t.id: t.input_vat_amount for t in transactions}
    for t in sorted(missing, key=lambda t: t.id):
        taxes = line_tax.get(
            (t.transaction_number, t.expense_category_id, t.amount_exclusive)
        )
        if taxes:
            result[t.id] = taxes.pop(0)
    return result


def _expense_rows(start_date, end_date, first=None, last=None):
    """Expense postings in a date and category-number range, oldest first."""
    qs = _apply_date_range(
        ExpenseCategoryTransaction.objects.select_related(
            "expense_category", "creditor"
        ),
        start_date,
        end_date,
    )
    if first is not None:
        qs = qs.filter(expense_category__number__gte=first)
    if last is not None:
        qs = qs.filter(expense_category__number__lte=last)
    transactions = list(qs.order_by("transaction_date", "transaction_number", "id"))
    taxes = _captured_expense_tax(transactions)
    return [
        {
            "date": t.transaction_date.isoformat(),
            "transaction_number": t.transaction_number,
            "supplier_name": t.creditor.name,
            "category_number": t.expense_category.number,
            "category_name": t.expense_category.name,
            "value": t.amount_exclusive,
            "tax": taxes[t.id],
            "total": t.amount_exclusive + taxes[t.id],
        }
        for t in transactions
    ]


def _expense_group(rows, category=None):
    return {
        "category": category,
        "transactions": rows,
        **{key: sum((r[key] for r in rows), ZERO) for key in ("value", "tax", "total")},
    }


def _expense_groups_by_category(rows):
    by_category = defaultdict(list)
    for r in rows:
        by_category[(r["category_number"], r["category_name"])].append(r)
    return [
        _expense_group(by_category[key], {"number": key[0], "name": key[1]})
        for key in sorted(by_category)
    ]


def _expense_months(year, last_month):
    """
    {category id: [January .. last_month expense value, excluding tax]}.

    A month with postings uses them; otherwise the stored monthly total, which
    is all there is for months imported without their transactions.
    """
    posted = {
        (row["expense_category_id"], row["month"]): row["value"]
        for row in ExpenseCategoryTransaction.objects.filter(
            transaction_date__year=year
        )
        .annotate(month=ExtractMonth("transaction_date"))
        .order_by()
        .values("expense_category_id", "month")
        .annotate(value=Sum("amount_exclusive"))
    }
    stored = {
        b.expense_category_id: b
        for b in ExpenseCategoryMonthlyBalance.objects.filter(year=year)
    }
    months = {}
    for category_id in {key[0] for key in posted} | set(stored):
        balance = stored.get(category_id)
        months[category_id] = [
            posted.get((category_id, m), balance.get_month(m) if balance else ZERO)
            for m in range(1, last_month + 1)
        ]
    return months


def _expense_categories_for_report(sort, used_ids, include_zero, first, last):
    """Categories with expenses, plus unused creditor ones when include_zero."""
    wanted = Q(pk__in=used_ids)
    if include_zero:
        wanted |= Q(is_active=True, category_type__in=["BOTH", "CREDITORS"])
    qs = ExpenseCategory.objects.filter(wanted)
    if first is not None:
        qs = qs.filter(number__gte=first)
    if last is not None:
        qs = qs.filter(number__lte=last)
    if sort == "numeric":
        return list(qs.order_by("number"))
    return sorted(qs, key=lambda c: c.name.lower())


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def expense_tax_report(request):
    """
    ?report=tax_analysis (default) — MTD value, MTD tax and YTD value
        ?report_date=    YYYY-MM-DD; its month is the MTD month (default today)
        ?sort=           alpha (default) | numeric
        ?include_zero=   yes | no (default)
        ?start_category= / ?stop_category=  inclusive category number range
    ?report=ytd — value per month, January to the current month
        ?sort= &include_zero=
    ?report=detailed — transactions
        ?order=chronological (default) &start_date= &end_date=
        ?order=category &start_category= &stop_category=   (current month)
    ?report=by_date — by category
        ?period=current (default, dates in this month) | historical (any dates)
        ?start_date= &end_date= &start_category= &stop_category=
        ?output=detailed (default) | totals
    """
    params = request.query_params
    report = params.get("report") or "tax_analysis"
    today = timezone.localdate()

    def bad(detail):
        return Response({"detail": detail}, status=400)

    def choice(name, *options):
        value = params.get(name) or options[0]
        if value not in options:
            raise ValueError(f"{name} must be one of: {', '.join(options)}.")
        return value

    def category_number(name):
        value = (params.get(name) or "").strip()
        if not value:
            return None
        if not value.isdecimal():
            raise ValueError(f"{name} must be a category number.")
        return int(value)

    def date_range():
        start = _parse_date(params.get("start_date"))
        end = _parse_date(params.get("end_date"))
        if start is None or end is None:
            raise ValueError("start_date and end_date are required (YYYY-MM-DD).")
        if start > end:
            raise ValueError("Start date must be on or before the end date.")
        return start, end

    try:
        choice("report", "tax_analysis", "ytd", "detailed", "by_date")
        sort = choice("sort", "alpha", "numeric")
        order = choice("order", "chronological", "category")
        period = choice("period", "current", "historical")
        output = choice("output", "detailed", "totals")
        first = category_number("start_category")
        last = category_number("stop_category")
        if first is not None and last is not None and first > last:
            raise ValueError("Start category must not be after stop category.")
        if report == "by_date" or (report == "detailed" and order == "chronological"):
            start, end = date_range()
            if (
                report == "by_date"
                and period == "current"
                and not (today.replace(day=1) <= start and end <= _month_end(today))
            ):
                raise ValueError(
                    "Current period dates must be in this month. "
                    "Use historical for other dates."
                )
        else:
            start, end = today.replace(day=1), _month_end(today)
        report_date = today
        if report == "tax_analysis" and params.get("report_date"):
            report_date = _parse_date(params["report_date"])
            if report_date is None:
                raise ValueError("report_date must be YYYY-MM-DD.")
    except ValueError as e:
        return bad(str(e))

    if report in ("detailed", "by_date"):
        if report == "detailed" and order == "chronological":
            first = last = None
        rows = _expense_rows(start, end, first, last)
        if report == "detailed" and order == "chronological":
            groups = [_expense_group(rows)] if rows else []
        else:
            groups = _expense_groups_by_category(rows)
        totals = {
            key: sum((g[key] for g in groups), ZERO)
            for key in ("value", "tax", "total")
        }
        if report == "by_date" and output == "totals":
            for g in groups:
                g["transactions"] = []
        return Response(
            {
                "report": report,
                "start_date": start.isoformat(),
                "end_date": end.isoformat(),
                "groups": groups,
                "totals": totals,
            }
        )

    include_zero = _bool(params.get("include_zero"))
    months = _expense_months(report_date.year, report_date.month)

    if report == "ytd":
        rows = []
        for c in _expense_categories_for_report(
            sort, months.keys(), include_zero, None, None
        ):
            values = months.get(c.id) or [ZERO] * report_date.month
            if include_zero or any(values):
                rows.append(
                    {
                        "number": c.number,
                        "name": c.name,
                        "months": values,
                        "total": sum(values, ZERO),
                    }
                )
        return Response(
            {
                "report": report,
                "year": report_date.year,
                "months": MONTH_NAMES[: report_date.month],
                "rows": rows,
                "totals": {
                    "months": [
                        sum((r["months"][i] for r in rows), ZERO)
                        for i in range(report_date.month)
                    ],
                    "total": sum((r["total"] for r in rows), ZERO),
                },
            }
        )

    month_tax = defaultdict(lambda: ZERO)
    for r in _expense_rows(report_date.replace(day=1), _month_end(report_date)):
        month_tax[r["category_number"]] += r["tax"]
    rows = []
    for c in _expense_categories_for_report(
        sort, months.keys(), include_zero, first, last
    ):
        values = months.get(c.id) or [ZERO]
        row = {
            "number": c.number,
            "name": c.name,
            "mtd_value": values[-1],
            "mtd_tax": month_tax[c.number],
            "ytd_value": sum(values, ZERO),
        }
        if include_zero or row["mtd_value"] or row["mtd_tax"] or row["ytd_value"]:
            rows.append(row)
    return Response(
        {
            "report": report,
            "report_date": report_date.isoformat(),
            "rows": rows,
            "totals": {
                key: sum((r[key] for r in rows), ZERO)
                for key in ("mtd_value", "mtd_tax", "ytd_value")
            },
        }
    )


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def payouts_report(request):
    start_date = request.query_params.get("start_date")
    end_date = request.query_params.get("end_date")

    creditor_qs = CreditorPayment.objects.select_related("creditor")
    pos_qs = PosPayout.objects.all()
    if start_date:
        creditor_qs = creditor_qs.filter(transaction_date__gte=start_date)
        pos_qs = pos_qs.filter(payout_date__gte=start_date)
    if end_date:
        creditor_qs = creditor_qs.filter(transaction_date__lte=end_date)
        pos_qs = pos_qs.filter(payout_date__lte=end_date)

    payouts = []
    creditor_total = ZERO
    for p in creditor_qs:
        creditor_total += p.amount_paid
        payouts.append(
            {
                "date": p.transaction_date.isoformat(),
                "supplier": p.creditor.name,
                "reference": p.transaction_reference or p.transaction_number,
                "source": "Creditors",
                "amount": p.amount_paid,
            }
        )

    pos_total = ZERO
    for p in pos_qs:
        pos_total += p.amount
        payouts.append(
            {
                "date": p.payout_date.isoformat(),
                "supplier": p.payee,
                "reference": p.reference,
                "source": "POS",
                "amount": p.amount,
            }
        )
    payouts.sort(key=lambda r: r["date"])

    return Response(
        {
            "report_title": "Payouts Report",
            "period_from": start_date,
            "period_to": end_date,
            "totals": {
                "creditor_payouts": creditor_total,
                "pos_payouts": pos_total,
                "total_payouts": creditor_total + pos_total,
                "payout_count": len(payouts),
            },
            "payouts": payouts,
        }
    )


# ============================================================================
# ENQUIRIES
# ============================================================================

_ALL_ENTRY_TYPES = [
    "INVOICE_STOCK",
    "INVOICE_EXPENSE",
    "CREDIT_STOCK",
    "CREDIT_EXPENSE",
    "PAYMENT",
    "SETTLEMENT_DISCOUNT",
    "DEBIT_JOURNAL",
    "CREDIT_JOURNAL",
]


def _scroll_row(date_, number, type_, supplier, net, vat, total):
    return {
        "date": date_.isoformat(),
        "transaction_number": number,
        "transaction_type": type_,
        "supplier_name": supplier,
        "net_amount": net,
        "vat_amount": vat,
        "total_amount": total,
    }


def _apply_date_range(qs, start_date, end_date, field="transaction_date"):
    if start_date:
        qs = qs.filter(**{f"{field}__gte": start_date})
    if end_date:
        qs = qs.filter(**{f"{field}__lte": end_date})
    return qs


def _scroll_rows(entry_type, start_date, end_date):
    rows = []
    if entry_type == "INVOICE_STOCK":
        for t in _apply_date_range(
            GoodsReceivedNote.objects.select_related("creditor"), start_date, end_date
        ):
            rows.append(
                _scroll_row(
                    t.transaction_date,
                    t.transaction_number,
                    entry_type,
                    t.creditor.name,
                    t.subtotal,
                    t.total_vat,
                    t.total_amount,
                )
            )
    elif entry_type == "INVOICE_EXPENSE":
        for t in _apply_date_range(
            CreditorInvoice.objects.select_related("creditor"), start_date, end_date
        ):
            rows.append(
                _scroll_row(
                    t.transaction_date,
                    t.transaction_number,
                    entry_type,
                    t.creditor.name,
                    t.subtotal,
                    t.total_vat,
                    t.total_amount,
                )
            )
    elif entry_type == "CREDIT_STOCK":
        for t in _apply_date_range(
            CreditorCreditNote.objects.select_related("creditor"), start_date, end_date
        ):
            rows.append(
                _scroll_row(
                    t.transaction_date,
                    t.transaction_number,
                    entry_type,
                    t.creditor.name,
                    t.subtotal,
                    t.total_vat,
                    t.total_amount,
                )
            )
    elif entry_type == "CREDIT_EXPENSE":
        # No distinct expense credit-note model exists in this schema —
        # expense corrections are posted as CreditorJournal credit journals.
        pass
    elif entry_type == "PAYMENT":
        for t in _apply_date_range(
            CreditorPayment.objects.select_related("creditor"), start_date, end_date
        ):
            rows.append(
                _scroll_row(
                    t.transaction_date,
                    t.transaction_number,
                    entry_type,
                    t.creditor.name,
                    t.amount_paid,
                    ZERO,
                    t.amount_paid,
                )
            )
    elif entry_type == "SETTLEMENT_DISCOUNT":
        allocations = OpenItemAllocation.objects.filter(
            settlement_discount__gt=0
        ).select_related("payment__creditor")
        allocations = _apply_date_range(
            allocations, start_date, end_date, field="payment__transaction_date"
        )
        for a in allocations:
            rows.append(
                _scroll_row(
                    a.payment.transaction_date,
                    a.payment.transaction_number,
                    entry_type,
                    a.payment.creditor.name,
                    a.settlement_discount,
                    ZERO,
                    a.settlement_discount,
                )
            )
    elif entry_type in ("DEBIT_JOURNAL", "CREDIT_JOURNAL"):
        jtype = "DJ" if entry_type == "DEBIT_JOURNAL" else "CJ"
        qs = CreditorJournal.objects.filter(journal_type=jtype).select_related(
            "creditor"
        )
        for t in _apply_date_range(qs, start_date, end_date):
            rows.append(
                _scroll_row(
                    t.transaction_date,
                    t.transaction_number,
                    entry_type,
                    t.creditor.name,
                    t.journal_amount,
                    ZERO,
                    t.journal_amount,
                )
            )
    return rows


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def transaction_scroll_enquiry(request):
    start_date = request.query_params.get("start_date")
    end_date = request.query_params.get("end_date")
    enquiry_type = request.query_params.get("enquiry_type", "scroll")
    entry_types = request.query_params.getlist("entry_types") or _ALL_ENTRY_TYPES

    all_rows = []
    for entry_type in entry_types:
        all_rows.extend(_scroll_rows(entry_type, start_date, end_date))
    all_rows.sort(key=lambda r: r["date"])

    grand_total = {
        "count": len(all_rows),
        "total_exclusive": sum((r["net_amount"] for r in all_rows), ZERO),
        "total_vat": sum((r["vat_amount"] for r in all_rows), ZERO),
        "total_inclusive": sum((r["total_amount"] for r in all_rows), ZERO),
    }

    if enquiry_type == "totals":
        by_type = {}
        for r in all_rows:
            bucket = by_type.setdefault(
                r["transaction_type"],
                {
                    "transaction_type": r["transaction_type"],
                    "count": 0,
                    "total_exclusive": ZERO,
                    "total_vat": ZERO,
                    "total_inclusive": ZERO,
                },
            )
            bucket["count"] += 1
            bucket["total_exclusive"] += r["net_amount"]
            bucket["total_vat"] += r["vat_amount"]
            bucket["total_inclusive"] += r["total_amount"]
        return Response({"totals": list(by_type.values()), "grand_total": grand_total})

    return Response(
        {"count": len(all_rows), "transactions": all_rows, "grand_total": grand_total}
    )


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def expenditure_totals_enquiry(request):
    today = _today()
    year = int(request.query_params.get("year") or today.year)
    month = int(request.query_params.get("month") or today.month)

    agg = ExpenseCategoryTransaction.objects.filter(
        transaction_date__year=year, transaction_date__month=month
    ).aggregate(
        excl=Sum("amount_exclusive"), vat=Sum("input_vat_amount"), cnt=Count("id")
    )
    excl = agg["excl"] or ZERO
    vat = agg["vat"] or ZERO

    return Response(
        {
            "expenditure": {
                "total_exclusive": excl,
                "total_vat": vat,
                "total_inclusive": excl + vat,
            },
            "transaction_count": agg["cnt"] or 0,
        }
    )


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def expense_category_totals_enquiry(request):
    today = _today()
    year = int(request.query_params.get("year") or today.year)
    month = int(request.query_params.get("month") or today.month)

    agg = (
        ExpenseCategoryTransaction.objects.filter(
            transaction_date__year=year, transaction_date__month=month
        )
        .values("expense_category__name")
        .annotate(excl=Sum("amount_exclusive"), vat=Sum("input_vat_amount"))
        .order_by("expense_category__name")
    )

    categories = []
    grand_excl = ZERO
    grand_vat = ZERO
    for row in agg:
        excl = row["excl"] or ZERO
        vat = row["vat"] or ZERO
        grand_excl += excl
        grand_vat += vat
        categories.append(
            {
                "category_name": row["expense_category__name"],
                "mtd_exclusive": excl,
                "mtd_vat": vat,
                "mtd_inclusive": excl + vat,
            }
        )

    return Response(
        {
            "categories": categories,
            "grand_total": {
                "exclusive": grand_excl,
                "vat": grand_vat,
                "inclusive": grand_excl + grand_vat,
            },
        }
    )


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def expense_category_details_enquiry(request):
    category_id = request.query_params.get("category_id")
    today = _today()
    year = int(request.query_params.get("year") or today.year)
    month = int(request.query_params.get("month") or today.month)
    if not category_id:
        return Response({"detail": "category_id query param required."}, status=400)

    category = get_object_or_404(ExpenseCategory, pk=category_id)
    qs = (
        ExpenseCategoryTransaction.objects.filter(
            expense_category_id=category_id,
            transaction_date__year=year,
            transaction_date__month=month,
        )
        .select_related("creditor")
        .order_by("transaction_date")
    )

    details = []
    excl_total = ZERO
    vat_total = ZERO
    for t in qs:
        excl_total += t.amount_exclusive
        vat_total += t.input_vat_amount
        details.append(
            {
                "date": t.transaction_date.isoformat(),
                "transaction_number": t.transaction_number,
                "supplier_name": t.creditor.name,
                "description": category.name,
                "amount_exclusive": t.amount_exclusive,
                "tax_amount": t.input_vat_amount,
                "amount_inclusive": t.amount_inclusive,
            }
        )

    return Response(
        {
            "category": {"name": category.name},
            "totals": {
                "exclusive": excl_total,
                "vat": vat_total,
                "inclusive": excl_total + vat_total,
            },
            "details": details,
        }
    )


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def monthly_expense_details_enquiry(request):
    category_id = request.query_params.get("category_id")
    year = int(request.query_params.get("year") or _today().year)
    if not category_id:
        return Response({"detail": "category_id query param required."}, status=400)

    category = get_object_or_404(ExpenseCategory, pk=category_id)
    balance = ExpenseCategoryMonthlyBalance.objects.filter(
        expense_category_id=category_id, year=year
    ).first()

    monthly_values = [balance.get_month(m) if balance else ZERO for m in range(1, 13)]
    year_total = sum(monthly_values, ZERO)

    monthly_data = []
    for i, value in enumerate(monthly_values, start=1):
        percentage = (value / year_total * 100) if year_total else ZERO
        monthly_data.append(
            {
                "month": MONTH_NAMES[i - 1],
                "month_number": i,
                "exclusive": value,
                "percentage": percentage.quantize(Decimal("0.01")),
            }
        )

    return Response(
        {
            "category": {"id": category.id, "name": category.name},
            "year": year,
            "monthly_data": monthly_data,
            "year_total": year_total,
        }
    )


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def purchase_history_enquiry(request):
    """
    Purchases per supplier for ?year=, as a year total plus January..December.

    ?purchase_type=
      stock (default) — net stock purchases, excl VAT: GRN subtotals less
                        stock-line credit notes (returns to supplier).
      all             — all purchases incl VAT: GRNs + expense invoices less
                        all credit notes.
    ?sort_by= supplier_number (default) | name | total_purchases

    Imported legacy ledger rows (SupplierLedgerEntry) for the year are
    included unless the same (type, number) exists natively.
    """
    try:
        year = int(request.query_params.get("year") or _today().year)
    except ValueError:
        return Response({"detail": "year must be a number."}, status=400)
    purchase_type = request.query_params.get("purchase_type") or "stock"
    if purchase_type not in ("stock", "all"):
        return Response({"detail": "purchase_type must be stock or all."}, status=400)
    sort_by = request.query_params.get("sort_by", "supplier_number")
    stock_only = purchase_type == "stock"

    suppliers = {}

    def add(creditor_id, number, name, month, amount):
        if not amount:
            return
        row = suppliers.setdefault(
            creditor_id,
            {
                "creditor_id": creditor_id,
                "supplier_number": number,
                "supplier_name": name,
                "total_purchases": ZERO,
                "months": [ZERO] * 12,
            },
        )
        row["months"][month - 1] += amount
        row["total_purchases"] += amount

    month_fields = ("creditor_id", "creditor__supplier_number", "creditor__name")

    # Purchases (+)
    purchase_models = (
        (GoodsReceivedNote,)
        if stock_only
        else (
            GoodsReceivedNote,
            CreditorInvoice,
        )
    )
    value_field = "subtotal" if stock_only else "total_amount"
    for model in purchase_models:
        agg = (
            model.objects.filter(transaction_date__year=year)
            .annotate(month=ExtractMonth("transaction_date"))
            .values(*month_fields, "month")
            .annotate(amount=Sum(value_field))
            .order_by()
        )
        for r in agg:
            add(
                r["creditor_id"],
                r["creditor__supplier_number"],
                r["creditor__name"],
                r["month"],
                r["amount"] or ZERO,
            )

    # Returns (-)
    if stock_only:
        returns = (
            CreditorCreditNoteLineItem.objects.filter(
                stock_item__isnull=False,
                credit_note__transaction_date__year=year,
            )
            .annotate(month=ExtractMonth("credit_note__transaction_date"))
            .values(
                "credit_note__creditor_id",
                "credit_note__creditor__supplier_number",
                "credit_note__creditor__name",
                "month",
            )
            .annotate(amount=Sum("line_subtotal"))
            .order_by()
        )
        for r in returns:
            add(
                r["credit_note__creditor_id"],
                r["credit_note__creditor__supplier_number"],
                r["credit_note__creditor__name"],
                r["month"],
                -(r["amount"] or ZERO),
            )
    else:
        returns = (
            CreditorCreditNote.objects.filter(transaction_date__year=year)
            .annotate(month=ExtractMonth("transaction_date"))
            .values(*month_fields, "month")
            .annotate(amount=Sum("total_amount"))
            .order_by()
        )
        for r in returns:
            add(
                r["creditor_id"],
                r["creditor__supplier_number"],
                r["creditor__name"],
                r["month"],
                -(r["amount"] or ZERO),
            )

    # Imported legacy history
    native_keys = set()
    for model in (GoodsReceivedNote, CreditorInvoice, CreditorCreditNote):
        native_keys.update(
            model.objects.filter(transaction_date__year=year).values_list(
                "transaction_type", "transaction_number"
            )
        )
    legacy_types = {"GR": 1, "CN": -1} if stock_only else {"GR": 1, "IN": 1, "CN": -1}
    legacy = (
        SupplierLedgerEntry.objects.filter(
            transaction_date__year=year, transaction_type__in=list(legacy_types)
        )
        .select_related("creditor")
        .order_by()
    )
    for e in legacy:
        if (e.transaction_type, e.transaction_number) in native_keys:
            continue
        value = abs((e.subtotal if stock_only else e.total_amount) or ZERO)
        add(
            e.creditor_id,
            e.creditor.supplier_number,
            e.creditor.name,
            e.transaction_date.month,
            value * legacy_types[e.transaction_type],
        )

    purchases = list(suppliers.values())
    if sort_by == "total_purchases":
        purchases.sort(key=lambda r: r["total_purchases"], reverse=True)
    elif sort_by == "name":
        purchases.sort(key=lambda r: r["supplier_name"].lower())
    else:
        sort_by = "supplier_number"
        purchases.sort(key=lambda r: _account_number_key(r["supplier_number"]))

    month_totals = [sum((p["months"][i] for p in purchases), ZERO) for i in range(12)]
    return Response(
        {
            "year": year,
            "purchase_type": purchase_type,
            "purchase_type_label": (
                "Net Stock Purchases (excl VAT)"
                if stock_only
                else "All Purchases (incl VAT)"
            ),
            "sorted_by": sort_by,
            "month_names": MONTH_NAMES,
            "purchases": purchases,
            "summary": {
                "total_purchases": sum(month_totals, ZERO),
                "months": month_totals,
            },
            "supplier_count": len(purchases),
        }
    )


# ----------------------------------------------------------------------------
# Individual Account Enquiry
# ----------------------------------------------------------------------------

# Effect of each STYPE on the amount we owe the supplier. GR/IN/DJ raise it;
# PY/CN/CJ reduce it (see signals.creditor_journal_post_save for DJ/CJ).
_INCREASES_BALANCE = {"GR", "IN", "DJ"}
_PURCHASE_TYPES = {"GR", "IN"}
_TYPE_LABELS = dict(SupplierLedgerEntry.STYPE_CHOICES)
_TYPE_LABELS.update({"GR": "Goods Received", "IN": "Invoice", "DS": "Discount"})
_NATIVE_TXN_MODELS = (
    GoodsReceivedNote,
    CreditorInvoice,
    CreditorCreditNote,
    CreditorPayment,
    CreditorJournal,
)


def _get_creditor(request):
    """Resolve ?supplier_id= (primary key) or ?supplier_number=."""
    supplier_id = request.query_params.get("supplier_id")
    supplier_number = request.query_params.get("supplier_number")
    if supplier_id:
        return get_object_or_404(Creditor, pk=supplier_id)
    if supplier_number:
        return get_object_or_404(Creditor, supplier_number=supplier_number.strip())
    return None


def _supplier_entries(creditor, start_date=None, end_date=None):
    """Every transaction on one supplier account; see _entries_by_supplier."""
    return _entries_by_supplier([creditor.id], start_date, end_date)[creditor.id]


def _entries_by_supplier(creditor_ids, start_date=None, end_date=None):
    """
    {creditor id: every transaction on the account as flat rows, oldest first}.

    Combines the native transaction models with the imported legacy ledger
    (SupplierLedgerEntry, from suptran.dbf). A legacy row whose
    (type, number) also exists natively is skipped so nothing is counted
    twice. Amounts are positive; `signed` carries the effect on the balance
    owed. A payment's settlement discount is emitted as its own "DS" row
    because it reduces the balance as well as the cash paid.
    """
    rows = {creditor_id: [] for creditor_id in creditor_ids}
    seen = set()

    for model in _NATIVE_TXN_MODELS:
        qs = _apply_date_range(
            model.objects.filter(creditor__in=creditor_ids), start_date, end_date
        )
        for t in qs:
            seen.add((t.creditor_id, t.transaction_type, t.transaction_number))
            if isinstance(t, CreditorPayment):
                amount = t.amount_paid or ZERO
                vat = ZERO
            else:
                amount = t.total_amount or ZERO
                vat = getattr(t, "total_vat", ZERO) or ZERO
            reference = (
                getattr(t, "supplier_invoice_number", "")
                or getattr(t, "supplier_credit_note_number", "")
                or t.transaction_reference
            )
            rows[t.creditor_id].append(
                _entry_row(
                    t.transaction_date,
                    t.transaction_type,
                    t.transaction_number,
                    reference,
                    amount,
                    vat,
                    t.id,
                    t.additional_reference,
                )
            )
            discount = getattr(t, "settlement_discount_amount", ZERO) or ZERO
            if isinstance(t, CreditorPayment) and discount > 0:
                rows[t.creditor_id].append(
                    _entry_row(
                        t.transaction_date,
                        "DS",
                        t.transaction_number,
                        "Settlement discount",
                        discount,
                        ZERO,
                        t.id,
                    )
                )

    legacy = _apply_date_range(
        SupplierLedgerEntry.objects.filter(creditor__in=creditor_ids),
        start_date,
        end_date,
    ).order_by()
    for e in legacy:
        if (e.creditor_id, e.transaction_type, e.transaction_number) in seen:
            continue
        rows[e.creditor_id].append(
            _entry_row(
                e.transaction_date,
                e.transaction_type,
                e.transaction_number,
                e.reference,
                abs(e.total_amount or ZERO),
                abs(e.vat_amount or ZERO),
                None,
            )
        )

    for entries in rows.values():
        entries.sort(key=lambda r: (r["date"], r["_seq"], r["transaction_number"]))
    return rows


def _entry_row(
    date_, type_, number, reference, amount, vat, pk, additional_reference=""
):
    increases = type_ in _INCREASES_BALANCE
    return {
        "date": date_,
        "transaction_type": type_,
        "type_label": _TYPE_LABELS.get(type_, type_),
        "transaction_number": number,
        "reference": reference or "",
        "additional_reference": additional_reference,
        "net_amount": amount - vat,
        "vat_amount": vat,
        "amount": amount,
        "signed": amount if increases else -amount,
        "id": pk,
        # Same-day ordering: charges before payments/credits.
        "_seq": 0 if increases else 1,
    }


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def individual_account_enquiry(request):
    if not (
        request.query_params.get("supplier_id")
        or request.query_params.get("supplier_number")
    ):
        return Response({"detail": "supplier_id query param required."}, status=400)
    show_archive = _bool(request.query_params.get("show_archive"))
    creditor = _get_creditor(request)

    statistics = {
        "amount_last_paid": creditor.last_paid_amount,
        "date_last_paid": (
            creditor.last_paid_date.isoformat() if creditor.last_paid_date else None
        ),
        "purchases_mtd": creditor.purchases_mtd,
        "purchases_ytd": creditor.purchases_ytd,
    }

    recent = []
    for model in _NATIVE_TXN_MODELS:
        for t in model.objects.filter(creditor=creditor).order_by("-transaction_date")[
            :20
        ]:
            total = t.total_amount
            vat = getattr(t, "total_vat", ZERO) or ZERO
            recent.append(
                {
                    "transaction_date": t.transaction_date.isoformat(),
                    "transaction_number": t.transaction_number,
                    "transaction_type": t.transaction_type,
                    "amount_exclusive": total - vat,
                    "vat_amount": vat,
                    "amount_inclusive": total,
                }
            )
    recent.sort(key=lambda r: r["transaction_date"], reverse=True)
    recent = recent[:20]

    open_items_qs = creditor.open_items.all()
    if not show_archive:
        open_items_qs = open_items_qs.filter(is_fully_allocated=False)
    open_items = [
        {
            "transaction_date": oi.transaction_date.isoformat(),
            "transaction_number": oi.transaction_number,
            "transaction_type": oi.transaction_type,
            "amount_inclusive": oi.original_amount,
            "balance_due": oi.balance_due,
        }
        for oi in open_items_qs.order_by("-transaction_date")
    ]

    terms_days = creditor.get_effective_terms_days()
    terms_description = (
        creditor.credit_terms.description
        if creditor.credit_terms_id
        else ("COD" if terms_days == 0 else f"{terms_days} Days")
    )
    address = [
        line
        for line in (
            creditor.physical_address_line1,
            creditor.physical_address_line2,
            creditor.physical_address_line3,
        )
        if line
    ]

    return Response(
        {
            "supplier": {
                "id": creditor.id,
                "account_number": creditor.supplier_number,
                "name": creditor.name,
                "account_type": creditor.account_category,
                "account_type_display": creditor.get_account_category_display(),
                "our_account_number": creditor.our_account_number,
                "contact_person": creditor.contact_person,
                "email": creditor.email,
                "telephone": creditor.telephone,
                "fax": creditor.fax,
                "address": address,
                "terms_days": terms_days,
                "terms_description": terms_description,
                "discount_percent": creditor.prompt_payment_discount_percent,
                "is_active": creditor.is_active,
            },
            "balances": _balances_dict(creditor),
            "statistics": statistics,
            "recent_transactions": recent,
            "open_items": open_items,
        }
    )


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def individual_purchase_history(request):
    """
    Month-by-month purchases for one supplier for ?year= (default: current),
    with the prior year's net purchases alongside for comparison. Purchases
    are GRNs + invoices; returns are credit notes.
    """
    creditor = _get_creditor(request)
    if creditor is None:
        return Response({"detail": "supplier_id query param required."}, status=400)
    try:
        year = int(request.query_params.get("year") or _today().year)
    except ValueError:
        return Response({"detail": "year must be a number."}, status=400)

    entries = _supplier_entries(
        creditor, date_cls(year - 1, 1, 1), date_cls(year, 12, 31)
    )
    months = {
        m: {
            "month": m,
            "month_name": MONTH_NAMES[m - 1],
            "purchases_net": ZERO,
            "purchases_vat": ZERO,
            "purchases_total": ZERO,
            "returns_total": ZERO,
            "net_purchases": ZERO,
            "invoice_count": 0,
            "prior_year_net_purchases": ZERO,
        }
        for m in range(1, 13)
    }
    for e in entries:
        t = e["transaction_type"]
        if t not in _PURCHASE_TYPES and t != "CN":
            continue
        row = months[e["date"].month]
        sign = 1 if t in _PURCHASE_TYPES else -1
        if e["date"].year == year - 1:
            row["prior_year_net_purchases"] += sign * e["amount"]
            continue
        if t in _PURCHASE_TYPES:
            row["purchases_net"] += e["net_amount"]
            row["purchases_vat"] += e["vat_amount"]
            row["purchases_total"] += e["amount"]
            row["invoice_count"] += 1
        else:
            row["returns_total"] += e["amount"]
        row["net_purchases"] += sign * e["amount"]

    rows = list(months.values())
    totals = {
        key: sum((r[key] for r in rows), ZERO)
        for key in (
            "purchases_net",
            "purchases_vat",
            "purchases_total",
            "returns_total",
            "net_purchases",
            "prior_year_net_purchases",
        )
    }
    totals["invoice_count"] = sum(r["invoice_count"] for r in rows)

    first = (
        SupplierLedgerEntry.objects.filter(creditor=creditor)
        .order_by("transaction_date")
        .values_list("transaction_date", flat=True)
        .first()
    )
    for model in _NATIVE_TXN_MODELS:
        d = (
            model.objects.filter(creditor=creditor)
            .order_by("transaction_date")
            .values_list("transaction_date", flat=True)
            .first()
        )
        if d and (first is None or d < first):
            first = d
    first_year = first.year if first else _today().year
    available_years = list(range(max(first_year, _today().year), first_year - 1, -1))
    if year not in available_years:
        available_years.append(year)
        available_years.sort(reverse=True)

    return Response(
        {
            "supplier_number": creditor.supplier_number,
            "supplier_name": creditor.name,
            "year": year,
            "months": rows,
            "totals": totals,
            "available_years": available_years,
        }
    )


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def individual_statement(request):
    """
    Supplier statement for ?start_date= .. ?end_date= (YYYY-MM-DD; default:
    first day of the month two months back .. today). The opening balance
    is the net of every transaction before start_date, and each row carries
    a running balance.
    """
    creditor = _get_creditor(request)
    if creditor is None:
        return Response({"detail": "supplier_id query param required."}, status=400)

    today = _today()
    end_date = _parse_date(request.query_params.get("end_date")) or today
    start_date = _parse_date(request.query_params.get("start_date"))
    if start_date is None:
        m = end_date.month - 2
        y = end_date.year
        if m <= 0:
            m += 12
            y -= 1
        start_date = date_cls(y, m, 1)
    if start_date > end_date:
        return Response(
            {"detail": "start_date must be on or before end_date."}, status=400
        )

    all_entries = _supplier_entries(creditor, None, end_date)
    opening = ZERO
    running = ZERO
    lines = []
    total_charges = ZERO
    total_credits = ZERO
    for e in all_entries:
        if e["date"] < start_date:
            opening += e["signed"]
            continue
        if not lines:
            running = opening
        running += e["signed"]
        increases = e["signed"] >= 0
        if increases:
            total_charges += e["amount"]
        else:
            total_credits += e["amount"]
        lines.append(
            {
                "date": e["date"].isoformat(),
                "transaction_type": e["transaction_type"],
                "type_label": e["type_label"],
                "transaction_number": e["transaction_number"],
                "reference": e["reference"],
                "charges": e["amount"] if increases else ZERO,
                "credits": ZERO if increases else e["amount"],
                "balance": running,
            }
        )
    closing = opening + total_charges - total_credits

    return Response(
        {
            "supplier": {
                "account_number": creditor.supplier_number,
                "name": creditor.name,
                "our_account_number": creditor.our_account_number,
                "address": [
                    line
                    for line in (
                        creditor.postal_address_line1
                        or creditor.physical_address_line1,
                        creditor.postal_address_line2
                        or creditor.physical_address_line2,
                        creditor.postal_address_line3
                        or creditor.physical_address_line3,
                    )
                    if line
                ],
            },
            "start_date": start_date.isoformat(),
            "end_date": end_date.isoformat(),
            "opening_balance": opening,
            "lines": lines,
            "total_charges": total_charges,
            "total_credits": total_credits,
            "closing_balance": closing,
            "account_balance": creditor.total_outstanding_balance,
            "balances": _balances_dict(creditor),
        }
    )


# ----------------------------------------------------------------------------
# Total Creditors Summary — Age Analysis & Control Enquiry
# ----------------------------------------------------------------------------

# Ageing buckets with the minimum age (days) of the money in each.
_AGE_BUCKETS = [
    ("current", "balance_current", 0),
    ("30_days", "balance_30_days", 30),
    ("60_days", "balance_60_days", 60),
    ("90_days", "balance_90_days", 90),
    ("120_days", "balance_120_days", 120),
    ("150_days", "balance_150_days", 150),
    ("180_days", "balance_180_days", 180),
]


def _on_over_terms_amount(creditor, terms_days):
    """
    Amount sitting in ageing buckets at or beyond the supplier's terms,
    e.g. 30-day terms -> 30 days and older; COD (0) -> everything owed.
    """
    total = ZERO
    for _key, field, age in _AGE_BUCKETS:
        if age >= terms_days:
            total += getattr(creditor, field)
    return total


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def summary_age_analysis_enquiry(request):
    """
    ?sort_by=   A (alphabetical, default) | N (account number) | V (value owing)
    ?skip_zero= true|false (default true) — leave out zero-balance accounts
    ?accounts=  all (default) | over_terms — only accounts with money on/over terms
    """
    sort_by = (request.query_params.get("sort_by") or "A").upper()
    skip_zero = _bool(request.query_params.get("skip_zero"), default=True)
    accounts = request.query_params.get("accounts") or "all"

    qs = Creditor.objects.select_related("credit_terms")
    if skip_zero:
        qs = qs.exclude(total_outstanding_balance=0)

    totals = {key: ZERO for key, _f, _a in _AGE_BUCKETS}
    totals["total"] = ZERO
    totals["on_over_terms"] = ZERO
    rows = []
    for c in qs.order_by():
        terms_days = c.get_effective_terms_days()
        over = _on_over_terms_amount(c, terms_days)
        if accounts == "over_terms" and over <= 0:
            continue
        balances = _balances_dict(c)
        for key in balances:
            totals[key] += balances[key]
        totals["on_over_terms"] += over
        rows.append(
            {
                "id": c.id,
                "account_number": c.supplier_number,
                "name": c.name,
                "is_active": c.is_active,
                "terms_days": terms_days,
                "balances": balances,
                "on_over_terms": over,
                "last_paid_date": (
                    c.last_paid_date.isoformat() if c.last_paid_date else None
                ),
            }
        )

    if sort_by == "N":
        rows.sort(key=lambda r: _account_number_key(r["account_number"]))
        sort_label = "Account Number"
    elif sort_by == "V":
        rows.sort(key=lambda r: r["balances"]["total"], reverse=True)
        sort_label = "Value Owing"
    else:
        sort_by = "A"
        rows.sort(key=lambda r: r["name"].lower())
        sort_label = "Alphabetical"

    return Response(
        {
            "sort_by": sort_by,
            "sort_label": sort_label,
            "skip_zero": skip_zero,
            "accounts": accounts,
            "count": len(rows),
            "rows": rows,
            "totals": totals,
        }
    )


# Control enquiry movement lines, in display order: (key, label, effect).
_CONTROL_LINES = [
    ("invoices", "Invoices", 1),
    ("credit_notes", "Credit Notes", -1),
    ("payments", "Payments", -1),
    ("settlement_discount", "Settlement Discount", -1),
    ("debit_journals", "Debit Journals", 1),
    ("credit_journals", "Credit Journals", -1),
]
_TYPE_TO_CONTROL = {
    "GR": "invoices",
    "IN": "invoices",
    "CN": "credit_notes",
    "PY": "payments",
    "DJ": "debit_journals",
    "CJ": "credit_journals",
}


def _control_movements(start_date, end_date=None):
    """Totals and entry counts per control line for transactions in range."""
    moves = {key: {"amount": ZERO, "count": 0} for key, _l, _e in _CONTROL_LINES}
    native_keys = set()

    for model in (
        GoodsReceivedNote,
        CreditorInvoice,
        CreditorCreditNote,
        CreditorJournal,
    ):
        qs = _apply_date_range(model.objects.all(), start_date, end_date)
        for type_, number, total in qs.values_list(
            "transaction_type", "transaction_number", "total_amount"
        ):
            native_keys.add((type_, number))
            line = moves[_TYPE_TO_CONTROL[type_]]
            line["amount"] += total or ZERO
            line["count"] += 1

    pay_qs = _apply_date_range(CreditorPayment.objects.all(), start_date, end_date)
    for number, paid, disc in pay_qs.values_list(
        "transaction_number", "amount_paid", "settlement_discount_amount"
    ):
        native_keys.add(("PY", number))
        moves["payments"]["amount"] += paid or ZERO
        moves["payments"]["count"] += 1
        if disc:
            moves["settlement_discount"]["amount"] += disc
            moves["settlement_discount"]["count"] += 1

    legacy = _apply_date_range(
        SupplierLedgerEntry.objects.all(), start_date, end_date
    ).order_by()
    for type_, number, total in legacy.values_list(
        "transaction_type", "transaction_number", "total_amount"
    ):
        key = _TYPE_TO_CONTROL.get(type_)
        if key is None or (type_, number) in native_keys:
            continue
        moves[key]["amount"] += abs(total or ZERO)
        moves[key]["count"] += 1

    return moves


def _net_movement(moves):
    return sum(
        (moves[key]["amount"] * effect for key, _l, effect in _CONTROL_LINES), ZERO
    )


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def summary_control_enquiry(request):
    """
    Creditors control account for ?start_date= .. ?end_date= (default: first
    of the current month .. today).

    Works back from the live control total (sum of every supplier's
    outstanding balance): opening = today's total - net movement from
    start_date to today. New control balance = opening + period movement,
    so it always ties to the account balances when end_date is today.
    """
    today = _today()
    end_date = _parse_date(request.query_params.get("end_date")) or today
    start_date = _parse_date(
        request.query_params.get("start_date")
    ) or end_date.replace(day=1)
    if start_date > end_date:
        return Response(
            {"detail": "start_date must be on or before end_date."}, status=400
        )

    control_now = (
        Creditor.objects.aggregate(t=Sum("total_outstanding_balance"))["t"] or ZERO
    )

    since_start = _control_movements(start_date)
    opening = control_now - _net_movement(since_start)
    period = (
        since_start if end_date >= today else _control_movements(start_date, end_date)
    )

    lines = []
    running = opening
    for key, label, effect in _CONTROL_LINES:
        amount = period[key]["amount"]
        running += amount * effect
        lines.append(
            {
                "key": key,
                "label": label,
                "count": period[key]["count"],
                "amount": amount,
                "effect": "increase" if effect > 0 else "decrease",
            }
        )
    closing = running

    ageing = {key: ZERO for key, _f, _a in _AGE_BUCKETS}
    for c in Creditor.objects.only(*[f for _k, f, _a in _AGE_BUCKETS]):
        for key, field, _a in _AGE_BUCKETS:
            ageing[key] += getattr(c, field)
    ageing["total"] = control_now

    return Response(
        {
            "start_date": start_date.isoformat(),
            "end_date": end_date.isoformat(),
            "opening_balance": opening,
            "lines": lines,
            "net_movement": closing - opening,
            "closing_balance": closing,
            "control_total_now": control_now,
            "ageing": ageing,
            "statistics": {
                "total_suppliers": Creditor.objects.count(),
                "active_suppliers": Creditor.objects.filter(is_active=True).count(),
                "suppliers_with_balance": Creditor.objects.exclude(
                    total_outstanding_balance=0
                ).count(),
            },
        }
    )


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def expense_categories_list(request):
    """
    Thin list for the expense-category picker dropdowns on the Enquiries
    screens. Aliases ExpenseCategory.name -> category_name to match what the
    frontend reads (frontend/app/dashboard/admin/creditors/enquiries/
    components/ExpenseTaxAnalysis.tsx).
    """
    qs = ExpenseCategory.objects.filter(
        is_active=True, category_type__in=["BOTH", "CREDITORS"]
    ).order_by("name")
    results = [{"id": c.id, "number": c.number, "category_name": c.name} for c in qs]
    return Response({"results": results})
