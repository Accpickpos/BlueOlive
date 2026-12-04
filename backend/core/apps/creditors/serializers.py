# backend/core/apps/creditors/serializers.py
from rest_framework import serializers

from .models import (
    RFC,
    Creditor,
    CreditorCreditNote,
    CreditorCreditNoteLineItem,
    CreditorInvoice,
    CreditorInvoiceLineItem,
    CreditorJournal,
    CreditorOpenItem,
    CreditorPayment,
    CreditorTransactionLine,
    ExpenseCategoryMonthlyBalance,
    ExpenseCategoryTransaction,
    GoodsReceivedNote,
    GRNLineItem,
    OpenItemAllocation,
    OpenItemAudit,
    OutstandingBalance,
    RFCLineItem,
    SupplierLedgerEntry,
    SupplierPaymentOrder,
)

# ============================================================================
# CREDITOR (SUPPLIER) MASTER
# ============================================================================


class CreditorListSerializer(serializers.ModelSerializer):
    """Lightweight serializer for list/search views."""

    class Meta:
        model = Creditor
        fields = [
            "id",
            "supplier_number",
            "name",
            "telephone",
            "email",
            "account_category",
            "total_outstanding_balance",
            "is_active",
        ]
        read_only_fields = ["id", "total_outstanding_balance"]

    def to_representation(self, instance):
        """Add alias for total_balance for frontend compatibility."""
        ret = super().to_representation(instance)
        ret["total_balance"] = ret["total_outstanding_balance"]
        return ret


class CreditorSerializer(serializers.ModelSerializer):
    """
    Full creditor serializer.
    System-generated balance fields are read-only.
    """

    # Display-only nested label for FKs
    credit_terms_display = serializers.StringRelatedField(
        source="credit_terms", read_only=True
    )
    sales_area_display = serializers.StringRelatedField(
        source="sales_area", read_only=True
    )
    effective_terms_days = serializers.SerializerMethodField()

    class Meta:
        model = Creditor
        fields = [
            # --- Identification ---
            "id",
            "supplier_number",
            "name",
            # --- Contact ---
            "contact_person",
            "telephone",
            "fax",
            "email",
            # --- Physical address ---
            "physical_address_line1",
            "physical_address_line2",
            "physical_address_line3",
            # --- Postal address ---
            "postal_address_line1",
            "postal_address_line2",
            "postal_address_line3",
            # --- Account settings ---
            "our_account_number",
            "credit_terms",
            "credit_terms_display",
            "payment_terms_days",
            "effective_terms_days",
            "account_category",
            "sales_area",
            "sales_area_display",
            "update_selling_price_on_receipt",
            "prompt_payment_discount_percent",
            # --- Banking ---
            "bank_name",
            "branch_code",
            "account_number",
            # --- System-generated balances (read-only) ---
            "balance_brought_forward",
            "total_outstanding_balance",
            "balance_current",
            "balance_30_days",
            "balance_60_days",
            "balance_90_days",
            "balance_120_days",
            "balance_150_days",
            "balance_180_days",
            "last_paid_amount",
            "last_paid_date",
            "purchases_mtd",
            "purchases_ytd",
            # --- Timestamps ---
            "is_active",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "id",
            "balance_brought_forward",
            "total_outstanding_balance",
            "balance_current",
            "balance_30_days",
            "balance_60_days",
            "balance_90_days",
            "balance_120_days",
            "balance_150_days",
            "balance_180_days",
            "last_paid_amount",
            "last_paid_date",
            "purchases_mtd",
            "purchases_ytd",
            "created_at",
            "updated_at",
        ]

    def get_effective_terms_days(self, obj):
        return obj.get_effective_terms_days()


# ============================================================================
# GOODS RECEIVED NOTE
# ============================================================================


