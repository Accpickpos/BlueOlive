"""Tests for Debtors Reports > Department Analysis."""

from datetime import date
from decimal import Decimal

from apps.debtors import department_analysis as da
from apps.debtors.models import Debtor
from apps.pos.models import CreditNote, Invoice, InvoiceLine
from apps.settings.models import SalesDepartment, TaxCode
from apps.stock_control.models import StockItem, StockTransaction
from django.test import TestCase

D = Decimal
REPORT_DATE = date(2026, 3, 20)


class DepartmentAnalysisTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        tax = TaxCode.objects.create(code=1, description="VAT", rate=D("15.00"))
        cls.hardware = SalesDepartment.objects.create(number=7, name="Hardware")
        cls.paint = SalesDepartment.objects.create(number=9, name="Paint")
        SalesDepartment.objects.create(number=12, name="Garden")  # never sold
        cls.hammer = StockItem.objects.create(
            stock_code="HAM001",
            description="Hammer",
            department=cls.hardware,
            tax_code=tax,
            cost_price=D("60"),
        )
        cls.brush = StockItem.objects.create(
            stock_code="BR001",
            description="Brush",
            department=cls.paint,
            tax_code=tax,
            cost_price=D("5"),
        )
        cls.debtor = Debtor.objects.create(dno=81001, dname="Builder")
        cls.other = Debtor.objects.create(dno=81002, dname="Painter")

        # Account: invoice for 2 hammers (200 excl, cost 120) on 10 March.
        inv = Invoice.objects.create(
            invoice_number="INV-1",
            invoice_date=date(2026, 3, 10),
            debtor=cls.debtor,
            status="POSTED",
            is_posted=True,
        )
        InvoiceLine.objects.create(
            invoice=inv,
            line_number=1,
            stock_code="HAM001",
            description="Hammer",
            quantity=D("2"),
            unit_price=D("100"),
            cost_price=D("60"),
            vat_rate=D("15"),
        )

        def move(item, kind, qty, value, cost, when, ref, debtor=None):
            out = kind == "SALE"
            StockTransaction.objects.create(
                stock_item=item,
                transaction_type=kind,
                transaction_date=when,
                comments=ref,
                quantity_out=qty if out else 0,
                quantity_in=0 if out else qty,
                value=value,
                unit_cost=cost,
                department=item.department,
                debtor=debtor,
            )

        # Cash: 4 brushes (40 excl, cost 20) and a 1-hammer cash sale (100, cost 60).
        move(cls.brush, "SALE", D("4"), D("40"), D("5"), date(2026, 3, 12), "CS-1")
        move(cls.hammer, "SALE", D("1"), D("100"), D("60"), date(2026, 3, 13), "CS-2")
        # Account credit note: 1 brush back (10 excl) for the painter.
        CreditNote.objects.create(
            credit_number="CN-1",
            credit_date=date(2026, 3, 14),
            debtor_account="81002",
            refund_type="ACCOUNT",
            is_posted=True,
        )
        move(
            cls.brush, "SALE_RETURN", D("1"), D("10"), D("5"), date(2026, 3, 14), "CN-1"
        )
        # February cash sale (only in YTD).
        move(cls.brush, "SALE", D("2"), D("20"), D("5"), date(2026, 2, 5), "CS-0")

    def test_lines_split_cash_and_account(self):
        lines = da.sales_lines(date(2026, 3, 1), REPORT_DATE)
        kinds = sorted((ln["doc"], ln["kind"]) for ln in lines)
        self.assertEqual(
            kinds,
            [
                ("CN-1", "account"),
                ("CS-1", "cash"),
                ("CS-2", "cash"),
                ("INV-1", "account"),
            ],
        )
        cn = next(ln for ln in lines if ln["doc"] == "CN-1")
        self.assertEqual(
            (cn["qty"], cn["value"], cn["customer"]),
            (D("-1"), D("-10"), "81002 Painter"),
        )

    def test_current(self):
        data = da.current_report(REPORT_DATE, include_vat=True)
        rows = {r["number"]: r for r in data["rows"]}
        self.assertEqual(set(rows), {7, 9})
        self.assertEqual(rows[7]["sales"], D("300"))
        self.assertEqual(rows[7]["gp"], D("120"))
        self.assertEqual(rows[9]["sales"], D("30"))
        self.assertEqual(rows[9]["vat"], D("4.50"))
        self.assertEqual(data["totals"]["sales"], D("330"))
        self.assertEqual(rows[7]["pct_of_total"], 90.91)

        with_zero = da.current_report(REPORT_DATE, include_zero=True)
        self.assertIn(12, [r["number"] for r in with_zero["rows"]])
        self.assertNotIn("vat", with_zero["rows"][0])

        from_dept_8 = da.current_report(REPORT_DATE, start_dept=8)
        self.assertEqual([r["number"] for r in from_dept_8["rows"]], [9])

    def test_ytd(self):
        data = da.ytd_report(REPORT_DATE)
        self.assertEqual([m["label"] for m in data["months"]], ["Jan", "Feb", "Mar"])
        paint = next(r for r in data["rows"] if r["number"] == 9)
        self.assertEqual(paint["months"], [D("0"), D("20"), D("30")])
        self.assertEqual(paint["total"], D("50"))
        self.assertEqual(data["grand_total"], D("350"))

    def test_detailed_and_totals(self):
        data = da.detailed_report(REPORT_DATE, start_dept=7, end_dept=7)
        (dept,) = data["departments"]
        self.assertEqual([r["doc"] for r in dept["rows"]], ["INV-1", "CS-2"])
        self.assertEqual(dept["totals"]["value"], D("300"))

        totals = da.detailed_report(REPORT_DATE, mode="totals")
        paint = next(d for d in totals["departments"] if d["number"] == 9)
        self.assertEqual(paint["rows"][0]["qty"], D("3"))
        self.assertEqual(paint["rows"][0]["value"], D("30"))

        only_builder = da.detailed_report(REPORT_DATE, debtor_id=self.debtor.id)
        self.assertEqual(
            [r["doc"] for d in only_builder["departments"] for r in d["rows"]],
            ["INV-1"],
        )

    def test_cash_account(self):
        data = da.cash_account_report(date(2026, 3, 1), REPORT_DATE, include_qty=True)
        rows = {r["number"]: r for r in data["rows"]}
        self.assertEqual(
            (rows[7]["cash"], rows[7]["account"], rows[7]["total"]),
            (D("100"), D("200"), D("300")),
        )
        self.assertEqual(
            (rows[9]["cash"], rows[9]["account"], rows[9]["qty"]),
            (D("40"), D("-10"), D("3")),
        )
        self.assertEqual(data["totals"]["total"], D("330"))
        self.assertNotIn(
            "qty", da.cash_account_report(date(2026, 3, 1), REPORT_DATE)["rows"][0]
        )

    def test_endpoint(self):
        from django.contrib.auth import get_user_model
        from rest_framework.test import APIClient

        user = get_user_model().objects.create_superuser(
            username="dept",
            email="d@example.com",
            password="x",  # nosec B105 B106 - test fixture password
        )
        client = APIClient()
        client.force_authenticate(user)
        url = "/api/v1/debtors/department-analysis/"
        for params in (
            {"type": "current", "report_date": "2026-03-20", "include_vat": "yes"},
            {"type": "ytd", "report_date": "2026-03-20"},
            {
                "type": "detailed",
                "report_date": "2026-03-20",
                "mode": "totals",
                "account": "81001",
            },
            {
                "type": "cash_account",
                "start_date": "2026-03-01",
                "end_date": "2026-03-20",
            },
        ):
            r = client.get(url, params)
            self.assertEqual(r.status_code, 200, (params, r.content))
        self.assertEqual(
            client.get(url, {"type": "detailed", "account": "99999"}).status_code, 400
        )
        self.assertEqual(client.get(url, {"type": "cash_account"}).status_code, 400)
