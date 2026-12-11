"""Tests for batch statement runs (apps.debtors.statements)."""

from datetime import date, timedelta
from decimal import Decimal

from apps.debtors import statements
from apps.debtors.models import Debtopen, Debtor
from apps.debtors.services import DebtorService
from django.core import mail
from django.test import TestCase

D = Decimal


def opts(**kw):
    return statements.parse_options(kw)


class StatementRunTests(TestCase):
    def setUp(self):
        mk = Debtor.objects.create
        self.alpha = mk(dno=87003, dname="Alpha", email="alpha@example.com", darea=4)
        self.mike = mk(
            dno=87001, dname="Mike", salesman_user_id=9, salesman_name="Sipho"
        )
        self.zulu = mk(dno=87002, dname="Zulu", email="zulu@example.com")
        self.cod = mk(dno=87004, dname="Cod Co", acctype="B")
        self.gone = mk(dno=87005, dname="Gone", is_active=False)
        today = date.today()
        DebtorService.post_debtran(
            self.alpha, "IN", D("100.00"), transaction_date=today
        )
        DebtorService.post_debtran(self.mike, "IN", D("50.00"), transaction_date=today)
        DebtorService.post_debtran(self.zulu, "IN", D("20.00"), transaction_date=today)
        DebtorService.post_debtran(self.zulu, "RCP", D("60.00"), transaction_date=today)
        self.qs = Debtor.objects.filter(dno__gte=87001, dno__lte=87005)

    def _dnos(self, **kw):
        return [d.dno for d, _ in statements.select_accounts(self.qs, opts(**kw))]

    def test_order_and_inactive_excluded(self):
        self.assertEqual(self._dnos(sort="numeric"), [87001, 87002, 87003, 87004])
        self.assertEqual(self._dnos(sort="alpha"), [87003, 87004, 87001, 87002])

    def test_balance_filters(self):
        self.assertEqual(
            self._dnos(sort="numeric", accounts="exclude_zero"), [87001, 87002, 87003]
        )
        self.assertEqual(
            self._dnos(sort="numeric", accounts="exclude_zero_negative"), [87001, 87003]
        )
        self.assertEqual(
            self._dnos(sort="numeric", accounts="exclude_zero", include_cod_zero="yes"),
            [87001, 87002, 87003, 87004],
        )

    def test_salesman_range_start_and_email_filters(self):
        self.assertEqual(self._dnos(salesman_user="9"), [87001])
        self.assertEqual(self._dnos(salesman="4"), [87003])
        self.assertEqual(
            self._dnos(sort="numeric", dno_from=87002, dno_to=87003), [87002, 87003]
        )
        self.assertEqual(self._dnos(sort="alpha", start_at=87001), [87001, 87002])
        self.assertEqual(self._dnos(sort="numeric", bypass_email="yes"), [87001, 87004])
        self.assertEqual(
            self._dnos(sort="numeric", only_with_email="yes"), [87002, 87003]
        )
        self.assertEqual(self._dnos(sort="numeric", dnos=[87003]), [87003])
        with self.assertRaises(ValueError):
            self._dnos(start_at=99999)

    def test_open_item_output(self):
        Debtopen.objects.create(
            dno=self.alpha,
            dtrano="A1",
            type="IN",
            date=date.today(),
            total=D("80"),
            balancedue=D("80"),
        )
        Debtopen.objects.create(
            dno=self.alpha,
            dtrano="A2",
            type="CN",
            date=date.today(),
            total=D("30"),
            balancedue=D("30"),
        )
        due = dict(
            (d.dno, a)
            for d, a in statements.select_accounts(
                self.qs, opts(output_format="open_item")
            )
        )
        self.assertEqual(due[87003], D("50"))
        self.assertEqual(due[87001], D("50.00"))  # no open items: balance b/fwd
        html, _ = statements.render_statement(
            self.alpha,
            opts(output_format="open_item", remittance="yes", footer="Thanks"),
        )
        self.assertIn("Amount due", html)
        self.assertIn("A2", html)
        self.assertIn("REMITTANCE ADVICE", html)
        self.assertIn("Thanks", html)

    def test_print_puts_each_account_on_its_own_page(self):
        html, count = statements.print_statements(
            self.qs, opts(accounts="exclude_zero", layout="standard")
        )
        self.assertEqual(count, 3)
        self.assertEqual(html.count('class="statement-page"'), 3)
        self.assertIn("Courier", html)

    def test_previous_month_period(self):
        first = date.today().replace(day=1)
        prev_end = first - timedelta(days=1)
        start, end = statements.period_bounds(prev_end.strftime("%Y-%m"))
        self.assertEqual((start, end), (prev_end.replace(day=1), prev_end))
        # Nothing was posted last month or before, so every balance is zero.
        self.assertEqual(
            self._dnos(period=prev_end.strftime("%Y-%m"), accounts="exclude_zero"), []
        )
        with self.assertRaises(ValueError):
            statements.period_bounds("2999-01")

    def test_email_run_sends_to_accounts_with_addresses(self):
        result = statements.email_statements(
            self.qs, opts(sort="numeric", accounts="exclude_zero")
        )
        self.assertEqual([s["dno"] for s in result["sent"]], [87002, 87003])
        self.assertEqual([s["dno"] for s in result["skipped"]], [87001])
        self.assertEqual(len(mail.outbox), 2)
        self.assertEqual(mail.outbox[0].to, ["zulu@example.com"])

    def test_invalid_options(self):
        for bad in (
            {"layout": "x"},
            {"output_format": "x"},
            {"accounts": "x"},
            {"sort": "x"},
            {"period": "abc"},
        ):
            with self.assertRaises(ValueError):
                statements.parse_options(bad)


class StatementEndpointTests(TestCase):
    """Detail actions are looked up by account number (lookup_field = dno)."""

    def test_statement_and_run_endpoints(self):
        from django.contrib.auth import get_user_model
        from rest_framework.test import APIClient

        user = get_user_model().objects.create_superuser(
            username="stmt",
            email="s@example.com",
            password="x",  # nosec B105 B106 - test fixture password
        )
        debtor = Debtor.objects.create(
            dno=88001, dname="Endpoint", email="e@example.com"
        )
        DebtorService.post_debtran(
            debtor, "IN", D("10.00"), transaction_date=date.today()
        )
        DebtorService.post_debtran(
            debtor, "RCP", D("4.00"), transaction_date=date.today()
        )
        client = APIClient()
        client.force_authenticate(user)

        r = client.get(
            "/api/v1/debtors/88001/statement/", {"end_date": str(date.today())}
        )
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(
            [D(str(t["amount"])) for t in r.data["transactions"]],
            [D("10.00"), D("-4.00")],
        )
        self.assertEqual(r.data["closing_balance"], D("6.00"))

        r = client.post(
            "/api/v1/debtors/statements/run/",
            {"mode": "preview", "dnos": [88001]},
            format="json",
        )
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.data["count"], 1)
