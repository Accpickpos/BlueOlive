from datetime import date, timedelta
from decimal import Decimal

from apps.creditors.models import Creditor
from apps.debtors.models import Debtor
from apps.settings.models import SalesDepartment, TaxCode
from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.test import TestCase, override_settings
from django.urls import reverse
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient, APITestCase
from tenancy.models import Tenant

from .models import (
    ContractPricing,
    FuturePricing,
    PackBundle,
    PackBundleIngredient,
    SpecialDeal,
    StockItem,
    StockMonthlyStatistic,
    StockTake,
    StockTakeItem,
    StockTransaction,
)

User = get_user_model()


class StockItemModelTest(TestCase):
    """Test StockItem model calculations and methods"""

    @classmethod
    def setUpTestData(cls):
        """Set up test data"""
        cls.tax_code = TaxCode.objects.create(
            code=1, description="Standard VAT", rate=Decimal("14.00")
        )

        cls.department = SalesDepartment.objects.create(number=1, name="Groceries")

        cls.supplier = Creditor.objects.create(
            supplier_number="1001", name="Test Supplier", contact_person="John Doe"
        )

    def setUp(self):
        """Set up test fixtures"""
        self.stock_item = StockItem.objects.create(
            stock_code="TEST001",
            description="Test Product",
            department=self.department,
            supplier=self.supplier,
            tax_code=self.tax_code,
            cost_price=Decimal("100.00"),
            selling_price_1=Decimal("150.00"),
            selling_price_2=Decimal("160.00"),
            selling_price_3=Decimal("170.00"),
            quantity_on_hand=Decimal("50.00"),
        )

    def test_calculate_markup(self):
        """Test markup calculation"""
        markup = self.stock_item.calculate_markup(1)
        expected = ((150 - 100) / 100) * 100  # 50%
        self.assertAlmostEqual(float(markup), expected, places=2)

    def test_calculate_markup_zero_cost(self):
        """Test markup calculation with zero cost price"""
        zero_cost_item = StockItem.objects.create(
            stock_code="FREE001",
            description="Free Item",
            department=self.department,
            cost_price=Decimal("0"),
            selling_price_1=Decimal("100.00"),
            quantity_on_hand=Decimal("10"),
        )
        markup = zero_cost_item.calculate_markup(1)
        self.assertEqual(markup, 0)

    def test_calculate_gross_profit(self):
        """Test gross profit calculation"""
        profit = self.stock_item.calculate_gross_profit(1)
        expected = ((150 - 100) / 150) * 100  # ~33.33%
        self.assertAlmostEqual(float(profit), expected, places=2)

    def test_stock_item_str_representation(self):
        """Test string representation"""
        expected = "TEST001 - Test Product"
        self.assertEqual(str(self.stock_item), expected)

    def test_stock_value_calculation(self):
        """Test total stock value"""
        stock_value = self.stock_item.quantity_on_hand * self.stock_item.cost_price
        expected = Decimal("5000.00")
        self.assertEqual(stock_value, expected)


class SpecialDealModelTest(TestCase):
    """Test SpecialDeal model"""

    @classmethod
    def setUpTestData(cls):
        """Set up test data"""
        cls.department = SalesDepartment.objects.create(number=1, name="Groceries")

        cls.stock_item = StockItem.objects.create(
            stock_code="TEST001",
            description="Test Product",
            department=cls.department,
            cost_price=Decimal("100.00"),
            selling_price_1=Decimal("150.00"),
            quantity_on_hand=Decimal("50.00"),
        )

    def setUp(self):
        """Set up test fixtures"""
        today = timezone.now().date()
        self.special_deal = SpecialDeal.objects.create(
            stock_item=self.stock_item,
            special_cost_price=Decimal("90.00"),
            special_selling_price_1=Decimal("140.00"),
            start_date=today,
            end_date=today + timedelta(days=7),
            is_active=True,
        )

    def test_is_valid_today(self):
        """Test if special deal is valid for today"""
        self.assertTrue(self.special_deal.is_valid_today())

    def test_is_not_valid_after_end_date(self):
        """Test special deal invalid after end date"""
        expired_deal = SpecialDeal.objects.create(
            stock_item=self.stock_item,
            special_cost_price=Decimal("90.00"),
            special_selling_price_1=Decimal("140.00"),
            start_date=timezone.now().date() - timedelta(days=10),
            end_date=timezone.now().date() - timedelta(days=3),
            is_active=True,
        )
        self.assertFalse(expired_deal.is_valid_today())

    def test_is_not_valid_when_inactive(self):
        """Test special deal invalid when inactive"""
        today = timezone.now().date()
        inactive_deal = SpecialDeal.objects.create(
            stock_item=self.stock_item,
            special_cost_price=Decimal("90.00"),
            special_selling_price_1=Decimal("140.00"),
            start_date=today,
            end_date=today + timedelta(days=7),
            is_active=False,
        )
        self.assertFalse(inactive_deal.is_valid_today())


class StockTransactionModelTest(TestCase):
    """Test StockTransaction model"""

    @classmethod
    def setUpTestData(cls):
        """Set up test data"""
        cls.department = SalesDepartment.objects.create(number=1, name="Groceries")

        cls.stock_item = StockItem.objects.create(
            stock_code="TEST001",
            description="Test Product",
            department=cls.department,
            cost_price=Decimal("100.00"),
            selling_price_1=Decimal("150.00"),
            quantity_on_hand=Decimal("50.00"),
        )

    def test_create_incoming_transaction(self):
        """Test creating an incoming stock transaction"""
        transaction = StockTransaction.objects.create(
            transaction_type="INCOMING",
            stock_item=self.stock_item,
            quantity_in=Decimal("20.00"),
            unit_cost=Decimal("100.00"),
            comments="PO-001",
        )

        self.assertEqual(transaction.transaction_type, "INCOMING")
        self.assertEqual(transaction.quantity_in, Decimal("20.00"))
        self.assertEqual(transaction.quantity_out, Decimal("0.00"))

    def test_create_sale_transaction(self):
        """Test creating a sale transaction"""
        transaction = StockTransaction.objects.create(
            transaction_type="SALE",
            stock_item=self.stock_item,
            quantity_out=Decimal("5.00"),
            unit_cost=Decimal("100.00"),
            unit_price=Decimal("150.00"),
            comments="INV-001",
        )

        self.assertEqual(transaction.transaction_type, "SALE")
        self.assertEqual(transaction.quantity_out, Decimal("5.00"))
        self.assertEqual(transaction.quantity_in, Decimal("0.00"))


class PackBundleModelTest(TestCase):
    """Test PackBundle model"""

    @classmethod
    def setUpTestData(cls):
        """Set up test data"""
        cls.department = SalesDepartment.objects.create(number=1, name="Groceries")

    def setUp(self):
        """Set up test fixtures"""
        self.ingredient1 = StockItem.objects.create(
            stock_code="ING001",
            description="Ingredient 1",
            department=self.department,
            cost_price=Decimal("10.00"),
            quantity_on_hand=Decimal("100"),
        )

        self.ingredient2 = StockItem.objects.create(
            stock_code="ING002",
            description="Ingredient 2",
            department=self.department,
            cost_price=Decimal("20.00"),
            quantity_on_hand=Decimal("100"),
        )

        self.bundle = StockItem.objects.create(
            stock_code="BUNDLE001",
            description="Bundle Product",
            department=self.department,
            cost_price=Decimal("30.00"),
            quantity_on_hand=Decimal("0"),
        )

        self.pack_bundle = PackBundle.objects.create(stock_item=self.bundle)

    def test_bundle_total_cost_calculation(self):
        """Test bundle total cost calculation"""
        PackBundleIngredient.objects.create(
            pack_bundle=self.pack_bundle,
            ingredient_stock=self.ingredient1,
            quantity=Decimal("2.00"),
        )

        PackBundleIngredient.objects.create(
            pack_bundle=self.pack_bundle,
            ingredient_stock=self.ingredient2,
            quantity=Decimal("1.00"),
        )

        total_cost = self.pack_bundle.calculate_total_cost()
        expected = (Decimal("2.00") * Decimal("10.00")) + (
            Decimal("1.00") * Decimal("20.00")
        )
        self.assertEqual(total_cost, expected)


