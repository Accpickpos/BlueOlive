"""Tests for Debtors Reports > Area/User Report."""

from datetime import date
from decimal import Decimal

from apps.debtors import area_user_report as au
from apps.debtors.models import Darea, Debtor
from apps.pos.models import Invoice, InvoiceLine
from apps.settings.models import SalesDepartment, TaxCode
from apps.stock_control.models import StockItem, StockTransaction
from django.contrib.auth import get_user_model
from django.test import TestCase

D = Decimal
REPORT_DATE = date(2026, 3, 20)


class AreaUserReportTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        User = get_user_model()
        User.objects.create_user(
            username="anna",
            email="anna@example.test",
            password="x",  # nosec B105 B106 - test fixture password
            tenant_id=1,
            first_name="Anna",
            last_name="Able",
        )
        User.objects.create_user(
            username="ben",
            email="ben@example.test",
            password="x",  # nosec B105 B106 - test fixture password
            tenant_id=1,
            first_name="Ben",
            last_name="Brown",
        )
        User.objects.create_user(
            username="cara",
            email="cara@example.test",
            password="x",  # nosec B105 B106 - test fixture password
            tenant_id=1,
            first_name="Cara",
            last_name="Cole",
        )
        tax = TaxCode.objects.create(code=1, description="VAT", rate=D("15"))
        cls.dept = SalesDepartment.objects.create(number=3, name="Tools")
        cls.dept2 = SalesDepartment.objects.create(number=4, name="Paint")
        cls.saw = StockItem.objects.create(
            stock_code="SAW", description="Saw", department=cls.dept, tax_code=tax
        )
        cls.tin = StockItem.objects.create(
            stock_code="TIN", description="Tin", department=cls.dept2, tax_code=tax
        )
        cls.debtor = Debtor.objects.create(dno=83001, dname="Builder")

        inv = Invoice.objects.create(
            invoice_number="INV-9",
            invoice_date=date(2026, 3, 5),
            debtor=cls.debtor,
            status="POSTED",
            is_posted=True,
            created_by="anna",
        )
        InvoiceLine.objects.create(
            invoice=inv,
            line_number=1,
            stock_code="SAW",
            description="Saw",
            quantity=D("1"),
            unit_price=D("300"),
            cost_price=D("200"),
            vat_rate=D("15"),
        )

        def sale(item, value, cost, when, user, ref):
            StockTransaction.objects.create(
                stock_item=item,
                transaction_type="SALE",
                transaction_date=when,
                comments=ref,
                quantity_out=D("1"),
                value=value,
                unit_cost=cost,
                department=item.department,
                created_by=user,
            )

        sale(cls.tin, D("50"), D("30"), date(2026, 3, 6), "ben", "CS-1")
        sale(cls.saw, D("300"), D("200"), date(2026, 3, 7), "ben", "CS-2")
        sale(cls.tin, D("40"), D("30"), date(2026, 1, 9), "anna", "CS-0")
        sale(cls.tin, D("10"), D("5"), date(2026, 3, 8), "", "CS-3")

    def test_ytd(self):
        data = au.ytd_report(REPORT_DATE)
        rows = {r["salesman"]: r for r in data["rows"]}
        self.assertEqual(list(rows), ["Anna Able", "Ben Brown", "Unassigned"])
        self.assertEqual(rows["Anna Able"]["months"], [D("40"), D("0"), D("300")])
        self.assertEqual(rows["Ben Brown"]["total"], D("350"))
        self.assertEqual(data["grand_total"], D("700"))
        with_zero = au.ytd_report(
            REPORT_DATE, include_zero=True, all_usernames=["cara"]
        )
        self.assertIn("Cara Cole", [r["salesman"] for r in with_zero["rows"]])

    def test_detailed_filters(self):
        start, end = date(2026, 3, 1), REPORT_DATE
        data = au.detailed_report(start, end)
        self.assertEqual(
            [s["salesman"] for s in data["salesmen"]],
            ["Anna Able", "Ben Brown", "Unassigned"],
        )
        anna = data["salesmen"][0]["sections"][0]["rows"][0]
        self.assertEqual(
            (anna["account"], anna["gp"], anna["gp_pct"]),
            ("83001 Builder", D("100"), 33.33),
        )

        only_ben = au.detailed_report(start, end, start_user="ben", end_user="ben")
        self.assertEqual([s["username"] for s in only_ben["salesmen"]], ["ben"])

        cash = au.detailed_report(start, end, values="cash")
        self.assertEqual([s["username"] for s in cash["salesmen"]], ["ben", ""])

        by_dept = au.detailed_report(
            start, end, start_user="ben", end_user="ben", by_dept=True, mode="totals"
        )
        sections = by_dept["salesmen"][0]["sections"]
        self.assertEqual(
            [s["department"] for s in sections], ["3 – Tools", "4 – Paint"]
        )
        self.assertEqual(sections[1]["totals"]["value"], D("50"))

    def test_masterfile(self):
        Darea.objects.create(darea="5", dareaname="East")
        Debtor.objects.create(
            dno=83002,
            dname="A",
            darea=5,
            dsalesm=D("10"),
            dsalesy=D("100"),
            dprofity=D("25"),
        )
        Debtor.objects.create(
            dno=83003, dname="B", darea=5, dsalesm=D("5"), dsalesy=D("50")
        )
        data = au.masterfile_report(Debtor.objects.filter(dno__in=[83002, 83003]))
        (row,) = data["rows"]
        self.assertEqual(
            (row["salesman"], row["accounts"], row["sales_ytd"]),
            ("5 – East", 2, D("150")),
        )
        self.assertEqual(row["gp_pct_ytd"], 16.67)
        self.assertEqual(
            au.masterfile_report(Debtor.objects.filter(dno=83002), keys=["u:1"])[
                "rows"
            ],
            [],
        )

    def test_endpoint(self):
        from rest_framework.test import APIClient

        admin = get_user_model().objects.create_superuser(
            username="au",
            email="a@example.com",
            password="x",  # nosec B105 B106 - test fixture password
        )
        client = APIClient()
        client.force_authenticate(admin)
        url = "/api/v1/debtors/area-user-report/"
        for params in (
            {"type": "ytd", "report_date": "2026-03-20", "include_zero": "yes"},
            {
                "type": "detailed",
                "start_date": "2026-03-01",
                "end_date": "2026-03-20",
                "by_dept": "yes",
                "values": "cash",
            },
            {"type": "masterfile", "salesmen": "a:5,none"},
        ):
            r = client.get(url, params)
            self.assertEqual(r.status_code, 200, (params, r.content))
        self.assertEqual(client.get(url, {"type": "detailed"}).status_code, 400)
