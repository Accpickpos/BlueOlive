"""Day-end process + Detailed End of Day Report (plain text)."""

from datetime import date
from decimal import Decimal

from apps.cash_book.models import CashBookTransaction
from apps.debtors.models import Debtor
from apps.pos.models import (
    CashSale,
    CashSaleLine,
    Invoice,
    InvoiceLine,
    Payout,
    ReceiptOnAccount,
    Tender,
)
from apps.settings.day_end_report import build_report_text, collect
from apps.settings.models import SalesDepartment, SystemConfiguration, TaxCode
from apps.settings.period_end_services import DayEndService
from apps.stock_control.models import StockItem
from django.contrib.auth import get_user_model
from django.test import TestCase

DAY = date(2026, 11, 24)


class DayEndReportTests(TestCase):
    def setUp(self):
        TaxCode.objects.create(code=1, description="Standard", rate=Decimal("15.00"))
        SystemConfiguration.objects.all().delete()
        SystemConfiguration.objects.create(shop_name="Trevor Smith Benoni")
        dept = SalesDepartment.objects.create(number=2, name="SPORTS")
        StockItem.objects.create(
            stock_code="BALL1",
            description="Ball",
            department=dept,
            cost_price=Decimal("50.00"),
            selling_price_1=Decimal("100.00"),
        )
        self.debtor = Debtor.objects.create(dno=1332, dname="ACADEMIA PRIVAAT SKOOL")
        User = get_user_model()
        # John captures the invoice, Mary rings up the till transactions
        self.john = User.objects.create_user(
            username="john",
            email="john@example.com",
            password="x",  # nosec B105 B106 - test fixture password
            first_name="John",
            last_name="Abrahams",
            is_superuser=True,  # no tenant needed in tests
        )
        self.mary = User.objects.create_user(
            username="mary",
            email="mary@example.com",
            password="x",  # nosec B105 B106 - test fixture password
            first_name="Mary",
            last_name="Smith",
            is_superuser=True,
        )

        sale = CashSale.objects.create(
            sale_number="48832",
            sale_date=DAY,
            station_number=10,
            cashier=self.mary,
            is_posted=True,
            subtotal=Decimal("100.00"),
            vat_amount=Decimal("15.00"),
            total_amount=Decimal("115.00"),
            change_given=Decimal("5.00"),
        )
        CashSaleLine.objects.create(
            cash_sale=sale,
            line_number=1,
            stock_code="BALL1",
            description="Ball",
            quantity=Decimal("1"),
            unit_price=Decimal("100"),
            line_total=Decimal("115.00"),
            vat_amount=Decimal("15.00"),
            line_profit=Decimal("50.00"),
        )
        Tender.objects.create(
            cash_sale=sale, tender_type="CASH", amount=Decimal("120.00")
        )

        inv = Invoice.objects.create(
            invoice_number="47924",
            invoice_date=DAY,
            debtor=self.debtor,
            subtotal=Decimal("200.00"),
            vat_amount=Decimal("30.00"),
            total_amount=Decimal("230.00"),
            status="POSTED",
            is_posted=True,
            created_by="john",
        )
        InvoiceLine.objects.create(
            invoice=inv,
            line_number=1,
            stock_code="BALL1",
            description="Ball",
            quantity=Decimal("2"),
            unit_price=Decimal("100"),
            line_total=Decimal("200.00"),
            vat_amount=Decimal("30.00"),
            line_profit=Decimal("100.00"),
        )

        ReceiptOnAccount.objects.create(
            receipt_number="31368",
            receipt_date=DAY,
            debtor_account="1332",
            debtor_name="ACADEMIA PRIVAAT SKOOL",
            amount=Decimal("500.00"),
            total_amount=Decimal("500.00"),
            tender_type="CHEQUE",
            station_number=10,
            cashier=self.mary,
            is_posted=True,
        )
        Payout.objects.create(
            payout_date=DAY,
            amount=Decimal("20.00"),
            payee="SPAR",
            description="GROCERIES",
            station_number=10,
            cashier=self.mary,
        )
        CashBookTransaction.objects.create(
            transaction_type="RECEIPT",
            transaction_number="CB1",
            transaction_date=DAY,
            amount=Decimal("10.00"),
            description="x",
            audit_type=2,
        )

    def test_collect_groups_and_tenders(self):
        users = collect(DAY)
        # grouped per user, ordered by name
        self.assertEqual(list(users), [self.john.pk, self.mary.pk])
        self.assertEqual(users[self.john.pk].user_name, "JOHN ABRAHAMS")
        mary = users[self.mary.pk]
        # cash kept = 120 tendered - 5 change - 20 payout
        self.assertEqual(mary.cash, Decimal("95.00"))
        self.assertEqual(mary.cheque, Decimal("500.00"))
        inv = Invoice.objects.get(invoice_number="47924")
        self.assertEqual(users[self.john.pk].invoices, inv.total_amount)
        self.assertEqual(mary.invoice_count, 0)

    def test_report_text_contains_sections_and_lines(self):
        text = build_report_text(DAY)
        for needle in [
            "Detailed End of Day Report",
            "CS  48832 ",
            "IN  47924 ",
            "ACADEMIA PRIVAAT SKOOL",
            "PM  31368",
            "SUB-TOTALS FOR USER :MARY SMITH",
            "G R A N D    T O T A L S",
            "Payout Details Report",
            "Departmental Performance for Day-End",
            "002 SPORTS",
        ]:
            self.assertIn(needle, text)
        # department sales are excl VAT: 100 cash + 200 account
        self.assertRegex(text, r"002 SPORTS\s+100\.00\s+200\.00\s+300\.00")

    def test_page_layout_matches_printout(self):
        pages = build_report_text(DAY).split("\f")
        # John's page, Mary's page (+ grand totals), payouts, departments
        self.assertEqual(len(pages), 4)
        first = pages[0].split("\n")
        self.assertEqual(len(first), 60)  # full printed page with footer
        self.assertTrue(first[0].startswith("Date  :24/11/2026"))
        self.assertEqual(first[0].index("Page :"), 138)
        self.assertEqual(first[3][:22], "Type & No. Time Numbr ")
        self.assertEqual(first[0].index("TREVOR SMITH BENONI"), 73)
        self.assertTrue(
            first[-2].startswith("  Registered User : TREVOR SMITH BENONI ")
        )
        self.assertTrue(
            first[-1].startswith(
                "  Software by     : INDEPENDENT SYSTEMS                    "
                "INDEPENDENT SYSTEMS                    INDEPENDENT SYSTEMS "
            )
        )
        self.assertIn(" Day End Totals TREVOR SMITH BENONI  ", pages[1])
        self.assertIn("SUB-TOTALS FOR USER :JOHN ABRAHAMS", first)
        self.assertIn("Us  Invoices  C/ Notes", pages[0])
        self.assertNotIn("CS  48832", pages[0])
        self.assertIn("CS  48832", pages[1])
        # invoice line: number right-aligned in 7, debtor no. in 5, name in 25
        self.assertIn("IN  47924 ", pages[0])
        self.assertRegex(
            pages[0], r"IN  47924 \d\d:\d\d  1332 ACADEMIA PRIVAAT SKOOL   "
        )
        # last user's page carries the grand totals instead of a footer
        self.assertIn(" **** G R A N D    T O T A L S ****", pages[1])
        self.assertNotIn("Registered User", pages[1])
        self.assertIn("1 x  POS Pay Outs", pages[2])
        self.assertIn("       TOTALS >>", pages[3])

    def test_run_day_end_succeeds_and_saves_report_text(self):
        result = DayEndService.run_day_end(process_date=DAY)
        self.assertTrue(result.success, result.errors)
        self.assertIn("Detailed End of Day Report", result.details["report_text"])
        ops = {op["operation"]: op for op in result.details["operations"]}
        self.assertEqual(ops["cashbook_summary"]["data"]["total_income"], 10.0)
