from decimal import Decimal

from rest_framework import serializers

from .models import (
    StockFinderConfig,
    StockFinderPurchaseOrder,
    StockFinderPurchaseOrderLine,
    StockFinderSalesOrder,
    StockFinderSalesOrderLine,
)


class StockFinderConfigSerializer(serializers.ModelSerializer):
    """
    Per-shop Stockfinder settings. api_key/api_secret/webhook_secret are
    write-only - they're encrypted at rest (EncryptedCharField) and should
    never round-trip back to the browser once saved.
    """

    class Meta:
        model = StockFinderConfig
        fields = [
            "id",
            "name",
            "base_url",
            "api_key",
            "api_secret",
            "fitment_center_code",
            "auto_sync_stock",
            "sync_interval_minutes",
            "last_sync",
            "is_active",
            "enable_custom_pricing",
            "custom_price_field_1",
            "custom_price_field_2",
            "custom_price_field_3",
            "webhook_enabled",
            "webhook_secret",
            "sales_order_action",
            "purchase_order_action",
            "debtor_account",
            "supplier_number",
            "connection_key_prefix",
            "connection_key_created_at",
            "last_inbound_at",
            "is_connected",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "id",
            "last_sync",
            "connection_key_prefix",
            "connection_key_created_at",
            "last_inbound_at",
            "created_at",
            "updated_at",
        ]
        extra_kwargs = {
            "api_key": {"write_only": True},
            "api_secret": {"write_only": True},
            "webhook_secret": {"write_only": True},
            # Stockfinder calls us with a connection key; these are only
            # needed for the older outbound/webhook setup.
            "base_url": {"required": False, "allow_blank": True},
        }

    is_connected = serializers.SerializerMethodField()

    def get_is_connected(self, obj):
        return bool(obj.connection_key_hash) and obj.last_inbound_at is not None

    def validate(self, data):
        from .external_api import CUSTOM_PRICE_FIELDS

        for i in (1, 2, 3):
            name = data.get(f"custom_price_field_{i}")
            if name and name not in CUSTOM_PRICE_FIELDS:
                raise serializers.ValidationError(
                    {
                        f"custom_price_field_{i}": (
                            f"Choose one of: {', '.join(CUSTOM_PRICE_FIELDS)}."
                        )
                    }
                )
        return data


class StockFinderSalesOrderLineSerializer(serializers.ModelSerializer):
    """Serializer for sales order lines."""

    class Meta:
        model = StockFinderSalesOrderLine
        fields = [
            "id",
            "line_number",
            "stock_code",
            "description",
            "quantity",
            "unit_price",
            "tax_amount",
            "line_total",
        ]


class StockFinderSalesOrderSerializer(serializers.ModelSerializer):
    """Serializer for sales orders from Stockfinder."""

    lines = StockFinderSalesOrderLineSerializer(many=True, read_only=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)

    class Meta:
        model = StockFinderSalesOrder
        fields = [
            "id",
            "stockfinder_order_id",
            "order_number",
            "customer_name",
            "customer_email",
            "customer_phone",
            "vehicle_registration",
            "vehicle_make",
            "vehicle_model",
            "status",
            "status_display",
            "order_date",
            "required_date",
            "notes",
            "fitment_center",
            "subtotal",
            "tax_amount",
            "total_amount",
            "local_job_card",
            "local_invoice",
            "lines",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "id",
            "created_at",
            "updated_at",
            "subtotal",
            "tax_amount",
            "total_amount",
        ]


