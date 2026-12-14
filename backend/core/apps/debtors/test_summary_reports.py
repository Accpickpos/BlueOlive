"""
Tests for the Total Debtors Summary enquiry (weekly / monthly age analysis
and the control enquiry). Covered at the service layer, same convention as
test_module_audit_fixes.py.
"""

from datetime import date, timedelta
from decimal import Decimal

from apps.debtors.models import Debtor
from apps.debtors.services import DebtorService
from apps.debtors.summary_reports import (
    control_enquiry,
    monthly_age_analysis,
    weekly_age_analysis,
)
from django.test import TestCase

D = Decimal
TODAY = date.today()


def days_ago(n):
    return TODAY - timedelta(days=n)


class WeeklyAgeAnalysisTests(TestCase):
    def setUp(self):
        self.alpha = Debtor.objects.create(dno=80002, dname="Alpha Traders")
        self.zulu = Debtor.objects.create(dno=80001, dname="Zulu Stores")
        self.quiet = Debtor.objects.create(
            dno=80003, dname="Mike Quiet", d90=D("40.00")
        )

        # Alpha: invoice 100 this week, 200 two weeks ago, 300 six weeks ago,
        # then pays 250 (settles the oldest debt first).
        DebtorService.post_debtran(
            self.alpha, "IN", D("300.00"), transaction_date=days_ago(42)
        )
        DebtorService.post_debtran(
            self.alpha, "IN", D("200.00"), transaction_date=days_ago(9)
        )
        DebtorService.post_debtran(
            self.alpha, "IN", D("100.00"), transaction_date=days_ago(2)
        )
        DebtorService.post_debtran(
            self.alpha, "RCP", D("250.00"), transaction_date=days_ago(1)
        )

        DebtorService.post_debtran(
            self.zulu, "IN", D("50.00"), transaction_date=days_ago(20)
        )

    def _rows(self, **kwargs):
        data = weekly_age_analysis(
            Debtor.objects.filter(dno__gte=80001, dno__lte=80003), **kwargs
        )
        return data, {r["dno"]: r for r in data["rows"]}

    def test_balance_fills_newest_weeks_first(self):
        _, rows = self._rows()
        alpha = rows[80002]
        self.assertEqual(alpha["total_due"], D("350.00"))
        self.assertEqual(alpha["week1"], D("100.00"))
        self.assertEqual(alpha["week2"], D("200.00"))
        self.assertEqual(alpha["week3"], D("0.00"))
        self.assertEqual(alpha["older"], D("50.00"))

    def test_rows_sum_to_total_due(self):
        data, _ = self._rows()
        for r in data["rows"]:
            self.assertEqual(
                r["week1"] + r["week2"] + r["week3"] + r["week4"] + r["older"],
                r["total_due"],
            )
        self.assertEqual(data["totals"]["total_due"], D("440.00"))

    def test_imported_balance_without_history_is_older(self):
        _, rows = self._rows()
        self.assertEqual(rows[80003]["older"], D("40.00"))

    def test_sort_alpha_and_numeric(self):
        data, _ = self._rows(sort="alpha")
        self.assertEqual(
            [r["name"] for r in data["rows"]],
            ["Alpha Traders", "Mike Quiet", "Zulu Stores"],
        )
        data, _ = self._rows(sort="numeric")
        self.assertEqual([r["dno"] for r in data["rows"]], [80001, 80002, 80003])

    def test_exclude_accounts_with_no_transactions(self):
        _, rows = self._rows(include_no_transactions=False)
        self.assertNotIn(80003, rows)
        self.assertIn(80001, rows)

    def test_filter_to_one_salesman(self):
        self.zulu.salesman_user_id = 42
        self.zulu.save()
        self.quiet.darea = 5
        self.quiet.save()
        _, rows = self._rows(salesman_user="42")
        self.assertEqual(list(rows), [80001])
        _, rows = self._rows(salesman="5")
        self.assertEqual(list(rows), [80003])

    def test_second_line_details(self):
        _, rows = self._rows()
        self.assertIn("telephone", rows[80002])
        self.assertIn("last_payment_date", rows[80002])

    def test_credit_balance_shown_in_week1(self):
        DebtorService.post_debtran(
            self.zulu, "RCP", D("80.00"), transaction_date=days_ago(1)
        )
        _, rows = self._rows()
        self.assertEqual(rows[80001]["total_due"], D("-30.00"))
        self.assertEqual(rows[80001]["week1"], D("-30.00"))
        self.assertEqual(rows[80001]["older"], D("0.00"))


