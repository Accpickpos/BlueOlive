"""
VAT rates for POS documents. The lookup is shared by every module that
charges VAT and lives in apps.settings.tax; this module keeps the POS import
path working.
"""

from apps.settings.tax import (  # noqa: F401
    NO_VAT_CODE,
    default_tax_code,
    vat_fraction_for_code,
    vat_percent_for_code,
)
