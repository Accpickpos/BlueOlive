"""
Detailed End of Day Report (plain text).

Reproduces the fixed-width day-end printout column for column:

  1. Detailed End of Day Report - 60-line pages (header, up to 51 body lines,
     footer), one or more pages per user (cashier), each user starting a new
     page.  Lines: CS cash sale, IN invoice, CN credit note, CR cash return,
     PM receipt on account, PO payout.  The user sub-totals close each
     user's sales; the grand totals follow the last user directly.
  2. Payout Details Report.
  3. Departmental Performance for Day-End.

Pages and reports are separated by a form feed (\\f), as on the original
printer output.

Mapping onto this system's data:
  - Sales are grouped by the user who captured them (cashier FK; invoices
    store the username in created_by).  The 2-char "Us" column and the
    payout report's "Usr" column show the user number (id); transactions
    with no user are grouped under 0 / UNKNOWN USER.
  - Tender columns: Cash; Cheque (cheque, EFT, voucher); Cred (speedpoint /
    card); Speed P is always 0.00.
  - Document numbers are shown by their last segment so they fit the 7-char
    column (INV-20261124-00012 -> 12, the per-day invoice counter).
  - Department sales are VAT-exclusive and net of credit notes and cash
    returns (CashSale/CreditNote/CashReturn line totals include VAT,
    InvoiceLine totals do not).
"""

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal
from typing import Dict, List, Optional

from django.utils import timezone

ZERO = Decimal("0.00")

SOFTWARE_BY = "INDEPENDENT SYSTEMS"

PAGE_BODY_LINES = 51  # lines between the 6-line page header and the footer

RULE_131 = "-" * 131
RULE_130 = "-" * 130
RULE_260 = "-" * 260
RULE_122 = "-" * 122
RULE_80 = "-" * 80

DETAIL_COLUMNS = (
    "Type & No. Time Numbr <<<---   Details   --->>>  Sub Total      Tax       "
    "Total         Tender -  Cash      Cheque    Cred  Speed P"
)
SUBTOTAL_COLUMNS = (
    "Us  Invoices  C/ Notes Rec&S/Disc.  Input Vat Output Vat  Cash Sls  "
    "Cash Retns     Cash Cheques & Val.               S/Discnt"
)
PAYOUT_COLUMNS = f"{'Usr Payout Amount':<33}{'Details':<89}"
DEPT_COLUMNS = (
    "Department                     Cash Sales  Account Sales   Total Sales   "
    "Gross Profit    Gross %   % of Total             Quantity"
)


def _d(value) -> Decimal:
    return Decimal(str(value or 0)).quantize(Decimal("0.01"))


def _m(value) -> str:
    return f"{_d(value):.2f}"


def _time(obj, time_attr: Optional[str] = None) -> str:
    t = getattr(obj, time_attr, None) if time_attr else None
    if t:
        return t.strftime("%H:%M")
    created = getattr(obj, "created_at", None)
    if created:
        return timezone.localtime(created).strftime("%H:%M")
    return ""


def _doc_no(number) -> str:
    """Fit a document number into the 7-char column."""
    seg = str(number or "").split("-")[-1]
    if seg.isdigit():
        seg = str(int(seg))
    return seg[-7:]


@dataclass
class StationTotals:
    invoices: Decimal = ZERO
    invoice_count: int = 0
    credit_notes: Decimal = ZERO
    credit_note_count: int = 0
    receipts: Decimal = ZERO
    receipt_count: int = 0
    settlement_discount: Decimal = ZERO
    input_vat: Decimal = ZERO
    output_vat: Decimal = ZERO
    cash_sales: Decimal = ZERO
    cash_sale_count: int = 0
    cash_returns: Decimal = ZERO
    cash_return_count: int = 0
    payouts: Decimal = ZERO
    payout_count: int = 0
    cash: Decimal = ZERO
    cheque: Decimal = ZERO
    cheque_count: int = 0
    card: Decimal = ZERO
    card_count: int = 0
    speed: Decimal = ZERO
    rounding: Decimal = ZERO
    rounding_count: int = 0
    user_name: str = ""
    lines: List[str] = field(default_factory=list)
    payout_rows: List[tuple] = field(default_factory=list)

    def add(self, other: "StationTotals"):
        for name in self.__dataclass_fields__:
            if name not in ("lines", "payout_rows", "user_name"):
                setattr(self, name, getattr(self, name) + getattr(other, name))