class MonthlyAgeAnalysisTests(TestCase):
    def setUp(self):
        Debtor.objects.create(
            dno=81001, dname="Bravo", darea=1, dcrnt=D("10"), d30=D("20")
        )
        Debtor.objects.create(dno=81002, dname="Alpha", darea=2, d180=D("500"))
        Debtor.objects.create(dno=81003, dname="Charlie", darea=1)
        self.qs = Debtor.objects.filter(dno__gte=81001, dno__lte=81003)

    def test_sort_by_value_owing(self):
        data = monthly_age_analysis(self.qs, sort="value")
        self.assertEqual([r["dno"] for r in data["rows"]], [81002, 81001, 81003])

    def test_skip_zero_balance(self):
        data = monthly_age_analysis(self.qs, skip_zero=True)
        self.assertEqual({r["dno"] for r in data["rows"]}, {81001, 81002})

    def test_salesman_filter(self):
        data = monthly_age_analysis(self.qs, salesman="1", sort="numeric")
        self.assertEqual([r["dno"] for r in data["rows"]], [81001, 81003])
        self.assertEqual(data["totals"]["total_due"], D("30"))
        self.assertEqual(data["totals"]["d30"], D("20"))


class ControlEnquiryTests(TestCase):
    def setUp(self):
        self.debtor = Debtor.objects.create(dno=82001, dname="Control Co")
        self.start = days_ago(10)
        # Before the period: opening balance 1000.
        DebtorService.post_debtran(
            self.debtor, "IN", D("1000.00"), transaction_date=days_ago(40)
        )
        # In the period.
        DebtorService.post_debtran(
            self.debtor, "IN", D("500.00"), transaction_date=days_ago(5)
        )
        DebtorService.post_debtran(
            self.debtor, "CN", D("50.00"), transaction_date=days_ago(4)
        )
        self.debtor.refresh_from_db()
        # Receipt of 380 against 400 due: what post_receipt records (the full
        # amount due cleared, the difference as settlement discount), built
        # directly so the test doesn't depend on the cash book posting.
        receipt = DebtorService.post_debtran(
            self.debtor, "RCP", D("400.00"), transaction_date=days_ago(3)
        )
        receipt.settlement_discount = D("20.00")
        receipt.save(update_fields=["settlement_discount"])
        self.debtor.refresh_from_db()
        DebtorService.post_journal(self.debtor, "JD", D("15.00"), custref="adj")
        self.debtor.refresh_from_db()
        DebtorService.post_journal(self.debtor, "JC", D("5.00"), custref="adj")
        DebtorService.post_debtran(
            self.debtor, "INT", D("12.00"), transaction_date=days_ago(1)
        )

    def test_control_totals(self):
        self.debtor.refresh_from_db()
        data = control_enquiry(Debtor.objects.filter(dno=82001), start_date=self.start)
        lines = {ln["key"]: ln for ln in data["lines"]}

        self.assertEqual(data["opening_balance"], D("1000.00"))
        self.assertEqual(
            (lines["invoices"]["total"], lines["invoices"]["entries"]), (D("500.00"), 1)
        )
        self.assertEqual(
            (lines["credit_notes"]["total"], lines["credit_notes"]["entries"]),
            (D("50.00"), 1),
        )
        self.assertEqual(
            (lines["payments"]["total"], lines["payments"]["entries"]), (D("380.00"), 1)
        )
        self.assertEqual(lines["settlement_discount"]["total"], D("20.00"))
        self.assertEqual(lines["debit_journals"]["total"], D("15.00"))
        self.assertEqual(lines["credit_journals"]["total"], D("5.00"))
        self.assertEqual(
            (lines["interest"]["total"], lines["interest"]["entries"]), (D("12.00"), 1)
        )
        self.assertEqual(data["total_entries"], 6)
        # 1000 + 500 - 50 - 380 - 20 + 15 - 5 + 12
        self.assertEqual(data["closing_balance"], D("1072.00"))
        self.assertEqual(data["closing_balance"], self.debtor.total_balance)


class SalesmenListTests(TestCase):
    def test_merges_darea_sales_areas_and_numbers_in_use(self):
        from apps.debtors.models import Darea
        from apps.debtors.summary_reports import salesmen_for_debtors
        from apps.settings.models import SalesArea

        Darea.objects.create(darea="5", dareaname="Peter")
        SalesArea.objects.create(number=7, name="Mary")
        Debtor.objects.create(dno=83001, dname="A", darea=5)
        Debtor.objects.create(dno=83002, dname="B", darea=5)
        Debtor.objects.create(dno=83003, dname="C", darea=9)

        result = salesmen_for_debtors(
            Debtor.objects.filter(dno__gte=83001, dno__lte=83003)
        )
        by_number = {s["number"]: s for s in result}
        self.assertEqual(by_number[5], {"number": 5, "name": "Peter", "accounts": 2})
        self.assertEqual(by_number[7]["name"], "Mary")
        self.assertEqual(
            by_number[9], {"number": 9, "name": "Salesman 9", "accounts": 1}
        )


