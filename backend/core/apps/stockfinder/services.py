"""
Services for the Stockfinder integration.

Stockfinder sends sales orders (a customer booked a fitment at this shop) and
purchase orders (the shop bought stock on Stockfinder). Each is first stored
as a StockFinderSalesOrder / StockFinderPurchaseOrder exactly as received,
then turned into the shop's own documents - job card, invoice, purchase
order - using the same rules (numbering, VAT, totals) as documents created
in the app itself.
"""

import hashlib
import hmac
import logging
from decimal import Decimal
from typing import Dict, Optional, Tuple

from apps.creditors.models import Creditor
from apps.pos.calculation_service import CalculationService
from apps.pos.models import JobCard, JobCardLine
from apps.pos.services import QuotationService, stock_unit_cost
from apps.purchase_orders.models import PurchaseOrder, PurchaseOrderLine
from apps.settings.tax import default_tax_code, default_vat_fraction
from apps.stock_control.models import StockItem
from django.db import transaction
from django.utils import timezone

from .models import (
    StockFinderConfig,
    StockFinderPurchaseOrder,
    StockFinderPurchaseOrderLine,
    StockFinderSalesOrder,
    StockFinderSalesOrderLine,
)

logger = logging.getLogger(__name__)


def match_stock_item(stock_code: str) -> Optional[StockItem]:
    """
    Resolve a Stockfinder-supplied stock code to a local StockItem.

    Exact stock_code match first (after trimming / upper-casing - codes
    arrive with stray whitespace/case differences in practice), then a
    barcode match. Returns None (never raises) so callers can flag the line
    as unmatched instead of silently dropping the link.
    """
    if not stock_code:
        return None
    normalized = stock_code.strip().upper()
    if not normalized:
        return None
    try:
        return StockItem.objects.get(stock_code=normalized)
    except StockItem.DoesNotExist:
        pass
    try:
        return StockItem.objects.get(barcode=normalized)
    except (StockItem.DoesNotExist, StockItem.MultipleObjectsReturned):
        return None


class StockFinderAPIError(Exception):
    """Exception raised for Stockfinder API errors."""

    def __init__(self, message, status_code=None, response_data=None):
        super().__init__(message)
        self.message = message
        self.status_code = status_code
        self.response_data = response_data or {}


def _fit(model, field, value):
    """Trim `value` to the model field's max_length (None-safe)."""
    value = "" if value is None else str(value)
    max_length = model._meta.get_field(field).max_length
    return value[:max_length] if max_length else value


def _item_tax_code(item):
    if item is not None and item.tax_code_id:
        return item.tax_code.code
    return default_tax_code()


def active_config() -> Optional[StockFinderConfig]:
    return StockFinderConfig.objects.filter(is_active=True).first()


