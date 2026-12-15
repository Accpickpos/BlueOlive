"""
Negative security tests for four access-control fixes:

1. ShopUserViewSet - role / shop_ids escalation on create AND update.
2. Stock & creditors CSV imports - IsAdmin + per-shop access check.
3. TenantJWTAuthentication - no substring-based CSRF exemptions (/shops).
4. Tenant + platform-owner auth - the csrftoken cookie alone is not a token.

DB-free (SimpleTestCase): the code under test is driven through the real
DRF views / auth classes with mocked users and model lookups, so these run
without the tenant-database plumbing.
"""

from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import SimpleTestCase
from rest_framework.exceptions import AuthenticationFailed, PermissionDenied
from rest_framework.test import APIRequestFactory, force_authenticate
from rest_framework_simplejwt.tokens import AccessToken

CSRF = "a" * 32


def _user(role, accessible=(), superuser=False, pk=1):
    return SimpleNamespace(
        pk=pk,
        id=pk,
        role=role,
        tenant_id=1,
        is_superuser=superuser,
        is_authenticated=True,
        is_active=True,
        can_access_shop=lambda shop_id: shop_id in accessible,
    )


# ---------------------------------------------------------------------------
# 1. User management: role / shop_ids escalation
# ---------------------------------------------------------------------------


class ShopUserAssignmentTest(SimpleTestCase):
    def _viewset(self, actor, target=None):
        from shop_users.views import ShopUserViewSet

        view = ShopUserViewSet()
        view.request = SimpleNamespace(user=actor)
        view.format_kwarg = None
        if target is not None:
            view.get_object = lambda: target
        return view

    def _serializer(self, data):
        s = MagicMock()
        s.validated_data = data
        return s

    def test_manager_cannot_patch_own_cashier_to_admin(self):
        manager = _user("MANAGER", accessible={10}, pk=5)
        manager.can_edit_user = lambda other: True  # target was created by them
        view = self._viewset(manager, target=SimpleNamespace(created_by_id=5))
        payload = {"role": "ADMIN", "password": "known"}  # nosec B105
        serializer = self._serializer(payload)

        with self.assertRaises(PermissionDenied):
            view.perform_update(serializer)
        serializer.save.assert_not_called()

    def test_manager_cannot_patch_to_accountant(self):
        manager = _user("MANAGER", pk=5)
        manager.can_edit_user = lambda other: True
        view = self._viewset(manager, target=SimpleNamespace(created_by_id=5))
        serializer = self._serializer({"role": "ACCOUNTANT"})
        with self.assertRaises(PermissionDenied):
            view.perform_update(serializer)

    def test_manager_cannot_grant_shops_outside_own(self):
        manager = _user("MANAGER", accessible={10}, pk=5)
        manager.can_edit_user = lambda other: True
        view = self._viewset(manager, target=SimpleNamespace(created_by_id=5))
        serializer = self._serializer({"shop_ids": [10, 11]})
        with self.assertRaises(PermissionDenied):
            view.perform_update(serializer)
        serializer.save.assert_not_called()

    def test_cashier_cannot_create_user_with_other_shops(self):
        cashier = _user("CASHIER", accessible={10})
        view = self._viewset(cashier)
        serializer = self._serializer({"role": "CASHIER", "shop_ids": [10, 11, 12]})
        with self.assertRaises(PermissionDenied):
            view.perform_create(serializer)
        serializer.save.assert_not_called()

    def test_cashier_cannot_create_user_with_other_shops_without_role(self):
        cashier = _user("CASHIER", accessible={10})
        view = self._viewset(cashier)
        serializer = self._serializer({"shop_ids": [11]})
        with self.assertRaises(PermissionDenied):
            view.perform_create(serializer)

    def test_cashier_cannot_create_manager(self):
        view = self._viewset(_user("CASHIER", accessible={10}))
        serializer = self._serializer({"role": "MANAGER"})
        with self.assertRaises(PermissionDenied):
            view.perform_create(serializer)

    # --- positive controls: legitimate use keeps working ---

    def test_manager_can_create_cashier_in_own_shop(self):
        manager = _user("MANAGER", accessible={10}, pk=5)
        view = self._viewset(manager)
        serializer = self._serializer({"role": "CASHIER", "shop_ids": [10]})
        view.perform_create(serializer)
        serializer.save.assert_called_once_with(created_by=manager)

    def test_manager_can_edit_unrelated_fields(self):
        manager = _user("MANAGER", accessible={10}, pk=5)
        manager.can_edit_user = lambda other: True
        view = self._viewset(manager, target=SimpleNamespace(created_by_id=5))
        serializer = self._serializer({"first_name": "New"})
        view.perform_update(serializer)
        serializer.save.assert_called_once()

    def test_admin_can_promote_and_assign_tenant_shops(self):
        admin = _user("ADMIN", accessible={10, 11})
        admin.can_edit_user = lambda other: True
        view = self._viewset(admin, target=SimpleNamespace(created_by_id=None))
        serializer = self._serializer({"role": "ADMIN", "shop_ids": [10, 11]})
        view.perform_update(serializer)
        serializer.save.assert_called_once()

    def test_is_staff_is_read_only(self):
        from shop_users.serializers import ShopUserSerializer

        self.assertTrue(ShopUserSerializer().fields["is_staff"].read_only)


