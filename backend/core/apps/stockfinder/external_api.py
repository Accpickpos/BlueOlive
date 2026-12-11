"""
The API Stockfinder calls on a fitment centre (this shop).

Connecting is one step for the shop: Stockfinder settings > "Generate
connection key", then give Stockfinder the base URL and key shown. Every
request sends the key as

    Authorization: Bearer sfk_<shop id>_<secret>      (or X-API-Key: ...)

The shop id inside the key picks the shop, so Stockfinder never needs shop
headers. Only a SHA-256 hash of the key is stored.

Endpoints (all under /api/v1/stockfinder/external/):
    GET  ping/                       check the connection
    GET  stock/                      stock load (paged; ?updated_since=)
    GET  stock/?codes=A,B            specific SKUs
    POST stock/query/                {"codes": [...]} availability check
    POST sales-orders/               order received -> job card / invoice
    POST purchase-orders/            stock bought on Stockfinder -> PO
    GET  documents/<type>/           ?from=YYYY-MM-DD&to=YYYY-MM-DD or ?number=
         type = sales_order | invoice | purchase_order | credit_note
"""

import hashlib
import hmac
import secrets
from datetime import timedelta
from decimal import Decimal

from apps.stock_control.models import StockItem
from django.db.models import DecimalField, Q
from django.utils import timezone
from django.utils.dateparse import parse_date, parse_datetime
from rest_framework import status
from rest_framework.authentication import BaseAuthentication
from rest_framework.exceptions import AuthenticationFailed, NotFound, ValidationError
from rest_framework.permissions import BasePermission
from rest_framework.response import Response
from rest_framework.throttling import SimpleRateThrottle
from rest_framework.views import APIView
from tenancy.tenant_context import set_current_shop

from .models import StockFinderConfig
from .serializers import (
    StockFinderPurchaseOrderCreateSerializer,
    StockFinderSalesOrderCreateSerializer,
)
from .services import StockFinderOrderService

KEY_PREFIX = "sfk_"
MAX_PAGE_SIZE = 500
MAX_QUERY_CODES = 500
MAX_DOCUMENT_DAYS = 366
MAX_DOCUMENTS = 500

# StockItem fields a shop may expose as Stockfinder "custom pricing fields".
CUSTOM_PRICE_FIELDS = [
    f.name
    for f in StockItem._meta.fields
    if isinstance(f, DecimalField) and ("price" in f.name or "cost" in f.name)
]


# --------------------------------------------------------------------------
# Connection keys
# --------------------------------------------------------------------------


def hash_key(key):
    return hashlib.sha256(key.encode()).hexdigest()


def issue_connection_key(config, shop):
    """Generate a new key for `config` (replacing any old one); returns it once."""
    key = f"{KEY_PREFIX}{shop.pk}_{secrets.token_urlsafe(32)}"
    config.connection_key_hash = hash_key(key)
    config.connection_key_prefix = key[: len(KEY_PREFIX) + len(str(shop.pk)) + 6]
    config.connection_key_created_at = timezone.now()
    config.save(
        update_fields=[
            "connection_key_hash",
            "connection_key_prefix",
            "connection_key_created_at",
            "updated_at",
        ]
    )
    return key


def revoke_connection_key(config):
    config.connection_key_hash = ""
    config.connection_key_prefix = ""
    config.connection_key_created_at = None
    config.save(
        update_fields=[
            "connection_key_hash",
            "connection_key_prefix",
            "connection_key_created_at",
            "updated_at",
        ]
    )


class StockfinderClient:
    """request.user for Stockfinder calls (not a database user)."""

    is_authenticated = True
    is_active = True
    is_anonymous = False
    is_staff = False
    is_superuser = False
    role = "API_SERVICE"
    pk = id = None
    username = "stockfinder"

    def __init__(self, config, shop):
        self.config = config
        self.shop = shop

    def __str__(self):
        return f"Stockfinder ({self.shop.name})"


