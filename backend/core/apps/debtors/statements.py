"""
Batch statement runs (Debtors Reports > Statement Print > Current period).

A run picks accounts with the chosen filters, then either previews the
list, prints every statement into one page (a page break between
accounts) or emails each account its own statement.

The caller passes a Debtor queryset already scoped to the user's shop.
"""

import calendar
import logging
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal

from django.db.models import Q, Sum

from .models import Debtopen, DebtorTransaction
from .services import DebtorService, statement_amount_expression

logger = logging.getLogger(__name__)

ZERO = Decimal("0.00")
EXCLUDED_STATUSES = ["draft", "void"]
# Open item types that reduce what is owed (stored as positive amounts).
OPEN_ITEM_CREDIT_TYPES = {"CN", "PY", "RCP", "JC", "CM"}

ACCOUNT_CHOICES = ("all", "exclude_zero", "exclude_zero_negative")
LAYOUTS = ("pdf", "standard")
OUTPUTS = ("bbf", "open_item")
COD_ACCTYPE = "B"


@dataclass
class StatementOptions:
    period: str = ""  # YYYY-MM; blank = current month
    statement_date: date | None = None
    layout: str = "pdf"
    output: str = "bbf"
    accounts: str = "all"
    sort: str = "alpha"
    salesman: str | None = None
    salesman_user: str | None = None
    dno_from: int | None = None
    dno_to: int | None = None
    start_at: int | None = None
    bypass_email: bool = False
    only_with_email: bool = False
    include_cod_zero: bool = False
    dnos: list[int] = field(default_factory=list)
    remittance: bool = False
    footer: str = ""
    address: str = "postal"


def _int_or_none(value, name):
    if value in (None, ""):
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        raise ValueError(f"{name} must be a number")


def _yes(value, default=False):
    if value is None or value == "":
        return default
    if isinstance(value, bool):
        return value
    return str(value).strip().lower() in ("1", "true", "yes", "y")


def parse_options(data):
    """Build StatementOptions from a request body, validating every field."""
    opts = StatementOptions(
        period=(data.get("period") or "").strip(),
        layout=data.get("layout") or "pdf",
        output=data.get("output_format") or "bbf",
        accounts=data.get("accounts") or "all",
        sort=data.get("sort") or "alpha",
        salesman=(
            str(data.get("salesman"))
            if data.get("salesman") not in (None, "")
            else None
        ),
        salesman_user=(
            str(data.get("salesman_user"))
            if data.get("salesman_user") not in (None, "")
            else None
        ),
        dno_from=_int_or_none(data.get("dno_from"), "dno_from"),
        dno_to=_int_or_none(data.get("dno_to"), "dno_to"),
        start_at=_int_or_none(data.get("start_at"), "start_at"),
        bypass_email=_yes(data.get("bypass_email")),
        only_with_email=_yes(data.get("only_with_email")),
        include_cod_zero=_yes(data.get("include_cod_zero")),
        remittance=_yes(data.get("remittance")),
        footer=(data.get("footer") or "").strip(),
        address=data.get("address") or "postal",
    )
    if opts.layout not in LAYOUTS:
        raise ValueError("layout must be 'pdf' or 'standard'")
    if opts.output not in OUTPUTS:
        raise ValueError("output_format must be 'bbf' or 'open_item'")
    if opts.accounts not in ACCOUNT_CHOICES:
        raise ValueError("accounts must be one of: " + ", ".join(ACCOUNT_CHOICES))
    if opts.sort not in ("alpha", "numeric"):
        raise ValueError("sort must be 'alpha' or 'numeric'")
    if opts.address not in ("postal", "delivery"):
        raise ValueError("address must be 'postal' or 'delivery'")
    for name in ("salesman", "salesman_user"):
        value = getattr(opts, name)
        if value is not None and not value.isdigit():
            raise ValueError(f"{name} must be a number")
    if data.get("statement_date"):
        opts.statement_date = date.fromisoformat(data["statement_date"])
    dnos = data.get("dnos") or []
    if not isinstance(dnos, list):
        raise ValueError("dnos must be a list of account numbers")
    opts.dnos = [_int_or_none(d, "dnos") for d in dnos]
    period_bounds(opts.period)  # validates
    return opts


