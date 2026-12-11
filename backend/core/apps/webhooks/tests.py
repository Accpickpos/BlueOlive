import json
import socket
from decimal import Decimal
from types import SimpleNamespace
from unittest import mock

from apps.settings.models import SalesDepartment
from apps.stock_control.models import StockItem
from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from rest_framework.test import APIClient
from tenancy.tenant_context import clear_current, set_current_shop, set_current_tenant

from . import events, services
from .models import WebhookDelivery, WebhookEndpoint
from .security import UnsafeWebhookURL, validate_endpoint_url
from .tasks import deliver_webhook

PUBLIC_IP = "93.184.216.34"


def _addrinfo(ip):
    family = socket.AF_INET6 if ":" in ip else socket.AF_INET
    return [(family, socket.SOCK_STREAM, 6, "", (ip, 443))]


def _resolves_to(ip):
    return mock.patch(
        "apps.webhooks.security.socket.getaddrinfo", return_value=_addrinfo(ip)
    )


def _response(status_code, text="ok"):
    return SimpleNamespace(status_code=status_code, text=text)


class SigningTests(TestCase):
    def test_signature_header_verifies_with_secret(self):
        body = b'{"a":1}'
        header = services.signature_header("whsec_x", body, timestamp=1700000000)
        parts = dict(p.split("=", 1) for p in header.split(","))
        self.assertEqual(parts["t"], "1700000000")
        self.assertEqual(
            parts["v1"], services.compute_signature("whsec_x", 1700000000, body)
        )
        self.assertNotEqual(
            parts["v1"], services.compute_signature("other", 1700000000, body)
        )


@override_settings(WEBHOOKS_ALLOW_HTTP=False, WEBHOOKS_ALLOW_PRIVATE_HOSTS=False)
class URLSafetyTests(TestCase):
    def test_public_https_url_allowed(self):
        with _resolves_to(PUBLIC_IP):
            validate_endpoint_url("https://hooks.example.com/in")

    def test_rejects_http(self):
        with self.assertRaises(UnsafeWebhookURL):
            validate_endpoint_url("http://hooks.example.com/in")

    def test_rejects_credentials_in_url(self):
        with self.assertRaises(UnsafeWebhookURL):
            validate_endpoint_url("https://user:pw@hooks.example.com/in")

    def test_rejects_internal_addresses(self):
        for ip in ["127.0.0.1", "10.0.0.5", "192.168.1.1", "169.254.169.254", "::1"]:
            with self.subTest(ip=ip), _resolves_to(ip):
                with self.assertRaises(UnsafeWebhookURL):
                    validate_endpoint_url("https://sneaky.example.com/")

    def test_private_hosts_allowed_when_setting_on(self):
        with override_settings(WEBHOOKS_ALLOW_PRIVATE_HOSTS=True):
            validate_endpoint_url("https://localhost:8443/hook")


class StockItemEventTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.department = SalesDepartment.objects.create(number=1, name="Tyres")

    def setUp(self):
        self.tenant = SimpleNamespace(id=7, db_alias="default", name="t")
        set_current_tenant(self.tenant)
        set_current_shop("main")
        self.addCleanup(clear_current)
        self.endpoint = WebhookEndpoint.objects.create(
            name="Store", url="https://hooks.example.com/in", events=["*"]
        )
        delay = mock.patch("apps.webhooks.tasks.deliver_webhook.delay")
        self.delay = delay.start()
        self.addCleanup(delay.stop)

    def _create_item(self, **kwargs):
        defaults = dict(
            stock_code="TYRE1",
            description="Tyre 195/65R15",
            department=self.department,
            selling_price_1=Decimal("900"),
            quantity_on_hand=Decimal("10"),
        )
        defaults.update(kwargs)
        with self.captureOnCommitCallbacks(execute=True):
            return StockItem.objects.create(**defaults)

    def test_create_update_delete_each_send_one_event(self):
        item = self._create_item()
        with self.captureOnCommitCallbacks(execute=True):
            item.quantity_on_hand = Decimal("8")
            item.save()
        with self.captureOnCommitCallbacks(execute=True):
            item.delete()

        types = list(
            WebhookDelivery.objects.order_by("id").values_list("event_type", flat=True)
        )
        self.assertEqual(
            types,
            [
                events.STOCK_ITEM_CREATED,
                events.STOCK_ITEM_UPDATED,
                events.STOCK_ITEM_DELETED,
            ],
        )
        update = WebhookDelivery.objects.get(event_type=events.STOCK_ITEM_UPDATED)
        self.assertEqual(update.payload["data"]["changed_fields"], ["quantity_on_hand"])
        self.assertEqual(update.payload["data"]["quantity_on_hand"], "8")
        self.assertEqual(self.delay.call_count, 3)
        self.delay.assert_any_call(7, "main", update.pk)

    def test_quantity_change_via_fresh_load_is_detected(self):
        self._create_item()
        WebhookDelivery.objects.all().delete()
        with self.captureOnCommitCallbacks(execute=True):
            loaded = StockItem.objects.get(pk="TYRE1")
            loaded.quantity_on_hand = loaded.quantity_on_hand - 1
            loaded.save(update_fields=["quantity_on_hand"])
        delivery = WebhookDelivery.objects.get()
        self.assertEqual(delivery.payload["data"]["quantity_on_hand"], "9.0000")

    def test_untracked_field_change_sends_nothing(self):
        item = self._create_item()
        WebhookDelivery.objects.all().delete()
        with self.captureOnCommitCallbacks(execute=True):
            item.cost_price = Decimal("500")
            item.save()
        self.assertFalse(WebhookDelivery.objects.exists())

    def test_same_value_resave_sends_nothing(self):
        item = self._create_item()
        WebhookDelivery.objects.all().delete()
        with self.captureOnCommitCallbacks(execute=True):
            item.quantity_on_hand = Decimal("10.0000")  # same value, new scale
            item.save()
        self.assertFalse(WebhookDelivery.objects.exists())

    def test_only_active_subscribed_endpoints_receive(self):
        self.endpoint.events = [events.STOCK_ITEM_DELETED]
        self.endpoint.save()
        WebhookEndpoint.objects.create(
            name="Off", url="https://x.example.com", events=["*"], is_active=False
        )
        self._create_item()
        self.assertFalse(WebhookDelivery.objects.exists())

    def test_change_outside_shop_session_is_recorded_as_failed(self):
        clear_current()
        self._create_item()
        delivery = WebhookDelivery.objects.get()
        self.assertEqual(delivery.status, WebhookDelivery.STATUS_FAILED)
        self.assertIn("outside a shop session", delivery.last_error)
        self.delay.assert_not_called()

    def test_dispatch_error_never_breaks_the_save(self):
        with mock.patch(
            "apps.webhooks.services.dispatch_event", side_effect=RuntimeError("boom")
        ):
            item = self._create_item()
        self.assertTrue(StockItem.objects.filter(pk=item.pk).exists())


@override_settings(WEBHOOKS_ALLOW_PRIVATE_HOSTS=False)
class DeliveryTests(TestCase):
    def setUp(self):
        self.endpoint = WebhookEndpoint.objects.create(
            name="Store", url="https://hooks.example.com/in", events=["*"]
        )
        self.delivery = WebhookDelivery.objects.create(
            endpoint=self.endpoint,
            event_type=events.STOCK_ITEM_UPDATED,
            payload=services.build_envelope(events.STOCK_ITEM_UPDATED, {"x": 1}),
        )
        resolve = _resolves_to(PUBLIC_IP)
        resolve.start()
        self.addCleanup(resolve.stop)

    def test_success_marks_delivered_with_valid_signature(self):
        with mock.patch.object(services, "_post", return_value=_response(200)) as post:
            self.assertTrue(services.attempt_delivery(self.delivery))

        url, body, headers = post.call_args.args
        self.assertEqual(json.loads(body)["type"], events.STOCK_ITEM_UPDATED)
        ts, sig = [
            p.split("=", 1)[1] for p in headers["X-BlueOlive-Signature"].split(",")
        ]
        self.assertEqual(
            sig, services.compute_signature(self.endpoint.secret, ts, body)
        )
        self.assertEqual(
            headers["X-BlueOlive-Delivery"], str(self.delivery.delivery_id)
        )

        self.delivery.refresh_from_db()
        self.assertEqual(self.delivery.status, WebhookDelivery.STATUS_SUCCESS)
        self.endpoint.refresh_from_db()
        self.assertIsNotNone(self.endpoint.last_success_at)

    def test_url_now_resolving_internally_is_not_called(self):
        with _resolves_to("10.1.2.3"), mock.patch.object(services, "_post") as post:
            self.assertFalse(services.attempt_delivery(self.delivery))
        post.assert_not_called()
        self.assertIn("private", self.delivery.last_error)

    def test_task_retries_then_fails_and_counts_against_endpoint(self):
        fake_shop = SimpleNamespace(schema_name="main")
        fake_tenant = SimpleNamespace(
            id=7,
            shops=SimpleNamespace(
                filter=lambda **kw: SimpleNamespace(first=lambda: fake_shop)
            ),
        )
        with mock.patch(
            "tenancy.models.Tenant.objects.get", return_value=fake_tenant
        ), mock.patch("tenancy.utils.register_tenant_connection"), mock.patch.object(
            services, "_post", return_value=_response(503, "down")
        ):
            deliver_webhook.apply(args=(7, "main", self.delivery.pk))

        self.delivery.refresh_from_db()
        self.assertEqual(self.delivery.status, WebhookDelivery.STATUS_FAILED)
        self.assertEqual(self.delivery.attempts, len(services.RETRY_COUNTDOWNS) + 1)
        self.assertEqual(self.delivery.response_status, 503)
        self.endpoint.refresh_from_db()
        self.assertEqual(self.endpoint.consecutive_failures, 1)

    def test_endpoint_auto_disables_after_repeated_failures(self):
        WebhookEndpoint.objects.filter(pk=self.endpoint.pk).update(
            consecutive_failures=WebhookEndpoint.AUTO_DISABLE_AFTER - 1
        )
        services.mark_failed(self.delivery)
        self.endpoint.refresh_from_db()
        self.assertFalse(self.endpoint.is_active)
        self.assertIn("automatically", self.endpoint.disabled_reason)