class StockTakeTest(TestCase):
    """Test Stock Take functionality"""

    @classmethod
    def setUpTestData(cls):
        """Set up test data"""
        cls.department = SalesDepartment.objects.create(number=1, name="Groceries")

    def setUp(self):
        """Set up test fixtures"""
        self.stock_item = StockItem.objects.create(
            stock_code="TEST001",
            description="Test Product",
            department=self.department,
            cost_price=Decimal("100.00"),
            quantity_on_hand=Decimal("50.00"),
        )

        self.stock_take = StockTake.objects.create(
            stock_take_date=timezone.now().date(),
            status="IN_PROGRESS",
            created_by="admin",
        )

    def test_create_stock_take_item(self):
        """Test creating a stock take item"""
        take_item = StockTakeItem.objects.create(
            stock_take=self.stock_take,
            stock_item=self.stock_item,
            quantity_on_hand=Decimal("50.00"),
            quantity_counted=Decimal("48.00"),
            cost_price_at_count=Decimal("100.00"),
        )

        take_item.calculate_variance()
        self.assertEqual(take_item.variance_quantity, Decimal("-2.00"))
        self.assertEqual(take_item.variance_value, Decimal("-200.00"))

    def test_stock_take_string_representation(self):
        """Test stock take string representation"""
        expected = f"Stock Take - {self.stock_take.stock_take_date} (IN_PROGRESS)"
        self.assertEqual(str(self.stock_take), expected)


class ContractPricingTest(TestCase):
    """Test Contract Pricing functionality"""

    @classmethod
    def setUpTestData(cls):
        """Set up test data"""
        cls.department = SalesDepartment.objects.create(number=1, name="Groceries")

        cls.debtor = Debtor.objects.create(dno=1001, dname="Test Debtor")

    def setUp(self):
        """Set up test fixtures"""
        self.stock_item = StockItem.objects.create(
            stock_code="TEST001",
            description="Test Product",
            department=self.department,
            cost_price=Decimal("100.00"),
            quantity_on_hand=Decimal("50"),
        )

    def test_contract_pricing_actual_price(self):
        """Test contract pricing with actual price method"""
        contract = ContractPricing.objects.create(
            debtor=self.debtor,
            stock_item=self.stock_item,
            pricing_method="ACTUAL",
            contract_price=Decimal("120.00"),
        )

        price = contract.get_price()
        self.assertEqual(price, Decimal("120.00"))

    def test_contract_pricing_cost_markup(self):
        """Test contract pricing with cost + markup method"""
        contract = ContractPricing.objects.create(
            debtor=self.debtor,
            stock_item=self.stock_item,
            pricing_method="COST_MARKUP",
            markup_percent=Decimal("20.00"),
        )

        price = contract.get_price(self.stock_item)
        expected = Decimal("100.00") * (1 + Decimal("20.00") / 100)
        self.assertEqual(price, expected)

    def test_contract_pricing_valid_date_range(self):
        """get_price() returns None outside valid_from/valid_until."""
        today = timezone.now().date()
        contract = ContractPricing.objects.create(
            debtor=self.debtor,
            stock_item=self.stock_item,
            pricing_method="ACTUAL",
            contract_price=Decimal("120.00"),
            valid_from=today - timedelta(days=1),
            valid_until=today + timedelta(days=1),
        )
        self.assertEqual(contract.get_price(), Decimal("120.00"))

        contract.valid_until = today - timedelta(days=1)
        contract.save()
        self.assertIsNone(contract.get_price())

    def test_contract_pricing_unbounded_dates_always_valid(self):
        """Null valid_from/valid_until means unbounded on that side."""
        contract = ContractPricing.objects.create(
            debtor=self.debtor,
            stock_item=self.stock_item,
            pricing_method="ACTUAL",
            contract_price=Decimal("120.00"),
        )
        self.assertEqual(contract.get_price(), Decimal("120.00"))