# ---------------------------------------------------------------------------
# Line formatting (column end positions match the original printout)
# ---------------------------------------------------------------------------


def _prefix(kind, number, time, numbr, details) -> str:
    return f"{kind:<2}{_doc_no(number):>7} {time:<5} {str(numbr)[:5]:>5} {details[:25]:<25}"


def _amounts(subtotal, tax, total) -> str:
    return f"{_m(subtotal):>11}{_m(tax):>10}{_m(total):>11}"


def _tenders(cash, cheque, cred, speed) -> str:
    return f"{_m(cash):>23}{_m(cheque):>9}{_m(cred):>10}{_m(speed):>9}"


def _split_tenders(
    tenders, change_given: Decimal, total: Decimal
) -> Dict[str, Decimal]:
    split = {"cash": ZERO, "cheque": ZERO, "card": ZERO}
    if not tenders:
        split["cash"] = total
        return split
    for t in tenders:
        amount = _d(t.amount)
        if t.tender_type == "CASH":
            split["cash"] += amount
        elif t.tender_type == "SPEEDPOINT":
            split["card"] += amount
        else:  # CHEQUE, EFT, VOUCHER
            split["cheque"] += amount
    split["cash"] = max(split["cash"] - max(_d(change_given), ZERO), ZERO)
    return split


# ---------------------------------------------------------------------------
# Data collection
# ---------------------------------------------------------------------------


def _user_label(user) -> str:
    if user is None:
        return "UNKNOWN USER"
    name = (
        getattr(user, "full_name", "") or getattr(user, "username", "") or ""
    ).strip()
    return name.upper() or f"USER {user.pk}"