@override_settings(
    WEBHOOKS_ALLOW_PRIVATE_HOSTS=False,
    # DRF throttling reads the cache; keep it off Redis in tests.
    CACHES={"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}},
)
class EndpointAPITests(TestCase):
    base = "/api/v1/webhooks/endpoints/"

    def setUp(self):
        user = get_user_model().objects.create_user(
            username="wh-admin",
            password="testpass123",  # nosec B105 B106 - test fixture password
            is_superuser=True,
            role="ADMIN",
        )
        self.client = APIClient()
        self.client.force_authenticate(user=user)
        resolve = _resolves_to(PUBLIC_IP)
        resolve.start()
        self.addCleanup(resolve.stop)

    def _create(self, **overrides):
        body = {
            "name": "Online store",
            "url": "https://hooks.example.com/in",
            "events": [events.STOCK_ITEM_UPDATED],
        }
        body.update(overrides)
        return self.client.post(self.base, body, format="json")

    def test_secret_shown_on_create_only(self):
        resp = self._create()
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertTrue(resp.data["secret"].startswith("whsec_"))
        listing = self.client.get(self.base)
        self.assertNotIn("secret", json.dumps(listing.json()))

    def test_rejects_unknown_event_and_internal_url(self):
        self.assertEqual(self._create(events=["nope"]).status_code, 400)
        with _resolves_to("127.0.0.1"):
            self.assertEqual(self._create().status_code, 400)

    def test_send_test_and_rotate_secret(self):
        endpoint_id = self._create().data["id"]
        with mock.patch.object(services, "_post", return_value=_response(200)):
            resp = self.client.post(f"{self.base}{endpoint_id}/test/")
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(resp.data["status"], WebhookDelivery.STATUS_SUCCESS)
        self.assertEqual(resp.data["event_type"], events.WEBHOOK_PING)

        old = WebhookEndpoint.objects.get(pk=endpoint_id).secret
        resp = self.client.post(f"{self.base}{endpoint_id}/rotate-secret/")
        self.assertNotEqual(resp.data["secret"], old)

    def test_resend_failed_delivery(self):
        endpoint_id = self._create().data["id"]
        with mock.patch.object(services, "_post", return_value=_response(500)):
            failed = self.client.post(f"{self.base}{endpoint_id}/test/").data
        self.assertEqual(failed["status"], WebhookDelivery.STATUS_FAILED)
        with mock.patch.object(services, "_post", return_value=_response(200)):
            resp = self.client.post(
                f"/api/v1/webhooks/deliveries/{failed['id']}/resend/"
            )
        self.assertEqual(resp.data["status"], WebhookDelivery.STATUS_SUCCESS)
        self.assertEqual(resp.data["payload"]["id"], failed["payload"]["id"])