@override_settings(
    CACHES={"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}}
)
class StockTransactionServiceEndpointTest(APITestCase):
    """
    API-level regression test for the bug this whole change fixes: posting
    an INCOMING transaction through /stock-transactions/ used to create
    the row without ever moving quantity_on_hand, and the endpoint had no
    IsStockMover gate at all.

    Overrides CACHES to locmem: DRF's throttle check reads through the
    default cache backend, which is Redis in this project's settings —
    not available in a plain test run, and unrelated to what these tests
    are actually verifying.
    """

    @classmethod
    def setUpTestData(cls):
        cls.department = SalesDepartment.objects.create(number=1, name="Groceries")

    def setUp(self):
        self.item = StockItem.objects.create(
            stock_code="TEST001",
            description="Test Product",
            department=self.department,
            cost_price=Decimal("100.00"),
            quantity_on_hand=Decimal("50"),
        )
        # is_superuser=True: ShopUser.save() requires an active tenant
        # context for any non-superuser, which isn't set up in this
        # single-DB test run (DISABLE_TENANT_ROUTER=1) — superuser status
        # only bypasses that save() guard here, it's unrelated to (and
        # doesn't satisfy on its own) the IsStockMover group check below.
        self.mover = User.objects.create_user(
            username="mover",
            email="mover@example.com",
            password="x",  # nosec B106
            is_superuser=True,
        )
        self.mover.groups.add(Group.objects.create(name="Cashier"))
        # role="STAFF": IsStockMover only checks .role (CASHIER/MANAGER/
        # ACCOUNTANT/ADMIN), not group membership — a plain default-role
        # (CASHIER) user would actually satisfy it, defeating the point of
        # this fixture. STAFF is the one role IsStockMover excludes.
        self.plain_user = User.objects.create_user(
            username="plain",
            email="plain@example.com",
            password="x",  # nosec B106
            is_superuser=True,
            role="STAFF",
        )

    def test_non_mover_cannot_create_transaction(self):
        self.client.force_authenticate(self.plain_user)
        response = self.client.post(
            reverse("stocktransaction-list"),
            {
                "transaction_type": "INCOMING",
                "stock_item": self.item.stock_code,
                "quantity_in": "5",
                "unit_cost": "100.00",
            },
        )
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)

    def test_incoming_transaction_moves_quantity_on_hand(self):
        self.client.force_authenticate(self.mover)
        response = self.client.post(
            reverse("stocktransaction-list"),
            {
                "transaction_type": "INCOMING",
                "stock_item": self.item.stock_code,
                "quantity_in": "5",
                "unit_cost": "100.00",
            },
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.item.refresh_from_db()
        self.assertEqual(self.item.quantity_on_hand, Decimal("55"))


@override_settings(
    CACHES={"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}}
)
class StockTakeUpdateStockModeTest(APITestCase):
    """
    Phase 2: StockTakeViewSet.update_stock previously always overwrote QOH
    with the counted quantity, with no additive mode and no branching on
    is_after_trading despite those fields existing on the model.
    """

    @classmethod
    def setUpTestData(cls):
        cls.department = SalesDepartment.objects.create(number=1, name="Groceries")

    def setUp(self):
        self.mover = User.objects.create_user(
            username="mover2",
            email="mover2@example.com",
            password="x",  # nosec B106
            is_superuser=True,
        )
        self.mover.groups.add(Group.objects.create(name="Cashier"))
        self.client.force_authenticate(self.mover)

        self.item = StockItem.objects.create(
            stock_code="TAKE001",
            description="Take Test Product",
            department=self.department,
            cost_price=Decimal("100.00"),
            quantity_on_hand=Decimal("50"),
        )

    def _make_take(self, **kwargs):
        return StockTake.objects.create(
            stock_take_date=timezone.now().date(), status="IN_PROGRESS", **kwargs
        )

    def _make_item(self, take, counted):
        return StockTakeItem.objects.create(
            stock_take=take,
            stock_item=self.item,
            quantity_on_hand=self.item.quantity_on_hand,
            quantity_counted=counted,
            cost_price_at_count=self.item.cost_price,
            is_counted=True,
        )

    def _update_stock(self, take, **body):
        return self.client.post(reverse("stocktake-update-stock", args=[take.id]), body)

    def test_overwrite_mode_is_the_default_and_matches_prior_behavior(self):
        take = self._make_take()
        self._make_item(take, Decimal("48"))

        response = self._update_stock(take)
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.item.refresh_from_db()
        self.assertEqual(self.item.quantity_on_hand, Decimal("48"))

    def test_additive_mode_adds_counted_as_a_delta(self):
        take = self._make_take()
        self._make_item(take, Decimal("5"))

        response = self._update_stock(take, mode="additive")
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.item.refresh_from_db()
        self.assertEqual(self.item.quantity_on_hand, Decimal("55"))  # 50 + 5

    def test_additive_mode_two_counts_sum_correctly(self):
        take = self._make_take()
        item = self._make_item(take, Decimal("5"))

        self._update_stock(take, mode="additive")
        self.item.refresh_from_db()
        self.assertEqual(self.item.quantity_on_hand, Decimal("55"))

        # A second additive pass (e.g. a follow-up recount) adds again on
        # top of the now-updated QOH.
        item.quantity_counted = Decimal("3")
        item.save(update_fields=["quantity_counted"])
        take.status = "IN_PROGRESS"
        take.save(update_fields=["status"])
        self._update_stock(take, mode="additive")
        self.item.refresh_from_db()
        self.assertEqual(self.item.quantity_on_hand, Decimal("58"))  # 55 + 3

    def test_invalid_mode_rejected(self):
        take = self._make_take()
        self._make_item(take, Decimal("48"))
        response = self._update_stock(take, mode="bogus")
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_additive_and_after_trading_together_rejected(self):
        take = self._make_take(is_after_trading=True, trading_start_date=timezone.now())
        self._make_item(take, Decimal("48"))
        response = self._update_stock(take, mode="additive")
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_after_trading_without_start_date_rejected(self):
        take = self._make_take(is_after_trading=True)
        self._make_item(take, Decimal("48"))
        response = self._update_stock(take)
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_after_trading_preserves_movement_since_count_started(self):
        """
        An INCOMING transaction posted after trading_start_date must
        survive update_stock rather than being wiped out by the earlier
        physical count: target = counted + net movement since
        trading_start_date.
        """
        trading_start = timezone.now() - timedelta(hours=2)
        take = self._make_take(is_after_trading=True, trading_start_date=trading_start)
        # Physical count read 48 at count time (QOH was 50 then).
        self._make_item(take, Decimal("48"))

        # Real stock movement after the count started: +10 received.
        StockTransaction.objects.create(
            transaction_type="INCOMING",
            stock_item=self.item,
            quantity_in=Decimal("10"),
            unit_cost=Decimal("100.00"),
        )
        self.item.quantity_on_hand = Decimal("60")  # 50 + 10, as INCOMING would apply
        self.item.save(update_fields=["quantity_on_hand"])

        response = self._update_stock(take)
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.item.refresh_from_db()
        # target = counted(48) + net_movement(+10) = 58
        self.assertEqual(self.item.quantity_on_hand, Decimal("58"))


@override_settings(
    CACHES={"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}}
)
class SpecialDealBulkDepartmentTest(APITestCase):
    """Phase 3: bulk-department fans out one SpecialDeal per active item in a department."""

    @classmethod
    def setUpTestData(cls):
        cls.department = SalesDepartment.objects.create(number=2, name="Hardware")
        cls.other_department = SalesDepartment.objects.create(number=3, name="Other")

    def setUp(self):
        self.mover = User.objects.create_user(
            username="mover3",
            email="mover3@example.com",
            password="x",  # nosec B106
            is_superuser=True,
        )
        self.mover.groups.add(Group.objects.create(name="Cashier"))
        self.client.force_authenticate(self.mover)

        self.item1 = StockItem.objects.create(
            stock_code="BD001",
            description="Item 1",
            department=self.department,
            cost_price=Decimal("50.00"),
            selling_price_1=Decimal("100.00"),
            selling_price_2=Decimal("110.00"),
            selling_price_3=Decimal("120.00"),
        )
        self.item2 = StockItem.objects.create(
            stock_code="BD002",
            description="Item 2",
            department=self.department,
            cost_price=Decimal("20.00"),
            selling_price_1=Decimal("40.00"),
            selling_price_2=Decimal("44.00"),
            selling_price_3=Decimal("48.00"),
        )
        self.inactive_item = StockItem.objects.create(
            stock_code="BD003",
            description="Inactive",
            department=self.department,
            cost_price=Decimal("10.00"),
            selling_price_1=Decimal("20.00"),
            is_active=False,
        )
        self.other_dept_item = StockItem.objects.create(
            stock_code="BD004",
            description="Other dept",
            department=self.other_department,
            cost_price=Decimal("10.00"),
            selling_price_1=Decimal("20.00"),
        )

    def test_percentage_decrease_creates_one_deal_per_active_item(self):
        response = self.client.post(
            reverse("specialdeal-bulk-department"),
            {
                "department": self.department.pk,
                "start_date": timezone.now().date().isoformat(),
                "end_date": (timezone.now().date() + timedelta(days=7)).isoformat(),
                "increase_decrease": "-",
                "percentage_rand": "P",
                "amount": "10",
            },
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(response.data["count"], 2)

        deal1 = SpecialDeal.objects.get(stock_item=self.item1)
        self.assertEqual(deal1.special_selling_price_1, Decimal("90.00"))  # 100 - 10%
        self.assertEqual(deal1.special_selling_price_2, Decimal("99.00"))  # 110 - 10%
        self.assertEqual(deal1.special_selling_price_3, Decimal("108.00"))  # 120 - 10%

        # Inactive item and items in other departments are excluded.
        self.assertFalse(
            SpecialDeal.objects.filter(stock_item=self.inactive_item).exists()
        )
        self.assertFalse(
            SpecialDeal.objects.filter(stock_item=self.other_dept_item).exists()
        )

    def test_flat_rand_increase(self):
        response = self.client.post(
            reverse("specialdeal-bulk-department"),
            {
                "department": self.department.pk,
                "start_date": timezone.now().date().isoformat(),
                "end_date": (timezone.now().date() + timedelta(days=7)).isoformat(),
                "increase_decrease": "+",
                "percentage_rand": "R",
                "amount": "5",
            },
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        deal2 = SpecialDeal.objects.get(stock_item=self.item2)
        self.assertEqual(deal2.special_selling_price_1, Decimal("45.00"))  # 40 + 5

    def test_missing_department_returns_400(self):
        response = self.client.post(
            reverse("specialdeal-bulk-department"),
            {
                "start_date": timezone.now().date().isoformat(),
                "end_date": (timezone.now().date() + timedelta(days=7)).isoformat(),
                "increase_decrease": "+",
                "percentage_rand": "P",
                "amount": "5",
            },
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)


@override_settings(
    CACHES={"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}}
)
class UsedInBundlesTest(APITestCase):
    """Phase 3: StockItemViewSet's used-in-bundles reverse lookup."""

    @classmethod
    def setUpTestData(cls):
        cls.department = SalesDepartment.objects.create(number=4, name="Bundles Dept")

    def setUp(self):
        self.mover = User.objects.create_user(
            username="mover4",
            email="mover4@example.com",
            password="x",  # nosec B106
            is_superuser=True,
        )
        self.client.force_authenticate(self.mover)

        self.ingredient = StockItem.objects.create(
            stock_code="ING100",
            description="Shared Ingredient",
            department=self.department,
            cost_price=Decimal("5.00"),
        )
        self.bundle_item = StockItem.objects.create(
            stock_code="BUNDLEX",
            description="Bundle X",
            department=self.department,
            cost_price=Decimal("0"),
        )
        self.pack_bundle = PackBundle.objects.create(stock_item=self.bundle_item)
        PackBundleIngredient.objects.create(
            pack_bundle=self.pack_bundle,
            ingredient_stock=self.ingredient,
            quantity=Decimal("3.00"),
        )

    def test_used_in_bundles_lists_the_pack(self):
        response = self.client.get(
            reverse("stockitem-used-in-bundles", args=[self.ingredient.pk])
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(len(response.data), 1)
        self.assertEqual(response.data[0]["pack_bundle_stock_code"], "BUNDLEX")
        self.assertEqual(
            Decimal(str(response.data[0]["quantity_required"])), Decimal("3.00")
        )

    def test_used_in_bundles_empty_for_non_ingredient(self):
        standalone = StockItem.objects.create(
            stock_code="STANDALONE",
            description="Not in any bundle",
            department=self.department,
        )
        response = self.client.get(
            reverse("stockitem-used-in-bundles", args=[standalone.pk])
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data, [])


@override_settings(
    CACHES={"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}}
)
class EnquiryAggregationTest(APITestCase):
    """Phase 4: net-new enquiry aggregations against seeded StockTransaction fixtures."""

    @classmethod
    def setUpTestData(cls):
        cls.dept_a = SalesDepartment.objects.create(number=10, name="Dept A")
        cls.dept_b = SalesDepartment.objects.create(number=11, name="Dept B")
        cls.supplier = Creditor.objects.create(
            supplier_number="S100", name="Test Supplier"
        )
        cls.debtor = Debtor.objects.create(dno=2001, dname="Enquiry Debtor")

    def setUp(self):
        self.mover = User.objects.create_user(
            username="mover5",
            email="mover5@example.com",
            password="x",  # nosec B106
            is_superuser=True,
        )
        self.client.force_authenticate(self.mover)

        self.item_a = StockItem.objects.create(
            stock_code="ENQ001", description="Item A", department=self.dept_a
        )
        self.item_b = StockItem.objects.create(
            stock_code="ENQ002", description="Item B", department=self.dept_b
        )

        today = timezone.now().date()

        # Sales: item_a sells more (higher quantity), item_b higher value.
        StockTransaction.objects.create(
            transaction_type="SALE",
            stock_item=self.item_a,
            department=self.dept_a,
            debtor=self.debtor,
            transaction_date=today,
            transaction_time="09:00:00",
            quantity_out=Decimal("10"),
            value=Decimal("100.00"),
        )
        StockTransaction.objects.create(
            transaction_type="SALE",
            stock_item=self.item_b,
            department=self.dept_b,
            transaction_date=today,
            transaction_time="14:00:00",
            quantity_out=Decimal("2"),
            value=Decimal("400.00"),
        )
        # A sale return against item_a for the same debtor - nets down
        # the debtor's total quantity below the raw sale.
        StockTransaction.objects.create(
            transaction_type="SALE_RETURN",
            stock_item=self.item_a,
            department=self.dept_a,
            debtor=self.debtor,
            transaction_date=today,
            transaction_time="11:30:00",
            quantity_in=Decimal("3"),
            value=Decimal("30.00"),
        )
        # Incoming stock from the supplier.
        StockTransaction.objects.create(
            transaction_type="INCOMING",
            stock_item=self.item_a,
            supplier=self.supplier,
            transaction_date=today,
            quantity_in=Decimal("50"),
            unit_cost=Decimal("5.00"),
        )

    def test_debtor_breakdown_nets_sale_and_return(self):
        response = self.client.get(
            reverse("stockitem-debtor-breakdown", args=[self.item_a.pk])
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(len(response.data), 1)
        row = response.data[0]
        self.assertEqual(row["debtor_id"], self.debtor.pk)
        self.assertEqual(Decimal(str(row["total_quantity"])), Decimal("7"))  # 10 - 3
        self.assertEqual(Decimal(str(row["total_value"])), Decimal("70.00"))  # 100 - 30

    def test_stock_contribution_percentages_sum_to_100(self):
        response = self.client.get(reverse("stocktransaction-stock-contribution"))
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(len(response.data), 2)
        total_pct = sum(row["contribution_pct"] for row in response.data)
        self.assertAlmostEqual(total_pct, 100.0, places=1)
        # item_b has the higher value (400 vs 100) so should rank first.
        self.assertEqual(response.data[0]["stock_item_id"], self.item_b.pk)

    def test_sales_by_department(self):
        response = self.client.get(reverse("stocktransaction-sales-by-department"))
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        by_dept = {row["department_id"]: row for row in response.data}
        self.assertEqual(
            # 100.00 sold less the 30.00 customer return.
            Decimal(str(by_dept[self.dept_a.pk]["total_value"])),
            Decimal("70.00"),
        )
        self.assertEqual(
            Decimal(str(by_dept[self.dept_b.pk]["total_value"])), Decimal("400.00")
        )

    def test_hourly_analysis_buckets_by_hour(self):
        response = self.client.get(reverse("stocktransaction-hourly-analysis"))
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        hours = {row["hour"]: row for row in response.data}
        self.assertIn(9, hours)
        self.assertIn(14, hours)
        self.assertEqual(hours[9]["transaction_count"], 1)

    def test_purchase_history_lists_incoming_only(self):
        response = self.client.get(reverse("stocktransaction-purchase-history"))
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        results = response.data.get("results", response.data)
        self.assertEqual(len(results), 1)
        self.assertEqual(results[0]["transaction_type"], "INCOMING")
        self.assertEqual(results[0]["stock_item"], self.item_a.pk)

    def test_top_sellers_ordered_by_quantity(self):
        response = self.client.get(reverse("stocktransaction-top-sellers"))
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        # item_a sold net 7 (10 less a 3 return; higher than item_b's 2), so
        # ranks first despite item_b having the higher value.
        self.assertEqual(response.data[0]["stock_item_id"], self.item_a.pk)
        self.assertEqual(Decimal(str(response.data[0]["total_quantity"])), Decimal("7"))

    def test_stock_item_transactions_debtor_filter(self):
        response = self.client.get(
            reverse("stockitem-transactions", args=[self.item_a.pk]),
            {"debtor": self.debtor.pk},
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        results = response.data.get("results", response.data)
        self.assertEqual(len(results), 2)  # the SALE and the SALE_RETURN
        self.assertTrue(all(r["debtor"] == self.debtor.pk for r in results))

    def test_stock_contribution_collapses_multiple_dated_transactions(self):
        """
        Regression guard: StockTransaction.Meta.ordering ("-transaction_date",
        "-id") must not leak into the GROUP BY of the aggregation below and
        fragment one item's sales into one row per transaction date.
        """
        StockTransaction.objects.create(
            transaction_type="SALE",
            stock_item=self.item_a,
            department=self.dept_a,
            transaction_date=timezone.now().date() - timedelta(days=1),
            quantity_out=Decimal("4"),
            value=Decimal("40.00"),
        )
        response = self.client.get(reverse("stocktransaction-stock-contribution"))
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        item_a_rows = [r for r in response.data if r["stock_item_id"] == self.item_a.pk]
        self.assertEqual(len(item_a_rows), 1)
        # Fixture SALE (10 @ 100) + this one (4 @ 40), less the fixture's
        # customer return (3 @ 30).
        self.assertEqual(Decimal(str(item_a_rows[0]["total_quantity"])), Decimal("11"))
        self.assertEqual(Decimal(str(item_a_rows[0]["total_value"])), Decimal("110.00"))

    def test_received_returned_report(self):
        StockTransaction.objects.create(
            transaction_type="RETURN",
            stock_item=self.item_a,
            supplier=self.supplier,
            transaction_date=timezone.now().date(),
            quantity_out=Decimal("5"),
        )
        response = self.client.get(reverse("stocktransaction-received-returned-report"))
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        results = response.data.get("results", response.data)
        types = {r["transaction_type"] for r in results}
        self.assertEqual(types, {"INCOMING", "RETURN"})


@override_settings(
    CACHES={"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}}
)
class StockItemReportTest(APITestCase):
    """Phase 5: StockItemViewSet report actions (code range, valuation, low-stock search/level)."""

    @classmethod
    def setUpTestData(cls):
        cls.dept_a = SalesDepartment.objects.create(number=20, name="Dept 20")
        cls.dept_b = SalesDepartment.objects.create(number=21, name="Dept 21")

    def setUp(self):
        self.mover = User.objects.create_user(
            username="mover6",
            email="mover6@example.com",
            password="x",  # nosec B106
            is_superuser=True,
        )
        self.client.force_authenticate(self.mover)

        self.item_low = StockItem.objects.create(
            stock_code="RPT001",
            description="Critical low item",
            department=self.dept_a,
            cost_price=Decimal("10.00"),
            average_cost=Decimal("12.00"),
            quantity_on_hand=Decimal("-2"),
            reorder_quantity=Decimal("5"),
        )
        self.item_ok = StockItem.objects.create(
            stock_code="RPT002",
            description="Well stocked item",
            department=self.dept_b,
            cost_price=Decimal("20.00"),
            average_cost=Decimal("22.00"),
            quantity_on_hand=Decimal("100"),
            reorder_quantity=Decimal("5"),
        )
        self.item_outside_range = StockItem.objects.create(
            stock_code="ZZZ999",
            description="Outside code range",
            department=self.dept_a,
            cost_price=Decimal("5.00"),
            quantity_on_hand=Decimal("10"),
        )

    def test_code_range_filter_on_list(self):
        response = self.client.get(
            reverse("stockitem-list"), {"code_from": "RPT000", "code_to": "RPT999"}
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        codes = {r["stock_code"] for r in response.data["results"]}
        self.assertEqual(codes, {"RPT001", "RPT002"})

    def test_valuation_report_last_cost_basis(self):
        response = self.client.get(
            reverse("stockitem-valuation-report"),
            {"code_from": "RPT000", "code_to": "RPT999", "cost_basis": "last"},
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        by_code = {row["stock_code"]: row for row in response.data["items"]}
        # RPT001: -2 * 10.00 = -20.00; RPT002: 100 * 20.00 = 2000.00
        self.assertEqual(Decimal(str(by_code["RPT001"]["value"])), Decimal("-20.00"))
        self.assertEqual(Decimal(str(by_code["RPT002"]["value"])), Decimal("2000.00"))
        self.assertEqual(Decimal(str(response.data["total_value"])), Decimal("1980.00"))

    def test_valuation_report_average_cost_basis(self):
        response = self.client.get(
            reverse("stockitem-valuation-report"),
            {"code_from": "RPT000", "code_to": "RPT999", "cost_basis": "average"},
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        by_code = {row["stock_code"]: row for row in response.data["items"]}
        # RPT002: 100 * 22.00 = 2200.00
        self.assertEqual(Decimal(str(by_code["RPT002"]["value"])), Decimal("2200.00"))

    def test_low_stock_level_filter(self):
        response = self.client.get(
            reverse("stockitem-low-stock"), {"level": "critical"}
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        results = response.data.get("results", response.data)
        codes = {r["stock_code"] for r in results}
        self.assertEqual(codes, {"RPT001"})  # negative QOH -> critical

    def test_low_stock_search_filter(self):
        response = self.client.get(
            reverse("stockitem-low-stock"), {"search": "Critical"}
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        results = response.data.get("results", response.data)
        self.assertEqual(len(results), 1)
        self.assertEqual(results[0]["stock_code"], "RPT001")

    def test_summary_matches_items(self):
        response = self.client.get(reverse("stockitem-summary"))
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        data = response.data
        self.assertEqual(data["total_items"], 3)
        self.assertEqual(data["active_items"], 3)
        self.assertEqual(data["inactive_items"], 0)
        # Same rule as /low-stock/: only RPT001 (available 0 <= reorder 5).
        low = self.client.get(reverse("stockitem-low-stock")).data
        low_results = low.get("results", low)
        self.assertEqual(data["low_stock_count"], len(low_results))
        self.assertEqual(data["low_stock_count"], 1)
        self.assertEqual(data["out_of_stock_count"], 1)
        # -2*10 + 100*20 + 10*5
        self.assertAlmostEqual(data["total_value"], 2030.0)
        self.assertIn("generated_at", data)


@override_settings(
    CACHES={"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}}
)
class MonthlyStatisticReportTest(APITestCase):
    """
    StockMonthlyStatisticViewSet report actions (by-department, by-item,
    slow-movers). These aggregate live SALE / SALE_RETURN transactions -
    StockMonthlyStatistic itself is never written when a sale is made.
    """

    @classmethod
    def setUpTestData(cls):
        cls.dept_a = SalesDepartment.objects.create(number=22, name="Dept 22")
        cls.dept_b = SalesDepartment.objects.create(number=23, name="Dept 23")

    def _sale(self, item, day, qty, value, unit_cost, tx_type="SALE"):
        StockTransaction.objects.create(
            transaction_type=tx_type,
            stock_item=item,
            transaction_date=day,
            quantity_out=Decimal(qty) if tx_type == "SALE" else Decimal("0"),
            quantity_in=Decimal(qty) if tx_type == "SALE_RETURN" else Decimal("0"),
            value=Decimal(value),
            unit_cost=Decimal(unit_cost),
        )

    def setUp(self):
        self.mover = User.objects.create_user(
            username="mover7",
            email="mover7@example.com",
            password="x",  # nosec B106
            is_superuser=True,
        )
        self.client.force_authenticate(self.mover)

        self.item_a = StockItem.objects.create(
            stock_code="MS001", description="Fast Mover", department=self.dept_a
        )
        self.item_b = StockItem.objects.create(
            stock_code="MS002", description="Slow Mover", department=self.dept_b
        )
        self.item_c = StockItem.objects.create(
            stock_code="MS003", description="Never Sold", department=self.dept_b
        )

        # item_a: 100 @ R10 (cost R6) in Jan, 120 @ R10 (cost R6) in Feb,
        # and a return of 10 in Feb.
        self._sale(self.item_a, date(2025, 1, 10), "100", "1000.00", "6.00")
        self._sale(self.item_a, date(2025, 2, 10), "120", "1200.00", "6.00")
        self._sale(
            self.item_a, date(2025, 2, 20), "10", "100.00", "6.00", "SALE_RETURN"
        )
        # item_b: 2 units in Jan.
        self._sale(self.item_b, date(2025, 1, 15), "2", "40.00", "15.00")
        # Another year - must not be counted in 2025.
        self._sale(self.item_b, date(2024, 6, 1), "50", "1000.00", "15.00")

    def test_by_department_nets_returns_and_cost(self):
        response = self.client.get(
            reverse("stockmonthlystatistic-by-department"), {"year": 2025}
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        by_dept = {row["department_id"]: row for row in response.data}
        row = by_dept[self.dept_a.pk]
        # sales 1000 + 1200 - 100 = 2100; cost 6 x (100 + 120 - 10) = 1260
        self.assertEqual(Decimal(str(row["total_sales"])), Decimal("2100.00"))
        self.assertEqual(Decimal(str(row["total_cost"])), Decimal("1260.00"))
        self.assertEqual(Decimal(str(row["total_profit"])), Decimal("840.00"))
        self.assertEqual(row["item_count"], 1)
        self.assertEqual(
            Decimal(str(by_dept[self.dept_b.pk]["total_sales"])), Decimal("40.00")
        )

    def test_by_item_with_monthly_trend(self):
        response = self.client.get(
            reverse("stockmonthlystatistic-by-item"),
            {"year": 2025, "stock_item": self.item_a.pk},
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(len(response.data["by_item"]), 1)
        item = response.data["by_item"][0]
        self.assertEqual(item["stock_item_id"], self.item_a.pk)
        self.assertEqual(item["description"], "Fast Mover")
        self.assertEqual(Decimal(str(item["total_quantity"])), Decimal("210"))
        months = {row["month"]: row for row in response.data["by_month"]}
        self.assertEqual(set(months), {1, 2})
        self.assertEqual(Decimal(str(months[2]["total_sales"])), Decimal("1100.00"))

    def test_by_item_lists_every_sold_item_without_filter(self):
        response = self.client.get(
            reverse("stockmonthlystatistic-by-item"), {"year": 2025}
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        codes = [r["stock_item_id"] for r in response.data["by_item"]]
        self.assertEqual(codes, [self.item_a.pk, self.item_b.pk])  # by sales desc
        self.assertEqual(response.data["by_month"], [])

    def test_slow_movers_includes_unsold_items_over_full_past_year(self):
        response = self.client.get(
            reverse("stockmonthlystatistic-slow-movers"),
            {"year": 2025, "threshold": "3"},
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        by_item = {row["stock_item_id"]: row for row in response.data}
        self.assertNotIn(self.item_a.pk, by_item)  # 210 / 12 = 17.5 per month
        # item_b: 2 units over a past year -> 2 / 12
        self.assertEqual(by_item[self.item_b.pk]["avg_monthly_sales"], round(2 / 12, 2))
        self.assertEqual(by_item[self.item_b.pk]["months_with_data"], 12)
        self.assertEqual(str(by_item[self.item_b.pk]["last_sale_date"]), "2025-01-15")
        # item_c never sold: slowest mover, listed first.
        self.assertEqual(response.data[0]["stock_item_id"], self.item_c.pk)
        self.assertEqual(by_item[self.item_c.pk]["avg_monthly_sales"], 0.0)
        self.assertIsNone(by_item[self.item_c.pk]["last_sale_date"])


@override_settings(
    CACHES={"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}}
)
class StockEnquiryCompletionTest(APITestCase):
    """
    Manual §3.3 enquiries: GP on aggregates, Stock Contribution modes,
    Sales Departments monthly, Salesman/Area, Purchase History tax totals,
    Top Sellers by value, Bulk Sales and Stock Item History filters.
    """

    @classmethod
    def setUpTestData(cls):
        from apps.settings.models import SalesArea

        from .models import ShrinkWrap

        cls.tax = TaxCode.objects.create(
            code=1, description="VAT 15%", rate=Decimal("15.00")
        )
        cls.dept_a = SalesDepartment.objects.create(number=20, name="Groceries")
        cls.dept_b = SalesDepartment.objects.create(number=21, name="Hardware")
        cls.supplier = Creditor.objects.create(supplier_number="S200", name="Acme")
        cls.area = SalesArea.objects.create(number=7, name="John Rep")
        cls.debtor = Debtor.objects.create(dno=3001, dname="Area Debtor", darea=7)

        cls.item_a = StockItem.objects.create(
            stock_code="EC001",
            description="Bulk Box",
            department=cls.dept_a,
            supplier=cls.supplier,
            tax_code=cls.tax,
            cost_price=Decimal("6.00"),
            selling_price_1=Decimal("10.00"),
            quantity_on_hand=Decimal("5"),
        )
        cls.item_b = StockItem.objects.create(
            stock_code="EC002",
            description="Single",
            department=cls.dept_b,
            cost_price=Decimal("50.00"),
            selling_price_1=Decimal("100.00"),
            quantity_on_hand=Decimal("-2"),
        )
        ShrinkWrap.objects.create(
            shrink_pack_code=cls.item_b,
            bulk_pack_code=cls.item_a,
            invoice_bulk_value=Decimal("12"),
        )

        cls.today = timezone.localdate()
        # item_a: 10 sold for R100 (cost R6 each) to the area debtor at 09:15.
        StockTransaction.objects.create(
            transaction_type="SALE",
            stock_item=cls.item_a,
            department=cls.dept_a,
            debtor=cls.debtor,
            transaction_date=cls.today,
            transaction_time="09:15:00",
            created_by="enq_complete",
            quantity_out=Decimal("10"),
            unit_cost=Decimal("6.00"),
            value=Decimal("100.00"),
        )
        # item_b: 2 sold for R300 (cost R50 each), cash sale at 14:00.
        StockTransaction.objects.create(
            transaction_type="SALE",
            stock_item=cls.item_b,
            department=cls.dept_b,
            transaction_date=cls.today,
            transaction_time="14:00:00",
            quantity_out=Decimal("2"),
            unit_cost=Decimal("50.00"),
            value=Decimal("300.00"),
        )
        # 20 received @ R6, taxed via the stock item's tax code.
        StockTransaction.objects.create(
            transaction_type="INCOMING",
            stock_item=cls.item_a,
            supplier=cls.supplier,
            transaction_date=cls.today,
            quantity_in=Decimal("20"),
            unit_cost=Decimal("6.00"),
        )

    def setUp(self):
        self.user = User.objects.create_user(
            username="enq_complete",
            email="enq_complete@example.com",
            password="x",  # nosec B106
            is_superuser=True,
        )
        self.client.force_authenticate(self.user)

    def test_top_sellers_carries_profit_and_qoh(self):
        response = self.client.get(reverse("stocktransaction-top-sellers"))
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        first = response.data[0]
        self.assertEqual(first["stock_item_id"], "EC001")  # 10 units > 2
        self.assertEqual(first["gross_profit"], Decimal("40.00"))  # 100 - 60
        self.assertEqual(first["gross_profit_pct"], 40.0)
        self.assertEqual(Decimal(str(first["quantity_on_hand"])), Decimal("5"))

    def test_top_sellers_by_value_and_item_supplier(self):
        response = self.client.get(
            reverse("stocktransaction-top-sellers"), {"by": "value"}
        )
        self.assertEqual(response.data[0]["stock_item_id"], "EC002")  # R300 > R100
        response = self.client.get(
            reverse("stocktransaction-top-sellers"),
            {"item_supplier": self.supplier.pk},
        )
        self.assertEqual([r["stock_item_id"] for r in response.data], ["EC001"])

    def test_contribution_department_units(self):
        response = self.client.get(
            reverse("stocktransaction-contribution-analysis"),
            {"mode": "department_units"},
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        rows = {r["name"]: r for r in response.data["rows"]}
        self.assertEqual(rows["Hardware"]["gross_profit"], Decimal("200.00"))
        self.assertEqual(rows["Hardware"]["pct_of_value"], 75.0)  # 300 / 400
        self.assertEqual(response.data["totals"]["gross_profit"], Decimal("240.00"))

    def test_contribution_supplier_units_unassigned(self):
        response = self.client.get(
            reverse("stocktransaction-contribution-analysis"),
            {"mode": "supplier_units"},
        )
        names = {r["name"] for r in response.data["rows"]}
        self.assertEqual(names, {"Acme", "Unassigned"})

    def test_contribution_department_holding(self):
        url = reverse("stocktransaction-contribution-analysis")
        response = self.client.get(
            url, {"mode": "department_holding", "valuation": "C"}
        )
        rows = {r["name"]: r for r in response.data["rows"]}
        # Cost valuation: sold at cost, on hand at cost_price.
        self.assertEqual(rows["Groceries"]["value_sold"], Decimal("60.00"))
        self.assertEqual(rows["Groceries"]["value_on_hand"], Decimal("30.00"))
        self.assertEqual(rows["Hardware"]["value_on_hand"], Decimal("-100.00"))

        response = self.client.get(
            url,
            {"mode": "department_holding", "valuation": "S", "include_negative": "N"},
        )
        rows = {r["name"]: r for r in response.data["rows"]}
        self.assertEqual(rows["Groceries"]["value_on_hand"], Decimal("50.00"))
        self.assertEqual(rows["Hardware"]["value_on_hand"], Decimal("0"))
        self.assertEqual(rows["Hardware"]["value_sold"], Decimal("300.00"))

    def test_contribution_nets_returns_and_uses_item_department(self):
        """
        A POS-style return (SALE_RETURN) nets off sales, and lines with no
        department are grouped and filtered under the stock item's.
        """
        StockTransaction.objects.create(
            transaction_type="SALE",
            stock_item=self.item_b,  # Hardware, no department on the line
            transaction_date=self.today,
            quantity_out=Decimal("1"),
            unit_cost=Decimal("50.00"),
            value=Decimal("150.00"),
        )
        StockTransaction.objects.create(
            transaction_type="SALE_RETURN",
            stock_item=self.item_b,
            transaction_date=self.today,
            quantity_in=Decimal("1"),
            unit_cost=Decimal("50.00"),
            value=Decimal("150.00"),
        )
        StockTransaction.objects.create(
            transaction_type="SALE",
            stock_item=self.item_a,  # Groceries, no department on the line
            transaction_date=self.today,
            quantity_out=Decimal("5"),
            unit_cost=Decimal("6.00"),
            value=Decimal("50.00"),
        )
        url = reverse("stocktransaction-contribution-analysis")
        response = self.client.get(url, {"mode": "department_units"})
        rows = {r["name"]: r for r in response.data["rows"]}
        self.assertNotIn("Unassigned", rows)
        # Hardware: 2 + 1 - 1 units, R300 + 150 - 150.
        self.assertEqual(rows["Hardware"]["total_quantity"], Decimal("2"))
        self.assertEqual(rows["Hardware"]["total_value"], Decimal("300.00"))
        self.assertEqual(rows["Hardware"]["gross_profit"], Decimal("200.00"))
        # Groceries: 10 + 5 units, R100 + 50, cost 15 x 6.
        self.assertEqual(rows["Groceries"]["total_value"], Decimal("150.00"))
        self.assertEqual(rows["Groceries"]["gross_profit"], Decimal("60.00"))

        response = self.client.get(
            reverse("stocktransaction-top-sellers"),
            {"department": self.dept_a.pk},
        )
        self.assertEqual(response.data[0]["total_quantity"], Decimal("15"))

    def test_contribution_rejects_unknown_mode(self):
        response = self.client.get(
            reverse("stocktransaction-contribution-analysis"), {"mode": "nope"}
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_sales_trends_item_vs_previous_year(self):
        last_year = self.today.replace(year=self.today.year - 1, day=1)
        StockTransaction.objects.create(
            transaction_type="SALE",
            stock_item=self.item_a,
            transaction_date=last_year.replace(month=self.today.month),
            quantity_out=Decimal("4"),
            unit_cost=Decimal("6.00"),
            value=Decimal("50.00"),
        )
        url = reverse("stocktransaction-sales-trends")
        response = self.client.get(url, {"stock_item": "EC001"})
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["description"], "Bulk Box")
        month = response.data["months"][self.today.month - 1]
        self.assertEqual(month["total_value"], Decimal("100.00"))
        self.assertEqual(month["gross_profit"], Decimal("40.00"))
        self.assertEqual(month["previous_value"], Decimal("50.00"))
        self.assertEqual(month["value_change_pct"], 100.0)  # R50 -> R100
        self.assertEqual(response.data["ytd"]["total_quantity"], Decimal("10"))
        self.assertEqual(response.data["previous_ytd"]["total_quantity"], Decimal("4"))

        # All items: both fixture sales this year.
        response = self.client.get(url)
        self.assertEqual(response.data["ytd"]["total_value"], Decimal("400.00"))

        response = self.client.get(url, {"stock_item": "NOPE"})
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_sales_by_department_monthly(self):
        response = self.client.get(
            reverse("stocktransaction-sales-by-department-monthly"),
            {"department": self.dept_a.pk, "year": self.today.year},
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(len(response.data["months"]), 12)
        month = response.data["months"][self.today.month - 1]
        self.assertEqual(month["total_value"], Decimal("100.00"))
        self.assertEqual(month["pct_of_total_sales"], 25.0)
        self.assertEqual(response.data["ytd"]["gross_profit"], Decimal("40.00"))

    def test_sales_purchase_statistics_all_departments(self):
        response = self.client.get(
            reverse("stocktransaction-sales-purchase-statistics"),
            {"year": self.today.year},
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        depts = {d["name"]: d for d in response.data["departments"]}
        self.assertEqual(set(depts), {"Groceries", "Hardware"})
        groceries = depts["Groceries"]
        self.assertEqual(len(groceries["months"]), 12)
        month = groceries["months"][self.today.month - 1]
        self.assertEqual(month["sales_value"], Decimal("100.00"))
        self.assertEqual(month["pct_of_total_sales"], 25.0)  # 100 / 400
        self.assertEqual(month["purchase_value"], Decimal("120.00"))  # 20 x R6
        # Holding R30 (5 x R6) less this month's net +10 units x R6.
        self.assertEqual(month["opening_stock"], Decimal("-30.00"))
        self.assertEqual(month["sales_quantity"], Decimal("10"))
        self.assertEqual(month["purchase_quantity"], Decimal("20"))
        self.assertEqual(month["opening_quantity"], Decimal("-5"))  # 5 - (20 - 10)
        self.assertEqual(groceries["totals"]["sales_quantity"], Decimal("10"))
        self.assertEqual(groceries["totals"]["purchase_quantity"], Decimal("20"))
        self.assertEqual(groceries["totals"]["sales_value"], Decimal("100.00"))
        self.assertEqual(groceries["totals"]["pct_of_total_sales"], 25.0)

        # Hardware: holding -R100 (-2 x R50) less -2 sold => R0 opening.
        hardware = depts["Hardware"]["months"][self.today.month - 1]
        self.assertEqual(hardware["opening_stock"], Decimal("0.00"))
        self.assertEqual(hardware["sales_pct_opening_stock"], 0.0)

        all_month = response.data["all_departments"]["months"][self.today.month - 1]
        self.assertEqual(all_month["sales_value"], Decimal("400.00"))
        self.assertEqual(all_month["pct_of_total_sales"], 100.0)
        self.assertEqual(all_month["sales_quantity"], Decimal("12"))
        self.assertEqual(
            response.data["all_departments"]["totals"]["purchase_value"],
            Decimal("120.00"),
        )

    def test_salesman_analysis_by_logged_in_user(self):
        self.user.first_name, self.user.last_name = "Jane", "Rep"
        self.user.save()
        # "me" resolves to the requesting user, who rang up item_a's sale.
        response = self.client.get(
            reverse("stocktransaction-salesman-analysis"), {"salesman": "me"}
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["salesman"], "enq_complete")
        self.assertEqual(response.data["salesman_name"], "Jane Rep")
        rows = {r["name"]: r for r in response.data["salesmen"]}
        self.assertEqual(rows["Jane Rep"]["total_value"], Decimal("100.00"))
        self.assertEqual(rows["Unassigned"]["total_value"], Decimal("300.00"))
        self.assertEqual(response.data["ytd"]["pct_of_total_sales"], 25.0)
        # Each summary row carries a Jan..Dec value series for the month grid.
        series = rows["Jane Rep"]["monthly_values"]
        self.assertEqual(len(series), 12)
        self.assertEqual(series[self.today.month - 1], Decimal("100.00"))
        self.assertEqual(sum(series), Decimal("100.00"))
        self.assertEqual(sum(rows["Unassigned"]["monthly_values"]), Decimal("300.00"))

    def test_salesman_items_split_by_salesman(self):
        response = self.client.get(reverse("stocktransaction-salesman-items"))
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        # Ordered by value: EC002 (R300, unassigned) then EC001 (R100, me).
        self.assertEqual(
            [r["stock_item_id"] for r in response.data["rows"]], ["EC002", "EC001"]
        )
        ec001 = response.data["rows"][1]
        self.assertEqual(
            ec001["by_salesman"]["enq_complete"]["quantity"], Decimal("10")
        )
        self.assertEqual(
            ec001["by_salesman"]["enq_complete"]["value"], Decimal("100.00")
        )
        self.assertEqual(ec001["gross_profit"], Decimal("40.00"))
        self.assertEqual(ec001["pct_of_total_sales"], 25.0)
        ec002 = response.data["rows"][0]
        self.assertEqual(ec002["by_salesman"][""]["quantity"], Decimal("2"))
        cols = {c["key"]: c for c in response.data["salesmen"]}
        self.assertEqual(cols[""]["name"], "Unassigned")
        self.assertEqual(cols["enq_complete"]["total_quantity"], Decimal("10"))
        self.assertEqual(response.data["totals"]["total_value"], Decimal("400.00"))

    def test_salesman_items_scoped_to_salesman_and_month(self):
        url = reverse("stocktransaction-salesman-items")
        response = self.client.get(url, {"salesman": "me"})
        self.assertEqual(response.data["salesman"], "enq_complete")
        self.assertEqual([r["stock_item_id"] for r in response.data["rows"]], ["EC001"])
        self.assertEqual(response.data["rows"][0]["pct_of_total_sales"], 100.0)
        other_month = self.today.month % 12 + 1
        response = self.client.get(url, {"month": other_month})
        self.assertEqual(response.data["rows"], [])
        response = self.client.get(url, {"month": 13})
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        response = self.client.get(url, {"search": "bulk"})
        self.assertEqual([r["stock_item_id"] for r in response.data["rows"]], ["EC001"])

    def test_salesmen_list_includes_current_user(self):
        response = self.client.get(reverse("stocktransaction-salesmen"))
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        me = [r for r in response.data if r["is_me"]]
        self.assertEqual([r["username"] for r in me], ["enq_complete"])

    def test_item_history_salesman_filter(self):
        url = reverse("stockitem-transactions", args=["EC001"])
        response = self.client.get(url, {"types": "SALE", "salesman": "me"})
        self.assertEqual(len(response.data.get("results", response.data)), 1)
        response = self.client.get(url, {"types": "SALE", "salesman": "nobody"})
        self.assertEqual(len(response.data.get("results", response.data)), 0)

    def test_hourly_analysis_has_profit(self):
        response = self.client.get(reverse("stocktransaction-hourly-analysis"))
        hours = {r["hour"]: r for r in response.data}
        self.assertEqual(hours[9]["gross_profit"], Decimal("40.00"))
        self.assertEqual(hours[14]["gross_profit"], Decimal("200.00"))

    def test_hourly_analysis_falls_back_to_created_time_for_live_sales(self):
        """
        POS lines posted before transaction_time was recorded use the hour
        they were created - but only when created on the sale date.
        """
        from django.utils import timezone as tz

        StockTransaction.objects.create(
            transaction_type="SALE",
            stock_item=self.item_a,
            transaction_date=self.today,
            quantity_out=Decimal("1"),
            unit_cost=Decimal("6.00"),
            value=Decimal("10.00"),
        )
        # Imported history: no time, created long after its sale date.
        StockTransaction.objects.create(
            transaction_type="SALE",
            stock_item=self.item_a,
            transaction_date=self.today - timedelta(days=400),
            quantity_out=Decimal("1"),
            value=Decimal("999.00"),
        )
        response = self.client.get(reverse("stocktransaction-hourly-analysis"))
        hours = {r["hour"]: r for r in response.data}
        now_hour = tz.localtime().hour
        self.assertIn(now_hour, hours)
        # Plus a fixture sale if the test happens to run in its hour.
        fixture_sales = {9: Decimal("100.00"), 14: Decimal("300.00")}
        expected = Decimal("10.00") + fixture_sales.get(now_hour, Decimal("0"))
        self.assertEqual(hours[now_hour]["total_value"], expected)
        self.assertEqual(
            sum(r["total_value"] for r in response.data), Decimal("410.00")
        )  # the imported R999 line is excluded

    def test_purchase_history_tax_split_and_totals(self):
        response = self.client.get(reverse("stocktransaction-purchase-history"))
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        row = response.data["results"][0]
        self.assertEqual(row["value_excl"], Decimal("120.00"))  # 20 x 6
        self.assertEqual(row["tax_value"], Decimal("18.00"))  # 15%
        self.assertEqual(row["value_incl"], Decimal("138.00"))
        self.assertEqual(row["supplier_name"], "Acme")
        self.assertEqual(response.data["totals"]["value_incl"], Decimal("138.00"))

        response = self.client.get(
            reverse("stocktransaction-purchase-history"), {"totals_only": "1"}
        )
        self.assertNotIn("results", response.data)
        self.assertEqual(response.data["totals"]["transaction_count"], 1)

    def test_bulk_sales_only_bulk_items(self):
        response = self.client.get(
            reverse("stocktransaction-bulk-sales"), {"group_by": "department"}
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        rows = response.data["rows"]
        self.assertEqual([r["stock_item_id"] for r in rows], ["EC001"])
        self.assertEqual(rows[0]["group_name"], "Groceries")
        self.assertEqual(response.data["totals"]["total_value"], Decimal("100.00"))

    def test_item_history_area_and_types_filters(self):
        url = reverse("stockitem-transactions", args=["EC001"])
        response = self.client.get(url, {"types": "SALE,SALE_RETURN", "area": 7})
        results = response.data.get("results", response.data)
        self.assertEqual(len(results), 1)
        self.assertEqual(results[0]["debtor_name"], "Area Debtor")

        response = self.client.get(url, {"types": "INCOMING,RETURN"})
        results = response.data.get("results", response.data)
        self.assertEqual([r["transaction_type"] for r in results], ["INCOMING"])

    def test_item_history_debtor_account_number_filter(self):
        url = reverse("stockitem-transactions", args=["EC001"])
        response = self.client.get(url, {"types": "SALE", "debtor_no": 3001})
        self.assertEqual(len(response.data.get("results", response.data)), 1)
        response = self.client.get(url, {"types": "SALE", "debtor_no": 9999})
        self.assertEqual(len(response.data.get("results", response.data)), 0)

    def test_item_movements_running_balance(self):
        # QOH is 5 now; today's movements are +20 in and -10 out, so the
        # balance brought forward at the start of today is 5 - (20 - 10) = -5.
        response = self.client.get(
            reverse("stockitem-movements", args=["EC001"]),
            {"date_from": self.today.isoformat()},
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["balance_bfwd"], Decimal("-5"))
        self.assertEqual(response.data["total_in"], Decimal("20"))
        self.assertEqual(response.data["total_out"], Decimal("10"))
        self.assertEqual(response.data["balance_cfwd"], Decimal("5"))
        self.assertEqual(response.data["rows"][-1]["balance"], Decimal("5"))

    def test_item_adjacent_codes(self):
        response = self.client.get(reverse("stockitem-adjacent", args=["EC001"]))
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["next"], "EC002")
        self.assertNotEqual(response.data["previous"], "EC001")
        response = self.client.get(reverse("stockitem-adjacent", args=["EC002"]))
        self.assertEqual(response.data["previous"], "EC001")

    def test_item_purchases_by_month(self):
        StockTransaction.objects.create(
            transaction_type="RETURN",
            stock_item=self.item_a,
            supplier=self.supplier,
            transaction_date=self.today,
            quantity_out=Decimal("5"),
            unit_cost=Decimal("6.00"),
        )
        response = self.client.get(
            reverse("stockitem-purchases-by-month", args=["EC001"])
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        row = response.data[0]
        self.assertEqual(
            (row["year"], row["month"]), (self.today.year, self.today.month)
        )
        self.assertEqual(row["quantity"], Decimal("15"))  # 20 in - 5 returned
        self.assertEqual(row["value"], Decimal("90.00"))

    def test_item_detail_has_supplier_names(self):
        response = self.client.get(reverse("stockitem-detail", args=["EC001"]))
        self.assertEqual(response.data["supplier_name"], "Acme")
        self.assertEqual(Decimal(str(response.data["tax_rate"])), Decimal("15.00"))

    def test_item_movements_rejects_bad_date(self):
        response = self.client.get(
            reverse("stockitem-movements", args=["EC001"]), {"date_from": "nope"}
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
