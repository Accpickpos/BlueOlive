"""
VAT rates from the tax codes maintained under Admin -> Settings -> Tax Codes
(apps.settings.models.TaxCode). Every module that charges VAT (POS, purchase
orders, cash book, stockfinder) looks its rate up here; none hard-codes one.

A document line's `tax_code` is the admin tax code *number* (TaxCode.code),
not the TaxCode row id. Code 0 is the one fixed value: "no VAT" (admin codes
start at 1), which older zero-rated lines were saved with.
"""

from decimal import Decimal

from django.core.exceptions import ValidationError

NO_VAT_CODE = 0


def _parse_code(code) -> int:
    try:
        return int(code)
    except (TypeError, ValueError):
        raise ValidationError(f"Invalid tax code: {code!r}")


def admin_rate_for_code(code):
    """The admin rate (percent) for a tax code number, or None if not set up."""
    from apps.settings.models import TaxCode

    rate = (
        TaxCode.objects.filter(code=_parse_code(code), is_active=True)
        .values_list("rate", flat=True)
        .first()
    )
    return None if rate is None else Decimal(rate)


def vat_percent_for_code(code) -> Decimal:
    """The admin VAT rate for a line tax code, as a percentage (15 for 15%)."""
    code = _parse_code(code)
    if code == NO_VAT_CODE:
        return Decimal("0")
    rate = admin_rate_for_code(code)
    if rate is None:
        raise ValidationError(
            f"Tax code {code} is not set up. Add it under Admin > Settings > Tax Codes."
        )
    return rate


def vat_fraction_for_code(code) -> Decimal:
    """The admin VAT rate for a line tax code, as a fraction (0.15 for 15%)."""
    return vat_percent_for_code(code) / Decimal(100)


def default_tax_code() -> int:
    """
    The base tax code number for lines that don't name one. Same resolution
    as the creditors screens: System Configuration "default tax code" ->
    the tax code flagged is_default -> the lowest active code (-> 1, which
    vat_percent_for_code then reports as not set up).
    """
    from apps.settings.models import SystemConfiguration, TaxCode

    code = (
        SystemConfiguration.objects.filter(
            default_tax_code__isnull=False, default_tax_code__is_active=True
        )
        .values_list("default_tax_code__code", flat=True)
        .first()
    )
    if code is None:
        active = TaxCode.objects.filter(is_active=True)
        code = (
            active.filter(is_default=True).values_list("code", flat=True).first()
            or active.order_by("code").values_list("code", flat=True).first()
        )
    return code if code is not None else 1


def default_vat_fraction() -> Decimal:
    """VAT fraction of the base tax code, for documents whose lines carry no code."""
    return vat_fraction_for_code(default_tax_code())
