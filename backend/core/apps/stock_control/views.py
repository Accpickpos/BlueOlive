from collections import defaultdict
from datetime import date
from decimal import Decimal, InvalidOperation

import django_filters
from apps.common.mixins import LookupActionMixin, ModuleFunctionPermissionMixin
from apps.settings.models import SalesDepartment
from apps.shop_filter_mixin import ShopFilterMixin
from django.db import transaction
from django.db.models import (
    Case,
    Count,
    DecimalField,
    ExpressionWrapper,
    F,
    Max,
    Q,
    Sum,
    Value,
    When,
)
from django.db.models.functions import (
    Coalesce,
    ExtractHour,
    ExtractMonth,
    ExtractYear,
    Greatest,
)
from django.utils import timezone
from django_filters.rest_framework import DjangoFilterBackend
from rest_framework import filters, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError as DRFValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from .models import (
    Branch,
    BranchStock,
    BranchTransfer,
    BranchTransferInvoice,
    BranchTransferItem,
    ContractPricing,
    FuturePricing,
    GroupOrder,
    GroupOrderItem,
    OneTouchLookupKey,
    PackBundle,
    PackBundleIngredient,
    ShrinkWrap,
    SpecialDeal,
    StockItem,
    StockMonthlyStatistic,
    StockMovementLedger,
    StockTake,
    StockTakeItem,
    StockTransaction,
)
from .permissions import (
    IsStockAccountant,
    IsStockMover,
    StockConsolidationEnabledMixin,
)
from .serializers import (
    BranchSerializer,
    BranchStockSerializer,
    BranchTransferInvoiceSerializer,
    BranchTransferItemSerializer,
    BranchTransferListSerializer,
    BranchTransferSerializer,
    ContractPricingSerializer,
    FuturePricingSerializer,
    GroupOrderItemSerializer,
    GroupOrderListSerializer,
    GroupOrderSerializer,
    OneTouchLookupKeySerializer,
    PackBundleIngredientSerializer,
    PackBundleSerializer,
    ShrinkWrapSerializer,
    SpecialDealSerializer,
    StockItemListSerializer,
    StockItemSerializer,
    StockMonthlyStatisticSerializer,
    StockMovementLedgerSerializer,
    StockTakeItemSerializer,
    StockTakeListSerializer,
    StockTakeSerializer,
    StockTransactionSerializer,
)
from .services import StockTransactionService

# ─────────────────────────────────────────────
# StockItem
# ─────────────────────────────────────────────