class GRNLineItemSerializer(serializers.ModelSerializer):
    stock_code = serializers.StringRelatedField(source="stock_item", read_only=True)
    tax_code_display = serializers.StringRelatedField(source="tax_code", read_only=True)

    class Meta:
        model = GRNLineItem
        fields = [
            "id",
            "line_number",
            "stock_item",
            "stock_code",
            "quantity_received",
            "unit_cost",
            "tax_code",
            "tax_code_display",
            # System-calculated
            "previous_cost",
            "line_subtotal",
            "tax_amount",
            "line_total",
        ]
        read_only_fields = [
            "id",
            "previous_cost",
            "line_subtotal",
            "tax_amount",
            "line_total",
        ]


class GoodsReceivedNoteSerializer(serializers.ModelSerializer):
    creditor_name = serializers.StringRelatedField(source="creditor", read_only=True)
    line_items = GRNLineItemSerializer(many=True, read_only=True)

    class Meta:
        model = GoodsReceivedNote
        fields = [
            "id",
            "creditor",
            "creditor_name",
            # System-set
            "transaction_number",
            "transaction_type",
            "due_date",
            "total_amount",
            "grn_number",
            "station",
            "created_by_user",
            # User-entered
            "transaction_date",
            "transaction_reference",
            "additional_reference",
            "supplier_invoice_number",
            "inclusive_exclusive",
            "surcharge_amount",
            # System-calculated totals
            "subtotal",
            "total_vat",
            "total_quantity",
            # Aged balances
            "age_current",
            "age_30",
            "age_60",
            "age_90",
            "age_120",
            "age_150",
            "age_180",
            # Posting status
            "is_posted",
            "posted_at",
            # Lines
            "line_items",
        ]
        read_only_fields = [
            "id",
            "transaction_number",
            "transaction_type",
            "due_date",
            "total_amount",
            "grn_number",
            "station",
            "created_by_user",
            "subtotal",
            "total_vat",
            "total_quantity",
            "age_current",
            "age_30",
            "age_60",
            "age_90",
            "age_120",
            "age_150",
            "age_180",
            "is_posted",
            "posted_at",
        ]


class GoodsReceivedNoteWriteSerializer(serializers.ModelSerializer):
    """Write serializer — accepts line_items nested for creation."""

    line_items = GRNLineItemSerializer(many=True)

    class Meta:
        model = GoodsReceivedNote
        fields = [
            "creditor",
            "transaction_date",
            "transaction_reference",
            "additional_reference",
            "supplier_invoice_number",
            "inclusive_exclusive",
            "surcharge_amount",
            "line_items",
        ]

    def create(self, validated_data):
        lines_data = validated_data.pop("line_items")
        grn = GoodsReceivedNote.objects.create(**validated_data)
        for i, line in enumerate(lines_data, start=1):
            GRNLineItem.objects.create(grn=grn, line_number=i, **line)
        return grn


# ============================================================================
# CREDITOR INVOICE (expense)
# ============================================================================


class CreditorInvoiceLineItemSerializer(serializers.ModelSerializer):
    expense_category_name = serializers.StringRelatedField(
        source="expense_category", read_only=True
    )
    tax_code_display = serializers.StringRelatedField(source="tax_code", read_only=True)

    class Meta:
        model = CreditorInvoiceLineItem
        fields = [
            "id",
            "line_number",
            "expense_category",
            "expense_category_name",
            "amount",
            "tax_code",
            "tax_code_display",
            # System-calculated
            "tax_amount",
            "line_total",
        ]
        read_only_fields = ["id", "tax_amount", "line_total"]


class CreditorInvoiceSerializer(serializers.ModelSerializer):
    creditor_name = serializers.StringRelatedField(source="creditor", read_only=True)
    line_items = CreditorInvoiceLineItemSerializer(many=True, read_only=True)

    class Meta:
        model = CreditorInvoice
        fields = [
            "id",
            "creditor",
            "creditor_name",
            # System-set
            "transaction_number",
            "transaction_type",
            "due_date",
            "total_amount",
            "station",
            "created_by_user",
            # User-entered
            "transaction_date",
            "transaction_reference",
            "additional_reference",
            "supplier_invoice_number",
            "inclusive_exclusive",
            "station_no_area",
            "tax_indicator",
            "related_grn",
            # System-calculated
            "subtotal",
            "total_vat",
            # Aged balances
            "age_current",
            "age_30",
            "age_60",
            "age_90",
            "age_120",
            "age_150",
            "age_180",
            "is_posted",
            "posted_at",
            "line_items",
        ]
        read_only_fields = [
            "id",
            "transaction_number",
            "transaction_type",
            "due_date",
            "total_amount",
            "station",
            "created_by_user",
            "subtotal",
            "total_vat",
            "age_current",
            "age_30",
            "age_60",
            "age_90",
            "age_120",
            "age_150",
            "age_180",
            "is_posted",
            "posted_at",
        ]