class SalesmanUserTests(TestCase):
    def setUp(self):
        from django.contrib.auth import get_user_model

        User = get_user_model()
        self.me = User.objects.create_user(
            username="rep_me",
            email="me@example.test",
            password="x",  # nosec B105 B106 - test fixture password
            tenant_id=1,
            first_name="Thandi",
            last_name="M",
        )
        self.colleague = User.objects.create_user(
            username="rep_two",
            email="two@example.test",
            password="x",
            tenant_id=1,  # nosec B105 B106 - test fixture password
        )
        self.outsider = User.objects.create_user(
            username="rep_other",
            email="other@example.test",
            password="x",
            tenant_id=2,  # nosec B105 B106 - test fixture password
        )

    def _serializer(self, data, instance=None):
        from types import SimpleNamespace

        from apps.debtors.serializers import DebtorCreateUpdateSerializer

        request = SimpleNamespace(user=self.me)
        return DebtorCreateUpdateSerializer(
            instance=instance, data=data, context={"request": request}
        )

    def test_new_debtor_defaults_to_creating_user(self):
        s = self._serializer({"customer_number": 84001, "name": "Default Rep Co"})
        self.assertTrue(s.is_valid(), s.errors)
        debtor = s.save()
        self.assertEqual(debtor.salesman_user_id, self.me.id)
        self.assertEqual(debtor.salesman_name, "Thandi M")

    def test_can_choose_another_user(self):
        s = self._serializer(
            {
                "customer_number": 84002,
                "name": "Chosen",
                "salesman_user_id": self.colleague.id,
            }
        )
        self.assertTrue(s.is_valid(), s.errors)
        self.assertEqual(s.save().salesman_name, "rep_two")

    def test_user_from_another_tenant_rejected(self):
        s = self._serializer(
            {
                "customer_number": 84003,
                "name": "Bad",
                "salesman_user_id": self.outsider.id,
            }
        )
        self.assertFalse(s.is_valid())
        self.assertIn("salesman_user_id", s.errors)

    def test_users_list_and_monthly_filter(self):
        from apps.debtors.summary_reports import salesman_users

        Debtor.objects.create(
            dno=84010, dname="X", salesman_user_id=self.colleague.id, dcrnt=D("5")
        )
        Debtor.objects.create(dno=84011, dname="Y", salesman_user_id=self.me.id)
        qs = Debtor.objects.filter(dno__in=[84010, 84011])

        users = {u["username"]: u for u in salesman_users(qs, self.me)}
        self.assertEqual(set(users), {"rep_me", "rep_two"})
        self.assertEqual(users["rep_two"]["accounts"], 1)

        data = monthly_age_analysis(qs, salesman_user=str(self.colleague.id))
        self.assertEqual([r["dno"] for r in data["rows"]], [84010])