class StockItemViewSet(
    ModuleFunctionPermissionMixin,
    LookupActionMixin,
    ShopFilterMixin,
    viewsets.ModelViewSet,
):
    """
    CRUD for stock items with filtering, search, and helper actions.

    List filters:  ?department=&supplier=&is_active=&search=
    Custom actions:
      GET  /stock-items/{pk}/pricing/          — all prices + deals + future pricing
      GET  /stock-items/{pk}/transactions/     — movement history
      GET  /stock-items/{pk}/monthly-stats/    — monthly sales breakdown
      GET  /stock-items/low-stock/             — items at or below reorder qty
      GET  /stock-items/needs-reorder/         — alias for low-stock
      POST /stock-items/{pk}/adjust-stock/     — manual qty adjustment
      GET  /stock-items/lookup/?search=&limit= — thin typeahead for line-item pickers
      GET  /stock-items/offline-catalog/       — every active item, compact, for POS offline mode
    """

    access_module = "stock_control"
    action_function_types = {
        "offline_catalog": "ENQUIRY",
        "create": "MAINTENANCE",
        "update": "MAINTENANCE",
        "partial_update": "MAINTENANCE",
    }
    queryset = StockItem.objects.select_related(
        "department", "supplier", "tax_code", "last_supplier"
    ).prefetch_related("special_deals", "future_prices")
    permission_classes = [IsAuthenticated]
    filter_backends = [
        DjangoFilterBackend,
        filters.SearchFilter,
        filters.OrderingFilter,
    ]
    filterset_fields = ["department", "supplier", "is_active", "tax_code", "kvi_flag"]
    search_fields = [
        "stock_code",
        "description",
        "supplier_code",
        "bin_number",
        "barcode",
    ]
    ordering_fields = [
        "stock_code",
        "description",
        "quantity_on_hand",
        "cost_price",
        "selling_price_1",
        "department",
        "supplier_code",
        "bin_number",
    ]
    ordering = ["stock_code"]
    lookup_serializer_class = StockItemListSerializer

    def get_serializer_class(self):
        if self.action == "list":
            return StockItemListSerializer
        return StockItemSerializer

    def get_queryset(self):
        """?code_from=&code_to= — stock_code range, used by report actions."""
        qs = super().get_queryset()
        code_from = self.request.query_params.get("code_from")
        code_to = self.request.query_params.get("code_to")
        if code_from:
            qs = qs.filter(stock_code__gte=code_from)
        if code_to:
            qs = qs.filter(stock_code__lte=code_to)
        return qs

    @action(detail=False, methods=["get"], url_path="offline-catalog")
    def offline_catalog(self, request):
        """
        Every active stock item in one response, with only what the POS item
        picker needs, so a till can keep selling during an outage. The
        lookup action caps pages at 50 rows, which would take hundreds of
        requests for a full catalogue. Field names match
        StockItemListSerializer so the picker treats both the same.
        """
        rows = (
            self.get_queryset()
            .select_related(None)
            .prefetch_related(None)
            .filter(is_active=True)
            .order_by("stock_code")
            .values(
                "stock_code",
                "description",
                "barcode",
                "selling_price_1",
                "cost_price",
                "average_cost",
                "quantity_on_hand",
                "allow_negative_quantities",
                "tax_code",
                tax_code_number=F("tax_code__code"),
            )
        )
        return Response({"results": list(rows), "generated_at": timezone.now()})

    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user.username)

    def perform_update(self, serializer):
        serializer.save(updated_by=self.request.user.username)

    def perform_destroy(self, instance):
        """
        Manual (§3.1 [311.htm]): "Accpick only allows a stock item to be
        deleted when there is no stock on hand, nor any stock movement for
        the current period." Previously unenforced — deletion was only
        incidentally blocked by PROTECT on FKs referencing StockItem
        (unrelated to QOH or "current period").
        """
        from rest_framework.exceptions import ValidationError

        if instance.quantity_on_hand != 0:
            raise ValidationError(
                f"Cannot delete stock item {instance.stock_code}: quantity on hand is "
                f"{instance.quantity_on_hand}, not zero."
            )

        today = timezone.now().date()
        has_movement_this_period = StockTransaction.objects.filter(
            stock_item=instance,
            transaction_date__year=today.year,
            transaction_date__month=today.month,
        ).exists()
        if has_movement_this_period:
            raise ValidationError(
                f"Cannot delete stock item {instance.stock_code}: it has stock movement "
                f"in the current period."
            )

        super().perform_destroy(instance)

    @action(detail=True, methods=["get"])
    def pricing(self, request, pk=None):
        """
        Return all pricing information for a stock item. Pass ?debtor=<id>
        to also resolve an active ContractPricing entry for that debtor
        (priority: item-specific -> department -> supplier).
        """
        item = self.get_object()
        data = {
            "stock_code": item.stock_code,
            "cost_price": item.cost_price,
            "average_cost": item.average_cost,
            "selling_price_1": item.selling_price_1,
            "selling_price_2": item.selling_price_2,
            "selling_price_3": item.selling_price_3,
            "markup_1": item.markup_1,
            "markup_2": item.markup_2,
            "markup_3": item.markup_3,
            "gross_profit_pct_1": item.calculate_gross_profit(1),
            "gross_profit_pct_2": item.calculate_gross_profit(2),
            "gross_profit_pct_3": item.calculate_gross_profit(3),
            "active_special_deal": None,
            "contract_price": None,
            "future_prices": FuturePricingSerializer(
                item.future_prices.filter(is_applied=False).order_by("effective_date"),
                many=True,
            ).data,
        }
        today = timezone.now().date()
        deal = item.special_deals.filter(
            start_date__lte=today, end_date__gte=today, is_active=True
        ).first()
        if deal:
            data["active_special_deal"] = SpecialDealSerializer(deal).data

        debtor_id = request.query_params.get("debtor")
        if debtor_id:
            contract = self._find_contract_pricing(item, debtor_id, today)
            if contract:
                data["contract_price"] = contract.get_price(stock_item=item)
        return Response(data)

    @staticmethod
    def _find_contract_pricing(item, debtor_id, today):
        """Priority: item-specific -> department -> supplier."""
        base_qs = (
            ContractPricing.objects.filter(debtor_id=debtor_id, is_active=True)
            .filter(Q(valid_from__isnull=True) | Q(valid_from__lte=today))
            .filter(Q(valid_until__isnull=True) | Q(valid_until__gte=today))
        )
        for field, value in (
            ("stock_item", item.pk),
            ("department", item.department_id),
            ("supplier", item.supplier_id),
        ):
            if value is None:
                continue
            contract = base_qs.filter(**{field: value}).first()
            if contract:
                return contract
        return None

    @action(detail=True, methods=["get"])
    def transactions(self, request, pk=None):
        """
        Return transaction history for a stock item, newest first.
        ?debtor=<id> filters to that debtor's transactions only (Stock
        Item History's Debtor split).
        """
        item = self.get_object()
        qs = item.transactions.select_related(
            "department", "debtor", "supplier"
        ).order_by("-transaction_date", "-id")

        # Optional date range filtering
        date_from = request.query_params.get("date_from")
        date_to = request.query_params.get("date_to")
        tx_type = request.query_params.get("type")
        tx_types = request.query_params.get("types")
        debtor_id = request.query_params.get("debtor")
        area = request.query_params.get("area")
        if date_from:
            qs = qs.filter(transaction_date__gte=date_from)
        if date_to:
            qs = qs.filter(transaction_date__lte=date_to)
        if tx_type:
            qs = qs.filter(transaction_type=tx_type)
        if tx_types:
            # ?types=SALE,SALE_RETURN — Stock Item History's S/P split.
            qs = qs.filter(transaction_type__in=[t for t in tx_types.split(",") if t])
        if debtor_id:
            qs = qs.filter(debtor_id=debtor_id)
        debtor_no = request.query_params.get("debtor_no")
        if debtor_no:
            # Account number (DNO) as users know it, vs. the record id above.
            qs = qs.filter(debtor__dno=debtor_no)
        if area:
            # Debtor's Sales Area (DAREA).
            qs = qs.filter(debtor__darea=area)
        salesman = request.query_params.get("salesman")
        if salesman:
            # Salesman = the logged-in user who processed the sale.
            qs = qs.filter(
                created_by=request.user.username if salesman == "me" else salesman
            )

        page = self.paginate_queryset(qs)
        if page is not None:
            return self.get_paginated_response(
                StockTransactionSerializer(page, many=True).data
            )
        return Response(StockTransactionSerializer(qs, many=True).data)

    @action(detail=True, methods=["get"])
    def adjacent(self, request, pk=None):
        """
        Previous / next stock code in stock-code order (Individual Item
        enquiry's prev/next buttons). Only active items are stepped through.
        """
        item = self.get_object()
        qs = StockItem.objects.filter(is_active=True).order_by("stock_code")
        prev_code = (
            qs.filter(stock_code__lt=item.stock_code)
            .order_by("-stock_code")
            .values_list("stock_code", flat=True)
            .first()
        )
        next_code = (
            qs.filter(stock_code__gt=item.stock_code)
            .values_list("stock_code", flat=True)
            .first()
        )
        return Response({"previous": prev_code, "next": next_code})

    @action(detail=True, methods=["get"], url_path="purchases-by-month")
    def purchases_by_month(self, request, pk=None):
        """
        Manual §3.3 [331.htm]: purchase history of the item by month and
        total value. INCOMING adds, supplier RETURN subtracts; value is
        unit cost x quantity. Newest month first, last 24 months.
        """
        from django.db.models.functions import TruncMonth

        item = self.get_object()
        dec = DecimalField(max_digits=18, decimal_places=4)
        signed_qty = Case(
            When(transaction_type="RETURN", then=-F("quantity_out")),
            default=F("quantity_in"),
            output_field=dec,
        )
        rows = (
            item.transactions.filter(transaction_type__in=["INCOMING", "RETURN"])
            .order_by()
            .annotate(month=TruncMonth("transaction_date"))
            .values("month")
            .annotate(
                quantity=Sum(signed_qty),
                value=Sum(
                    ExpressionWrapper(signed_qty * F("unit_cost"), output_field=dec)
                ),
                transaction_count=Count("id"),
            )
            .order_by("-month")[:24]
        )
        return Response(
            [
                {
                    "year": r["month"].year,
                    "month": r["month"].month,
                    "quantity": r["quantity"] or Decimal("0"),
                    "value": round(r["value"] or Decimal("0"), 2),
                    "transaction_count": r["transaction_count"],
                }
                for r in rows
            ]
        )

    MOVEMENT_ROW_LIMIT = 2000

    @action(detail=True, methods=["get"])
    def movements(self, request, pk=None):
        """
        Manual §3.3 [334.htm] Stock Movements for one item, oldest first, with
        a running quantity balance.

        ?date_from= (default: 1st of the current month) &date_to= (default today)

        balance_bfwd is the quantity on hand at the start of date_from, derived
        backwards from the current quantity_on_hand by un-applying every
        movement dated on/after date_from (net = quantity_in - quantity_out).
        """
        from datetime import date

        item = self.get_object()
        today = timezone.localdate()
        try:
            date_from = (
                date.fromisoformat(request.query_params["date_from"])
                if request.query_params.get("date_from")
                else today.replace(day=1)
            )
            date_to = (
                date.fromisoformat(request.query_params["date_to"])
                if request.query_params.get("date_to")
                else today
            )
        except ValueError:
            raise DRFValidationError("Dates must be YYYY-MM-DD.")

        txs = item.transactions.order_by()
        net = Sum(F("quantity_in") - F("quantity_out"))
        since_from = txs.filter(transaction_date__gte=date_from).aggregate(n=net)["n"]
        balance = item.quantity_on_hand - (since_from or Decimal("0"))
        balance_bfwd = balance

        in_range = list(
            txs.filter(transaction_date__gte=date_from, transaction_date__lte=date_to)
            .select_related("debtor", "supplier")
            .order_by("transaction_date", "transaction_time", "id")[
                : self.MOVEMENT_ROW_LIMIT
            ]
        )
        labels = dict(StockTransaction.TRANSACTION_TYPES)
        rows = []
        for tx in in_range:
            balance += tx.quantity_in - tx.quantity_out
            counterparty = (
                tx.debtor.dname
                if tx.debtor_id
                else tx.supplier.name if tx.supplier_id else ""
            )
            rows.append(
                {
                    "id": tx.id,
                    "transaction_date": tx.transaction_date,
                    "transaction_time": tx.transaction_time,
                    "transaction_type": tx.transaction_type,
                    "details": " · ".join(
                        p
                        for p in (
                            labels.get(tx.transaction_type, tx.transaction_type),
                            counterparty,
                            f"Station {tx.station_number}" if tx.station_number else "",
                            tx.comments or "",
                        )
                        if p
                    ),
                    "transaction_number": tx.transaction_number,
                    "quantity_in": tx.quantity_in,
                    "quantity_out": tx.quantity_out,
                    "balance": balance,
                    "unit_cost": tx.unit_cost,
                    "unit_price": tx.unit_price,
                }
            )
        return Response(
            {
                "stock_code": item.stock_code,
                "description": item.description,
                "date_from": date_from,
                "date_to": date_to,
                "balance_bfwd": balance_bfwd,
                "total_in": sum((r["quantity_in"] for r in rows), Decimal("0")),
                "total_out": sum((r["quantity_out"] for r in rows), Decimal("0")),
                "balance_cfwd": balance,
                "truncated": len(in_range) == self.MOVEMENT_ROW_LIMIT,
                "rows": rows,
            }
        )

    @action(detail=True, methods=["get"], url_path="monthly-stats")
    def monthly_stats(self, request, pk=None):
        item = self.get_object()
        qs = item.monthly_stats.order_by("-year", "-month")
        return Response(StockMonthlyStatisticSerializer(qs, many=True).data)

    @action(detail=True, methods=["get"], url_path="debtor-breakdown")
    def debtor_breakdown(self, request, pk=None):
        """Sales of this item grouped by debtor (Stock Item History's Debtor split)."""
        item = self.get_object()
        rows = (
            item.transactions.filter(
                transaction_type__in=["SALE", "SALE_RETURN"], debtor__isnull=False
            )
            # StockTransaction.Meta.ordering ("-transaction_date", "-id")
            # would otherwise leak into the GROUP BY below and fragment
            # each debtor into one row per transaction instead of one
            # summed row.
            .order_by()
            .values("debtor_id", "debtor__dname")
            .annotate(
                total_quantity=Sum("quantity_out") - Sum("quantity_in"),
                total_value=Sum(
                    Case(
                        When(transaction_type="SALE_RETURN", then=-F("value")),
                        default=F("value"),
                        output_field=DecimalField(max_digits=14, decimal_places=4),
                    )
                ),
            )
            .order_by("-total_value")
        )
        return Response(list(rows))

    @action(detail=True, methods=["get"], url_path="used-in-bundles")
    def used_in_bundles(self, request, pk=None):
        """Reverse lookup: which packs/bundles use this item as an ingredient, and how much."""
        item = self.get_object()
        rows = item.used_in_bundles.select_related("pack_bundle__stock_item")
        data = [
            {
                "pack_bundle_stock_code": row.pack_bundle.stock_item.stock_code,
                "pack_bundle_description": row.pack_bundle.stock_item.description,
                "quantity_required": row.quantity,
                "cost_at_creation": row.cost_at_creation,
            }
            for row in rows
        ]
        return Response(data)

    # Decimal type for stock-level annotations (QOH x cost can exceed field precision).
    _LEVEL_DEC = DecimalField(max_digits=20, decimal_places=4)

    def _with_available(self, qs):
        """Annotate available_qty = max(0, QOH - allocated - sale orders), as StockItem.available_quantity."""
        dec = self._LEVEL_DEC
        return qs.annotate(
            available_qty=Greatest(
                ExpressionWrapper(
                    F("quantity_on_hand")
                    - F("quantity_allocated")
                    - F("quantity_sale_order"),
                    output_field=dec,
                ),
                Value(Decimal("0"), output_field=dec),
                output_field=dec,
            )
        )

    def _low_stock_qs(self):
        """Active items needing reorder (StockItem.needs_reordering, in SQL)."""
        return self._with_available(self.get_queryset()).filter(
            is_active=True, available_qty__lte=F("reorder_quantity")
        )

    @action(detail=False, methods=["get"], url_path="low-stock")
    def low_stock(self, request):
        """
        Items where available quantity <= reorder quantity.
        ?search=<code/description/barcode/supplier code substring>
        ?level=critical (qoh<=0) | low (qoh>0)
        ?all=true  unpaginated (CSV export)
        Paginated responses also carry `summary` for the unfiltered list.
        """
        dec = self._LEVEL_DEC
        base = self._low_stock_qs()
        summary = base.aggregate(
            total_items=Count("pk"),
            out_of_stock_count=Count("pk", filter=Q(quantity_on_hand__lte=0)),
            low_stock_count=Count("pk", filter=Q(quantity_on_hand__gt=0)),
            reorder_value=Coalesce(
                Sum(
                    ExpressionWrapper(
                        Greatest(
                            ExpressionWrapper(
                                F("reorder_quantity") - F("available_qty"),
                                output_field=dec,
                            ),
                            Value(Decimal("0"), output_field=dec),
                            output_field=dec,
                        )
                        * F("cost_price"),
                        output_field=dec,
                    )
                ),
                Value(Decimal("0"), output_field=dec),
            ),
        )
        summary["reorder_value"] = float(summary["reorder_value"])

        items = base
        search = (request.query_params.get("search") or "").strip()
        if search:
            items = items.filter(
                Q(stock_code__icontains=search)
                | Q(description__icontains=search)
                | Q(barcode__icontains=search)
                | Q(supplier_code__icontains=search)
            )
        level = request.query_params.get("level")
        if level == "critical":
            items = items.filter(quantity_on_hand__lte=0)
        elif level == "low":
            items = items.filter(quantity_on_hand__gt=0)
        items = items.order_by("stock_code")

        if request.query_params.get("all") in ("1", "true"):
            return Response(StockItemListSerializer(items, many=True).data)

        page = self.paginate_queryset(items)
        if page is not None:
            response = self.get_paginated_response(
                StockItemListSerializer(page, many=True).data
            )
            response.data["summary"] = summary
            return response
        return Response(StockItemListSerializer(items, many=True).data)

    @action(detail=False, methods=["get"])
    def summary(self, request):
        """
        Live headline figures for the stock reports dashboard.
        Low stock uses the same rule as /low-stock/ (available <= reorder qty,
        active items only); stock value is QOH x last cost (cost_price).
        """
        dec = self._LEVEL_DEC
        qs = self._with_available(self.get_queryset())
        active = Q(is_active=True)
        agg = qs.aggregate(
            total_items=Count("pk"),
            active_items=Count("pk", filter=active),
            low_stock_count=Count(
                "pk", filter=active & Q(available_qty__lte=F("reorder_quantity"))
            ),
            out_of_stock_count=Count("pk", filter=active & Q(quantity_on_hand__lte=0)),
            total_value=Coalesce(
                Sum(
                    ExpressionWrapper(
                        F("quantity_on_hand") * F("cost_price"), output_field=dec
                    )
                ),
                Value(Decimal("0"), output_field=dec),
            ),
        )
        agg["inactive_items"] = agg["total_items"] - agg["active_items"]
        agg["total_value"] = float(agg["total_value"])
        agg["generated_at"] = timezone.now().isoformat()
        return Response(agg)

    @action(detail=False, methods=["get"], url_path="needs-reorder")
    def needs_reorder(self, request):
        return self.low_stock(request)

    @action(detail=False, methods=["get"], url_path="valuation-report")
    def valuation_report(self, request):
        """
        Parameterized stock valuation. ?code_from=&code_to=&department=
        &cost_basis=last|average (default last -> cost_price)&ordering=
        """
        cost_basis = request.query_params.get("cost_basis", "last")
        cost_field = "average_cost" if cost_basis == "average" else "cost_price"

        qs = self.filter_queryset(self.get_queryset()).select_related("department")
        rows = []
        total_value = Decimal("0")
        for item in qs:
            unit_cost = getattr(item, cost_field)
            value = item.quantity_on_hand * unit_cost
            total_value += value
            rows.append(
                {
                    "stock_code": item.stock_code,
                    "description": item.description,
                    "department_id": item.department_id,
                    "department_name": (
                        item.department.name if item.department_id else None
                    ),
                    "quantity_on_hand": item.quantity_on_hand,
                    "cost_basis": cost_basis,
                    "unit_cost": unit_cost,
                    "value": value,
                }
            )
        return Response(
            {"cost_basis": cost_basis, "total_value": total_value, "items": rows}
        )

    @action(
        detail=True,
        methods=["post"],
        url_path="adjust-stock",
        permission_classes=[IsAuthenticated, IsStockMover],
    )
    def adjust_stock(self, request, pk=None):
        """
        Manual stock adjustment.
        Body: { "quantity": <signed float>, "comments": "..." }
        Positive quantity = stock in; negative = stock out.
        """
        item = self.get_object()
        qty = request.data.get("quantity")
        if qty is None:
            return Response(
                {"error": "quantity is required."}, status=status.HTTP_400_BAD_REQUEST
            )
        try:
            qty = float(qty)
        except (TypeError, ValueError):
            return Response(
                {"error": "quantity must be a number."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if qty == 0:
            return Response(
                {"error": "quantity must be non-zero."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        tx_data = {
            "transaction_type": "ADJUSTMENT",
            "stock_item": item.stock_code,
            "transaction_date": timezone.now().date(),
            "quantity_in": max(qty, 0),
            "quantity_out": max(-qty, 0),
            "quantity_balance": float(item.quantity_on_hand) + qty,
            "unit_cost": float(item.average_cost),
            "comments": request.data.get("comments", "Manual adjustment"),
        }
        serializer = StockTransactionSerializer(data=tx_data)
        serializer.is_valid(raise_exception=True)
        serializer.save(created_by=request.user.username)

        # Plain arithmetic, not F("quantity_on_hand") + qty: StockItem's
        # pre_save signal (validate_qty_allocation) reads
        # instance.quantity_on_hand directly, and an unresolved F()
        # expression there isn't a concrete Decimal yet, which crashes
        # every call to this action with a TypeError.
        item.quantity_on_hand = item.quantity_on_hand + Decimal(str(qty))
        item.save(update_fields=["quantity_on_hand"])

        return Response(
            {
                "message": f"Stock adjusted by {qty}.",
                "new_quantity_on_hand": item.quantity_on_hand,
                "transaction": serializer.data,
            }
        )


# ─────────────────────────────────────────────
# SpecialDeal
# ─────────────────────────────────────────────


class SpecialDealViewSet(
    ModuleFunctionPermissionMixin, ShopFilterMixin, viewsets.ModelViewSet
):
    access_module = "stock_control"
    action_function_types = {
        "create": "MAINTENANCE",
        "update": "MAINTENANCE",
        "partial_update": "MAINTENANCE",
        # No TRANSACTIONS/MAINTENANCE keyword matches "bulk_department", so
        # the generic heuristic would default a POST like this to
        # MAINTENANCE — which CASHIER never gets — contradicting this
        # action's own IsStockMover permission_classes below, which already
        # allows CASHIER.
        "bulk_department": "TRANSACTIONS",
    }
    queryset = SpecialDeal.objects.select_related("stock_item")
    serializer_class = SpecialDealSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.OrderingFilter]
    filterset_fields = ["stock_item", "is_active"]
    ordering_fields = ["start_date", "end_date"]

    @action(detail=False, methods=["get"], url_path="active-today")
    def active_today(self, request):
        """Return all special deals valid today."""
        today = timezone.now().date()
        qs = SpecialDeal.objects.filter(
            start_date__lte=today, end_date__gte=today, is_active=True
        ).select_related("stock_item")
        return Response(SpecialDealSerializer(qs, many=True).data)

    # DecimalField(max_digits=5, decimal_places=2) on special_markup_1/2/3
    MARKUP_FIELD_LIMIT = Decimal("999.99")

    @action(
        detail=False,
        methods=["post"],
        url_path="bulk-department",
        permission_classes=[IsAuthenticated, IsStockMover],
    )
    def bulk_department(self, request):
        """
        Create a SpecialDeal for every active stock item in a department,
        each priced by adjusting THAT item's own current selling prices —
        mirrors the manual per-item flow, applied department-wide in one
        call rather than one row at a time.

        Body: { department, start_date, end_date,
                increase_decrease: '+'|'-', percentage_rand: 'P'|'R',
                amount }
        'P' applies amount as a percentage of each item's own price;
        'R' applies amount as a flat Rand value across all items.
        """
        department_id = request.data.get("department")
        start_date = request.data.get("start_date")
        end_date = request.data.get("end_date")
        increase_decrease = request.data.get("increase_decrease")
        percentage_rand = request.data.get("percentage_rand")

        errors = {}
        if not department_id:
            errors["department"] = "This field is required."
        if not start_date:
            errors["start_date"] = "This field is required."
        if not end_date:
            errors["end_date"] = "This field is required."
        if increase_decrease not in ("+", "-"):
            errors["increase_decrease"] = "Must be '+' or '-'."
        if percentage_rand not in ("P", "R"):
            errors["percentage_rand"] = "Must be 'P' or 'R'."
        try:
            amount = Decimal(str(request.data.get("amount")))
        except (TypeError, ValueError, InvalidOperation):
            errors["amount"] = "Must be a number."
        if errors:
            return Response(errors, status=status.HTTP_400_BAD_REQUEST)

        items = StockItem.objects.filter(department_id=department_id, is_active=True)
        if not items.exists():
            return Response(
                {"error": "No active stock items found in that department."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        sign = Decimal("1") if increase_decrease == "+" else Decimal("-1")
        deals = []
        for item in items:
            prices = {}
            for level in (1, 2, 3):
                base = getattr(item, f"selling_price_{level}")
                delta = (
                    (base * amount / Decimal("100"))
                    if percentage_rand == "P"
                    else amount
                )
                prices[level] = max(Decimal("0"), base + sign * delta)

            markups = {}
            for level in (1, 2, 3):
                if item.cost_price > 0:
                    raw = ((prices[level] - item.cost_price) / item.cost_price) * 100
                    markups[level] = max(
                        -self.MARKUP_FIELD_LIMIT, min(self.MARKUP_FIELD_LIMIT, raw)
                    )
                else:
                    markups[level] = Decimal("0")

            deals.append(
                SpecialDeal(
                    stock_item=item,
                    special_cost_price=item.cost_price,
                    special_selling_price_1=prices[1],
                    special_selling_price_2=prices[2],
                    special_selling_price_3=prices[3],
                    special_markup_1=markups[1],
                    special_markup_2=markups[2],
                    special_markup_3=markups[3],
                    start_date=start_date,
                    end_date=end_date,
                    is_active=True,
                )
            )

        with transaction.atomic():
            SpecialDeal.objects.bulk_create(deals)

        return Response(
            {
                "message": f"Created {len(deals)} special deal(s) for department {department_id}.",
                "count": len(deals),
            },
            status=status.HTTP_201_CREATED,
        )


# ─────────────────────────────────────────────
# FuturePricing
# ─────────────────────────────────────────────


class FuturePricingViewSet(
    ModuleFunctionPermissionMixin, ShopFilterMixin, viewsets.ModelViewSet
):
    access_module = "stock_control"
    action_function_types = {
        "create": "MAINTENANCE",
        "update": "MAINTENANCE",
        "partial_update": "MAINTENANCE",
    }
    queryset = FuturePricing.objects.select_related("stock_item")
    serializer_class = FuturePricingSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.OrderingFilter]
    filterset_fields = ["stock_item", "is_applied"]
    ordering_fields = ["effective_date"]

    @action(detail=True, methods=["post"], url_path="apply")
    def apply(self, request, pk=None):
        """Apply future pricing to the stock item immediately."""
        fp = self.get_object()
        if fp.is_applied:
            return Response(
                {"error": "Already applied."}, status=status.HTTP_400_BAD_REQUEST
            )
        fp.apply()
        return Response(
            {
                "message": "Future pricing applied.",
                "stock_code": fp.stock_item.stock_code,
            }
        )


# ─────────────────────────────────────────────
# ShrinkWrap
# ─────────────────────────────────────────────


class ShrinkWrapViewSet(
    ModuleFunctionPermissionMixin, ShopFilterMixin, viewsets.ModelViewSet
):
    access_module = "stock_control"
    action_function_types = {
        "create": "MAINTENANCE",
        "update": "MAINTENANCE",
        "partial_update": "MAINTENANCE",
    }
    queryset = ShrinkWrap.objects.select_related("shrink_pack_code", "bulk_pack_code")
    serializer_class = ShrinkWrapSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend]
    filterset_fields = ["shrink_pack_code", "bulk_pack_code"]


# ─────────────────────────────────────────────
# PackBundle
# ─────────────────────────────────────────────


class PackBundleViewSet(
    ModuleFunctionPermissionMixin, ShopFilterMixin, viewsets.ModelViewSet
):
    access_module = "stock_control"
    action_function_types = {
        "create": "MAINTENANCE",
        "update": "MAINTENANCE",
        "partial_update": "MAINTENANCE",
    }
    queryset = PackBundle.objects.prefetch_related("ingredients__ingredient_stock")
    serializer_class = PackBundleSerializer
    permission_classes = [IsAuthenticated]

    @action(detail=True, methods=["post"], url_path="recalculate-cost")
    def recalculate_cost(self, request, pk=None):
        bundle = self.get_object()
        total = bundle.calculate_total_cost()
        return Response({"total_cost": total})


class PackBundleIngredientViewSet(
    ModuleFunctionPermissionMixin, ShopFilterMixin, viewsets.ModelViewSet
):
    access_module = "stock_control"
    action_function_types = {
        "create": "MAINTENANCE",
        "update": "MAINTENANCE",
        "partial_update": "MAINTENANCE",
    }
    queryset = PackBundleIngredient.objects.select_related("ingredient_stock")
    serializer_class = PackBundleIngredientSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend]
    filterset_fields = ["pack_bundle", "ingredient_stock"]


# ─────────────────────────────────────────────
# StockTransaction
# ─────────────────────────────────────────────


def sale_department_q(department_id):
    """
    Lines whose sales department is `department_id`. Sale lines posted from
    POS before the department was stamped on them carry none, so those fall
    back to the stock item's department.
    """
    return Q(department_id=department_id) | Q(
        department__isnull=True, stock_item__department_id=department_id
    )


class StockTransactionFilter(django_filters.FilterSet):
    department = django_filters.NumberFilter(method="filter_department")
    # Partial stock code / description / barcode match (stock_item is exact).
    item_search = django_filters.CharFilter(method="filter_item_search")

    class Meta:
        model = StockTransaction
        fields = [
            "stock_item",
            "transaction_type",
            "transaction_date",
            "debtor",
            "supplier",
        ]

    def filter_department(self, queryset, name, value):
        return queryset.filter(sale_department_q(value))

    def filter_item_search(self, queryset, name, value):
        value = (value or "").strip()
        if not value:
            return queryset
        return queryset.filter(
            Q(stock_item__stock_code__icontains=value)
            | Q(stock_item__description__icontains=value)
            | Q(stock_item__barcode__icontains=value)
        )


class StockTransactionViewSet(
    ModuleFunctionPermissionMixin, ShopFilterMixin, viewsets.ModelViewSet
):
    """
    CRUD for stock transactions.

    INCOMING/RETURN/MANUFACTURE creates are delegated to
    StockTransactionService, which moves quantity_on_hand atomically as
    part of the same request — posting one of these types through the
    plain serializer (as every other transaction type still does) would
    create the record without ever touching stock. Writes require
    IsStockMover, matching every other stock-moving action in this app.
    """

    access_module = "stock_control"
    queryset = StockTransaction.objects.select_related(
        "stock_item", "department", "tax_code", "debtor", "supplier"
    )
    serializer_class = StockTransactionSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.OrderingFilter]
    filterset_class = StockTransactionFilter
    ordering_fields = ["transaction_date", "id"]
    ordering = ["-transaction_date", "-id"]

    STOCK_MOVING_TYPES = ("INCOMING", "RETURN", "MANUFACTURE")

    def get_permissions(self):
        if self.action == "create":
            return [IsAuthenticated(), IsStockMover()]
        return [IsAuthenticated()]

    def perform_create(self, serializer):
        data = serializer.validated_data
        tx_type = data.get("transaction_type")
        username = self.request.user.username

        if tx_type not in self.STOCK_MOVING_TYPES:
            serializer.save(created_by=username)
            return

        try:
            if tx_type == "INCOMING":
                tx = StockTransactionService.create_incoming_transaction(
                    stock_item=data["stock_item"],
                    quantity=data.get("quantity_in") or 0,
                    unit_cost=data.get("unit_cost") or 0,
                    supplier=data.get("supplier"),
                    comments=data.get("comments", "") or "",
                    transaction_date=data.get("transaction_date"),
                    created_by=username,
                )
            elif tx_type == "RETURN":
                tx = StockTransactionService.create_return_transaction(
                    stock_item=data["stock_item"],
                    quantity=data.get("quantity_out") or 0,
                    unit_cost=data.get("unit_cost") or 0,
                    supplier=data.get("supplier"),
                    comments=data.get("comments", "") or "",
                    transaction_date=data.get("transaction_date"),
                    created_by=username,
                )
            else:  # MANUFACTURE
                tx = StockTransactionService.create_manufacture_transaction(
                    bundle_stock_item=data["stock_item"],
                    quantity=data.get("quantity_in") or 0,
                    unit_cost=data.get("unit_cost") or None,
                    comments=data.get("comments", "") or "",
                    transaction_date=data.get("transaction_date"),
                    created_by=username,
                )
        except ValueError as e:
            raise DRFValidationError(str(e))
        serializer.instance = tx

    def get_queryset(self):
        qs = super().get_queryset()
        date_from = self.request.query_params.get("date_from")
        date_to = self.request.query_params.get("date_to")
        if date_from:
            qs = qs.filter(transaction_date__gte=date_from)
        if date_to:
            qs = qs.filter(transaction_date__lte=date_to)
        return qs

    # ── Enquiry aggregations ────────────────────────────────────────────
    # All reuse filter_queryset(get_queryset()) so date_from/date_to (from
    # get_queryset above) and department/debtor/supplier/stock_item (from
    # filterset_fields) are already available on every one of these for
    # free, on top of the type filter each applies itself.
    #
    # Every aggregation calls .order_by() before .values(): the view default
    # ordering ("-transaction_date", "-id") would otherwise leak into the
    # GROUP BY and fragment each group into one row per transaction.

    _AGG_DEC = DecimalField(max_digits=18, decimal_places=4)
    # Sales enquiries net customer returns off sales.
    _SALES_TYPES = ("SALE", "SALE_RETURN")
    # Net quantity sold: SALE lines carry quantity_out, SALE_RETURN quantity_in.
    _NET_QTY = ExpressionWrapper(
        F("quantity_out") - F("quantity_in"), output_field=_AGG_DEC
    )
    # Cost of a sale line = unit cost x net quantity sold.
    _COST_OF_SALE = ExpressionWrapper(
        F("unit_cost") * (F("quantity_out") - F("quantity_in")),
        output_field=_AGG_DEC,
    )
    # Sales value; a return's value is stored positive, so negate it.
    _NET_VALUE = Case(
        When(transaction_type="SALE_RETURN", then=-F("value")),
        default=F("value"),
        output_field=_AGG_DEC,
    )
    # Sales department, falling back to the item's (see sale_department_q).
    _SALE_DEPT = {
        "dept_id": Coalesce("department_id", "stock_item__department_id"),
        "dept_name": Coalesce("department__name", "stock_item__department__name"),
    }
    # Purchase line (exclusive) = unit cost x quantity received.
    _PURCHASE_EXCL = ExpressionWrapper(
        F("unit_cost") * F("quantity_in"), output_field=_AGG_DEC
    )

    @classmethod
    def _sales_aggregates(cls):
        """Sum kwargs shared by every sales aggregation: net qty, value, cost."""
        return {
            "total_quantity": Sum(cls._NET_QTY),
            "total_value": Sum(cls._NET_VALUE),
            "total_cost": Sum(cls._COST_OF_SALE),
        }

    @staticmethod
    def _dec(value):
        return value if value is not None else Decimal("0")

    @classmethod
    def _add_profit(cls, row):
        """Adds gross_profit and gross_profit_pct (GP as % of sales value)."""
        value = cls._dec(row.get("total_value"))
        cost = cls._dec(row.get("total_cost"))
        row["total_value"] = value
        row["total_cost"] = cost
        row["total_quantity"] = cls._dec(row.get("total_quantity"))
        row["gross_profit"] = value - cost
        row["gross_profit_pct"] = (
            round(float((value - cost) / value) * 100, 2) if value else 0.0
        )
        return row

    @staticmethod
    def _pct(part, whole):
        return round(float(part / whole) * 100, 2) if whole else 0.0

    @staticmethod
    def _int_param(request, name, default=None):
        raw = request.query_params.get(name)
        if raw in (None, ""):
            return default
        try:
            return int(raw)
        except (TypeError, ValueError):
            raise DRFValidationError({name: "Must be a whole number."})

    def _sales_qs(self, request):
        """
        SALE and SALE_RETURN transactions (returns net off via
        _sales_aggregates) with ?item_supplier= (the stock item's supplier).
        """
        qs = self.filter_queryset(self.get_queryset()).filter(
            transaction_type__in=self._SALES_TYPES
        )
        item_supplier = request.query_params.get("item_supplier")
        if item_supplier:
            qs = qs.filter(stock_item__supplier_id=item_supplier)
        return qs.order_by()

    @action(detail=False, methods=["get"], url_path="stock-contribution")
    def stock_contribution(self, request):
        """Each item's share of total SALE value. ?department=&date_from=&date_to="""
        rows = [
            self._add_profit(r)
            for r in self._sales_qs(request)
            .values("stock_item_id", "stock_item__description")
            .annotate(**self._sales_aggregates())
            .order_by("-total_value")
        ]
        grand_total = sum(r["total_value"] for r in rows) or Decimal("1")
        for r in rows:
            r["contribution_pct"] = round(
                float(r["total_value"] / grand_total) * 100, 2
            )
        return Response(rows)

    @action(detail=False, methods=["get"], url_path="contribution-analysis")
    def contribution_analysis(self, request):
        """
        Manual §3.3 [335.htm] Stock Contribution, three options:

        ?mode=department_holding  Departmental Sales and Stock Holding.
              &valuation=C|S        Cost or Selling price valuation (default S)
              &include_negative=Y|N Include items with negative QOH in the
                                    value-on-hand column (default Y)
        ?mode=department_units    Sales Units by Department
        ?mode=supplier_units      Sales Units by Supplier (stock item's supplier)

        All modes accept ?date_from=&date_to=.
        """
        mode = request.query_params.get("mode", "department_holding")
        qs = self._sales_qs(request)

        if mode == "department_holding":
            return Response(self._department_holding(request, qs))

        if mode == "department_units":
            qs = qs.annotate(**self._SALE_DEPT)
            group = ("dept_id", "dept_name")
        elif mode == "supplier_units":
            group = ("stock_item__supplier_id", "stock_item__supplier__name")
        else:
            raise DRFValidationError(
                {
                    "mode": "Must be department_holding, department_units "
                    "or supplier_units."
                }
            )

        rows = [
            self._add_profit(r)
            for r in qs.values(*group)
            .annotate(**self._sales_aggregates())
            .order_by("-total_value")
        ]
        totals = self._add_profit(
            {
                "total_quantity": sum(r["total_quantity"] for r in rows),
                "total_value": sum(r["total_value"] for r in rows),
                "total_cost": sum(r["total_cost"] for r in rows),
            }
        )
        for r in rows:
            r["id"] = r.pop(group[0])
            r["name"] = r.pop(group[1]) or "Unassigned"
            r["pct_of_quantity"] = self._pct(
                r["total_quantity"], totals["total_quantity"]
            )
            r["pct_of_value"] = self._pct(r["total_value"], totals["total_value"])
            r["pct_of_profit"] = self._pct(r["gross_profit"], totals["gross_profit"])
        return Response({"mode": mode, "rows": rows, "totals": totals})

    def _department_holding(self, request, sales_qs):
        valuation = request.query_params.get("valuation", "S").upper()
        if valuation not in ("C", "S"):
            raise DRFValidationError({"valuation": "Must be C or S."})
        include_negative = (
            request.query_params.get("include_negative", "Y").upper() != "N"
        )

        sold = {
            r["dept_id"]: r
            for r in sales_qs.annotate(**self._SALE_DEPT)
            .values("dept_id", "dept_name")
            .annotate(**self._sales_aggregates())
        }

        price_field = "cost_price" if valuation == "C" else "selling_price_1"
        items = StockItem.objects.filter(is_active=True)
        if not include_negative:
            items = items.filter(quantity_on_hand__gte=0)
        on_hand = {
            r["department_id"]: r
            for r in items.order_by()
            .values("department_id", "department__name")
            .annotate(
                value_on_hand=Sum(
                    ExpressionWrapper(
                        F("quantity_on_hand") * F(price_field),
                        output_field=self._AGG_DEC,
                    )
                )
            )
        }

        rows = []
        for dept_id in set(sold) | set(on_hand):
            s = sold.get(dept_id, {})
            h = on_hand.get(dept_id, {})
            value_sold = self._dec(
                s.get("total_cost") if valuation == "C" else s.get("total_value")
            )
            rows.append(
                {
                    "id": dept_id,
                    "name": s.get("dept_name")
                    or h.get("department__name")
                    or "Unassigned",
                    "value_sold": value_sold,
                    "value_on_hand": self._dec(h.get("value_on_hand")),
                }
            )
        total_sold = sum(r["value_sold"] for r in rows)
        total_on_hand = sum(r["value_on_hand"] for r in rows)
        for r in rows:
            r["pct_of_sold"] = self._pct(r["value_sold"], total_sold)
            r["pct_of_on_hand"] = self._pct(r["value_on_hand"], total_on_hand)
        rows.sort(key=lambda r: r["value_sold"], reverse=True)
        return {
            "mode": "department_holding",
            "valuation": valuation,
            "include_negative": include_negative,
            "rows": rows,
            "totals": {"value_sold": total_sold, "value_on_hand": total_on_hand},
        }

    @action(detail=False, methods=["get"], url_path="sales-by-department")
    def sales_by_department(self, request):
        """Net sales grouped by department. ?date_from=&date_to="""
        rows = (
            self._sales_qs(request)
            .annotate(**self._SALE_DEPT)
            .values("dept_id", "dept_name")
            .annotate(**self._sales_aggregates())
            .order_by("-total_value")
        )
        result = []
        for r in rows:
            r = self._add_profit(r)
            r["department_id"] = r.pop("dept_id")
            r["department__name"] = r.pop("dept_name")
            result.append(r)
        return Response(result)

    def _monthly(self, qs):
        """{month: row} of SALE aggregates bucketed by calendar month."""
        return {
            r["month"]: self._add_profit(r)
            for r in qs.annotate(month=ExtractMonth("transaction_date"))
            .values("month")
            .annotate(**self._sales_aggregates())
        }

    def _monthly_series(self, scoped, overall):
        """
        12 calendar-month rows for `scoped`, each with its share of the
        same month in `overall`, plus YTD totals.
        """
        empty = {"total_quantity": 0, "total_value": 0, "total_cost": 0}
        months = []
        for m in range(1, 13):
            row = scoped.get(m) or self._add_profit(dict(empty))
            all_row = overall.get(m) or self._add_profit(dict(empty))
            months.append(
                {
                    "month": m,
                    **{
                        k: row[k]
                        for k in ("total_quantity", "total_value", "total_cost")
                    },
                    "gross_profit": row["gross_profit"],
                    "gross_profit_pct": row["gross_profit_pct"],
                    "pct_of_total_sales": self._pct(
                        row["total_value"], all_row["total_value"]
                    ),
                }
            )
        ytd = self._add_profit(
            {
                k: sum(m[k] for m in months)
                for k in ("total_quantity", "total_value", "total_cost")
            }
        )
        overall_ytd = sum(self._dec(r["total_value"]) for r in overall.values())
        ytd["pct_of_total_sales"] = self._pct(ytd["total_value"], overall_ytd)
        return months, ytd

    @action(detail=False, methods=["get"], url_path="sales-by-department-monthly")
    def sales_by_department_monthly(self, request):
        """
        Manual §3.3 [337.htm] Sales Departments: calendar-month analysis and
        YTD for one department (?department=) or all, with each month's
        share of total sales. ?year= (default current year).
        """
        year = self._int_param(request, "year", timezone.localdate().year)
        # Department is applied here, not via filterset, so the "overall"
        # series stays unfiltered for the % ratio.
        department = request.query_params.get("department")
        base = (
            self.get_queryset()
            .filter(transaction_type__in=self._SALES_TYPES, transaction_date__year=year)
            .order_by()
        )
        overall = self._monthly(base)
        scoped = (
            self._monthly(base.filter(sale_department_q(department)))
            if department
            else overall
        )
        months, ytd = self._monthly_series(scoped, overall)
        return Response(
            {"year": year, "department": department, "months": months, "ytd": ytd}
        )

    @action(detail=False, methods=["get"], url_path="sales-purchase-statistics")
    def sales_purchase_statistics(self, request):
        """
        Manual §3.3 [337.htm] Sales Departments, Sales + Purchase statistics:
        every department's January–December performance for ?year=
        (default current year), plus all-department totals.

        Per month (totals: summed, opening = January's):
          sales_quantity / sales_value     net sales (returns netted)
          pct_of_total_sales               share of that month's
                                           all-department sales value
          purchase_quantity / _value       INCOMING at unit cost, less
                                           supplier RETURNs
          opening_quantity / opening_stock stock (value at cost) on the 1st
          sales_pct_opening_stock          sales_value as % of opening_stock

        Opening stock is rolled back from today's holding (QOH x cost price,
        grouped by the item's department) by netting off every stock movement
        dated on or after the 1st of that month, valued at the same cost.
        """
        year = self._int_param(request, "year", timezone.localdate().year)
        base = (
            self.get_queryset()
            .filter(transaction_date__gte=date(year, 1, 1))
            .order_by()
        )
        in_year = base.filter(transaction_date__year=year)
        month = ExtractMonth("transaction_date")
        dept_id = Coalesce("department_id", "stock_item__department_id")

        zero = Decimal("0")
        none = (zero, zero)

        def bucketed(qs, dept, value, quantity, roll_forward=False):
            """
            {dept: {month: [value, qty]}}. With roll_forward, rows after the
            selected year land in bucket 13 so they roll back every month.
            """
            out = defaultdict(lambda: defaultdict(lambda: [zero, zero]))
            ann = {"dept": dept, "month": month}
            if roll_forward:
                ann["yr"] = ExtractYear("transaction_date")
            for r in (
                qs.annotate(**ann)
                .values(*ann)
                .annotate(
                    v=Sum(value, output_field=self._AGG_DEC),
                    q=Sum(quantity, output_field=self._AGG_DEC),
                )
            ):
                m = 13 if roll_forward and r["yr"] != year else r["month"]
                cell = out[r["dept"]][m]
                cell[0] += self._dec(r["v"])
                cell[1] += self._dec(r["q"])
            return out

        def cell(src, d, m):
            return src[d][m] if d in src and m in src[d] else none

        net_in = F("quantity_in") - F("quantity_out")
        sales = bucketed(
            in_year.filter(transaction_type__in=self._SALES_TYPES),
            dept_id,
            self._NET_VALUE,
            self._NET_QTY,
        )
        purchases = bucketed(
            in_year.filter(transaction_type__in=("INCOMING", "RETURN")),
            dept_id,
            Case(
                When(transaction_type="INCOMING", then=self._PURCHASE_EXCL),
                default=-F("unit_cost") * F("quantity_out"),
                output_field=self._AGG_DEC,
            ),
            net_in,  # INCOMING carries quantity_in, RETURN quantity_out
        )
        # Every stock movement, valued at the item's current cost price.
        movements = bucketed(
            base,
            F("stock_item__department_id"),
            net_in * F("stock_item__cost_price"),
            net_in,
            roll_forward=True,
        )
        holding = {
            r["department_id"]: (self._dec(r["v"]), self._dec(r["q"]))
            for r in StockItem.objects.order_by()
            .values("department_id")
            .annotate(
                v=Sum(
                    ExpressionWrapper(
                        F("quantity_on_hand") * F("cost_price"),
                        output_field=self._AGG_DEC,
                    )
                ),
                q=Sum("quantity_on_hand"),
            )
        }

        def opening_series(d):
            # opening[m] = holding now - movements dated >= 1st of month m
            after_v, after_q = cell(movements, d, 13)
            now_v, now_q = holding.get(d, none)
            series = [none] * 12
            for m in range(12, 0, -1):
                mv, mq = cell(movements, d, m)
                after_v += mv
                after_q += mq
                series[m - 1] = (now_v - after_v, now_q - after_q)
            return series

        def add(pairs):
            pairs = list(pairs)
            return (sum((p[0] for p in pairs), zero), sum((p[1] for p in pairs), zero))

        month_totals = [add(cell(sales, d, m) for d in sales)[0] for m in range(1, 13)]
        year_total = sum(month_totals, zero)

        def build(sales_by_m, purch_by_m, opening):
            months = []
            for m in range(1, 13):
                s_v, s_q = sales_by_m(m)
                p_v, p_q = purch_by_m(m)
                o_v, o_q = opening[m - 1]
                months.append(
                    {
                        "month": m,
                        "sales_quantity": s_q,
                        "sales_value": s_v,
                        "pct_of_total_sales": self._pct(s_v, month_totals[m - 1]),
                        "purchase_quantity": p_q,
                        "purchase_value": round(p_v, 2),
                        "opening_quantity": o_q,
                        "opening_stock": round(o_v, 2),
                        "sales_pct_opening_stock": self._pct(s_v, o_v),
                    }
                )
            total_sales = sum((r["sales_value"] for r in months), zero)
            totals = {
                "sales_quantity": sum((r["sales_quantity"] for r in months), zero),
                "sales_value": total_sales,
                "pct_of_total_sales": self._pct(total_sales, year_total),
                "purchase_quantity": sum(
                    (r["purchase_quantity"] for r in months), zero
                ),
                "purchase_value": sum((r["purchase_value"] for r in months), zero),
                # Year's opening stock is January's.
                "opening_quantity": months[0]["opening_quantity"],
                "opening_stock": months[0]["opening_stock"],
                "sales_pct_opening_stock": self._pct(total_sales, opening[0][0]),
            }
            return months, totals

        dept_ids = set(sales) | set(purchases) | set(movements) | set(holding)
        names = {
            d.pk: (d.number, d.name)
            for d in SalesDepartment.objects.filter(pk__in=dept_ids - {None})
        }
        departments = []
        openings = {}
        for d in dept_ids:
            openings[d] = opening_series(d)
            months, totals = build(
                lambda m, d=d: cell(sales, d, m),
                lambda m, d=d: cell(purchases, d, m),
                openings[d],
            )
            if not any(
                r["sales_value"]
                or r["sales_quantity"]
                or r["purchase_value"]
                or r["purchase_quantity"]
                or r["opening_stock"]
                or r["opening_quantity"]
                for r in months
            ):
                continue
            number, name = names.get(d, (None, "Unassigned"))
            departments.append(
                {
                    "department_id": d,
                    "number": number,
                    "name": name,
                    "months": months,
                    "totals": totals,
                }
            )
        departments.sort(
            key=lambda r: (r["number"] is None, r["number"] or 0, r["name"])
        )

        all_opening = [add(openings[d][i] for d in openings) for i in range(12)]
        all_months, all_totals = build(
            lambda m: add(cell(sales, d, m) for d in sales),
            lambda m: add(cell(purchases, d, m) for d in purchases),
            all_opening,
        )
        return Response(
            {
                "year": year,
                "departments": departments,
                "all_departments": {"months": all_months, "totals": all_totals},
            }
        )

    @action(detail=False, methods=["get"], url_path="sales-trends")
    def sales_trends(self, request):
        """
        Manual §3.3 Sales Trends: calendar-month net sales (returns netted)
        for ?year= (default current year), all items or one ?stock_item=,
        each month alongside the previous year's for the trend.

        Built from stock transactions rather than StockMonthlyStatistic,
        which is only filled at period end and so lags live sales.
        """
        year = self._int_param(request, "year", timezone.localdate().year)
        stock_code = request.query_params.get("stock_item") or None
        item = None
        if stock_code:
            item = StockItem.objects.filter(stock_code=stock_code).first()
            if item is None:
                raise DRFValidationError({"stock_item": "Stock item not found."})

        def series(y):
            base = (
                self.get_queryset()
                .filter(
                    transaction_type__in=self._SALES_TYPES, transaction_date__year=y
                )
                .order_by()
            )
            overall = self._monthly(base)
            scoped = (
                self._monthly(base.filter(stock_item_id=stock_code))
                if stock_code
                else overall
            )
            return self._monthly_series(scoped, overall)

        months, ytd = series(year)
        prev_months, prev_ytd = series(year - 1)
        for m, p in zip(months, prev_months):
            m["previous_quantity"] = p["total_quantity"]
            m["previous_value"] = p["total_value"]
            m["value_change_pct"] = (
                self._pct(m["total_value"] - p["total_value"], p["total_value"])
                if p["total_value"]
                else None
            )
        return Response(
            {
                "year": year,
                "stock_item": stock_code,
                "description": item.description if item else None,
                "quantity_on_hand": item.quantity_on_hand if item else None,
                "months": months,
                "ytd": ytd,
                "previous_ytd": prev_ytd,
            }
        )

    @staticmethod
    def _salesman_names(usernames):
        """{username: display name} for the users who made the sales."""
        from django.contrib.auth import get_user_model

        names = {}
        try:
            for u in get_user_model().objects.filter(username__in=usernames):
                full = f"{u.first_name} {u.last_name}".strip()
                names[u.username] = full or u.username
        except (
            Exception
        ):  # noqa: BLE001  # nosec B110 - names are cosmetic; fall back to usernames
            pass
        return names

    @action(detail=False, methods=["get"], url_path="salesman-analysis")
    def salesman_analysis(self, request):
        """
        Manual §3.3 [338.htm] Salesman Enquiry. The salesman on a sale is the
        logged-in user who processed it (StockTransaction.created_by, stamped
        from the POS document's cashier). Sales with no user recorded are
        reported as "Unassigned".

        ?year=      (default current year)
        ?salesman=  username for the month-by-month series; "me" means the
                    requesting user. Omitted → only the per-salesman YTD summary.
        """
        year = self._int_param(request, "year", timezone.localdate().year)
        salesman = request.query_params.get("salesman") or None
        if salesman == "me":
            salesman = request.user.username
        base = (
            self.get_queryset()
            .filter(transaction_type__in=self._SALES_TYPES, transaction_date__year=year)
            .order_by()
        )

        summary = [
            self._add_profit(r)
            for r in base.values("created_by")
            .annotate(**self._sales_aggregates())
            .order_by("-total_value")
        ]
        names = self._salesman_names(
            [r["created_by"] for r in summary if r["created_by"]] + [salesman or ""]
        )
        # Jan..Dec net sales value per salesman, for the all-salesmen month grid.
        monthly_values = {}
        for r in (
            base.annotate(month=ExtractMonth("transaction_date"))
            .values("created_by", "month")
            .annotate(total_value=Sum(self._NET_VALUE))
        ):
            key = r["created_by"] or None
            series = monthly_values.setdefault(key, [Decimal("0")] * 12)
            series[r["month"] - 1] += self._dec(r["total_value"])

        total_value = sum(r["total_value"] for r in summary)
        for r in summary:
            username = r.pop("created_by") or None
            r["salesman"] = username
            r["name"] = names.get(username, username) if username else "Unassigned"
            r["pct_of_total_sales"] = self._pct(r["total_value"], total_value)
            r["monthly_values"] = monthly_values.get(username, [Decimal("0")] * 12)

        data = {"year": year, "salesmen": summary, "salesman": salesman}
        if salesman:
            overall = self._monthly(base)
            scoped = self._monthly(base.filter(created_by=salesman))
            months, ytd = self._monthly_series(scoped, overall)
            data.update(
                {
                    "salesman_name": names.get(salesman, salesman),
                    "months": months,
                    "ytd": ytd,
                }
            )
        return Response(data)

    @action(detail=False, methods=["get"], url_path="salesman-items")
    def salesman_items(self, request):
        """
        Salesman Performance by stock item: net quantity and value of each
        item sold, split by salesman (the user who processed the sale, see
        salesman_analysis). Feeds "items sold per salesman (values)" and
        "quantities per user for each stock item".

        ?year=        (default current year)
        ?month=       1-12 to restrict to one month; omitted → whole year
        ?salesman=    username ("me" = requesting user) to restrict to one
                      salesman; omitted → all salesmen
        ?department=  sales department id
        ?search=      partial stock code / description
        """
        year = self._int_param(request, "year", timezone.localdate().year)
        month = self._int_param(request, "month")
        if month is not None and not 1 <= month <= 12:
            raise DRFValidationError({"month": "Must be between 1 and 12."})
        salesman = request.query_params.get("salesman") or None
        if salesman == "me":
            salesman = request.user.username

        qs = (
            self.get_queryset()
            .filter(transaction_type__in=self._SALES_TYPES, transaction_date__year=year)
            .order_by()
        )
        if month:
            qs = qs.filter(transaction_date__month=month)
        department = request.query_params.get("department")
        if department:
            qs = qs.filter(sale_department_q(department))
        search = (request.query_params.get("search") or "").strip()
        if search:
            qs = qs.filter(
                Q(stock_item__stock_code__icontains=search)
                | Q(stock_item__description__icontains=search)
            )
        if salesman:
            qs = qs.filter(created_by=salesman)

        items = {}
        salesmen = {}
        for r in qs.values(
            "stock_item_id", "stock_item__description", "created_by"
        ).annotate(**self._sales_aggregates()):
            r = self._add_profit(r)
            key = r["created_by"] or ""
            item = items.get(r["stock_item_id"])
            if item is None:
                item = items[r["stock_item_id"]] = {
                    "stock_item_id": r["stock_item_id"],
                    "description": r["stock_item__description"],
                    "total_quantity": Decimal("0"),
                    "total_value": Decimal("0"),
                    "total_cost": Decimal("0"),
                    "by_salesman": {},
                }
            for k in ("total_quantity", "total_value", "total_cost"):
                item[k] += r[k]
            cell = item["by_salesman"].setdefault(
                key, {"quantity": Decimal("0"), "value": Decimal("0")}
            )
            cell["quantity"] += r["total_quantity"]
            cell["value"] += r["total_value"]
            col = salesmen.setdefault(
                key, {"total_quantity": Decimal("0"), "total_value": Decimal("0")}
            )
            col["total_quantity"] += r["total_quantity"]
            col["total_value"] += r["total_value"]

        names = self._salesman_names([k for k in salesmen if k] + [salesman or ""])
        grand_value = sum(c["total_value"] for c in salesmen.values())
        columns = sorted(
            (
                {
                    "key": k,
                    "salesman": k or None,
                    "name": names.get(k, k) if k else "Unassigned",
                    **c,
                    "pct_of_total_sales": self._pct(c["total_value"], grand_value),
                }
                for k, c in salesmen.items()
            ),
            key=lambda c: (-c["total_value"], c["name"]),
        )

        rows = sorted(
            (self._add_profit(i) for i in items.values()),
            key=lambda i: (-i["total_value"], i["stock_item_id"]),
        )
        for row in rows:
            row["pct_of_total_sales"] = self._pct(row["total_value"], grand_value)

        totals = self._add_profit(
            {
                k: sum((i[k] for i in rows), Decimal("0"))
                for k in ("total_quantity", "total_value", "total_cost")
            }
        )
        return Response(
            {
                "year": year,
                "month": month,
                "salesman": salesman,
                "salesman_name": names.get(salesman, salesman) if salesman else None,
                "salesmen": columns,
                "rows": rows,
                "totals": totals,
            }
        )

    @action(detail=False, methods=["get"], url_path="area-analysis")
    def area_analysis(self, request):
        """
        Sales by debtor area (Debtor.darea) and salesman (created_by) for a year.
        Cash sales with no debtor, or debtors with no area, are grouped as
        area=None ("No area").

        ?year=  (default current year)
        ?area=  area number to restrict to; "none" for the no-area bucket
        """
        from apps.debtors.models import Darea

        year = self._int_param(request, "year", timezone.localdate().year)
        base = (
            self.get_queryset()
            .filter(transaction_type__in=self._SALES_TYPES, transaction_date__year=year)
            .order_by()
        )
        area_param = request.query_params.get("area")
        if area_param == "none":
            base = base.filter(debtor__darea__isnull=True)
        elif area_param not in (None, ""):
            base = base.filter(debtor__darea=self._int_param(request, "area"))

        rows = [
            self._add_profit(r)
            for r in base.values("debtor__darea", "created_by")
            .annotate(**self._sales_aggregates())
            .order_by("-total_value")
        ]

        area_names = {}
        for d in Darea.objects.all():
            try:
                area_names[int(d.darea)] = d.dareaname
            except (TypeError, ValueError):
                continue
        user_names = self._salesman_names(
            [r["created_by"] for r in rows if r["created_by"]]
        )

        total_value = sum(r["total_value"] for r in rows)
        for r in rows:
            area = r.pop("debtor__darea")
            username = r.pop("created_by") or None
            r["area"] = area
            r["area_name"] = (
                area_names.get(area, f"Area {area}") if area is not None else "No area"
            )
            r["salesman"] = username
            r["salesman_name"] = (
                user_names.get(username, username) if username else "Unassigned"
            )
            r["pct_of_total_sales"] = self._pct(r["total_value"], total_value)

        return Response(
            {
                "year": year,
                "rows": rows,
                "areas": [
                    {"area": k, "name": v} for k, v in sorted(area_names.items())
                ],
            }
        )

    @action(detail=False, methods=["get"], url_path="salesmen")
    def salesmen(self, request):
        """Users who have processed sales (for salesman filter dropdowns)."""
        usernames = sorted(
            u
            for u in self.get_queryset()
            .filter(transaction_type__in=["SALE", "SALE_RETURN"])
            .exclude(created_by__isnull=True)
            .exclude(created_by="")
            .order_by()
            .values_list("created_by", flat=True)
            .distinct()
        )
        me = request.user.username
        if me and me not in usernames:
            usernames.insert(0, me)
        names = self._salesman_names(usernames)
        return Response(
            [
                {"username": u, "name": names.get(u, u), "is_me": u == me}
                for u in usernames
            ]
        )

    @action(detail=False, methods=["get"], url_path="hourly-analysis")
    def hourly_analysis(self, request):
        """
        Net sales bucketed by hour of day. ?date_from=&date_to=&department=

        The hour is the line's transaction_time. POS lines posted before that
        was recorded fall back to when the line was created, but only when it
        was created on the sale date (i.e. rung up live), so imported history
        isn't bucketed at the hour it was imported.
        """
        hour = Case(
            When(
                transaction_time__isnull=False,
                then=ExtractHour("transaction_time"),
            ),
            When(
                created_at__date=F("transaction_date"),
                then=ExtractHour("created_at"),
            ),
            default=None,
        )
        rows = (
            self._sales_qs(request)
            .annotate(hour=hour)
            .filter(hour__isnull=False)
            .values("hour")
            .annotate(**self._sales_aggregates(), transaction_count=Count("id"))
            .order_by("hour")
        )
        return Response([self._add_profit(r) for r in rows])

    @action(detail=False, methods=["get"], url_path="purchase-history")
    def purchase_history(self, request):
        """
        INCOMING transactions. ?supplier=&stock_item=&date_from=&date_to=

        Each row carries value_excl / tax_value / value_incl (unit cost x
        quantity received, taxed at the line's tax code, falling back to the
        stock item's), and the response carries period `totals`.
        ?totals_only=1 skips the rows (the manual's "T" option).
        """
        qs = (
            self.filter_queryset(self.get_queryset())
            .filter(transaction_type="INCOMING")
            .select_related("stock_item__tax_code")
        )
        rate = Coalesce(
            F("tax_code__rate"),
            F("stock_item__tax_code__rate"),
            Value(Decimal("0")),
            output_field=self._AGG_DEC,
        )
        agg = qs.order_by().aggregate(
            value_excl=Sum(self._PURCHASE_EXCL),
            tax_value=Sum(
                ExpressionWrapper(
                    self._PURCHASE_EXCL * rate / Value(Decimal("100")),
                    output_field=self._AGG_DEC,
                )
            ),
            quantity=Sum("quantity_in"),
            transaction_count=Count("id"),
        )
        totals = {
            "transaction_count": agg["transaction_count"],
            "quantity": self._dec(agg["quantity"]),
            "value_excl": round(self._dec(agg["value_excl"]), 2),
            "tax_value": round(self._dec(agg["tax_value"]), 2),
        }
        totals["value_incl"] = totals["value_excl"] + totals["tax_value"]

        if request.query_params.get("totals_only") in ("1", "true", "T"):
            return Response({"totals": totals})

        qs = qs.order_by("-transaction_date", "-id")
        page = self.paginate_queryset(qs)
        objs = page if page is not None else list(qs)
        data = StockTransactionSerializer(objs, many=True).data
        for obj, row in zip(objs, data):
            excl = (obj.unit_cost or Decimal("0")) * (obj.quantity_in or Decimal("0"))
            tax_code = obj.tax_code or obj.stock_item.tax_code
            tax_rate = tax_code.rate if tax_code else Decimal("0")
            tax = excl * tax_rate / Decimal("100")
            row["tax_rate"] = tax_rate
            row["value_excl"] = round(excl, 2)
            row["tax_value"] = round(tax, 2)
            row["value_incl"] = round(excl + tax, 2)

        if page is not None:
            response = self.get_paginated_response(data)
            response.data["totals"] = totals
            return response
        return Response({"results": data, "totals": totals})

    @action(detail=False, methods=["get"], url_path="top-sellers")
    def top_sellers(self, request):
        """
        Best-selling items. ?department=&item_supplier=&date_from=&date_to=&limit=
        ?by=quantity (default) | value
        """
        limit = self._int_param(request, "limit", 20)
        by = request.query_params.get("by", "quantity")
        order = "-total_value" if by == "value" else "-total_quantity"
        rows = (
            self._sales_qs(request)
            .values(
                "stock_item_id",
                "stock_item__description",
                "stock_item__quantity_on_hand",
            )
            .annotate(**self._sales_aggregates())
            .order_by(order, "stock_item_id")[:limit]
        )
        result = []
        for r in rows:
            r = self._add_profit(r)
            r["quantity_on_hand"] = r.pop("stock_item__quantity_on_hand")
            result.append(r)
        return Response(result)

    @action(detail=False, methods=["get"], url_path="bulk-sales")
    def bulk_sales(self, request):
        """
        Manual §3.3 [3313.htm] Shrink Wrap / Bulk → Bulk Sales: sales of bulk
        items (any item that is a ShrinkWrap bulk code) grouped by the item's
        supplier or department. ?group_by=supplier|department (default
        supplier) &date_from=&date_to=&code_from=&code_to=
        """
        group_by = request.query_params.get("group_by", "supplier")
        if group_by == "supplier":
            group = ("stock_item__supplier_id", "stock_item__supplier__name")
        elif group_by == "department":
            group = ("stock_item__department_id", "stock_item__department__name")
        else:
            raise DRFValidationError({"group_by": "Must be supplier or department."})

        bulk_codes = ShrinkWrap.objects.values("bulk_pack_code_id")
        qs = self._sales_qs(request).filter(stock_item_id__in=bulk_codes)
        code_from = request.query_params.get("code_from")
        code_to = request.query_params.get("code_to")
        if code_from:
            qs = qs.filter(stock_item_id__gte=code_from)
        if code_to:
            qs = qs.filter(stock_item_id__lte=code_to)

        rows = []
        for r in (
            qs.values(*group, "stock_item_id", "stock_item__description")
            .annotate(**self._sales_aggregates())
            .order_by(group[1], "stock_item_id")
        ):
            r = self._add_profit(r)
            r["group_id"] = r.pop(group[0])
            r["group_name"] = r.pop(group[1]) or "Unassigned"
            rows.append(r)
        totals = self._add_profit(
            {
                k: sum(r[k] for r in rows)
                for k in ("total_quantity", "total_value", "total_cost")
            }
        )
        return Response({"group_by": group_by, "rows": rows, "totals": totals})

    @action(detail=False, methods=["get"], url_path="received-returned-report")
    def received_returned_report(self, request):
        """INCOMING and RETURN transactions together. ?supplier=&stock_item=&date_from=&date_to="""
        qs = (
            self.filter_queryset(self.get_queryset())
            .filter(transaction_type__in=["INCOMING", "RETURN"])
            .order_by("-transaction_date", "-id")
        )
        page = self.paginate_queryset(qs)
        if page is not None:
            return self.get_paginated_response(
                StockTransactionSerializer(page, many=True).data
            )
        return Response(StockTransactionSerializer(qs, many=True).data)


# ─────────────────────────────────────────────
# StockMovementLedger
# ─────────────────────────────────────────────


class StockMovementLedgerViewSet(
    ModuleFunctionPermissionMixin, ShopFilterMixin, viewsets.ReadOnlyModelViewSet
):
    """Read-only ledger — entries are created by the system during transactions."""

    access_module = "stock_control"
    queryset = StockMovementLedger.objects.select_related("stock_item")
    serializer_class = StockMovementLedgerSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.OrderingFilter]
    filterset_fields = ["stock_item", "movement_type", "movement_date"]
    ordering_fields = ["movement_date", "movement_time"]
    ordering = ["movement_date", "movement_time"]