class CreditorInvoiceWriteSerializer(serializers.ModelSerializer):
    line_items = CreditorInvoiceLineItemSerializer(many=True)

    class Meta:
        model = CreditorInvoice
        fields = [
            "creditor",
            "transaction_date",
            "transaction_reference",
            "additional_reference",
            "supplier_invoice_number",
            "inclusive_exclusive",
            "station_no_area",
            "tax_indicator",
            "related_grn",
            "line_items",
        ]

    def create(self, validated_data):
        lines_data = validated_data.pop("line_items")
        invoice = CreditorInvoice.objects.create(**validated_data)
        for i, line in enumerate(lines_data, start=1):
            CreditorInvoiceLineItem.objects.create(
                invoice=invoice, line_number=i, **line
            )
        return invoice


# ============================================================================
# CREDITOR CREDIT NOTE
# ============================================================================


class CreditorCreditNoteLineItemSerializer(serializers.ModelSerializer):
    stock_code = serializers.StringRelatedField(source="stock_item", read_only=True)
    expense_category_name = serializers.StringRelatedField(
        source="expense_category", read_only=True
    )
    tax_code_display = serializers.StringRelatedField(source="tax_code", read_only=True)

    def validate(self, attrs):
        """A line is either a stock return or an expense return — never both/neither."""
        stock = attrs.get("stock_item", getattr(self.instance, "stock_item", None))
        expense = attrs.get(
            "expense_category", getattr(self.instance, "expense_category", None)
        )
        if bool(stock) == bool(expense):
            raise serializers.ValidationError(
                "Each line needs either a stock_item or an expense_category (not both)."
            )
        return attrs

    class Meta:
        model = CreditorCreditNoteLineItem
        fields = [
            "id",
            "line_number",
            "stock_item",
            "stock_code",
            "expense_category",
            "expense_category_name",
            "quantity_returned",
            "unit_cost",
            "tax_code",
            "tax_code_display",
            "line_subtotal",
            "tax_amount",
            "line_total",
        ]
        read_only_fields = ["id", "line_subtotal", "tax_amount", "line_total"]


class CreditorCreditNoteSerializer(serializers.ModelSerializer):
    creditor_name = serializers.StringRelatedField(source="creditor", read_only=True)
    line_items = CreditorCreditNoteLineItemSerializer(many=True, read_only=True)

    class Meta:
        model = CreditorCreditNote
        fields = [
            "id",
            "creditor",
            "creditor_name",
            "transaction_number",
            "transaction_type",
            "due_date",
            "total_amount",
            "station",
            "created_by_user",
            "transaction_date",
            "transaction_reference",
            "additional_reference",
            "supplier_credit_note_number",
            "inclusive_exclusive",
            "original_grn",
            "subtotal",
            "total_vat",
            "age_current",
            "age_30",
            "age_60",
            "age_90",
            "age_120",
            "age_150",
            "age_180",
            "is_posted",
            "posted_at",
            "line_items",
        ]
        read_only_fields = [
            "id",
            "transaction_number",
            "transaction_type",
            "due_date",
            "total_amount",
            "station",
            "created_by_user",
            "subtotal",
            "total_vat",
            "age_current",
            "age_30",
            "age_60",
            "age_90",
            "age_120",
            "age_150",
            "age_180",
            "is_posted",
            "posted_at",
        ]


