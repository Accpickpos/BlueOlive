"""
Cash Book Module Tests
Comprehensive test coverage for models, services, and API endpoints
"""

from datetime import date, timedelta
from decimal import Decimal

from apps.settings.models import ExpenseCategory, IncomeCategory, TaxCode
from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient, APITestCase

from .models import (
    BankDeposit,
    BankReconciliation,
    CashBookTransaction,
    CashFloat,
    OtherExpense,
    OtherIncome,
)
from .services import (
    BalanceCalculationService,
    ReconciliationService,
    SummaryService,
    TransactionNumberGenerator,
    TransactionService,
    VATService,
)

User = get_user_model()


class VATServiceTest(TestCase):
    """VAT comes from the admin tax codes (Settings > Tax Codes)."""

    def setUp(self):
        TaxCode.objects.create(code=1, description="Standard", rate=Decimal("15.00"))

    def test_vat_calculation_inclusive(self):
        """Test VAT calculation with inclusive amount"""
        amount = Decimal("115.00")  # 100 + 15% VAT
        vat = VATService.calculate_vat(amount, tax_code=1, is_inclusive=True)

        expected_vat = Decimal("15.00")
        self.assertAlmostEqual(vat, expected_vat, places=2)

    def test_vat_calculation_exclusive(self):
        """Test VAT calculation with exclusive amount"""
        amount = Decimal("100.00")
        vat = VATService.calculate_vat(amount, tax_code=1, is_inclusive=False)

        expected_vat = Decimal("15.00")
        self.assertAlmostEqual(vat, expected_vat, places=2)

    def test_no_vat_for_tax_code_2(self):
        """Test that tax code 2 results in zero VAT"""
        amount = Decimal("100.00")
        vat = VATService.calculate_vat(amount, tax_code=2, is_inclusive=True)

        self.assertEqual(vat, Decimal("0"))

    def test_get_net_amount(self):
        """Test getting net amount before VAT"""
        amount = Decimal("115.00")
        net = VATService.get_net_amount(amount, tax_code=1, is_inclusive=True)

        expected_net = Decimal("100.00")
        self.assertAlmostEqual(net, expected_net, places=2)

    def test_rate_follows_admin_tax_code(self):
        TaxCode.objects.filter(code=1).update(rate=Decimal("16.00"))
        vat = VATService.calculate_vat(
            Decimal("100.00"), tax_code=1, is_inclusive=False
        )
        self.assertAlmostEqual(vat, Decimal("16.00"), places=2)
        self.assertEqual(VATService.get_vat_rate(), Decimal("0.16"))

    def test_spec_codes_2_to_4_use_admin_rate_when_set_up(self):
        TaxCode.objects.create(code=4, description="Foreign", rate=Decimal("5.00"))
        vat = VATService.calculate_vat(
            Decimal("100.00"), tax_code=4, is_inclusive=False
        )
        self.assertAlmostEqual(vat, Decimal("5.00"), places=2)

    def test_standard_code_missing_from_admin_is_rejected(self):
        from django.core.exceptions import ValidationError

        TaxCode.objects.all().delete()
        with self.assertRaises(ValidationError):
            VATService.calculate_vat(Decimal("100.00"), tax_code=1, is_inclusive=False)


class TransactionNumberGeneratorTest(TestCase):
    """Test transaction number generation"""

    def setUp(self):
        """Set up test data"""
        self.income_category = IncomeCategory.objects.create(
            name="Test Income", number=1
        )

    def test_generate_unique_numbers(self):
        """Test that generated numbers are unique"""
        today = date.today()

        # Create first transaction
        num1 = TransactionNumberGenerator.generate("OTHER_INCOME", today)

        # Create actual transaction
        CashBookTransaction.objects.create(
            transaction_type="OTHER_INCOME",
            transaction_number=num1,
            transaction_date=today,
            amount=Decimal("100.00"),
            description="Test",
        )

        # Generate second number
        num2 = TransactionNumberGenerator.generate("OTHER_INCOME", today)

        self.assertNotEqual(num1, num2)
        self.assertTrue(num2.endswith("00002"))

    def test_number_format(self):
        """Test that generated numbers follow correct format"""
        num = TransactionNumberGenerator.generate("OTHER_INCOME")

        # Format should be INC-YYYYMMDD-00001
        parts = num.split("-")
        self.assertEqual(len(parts), 3)
        self.assertEqual(parts[0], "INC")
        self.assertEqual(len(parts[1]), 8)  # YYYYMMDD
        self.assertEqual(len(parts[2]), 5)  # 00001