def collect(process_date: date) -> Dict[int, StationTotals]:
    """Gather the day's transactions per user (cashier), with formatted lines."""
    from apps.pos.models import (
        CashReturn,
        CashSale,
        CreditNote,
        Invoice,
        Payout,
        ReceiptOnAccount,
    )
    from django.contrib.auth import get_user_model

    rows: Dict[int, list] = defaultdict(list)  # user id -> [(sort_key, line)]
    stations: Dict[int, StationTotals] = defaultdict(StationTotals)

    def ukey(user) -> int:
        """Group key for a user (0 = no user recorded)."""
        key = user.pk if user is not None else 0
        stations[key].user_name = _user_label(user)
        return key

    def sort_key(obj, time_attr=None):
        t = getattr(obj, time_attr, None) if time_attr else None
        created = getattr(obj, "created_at", None)
        return (created or timezone.now(), t)

    for s in (
        CashSale.objects.filter(
            sale_date=process_date, is_posted=True, is_cancelled=False
        )
        .select_related("cashier")
        .prefetch_related("tenders")
    ):
        stn = ukey(s.cashier)
        st = stations[stn]
        total = _d(s.total_amount)
        split = _split_tenders(list(s.tenders.all()), s.change_given, total)
        tendered = split["cash"] + split["cheque"] + split["card"]
        rounding = total - tendered
        line = _prefix("CS", s.sale_number, _time(s, "sale_time"), "", "CASH SALE")
        line += _amounts(s.subtotal, s.vat_amount, total)
        if rounding and not split["cheque"] and not split["card"]:
            # Cash-only sale rounded at the till
            line += f"{_m(split['cash']):>23}  ROUND BY{_m(rounding):>11}"
            st.rounding += rounding
            st.rounding_count += 1
        else:
            line += _tenders(split["cash"], split["cheque"], split["card"], ZERO)
        rows[stn].append((sort_key(s, "sale_time"), line))
        st.cash_sales += total
        st.cash_sale_count += 1
        st.output_vat += _d(s.vat_amount)
        st.cash += split["cash"]
        st.cheque += split["cheque"]
        st.card += split["card"]
        st.cheque_count += 1 if split["cheque"] else 0
        st.card_count += 1 if split["card"] else 0

    invoices = list(
        Invoice.objects.filter(invoice_date=process_date)
        .exclude(status__in=["DRAFT", "CANCELLED", "VOID"])
        .select_related("debtor")
    )
    # Invoice.created_by is a username string, not a FK
    users_by_name = {
        u.username: u
        for u in get_user_model().objects.filter(
            username__in={i.created_by for i in invoices if i.created_by}
        )
    }
    for inv in invoices:
        stn = ukey(users_by_name.get(inv.created_by))
        st = stations[stn]
        debtor = inv.debtor
        line = _prefix(
            "IN",
            inv.invoice_number,
            _time(inv),
            getattr(debtor, "dno", "") or "",
            getattr(debtor, "dname", "") or "",
        ) + _amounts(inv.subtotal, inv.vat_amount, inv.total_amount)
        rows[stn].append((sort_key(inv), line))
        st.invoices += _d(inv.total_amount)
        st.invoice_count += 1
        st.output_vat += _d(inv.vat_amount)

    for cn in CreditNote.objects.filter(
        credit_date=process_date, is_posted=True, is_cancelled=False
    ).select_related("cashier"):
        stn = ukey(cn.cashier)
        st = stations[stn]
        line = _prefix(
            "CN",
            cn.credit_number,
            _time(cn),
            cn.debtor_account or "",
            cn.customer_name or "CREDIT NOTE",
        ) + _amounts(cn.subtotal, cn.vat_amount, cn.total_amount)
        rows[stn].append((sort_key(cn), line))
        st.credit_notes += _d(cn.total_amount)
        st.credit_note_count += 1
        st.input_vat += _d(cn.vat_amount)

    for cr in CashReturn.objects.filter(
        return_date=process_date, is_posted=True, is_cancelled=False
    ).select_related("cashier"):
        stn = ukey(cr.cashier)
        st = stations[stn]
        total = _d(cr.total_amount)
        line = _prefix("CR", cr.return_number, _time(cr), "", "RETURNED")
        line += _amounts(cr.subtotal, cr.vat_amount, total)
        line += _tenders(-total, ZERO, ZERO, ZERO)
        rows[stn].append((sort_key(cr), line))
        st.cash_returns += total
        st.cash_return_count += 1
        st.input_vat += _d(cr.vat_amount)
        st.cash -= total

    for r in ReceiptOnAccount.objects.filter(
        receipt_date=process_date, is_posted=True, is_cancelled=False
    ).select_related("cashier"):
        stn = ukey(r.cashier)
        st = stations[stn]
        amount = _d(r.amount)
        cash = amount if r.tender_type == "CASH" else ZERO
        card = amount if r.tender_type == "SPEEDPOINT" else ZERO
        cheque = amount - cash - card  # CHEQUE / EFT
        line = (
            _prefix(
                "PM",
                r.receipt_number,
                _time(r),
                r.debtor_account or "",
                r.debtor_name or "",
            )
            + _amounts(ZERO, ZERO, amount)
            + _tenders(cash, cheque, card, ZERO)
        )
        rows[stn].append((sort_key(r), line))
        st.receipts += amount
        st.receipt_count += 1
        st.settlement_discount += _d(r.settlement_discount)
        st.cash += cash
        st.cheque += cheque
        st.card += card
        st.cheque_count += 1 if cheque else 0
        st.card_count += 1 if card else 0

    for p in Payout.objects.filter(payout_date=process_date).select_related("cashier"):
        stn = ukey(p.cashier)
        st = stations[stn]
        amount = _d(p.amount)
        payee = (p.payee or "").upper()
        desc = " ".join((p.description or "").upper().split())
        left = f"{'PO':<2}{'0':>7} {_time(p):<5} {payee[:25]:<25}"
        amt = _m(-amount)
        desc = desc[: max(0, 102 - len(left) - len(amt) - 1)]
        line = left + desc + amt.rjust(102 - len(left) - len(desc))
        rows[stn].append((sort_key(p), line))
        st.payouts += amount
        st.payout_count += 1
        st.cash -= amount
        st.payout_rows.append((stn, amount, payee, desc))

    for stn, items in rows.items():
        items.sort(key=lambda i: (i[0][0], str(i[0][1] or "")))
        stations[stn].lines = [line for _, line in items]

    # Order users by name, with "no user" last
    return dict(sorted(stations.items(), key=lambda kv: (kv[0] == 0, kv[1].user_name)))


