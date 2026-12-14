from datetime import date
from decimal import Decimal
from types import SimpleNamespace
from unittest import mock

from apps.creditors.models import Creditor
from apps.debtors.models import Debtor
from apps.pos.models import Invoice, JobCard
from apps.purchase_orders.models import PurchaseOrder
from apps.settings.models import SalesDepartment, TaxCode
from apps.stock_control.models import StockItem
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIRequestFactory

from . import external_api
from .models import StockFinderConfig, StockFinderSalesOrder

SHOP = SimpleNamespace(pk=5, id=5, tenant_id=1, name="Main", schema_name="t_main")
TENANT = SimpleNamespace(id=1)

SALES_ORDER = {
    "stockfinder_order_id": "SF-1001",
    "customer_name": "Thandi Mokoena",
    "customer_phone": "0821234567",
    "vehicle_registration": "CA 123-456",
    "vehicle_make": "Toyota",
    "vehicle_model": "Corolla",
    "order_date": "2026-12-09T09:00:00Z",
    "lines": [
        {
            "stock_code": "tyre1 ",
            "description": "Tyre",
            "quantity": 4,
            "unit_price": "1000.00",
        },
        {
            "stock_code": "NOPE",
            "description": "Unknown",
            "quantity": 1,
            "unit_price": "50",
        },
    ],
}