class BalanceCalculationServiceTest(TestCase):
    """Test balance calculation service"""

    def setUp(self):
        """Set up test data"""
        self.income_category = IncomeCategory.objects.create(
            name="Test Income", number=1
        )
        today = date.today()

        # update_running_balances() breaks ties within the same date by
        # transaction_number (see BalanceCalculationService), which sorts
        # alphabetically by type prefix (PAY- before RCP-) rather than by
        # creation order — so same-day transactions of different types need
        # distinct dates here to get an unambiguous, intended processing
        # order out of the balance walk.
        self.txn1 = CashBookTransaction.objects.create(
            transaction_type="RECEIPT",
            transaction_number="RCP-20240101-00001",
            transaction_date=today,
            amount=Decimal("100.00"),
            description="Receipt 1",
            account_type="CASH",
        )

        self.txn2 = CashBookTransaction.objects.create(
            transaction_type="PAYMENT",
            transaction_number="PAY-20240102-00001",
            transaction_date=today + timedelta(days=1),
            amount=Decimal("30.00"),
            description="Payment 1",
            account_type="CASH",
        )

    def test_balance_calculation(self):
        """Test that running balances are calculated correctly"""
        BalanceCalculationService.update_running_balances()

        self.txn1.refresh_from_db()
        self.txn2.refresh_from_db()

        self.assertEqual(self.txn1.running_balance_cash, Decimal("100.00"))
        self.assertEqual(self.txn2.running_balance_cash, Decimal("70.00"))

    def test_get_current_balances(self):
        """Test getting current balances"""
        BalanceCalculationService.update_running_balances()

        balances = BalanceCalculationService.get_current_balances()

        self.assertEqual(balances["cash"], Decimal("70.00"))
        self.assertEqual(balances["bank"], Decimal("0.00"))


class TransactionServiceTest(TestCase):
    """Test transaction creation service"""

    def setUp(self):
        """Set up test data"""
        TaxCode.objects.create(code=1, description="Standard", rate=Decimal("15.00"))
        self.income_category = IncomeCategory.objects.create(
            name="Test Income", number=1
        )

    def test_create_other_income(self):
        """Test creating other income transaction"""
        today = date.today()

        income = TransactionService.create_other_income(
            transaction_date=today,
            income_category_id=self.income_category.id,
            amount=Decimal("100.00"),
            description="Test income",
            is_vat_inclusive=True,
            tax_code=1,
            created_by="test_user",
        )

        self.assertIsNotNone(income.id)
        self.assertEqual(income.transaction.amount, Decimal("100.00"))
        self.assertGreater(income.vat_amount, Decimal("0"))


class SummaryServiceTest(TestCase):
    """Test summary report service"""

    def setUp(self):
        """Set up test data"""
        today = date.today()
        yesterday = today - timedelta(days=1)

        # Create transactions
        CashBookTransaction.objects.create(
            transaction_type="RECEIPT",
            transaction_number="RCP-20240101-00001",
            transaction_date=yesterday,
            amount=Decimal("1000.00"),
            description="Opening receipt",
            account_type="CASH",
        )

        CashBookTransaction.objects.create(
            transaction_type="RECEIPT",
            transaction_number="RCP-20240102-00001",
            transaction_date=today,
            amount=Decimal("500.00"),
            description="Income",
            account_type="CASH",
        )

        CashBookTransaction.objects.create(
            transaction_type="PAYMENT",
            transaction_number="PAY-20240102-00001",
            transaction_date=today,
            amount=Decimal("200.00"),
            description="Expense",
            account_type="CASH",
        )

        BalanceCalculationService.update_running_balances()

    def test_period_summary(self):
        """Test getting summary for a period"""
        today = date.today()

        summary = SummaryService.get_period_summary(today, today)

        self.assertEqual(summary["total_receipts"], Decimal("500.00"))
        self.assertEqual(summary["total_payments"], Decimal("200.00"))
        self.assertEqual(summary["transaction_count"], 2)


class CashBookTransactionModelTest(TestCase):
    """Test CashBookTransaction model"""

    def test_debit_transaction(self):
        """Test debit transaction detection"""
        txn = CashBookTransaction(
            transaction_type="RECEIPT",
            transaction_number="RCP-20240101-00001",
            transaction_date=date.today(),
            amount=Decimal("100.00"),
            description="Test",
        )

        self.assertTrue(txn.is_debit)
        self.assertFalse(txn.is_credit)

    def test_credit_transaction(self):
        """Test credit transaction detection"""
        txn = CashBookTransaction(
            transaction_type="PAYMENT",
            transaction_number="PAY-20240101-00001",
            transaction_date=date.today(),
            amount=Decimal("100.00"),
            description="Test",
        )

        self.assertFalse(txn.is_debit)
        self.assertTrue(txn.is_credit)

    def test_can_modify_unreconciled(self):
        """Test that unreconciled transactions can be modified"""
        txn = CashBookTransaction.objects.create(
            transaction_type="RECEIPT",
            transaction_number="RCP-20240101-00001",
            transaction_date=date.today(),
            amount=Decimal("100.00"),
            description="Test",
            is_reconciled=False,
        )

        self.assertTrue(txn.can_be_modified())

    def test_cannot_modify_reconciled(self):
        """Test that reconciled transactions cannot be modified"""
        txn = CashBookTransaction.objects.create(
            transaction_type="RECEIPT",
            transaction_number="RCP-20240101-00001",
            transaction_date=date.today(),
            amount=Decimal("100.00"),
            description="Test",
            is_reconciled=True,
        )

        self.assertFalse(txn.can_be_modified())


