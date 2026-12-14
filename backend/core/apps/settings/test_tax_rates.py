"""Shared VAT lookup (apps.settings.tax) and the read-only tax-rates endpoint."""

from decimal import Decimal

from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError
from django.test import TestCase
from rest_framework.test import APIRequestFactory, force_authenticate

from .models import TaxCode
from .tax import default_vat_fraction, vat_fraction_for_code
from .tax_views import TaxRatesView


class SharedTaxLookupTests(TestCase):
    def test_rate_comes_from_admin_code(self):
        TaxCode.objects.create(code=1, description="Standard", rate=Decimal("15.00"))
        self.assertEqual(vat_fraction_for_code(1), Decimal("0.15"))
        self.assertEqual(vat_fraction_for_code(0), Decimal("0"))

    def test_unknown_code_is_rejected(self):
        with self.assertRaises(ValidationError):
            vat_fraction_for_code(7)

    def test_default_fraction_uses_the_default_code(self):
        TaxCode.objects.create(code=1, description="Old", rate=Decimal("14.00"))
        TaxCode.objects.create(
            code=3, description="Standard", rate=Decimal("15.00"), is_default=True
        )
        self.assertEqual(default_vat_fraction(), Decimal("0.15"))


class TaxRatesEndpointTests(TestCase):
    def test_any_signed_in_user_can_read_active_codes(self):
        # A plain user with no module grants: the rates aren't sensitive, and
        # people entering POs or cash book entries may lack Settings access.
        user = get_user_model().objects.create_user(
            username="clerk-tax",
            tenant_id=1,
            password="testpass123",  # nosec B105 B106 - test fixture password
        )
        standard = TaxCode.objects.create(
            code=1, description="Standard", rate=Decimal("15.00"), is_default=True
        )
        TaxCode.objects.create(
            code=3, description="Old", rate=Decimal("14.00"), is_active=False
        )

        request = APIRequestFactory().get("/api/v1/settings/tax-rates/")
        request.session = {}
        force_authenticate(request, user=user)
        response = TaxRatesView.as_view()(request)

        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(
            response.data["results"],
            [
                {
                    "id": standard.id,
                    "code": 1,
                    "description": "Standard",
                    "rate": Decimal("15.00"),
                    "is_default": True,
                }
            ],
        )
        self.assertEqual(response.data["default_code"], 1)

    def test_requires_sign_in(self):
        request = APIRequestFactory().get("/api/v1/settings/tax-rates/")
        request.session = {}
        response = TaxRatesView.as_view()(request)
        self.assertIn(response.status_code, (401, 403))