def department_performance(process_date: date) -> List[dict]:
    """Sales (excl VAT, net of returns), GP and qty per department."""
    from apps.pos.models import (
        CashReturnLine,
        CashSaleLine,
        CreditNoteLine,
        InvoiceLine,
    )
    from apps.stock_control.models import StockItem

    excluded = ["DRAFT", "CANCELLED", "VOID"]
    cash_lines = list(
        CashSaleLine.objects.filter(
            cash_sale__sale_date=process_date,
            cash_sale__is_posted=True,
            cash_sale__is_cancelled=False,
        ).values("stock_code", "line_total", "vat_amount", "line_profit", "quantity")
    )
    inv_lines = list(
        InvoiceLine.objects.filter(invoice__invoice_date=process_date)
        .exclude(invoice__status__in=excluded)
        .values("stock_code", "line_total", "line_profit", "quantity")
    )
    cn_lines = list(
        CreditNoteLine.objects.filter(
            credit_note__credit_date=process_date,
            credit_note__is_posted=True,
            credit_note__is_cancelled=False,
        ).values("stock_code", "line_total", "vat_amount", "quantity")
    )
    cr_lines = list(
        CashReturnLine.objects.filter(
            cash_return__return_date=process_date,
            cash_return__is_posted=True,
            cash_return__is_cancelled=False,
        ).values("stock_code", "line_total", "vat_amount", "quantity")
    )

    all_lines = cash_lines + inv_lines + cn_lines + cr_lines
    codes = {ln["stock_code"] for ln in all_lines if ln["stock_code"]}
    items = {
        row["stock_code"]: row
        for row in StockItem.objects.filter(stock_code__in=codes).values(
            "stock_code", "cost_price", "department__number", "department__name"
        )
    }

    depts: Dict[tuple, dict] = {}

    def bucket(code):
        item = items.get(code) or {}
        num = item.get("department__number")
        name = item.get("department__name") or "UNALLOCATED"
        return depts.setdefault(
            (num if num is not None else 0, name),
            {"cash": ZERO, "account": ZERO, "gp": ZERO, "qty": Decimal("0")},
        )

    def qty(ln):
        return Decimal(str(ln["quantity"] or 0))

    def cost(ln):
        item = items.get(ln["stock_code"]) or {}
        return _d(Decimal(str(item.get("cost_price") or 0)) * qty(ln))

    for ln in cash_lines:
        b = bucket(ln["stock_code"])
        b["cash"] += _d(ln["line_total"]) - _d(ln["vat_amount"])
        b["gp"] += _d(ln["line_profit"])
        b["qty"] += qty(ln)
    for ln in inv_lines:
        b = bucket(ln["stock_code"])
        b["account"] += _d(ln["line_total"])
        b["gp"] += _d(ln["line_profit"])
        b["qty"] += qty(ln)
    for lines, key in ((cr_lines, "cash"), (cn_lines, "account")):
        for ln in lines:
            b = bucket(ln["stock_code"])
            value = _d(ln["line_total"]) - _d(ln["vat_amount"])
            b[key] -= value
            b["gp"] -= value - cost(ln)
            b["qty"] -= qty(ln)

    return [
        {"number": num, "name": name, **v, "total": v["cash"] + v["account"]}
        for (num, name), v in sorted(depts.items())
    ]


# ---------------------------------------------------------------------------
# Page furniture
# ---------------------------------------------------------------------------


def _header(company, title, process_date, now, page, company_col, page_col, title_col):
    line1 = f"Date  :{process_date.strftime('%d/%m/%Y')}".ljust(company_col) + company
    line1 = line1.ljust(page_col) + f"Page :{page:>4}"
    line2 = f"Time  :{now.strftime('%H:%M:%S')}".ljust(title_col) + title
    return [line1, line2]


def _detail_header(company, process_date, now, page):
    return _header(
        company, "Detailed End of Day Report", process_date, now, page, 73, 138, 68
    ) + [RULE_131, DETAIL_COLUMNS, RULE_131, ""]


def _footer(company, location):
    line1 = f"  Registered User : {company}".ljust(118) + "Reported from"
    line2 = (
        f"  Software by     : {SOFTWARE_BY}".ljust(59)
        + SOFTWARE_BY.ljust(39)
        + SOFTWARE_BY
    ).ljust(202) + location
    return [line1, line2]