class CreditorCreditNoteWriteSerializer(serializers.ModelSerializer):
    line_items = CreditorCreditNoteLineItemSerializer(many=True)

    class Meta:
        model = CreditorCreditNote
        fields = [
            "creditor",
            "transaction_date",
            "transaction_reference",
            "additional_reference",
            "supplier_credit_note_number",
            "inclusive_exclusive",
            "original_grn",
            "line_items",
        ]

    def create(self, validated_data):
        lines_data = validated_data.pop("line_items")
        cn = CreditorCreditNote.objects.create(**validated_data)
        for i, line in enumerate(lines_data, start=1):
            CreditorCreditNoteLineItem.objects.create(
                credit_note=cn, line_number=i, **line
            )
        return cn


# ============================================================================
# CREDITOR PAYMENT
# ============================================================================


class CreditorPaymentSerializer(serializers.ModelSerializer):
    creditor_name = serializers.StringRelatedField(source="creditor", read_only=True)
    payment_method_display = serializers.StringRelatedField(
        source="payment_method", read_only=True
    )

    class Meta:
        model = CreditorPayment
        fields = [
            "id",
            "creditor",
            "creditor_name",
            # System-set
            "transaction_number",
            "transaction_type",
            "due_date",
            "total_amount",
            "station",
            "created_by_user",
            # User-entered
            "transaction_date",
            "transaction_reference",
            "additional_reference",
            "amount_due",
            "amount_paid",
            "payment_method",
            "payment_method_display",
            "is_unallocated",
            "age_period",
            # System-calculated
            "settlement_discount_amount",
            "settlement_discount_percent",
            # Aged balances
            "age_current",
            "age_30",
            "age_60",
            "age_90",
            "age_120",
            "age_150",
            "age_180",
            "is_posted",
            "posted_at",
        ]
        read_only_fields = [
            "id",
            "transaction_number",
            "transaction_type",
            "due_date",
            "total_amount",
            "station",
            "created_by_user",
            "settlement_discount_amount",
            "settlement_discount_percent",
            "age_current",
            "age_30",
            "age_60",
            "age_90",
            "age_120",
            "age_150",
            "age_180",
            "is_posted",
            "posted_at",
        ]

    def validate(self, data):
        if data.get("amount_paid", 0) > data.get("amount_due", 0):
            raise serializers.ValidationError(
                {"amount_paid": "Amount paid cannot exceed amount due."}
            )
        return data


# ============================================================================
# CREDITOR JOURNAL
# ============================================================================


class CreditorJournalSerializer(serializers.ModelSerializer):
    creditor_name = serializers.StringRelatedField(source="creditor", read_only=True)

    class Meta:
        model = CreditorJournal
        fields = [
            "id",
            "creditor",
            "creditor_name",
            "transaction_number",
            "transaction_type",
            "due_date",
            "total_amount",
            "station",
            "created_by_user",
            "transaction_date",
            "transaction_reference",
            "additional_reference",
            "journal_type",
            "journal_amount",
            "age_period",
            "age_current",
            "age_30",
            "age_60",
            "age_90",
            "age_120",
            "age_150",
            "age_180",
            "is_posted",
            "posted_at",
        ]
        read_only_fields = [
            "id",
            "transaction_number",
            "transaction_type",
            "due_date",
            "total_amount",
            "station",
            "created_by_user",
            "age_current",
            "age_30",
            "age_60",
            "age_90",
            "age_120",
            "age_150",
            "age_180",
            "is_posted",
            "posted_at",
        ]


# ============================================================================
# SUPPLIER LEDGER ENTRY (raw suptran import)
# ============================================================================


class SupplierLedgerEntrySerializer(serializers.ModelSerializer):
    creditor_name = serializers.StringRelatedField(source="creditor", read_only=True)

    class Meta:
        model = SupplierLedgerEntry
        fields = [
            "id",
            "creditor",
            "creditor_name",
            "transaction_number",
            "transaction_date",
            "due_date",
            "transaction_type",
            "subtotal",
            "vat_amount",
            "total_amount",
            "reference",
            "grn_number",
            "station",
            "created_by_user",
        ]
        # Ledger entries are imported — nothing should be edited through the API
        read_only_fields = []


# ============================================================================
# OPEN ITEMS
# ============================================================================