@override_settings(
    CACHES={"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}}
)
class StockfinderTestBase(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.tax = TaxCode.objects.create(
            code=1, description="VAT", rate=Decimal("15.00")
        )
        dept = SalesDepartment.objects.create(number=1, name="Tyres")
        cls.supplier = Creditor.objects.create(
            supplier_number="900", name="Stockfinder"
        )
        cls.debtor = Debtor.objects.create(dno="5001", dname="Stockfinder Sales")
        cls.item = StockItem.objects.create(
            stock_code="TYRE1",
            description="Tyre 195/65R15",
            department=dept,
            tax_code=cls.tax,
            barcode="6001234567890",
            cost_price=Decimal("700"),
            selling_price_1=Decimal("1000"),
            selling_price_2=Decimal("950"),
            quantity_on_hand=Decimal("10"),
        )
        StockItem.objects.create(
            stock_code="OLD1", description="Old", department=dept, is_active=False
        )

    def setUp(self):
        self.config = StockFinderConfig.objects.create(
            name="SF",
            debtor_account="5001",
            supplier_number="900",
            enable_custom_pricing=True,
            custom_price_field_1="selling_price_2",
        )
        self.key = external_api.issue_connection_key(self.config, SHOP)
        shops = mock.patch("tenancy.models.Shop.objects.filter")
        self.shop_filter = shops.start()
        self.shop_filter.return_value.first.return_value = SHOP
        self.addCleanup(shops.stop)
        self.factory = APIRequestFactory()

    def call(
        self, view, method="get", path="/", data=None, key=None, tenant=TENANT, **kwargs
    ):
        request = getattr(self.factory, method)(
            path,
            data,
            format="json" if method == "post" else None,
            HTTP_AUTHORIZATION=f"Bearer {key or self.key}",
        )
        request.tenant = tenant
        request.shop = SHOP
        return view.as_view()(request, **kwargs)


class ConnectionKeyTests(StockfinderTestBase):
    def test_valid_key_connects_and_records_contact(self):
        resp = self.call(external_api.PingView)
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertEqual(resp.data["shop"], "Main")
        self.config.refresh_from_db()
        self.assertIsNotNone(self.config.last_inbound_at)
        self.assertNotIn(self.key, self.config.connection_key_hash)

    def test_rejects_wrong_revoked_and_other_tenant_keys(self):
        self.assertEqual(
            self.call(external_api.PingView, key=self.key + "x").status_code, 401
        )
        self.assertEqual(
            self.call(external_api.PingView, tenant=SimpleNamespace(id=2)).status_code,
            401,
        )
        external_api.revoke_connection_key(self.config)
        self.assertEqual(self.call(external_api.PingView).status_code, 401)

    def test_new_key_replaces_old(self):
        old = self.key
        external_api.issue_connection_key(self.config, SHOP)
        self.assertEqual(self.call(external_api.PingView, key=old).status_code, 401)


class StockLoadTests(StockfinderTestBase):
    def test_stock_load_lists_active_items_with_prices(self):
        resp = self.call(external_api.StockView)
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.data["count"], 1)
        row = resp.data["results"][0]
        self.assertEqual(row["stock_code"], "TYRE1")
        self.assertEqual(row["cost_price"], "700.00")
        self.assertEqual(row["retail_price"], "1000.00")
        self.assertEqual(row["custom_prices"], {"selling_price_2": "950.00"})

    def test_query_specific_codes_with_barcode_fallback(self):
        resp = self.call(
            external_api.StockQueryView,
            "post",
            data={"codes": ["tyre1", "6001234567890", "MISSING"]},
        )
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(
            [r["stock_code"] for r in resp.data["results"]], ["TYRE1", "TYRE1"]
        )
        self.assertEqual(resp.data["not_found"], ["MISSING"])


class SalesOrderTests(StockfinderTestBase):
    def post_order(self, data=SALES_ORDER):
        return self.call(external_api.SalesOrderView, "post", data=data)

    def test_order_creates_priced_job_card_and_is_idempotent(self):
        resp = self.post_order()
        self.assertEqual(resp.status_code, 201, resp.data)
        self.assertIsNone(resp.data["action_error"])
        self.assertEqual(resp.data["unmatched_stock_codes"], ["NOPE"])

        job = JobCard.objects.get(job_number=resp.data["job_card_number"])
        self.assertEqual(job.registration_number, "CA 123-456")
        self.assertEqual(job.lines.count(), 2)
        tyre = job.lines.get(stock_code="TYRE1")
        self.assertEqual(tyre.vat_amount, Decimal("600.00"))  # 4 x 1000 x 15%
        self.assertEqual(job.subtotal, Decimal("4050.00"))

        again = self.post_order()
        self.assertEqual(again.status_code, 200)
        self.assertTrue(again.data["duplicate"])
        self.assertEqual(JobCard.objects.count(), 1)

    def test_invoice_action_invoices_to_configured_debtor(self):
        self.config.sales_order_action = "invoice"
        self.config.save()
        resp = self.post_order()
        self.assertIsNone(resp.data["action_error"], resp.data)
        invoice = Invoice.objects.get(invoice_number=resp.data["invoice_number"])
        self.assertEqual(invoice.debtor, self.debtor)
        order = StockFinderSalesOrder.objects.get()
        self.assertEqual(order.status, "completed")

    def test_missing_debtor_keeps_job_card_and_reports_why(self):
        self.config.sales_order_action = "invoice"
        self.config.debtor_account = ""
        self.config.save()
        resp = self.post_order()
        self.assertIn("debtor account", resp.data["action_error"])
        self.assertIsNotNone(resp.data["job_card_number"])
        self.assertFalse(Invoice.objects.exists())

    def test_bad_quantity_is_rejected_cleanly(self):
        bad = {**SALES_ORDER, "lines": [{"stock_code": "TYRE1", "quantity": "lots"}]}
        resp = self.post_order(bad)
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(resp.data["error"]["code"], "VALIDATION_ERROR")
        self.assertIn("field_errors", resp.data["error"])


class PurchaseOrderTests(StockfinderTestBase):
    PO = {
        "stockfinder_po_id": "PO-77",
        "supplier_name": "Stockfinder",
        "order_date": "2026-12-09T09:00:00Z",
        "expected_date": "2026-12-12",
        "lines": [{"stock_code": "TYRE1", "quantity": 8, "unit_cost": "650"}],
    }

    def test_creates_purchase_order_and_books_stock_on_order(self):
        resp = self.call(external_api.PurchaseOrderView, "post", data=self.PO)
        self.assertEqual(resp.status_code, 201, resp.data)
        self.assertIsNone(resp.data["action_error"])
        po = PurchaseOrder.objects.get(order_number=resp.data["purchase_order_number"])
        self.assertEqual(po.supplier, self.supplier)
        self.assertEqual(po.delivery_date, date(2026, 12, 12))
        self.assertEqual(po.total_value_exclusive, Decimal("5200.00"))
        self.item.refresh_from_db()
        self.assertEqual(self.item.quantity_on_order, Decimal("8"))

    def test_unmatched_codes_record_order_but_not_po(self):
        data = {
            **self.PO,
            "stockfinder_po_id": "PO-78",
            "lines": [{"stock_code": "NOPE", "quantity": 1, "unit_cost": "1"}],
        }
        resp = self.call(external_api.PurchaseOrderView, "post", data=data)
        self.assertEqual(resp.status_code, 201)
        self.assertIn("NOPE", resp.data["action_error"])
        self.assertFalse(PurchaseOrder.objects.exists())


class DocumentRetrievalTests(StockfinderTestBase):
    def test_by_date_range_and_by_number(self):
        number = self.call(external_api.SalesOrderView, "post", data=SALES_ORDER).data[
            "job_card_number"
        ]
        today = timezone.localdate().isoformat()

        resp = self.call(
            external_api.DocumentsView,
            path=f"/?from={today}&to={today}",
            doc_type="sales_order",
        )
        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertEqual(resp.data["count"], 1)
        self.assertEqual(len(resp.data["results"][0]["lines"]), 2)

        resp = self.call(
            external_api.DocumentsView,
            path=f"/?number={number}",
            doc_type="sales_order",
        )
        self.assertEqual(resp.data["results"][0]["job_number"], number)

    def test_requires_valid_range_and_type(self):
        self.assertEqual(
            self.call(external_api.DocumentsView, doc_type="invoice").status_code, 400
        )
        self.assertEqual(
            self.call(
                external_api.DocumentsView,
                path="/?from=2025-01-01&to=2026-12-01",
                doc_type="invoice",
            ).status_code,
            400,
        )
        self.assertEqual(
            self.call(external_api.DocumentsView, doc_type="receipts").status_code, 404
        )
