"""
Backfill POS stock lines posted before POS recorded the fields the Stock
Control sales enquiries need (Item History, Contribution, Top Sellers,
Salesman, Sales Departments, ...):

* SALE lines from cash sales had value=0, unit_cost=0, no department and no
  salesman (created_by), so they showed R0 value / profit, "Unassigned".
* Customer returns (credit notes, cash returns, cancelled cash sales) were
  posted as RETURN - a return *to a supplier* - with no value, so they never
  netted off sales. They become SALE_RETURN.
* Reversals of cancelled credit notes / cash returns (SALE) had no value.
* No line had a transaction_time, so Hourly Analysis couldn't place them.
  The cash sale's sale_time is used; other documents use their created time.

Each stock line is matched to its POS document through `comments`, which is
how POS links them (the document number, or "CANC-<number>" for a
reversal), and to the document line via stock code. Only a RETURN that
brought stock *in* is converted (a supplier return takes stock out). Only
empty / zero fields are filled, so re-running is safe.

    manage.py backfill_sale_stock_values --dry-run
    manage.py backfill_sale_stock_values
"""

from collections import defaultdict

from django.core.management.base import BaseCommand
from django.db import transaction
from django.utils import timezone

from apps.pos.models import CashReturn, CashSale, CreditNote
from apps.pos.services import sale_stock_fields
from apps.stock_control.models import StockTransaction
from tenancy.models import Shop
from tenancy.tenant_context import set_current_shop, set_current_tenant
from tenancy.utils import register_tenant_connection

# (model, document-number field) for every POS document that moves stock.
DOCUMENTS = (
    (CashSale, "sale_number"),
    (CreditNote, "credit_number"),
    (CashReturn, "return_number"),
)


class Command(BaseCommand):
    help = (
        "Fill value / cost / department / salesman on POS stock lines and turn "
        "POS customer returns into SALE_RETURN"
    )

    def add_arguments(self, parser):
        parser.add_argument(
            "--dry-run", action="store_true", help="Report changes without saving"
        )

    def handle(self, *args, **options):
        dry_run = options["dry_run"]
        total = 0
        for shop in Shop.objects.select_related("tenant"):
            set_current_tenant(shop.tenant)
            set_current_shop(shop.schema_name)
            register_tenant_connection(shop.tenant, shop)
            try:
                count = self._backfill_shop(dry_run)
            except Exception as exc:  # one broken shop shouldn't stop the rest
                self.stderr.write(f"{shop.tenant} / {shop.schema_name}: {exc}")
                continue
            self.stdout.write(f"{shop.tenant} / {shop.schema_name}: {count} line(s)")
            total += count
        verb = "would update" if dry_run else "updated"
        self.stdout.write(self.style.SUCCESS(f"Done - {verb} {total} line(s)"))

    @staticmethod
    def _documents(numbers):
        """{comments value: document} for POS documents and their reversals."""
        found = {}
        for model, field in DOCUMENTS:
            for doc in model.objects.filter(**{f"{field}__in": numbers}).select_related(
                "cashier"
            ):
                found[getattr(doc, field)] = doc
        return found

    def _backfill_shop(self, dry_run):
        txs = list(
            StockTransaction.objects.filter(
                transaction_type__in=("SALE", "SALE_RETURN", "RETURN")
            )
            .exclude(comments__isnull=True)
            .exclude(comments="")
            .select_related("stock_item__department")
            .order_by("id")
        )
        if not txs:
            return 0
        numbers = {tx.comments.removeprefix("CANC-") for tx in txs}
        documents = self._documents(numbers)
        doc_lines = {}  # comments -> {stock_code: [lines]}, consumed in order

        updated = 0
        with transaction.atomic():
            for tx in txs:
                reversal = tx.comments.startswith("CANC-")
                doc = documents.get(tx.comments.removeprefix("CANC-"))
                if doc is None:
                    continue
                is_sale_doc = isinstance(doc, CashSale)
                # A cash sale (or a reversed return) takes stock out; a return
                # (or a reversed sale) brings it back in.
                expected = "SALE" if is_sale_doc != reversal else "SALE_RETURN"
                if tx.transaction_type == "RETURN":
                    if expected != "SALE_RETURN" or not tx.quantity_in:
                        continue  # a real supplier return - leave it alone
                elif tx.transaction_type != expected:
                    continue

                if tx.comments not in doc_lines:
                    grouped = defaultdict(list)
                    for line in doc.lines.order_by("line_number"):
                        grouped[line.stock_code].append(line)
                    doc_lines[tx.comments] = grouped
                pending = doc_lines[tx.comments].get(tx.stock_item_id)
                if not pending:
                    continue
                line = pending.pop(0)

                fields = sale_stock_fields(line, tx.stock_item)
                changes = {}
                if tx.transaction_type == "RETURN":
                    changes["transaction_type"] = "SALE_RETURN"
                if not tx.value and fields["value"]:
                    changes["value"] = fields["value"]
                if not tx.unit_cost and fields["unit_cost"]:
                    changes["unit_cost"] = fields["unit_cost"]
                if tx.department_id is None:
                    changes["department"] = fields["department"]
                if not tx.created_by and doc.cashier_id:
                    changes["created_by"] = doc.cashier.username
                if tx.transaction_time is None and not reversal:
                    # A reversal happened at cancel time, which isn't stored.
                    changes["transaction_time"] = (
                        doc.sale_time
                        if is_sale_doc
                        else timezone.localtime(doc.created_at).time()
                    ).replace(microsecond=0)
                if not changes:
                    continue
                shown = {
                    k: (v.name if k == "department" else v) for k, v in changes.items()
                }
                self.stdout.write(f"  {tx.comments} {tx.stock_item_id}: {shown}")
                if not dry_run:
                    StockTransaction.objects.filter(pk=tx.pk).update(**changes)
                updated += 1
            if dry_run:
                transaction.set_rollback(True)
        return updated