class CreditorOpenItemSerializer(serializers.ModelSerializer):
    creditor_name = serializers.StringRelatedField(source="creditor", read_only=True)
    age_bucket = serializers.SerializerMethodField()

    class Meta:
        model = CreditorOpenItem
        fields = [
            "id",
            "creditor",
            "creditor_name",
            "transaction_date",
            "due_date",
            "transaction_type",
            "transaction_number",
            # System-maintained
            "original_amount",
            "balance_due",
            "age_period",
            "ageing_flag",
            "is_fully_allocated",
            "is_legacy",
            # FK links to typed transactions
            "grn",
            "invoice",
            "credit_note",
            "journal",
            "ledger_entry",
            # Computed
            "age_bucket",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "id",
            "original_amount",
            "balance_due",
            "age_period",
            "ageing_flag",
            "is_fully_allocated",
            "created_at",
            "updated_at",
        ]

    def get_age_bucket(self, obj):
        return obj.get_age_bucket()


class OpenItemAllocationSerializer(serializers.ModelSerializer):
    payment_number = serializers.CharField(
        source="payment.transaction_number", read_only=True
    )
    open_item_number = serializers.CharField(
        source="open_item.transaction_number", read_only=True
    )

    class Meta:
        model = OpenItemAllocation
        fields = [
            "id",
            "payment",
            "payment_number",
            "open_item",
            "open_item_number",
            "amount_paid",
            "settlement_discount",
            "allocated_at",
        ]
        read_only_fields = ["id", "allocated_at"]

    def validate(self, data):
        open_item = data["open_item"]
        payment = data.get("payment")
        # Manual §4.2: an allocation must settle an open item belonging to
        # the same creditor the payment was recorded against — otherwise a
        # payment on Creditor A's account could be used to settle Creditor
        # B's open item. `payment` is already a resolved CreditorPayment
        # instance here (PrimaryKeyRelatedField resolves it during
        # field-level validation, before this object-level validate() runs).
        if payment is not None and open_item.creditor_id != payment.creditor_id:
            raise serializers.ValidationError(
                "Open item does not belong to this payment's creditor."
            )
        settlement_discount = data.get("settlement_discount", 0)
        amount = data["amount_paid"] + settlement_discount
        if amount > open_item.balance_due:
            raise serializers.ValidationError(
                f"Allocation of {amount} exceeds open item balance of {open_item.balance_due}."
            )
        # Manual §4.2 [425.htm]: "No Settlement Discount on part payments" —
        # a discount is only permitted when the allocation fully settles
        # the open item (amount_paid + settlement_discount == balance_due).
        # Previously unenforced — any discount value was accepted regardless
        # of whether the item was fully or partially paid.
        if settlement_discount and amount < open_item.balance_due:
            raise serializers.ValidationError(
                "Settlement discount is not permitted on a partial payment — "
                "it may only be applied when the allocation fully settles the open item."
            )
        return data


# ============================================================================
# OPEN ITEM AUDIT (read-only)
# ============================================================================


class OpenItemAuditSerializer(serializers.ModelSerializer):
    creditor_number = serializers.CharField(
        source="creditor.supplier_number", read_only=True
    )

    class Meta:
        model = OpenItemAudit
        fields = [
            "id",
            "creditor",
            "creditor_number",
            "transaction_number",
            "transaction_type",
            "this_transaction_type",
            "this_transaction_number",
            "transaction_date",
            "amount",
            "audit_timestamp",
            "audit_notes",
        ]
        read_only_fields = []


# ============================================================================
# RFC (RETURN FOR CREDIT)
# ============================================================================