# ---------------------------------------------------------------------------
# 2. CSV imports: IsAdmin + per-shop access
# ---------------------------------------------------------------------------


def _csv_upload():
    return SimpleUploadedFile(
        "smast.csv", b"CODE,DESC\nX1,Thing\n", content_type="text/csv"
    )


class StockImportAccessTest(SimpleTestCase):
    def _post(self, user, **extra):
        from apps.stock_control.import_smast_csv import import_csv

        data = {
            "file": _csv_upload(),
            "shop_id": "11",
            "mappings": '{"CODE": "stock_code"}',
            **extra,
        }
        request = APIRequestFactory().post(
            "/api/v1/stock/import/execute/", data, format="multipart"
        )
        force_authenticate(request, user=user)
        return import_csv(request)

    def test_cashier_is_rejected(self):
        response = self._post(_user("CASHIER", accessible={10, 11}))
        self.assertEqual(response.status_code, 403)

    def test_manager_is_rejected(self):
        response = self._post(_user("MANAGER", accessible={11}))
        self.assertEqual(response.status_code, 403)

    def test_admin_without_shop_access_gets_404(self):
        shop = SimpleNamespace(id=11, schema_name="t_s11", name="Other")
        with patch("apps.stock_control.import_smast_csv.Tenant") as tenant_cls, patch(
            "apps.stock_control.import_smast_csv.Shop"
        ) as shop_cls, patch(
            "apps.stock_control.import_smast_csv.register_tenant_connection"
        ) as register:
            tenant_cls.objects.get.return_value = SimpleNamespace(id=1)
            shop_cls.objects.select_related.return_value.get.return_value = shop
            response = self._post(_user("ADMIN", accessible={10}))

        self.assertEqual(response.status_code, 404)
        register.assert_not_called()  # never touched the shop's schema


class CreditorsImportAccessTest(SimpleTestCase):
    VIEWS = (
        "import_supmast",
        "import_suptran",
        "import_supopen",
        "import_supoaud",
        "import_supcrmas",
        "import_supcrtrn",
        "import_supexp",
        "import_supexpt",
        "import_suppo",
    )

    def test_every_creditors_import_rejects_non_admins(self):
        from apps.creditors import import_sup_csv

        for name in self.VIEWS:
            for role in ("CASHIER", "MANAGER", "STAFF", "ACCOUNTANT"):
                with self.subTest(view=name, role=role):
                    request = APIRequestFactory().post(
                        "/x/",
                        {"file": _csv_upload(), "shop_id": "10"},
                        format="multipart",
                    )
                    force_authenticate(request, user=_user(role, accessible={10}))
                    response = getattr(import_sup_csv, name)(request)
                    self.assertEqual(response.status_code, 403)

    def test_resolve_rejects_shop_user_cannot_access(self):
        from apps.creditors.import_sup_csv import _resolve_tenant_shop

        request = SimpleNamespace(
            data={"shop_id": "11"}, user=_user("ADMIN", accessible={10})
        )
        with patch("apps.creditors.import_sup_csv.Tenant") as tenant_cls, patch(
            "apps.creditors.import_sup_csv.Shop"
        ) as shop_cls:
            tenant_cls.objects.get.return_value = SimpleNamespace(id=1)
            shop_cls.objects.select_related.return_value.get.return_value = (
                SimpleNamespace(id=11)
            )
            tenant, shop, error = _resolve_tenant_shop(request)

        self.assertIsNone(shop)
        self.assertEqual(error.status_code, 404)

    def test_resolve_allows_accessible_shop(self):
        from apps.creditors.import_sup_csv import _resolve_tenant_shop

        request = SimpleNamespace(
            data={"shop_id": "10"}, user=_user("ADMIN", accessible={10})
        )
        with patch("apps.creditors.import_sup_csv.Tenant") as tenant_cls, patch(
            "apps.creditors.import_sup_csv.Shop"
        ) as shop_cls:
            tenant_cls.objects.get.return_value = SimpleNamespace(id=1)
            shop_cls.objects.select_related.return_value.get.return_value = (
                SimpleNamespace(id=10)
            )
            tenant, shop, error = _resolve_tenant_shop(request)

        self.assertIsNone(error)
        self.assertEqual(shop.id, 10)


