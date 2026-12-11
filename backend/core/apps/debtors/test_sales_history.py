from datetime import date
from decimal import Decimal

from apps.debtors.models import Debtor, DebtorTransaction
from apps.debtors.sales_history import account_sales_history
from apps.pos.models import CreditNote, CreditNoteLine, Invoice, InvoiceLine
from apps.settings.models import SalesDepartment, TaxCode
from apps.stock_control.models import StockItem, StockTransaction
from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIClient


class AccountSalesHistoryTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.tax = TaxCode.objects.create(
            code=1, description="VAT", rate=Decimal("15.00")
        )
        cls.dept = SalesDepartment.objects.create(number=7, name="Hardware")
        cls.item = StockItem.objects.create(
            stock_code="HAM001",
            description="Hammer",
            department=cls.dept,
            tax_code=cls.tax,
            cost_price=Decimal("60.00"),
        )
        cls.debtor = Debtor.objects.create(dno=80101, dname="History Debtor")
        cls.other = Debtor.objects.create(dno=80102, dname="Other Debtor")

    def _invoice(self, number, debtor=None, status="POSTED", is_posted=True):
        inv = Invoice.objects.create(
            invoice_number=number,
            invoice_date=date(2026, 3, 10),
            debtor=debtor or self.debtor,
            status=status,
            is_posted=is_posted,
        )
        InvoiceLine.objects.create(
            invoice=inv,
            line_number=1,
            stock_code="HAM001",
            description="Hammer",
            quantity=Decimal("2"),
            unit_price=Decimal("100.00"),
            cost_price=Decimal("60.00"),
            vat_rate=Decimal("15.00"),
        )
        return inv

    def test_invoice_line_has_type_number_code_and_department(self):
        self._invoice("INV-1")
        DebtorTransaction.objects.create(
            debtor=self.debtor,
            transaction_number="000042",
            transaction_type="IN",
            transaction_date=date(2026, 3, 10),
            subtotal=Decimal("200.00"),
            vat_amount=Decimal("30.00"),
            total_amount=Decimal("230.00"),
            source_type="INVOICE",
            source_reference="INV-1",
        )

        rows = account_sales_history(self.debtor)

        self.assertEqual(len(rows), 1)
        row = rows[0]
        self.assertEqual(row["transaction_type"], "IN")
        self.assertEqual(row["transaction_type_display"], "Invoice")
        self.assertEqual(row["transaction_number"], "000042")
        self.assertEqual(row["reference"], "INV-1")
        self.assertEqual(row["stock_code"], "HAM001")
        self.assertEqual(row["department_number"], 7)
        self.assertEqual(row["department_name"], "Hardware")
        self.assertEqual(row["quantity"], 2.0)
        self.assertEqual(row["line_total"], 200.0)
        self.assertEqual(row["gross_profit"], 80.0)

    def test_excludes_drafts_voids_and_other_debtors(self):
        self._invoice("INV-DRAFT", status="DRAFT", is_posted=False)
        self._invoice("INV-OTHER", debtor=self.other)
        self.assertEqual(account_sales_history(self.debtor), [])

    def test_account_credit_note_is_negative(self):
        cn = CreditNote.objects.create(
            credit_number="CN-1",
            credit_date=date(2026, 3, 11),
            debtor_account=str(self.debtor.dno),
            refund_type="ACCOUNT",
            is_posted=True,
        )
        CreditNoteLine.objects.create(
            credit_note=cn,
            line_number=1,
            stock_code="HAM001",
            description="Hammer",
            quantity=Decimal("1"),
            unit_price=Decimal("100.00"),
            line_total=Decimal("115.00"),
            vat_amount=Decimal("15.00"),
        )

        (row,) = account_sales_history(self.debtor)

        self.assertEqual(row["transaction_type_display"], "Credit Note")
        self.assertEqual(row["quantity"], -1.0)
        self.assertEqual(row["line_total"], -100.0)
        self.assertEqual(row["gross_profit"], -40.0)

    def test_legacy_stock_line_takes_type_from_ledger(self):
        DebtorTransaction.objects.create(
            debtor=self.debtor,
            transaction_number="000123",
            transaction_type="CS",
            transaction_date=date(2026, 2, 1),
            subtotal=Decimal("50.00"),
            vat_amount=Decimal("7.50"),
            total_amount=Decimal("57.50"),
        )
        StockTransaction.objects.create(
            stock_item=self.item,
            transaction_type="SALE",
            transaction_date=date(2026, 2, 1),
            transaction_number=123,
            quantity_out=Decimal("1"),
            unit_cost=Decimal("30.00"),
            value=Decimal("50.00"),
            department=self.dept,
            debtor=self.debtor,
        )

        (row,) = account_sales_history(self.debtor)

        self.assertEqual(row["transaction_type"], "CS")
        self.assertEqual(row["transaction_type_display"], "Cash Sale")
        self.assertEqual(row["transaction_number"], "123")
        self.assertEqual(row["selling_price"], 50.0)
        self.assertEqual(row["gross_profit"], 20.0)

    def test_date_range_filter(self):
        self._invoice("INV-1")
        self.assertEqual(
            account_sales_history(self.debtor, start_date="2026-04-01"), []
        )
        self.assertEqual(
            len(account_sales_history(self.debtor, end_date="2026-03-31")), 1
        )

    def test_endpoint_url(self):
        self._invoice("INV-1")
        user = get_user_model().objects.create_superuser("admin", "a@example.com", "pw")
        client = APIClient()
        client.force_authenticate(user)

        resp = client.get(f"/api/v1/debtors/{self.debtor.dno}/sales-history/")

        self.assertEqual(resp.status_code, 200, resp.content)
        body = resp.json()
        body = body.get("data", body)
        self.assertEqual(body["account_name"], "History Debtor")
        self.assertEqual(len(body["sales_transactions"]), 1)