class RFCLineItemSerializer(serializers.ModelSerializer):
    stock_code = serializers.StringRelatedField(source="stock_item", read_only=True)
    quantity_outstanding = serializers.DecimalField(
        max_digits=10, decimal_places=2, read_only=True
    )
    tax_code_display = serializers.StringRelatedField(source="tax_code", read_only=True)

    class Meta:
        model = RFCLineItem
        fields = [
            "id",
            "line_number",
            "stock_item",
            "stock_code",
            "quantity_returned",
            "quantity_credited",
            "quantity_replaced",
            "quantity_outstanding",
            "replacement_reference",
            "replacement_date",
            "quantity_stock",
            "line_value",
            "tax_code",
            "tax_code_display",
            "rfc_line_date",
            "rfc_line_time",
            "original_transaction_type",
            "original_transaction_date",
            "supplier_reference_number",
            "reason",
            # System-calculated
            "unit_cost",
            "line_value_exclusive",
            "tax_amount",
            "line_value_inclusive",
        ]
        read_only_fields = [
            "id",
            "unit_cost",
            "quantity_replaced",
            "replacement_reference",
            "replacement_date",
            "line_value_exclusive",
            "tax_amount",
            "line_value_inclusive",
        ]


class RFCSerializer(serializers.ModelSerializer):
    creditor_name = serializers.StringRelatedField(source="creditor", read_only=True)
    line_items = RFCLineItemSerializer(many=True, read_only=True)

    class Meta:
        model = RFC
        fields = [
            "id",
            "creditor",
            "creditor_name",
            "rfc_number",
            "return_date",
            "date_sent",
            "date_returned",
            "status",
            # System-calculated
            "total_value_exclusive",
            "total_value_inclusive",
            "created_at",
            "updated_at",
            "line_items",
        ]
        read_only_fields = [
            "id",
            "total_value_exclusive",
            "total_value_inclusive",
            "created_at",
            "updated_at",
        ]


class RFCWriteSerializer(serializers.ModelSerializer):
    line_items = RFCLineItemSerializer(many=True)
    # Blank → RFC.save() assigns the next RFC number.
    rfc_number = serializers.CharField(max_length=6, required=False, allow_blank=True)

    class Meta:
        model = RFC
        fields = [
            "creditor",
            "rfc_number",
            "return_date",
            "date_sent",
            "date_returned",
            "status",
            "line_items",
        ]

    def create(self, validated_data):
        lines_data = validated_data.pop("line_items")
        rfc = RFC.objects.create(**validated_data)
        for i, line in enumerate(lines_data, start=1):
            RFCLineItem.objects.create(rfc=rfc, line_number=i, **line)
        return rfc

    def update(self, instance, validated_data):
        lines_data = validated_data.pop("line_items", None)
        for attr, value in validated_data.items():
            setattr(instance, attr, value)
        instance.save()
        if lines_data is not None:
            instance.line_items.all().delete()
            for i, line in enumerate(lines_data, start=1):
                RFCLineItem.objects.create(rfc=instance, line_number=i, **line)
        return instance


# ============================================================================
# EXPENSE CATEGORY MONTHLY BALANCE
# ============================================================================


class ExpenseCategoryMonthlyBalanceSerializer(serializers.ModelSerializer):
    expense_category_display = serializers.StringRelatedField(
        source="expense_category", read_only=True
    )
    annual_total = serializers.SerializerMethodField()

    class Meta:
        model = ExpenseCategoryMonthlyBalance
        fields = [
            "id",
            "expense_category",
            "expense_category_display",
            "expense_category_name",
            "year",
            # System-accumulated (read-only)
            "expense_mtd",
            "input_vat_mtd",
            "exp_month_1",
            "exp_month_2",
            "exp_month_3",
            "exp_month_4",
            "exp_month_5",
            "exp_month_6",
            "exp_month_7",
            "exp_month_8",
            "exp_month_9",
            "exp_month_10",
            "exp_month_11",
            "exp_month_12",
            "annual_total",
        ]
        read_only_fields = [
            "id",
            "expense_mtd",
            "input_vat_mtd",
            "exp_month_1",
            "exp_month_2",
            "exp_month_3",
            "exp_month_4",
            "exp_month_5",
            "exp_month_6",
            "exp_month_7",
            "exp_month_8",
            "exp_month_9",
            "exp_month_10",
            "exp_month_11",
            "exp_month_12",
        ]

    def get_annual_total(self, obj):
        return obj.get_annual_total()


# ============================================================================
# EXPENSE CATEGORY TRANSACTION
# ============================================================================