def _station_block(station: int, t: StationTotals) -> List[str]:
    values = (
        f"{station:<2}{_m(t.invoices):>11}{_m(t.credit_notes):>9}"
        f"{_m(t.receipts + t.settlement_discount):>12}{_m(t.input_vat):>11}"
        f"{_m(t.output_vat):>11}{_m(t.cash_sales):>10}{_m(-t.cash_returns):>12}"
        f"{_m(t.cash):>9}"
    )
    extra = ""
    if t.cheque_count:
        extra += f"{t.cheque_count:>5}{_m(t.cheque):>9}"
    if t.card_count:
        extra = extra.ljust(14) + f"{t.card_count:>6}{_m(t.card):>9}"
    if t.settlement_discount:
        extra = extra.ljust(29) + f"{_m(t.settlement_discount):>9}"
    counts = (
        f"{'':2}{t.invoice_count:>11}{t.credit_note_count:>9}{t.receipt_count:>12}"
        f"{'':22}{t.cash_sale_count:>10}{t.cash_return_count:>12}"
    )
    out = [
        "",
        RULE_260,
        f"SUB-TOTALS FOR USER :{t.user_name}",
        SUBTOTAL_COLUMNS,
        values + extra,
        counts,
    ]
    if t.rounding_count:
        out.append(f"{'':78}Rounding{t.rounding_count:>6}{_m(t.rounding):>9}")
    if t.cash_return_count:
        out.append(f"{'':80}RETURNS{t.cash_return_count:>20}{_m(-t.cash_returns):>9}")
    if t.payout_count:
        out.append(f"{'':80}{t.payout_count} x      Pay Outs{_m(-t.payouts):>19}")
    out += ["", RULE_130]
    return out


def _grand_totals(company, now, g: StationTotals) -> List[str]:
    net_account = g.invoices - g.credit_notes
    net_cash = g.cash_sales - g.cash_returns
    banking = net_cash + g.receipts - g.payouts
    card_returns = ZERO  # cash returns are refunded in cash
    made_up = g.cash + g.cheque + g.card + card_returns
    trans_count = (
        g.invoice_count + g.cash_sale_count - g.credit_note_count - g.cash_return_count
    )
    trans_value = net_account + net_cash

    def avg(v, n):
        return f"{(v / n):.0f}" if n else "0"

    return [
        f" Day End Totals {company}  {now.strftime('%H:%M')}",
        "",
        f" **** G R A N D    T O T A L S **** Printed {now.strftime('%d/%m/%Y @ %H:%M')}",
        RULE_80,
        f"{' Details               Value        Count    Average':<79}",
        RULE_80,
        f" Invoices{_m(g.invoices):>19}{g.invoice_count:>12}{avg(g.invoices, g.invoice_count):>10}",
        f" Less C/Notes{_m(g.credit_notes):>15}{g.credit_note_count:>12}",
        RULE_80,
        f" Net Account Sales{_m(net_account):>29}",
        "",
        f" Cash Sales{_m(g.cash_sales):>17}{g.cash_sale_count:>12}{avg(g.cash_sales, g.cash_sale_count):>10}",
        f" Less Cash RETURNs{_m(-g.cash_returns):>29}{g.cash_return_count:>12}",
        RULE_80,
        f" Net Cash Sales{_m(net_cash):>13}",
        "",
        " BANKING DETAILS",
        f"   Net Cash Sales{_m(net_cash):>30}",
        f" + Received OnAcc{_m(g.receipts):>30}{g.receipt_count:>12}",
        f" -  Payouts{_m(-g.payouts):>17}",
        RULE_80,
        f" Totals{_m(banking):>21}",
        "",
        "",
        "",
        " Made up as :",
        f"   Cash{_m(g.cash):>21}",
        f"   Cheques{_m(g.cheque):>18}",
        f" Credit Card{_m(g.card):>16}",
        f"   Cards RETURNs{_m(card_returns):>31}",
        RULE_80,
        f" Totals{_m(made_up):>21}",
        f" Speed Point{_m(g.speed):>16}",
        f"{'':19}------------",
        f"   Rounding{_m(g.rounding):>17}",
        f" Total Inc.Speed Po{_m(made_up + g.speed + g.rounding):>12}",
        "",
        f" {trans_count} x Trans  {_m(trans_value)} At Ave per sale "
        f"{_m(trans_value / trans_count) if trans_count else '0.00'}",
    ]