class SalesOrderLineInputSerializer(serializers.Serializer):
    stock_code = serializers.CharField(max_length=13, allow_blank=True, default="")
    description = serializers.CharField(max_length=255, allow_blank=True, default="")
    quantity = serializers.DecimalField(
        max_digits=10, decimal_places=2, min_value=Decimal("0.01"), default=Decimal("1")
    )
    unit_price = serializers.DecimalField(
        max_digits=12, decimal_places=2, min_value=Decimal("0"), default=Decimal("0")
    )
    tax_amount = serializers.DecimalField(
        max_digits=12, decimal_places=2, default=Decimal("0")
    )
    line_total = serializers.DecimalField(
        max_digits=12, decimal_places=2, required=False, allow_null=True
    )

    def validate(self, data):
        if data.get("line_total") is None:
            data["line_total"] = data["quantity"] * data["unit_price"]
        return data


class PurchaseOrderLineInputSerializer(serializers.Serializer):
    stock_code = serializers.CharField(max_length=13)
    description = serializers.CharField(max_length=255, allow_blank=True, default="")
    quantity = serializers.DecimalField(
        max_digits=10, decimal_places=2, min_value=Decimal("0.01"), default=Decimal("1")
    )
    unit_cost = serializers.DecimalField(
        max_digits=12, decimal_places=2, min_value=Decimal("0"), default=Decimal("0")
    )
    line_total = serializers.DecimalField(
        max_digits=12, decimal_places=2, required=False, allow_null=True
    )


class StockFinderSalesOrderCreateSerializer(serializers.Serializer):
    """
    Serializer for creating a sales order from Stockfinder data.
    """

    stockfinder_order_id = serializers.CharField(max_length=50)
    customer_name = serializers.CharField(max_length=200)
    customer_email = serializers.EmailField(required=False, allow_blank=True)
    customer_phone = serializers.CharField(
        max_length=20, required=False, allow_blank=True
    )
    vehicle_registration = serializers.CharField(
        max_length=20, required=False, allow_blank=True
    )
    vehicle_make = serializers.CharField(
        max_length=50, required=False, allow_blank=True
    )
    vehicle_model = serializers.CharField(
        max_length=50, required=False, allow_blank=True
    )
    order_date = serializers.DateTimeField()
    required_date = serializers.DateTimeField(required=False, allow_null=True)
    notes = serializers.CharField(required=False, allow_blank=True)
    fitment_center = serializers.CharField(
        max_length=100, required=False, allow_blank=True
    )
    lines = SalesOrderLineInputSerializer(many=True, required=False, default=list)


class StockFinderPurchaseOrderLineSerializer(serializers.ModelSerializer):
    """Serializer for purchase order lines."""

    class Meta:
        model = StockFinderPurchaseOrderLine
        fields = [
            "id",
            "line_number",
            "stock_code",
            "description",
            "quantity",
            "unit_cost",
            "line_total",
            "quantity_received",
        ]


class StockFinderPurchaseOrderSerializer(serializers.ModelSerializer):
    """Serializer for purchase orders from Stockfinder."""

    lines = StockFinderPurchaseOrderLineSerializer(many=True, read_only=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)

    class Meta:
        model = StockFinderPurchaseOrder
        fields = [
            "id",
            "stockfinder_po_id",
            "local_po_number",
            "supplier_name",
            "supplier_code",
            "status",
            "status_display",
            "order_date",
            "expected_date",
            "notes",
            "subtotal",
            "tax_amount",
            "total_amount",
            "local_purchase_order",
            "lines",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "id",
            "created_at",
            "updated_at",
            "subtotal",
            "tax_amount",
            "total_amount",
        ]


class StockFinderPurchaseOrderCreateSerializer(serializers.Serializer):
    """
    Serializer for creating a purchase order from Stockfinder data.
    """

    stockfinder_po_id = serializers.CharField(max_length=50)
    supplier_name = serializers.CharField(max_length=200)
    supplier_code = serializers.CharField(
        max_length=50, required=False, allow_blank=True
    )
    order_date = serializers.DateTimeField()
    expected_date = serializers.DateField(required=False, allow_null=True)
    notes = serializers.CharField(required=False, allow_blank=True)
    lines = PurchaseOrderLineInputSerializer(many=True, required=False, default=list)