class StockfinderKeyAuthentication(BaseAuthentication):
    def authenticate_header(self, request):
        return 'Bearer realm="stockfinder"'

    def _key_from(self, request):
        header = request.META.get("HTTP_AUTHORIZATION", "")
        parts = header.split()
        if len(parts) == 2 and parts[0].lower() in ("bearer", "apikey"):
            return parts[1]
        return request.META.get("HTTP_X_API_KEY", "")

    def authenticate(self, request):
        key = self._key_from(request)
        if not key:
            return None
        if not key.startswith(KEY_PREFIX):
            raise AuthenticationFailed("Invalid Stockfinder connection key.")
        try:
            shop_id = int(key[len(KEY_PREFIX) :].split("_", 1)[0])
        except ValueError:
            raise AuthenticationFailed("Invalid Stockfinder connection key.")

        from tenancy.models import Shop
        from tenancy.utils import register_tenant_connection

        tenant = getattr(request, "tenant", None)
        shop = Shop.objects.filter(pk=shop_id, is_active=True).first()
        # The tenant comes from the URL (subdomain); the key must belong to it.
        if shop is None or tenant is None or shop.tenant_id != tenant.id:
            raise AuthenticationFailed("Invalid Stockfinder connection key.")

        current = getattr(request, "shop", None)
        if current is None or current.pk != shop.pk:
            register_tenant_connection(tenant, shop=shop)
            set_current_shop(shop.schema_name)
            request.shop = shop
            # Django's HttpRequest underneath DRF's Request
            request._request.shop = shop

        digest = hash_key(key)
        config = (
            StockFinderConfig.objects.filter(is_active=True)
            .exclude(connection_key_hash="")
            .filter(connection_key_hash=digest)
            .first()
        )
        if config is None or not hmac.compare_digest(
            config.connection_key_hash, digest
        ):
            raise AuthenticationFailed("Invalid or revoked Stockfinder connection key.")

        now = timezone.now()
        if not config.last_inbound_at or now - config.last_inbound_at > timedelta(
            minutes=1
        ):
            StockFinderConfig.objects.filter(pk=config.pk).update(last_inbound_at=now)
            config.last_inbound_at = now

        return StockfinderClient(config, shop), config


class IsStockfinder(BasePermission):
    def has_permission(self, request, view):
        return isinstance(request.auth, StockFinderConfig)


class StockfinderThrottle(SimpleRateThrottle):
    """Per-shop limit (the default user throttle would key on user.pk=None)."""

    scope = "stockfinder"
    rate = "120/minute"

    def get_rate(self):
        return self.rate

    def get_cache_key(self, request, view):
        shop = getattr(getattr(request, "user", None), "shop", None)
        ident = shop.pk if shop else self.get_ident(request)
        return self.cache_format % {"scope": self.scope, "ident": ident}


class StockfinderAPIView(APIView):
    authentication_classes = [StockfinderKeyAuthentication]
    permission_classes = [IsStockfinder]
    throttle_classes = [StockfinderThrottle]

    @property
    def config(self):
        return self.request.auth


# --------------------------------------------------------------------------
# Stock
# --------------------------------------------------------------------------


def _dec(value):
    return None if value is None else str(value)


def _money(value):
    return None if value is None else str(Decimal(value).quantize(Decimal("0.01")))


def stock_payload(item, config):
    qoh = item.quantity_on_hand or Decimal("0")
    available = max(
        qoh - (item.quantity_allocated or 0) - (item.quantity_sale_order or 0),
        Decimal("0"),
    )
    data = {
        "stock_code": item.stock_code,
        "description": item.description,
        "barcode": item.barcode or "",
        "supplier_code": item.supplier_code or "",
        "is_active": item.is_active,
        "quantity_on_hand": _dec(qoh),
        "quantity_available": _dec(available),
        "cost_price": _money(item.cost_price),
        "retail_price": _money(item.selling_price_1),
        "updated_at": item.updated_at.isoformat() if item.updated_at else None,
    }
    if config.enable_custom_pricing:
        data["custom_prices"] = {
            name: _money(getattr(item, name))
            for name in (
                config.custom_price_field_1,
                config.custom_price_field_2,
                config.custom_price_field_3,
            )
            if name in CUSTOM_PRICE_FIELDS
        }
    return data


def _normalise_codes(codes):
    out = []
    for code in codes:
        code = str(code).strip().upper()
        if code and code not in out:
            out.append(code)
    return out