class ExpenseCategoryTransactionSerializer(serializers.ModelSerializer):
    expense_category_display = serializers.StringRelatedField(
        source="expense_category", read_only=True
    )
    creditor_name = serializers.StringRelatedField(source="creditor", read_only=True)

    class Meta:
        model = ExpenseCategoryTransaction
        fields = [
            "id",
            "expense_category",
            "expense_category_display",
            "creditor",
            "creditor_name",
            "transaction_date",
            "transaction_number",
            # User/source
            "amount_exclusive",
            "tax_indicator",
            "source_type",
            "grn_number",
            # System-calculated
            "input_vat_amount",
            "amount_inclusive",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "id",
            "input_vat_amount",
            "amount_inclusive",
            "created_at",
            "updated_at",
        ]


# ============================================================================
# SUPPLIER PAYMENT ORDER
# ============================================================================


class SupplierPaymentOrderSerializer(serializers.ModelSerializer):
    creditor_name = serializers.StringRelatedField(source="creditor", read_only=True)

    class Meta:
        model = SupplierPaymentOrder
        fields = [
            "id",
            "creditor",
            "creditor_name",
            "payment_date",
            "amount",
            "detail_line1",
            "detail_line2",
            "detail_line3",
            # System-set by payment run
            "is_processed",
            "processed_date",
        ]
        read_only_fields = ["id", "is_processed", "processed_date"]

    def validate_amount(self, value):
        if value <= 0:
            raise serializers.ValidationError("Amount must be greater than zero.")
        return value


# ============================================================================
# CREDITOR TRANSACTION LINE (generic polymorphic)
# ============================================================================


class CreditorTransactionLineSerializer(serializers.ModelSerializer):
    class Meta:
        model = CreditorTransactionLine
        fields = [
            "id",
            "content_type",
            "object_id",
            "line_number",
            "stock_item",
            "expense_category",
            "quantity",
            "unit_cost",
            "tax_code",
            "amount_exclusive",
            # System-calculated
            "tax_amount",
            "amount_inclusive",
        ]
        read_only_fields = ["id", "tax_amount", "amount_inclusive"]


# ============================================================================
# AGED BALANCE SUMMARY (read-only, used in dashboard/reporting views)
# ============================================================================


class CreditorAgedBalanceSummarySerializer(serializers.ModelSerializer):
    """Compact aging snapshot for a single creditor — used on statement and age analysis."""

    class Meta:
        model = Creditor
        fields = [
            "id",
            "supplier_number",
            "name",
            "balance_current",
            "balance_30_days",
            "balance_60_days",
            "balance_90_days",
            "balance_120_days",
            "balance_150_days",
            "balance_180_days",
            "total_outstanding_balance",
        ]
        read_only_fields = []


# ============================================================================
# OUTSTANDING BALANCE CAPTURE
# ============================================================================


class OutstandingBalanceSerializer(serializers.ModelSerializer):
    creditor_name = serializers.StringRelatedField(source="creditor", read_only=True)

    class Meta:
        model = OutstandingBalance
        fields = [
            "id",
            "creditor",
            "creditor_name",
            "capture_date",
            "as_at_date",
            "balance",
            "balance_current",
            "balance_30_days",
            "balance_60_days",
            "balance_90_days",
            "balance_120_days",
            "balance_150_days",
            "balance_180_days",
            "supplier_account_number",
            "transaction_number",
            "transaction_date",
            "original_amount",
            "balance_due",
            "age_period",
            "notes",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["id", "created_at", "updated_at"]


class OutstandingBalanceCreateSerializer(serializers.ModelSerializer):
    """Serializer for creating/updating outstanding balances."""

    class Meta:
        model = OutstandingBalance
        fields = [
            "creditor",
            "capture_date",
            "as_at_date",
            "balance",
            "balance_current",
            "balance_30_days",
            "balance_60_days",
            "balance_90_days",
            "balance_120_days",
            "balance_150_days",
            "balance_180_days",
            "supplier_account_number",
            "transaction_number",
            "transaction_date",
            "original_amount",
            "balance_due",
            "age_period",
            "notes",
        ]

    def validate_balance(self, value):
        if value is None:
            return 0
        return value