# ---------------------------------------------------------------------------
# 3 + 4. CSRF on cookie-authenticated requests
# ---------------------------------------------------------------------------


def _cookie_post(path, cookies, header=None):
    extra = {"HTTP_X_CSRFTOKEN": header} if header else {}
    request = APIRequestFactory().post(path, {"name": "x"}, **extra)
    request.COOKIES.update(cookies)
    return request


class TenantCsrfTest(SimpleTestCase):
    def setUp(self):
        from tenancy.jwt_authentication import TenantJWTAuthentication

        self.auth = TenantJWTAuthentication()
        token = AccessToken()
        token["user_id"] = 1
        token["tenant_id"] = 1
        self.access = str(token)

    def test_shops_endpoints_are_not_csrf_exempt(self):
        for path in (
            "/api/v1/shops/",
            "/api/v1/tenants/shops/",
            "/api/v1/saas-admin/shops/3/activate/",
        ):
            with self.subTest(path=path):
                request = _cookie_post(path, {"csrftoken": CSRF})
                self.assertFalse(self.auth._validate_csrf(request))

    def test_cross_site_post_to_shops_fails_authentication(self):
        # The exact attack: victim's auth cookie (+ csrftoken cookie) sent by
        # an auto-submitted cross-site form, with no X-CSRFToken header.
        request = _cookie_post(
            "/api/v1/shops/", {"access_token": self.access, "csrftoken": CSRF}
        )
        # Must be rejected *by the CSRF check* (before any user lookup), not
        # incidentally by something later in authenticate().
        with self.assertRaisesMessage(AuthenticationFailed, "CSRF validation failed"):
            self.auth.authenticate(request)

    def test_cookie_alone_is_not_a_csrf_token(self):
        request = _cookie_post("/api/v1/stock/items/", {"csrftoken": CSRF})
        self.assertFalse(self.auth._validate_csrf(request))

    def test_wrong_header_rejected(self):
        request = _cookie_post(
            "/api/v1/stock/items/", {"csrftoken": CSRF}, header="b" * 32
        )
        self.assertFalse(self.auth._validate_csrf(request))

    def test_matching_header_accepted(self):
        request = _cookie_post("/api/v1/shops/", {"csrftoken": CSRF}, header=CSRF)
        self.assertTrue(self.auth._validate_csrf(request))

    def test_public_auth_paths_match_suffix_only(self):
        from tenancy.jwt_authentication import _is_public_auth_path

        self.assertTrue(_is_public_auth_path("/api/v1/users/auth/login/"))
        self.assertTrue(_is_public_auth_path("/api/v1/auth/token/refresh/"))
        self.assertFalse(_is_public_auth_path("/api/v1/auth/login/x/"))
        self.assertFalse(_is_public_auth_path("/api/v1/auth/login/../shops/"))
        self.assertFalse(_is_public_auth_path("/api/v1/shops/"))


class PlatformOwnerCsrfTest(SimpleTestCase):
    def setUp(self):
        from tenancy.platform_auth import (
            ACCESS_COOKIE_NAME,
            PLATFORM_OWNER_CLAIM,
            PlatformOwnerJWTAuthentication,
        )

        self.auth = PlatformOwnerJWTAuthentication()
        token = AccessToken()
        token["user_id"] = 1
        token[PLATFORM_OWNER_CLAIM] = True
        self.cookies = {ACCESS_COOKIE_NAME: str(token), "csrftoken": CSRF}

    def test_cookie_without_header_fails(self):
        request = _cookie_post("/api/v1/saas-admin/tenants/1/deactivate/", self.cookies)
        with self.assertRaises(AuthenticationFailed):
            self.auth.authenticate(request)

    def test_matching_header_passes_csrf(self):
        request = _cookie_post(
            "/api/v1/saas-admin/tenants/1/deactivate/", self.cookies, header=CSRF
        )
        self.assertTrue(self.auth._validate_csrf(request))