def period_bounds(period):
    """
    (start, end) of a statement month. The current month ends today; a
    previous month ends on its last day. Future months are refused.
    """
    today = date.today()
    if not period:
        return today.replace(day=1), today
    try:
        year, month = (int(p) for p in period.split("-"))
        start = date(year, month, 1)
    except (TypeError, ValueError):
        raise ValueError("period must be YYYY-MM")
    if start > today:
        raise ValueError("period cannot be in the future")
    if (year, month) == (today.year, today.month):
        return start, today
    return start, date(year, month, calendar.monthrange(year, month)[1])


def open_items_for(debtor):
    """Outstanding open items, credits negative, oldest first."""
    items = []
    for item in Debtopen.objects.filter(dno=debtor, balancedue__gt=0).order_by(
        "date", "dtrano"
    ):
        amount = Decimal(item.balancedue)
        if item.type in OPEN_ITEM_CREDIT_TYPES:
            amount = -amount
        items.append(
            {
                "date": item.date,
                "type": item.type,
                "number": item.dtrano,
                "amount": amount,
            }
        )
    return items


def _amounts_due(debtors, end, output):
    """
    {debtor id: amount the statement will show as owing}, worked out in
    bulk so account filtering doesn't build every statement.
    """
    closing = {
        row["debtor_id"]: row["total"] or ZERO
        for row in DebtorTransaction.objects.filter(
            debtor__in=debtors, transaction_date__lte=end
        )
        .exclude(status__in=EXCLUDED_STATUSES)
        .values("debtor_id")
        .annotate(total=Sum(statement_amount_expression()))
    }
    if output != "open_item":
        return closing

    open_totals = {}
    rows = (
        Debtopen.objects.filter(dno__in=debtors, balancedue__gt=0)
        .values("dno_id")
        .annotate(
            debit=Sum("balancedue", filter=~Q(type__in=OPEN_ITEM_CREDIT_TYPES)),
            credit=Sum("balancedue", filter=Q(type__in=OPEN_ITEM_CREDIT_TYPES)),
        )
    )
    for row in rows:
        open_totals[row["dno_id"]] = (row["debit"] or ZERO) - (row["credit"] or ZERO)
    # Accounts with no open items show their balance brought forward.
    return {**closing, **open_totals}


def select_accounts(debtors, opts):
    """
    Accounts a run covers, in print order, each as (debtor, amount_due).
    """
    _, end = period_bounds(opts.period)
    debtors = debtors.filter(is_active=True)
    if opts.salesman:
        debtors = debtors.filter(
            darea=int(opts.salesman), salesman_user_id__isnull=True
        )
    if opts.salesman_user:
        debtors = debtors.filter(salesman_user_id=int(opts.salesman_user))
    if opts.dno_from is not None:
        debtors = debtors.filter(dno__gte=opts.dno_from)
    if opts.dno_to is not None:
        debtors = debtors.filter(dno__lte=opts.dno_to)
    if opts.bypass_email:
        debtors = debtors.filter(Q(email="") | Q(email__isnull=True))
    if opts.only_with_email:
        debtors = debtors.exclude(Q(email="") | Q(email__isnull=True))
    if opts.dnos:
        debtors = debtors.filter(dno__in=opts.dnos)

    ordered = list(
        debtors.order_by("dno")
        if opts.sort == "numeric"
        else debtors.order_by("dname", "dno")
    )

    if opts.start_at is not None:
        start = next((d for d in ordered if d.dno == opts.start_at), None)
        if start is None:
            raise ValueError(
                f"Start account {opts.start_at} is not among the selected accounts"
            )
        ordered = ordered[ordered.index(start) :]

    due = _amounts_due([d.id for d in ordered], end, opts.output)
    selected = []
    for d in ordered:
        amount = due.get(d.id, ZERO)
        if opts.accounts != "all":
            cod_zero = (
                opts.include_cod_zero and d.acctype == COD_ACCTYPE and amount == 0
            )
            if amount == 0 and not cod_zero:
                continue
            if opts.accounts == "exclude_zero_negative" and amount < 0:
                continue
        selected.append((d, amount))
    return selected


