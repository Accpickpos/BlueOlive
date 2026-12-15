"""
POS offline mode: a till queues cash sales during an outage and replays them
when the connection returns. The server must treat a replay as idempotent and
must not reject a sale that has already physically happened.
"""

import uuid
from datetime import date
from decimal import Decimal

from apps.settings.models import SalesDepartment, TaxCode
from apps.stock_control.models import StockItem
from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIRequestFactory, force_authenticate

from .models import CashControl, CashSale
from .views import CashSaleViewSet

User = get_user_model()


class OfflineCashSaleReplayTestCase(TestCase):
    def setUp(self):
        TaxCode.objects.create(code=1, description="Standard", rate=Decimal("15.00"))
        self.user = User.objects.create_user(
            username="cashier-offline",
            password="testpass123",  # nosec B105 B106 - test fixture password
            is_superuser=True,
        )
        department = SalesDepartment.objects.create(number=1, name="General Items")
        self.stock_item = StockItem.objects.create(
            stock_code="SKU001",
            description="Test Item",
            department=department,
            quantity_on_hand=Decimal("10"),
            cost_price=Decimal("50.00"),
            selling_price_1=Decimal("100.00"),
        )

    def _post(self, **extra):
        payload = {
            "sale_date": str(date.today()),
            "lines": [
                {
                    "stock_code": "SKU001",
                    "description": "Test Item",
                    "quantity": "1",
                    "unit_price": "100.00",
                    "cost_price": "50.00",
                }
            ],
            "tenders": [{"tender_type": "CASH", "amount": "114.00"}],
            **extra,
        }
        request = APIRequestFactory().post(
            "/api/v1/pos/cash-sales/", payload, format="json"
        )
        request.session = {}
        force_authenticate(request, user=self.user)
        return CashSaleViewSet.as_view({"post": "create"})(request)

    def _offline_fields(self, **overrides):
        return {
            "client_reference": str(uuid.uuid4()),
            "sale_number": "CS-OFF12345",
            "captured_offline": True,
            "offline_captured_at": "2026-12-08T09:15:00+02:00",
            **overrides,
        }

    def test_offline_sale_is_recorded_with_its_own_number(self):
        response = self._post(**self._offline_fields())

        self.assertEqual(response.status_code, 201, response.data)
        sale = CashSale.objects.get(pk=response.data["id"])
        self.assertEqual(sale.sale_number, "CS-OFF12345")
        self.assertTrue(sale.captured_offline)
        self.assertIsNotNone(sale.offline_captured_at)
        self.assertTrue(sale.is_posted)

    def test_replay_returns_existing_sale_without_posting_twice(self):
        fields = self._offline_fields()
        first = self._post(**fields)
        second = self._post(**fields)

        self.assertEqual(first.status_code, 201, first.data)
        self.assertEqual(second.status_code, 200, second.data)
        self.assertEqual(second.data["id"], first.data["id"])
        self.assertEqual(CashSale.objects.count(), 1)
        self.stock_item.refresh_from_db()
        self.assertEqual(self.stock_item.quantity_on_hand, Decimal("9"))
        control = CashControl.objects.get(cashier=self.user)
        self.assertEqual(control.cash_sales_count, 1)

    def test_offline_sale_posts_even_when_stock_would_go_negative(self):
        # The goods already left the shop; refusing the sync would only lose
        # the record of a real sale.
        self.stock_item.quantity_on_hand = Decimal("0")
        self.stock_item.allow_negative_quantities = False
        self.stock_item.save()

        response = self._post(**self._offline_fields())

        self.assertEqual(response.status_code, 201, response.data)
        self.stock_item.refresh_from_db()
        self.assertEqual(self.stock_item.quantity_on_hand, Decimal("-1"))

    def test_online_sale_still_blocked_on_insufficient_stock(self):
        self.stock_item.quantity_on_hand = Decimal("0")
        self.stock_item.allow_negative_quantities = False
        self.stock_item.save()

        response = self._post()

        self.assertEqual(response.status_code, 400, response.data)
        self.assertFalse(CashSale.objects.exists())

    def test_sale_number_collision_gets_fresh_number_for_offline_sale(self):
        self._post(sale_number="CS-TAKEN001")

        response = self._post(**self._offline_fields(sale_number="CS-TAKEN001"))

        self.assertEqual(response.status_code, 201, response.data)
        self.assertNotEqual(response.data["sale_number"], "CS-TAKEN001")
        self.assertEqual(CashSale.objects.count(), 2)

    def test_sale_number_collision_still_rejected_online(self):
        self._post(sale_number="CS-TAKEN002")

        response = self._post(sale_number="CS-TAKEN002")

        self.assertEqual(response.status_code, 400)