# ─────────────────────────────────────────────
# StockTake
# ─────────────────────────────────────────────


class StockTakeViewSet(
    ModuleFunctionPermissionMixin, ShopFilterMixin, viewsets.ModelViewSet
):
    """
    Manage stock take sessions.

    Custom actions:
      POST /stock-takes/{pk}/complete/          — mark as COMPLETED
      POST /stock-takes/{pk}/update-stock/      — apply counted quantities to QOH
      GET  /stock-takes/{pk}/variance-report/   — items with non-zero variance
    """

    access_module = "stock_control"
    # update_stock moves real stock quantity — a transaction, not the
    # MAINTENANCE the fallback would otherwise assign (no keyword match).
    action_function_types = {"update_stock": "TRANSACTIONS"}
    queryset = StockTake.objects.prefetch_related("items__stock_item")
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.OrderingFilter]
    filterset_fields = ["status"]
    ordering_fields = ["stock_take_date"]
    ordering = ["-stock_take_date"]

    def get_serializer_class(self):
        if self.action == "list":
            return StockTakeListSerializer
        return StockTakeSerializer

    @action(detail=True, methods=["post"])
    def complete(self, request, pk=None):
        take = self.get_object()
        if take.status != "IN_PROGRESS":
            return Response(
                {"error": f"Cannot complete a stock take with status '{take.status}'."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        take.status = "COMPLETED"
        take.completed_at = timezone.now()
        take.save(update_fields=["status", "completed_at"])
        return Response(
            {"message": "Stock take completed.", "completed_at": take.completed_at}
        )

    @action(
        detail=True,
        methods=["post"],
        url_path="update-stock",
        permission_classes=[IsAuthenticated, IsStockMover],
    )
    def update_stock(self, request, pk=None):
        """
        Apply counted quantities as adjustments to stock QOH.

        Body: { "mode": "overwrite" | "additive" }, default "overwrite".
        - overwrite: quantity_counted IS the new QOH (unless the take is
          After-Trading, see below).
        - additive: quantity_counted is a DELTA added to current QOH,
          for stock takes captured as "+" counts rather than absolute
          readings. Mutually exclusive with an After-Trading take (v1 -
          combining them is ambiguous and wasn't asked for).

        When take.is_after_trading (real sales/receipts happened between
        the physical count and this call), the count alone isn't the
        correct target: target = counted + net stock movement recorded
        since trading_start_date (excluding other STOCK_TAKE rows), so
        those movements aren't clobbered by the count.
        """
        take = self.get_object()
        if take.status not in ("COMPLETED", "IN_PROGRESS"):
            return Response(
                {
                    "error": "Stock take must be COMPLETED or IN_PROGRESS to update stock."
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        mode = request.data.get("mode", "overwrite")
        if mode not in ("overwrite", "additive"):
            return Response(
                {"error": "mode must be 'overwrite' or 'additive'."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if mode == "additive" and take.is_after_trading:
            return Response(
                {
                    "error": "additive mode cannot be combined with an After-Trading stock take."
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        if take.is_after_trading and not take.trading_start_date:
            return Response(
                {
                    "error": "trading_start_date is required when is_after_trading is set."
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        items = take.items.select_related("stock_item")
        updated = 0
        alias = take._state.db or "default"
        with transaction.atomic(using=alias):
            for item in items:
                if not item.is_counted and not take.set_uncounted_to_zero:
                    continue
                counted = item.quantity_counted
                if take.reset_negatives_to_zero and counted < 0:
                    counted = 0

                stock_item = StockItem.objects.select_for_update().get(
                    pk=item.stock_item_id
                )

                if mode == "additive":
                    target = stock_item.quantity_on_hand + counted
                elif take.is_after_trading:
                    movements = (
                        StockTransaction.objects.filter(
                            stock_item=stock_item,
                            created_at__gte=take.trading_start_date,
                        )
                        .exclude(transaction_type="STOCK_TAKE")
                        .aggregate(
                            total_in=Sum("quantity_in"), total_out=Sum("quantity_out")
                        )
                    )
                    net_movement = (movements["total_in"] or Decimal("0")) - (
                        movements["total_out"] or Decimal("0")
                    )
                    target = counted + net_movement
                else:
                    target = counted

                adjustment = target - stock_item.quantity_on_hand

                stock_item.quantity_on_hand = target
                stock_item.save(update_fields=["quantity_on_hand"])
                item.calculate_variance()

                if adjustment != 0:
                    StockTransaction.objects.create(
                        transaction_type="STOCK_TAKE",
                        stock_item=stock_item,
                        transaction_date=take.stock_take_date,
                        quantity_in=adjustment if adjustment > 0 else Decimal("0"),
                        quantity_out=-adjustment if adjustment < 0 else Decimal("0"),
                        unit_cost=item.cost_price_at_count,
                        comments=f"Stock take #{take.id}"[:30],
                    )

                updated += 1
            take.status = "UPDATED"
            take.save(update_fields=["status"])
        return Response({"message": f"Stock updated for {updated} items."})

    @action(detail=True, methods=["get"], url_path="variance-report")
    def variance_report(self, request, pk=None):
        """
        Stock take lines with a count variance, by stock code.
        ?include_zero=true also returns counted lines that matched exactly.
        """
        take = self.get_object()
        items = take.items.select_related("stock_item").order_by(
            "stock_item__stock_code"
        )
        if request.query_params.get("include_zero") in ("1", "true"):
            items = items.filter(Q(is_counted=True) | ~Q(variance_quantity=0))
        else:
            items = items.exclude(variance_quantity=0)
        return Response(StockTakeItemSerializer(items, many=True).data)


class StockTakeItemViewSet(
    ModuleFunctionPermissionMixin, ShopFilterMixin, viewsets.ModelViewSet
):
    access_module = "stock_control"
    action_function_types = {"count": "TRANSACTIONS"}
    queryset = StockTakeItem.objects.select_related("stock_take", "stock_item")
    serializer_class = StockTakeItemSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend]
    filterset_fields = ["stock_take", "stock_item", "is_counted"]

    def perform_create(self, serializer):
        """
        Snapshot the item's cost (and QOH, if the client didn't send one) at
        the time it's added to the take. cost_price_at_count defaults to 0 on
        the model, which made every variance value - and the unit cost on the
        adjustments update-stock posts - zero.
        """
        stock_item = serializer.validated_data["stock_item"]
        extra = {}
        if not serializer.validated_data.get("cost_price_at_count"):
            extra["cost_price_at_count"] = stock_item.cost_price
        if serializer.validated_data.get("quantity_on_hand") is None:
            extra["quantity_on_hand"] = stock_item.quantity_on_hand
        serializer.save(**extra)

    @action(detail=True, methods=["post"])
    def count(self, request, pk=None):
        """Record a counted quantity for this item."""
        item = self.get_object()
        if item.stock_take.status != "IN_PROGRESS":
            return Response(
                {"error": "Counts can only be recorded on an in-progress stock take."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        qty = request.data.get("quantity_counted")
        if qty is None:
            return Response(
                {"error": "quantity_counted is required."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            # Decimal, not float: calculate_variance subtracts the Decimal QOH.
            item.quantity_counted = Decimal(str(qty))
        except (TypeError, ValueError, InvalidOperation):
            return Response(
                {"error": "quantity_counted must be a number."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        item.is_counted = True
        item.count_date = timezone.now()
        item.calculate_variance()
        return Response(StockTakeItemSerializer(item).data)


# ─────────────────────────────────────────────
# ContractPricing
# ─────────────────────────────────────────────


class ContractPricingViewSet(
    ModuleFunctionPermissionMixin, ShopFilterMixin, viewsets.ModelViewSet
):
    access_module = "stock_control"
    action_function_types = {
        "create": "MAINTENANCE",
        "update": "MAINTENANCE",
        "partial_update": "MAINTENANCE",
    }
    queryset = ContractPricing.objects.select_related(
        "debtor", "stock_item", "department", "supplier"
    )
    serializer_class = ContractPricingSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend]
    filterset_fields = [
        "debtor",
        "stock_item",
        "department",
        "supplier",
        "pricing_method",
        "is_active",
    ]

    @action(detail=False, methods=["get"], url_path="active-for")
    def active_for(self, request):
        """
        Resolve the active contract price for ?debtor=&stock_item=
        (priority: item-specific -> department -> supplier), honoring
        valid_from/valid_until.
        """
        debtor_id = request.query_params.get("debtor")
        stock_code = request.query_params.get("stock_item")
        if not debtor_id or not stock_code:
            return Response(
                {"error": "debtor and stock_item are required."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            item = StockItem.objects.get(pk=stock_code)
        except StockItem.DoesNotExist:
            return Response(
                {"error": f"Unknown stock item '{stock_code}'."},
                status=status.HTTP_404_NOT_FOUND,
            )
        contract = StockItemViewSet._find_contract_pricing(
            item, debtor_id, timezone.now().date()
        )
        if not contract:
            return Response({"contract_price": None})
        return Response(
            {
                "contract_price": contract.get_price(stock_item=item),
                "contract": ContractPricingSerializer(contract).data,
            }
        )


# ─────────────────────────────────────────────
# OneTouchLookupKey
# ─────────────────────────────────────────────


class OneTouchLookupKeyViewSet(
    ModuleFunctionPermissionMixin, ShopFilterMixin, viewsets.ModelViewSet
):
    access_module = "stock_control"
    action_function_types = {
        "create": "MAINTENANCE",
        "update": "MAINTENANCE",
        "partial_update": "MAINTENANCE",
    }
    queryset = OneTouchLookupKey.objects.select_related("stock_item")
    serializer_class = OneTouchLookupKeySerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend]
    filterset_fields = ["stock_item"]


# ─────────────────────────────────────────────
# StockMonthlyStatistic
# ─────────────────────────────────────────────


class StockMonthlyStatisticViewSet(
    ModuleFunctionPermissionMixin, ShopFilterMixin, viewsets.ModelViewSet
):
    access_module = "stock_control"
    queryset = StockMonthlyStatistic.objects.select_related("stock_item")
    serializer_class = StockMonthlyStatisticSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.OrderingFilter]
    filterset_fields = ["stock_item", "year", "month"]
    ordering_fields = ["year", "month"]
    ordering = ["-year", "-month"]

    @staticmethod
    def _row(total_quantity, total_sales, total_profit, **extra):
        total_sales = total_sales or Decimal("0")
        total_profit = total_profit or Decimal("0")
        row = {
            "total_quantity": total_quantity or Decimal("0"),
            "total_sales": total_sales,
            "total_cost": total_sales - total_profit,
            "total_profit": total_profit,
            "margin_pct": (
                round(float(total_profit / total_sales) * 100, 2) if total_sales else 0
            ),
        }
        row.update(extra)
        return row

    # The report actions below aggregate live SALE / SALE_RETURN stock
    # transactions. StockMonthlyStatistic is only populated by legacy
    # imports - nothing posts to it when a sale is made - so reading it left
    # these reports empty for every sale made in the system.

    def _report_year(self, request):
        raw = request.query_params.get("year")
        try:
            return int(raw) if raw not in (None, "") else timezone.localdate().year
        except (TypeError, ValueError):
            raise DRFValidationError({"year": "Must be a whole number."})

    def _sales_tx(self, request):
        """Shop-scoped sales transactions for ?year= (and ?stock_item=)."""
        tx_view = StockTransactionViewSet(
            request=request, format_kwarg=None, kwargs={}, action="list"
        )
        qs = (
            tx_view.get_queryset()
            .filter(
                transaction_type__in=StockTransactionViewSet._SALES_TYPES,
                transaction_date__year=self._report_year(request),
            )
            .order_by()
        )
        stock_item = request.query_params.get("stock_item")
        if stock_item:
            qs = qs.filter(stock_item_id=stock_item)
        search = (request.query_params.get("search") or "").strip()
        if search:
            qs = qs.filter(self._item_search_q(search, prefix="stock_item__"))
        return qs

    @staticmethod
    def _item_search_q(search, prefix=""):
        """Partial match on stock code, description, barcode or supplier code."""
        return (
            Q(**{f"{prefix}stock_code__icontains": search})
            | Q(**{f"{prefix}description__icontains": search})
            | Q(**{f"{prefix}barcode__icontains": search})
            | Q(**{f"{prefix}supplier_code__icontains": search})
        )

    @staticmethod
    def _tx_row(r, **extra):
        value = r.get("total_value") or Decimal("0")
        cost = r.get("total_cost") or Decimal("0")
        return StockMonthlyStatisticViewSet._row(
            r.get("total_quantity"), value, value - cost, **extra
        )

    @action(detail=False, methods=["get"], url_path="by-department")
    def by_department(self, request):
        """Sales/cost/profit grouped by sales department. ?year="""
        agg = StockTransactionViewSet._sales_aggregates()
        rows = (
            self._sales_tx(request)
            .annotate(**StockTransactionViewSet._SALE_DEPT)
            .values("dept_id", "dept_name")
            .annotate(**agg, item_count=Count("stock_item", distinct=True))
        )
        result = [
            self._tx_row(
                r,
                department_id=r["dept_id"],
                department_name=r["dept_name"] or "Unassigned",
                item_count=r["item_count"],
            )
            for r in rows
        ]
        result.sort(key=lambda r: r["total_sales"], reverse=True)
        return Response(result)

    @action(detail=False, methods=["get"], url_path="by-item")
    def by_item(self, request):
        """
        Sales/cost/profit grouped by stock item. ?year=&stock_item=
        When ?stock_item= is given, also returns that item's monthly
        trend for the year (by_month).
        """
        agg = StockTransactionViewSet._sales_aggregates()
        qs = self._sales_tx(request)
        by_item = [
            self._tx_row(
                r,
                stock_item_id=r["stock_item_id"],
                description=r["stock_item__description"],
            )
            for r in qs.values("stock_item_id", "stock_item__description").annotate(
                **agg
            )
        ]
        by_item.sort(key=lambda r: r["total_sales"], reverse=True)

        by_month = []
        if request.query_params.get("stock_item"):
            by_month = sorted(
                (
                    self._tx_row(r, month=r["month"])
                    for r in qs.annotate(month=ExtractMonth("transaction_date"))
                    .values("month")
                    .annotate(**agg)
                ),
                key=lambda r: r["month"],
            )

        # With ?search=, also name matching active items that had no sales,
        # so the report can say so instead of a bare "no matches".
        unsold_matches = []
        search = (request.query_params.get("search") or "").strip()
        if search:
            sold_codes = {r["stock_item_id"] for r in by_item}
            unsold_matches = [
                {"stock_item_id": code, "description": desc}
                for code, desc in StockItem.objects.filter(is_active=True)
                .filter(self._item_search_q(search))
                .exclude(stock_code__in=sold_codes)
                .order_by("stock_code")
                .values_list("stock_code", "description")[:20]
            ]

        return Response(
            {"by_item": by_item, "by_month": by_month, "unsold_matches": unsold_matches}
        )

    @action(detail=False, methods=["get"], url_path="slow-movers")
    def slow_movers(self, request):
        """
        Active items whose average monthly sales quantity <= threshold.
        ?year=&threshold= (default 5).

        Items with no sales at all are included (they are the slowest
        movers). The average divides by the months elapsed in the year -
        12 for a past year, months so far for the current one.
        """
        try:
            threshold = Decimal(str(request.query_params.get("threshold", "5")))
        except InvalidOperation:
            threshold = Decimal("5")

        year = self._report_year(request)
        today = timezone.localdate()
        if year > today.year:
            months = 0
        elif year == today.year:
            months = today.month
        else:
            months = 12

        agg = StockTransactionViewSet._sales_aggregates()
        sold = {
            r["stock_item_id"]: r
            for r in self._sales_tx(request)
            .values("stock_item_id")
            .annotate(**agg, last_sale=Max("transaction_date"))
        }
        result = []
        items = StockItem.objects.filter(is_active=True)
        search = (request.query_params.get("search") or "").strip()
        if search:
            items = items.filter(self._item_search_q(search))
        for item in items.order_by("stock_code"):
            r = sold.get(item.stock_code, {})
            total_quantity = r.get("total_quantity") or Decimal("0")
            avg_monthly = total_quantity / months if months else Decimal("0")
            if avg_monthly <= threshold:
                result.append(
                    {
                        "stock_item_id": item.stock_code,
                        "description": item.description,
                        "total_quantity": total_quantity,
                        "total_sales": r.get("total_value") or Decimal("0"),
                        "months_with_data": months,
                        "avg_monthly_sales": round(float(avg_monthly), 2),
                        "quantity_on_hand": item.quantity_on_hand,
                        "stock_value": item.quantity_on_hand * item.cost_price,
                        "last_sale_date": r.get("last_sale"),
                    }
                )
        result.sort(key=lambda r: (r["avg_monthly_sales"], r["stock_item_id"]))
        return Response(result)


# ─────────────────────────────────────────────
# Branch
# ─────────────────────────────────────────────


class BranchViewSet(
    ModuleFunctionPermissionMixin, ShopFilterMixin, viewsets.ModelViewSet
):
    """
    Manage branches/locations.

    Custom actions:
      GET /branches/{pk}/stock/     — all stock levels at this branch
    """

    access_module = "stock_control"
    action_function_types = {
        "create": "MAINTENANCE",
        "update": "MAINTENANCE",
        "partial_update": "MAINTENANCE",
    }
    queryset = Branch.objects.all()
    serializer_class = BranchSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.SearchFilter]
    filterset_fields = ["branch_type", "is_active", "is_default"]
    search_fields = ["branch_code", "branch_name"]

    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user.username)

    def perform_update(self, serializer):
        serializer.save(updated_by=self.request.user.username)

    @action(detail=True, methods=["get"])
    def stock(self, request, pk=None):
        branch = self.get_object()
        qs = branch.branch_stocks.select_related("stock_item")
        search = request.query_params.get("search")
        if search:
            qs = qs.filter(
                Q(stock_item__stock_code__icontains=search)
                | Q(stock_item__description__icontains=search)
            )
        page = self.paginate_queryset(qs)
        if page is not None:
            return self.get_paginated_response(
                BranchStockSerializer(page, many=True).data
            )
        return Response(BranchStockSerializer(qs, many=True).data)


# ─────────────────────────────────────────────
# BranchStock
# ─────────────────────────────────────────────


class BranchStockViewSet(
    ModuleFunctionPermissionMixin, ShopFilterMixin, viewsets.ModelViewSet
):
    access_module = "stock_control"
    action_function_types = {"consolidated": "REPORT"}
    queryset = BranchStock.objects.select_related("branch", "stock_item")
    serializer_class = BranchStockSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend]
    filterset_fields = ["branch", "stock_item"]

    @action(detail=False, methods=["get"], url_path="low-stock")
    def low_stock(self, request):
        """Branch stock lines where available quantity <= reorder level."""
        qs = (
            BranchStock.objects.select_related("branch", "stock_item")
            .annotate(avail=F("quantity") - F("quantity_allocated"))
            .filter(avail__lte=F("reorder_level"))
        )
        branch = request.query_params.get("branch")
        if branch:
            qs = qs.filter(branch=branch)
        return Response(BranchStockSerializer(qs, many=True).data)

    @action(detail=False, methods=["get"])
    def consolidated(self, request):
        """
        On-hand quantity per stock item across every branch, with a
        per-branch breakdown and a grand total - the "main shop" view of
        where all stock actually sits. Restricted to callers viewing from
        the HQ branch (?branch=<branch_code>), same as Stock Consolidation
        (inter-branch transfers) itself.
        """
        if not getattr(request.tenant, "enable_stock_consolidation", True):
            return Response(
                {
                    "error": "Stock Consolidation (inter-branch transfers) is disabled for this account."
                },
                status=status.HTTP_403_FORBIDDEN,
            )

        branch_code = request.query_params.get("branch")
        if not branch_code:
            return Response(
                {"error": "branch query param is required."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        viewing_branch = Branch.objects.filter(branch_code=branch_code).first()
        if not viewing_branch or viewing_branch.branch_type != "HQ":
            return Response(
                {
                    "error": "The consolidated stock view is only available from the head-office (HQ) branch."
                },
                status=status.HTTP_403_FORBIDDEN,
            )

        qs = BranchStock.objects.select_related("branch", "stock_item").order_by(
            "stock_item__stock_code", "branch__branch_code"
        )
        search = request.query_params.get("search")
        if search:
            qs = qs.filter(
                Q(stock_item__stock_code__icontains=search)
                | Q(stock_item__description__icontains=search)
            )

        items: dict[str, dict] = {}
        for row in qs:
            entry = items.setdefault(
                row.stock_item.stock_code,
                {
                    "stock_code": row.stock_item.stock_code,
                    "description": row.stock_item.description,
                    "branches": [],
                    "total_quantity": Decimal("0"),
                },
            )
            entry["branches"].append(
                {
                    "branch_code": row.branch.branch_code,
                    "branch_name": row.branch.branch_name,
                    "quantity": row.quantity,
                }
            )
            entry["total_quantity"] += row.quantity

        results = list(items.values())
        page = self.paginate_queryset(results)
        if page is not None:
            return self.get_paginated_response(page)
        return Response(results)


# ─────────────────────────────────────────────
# GroupOrder
# ─────────────────────────────────────────────


class GroupOrderViewSet(
    ModuleFunctionPermissionMixin, ShopFilterMixin, viewsets.ModelViewSet
):
    """
    Manage group orders.

    Custom actions:
      POST /group-orders/{pk}/recalculate-total/
    """

    access_module = "stock_control"
    queryset = GroupOrder.objects.select_related("branch").prefetch_related(
        "items__stock_item"
    )
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.OrderingFilter]
    filterset_fields = ["branch", "status"]
    ordering_fields = ["order_date", "total_amount"]
    ordering = ["-order_date"]

    def get_serializer_class(self):
        if self.action == "list":
            return GroupOrderListSerializer
        return GroupOrderSerializer

    @action(detail=True, methods=["post"], url_path="recalculate-total")
    def recalculate_total(self, request, pk=None):
        order = self.get_object()
        total = order.calculate_total_amount()
        return Response(
            {"group_order_number": order.group_order_number, "total_amount": total}
        )


class GroupOrderItemViewSet(
    ModuleFunctionPermissionMixin, ShopFilterMixin, viewsets.ModelViewSet
):
    access_module = "stock_control"
    queryset = GroupOrderItem.objects.select_related("group_order", "stock_item")
    serializer_class = GroupOrderItemSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend]
    filterset_fields = ["group_order", "stock_item"]


# ─────────────────────────────────────────────
# BranchTransfer
# ─────────────────────────────────────────────


class BranchTransferViewSet(
    StockConsolidationEnabledMixin,
    ModuleFunctionPermissionMixin,
    ShopFilterMixin,
    viewsets.ModelViewSet,
):
    """
    Manage inter-branch transfers (IBT).

    Status transitions via dedicated actions:
      POST /branch-transfers/{pk}/approve/
      POST /branch-transfers/{pk}/dispatch/
      POST /branch-transfers/{pk}/receive/
      POST /branch-transfers/{pk}/cancel/
    """

    access_module = "stock_control"
    # "dispatch" doesn't match the post/receive/approve keyword heuristic —
    # same TRANSACTIONS tier as its approve/receive siblings, not the
    # MAINTENANCE the fallback would otherwise assign.
    action_function_types = {"dispatch": "TRANSACTIONS"}
    queryset = BranchTransfer.objects.select_related(
        "from_branch",
        "to_branch",
        "requested_by",
        "approved_by",
        "dispatched_by",
        "received_by",
    ).prefetch_related("items__stock_item")
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.OrderingFilter]
    filterset_fields = ["from_branch", "to_branch", "status", "transfer_type"]
    ordering_fields = ["requested_date"]
    ordering = ["-requested_date"]

    def get_serializer_class(self):
        if self.action == "list":
            return BranchTransferListSerializer
        return BranchTransferSerializer

    def perform_create(self, serializer):
        # DRAFT (the model default) has no transition action to move it
        # forward — a transfer only becomes actionable once it's PENDING, so
        # start it there instead of leaving it stuck.
        serializer.save(requested_by=self.request.user, status="PENDING")

    def _transition(self, pk, allowed_from, new_status, timestamp_field, user_field):
        transfer = self.get_object()
        if transfer.status not in allowed_from:
            return Response(
                {
                    "error": f"Cannot transition from '{transfer.status}' to '{new_status}'."
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        transfer.status = new_status
        setattr(transfer, timestamp_field, timezone.now())
        setattr(transfer, user_field, self.request.user)
        transfer.save(update_fields=["status", timestamp_field, user_field])
        return Response(BranchTransferSerializer(transfer).data)

    @action(
        detail=True,
        methods=["post"],
        permission_classes=[IsAuthenticated, IsStockMover],
    )
    def approve(self, request, pk=None):
        return self._transition(
            pk, ["PENDING"], "APPROVED", "approved_date", "approved_by"
        )

    @action(
        detail=True,
        methods=["post"],
        permission_classes=[IsAuthenticated, IsStockMover],
    )
    def dispatch(self, request, pk=None):
        """
        Dispatch the transfer: decrements BranchStock at from_branch for each
        item and records quantity_dispatched. Optionally accepts per-item
        dispatched quantities in body: { "items": [ { "id": <BranchTransferItemId>,
        "quantity_dispatched": <n> } ] } — defaults to quantity_requested for
        any item not specified.
        """
        transfer = self.get_object()
        if transfer.status not in ("APPROVED",):
            return Response(
                {
                    "error": f"Cannot transition from '{transfer.status}' to 'DISPATCHED'."
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        item_overrides = {
            entry["id"]: entry["quantity_dispatched"]
            for entry in request.data.get("items", [])
            if "id" in entry and "quantity_dispatched" in entry
        }

        with transaction.atomic():
            for item in transfer.items.select_related("stock_item").select_for_update():
                qty = Decimal(str(item_overrides.get(item.id, item.quantity_requested)))

                branch_stock = (
                    BranchStock.objects.select_for_update()
                    .filter(branch=transfer.from_branch, stock_item=item.stock_item)
                    .first()
                )
                available = branch_stock.quantity if branch_stock else Decimal("0")
                if qty > available:
                    return Response(
                        {
                            "error": f"Insufficient stock for {item.stock_item.stock_code} at "
                            f"{transfer.from_branch.branch_code}: requested {qty}, available {available}."
                        },
                        status=status.HTTP_400_BAD_REQUEST,
                    )

                item.quantity_dispatched = qty
                item.save(update_fields=["quantity_dispatched"])

                branch_stock.quantity = F("quantity") - qty
                branch_stock.save(update_fields=["quantity"])

            transfer.status = "DISPATCHED"
            transfer.dispatched_date = timezone.now()
            transfer.dispatched_by = request.user
            transfer.save(update_fields=["status", "dispatched_date", "dispatched_by"])

        transfer.refresh_from_db()
        return Response(BranchTransferSerializer(transfer).data)

    @action(
        detail=True,
        methods=["post"],
        permission_classes=[IsAuthenticated, IsStockMover],
    )
    def receive(self, request, pk=None):
        """
        Mark transfer as received: increments BranchStock at to_branch for each
        item. Optionally accepts per-item received quantities in body:
        { "items": [ { "id": <BranchTransferItemId>, "quantity_received": <n> } ] }
        — defaults to quantity_dispatched for any item not specified.
        """
        transfer = self.get_object()
        if transfer.status not in ("DISPATCHED", "IN_TRANSIT"):
            return Response(
                {
                    "error": f"Cannot receive a transfer with status '{transfer.status}'."
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        item_overrides = {
            entry["id"]: entry["quantity_received"]
            for entry in request.data.get("items", [])
            if "id" in entry and "quantity_received" in entry
        }

        with transaction.atomic():
            for item in transfer.items.select_related("stock_item").select_for_update():
                qty = Decimal(
                    str(item_overrides.get(item.id, item.quantity_dispatched))
                )

                item.quantity_received = qty
                item.save()  # save() also recalculates `variance`

                branch_stock, _ = BranchStock.objects.select_for_update().get_or_create(
                    branch=transfer.to_branch, stock_item=item.stock_item
                )
                branch_stock.quantity = F("quantity") + qty
                branch_stock.save(update_fields=["quantity"])

            transfer.status = "RECEIVED"
            transfer.received_date = timezone.now()
            transfer.received_by = request.user
            transfer.save(update_fields=["status", "received_date", "received_by"])

        transfer.refresh_from_db()
        return Response(BranchTransferSerializer(transfer).data)

    @action(
        detail=True,
        methods=["post"],
        permission_classes=[IsAuthenticated, IsStockMover],
    )
    def cancel(self, request, pk=None):
        transfer = self.get_object()
        if transfer.status in ("COMPLETED", "CANCELLED"):
            return Response(
                {"error": f"Cannot cancel a transfer with status '{transfer.status}'."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        transfer.status = "CANCELLED"
        transfer.save(update_fields=["status"])
        return Response(
            {
                "message": "Transfer cancelled.",
                "transfer_number": transfer.transfer_number,
            }
        )


class BranchTransferItemViewSet(
    StockConsolidationEnabledMixin,
    ModuleFunctionPermissionMixin,
    ShopFilterMixin,
    viewsets.ModelViewSet,
):
    access_module = "stock_control"
    queryset = BranchTransferItem.objects.select_related("transfer", "stock_item")
    serializer_class = BranchTransferItemSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend]
    filterset_fields = ["transfer", "stock_item"]


# ─────────────────────────────────────────────
# BranchTransferInvoice
# ─────────────────────────────────────────────


class BranchTransferInvoiceViewSet(
    StockConsolidationEnabledMixin,
    ModuleFunctionPermissionMixin,
    ShopFilterMixin,
    viewsets.ModelViewSet,
):
    access_module = "stock_control"
    queryset = BranchTransferInvoice.objects.select_related("transfer")
    serializer_class = BranchTransferInvoiceSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.OrderingFilter]
    filterset_fields = ["status", "invoice_date"]
    ordering_fields = ["invoice_date"]
    ordering = ["-invoice_date"]

    @action(
        detail=True,
        methods=["post"],
        permission_classes=[IsAuthenticated, IsStockAccountant],
    )
    def issue(self, request, pk=None):
        invoice = self.get_object()
        if invoice.status != "DRAFT":
            return Response(
                {"error": "Only DRAFT invoices can be issued."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        invoice.status = "ISSUED"
        invoice.save(update_fields=["status"])
        return Response(BranchTransferInvoiceSerializer(invoice).data)

    @action(
        detail=True,
        methods=["post"],
        url_path="mark-paid",
        permission_classes=[IsAuthenticated, IsStockAccountant],
    )
    def mark_paid(self, request, pk=None):
        invoice = self.get_object()
        if invoice.status != "ISSUED":
            return Response(
                {"error": "Only ISSUED invoices can be marked as paid."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        invoice.status = "PAID"
        invoice.save(update_fields=["status"])
        return Response(BranchTransferInvoiceSerializer(invoice).data)