def lookup_codes(codes, config):
    """Results for the given SKUs (stock code, then barcode) plus not_found."""
    codes = _normalise_codes(codes)
    items = StockItem.objects.filter(Q(stock_code__in=codes) | Q(barcode__in=codes))
    by_code, by_barcode = {}, {}
    for item in items:
        by_code[item.stock_code] = item
        if item.barcode:
            by_barcode.setdefault(item.barcode.strip().upper(), item)
    results, not_found = [], []
    for code in codes:
        item = by_code.get(code) or by_barcode.get(code)
        if item is None:
            not_found.append(code)
        else:
            results.append({"requested_code": code, **stock_payload(item, config)})
    return results, not_found


class PingView(StockfinderAPIView):
    def get(self, request):
        return Response(
            {
                "status": "ok",
                "shop": request.user.shop.name,
                "fitment_center_code": self.config.fitment_center_code,
                "server_time": timezone.now().isoformat(),
            }
        )


class StockView(StockfinderAPIView):
    def get(self, request):
        params = request.query_params
        if params.get("codes"):
            codes = params["codes"].split(",")
            if len(codes) > MAX_QUERY_CODES:
                raise ValidationError(f"At most {MAX_QUERY_CODES} codes per request.")
            results, not_found = lookup_codes(codes, self.config)
            return Response({"results": results, "not_found": not_found})

        qs = StockItem.objects.order_by("stock_code")
        if params.get("include_inactive") not in ("1", "true"):
            qs = qs.filter(is_active=True)
        if params.get("updated_since"):
            since = parse_datetime(params["updated_since"]) or parse_date(
                params["updated_since"]
            )
            if since is None:
                raise ValidationError("updated_since must be an ISO date or date-time.")
            qs = qs.filter(updated_at__gte=since)

        try:
            page = max(int(params.get("page", 1)), 1)
            page_size = min(max(int(params.get("page_size", 100)), 1), MAX_PAGE_SIZE)
        except ValueError:
            raise ValidationError("page and page_size must be numbers.")
        total = qs.count()
        start = (page - 1) * page_size
        items = qs[start : start + page_size]
        return Response(
            {
                "count": total,
                "page": page,
                "page_size": page_size,
                "has_more": start + page_size < total,
                "results": [stock_payload(i, self.config) for i in items],
            }
        )


class StockQueryView(StockfinderAPIView):
    def post(self, request):
        codes = request.data.get("codes")
        if not isinstance(codes, list) or not codes:
            raise ValidationError('Send {"codes": ["SKU1", "SKU2", ...]}.')
        if len(codes) > MAX_QUERY_CODES:
            raise ValidationError(f"At most {MAX_QUERY_CODES} codes per request.")
        results, not_found = lookup_codes(codes, self.config)
        return Response({"results": results, "not_found": not_found})


# --------------------------------------------------------------------------
# Orders
# --------------------------------------------------------------------------


class SalesOrderView(StockfinderAPIView):
    def post(self, request):
        serializer = StockFinderSalesOrderCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        service = StockFinderOrderService(self.config)
        order, created = service.receive_sales_order(serializer.validated_data)
        outcome = (
            service.apply_sales_order_action(order)
            if created
            else {
                "job_card_number": (
                    order.local_job_card.job_number if order.local_job_card_id else None
                ),
                "invoice_number": (
                    order.local_invoice.invoice_number
                    if order.local_invoice_id
                    else None
                ),
                "action_error": None,
            }
        )
        return Response(
            {
                "stockfinder_order_id": order.stockfinder_order_id,
                "duplicate": not created,
                "status": order.status,
                "unmatched_stock_codes": [
                    ln.stock_code for ln in order.lines.all() if ln.unmatched
                ],
                **outcome,
            },
            status=status.HTTP_201_CREATED if created else status.HTTP_200_OK,
        )


class PurchaseOrderView(StockfinderAPIView):
    def post(self, request):
        serializer = StockFinderPurchaseOrderCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        service = StockFinderOrderService(self.config)
        sf_po, created = service.receive_purchase_order(serializer.validated_data)
        outcome = (
            service.apply_purchase_order_action(sf_po)
            if created
            else {
                "purchase_order_number": sf_po.local_purchase_order_id,
                "action_error": None,
            }
        )
        return Response(
            {
                "stockfinder_po_id": sf_po.stockfinder_po_id,
                "duplicate": not created,
                "status": sf_po.status,
                "unmatched_stock_codes": [
                    ln.stock_code for ln in sf_po.lines.all() if ln.unmatched
                ],
                **outcome,
            },
            status=status.HTTP_201_CREATED if created else status.HTTP_200_OK,
        )


