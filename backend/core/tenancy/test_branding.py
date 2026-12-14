"""Tests for tenancy.branding: tenant theme/nav settings and shop logo upload."""

import io
import shutil
import tempfile
from types import SimpleNamespace

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from PIL import Image
from rest_framework.test import APIRequestFactory, force_authenticate

from tenancy.branding import shop_logo, tenant_branding
from tenancy.models import Shop, Tenant
from tenancy.signals import setup_inline
from tenancy.tenant_context import clear_current_tenant, set_current_tenant

MEDIA = tempfile.mkdtemp(prefix="bo-branding-test-")


def _image_bytes(fmt="PNG", size=(1200, 600), color=(10, 120, 200, 255)):
    buf = io.BytesIO()
    mode = "RGBA" if fmt == "PNG" else "RGB"
    Image.new(mode, size, color[: len(mode)]).save(buf, format=fmt)
    return buf.getvalue()


def _user(tenant, role="ADMIN"):
    return SimpleNamespace(
        pk=1,
        id=1,
        role=role,
        tenant_id=tenant.id,
        is_superuser=False,
        is_authenticated=True,
        is_active=True,
    )


@override_settings(MEDIA_ROOT=MEDIA)
class BrandingTestBase(TestCase):
    databases = {"default"}

    @classmethod
    def tearDownClass(cls):
        super().tearDownClass()
        shutil.rmtree(MEDIA, ignore_errors=True)

    def setUp(self):
        with setup_inline():
            self.tenant = Tenant.objects.create(
                name="Brand Co",
                slug="brand-co",
                subdomain="brandco",
                db_name="brand_co_db",
            )
            self.other_tenant = Tenant.objects.create(
                name="Other Co",
                slug="other-co",
                subdomain="otherco",
                db_name="other_co_db",
            )
            self.shop = Shop.objects.create(
                tenant=self.tenant, name="Main Street", schema_name="brand_main"
            )
            self.foreign_shop = Shop.objects.create(
                tenant=self.other_tenant, name="Elsewhere", schema_name="other_main"
            )
        set_current_tenant(self.tenant)
        self.factory = APIRequestFactory()

    def tearDown(self):
        clear_current_tenant()


class TenantBrandingTest(BrandingTestBase):
    def _call(self, method, role="ADMIN", data=None):
        request = getattr(self.factory, method)(
            "/api/v1/tenants/branding/", data, format="json"
        )
        force_authenticate(request, user=_user(self.tenant, role))
        return tenant_branding(request)

    def test_get_returns_defaults(self):
        response = self._call("get", role="CASHIER")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["default_theme"], "light")
        self.assertEqual(response.data["hidden_nav_items"], [])
        self.assertEqual(response.data["company_name"], "Brand Co")

    def test_admin_can_update(self):
        response = self._call(
            "patch",
            data={
                "default_theme": "dark",
                "hidden_nav_items": ["/dashboard/gas", "/dashboard/gas"],
            },
        )
        self.assertEqual(response.status_code, 200)
        self.tenant.refresh_from_db()
        self.assertEqual(self.tenant.default_theme, "dark")
        self.assertEqual(self.tenant.hidden_nav_items, ["/dashboard/gas"])

    def test_non_admin_cannot_update(self):
        response = self._call("patch", role="MANAGER", data={"default_theme": "dark"})
        self.assertEqual(response.status_code, 403)
        self.tenant.refresh_from_db()
        self.assertEqual(self.tenant.default_theme, "light")

    def test_rejects_bad_values(self):
        for data in (
            {"default_theme": "neon"},
            {"hidden_nav_items": "/dashboard/gas"},
            {"hidden_nav_items": ["javascript:alert(1)"]},
            {"hidden_nav_items": ["/dashboard/" + "x" * 5] * 101},
        ):
            with self.subTest(data=data):
                self.assertEqual(self._call("patch", data=data).status_code, 400)

    def test_user_of_another_tenant_is_rejected(self):
        request = self.factory.get("/api/v1/tenants/branding/")
        force_authenticate(request, user=_user(self.other_tenant))
        self.assertEqual(tenant_branding(request).status_code, 403)


class ShopLogoTest(BrandingTestBase):
    def _upload(self, content, name="logo.png", role="ADMIN", shop_id=None):
        request = self.factory.post(
            "/logo/",
            {"logo": SimpleUploadedFile(name, content)},
            format="multipart",
        )
        force_authenticate(request, user=_user(self.tenant, role))
        return shop_logo(request, shop_id=shop_id or self.shop.id)

    def _get(self, role="CASHIER", shop_id=None):
        request = self.factory.get("/logo/")
        force_authenticate(request, user=_user(self.tenant, role))
        return shop_logo(request, shop_id=shop_id or self.shop.id)

    def test_upload_is_reencoded_and_downscaled(self):
        response = self._upload(_image_bytes("JPEG"), name="logo.jpg")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertTrue(response.data["has_logo"])
        self.assertTrue(response.data["logo_version"])

        self.shop.refresh_from_db()
        self.assertTrue(
            self.shop.logo.name.startswith(f"shop_logos/tenant_{self.tenant.id}/")
        )
        with self.shop.logo.open("rb") as f, Image.open(f) as img:
            self.assertEqual(img.format, "PNG")
            self.assertLessEqual(max(img.size), 512)

        served = self._get()
        self.assertEqual(served.status_code, 200)
        self.assertEqual(served["Content-Type"], "image/png")
        self.assertEqual(served["X-Content-Type-Options"], "nosniff")
        served.close()

    def test_replacing_deletes_previous_file(self):
        self._upload(_image_bytes())
        self.shop.refresh_from_db()
        first = self.shop.logo.name
        self._upload(_image_bytes(color=(200, 0, 0, 255)))
        self.shop.refresh_from_db()
        self.assertNotEqual(self.shop.logo.name, first)
        self.assertFalse(self.shop.logo.storage.exists(first))

    def test_delete_removes_logo(self):
        self._upload(_image_bytes())
        self.shop.refresh_from_db()
        name = self.shop.logo.name
        request = self.factory.delete("/logo/")
        force_authenticate(request, user=_user(self.tenant))
        response = shop_logo(request, shop_id=self.shop.id)
        self.assertEqual(response.status_code, 200)
        self.assertFalse(response.data["has_logo"])
        self.assertFalse(self.shop.logo.storage.exists(name))
        self.assertEqual(self._get().status_code, 404)

    def test_rejects_non_images_and_svg(self):
        svg = b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
        for content, name in ((b"not an image", "x.png"), (svg, "x.svg")):
            with self.subTest(name=name):
                response = self._upload(content, name=name)
                self.assertEqual(response.status_code, 400)

    def test_rejects_oversized_file(self):
        big = b"\x89PNG" + b"0" * (2 * 1024 * 1024 + 1)
        self.assertEqual(self._upload(big).status_code, 400)

    def test_only_admin_can_upload(self):
        for role in ("MANAGER", "CASHIER", "ACCOUNTANT"):
            with self.subTest(role=role):
                self.assertEqual(
                    self._upload(_image_bytes(), role=role).status_code, 403
                )

    def test_cannot_touch_other_tenants_shop(self):
        response = self._upload(_image_bytes(), shop_id=self.foreign_shop.id)
        self.assertEqual(response.status_code, 404)
        self.assertEqual(self._get(shop_id=self.foreign_shop.id).status_code, 404)
        self.foreign_shop.refresh_from_db()
        self.assertFalse(self.foreign_shop.logo)
