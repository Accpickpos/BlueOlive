"""Tests for Debtors Reports > Transactions."""

from datetime import date
from decimal import Decimal

from apps.debtors.models import Debtor
from apps.debtors.services import DebtorService
from apps.debtors.transactions_report import transactions_report
from apps.pos.models import Invoice
from django.test import TestCase

D = Decimal
DAY = date(2026, 4, 10)


class TransactionsReportTests(TestCase):
    def setUp(self):
        self.debtor = Debtor.objects.create(dno=82001, dname="Ledger Co")
        post = DebtorService.post_debtran
        post(
            self.debtor,
            "IN",
            D("115"),
            D("100"),
            D("15"),
            transaction_date=DAY,
            source_reference="INV-1",
        )
        Invoice.objects.create(
            invoice_number="INV-LB",
            invoice_date=DAY,
            debtor=self.debtor,
            laybye_number="LB-7",
        )
        post(
            self.debtor,
            "IN",
            D("230"),
            D("200"),
            D("30"),
            transaction_date=DAY,
            source_reference="INV-LB",
        )
        post(self.debtor, "CN", D("23"), D("20"), D("3"), transaction_date=DAY)
        rcp = post(self.debtor, "RCP", D("50"), transaction_date=DAY)
        rcp.settlement_discount = D("2.50")
        rcp.save(update_fields=["settlement_discount"])
        post(self.debtor, "INT", D("5"), transaction_date=DAY)
        post(
            self.debtor, "JD", D("7"), transaction_date=date(2026, 5, 1)
        )  # outside range
        self.qs = Debtor.objects.filter(dno=82001)

    def _report(self, **kw):
        return transactions_report(self.qs, date(2026, 4, 1), date(2026, 4, 30), **kw)

    def _section(self, data, kind):
        return next(s for s in data["sections"] if s["kind"] == kind)

    def test_all_kinds_grouped(self):
        data = self._report()
        counts = {s["kind"]: s["count"] for s in data["sections"]}
        self.assertEqual(counts["invoices"], 1)
        self.assertEqual(counts["laybye_sales"], 1)
        self.assertEqual(counts["credit_notes"], 1)
        self.assertEqual(counts["receipts"], 1)
        self.assertEqual(counts["settle_discount"], 1)
        self.assertEqual(counts["interest"], 1)
        self.assertEqual(counts["debit_journals"], 0)
        self.assertEqual(
            self._section(data, "laybye_sales")["totals"]["total"], D("230")
        )
        self.assertEqual(
            self._section(data, "credit_notes")["totals"]["total"], D("23")
        )  # shown positive
        self.assertEqual(
            self._section(data, "settle_discount")["totals"]["total"], D("2.50")
        )
        inv = self._section(data, "invoices")["rows"][0]
        self.assertEqual(
            (inv["excl"], inv["vat"], inv["dno"]), (D("100"), D("15"), 82001)
        )

    def test_selected_kinds_and_totals_mode(self):
        data = self._report(kinds=["receipts", "interest"], mode="totals")
        self.assertEqual(
            [s["kind"] for s in data["sections"]], ["receipts", "interest"]
        )
        self.assertEqual(data["sections"][0]["rows"], [])
        self.assertEqual(data["sections"][0]["totals"]["total"], D("50"))
        self.assertEqual(data["count"], 2)

    def test_endpoint(self):
        from django.contrib.auth import get_user_model
        from rest_framework.test import APIClient

        user = get_user_model().objects.create_superuser(
            username="tr",
            email="t@example.com",
            password="x",  # nosec B105 B106 - test fixture password
        )
        client = APIClient()
        client.force_authenticate(user)
        url = "/api/v1/debtors/transactions-report/"
        r = client.get(
            url,
            {
                "start_date": "2026-04-01",
                "end_date": "2026-04-30",
                "kinds": "invoices,laybye_sales",
            },
        )
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.data["count"], 2)
        self.assertEqual(
            client.get(
                url,
                {"start_date": "2026-04-01", "end_date": "2026-04-30", "kinds": "x"},
            ).status_code,
            400,
        )
        self.assertEqual(
            client.get(
                url, {"start_date": "2026-05-01", "end_date": "2026-04-30"}
            ).status_code,
            400,
        )