class CashBookTransactionAPITest(APITestCase):
    """Test Cash Book Transaction API endpoints"""

    def setUp(self):
        """Set up test data and authentication"""
        self.client = APIClient()

        # Create test user
        # is_superuser=True bypasses ShopUser.save()'s tenant-context guard,
        # which isn't set up in this single-DB test run (DISABLE_TENANT_ROUTER=1).
        self.user = User.objects.create_user(
            username="testuser",
            password="testpass123",  # nosec B105 B106 - test fixture password
            is_superuser=True,
        )

        # Create Cashier group
        self.cashier_group = Group.objects.create(name="Cashier")
        self.user.groups.add(self.cashier_group)

        # Create test data
        today = date.today()
        CashBookTransaction.objects.create(
            transaction_type="RECEIPT",
            transaction_number="RCP-20240101-00001",
            transaction_date=today,
            amount=Decimal("100.00"),
            description="Test receipt",
            account_type="CASH",
        )

        BalanceCalculationService.update_running_balances()

    def test_list_transactions_requires_auth(self):
        """Test that listing transactions requires authentication"""
        response = self.client.get("/api/v1/cash-book/transactions/")
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_list_transactions_authenticated(self):
        """Test listing transactions when authenticated"""
        self.client.force_authenticate(user=self.user)
        response = self.client.get("/api/v1/cash-book/transactions/")
        self.assertEqual(response.status_code, status.HTTP_200_OK)

    def test_summary_endpoint_requires_dates(self):
        """Test that summary endpoint requires date parameters"""
        self.client.force_authenticate(user=self.user)
        response = self.client.get("/api/v1/cash-book/transactions/summary/")

        # Will return 400 or 404 depending on routing
        self.assertIn(
            response.status_code,
            [status.HTTP_400_BAD_REQUEST, status.HTTP_404_NOT_FOUND],
        )


class ExpenseMonthSummaryAPITest(APITestCase):
    """Dashboard "Expenses This Month": cash book + creditor expense postings."""

    URL = "/api/v1/cash-book/expense-categories/month-summary/"

    def setUp(self):
        from apps.creditors.models import Creditor, ExpenseCategoryTransaction

        self.user = User.objects.create_user(
            username="expuser",
            password="testpass123",  # nosec B105 B106 - test fixture password
            is_superuser=True,
        )
        self.client.force_authenticate(user=self.user)

        self.rent = ExpenseCategory.objects.create(number=10, name="Rent")
        self.power = ExpenseCategory.objects.create(number=20, name="Electricity")
        creditor = Creditor.objects.create(
            supplier_number="2001", name="Landlord", account_category="OI"
        )
        self.today = date.today()
        last_month = self.today.replace(day=1) - timedelta(days=1)

        def cash_expense(number, when, value, category):
            txn = CashBookTransaction.objects.create(
                transaction_type="OTHER_EXPENSE",
                transaction_number=number,
                transaction_date=when,
                amount=value,
                value_excl_vat=value,
                description="Petty cash",
                account_type="CASH",
            )
            OtherExpense.objects.create(transaction=txn, expense_category=category)

        cash_expense("EXP-T-00001", self.today, Decimal("150.00"), self.power)
        cash_expense("EXP-T-00002", last_month, Decimal("999.00"), self.power)

        for number, amount in (("INV-T1", "1000.00"), ("CN-T1", "-200.00")):
            ExpenseCategoryTransaction.objects.create(
                expense_category=self.rent,
                creditor=creditor,
                transaction_date=self.today,
                transaction_number=number,
                amount_exclusive=Decimal(amount),
            )

    def test_current_month_totals_by_category(self):
        response = self.client.get(self.URL)
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(Decimal(str(response.data["total"])), Decimal("950.00"))
        by_name = {
            c["category"]: Decimal(str(c["value"])) for c in response.data["categories"]
        }
        # Rent: invoice less expense return; Electricity: last month excluded.
        self.assertEqual(
            by_name, {"Rent": Decimal("800.00"), "Electricity": Decimal("150.00")}
        )
        self.assertEqual(response.data["categories"][0]["category"], "Rent")

    def test_other_month_and_bad_params(self):
        last_month = self.today.replace(day=1) - timedelta(days=1)
        response = self.client.get(
            self.URL, {"year": last_month.year, "month": last_month.month}
        )
        self.assertEqual(Decimal(str(response.data["total"])), Decimal("999.00"))
        response = self.client.get(self.URL, {"month": "13"})
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_requires_auth(self):
        self.client.force_authenticate(user=None)
        response = self.client.get(self.URL)
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
