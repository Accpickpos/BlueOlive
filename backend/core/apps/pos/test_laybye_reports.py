"""
Tests for the laybye enquiry/report endpoints, Modify Laybye, and the POS
dashboard summary endpoint.
"""

from datetime import date, time, timedelta
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase
from rest_framework.test import APIRequestFactory, force_authenticate

from .models import CashSale, Laybye, LaybyeLine, LaybyePayment
from .views import LaybyeViewSet, POSSummaryViewSet

User = get_user_model()


class LaybyeReportsTestCase(TestCase):
    def setUp(self):
        # DRF throttles are cache-backed; earlier tests in the suite can use
        # up the quota and turn these requests into 429s.
        cache.clear()
        self.user = User.objects.create_user(
            username="laybye-reports",
            password="testpass123",  # nosec B105 B106 - test fixture password
            is_superuser=True,
        )
        self.factory = APIRequestFactory()
        today = date.today()
        self.active = Laybye.objects.create(
            laybye_number="LB-A",
            customer_name="Alice",
            laybye_date=today,
            expiry_date=today + timedelta(days=90),
            total_amount=Decimal("1000.00"),
            deposit_amount=Decimal("200.00"),
            amount_paid=Decimal("500.00"),
            balance_due=Decimal("500.00"),
        )
        LaybyePayment.objects.create(
            laybye=self.active, payment_date=today, amount=Decimal("300.00")
        )
        for code, qty in (("SKU1", "2"), ("SKU1", "1"), ("SKU2", "4")):
            LaybyeLine.objects.create(
                laybye=self.active,
                stock_code=code,
                description=code,
                quantity=Decimal(qty),
                unit_price=Decimal("10"),
                cost_price=Decimal("5"),
                line_total=Decimal("10") * Decimal(qty),
                transaction_date=today,
                transaction_time=time(9, 0),
                transaction_type="SP",
            )
        self.cancelled = Laybye.objects.create(
            laybye_number="LB-C",
            customer_name="Bob",
            laybye_date=today,
            expiry_date=today + timedelta(days=90),
            total_amount=Decimal("400.00"),
            deposit_amount=Decimal("100.00"),
            amount_paid=Decimal("100.00"),
            balance_due=Decimal("300.00"),
            status="CANCELLED",
            refund_amount=Decimal("90.00"),
        )
        # Lines on a cancelled laybye are back in stock — must not count.
        LaybyeLine.objects.create(
            laybye=self.cancelled,
            stock_code="SKU1",
            quantity=Decimal("9"),
            unit_price=Decimal("10"),
            transaction_date=today,
            transaction_time=time(9, 0),
            transaction_type="SP",
        )

    def _get(self, action, params=None):
        request = self.factory.get("/api/v1/pos/laybyes/", params or {})
        request.session = {}
        force_authenticate(request, user=self.user)
        return LaybyeViewSet.as_view({"get": action})(request)

    def test_stock_on_laybye_groups_active_sale_lines_only(self):
        response = self._get("stock_on_laybye")
        self.assertEqual(response.status_code, 200, response.data)
        by_code = {r["stock_code"]: r for r in response.data["results"]}
        self.assertEqual(by_code["SKU1"]["quantity"], Decimal("3"))
        self.assertEqual(by_code["SKU2"]["quantity"], Decimal("4"))
        self.assertEqual(response.data["totals"]["quantity"], Decimal("7"))

    def test_transactions_lists_deposits_payments_and_refunds(self):
        response = self._get("transactions")
        self.assertEqual(response.status_code, 200, response.data)
        totals = response.data["totals"]
        self.assertEqual(totals["deposits"], Decimal("300.00"))
        self.assertEqual(totals["payments"], Decimal("300.00"))
        self.assertEqual(totals["refunds"], Decimal("90.00"))
        self.assertEqual(totals["net"], Decimal("510.00"))

    def test_modify_updates_header_but_not_totals(self):
        # Line signals recalculate total_amount from the fixture lines, so
        # snapshot the stored value rather than the create() argument.
        self.active.refresh_from_db()
        total_before = self.active.total_amount
        request = self.factory.patch(
            f"/api/v1/pos/laybyes/{self.active.id}/",
            {"customer_name": "Alice Smith", "total_amount": "1.00"},
            format="json",
        )
        request.session = {}
        force_authenticate(request, user=self.user)
        response = LaybyeViewSet.as_view({"patch": "partial_update"})(
            request, pk=self.active.id
        )
        self.assertEqual(response.status_code, 200, response.data)
        self.active.refresh_from_db()
        self.assertEqual(self.active.customer_name, "Alice Smith")
        self.assertEqual(self.active.total_amount, total_before)

    def test_modify_rejected_for_cancelled_laybye(self):
        request = self.factory.patch(
            f"/api/v1/pos/laybyes/{self.cancelled.id}/",
            {"customer_name": "X"},
            format="json",
        )
        request.session = {}
        force_authenticate(request, user=self.user)
        response = LaybyeViewSet.as_view({"patch": "partial_update"})(
            request, pk=self.cancelled.id
        )
        self.assertEqual(response.status_code, 400)


class POSSummaryTestCase(TestCase):
    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user(
            username="pos-summary",
            password="testpass123",  # nosec B105 B106 - test fixture password
            is_superuser=True,
        )

    def test_counts_todays_cash_sales(self):
        CashSale.objects.create(
            sale_number="CS-1", sale_date=date.today(), total_amount=Decimal("114.00")
        )
        request = APIRequestFactory().get("/api/v1/pos/summary/")
        request.session = {}
        force_authenticate(request, user=self.user)
        response = POSSummaryViewSet.as_view({"get": "list"})(request)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["cash_sale_count"], 1)
        self.assertEqual(response.data["cash_sale_total"], Decimal("114.00"))
        self.assertEqual(response.data["invoice_count"], 0)