# --------------------------------------------------------------------------
# Document retrieval
# --------------------------------------------------------------------------


def _row(obj, fields):
    out = {}
    for name in fields:
        value = getattr(obj, name, None)
        if isinstance(value, Decimal):
            value = str(value)
        elif hasattr(value, "isoformat"):
            value = value.isoformat()
        elif hasattr(value, "pk"):
            value = value.pk
        out[name] = value
    return out


def _document_types():
    from apps.pos.models import CreditNote, Invoice, JobCard
    from apps.purchase_orders.models import PurchaseOrder

    line_fields = [
        "line_number",
        "stock_code",
        "description",
        "quantity",
        "unit_price",
        "vat_amount",
        "line_total",
    ]
    return {
        "sales_order": {
            "model": JobCard,
            "number": "job_number",
            "date": "job_date",
            "lines": "lines",
            "line_fields": line_fields,
            "fields": [
                "job_number",
                "job_date",
                "customer_name",
                "telephone",
                "order_number",
                "registration_number",
                "job_description",
                "subtotal",
                "vat_amount",
                "total_amount",
                "status",
            ],
        },
        "invoice": {
            "model": Invoice,
            "number": "invoice_number",
            "date": "invoice_date",
            "lines": "lines",
            "line_fields": line_fields,
            "fields": [
                "invoice_number",
                "invoice_date",
                "due_date",
                "debtor",
                "order_number",
                "customer_reference",
                "job_card_number",
                "subtotal",
                "discount_amount",
                "vat_amount",
                "total_amount",
                "status",
                "amount_paid",
            ],
        },
        "purchase_order": {
            "model": PurchaseOrder,
            "number": "order_number",
            "date": "order_date",
            "lines": "line_items",
            "line_fields": [
                "line_number",
                "stock_code",
                "quantity",
                "quantity_delivered",
                "quantity_outstanding",
                "base_price",
                "total_exclusive",
                "total_vat",
                "total_inclusive",
            ],
            "fields": [
                "order_number",
                "order_date",
                "delivery_date",
                "supplier",
                "status",
                "total_value_exclusive",
                "total_value_vat",
                "total_value_inclusive",
                "notes",
            ],
        },
        "credit_note": {
            "model": CreditNote,
            "number": "credit_number",
            "date": "credit_date",
            "lines": "lines",
            "line_fields": [
                "line_number",
                "stock_code",
                "description",
                "quantity",
                "unit_price",
                "vat_amount",
                "line_total",
            ],
            "fields": [
                "credit_number",
                "credit_date",
                "customer_name",
                "debtor_account",
                "original_sale_number",
                "reason",
                "subtotal",
                "vat_amount",
                "total_amount",
                "is_cancelled",
            ],
        },
    }


class DocumentsView(StockfinderAPIView):
    def get(self, request, doc_type):
        spec = _document_types().get(doc_type)
        if spec is None:
            raise NotFound(
                "Type must be sales_order, invoice, purchase_order or credit_note."
            )
        model, params = spec["model"], request.query_params
        qs = model.objects.all()

        if params.get("number"):
            qs = qs.filter(**{spec["number"]: params["number"].strip()})
        else:
            start = parse_date(params.get("from", "") or "")
            end = parse_date(params.get("to", "") or "")
            if not start or not end:
                raise ValidationError(
                    "Give ?number= or both ?from= and ?to= (YYYY-MM-DD)."
                )
            if end < start or (end - start).days > MAX_DOCUMENT_DAYS:
                raise ValidationError(f"Date range must be 0-{MAX_DOCUMENT_DAYS} days.")
            qs = qs.filter(**{f"{spec['date']}__range": (start, end)})

        qs = qs.order_by(spec["date"], spec["number"]).prefetch_related(spec["lines"])
        total = qs.count()
        documents = []
        for doc in qs[:MAX_DOCUMENTS]:
            row = _row(doc, spec["fields"])
            row["lines"] = [
                _row(line, spec["line_fields"])
                for line in getattr(doc, spec["lines"]).all()
            ]
            documents.append(row)
        return Response(
            {
                "type": doc_type,
                "count": total,
                "truncated": total > MAX_DOCUMENTS,
                "results": documents,
            }
        )
