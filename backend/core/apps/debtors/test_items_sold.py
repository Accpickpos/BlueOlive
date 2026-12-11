"""Tests for Debtors Reports > Items Sold."""

from datetime import date
from decimal import Decimal

from apps.creditors.models import Creditor
from apps.debtors import items_sold
from apps.debtors.models import Debtor
from apps.pos.models import Invoice, InvoiceLine
from apps.settings.models import SalesDepartment, TaxCode
from apps.stock_control.models import StockItem, StockTransaction
from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIClient

D = Decimal


class ItemsSoldTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        tax = TaxCode.objects.create(code=1, description="VAT", rate=D("15"))
        tools = SalesDepartment.objects.create(number=3, name="Tools")
        paint = SalesDepartment.objects.create(number=4, name="Paint")
        acme = Creditor.objects.create(supplier_number="S100", name="Acme")
        zeta = Creditor.objects.create(supplier_number="S900", name="Zeta")
        saw = StockItem.objects.create(
            stock_code="SAW",
            description="Saw",
            department=tools,
            tax_code=tax,
            supplier=acme,
        )
        StockItem.objects.create(
            stock_code="TIN",
            description="Tin",
            department=paint,
            tax_code=tax,
            supplier=zeta,
        )
        cls.a = Debtor.objects.create(dno=85001, dname="Alpha", darea=2)
        cls.b = Debtor.objects.create(dno=85002, dname="Bravo")
        cls.n = 0

        def invoice(debtor, when, code, qty, price, cost):
            cls.n += 1
            inv = Invoice.objects.create(
                invoice_number=f"INV-{cls.n}",
                invoice_date=when,
                debtor=debtor,
                status="POSTED",
                is_posted=True,
            )
            InvoiceLine.objects.create(
                invoice=inv,
                line_number=1,
                stock_code=code,
                description=code.title(),
                quantity=D(qty),
                unit_price=D(price),
                cost_price=D(cost),
                vat_rate=D("15"),
            )

        invoice(cls.a, date(2026, 3, 5), "SAW", "2", "300", "200")  # value 600 cost 400
        invoice(cls.a, date(2026, 3, 9), "TIN", "10", "50", "20")  # value 500 cost 200
        invoice(cls.b, date(2026, 3, 9), "SAW", "1", "300", "200")
        invoice(cls.a, date(2026, 2, 1), "SAW", "3", "300", "200")
        invoice(cls.a, date(2025, 12, 31), "SAW", "6", "300", "200")
        invoice(
            cls.a, date(2025, 11, 30), "SAW", "9", "300", "200"
        )  # outside 3-month window
        # A cash sale is not an item sold to a debtor.
        StockTransaction.objects.create(
            stock_item=saw,
            transaction_type="SALE",
            transaction_date=date(2026, 3, 6),
            comments="CS-1",
            quantity_out=D("5"),
            value=D("1500"),
            unit_cost=D("200"),
            department=tools,
        )

    def test_mtd(self):
        data = items_sold.mtd_report(date(2026, 3, 1), date(2026, 3, 31))
        rows = {r["stock_code"]: r for r in data["rows"]}
        self.assertEqual(list(rows), ["SAW", "TIN"])  # department order
        self.assertEqual(
            (rows["SAW"]["qty"], rows["SAW"]["value"], rows["SAW"]["gp"]),
            (D("3"), D("900"), D("300")),
        )
        self.assertEqual(rows["SAW"]["supplier"], "Acme")
        self.assertEqual(rows["TIN"]["gp_pct"], 60.0)
        self.assertEqual(data["totals"]["value"], D("1400"))

    def test_mtd_filters_and_sort(self):
        one = items_sold.mtd_report(
            date(2026, 3, 1), date(2026, 3, 31), debtor_id=self.b.id
        )
        self.assertEqual(
            [(r["stock_code"], r["qty"]) for r in one["rows"]], [("SAW", D("1"))]
        )
        dept = items_sold.mtd_report(date(2026, 3, 1), date(2026, 3, 31), start_dept=4)
        self.assertEqual([r["stock_code"] for r in dept["rows"]], ["TIN"])
        sup = items_sold.mtd_report(
            date(2026, 3, 1), date(2026, 3, 31), end_supplier="S500"
        )
        self.assertEqual([r["stock_code"] for r in sup["rows"]], ["SAW"])
        by_qty = items_sold.mtd_report(date(2026, 3, 1), date(2026, 3, 31), sort="qty")
        self.assertEqual([r["stock_code"] for r in by_qty["rows"]], ["TIN", "SAW"])
        by_profit = items_sold.mtd_report(
            date(2026, 3, 1), date(2026, 3, 31), sort="profit"
        )
        self.assertEqual([r["stock_code"] for r in by_profit["rows"]], ["SAW", "TIN"])
        with self.assertRaises(ValueError):
            items_sold.mtd_report(date(2026, 3, 1), date(2026, 3, 31), sort="nope")

    def test_history(self):
        data = items_sold.history_report(
            date(2026, 3, 20), months=3, debtor_id=self.a.id
        )
        self.assertEqual(
            [m["label"] for m in data["months"]], ["Dec 2025", "Jan 2026", "Feb 2026"]
        )
        saw = {r["stock_code"]: r for r in data["rows"]}["SAW"]
        self.assertEqual(saw["months"], [D("6"), D("0"), D("3")])
        self.assertEqual(
            (saw["total"], saw["average"], saw["current"]), (D("9"), D("3.00"), D("2"))
        )
        year = items_sold.history_report(
            date(2026, 3, 20), months=12, debtor_id=self.a.id
        )
        self.assertEqual(year["months"][0]["label"], "Mar 2025")
        self.assertEqual(
            {r["stock_code"]: r for r in year["rows"]}["SAW"]["total"], D("18")
        )

    def test_endpoint(self):
        user = get_user_model().objects.create_superuser(
            username="items",
            email="items@example.test",
            password="x",
            tenant_id=1,  # nosec B105 B106 - test fixture password
        )
        client = APIClient()
        client.force_authenticate(user)
        res = client.get(
            "/api/v1/debtors/items-sold/",
            {
                "type": "history",
                "months": "3",
                "account": "85001",
                "report_date": "2026-03-20",
            },
        )
        self.assertEqual(res.status_code, 200, res.content)
        body = res.json()
        body = body.get("data", body)
        self.assertEqual(body["account"]["name"], "Alpha")
        self.assertEqual(
            client.get("/api/v1/debtors/items-sold/", {"type": "mtd"}).status_code, 400
        )
        self.assertEqual(
            client.get("/api/v1/debtors/items-sold/", {"account": "99999"}).status_code,
            400,
        )