def _current_shop():
    """Shop record for the request's shop schema (None outside a request)."""
    try:
        from tenancy.models import Shop
        from tenancy.tenant_context import get_current_shop

        schema = get_current_shop()
        return Shop.objects.filter(schema_name=schema).first() if schema else None
    except Exception:
        return None


def _shop_identity():
    """(shop name for the header/footer, "Reported from" location)."""
    from apps.settings.models import SystemConfiguration

    try:
        from tenancy.tenant_context import get_current_tenant

        tenant = get_current_tenant()
    except Exception:
        tenant = None
    shop = _current_shop()
    config = SystemConfiguration.objects.first()

    name = next(
        (
            n.strip()
            for n in (
                getattr(config, "shop_name", ""),
                getattr(shop, "name", ""),
                getattr(tenant, "company_name", ""),
                getattr(tenant, "name", ""),
            )
            if n and n.strip()
        ),
        "",
    )
    where = (getattr(shop, "code", "") or getattr(tenant, "slug", "") or "").lower()
    return name.upper(), f"/{where}"


# ---------------------------------------------------------------------------
# Report
# ---------------------------------------------------------------------------


def build_report_text(process_date: date) -> str:
    company, location = _shop_identity()
    now = timezone.localtime()

    stations = collect(process_date)
    grand = StationTotals()
    for t in stations.values():
        grand.add(t)

    pages: List[str] = []
    page_no = 0
    items = list(stations.items()) or [(0, StationTotals(user_name="NO SALES"))]

    for idx, (station, t) in enumerate(items):
        is_last = idx == len(items) - 1
        body = t.lines + _station_block(station, t)
        chunks = [
            body[i : i + PAGE_BODY_LINES] for i in range(0, len(body), PAGE_BODY_LINES)
        ]
        for c_idx, chunk in enumerate(chunks):
            page_no += 1
            page = _detail_header(company, process_date, now, page_no) + chunk
            if is_last and c_idx == len(chunks) - 1:
                page += _grand_totals(company, now, grand)
            else:
                page += [""] * (PAGE_BODY_LINES - len(chunk))
                page += [""] + _footer(company, location)
            pages.append("\n".join(page))

    # Payout Details Report
    payout = _header(
        company, "Payout Details Report", process_date, now, 1, 69, 129, 66
    ) + [RULE_122, PAYOUT_COLUMNS, RULE_122, ""]
    for t in stations.values():
        for stn, amount, payee, desc in t.payout_rows:
            payout.append(
                f"{stn:<3}{_m(amount):>12}{'':20}{payee[:25]:<25}{desc[:50]:<50}"
            )
    payout += [
        "",
        RULE_122,
        f"{'':3}{_m(grand.payouts):>12}{'':20}{grand.payout_count} x  POS Pay Outs",
    ]
    pages.append("\n".join(payout))

    # Departmental Performance for Day-End
    depts = department_performance(process_date)
    dept = _header(
        company,
        "Departmental Performance for Day-End",
        process_date,
        now,
        1,
        73,
        137,
        62,
    ) + [RULE_130, DEPT_COLUMNS, RULE_130, "", "", "", "", ""]
    tot = {
        "cash": ZERO,
        "account": ZERO,
        "total": ZERO,
        "gp": ZERO,
        "qty": Decimal("0"),
    }
    grand_sales = sum((d["total"] for d in depts), ZERO)
    for d in depts:
        gp_pct = (d["gp"] / d["total"] * 100) if d["total"] else ZERO
        share = (d["total"] / grand_sales * 100) if grand_sales else ZERO
        dept.append(
            f" {d['number']:03d} {d['name'].upper()[:26]:<26}{_m(d['cash']):>11}"
            f"{_m(d['account']):>11}{_m(d['total']):>15}{_m(d['gp']):>14}"
            f"{_m(gp_pct):>15}{_m(share):>11}{d['qty']:>22.0f}"
        )
        for k in tot:
            tot[k] += d[k]
    tot_pct = (tot["gp"] / tot["total"] * 100) if tot["total"] else ZERO
    dept += [
        "",
        RULE_130,
        f"       TOTALS >>{_m(tot['cash']):>26}{_m(tot['account']):>11}"
        f"{_m(tot['total']):>15}{_m(tot['gp']):>14}{_m(tot_pct):>15}{'':11}{tot['qty']:>22.0f}",
    ]
    pages.append("\n".join(dept))

    return "\f".join(pages)
