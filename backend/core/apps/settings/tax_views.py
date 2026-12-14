"""
Read-only tax rates for every screen that shows VAT (POS, purchase orders,
cash book, stock maintenance). Any signed-in user of the shop can read them:
the rates aren't sensitive, and the people entering documents often don't
have the Settings module (the full Tax Codes CRUD stays behind it).
"""

from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from .models import TaxCode
from .tax import default_tax_code


class TaxRatesView(APIView):
    """GET /api/v1/settings/tax-rates/ -> {results: [...], default_code}"""

    permission_classes = [IsAuthenticated]

    def get(self, request):
        codes = (
            TaxCode.objects.filter(is_active=True)
            .order_by("code")
            .values("id", "code", "description", "rate", "is_default")
        )
        return Response({"results": list(codes), "default_code": default_tax_code()})