class StockFinderOrderService:
    """Turns Stockfinder orders into this shop's job cards, invoices and POs."""

    def __init__(self, config: Optional[StockFinderConfig] = None):
        self.config = config or active_config()

    # ------------------------------------------------------------------
    # Sales orders
    # ------------------------------------------------------------------

    @transaction.atomic
    def receive_sales_order(
        self, order_data: Dict
    ) -> Tuple[StockFinderSalesOrder, bool]:
        """
        Store a sales order from Stockfinder. Idempotent on
        stockfinder_order_id: a resend returns the existing order with
        created=False instead of failing, so Stockfinder can safely retry.
        """
        sf_id = order_data.get("stockfinder_order_id")
        existing = StockFinderSalesOrder.objects.filter(
            stockfinder_order_id=sf_id
        ).first()
        if existing:
            return existing, False

        order = StockFinderSalesOrder.objects.create(
            stockfinder_order_id=sf_id,
            customer_name=order_data.get("customer_name", ""),
            customer_email=order_data.get("customer_email", ""),
            customer_phone=order_data.get("customer_phone", ""),
            vehicle_registration=order_data.get("vehicle_registration", ""),
            vehicle_make=order_data.get("vehicle_make", ""),
            vehicle_model=order_data.get("vehicle_model", ""),
            order_date=order_data.get("order_date") or timezone.now(),
            required_date=order_data.get("required_date"),
            notes=order_data.get("notes", ""),
            fitment_center=order_data.get("fitment_center", ""),
            status="pending",
        )
        for idx, line_data in enumerate(order_data.get("lines", []), 1):
            self._create_order_line(order, line_data, idx)

        lines = list(order.lines.all())
        order.subtotal = sum((line.line_total for line in lines), Decimal("0"))
        order.tax_amount = sum((line.tax_amount for line in lines), Decimal("0"))
        order.total_amount = order.subtotal + order.tax_amount
        order.save()
        return order, True

    def process_sales_order(self, order_data: Dict) -> StockFinderSalesOrder:
        """Store a new order; raise if it was already received (webhook path)."""
        order, created = self.receive_sales_order(order_data)
        if not created:
            raise StockFinderAPIError(
                f"Order {order.stockfinder_order_id} already exists"
            )
        return order

    def _create_order_line(
        self, order: StockFinderSalesOrder, line_data: Dict, line_number: int
    ) -> StockFinderSalesOrderLine:
        stock_code = line_data.get("stock_code", "")
        local_stock = match_stock_item(stock_code)
        return StockFinderSalesOrderLine.objects.create(
            order=order,
            line_number=line_number,
            stock_code=stock_code,
            description=line_data.get("description", ""),
            quantity=Decimal(str(line_data.get("quantity", 1))),
            unit_price=Decimal(str(line_data.get("unit_price", 0))),
            tax_amount=Decimal(str(line_data.get("tax_amount", 0))),
            line_total=Decimal(str(line_data.get("line_total", 0))),
            local_stock_item=local_stock,
            unmatched=bool(stock_code) and local_stock is None,
        )

    def _job_number(self, order):
        base = _fit(JobCard, "job_number", f"SF-{order.pk}")
        number, n = base, 1
        while JobCard.objects.filter(job_number=number).exists():
            n += 1
            number = _fit(JobCard, "job_number", f"SF-{order.pk}-{n}")
        return number

    @transaction.atomic
    def create_job_card(self, order: StockFinderSalesOrder) -> JobCard:
        """
        Create a job card from the order, priced the same way as a job card
        built in POS (CalculationService, VAT from the stock item's tax code).
        Stockfinder unit prices are treated as VAT-exclusive.
        """
        if order.local_job_card_id:
            return order.local_job_card

        vehicle = " ".join(p for p in [order.vehicle_make, order.vehicle_model] if p)
        description = f"Stockfinder order {order.stockfinder_order_id}"
        if vehicle:
            description += f" - {vehicle}"
        if order.required_date:
            description += f" (required {order.required_date:%Y-%m-%d})"
        if order.notes:
            description += f"\n{order.notes}"

        job_card = JobCard.objects.create(
            job_number=self._job_number(order),
            job_date=timezone.localdate(),
            customer_name=_fit(
                JobCard, "customer_name", order.customer_name or "Stockfinder customer"
            ),
            telephone=_fit(JobCard, "telephone", order.customer_phone),
            contact_person=_fit(JobCard, "contact_person", order.customer_email),
            order_number=_fit(JobCard, "order_number", order.stockfinder_order_id),
            registration_number=_fit(
                JobCard, "registration_number", order.vehicle_registration
            ),
            job_description=description,
        )

        for sf_line in order.lines.all():
            item = sf_line.local_stock_item
            stock_code = item.stock_code if item else sf_line.stock_code
            cost = stock_unit_cost(item.stock_code) if item else Decimal("0")
            calc = CalculationService.calculate_line_totals(
                quantity=sf_line.quantity,
                unit_price=sf_line.unit_price,
                tax_code=_item_tax_code(item),
                cost_price=cost,
            )
            JobCardLine.objects.create(
                job_card=job_card,
                line_number=sf_line.line_number,
                stock_code=_fit(JobCardLine, "stock_code", stock_code),
                description=_fit(
                    JobCardLine,
                    "description",
                    sf_line.description or (item.description if item else stock_code),
                ),
                quantity=sf_line.quantity,
                unit_price=sf_line.unit_price,
                tax_code=_item_tax_code(item),
                # JobCardLine.line_total is VAT-inclusive (see POS add_line_items)
                line_total=calc["line_total"],
                vat_amount=calc["vat_amount"],
                cost_price=cost,
                line_profit=calc["line_profit"],
            )

        lines = list(job_card.lines.all())
        job_card.subtotal = sum(
            (ln.line_total - ln.vat_amount for ln in lines), Decimal("0")
        )
        job_card.vat_amount = sum((ln.vat_amount for ln in lines), Decimal("0"))
        job_card.total_amount = job_card.subtotal + job_card.vat_amount
        job_card.total_cost = sum(
            (ln.quantity * ln.cost_price for ln in lines), Decimal("0")
        )
        job_card.gross_profit = job_card.subtotal - job_card.total_cost
        job_card.save()

        order.local_job_card = job_card
        order.order_number = job_card.job_number
        order.status = "in_progress"
        order.save(
            update_fields=["local_job_card", "order_number", "status", "updated_at"]
        )
        return job_card

    def _invoice_debtor(self):
        from apps.debtors.models import Debtor

        account = (self.config.debtor_account if self.config else "").strip()
        if not account:
            raise ValueError(
                "Choose the debtor account Stockfinder orders are invoiced to "
                "(Stockfinder settings) before creating invoices."
            )
        if not account.isdigit():
            raise ValueError(
                f"Debtor account '{account}' in Stockfinder settings must be a number."
            )
        debtor = Debtor.objects.filter(dno=int(account)).first()
        if debtor is None:
            raise ValueError(
                f"Debtor account '{account}' from Stockfinder settings does not exist."
            )
        return debtor

    @transaction.atomic
    def create_invoice(self, order: StockFinderSalesOrder):
        """Invoice the order via its job card (same path as POS job cards)."""
        if order.local_invoice_id:
            return order.local_invoice
        debtor = self._invoice_debtor()
        job_card = self.create_job_card(order)
        invoice = QuotationService.convert_job_card_to_invoice(job_card, debtor)
        order.local_invoice = invoice
        order.status = "completed"
        order.save(update_fields=["local_invoice", "status", "updated_at"])
        return invoice

    # ------------------------------------------------------------------
    # Purchase orders
    # ------------------------------------------------------------------

    @transaction.atomic
    def receive_purchase_order(
        self, po_data: Dict
    ) -> Tuple[StockFinderPurchaseOrder, bool]:
        """Store a purchase order from Stockfinder. Idempotent on stockfinder_po_id."""
        sf_id = po_data.get("stockfinder_po_id")
        existing = StockFinderPurchaseOrder.objects.filter(
            stockfinder_po_id=sf_id
        ).first()
        if existing:
            return existing, False

        order = StockFinderPurchaseOrder.objects.create(
            stockfinder_po_id=sf_id,
            supplier_name=po_data.get("supplier_name", "") or "Stockfinder",
            supplier_code=po_data.get("supplier_code", ""),
            order_date=po_data.get("order_date") or timezone.now(),
            expected_date=po_data.get("expected_date"),
            notes=po_data.get("notes", ""),
            status="pending",
        )
        for idx, line_data in enumerate(po_data.get("lines", []), 1):
            self._create_po_line(order, line_data, idx)

        lines = list(order.lines.all())
        order.subtotal = sum(
            (Decimal(str(ln.line_total)) for ln in lines), Decimal("0")
        )
        # Stockfinder lines carry no tax code: VAT is charged at the base tax
        # code's rate from Admin > Settings > Tax Codes.
        order.tax_amount = order.subtotal * default_vat_fraction()
        order.total_amount = order.subtotal + order.tax_amount
        order.save()
        return order, True

    def process_purchase_order(self, po_data: Dict) -> StockFinderPurchaseOrder:
        order, created = self.receive_purchase_order(po_data)
        if not created:
            raise StockFinderAPIError(f"PO {order.stockfinder_po_id} already exists")
        return order

    def _create_po_line(
        self, order: StockFinderPurchaseOrder, line_data: Dict, line_number: int
    ) -> StockFinderPurchaseOrderLine:
        stock_code = line_data.get("stock_code", "")
        local_stock = match_stock_item(stock_code)
        quantity = Decimal(str(line_data.get("quantity", 1)))
        unit_cost = Decimal(str(line_data.get("unit_cost", 0)))
        line_total = line_data.get("line_total")
        return StockFinderPurchaseOrderLine.objects.create(
            order=order,
            line_number=line_number,
            stock_code=stock_code,
            description=line_data.get("description", ""),
            quantity=quantity,
            unit_cost=unit_cost,
            line_total=(
                Decimal(str(line_total))
                if line_total not in (None, "")
                else quantity * unit_cost
            ),
            local_stock_item=local_stock,
            unmatched=bool(stock_code) and local_stock is None,
        )

    def _po_supplier(self, sf_po):
        number = (self.config.supplier_number if self.config else "").strip()
        if number:
            supplier = Creditor.objects.filter(supplier_number=number).first()
            if supplier is None:
                raise ValueError(
                    f"Supplier '{number}' from Stockfinder settings does not exist."
                )
            return supplier
        if sf_po.supplier_code:
            supplier = Creditor.objects.filter(
                supplier_number=sf_po.supplier_code.strip()
            ).first()
            if supplier:
                return supplier
        raise ValueError(
            "Choose the supplier Stockfinder purchases are placed with "
            "(Stockfinder settings) before creating purchase orders."
        )

    @transaction.atomic
    def create_local_purchase_order(
        self, sf_po: StockFinderPurchaseOrder
    ) -> PurchaseOrder:
        """Create the shop's own purchase order, like Purchase Orders > New."""
        if sf_po.local_purchase_order_id:
            return sf_po.local_purchase_order

        lines = list(sf_po.lines.all())
        unmatched = [ln.stock_code for ln in lines if ln.local_stock_item_id is None]
        if unmatched:
            raise ValueError(
                "These Stockfinder stock codes don't match any stock item: "
                + ", ".join(unmatched)
            )
        if not lines:
            raise ValueError("The Stockfinder purchase order has no lines.")

        supplier = self._po_supplier(sf_po)
        today = timezone.now().date()
        po = PurchaseOrder.objects.create(
            supplier=supplier,
            order_date=sf_po.order_date.date() if sf_po.order_date else today,
            delivery_date=sf_po.expected_date or today,
            pricing_method="COST",
            notes=f"Stockfinder PO {sf_po.stockfinder_po_id}. {sf_po.notes}".strip(),
        )
        for sf_line in lines:
            item = sf_line.local_stock_item
            line = PurchaseOrderLine.objects.create(
                purchase_order=po,
                line_number=sf_line.line_number,
                stock_item=item,
                stock_code=item.stock_code,
                quantity=sf_line.quantity,
                base_price=sf_line.unit_cost,
                tax_code=_item_tax_code(item),
                comments=_fit(PurchaseOrderLine, "comments", "Stockfinder"),
                quantity_on_hand_at_order=item.quantity_on_hand,
                monthly_sales_at_order=item.sales_mtd_quantity,
            )
            line.calculate_totals()

        po.calculate_totals()
        # Same on-order bookkeeping as PurchaseOrderViewSet._update_stock_on_order
        for line in po.line_items.select_related("stock_item"):
            item = line.stock_item
            item.quantity_on_order += line.quantity_outstanding
            item.save()

        sf_po.local_purchase_order = po
        sf_po.local_po_number = str(po.order_number)
        sf_po.status = "confirmed"
        sf_po.save(
            update_fields=[
                "local_purchase_order",
                "local_po_number",
                "status",
                "updated_at",
            ]
        )
        return po

    # ------------------------------------------------------------------
    # Automatic handling (per StockFinderConfig settings)
    # ------------------------------------------------------------------

    def apply_sales_order_action(self, order) -> Dict:
        """Run the configured action; never raises - returns what happened."""
        action = self.config.sales_order_action if self.config else "none"
        result = {"job_card_number": None, "invoice_number": None, "action_error": None}
        try:
            if action in ("job_card", "invoice"):
                result["job_card_number"] = self.create_job_card(order).job_number
            if action == "invoice":
                result["invoice_number"] = self.create_invoice(order).invoice_number
        except Exception as exc:  # recorded for the user; order itself is kept
            logger.warning("Stockfinder order %s: %s", order.pk, exc)
            result["action_error"] = str(exc)
        order.refresh_from_db()
        if order.local_job_card_id:
            result["job_card_number"] = order.local_job_card.job_number
        if order.local_invoice_id:
            result["invoice_number"] = order.local_invoice.invoice_number
        return result

    def apply_purchase_order_action(self, sf_po) -> Dict:
        action = self.config.purchase_order_action if self.config else "none"
        result = {"purchase_order_number": None, "action_error": None}
        try:
            if action == "purchase_order":
                result["purchase_order_number"] = self.create_local_purchase_order(
                    sf_po
                ).order_number
        except Exception as exc:
            logger.warning("Stockfinder PO %s: %s", sf_po.pk, exc)
            result["action_error"] = str(exc)
        sf_po.refresh_from_db()
        if sf_po.local_purchase_order_id:
            result["purchase_order_number"] = sf_po.local_purchase_order_id
        return result


def verify_webhook_signature(payload: bytes, signature: str, secret: str) -> bool:
    """Verify the webhook signature from Stockfinder."""
    if not secret or not signature:
        return False

    expected_signature = hmac.new(secret.encode(), payload, hashlib.sha256).hexdigest()

    return hmac.compare_digest(signature, expected_signature)