class TopAccountsReportTests(TestCase):
    def setUp(self):
        from apps.debtors.models import Darea

        Darea.objects.create(darea="7", dareaname="North")

        def mk(dno, name, sy, sm=D("0"), py=D("0"), pm=D("0"), **kw):
            return Debtor.objects.create(
                dno=dno,
                dname=name,
                dsalesy=sy,
                dsalesm=sm,
                dprofity=py,
                dprofitm=pm,
                **kw
            )

        mk(85001, "Small", D("100"), D("10"), D("20"), D("2"), darea=7)
        mk(
            85002,
            "Big",
            D("900"),
            D("90"),
            D("300"),
            D("30"),
            salesman_user_id=42,
            salesman_name="Thandi",
        )
        mk(85003, "Mid", D("500"), D("50"), D("100"), D("10"), darea=7)
        mk(85004, "Loose", D("200"), D("20"), D("40"), D("4"))
        mk(85005, "Dormant", D("0"))
        self.qs = Debtor.objects.filter(dno__gte=85001, dno__lte=85005)

    def _report(self, **kw):
        from apps.debtors.summary_reports import top_accounts_report

        return top_accounts_report(self.qs, **kw)

    def test_ranked_by_ytd_sales_with_grand_totals(self):
        data = self._report()
        self.assertEqual(len(data["groups"]), 1)
        rows = data["groups"][0]["rows"]
        self.assertEqual([r["dno"] for r in rows], [85002, 85003, 85004, 85001])
        self.assertEqual([r["rank"] for r in rows], [1, 2, 3, 4])
        self.assertEqual(
            data["totals"],
            {
                "sales_mtd": D("170"),
                "profit_mtd": D("46"),
                "sales_ytd": D("1700"),
                "profit_ytd": D("460"),
            },
        )

    def test_skip_no_sales(self):
        self.assertEqual(self._report()["count"], 4)
        self.assertEqual(self._report(skip_no_sales=False)["count"], 5)

    def test_grouped_by_salesman(self):
        data = self._report(by_salesman=True)
        groups = data["groups"]
        self.assertEqual(
            [g["salesman"] for g in groups], ["Thandi", "7 – North", "Unallocated"]
        )
        north = groups[1]
        self.assertEqual(
            [(r["dno"], r["rank"]) for r in north["rows"]], [(85003, 1), (85001, 2)]
        )
        self.assertEqual(north["totals"]["sales_ytd"], D("600"))
        self.assertEqual(north["totals"]["profit_mtd"], D("12"))
        self.assertEqual(data["totals"]["sales_ytd"], D("1700"))

    def test_filter_to_one_salesman(self):
        data = self._report(by_salesman=True, salesman_user="42")
        self.assertEqual([g["salesman"] for g in data["groups"]], ["Thandi"])
        self.assertEqual(data["totals"]["sales_ytd"], D("900"))

        data = self._report(by_salesman=True, salesman="7")
        self.assertEqual([r["dno"] for r in data["groups"][0]["rows"]], [85003, 85001])
        self.assertEqual(data["totals"]["sales_ytd"], D("600"))


class AccountDetailsReportTests(TestCase):
    def setUp(self):
        from apps.debtors.models import Darea

        Darea.objects.create(darea="8", dareaname="South")
        Debtor.objects.create(
            dno=86003,
            dname="Alpha Traders",
            dclimit=D("1000"),
            darea=8,
            address_line1="PO Box 1",
            postal_code="2000",
            delivery_address1="1 Main Rd",
        )
        Debtor.objects.create(
            dno=86001,
            dname="Zulu Stores",
            dclimit=D("500"),
            salesman_user_id=42,
            salesman_name="Thandi",
        )
        Debtor.objects.create(dno=86002, dname="Mike Motors", dclimit=D("250"))
        Debtor.objects.create(dno=86004, dname="Closed Co", is_active=False)
        self.qs = Debtor.objects.filter(dno__gte=86001, dno__lte=86004)

    def _report(self, **kw):
        from apps.debtors.summary_reports import account_details_report

        return account_details_report(self.qs, **kw)

    def _dnos(self, data):
        return [r["dno"] for g in data["groups"] for r in g["rows"]]

    def test_order_and_inactive_excluded(self):
        self.assertEqual(self._dnos(self._report(sort="alpha")), [86003, 86002, 86001])
        self.assertEqual(
            self._dnos(self._report(sort="numeric")), [86001, 86002, 86003]
        )

    def test_address_choice(self):
        row = next(
            r
            for r in self._report(address="both")["groups"][0]["rows"]
            if r["dno"] == 86003
        )
        self.assertEqual(row["postal_address"], ["PO Box 1", "2000"])
        self.assertEqual(row["delivery_address"], ["1 Main Rd"])
        row = self._report(address="postal")["groups"][0]["rows"][0]
        self.assertIn("postal_address", row)
        self.assertNotIn("delivery_address", row)
        row = self._report(address="none")["groups"][0]["rows"][0]
        self.assertNotIn("postal_address", row)
        self.assertNotIn("delivery_address", row)
        with self.assertRaises(ValueError):
            self._report(address="home")

    def test_credit_limit_optional(self):
        self.assertEqual(self._report()["credit_limit_total"], D("1750"))
        data = self._report(include_credit_limit=False)
        self.assertIsNone(data["credit_limit_total"])
        self.assertNotIn("credit_limit", data["groups"][0]["rows"][0])

    def test_by_salesman(self):
        data = self._report(by_salesman=True)
        self.assertEqual(
            [g["salesman"] for g in data["groups"]],
            ["8 – South", "Thandi", "Unallocated"],
        )
        self.assertEqual(
            self._dnos(self._report(by_salesman=True, salesman_user="42")), [86001]
        )
        self.assertEqual(
            self._dnos(self._report(by_salesman=True, salesman="8")), [86003]
        )


