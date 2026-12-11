"""Tests for Debtors Reports > Account Performance."""

from datetime import date
from decimal import Decimal

from apps.debtors import account_performance as ap
from apps.debtors.models import Debtor
from apps.pos.models import Invoice, InvoiceLine
from apps.settings.models import SalesDepartment, TaxCode
from apps.stock_control.models import StockItem, StockTransaction
from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIClient

D = Decimal
REPORT_DATE = date(2026, 3, 20)


class AccountPerformanceTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        tax = TaxCode.objects.create(code=1, description="VAT", rate=D("15"))
        dept = SalesDepartment.objects.create(number=3, name="Tools")
        saw = StockItem.objects.create(
            stock_code="SAW", description="Saw", department=dept, tax_code=tax
        )
        cls.a = Debtor.objects.create(
            dno=84001, dname="Alpha", salesman_user_id=7, salesman_name="Sam"
        )
        cls.b = Debtor.objects.create(dno=84002, dname="Bravo", darea=2)
        cls.c = Debtor.objects.create(dno=84003, dname="Charlie")
        cls.gone = Debtor.objects.create(dno=84004, dname="Gone", is_active=False)

        def invoice(no, debtor, when, price, cost):
            inv = Invoice.objects.create(
                invoice_number=no,
                invoice_date=when,
                debtor=debtor,
                status="POSTED",
                is_posted=True,
            )
            InvoiceLine.objects.create(
                invoice=inv,
                line_number=1,
                stock_code="SAW",
                description="Saw",
                quantity=D("1"),
                unit_price=price,
                cost_price=cost,
                vat_rate=D("15"),
            )

        invoice("INV-1", cls.a, date(2026, 3, 5), D("300"), D("200"))
        invoice("INV-2", cls.a, date(2026, 1, 10), D("100"), D("40"))
        invoice("INV-3", cls.b, date(2026, 2, 3), D("200"), D("150"))
        invoice("INV-4", cls.a, date(2025, 12, 1), D("999"), D("1"))  # last year
        # A cash sale is not an account sale.
        StockTransaction.objects.create(
            stock_item=saw,
            transaction_type="SALE",
            transaction_date=date(2026, 3, 6),
            comments="CS-1",
            quantity_out=D("1"),
            value=D("50"),
            unit_cost=D("30"),
            department=dept,
        )

    def test_sales_gp(self):
        data = ap.sales_gp_report(Debtor.objects.all(), REPORT_DATE)
        rows = {r["dno"]: r for r in data["rows"]}
        self.assertEqual(
            list(rows), [84001, 84002, 84003]
        )  # inactive with no sales left out
        a = rows[84001]
        self.assertEqual(
            (a["sales_mtd"], a["profit_mtd"], a["gp_pct_mtd"]),
            (D("300"), D("100"), 33.33),
        )
        self.assertEqual((a["sales_ytd"], a["profit_ytd"]), (D("400"), D("160")))
        self.assertEqual(rows[84002]["sales_mtd"], D("0"))
        self.assertEqual(rows[84002]["sales_ytd"], D("200"))
        self.assertEqual(data["totals"]["sales_ytd"], D("600"))

    def test_sales_gp_filters(self):
        skip = ap.sales_gp_report(Debtor.objects.all(), REPORT_DATE, skip_zero_mtd=True)
        self.assertEqual([r["dno"] for r in skip["rows"]], [84001])
        by_salesman = ap.sales_gp_report(
            Debtor.objects.all(), REPORT_DATE, salesman_keys=["a:2", ""]
        )
        self.assertEqual([r["dno"] for r in by_salesman["rows"]], [84002, 84003])
        ranged = ap.sales_gp_report(
            Debtor.objects.all(), REPORT_DATE, start_dno=84002, stop_dno=84002
        )
        self.assertEqual([r["dno"] for r in ranged["rows"]], [84002])
        with self.assertRaises(ValueError):
            ap.sales_gp_report(
                Debtor.objects.all(), REPORT_DATE, start_dno=84003, stop_dno=84001
            )

    def test_ytd_sales(self):
        data = ap.ytd_sales_report(Debtor.objects.all(), REPORT_DATE)
        rows = {r["dno"]: r for r in data["rows"]}
        self.assertNotIn(84004, rows)
        a = rows[84001]
        self.assertEqual(a["months"][:3], [D("100"), D("0"), D("300")])
        self.assertEqual(
            (a["current"], a["total_past"], a["ave_past"]),
            (D("300"), D("100"), D("50.00")),
        )
        self.assertEqual(data["totals"]["total_past"], D("300"))
        self.assertEqual(data["totals"]["months"][1], D("200"))
        with_inactive = ap.ytd_sales_report(
            Debtor.objects.all(), REPORT_DATE, ignore_inactive=False
        )
        self.assertIn(84004, [r["dno"] for r in with_inactive["rows"]])

    def test_endpoint(self):
        user = get_user_model().objects.create_superuser(
            username="perf",
            email="perf@example.test",
            password="x",
            tenant_id=1,  # nosec B105 B106 - test fixture password
        )
        client = APIClient()
        client.force_authenticate(user)
        res = client.get(
            "/api/v1/debtors/account-performance/",
            {"type": "ytd_sales", "report_date": "2026-03-20", "salesman_user": "7"},
        )
        self.assertEqual(res.status_code, 200, res.content)
        body = res.json()
        body = body.get("data", body)
        self.assertEqual([r["dno"] for r in body["rows"]], [84001])
        bad = client.get("/api/v1/debtors/account-performance/", {"type": "nope"})
        self.assertEqual(bad.status_code, 400)