def render_statement(debtor, opts, tenant=None, message="", fragment=False):
    start, end = period_bounds(opts.period)
    data = DebtorService.get_debtor_statement(debtor, start_date=start, end_date=end)
    html = DebtorService.render_statement_html(
        data,
        tenant=tenant,
        message=message,
        layout=opts.layout,
        output=opts.output,
        open_items=open_items_for(debtor) if opts.output == "open_item" else None,
        remittance=opts.remittance,
        footer=opts.footer,
        statement_date=opts.statement_date,
        address=opts.address,
        fragment=fragment,
    )
    return html, data


def print_statements(debtors, opts, tenant=None):
    """One HTML page holding every selected statement, a page each."""
    accounts = select_accounts(debtors, opts)
    pages = [
        f'<div class="statement-page">{render_statement(d, opts, tenant, fragment=True)[0]}</div>'
        for d, _ in accounts
    ]
    if not pages:
        pages = [
            '<p style="text-align:center;color:#6b7280">No accounts match these options.</p>'
        ]
    return DebtorService.wrap_statement_html(
        "".join(pages), title="Statements", layout=opts.layout
    ), len(accounts)


def send_statement_email(debtor, recipient, html, statement_data, tenant=None):
    """Send one rendered statement. Raises on failure."""
    from django.conf import settings
    from django.core.mail import EmailMultiAlternatives
    from django.utils.html import strip_tags

    company = getattr(tenant, "company_name", "") or getattr(tenant, "name", "") or ""
    end_date = statement_data["end_date"]
    end_label = end_date if isinstance(end_date, str) else end_date.strftime("%d/%m/%Y")
    subject = f"Statement for account {debtor.dno} as at {end_label}"
    if company:
        subject = f"{company} - {subject}"
    sender_email = getattr(tenant, "email", "") or settings.DEFAULT_FROM_EMAIL
    from_email = f"{company} <{sender_email}>" if company else sender_email

    email = EmailMultiAlternatives(
        subject=subject, body=strip_tags(html), from_email=from_email, to=[recipient]
    )
    email.attach_alternative(html, "text/html")
    email.send(fail_silently=False)


def default_email_message(debtor, tenant=None):
    company = getattr(tenant, "company_name", "") or getattr(tenant, "name", "") or ""
    return f"Dear {debtor.dname},\n\nPlease find your statement below." + (
        f"\n\nKind regards,\n{company}" if company else ""
    )


def email_statements(debtors, opts, tenant=None):
    """
    Email each selected account its statement at the address on file.
    Accounts without an email address are skipped and reported.
    """
    from django.core.exceptions import ValidationError
    from django.core.validators import validate_email

    sent, skipped, failed = [], [], []
    for debtor, _ in select_accounts(debtors, opts):
        recipient = (debtor.email or "").strip()
        try:
            validate_email(recipient)
        except ValidationError:
            skipped.append(
                {
                    "dno": debtor.dno,
                    "name": debtor.dname,
                    "reason": "No valid email address",
                }
            )
            continue
        try:
            html, data = render_statement(
                debtor, opts, tenant, message=default_email_message(debtor, tenant)
            )
            send_statement_email(debtor, recipient, html, data, tenant)
            sent.append({"dno": debtor.dno, "name": debtor.dname, "email": recipient})
        except Exception as e:  # one failure must not stop the run
            logger.error(
                f"[DebtorStatement] Failed to email statement for {debtor.dno}: {e}",
                exc_info=True,
            )
            failed.append({"dno": debtor.dno, "name": debtor.dname, "reason": str(e)})
    return {"sent": sent, "skipped": skipped, "failed": failed}