class OfflineCatalogEndpointTestCase(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            username="cashier-catalog",
            password="testpass123",  # nosec B105 B106 - test fixture password
            is_superuser=True,
        )
        department = SalesDepartment.objects.create(number=1, name="General Items")
        for code, active in (("A1", True), ("B2", True), ("OLD", False)):
            StockItem.objects.create(
                stock_code=code,
                description=f"Item {code}",
                department=department,
                selling_price_1=Decimal("10.00"),
                is_active=active,
            )

    def test_returns_all_active_items_with_picker_fields(self):
        from apps.stock_control.views import StockItemViewSet

        request = APIRequestFactory().get(
            "/api/v1/stock-control/stock-items/offline-catalog/"
        )
        request.session = {}
        force_authenticate(request, user=self.user)
        response = StockItemViewSet.as_view({"get": "offline_catalog"})(request)

        self.assertEqual(response.status_code, 200, response.data)
        codes = [r["stock_code"] for r in response.data["results"]]
        self.assertEqual(codes, ["A1", "B2"])
        self.assertEqual(
            set(response.data["results"][0]),
            {
                "stock_code",
                "description",
                "barcode",
                "selling_price_1",
                "cost_price",
                "average_cost",
                "quantity_on_hand",
                "allow_negative_quantities",
                "tax_code",
                "tax_code_number",
            },
        )

    def test_carries_the_items_admin_tax_code_number(self):
        from apps.stock_control.views import StockItemViewSet

        zero = TaxCode.objects.create(
            code=2, description="Zero-rated", rate=Decimal("0")
        )
        StockItem.objects.filter(stock_code="A1").update(tax_code=zero)

        request = APIRequestFactory().get(
            "/api/v1/stock-control/stock-items/offline-catalog/"
        )
        request.session = {}
        force_authenticate(request, user=self.user)
        response = StockItemViewSet.as_view({"get": "offline_catalog"})(request)

        codes = {
            r["stock_code"]: r["tax_code_number"] for r in response.data["results"]
        }
        self.assertEqual(codes["A1"], 2)
        self.assertIsNone(codes["B2"])


class PosTaxCodesEndpointTestCase(TestCase):
    def test_lists_active_admin_tax_codes(self):
        user = User.objects.create_user(
            username="cashier-tax",
            password="testpass123",  # nosec B105 B106 - test fixture password
            is_superuser=True,
        )
        TaxCode.objects.create(
            code=1, description="Standard", rate=Decimal("15.00"), is_default=True
        )
        TaxCode.objects.create(code=2, description="Zero", rate=Decimal("0.00"))
        TaxCode.objects.create(
            code=3, description="Old", rate=Decimal("14.00"), is_active=False
        )

        request = APIRequestFactory().get("/api/v1/pos/cash-sales/tax-codes/")
        request.session = {}
        force_authenticate(request, user=user)
        response = CashSaleViewSet.as_view({"get": "tax_codes"})(request)

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(
            [(r["code"], r["rate"], r["is_default"]) for r in response.data["results"]],
            [(1, Decimal("15.00"), True), (2, Decimal("0.00"), False)],
        )

    def test_default_code_is_the_base_tax_code_from_settings(self):
        from apps.settings.models import SystemConfiguration

        user = User.objects.create_user(
            username="cashier-base",
            password="testpass123",  # nosec B105 B106 - test fixture password
            is_superuser=True,
        )
        TaxCode.objects.create(
            code=1, description="Old", rate=Decimal("14.00"), is_default=True
        )
        base = TaxCode.objects.create(
            code=5, description="Standard", rate=Decimal("15.00")
        )
        SystemConfiguration.objects.create(default_tax_code=base)

        request = APIRequestFactory().get("/api/v1/pos/cash-sales/tax-codes/")
        request.session = {}
        force_authenticate(request, user=user)
        response = CashSaleViewSet.as_view({"get": "tax_codes"})(request)

        self.assertEqual(response.data["default_code"], 5)


class CashSaleBaseTaxAndCostTestCase(TestCase):
    """
    A till line without a tax code uses the base tax code from Settings, and
    one without a cost uses the stock item's, so day-end GP isn't 100%.
    """

    def setUp(self):
        from apps.settings.models import SystemConfiguration

        TaxCode.objects.create(code=1, description="Old", rate=Decimal("14.00"))
        base = TaxCode.objects.create(
            code=5, description="Standard", rate=Decimal("15.00")
        )
        SystemConfiguration.objects.create(default_tax_code=base)
        self.user = User.objects.create_user(
            username="cashier-base-sale",
            password="testpass123",  # nosec B105 B106 - test fixture password
            is_superuser=True,
        )
        StockItem.objects.create(
            stock_code="TYRE1",
            description="Tyre",
            department=SalesDepartment.objects.create(number=1, name="Tyre"),
            quantity_on_hand=Decimal("10"),
            cost_price=Decimal("3666.00"),
            selling_price_1=Decimal("4949.10"),
        )

    def test_line_uses_base_tax_code_and_item_cost(self):
        payload = {
            "sale_date": str(date.today()),
            "lines": [
                {
                    "stock_code": "TYRE1",
                    "description": "Tyre",
                    "quantity": "1",
                    "unit_price": "4949.10",
                }
            ],
            "tenders": [{"tender_type": "CASH", "amount": "5691.47"}],
        }
        request = APIRequestFactory().post(
            "/api/v1/pos/cash-sales/", payload, format="json"
        )
        request.session = {}
        force_authenticate(request, user=self.user)
        response = CashSaleViewSet.as_view({"post": "create"})(request)

        self.assertEqual(response.status_code, 201, response.data)
        line = CashSale.objects.get(pk=response.data["id"]).lines.get()
        self.assertEqual(line.tax_code, 5)
        # 15% (base code 5), not 14% (code 1): 4949.10 x 0.15 = 742.365
        self.assertAlmostEqual(
            line.vat_amount, Decimal("742.365"), delta=Decimal("0.01")
        )
        self.assertEqual(line.cost_price, Decimal("3666.00"))
        self.assertEqual(line.line_profit, Decimal("1283.10"))