class AddressLabelsTests(TestCase):
    def setUp(self):
        mk = Debtor.objects.create
        mk(
            dno=89003,
            dname="Alpha",
            address_line1="PO Box 1",
            postal_code="2000",
            darea=4,
        )
        mk(dno=89001, dname="Mike", salesman_user_id=7, salesman_name="Sipho")
        mk(dno=89002, dname="Zulu", address_line1="1 Main Rd")
        mk(dno=89004, dname="Gone", is_active=False)
        self.qs = Debtor.objects.filter(dno__gte=89001, dno__lte=89004)

    def _dnos(self, **kw):
        from apps.debtors.summary_reports import address_labels

        return [label["dno"] for label in address_labels(self.qs, **kw)]

    def test_order_salesmen_and_range(self):
        from apps.debtors.summary_reports import address_labels

        self.assertEqual(self._dnos(), [89003, 89001, 89002])
        self.assertEqual(self._dnos(sort="numeric"), [89001, 89002, 89003])
        self.assertEqual(self._dnos(salesman_keys=["u:7", ""]), [89001, 89002])
        self.assertEqual(self._dnos(start_dno=89001), [89001, 89002])
        self.assertEqual(
            self._dnos(sort="numeric", start_dno=89002, stop_dno=89003), [89002, 89003]
        )
        self.assertEqual(address_labels(self.qs)[0]["lines"], ["PO Box 1", "2000"])
        with self.assertRaises(ValueError):
            self._dnos(
                start_dno=89002, stop_dno=89003
            )  # Zulu is after Alpha alphabetically
        with self.assertRaises(ValueError):
            self._dnos(start_dno=89004)  # inactive

    def test_endpoint(self):
        from django.contrib.auth import get_user_model
        from rest_framework.test import APIClient

        user = get_user_model().objects.create_superuser(
            username="lbl",
            email="l@example.com",
            password="x",  # nosec B105 B106 - test fixture password
        )
        client = APIClient()
        client.force_authenticate(user)
        r = client.get(
            "/api/v1/debtors/address-labels/",
            {"sort": "numeric", "salesmen": "a:4,none"},
        )
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(
            [lbl["dno"] for lbl in r.data["labels"] if lbl["dno"] >= 89001],
            [89002, 89003],
        )
        self.assertEqual(
            client.get(
                "/api/v1/debtors/address-labels/", {"start_account": "x"}
            ).status_code,
            400,
        )


class CreditLimitWarningTests(TestCase):
    def setUp(self):
        mk = Debtor.objects.create
        mk(dno=90001, dname="Zed Over", dclimit=D("100"), dcrnt=D("150"), terms=30)
        mk(
            dno=90002,
            dname="Able Late",
            dclimit=D("1000"),
            dcrnt=D("10"),
            d60=D("40"),
            d90=D("5"),
            terms=30,
        )
        mk(dno=90003, dname="No Limit", dclimit=D("0"), dcrnt=D("500"), terms=30)
        mk(dno=90004, dname="Cod Late", dclimit=D("1000"), d30=D("20"), terms=0)
        self.qs = Debtor.objects.filter(dno__gte=90001, dno__lte=90004)

    def _report(self, **kw):
        from apps.debtors.summary_reports import credit_limit_warning

        return credit_limit_warning(self.qs, **kw)

    def test_over_credit_limit(self):
        data = self._report(basis="limit")
        self.assertEqual(
            [(r["dno"], r["over_by"]) for r in data["rows"]], [(90001, D("50"))]
        )

    def test_over_terms(self):
        data = self._report(basis="terms", sort="numeric")
        rows = {r["dno"]: r for r in data["rows"]}
        self.assertEqual(set(rows), {90002, 90004})
        self.assertEqual(
            (rows[90002]["overdue"], rows[90002]["oldest"]), (D("45"), "90 days")
        )
        self.assertEqual(rows[90004]["overdue"], D("20"))
        self.assertEqual(data["totals"]["overdue"], D("65"))

    def test_sort_and_endpoint(self):
        from django.contrib.auth import get_user_model
        from rest_framework.test import APIClient

        self.assertEqual(
            [r["dno"] for r in self._report(basis="terms")["rows"]], [90002, 90004]
        )
        user = get_user_model().objects.create_superuser(
            username="clw",
            email="c@example.com",
            password="x",  # nosec B105 B106 - test fixture password
        )
        client = APIClient()
        client.force_authenticate(user)
        r = client.get(
            "/api/v1/debtors/credit-limit-warning/",
            {"basis": "terms", "sort": "numeric"},
        )
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(
            client.get(
                "/api/v1/debtors/credit-limit-warning/", {"basis": "x"}
            ).status_code,
            400,
        )
