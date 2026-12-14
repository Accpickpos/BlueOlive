"""
Targeted regression tests for the Creditors-module fixes from the
priority-gap audit (Creditors.pdf):

- RFC line-item save crash (signals.py referenced a non-existent
  RFC.total_vat field in update_fields — every RFC line-item save raised
  ValueError).
- Stock quantity is now updated on GRN receipt, Credit Note return, and
  RFC send/replace/cancel ("updates Stock... simultaneously").
- GRN cost price flows to the stock item, and update_selling_price_on_receipt
  triggers a markup-based selling price recompute.
- Expense accumulation (ExpenseCategoryMonthlyBalance, purchases_mtd/ytd)
  is now live from actual invoice/GRN posting, not just the DBF importer.
- Open Item journals are pinned to a single ageing period instead of aging
  dynamically off a due date.

View-level actions (post_grn's surcharge apportionment, RFC update_status)
need full tenant/shop request context this test env doesn't have wired up,
so those two are covered indirectly by exercising the underlying pieces
directly — see apps.debtors.test_module_audit_fixes for the same convention.
"""

from datetime import date
from decimal import Decimal

from apps.settings.models import ExpenseCategory, SalesDepartment, TaxCode
from apps.stock_control.models import StockItem, StockTransaction
from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from .models import (
    RFC,
    Creditor,
    CreditorCreditNote,
    CreditorCreditNoteLineItem,
    CreditorInvoice,
    CreditorInvoiceLineItem,
    CreditorJournal,
    CreditorPayment,
    ExpenseCategoryMonthlyBalance,
    ExpenseCategoryTransaction,
    GoodsReceivedNote,
    GRNLineItem,
    RFCLineItem,
)
from .views import _apportion_grn_surcharge, _resolve_rfc_stock


def _make_creditor(update_selling_price=False, **overrides):
    defaults = {
        "supplier_number": "1001",
        "name": "Test Supplier",
        "account_category": "OI",
        "update_selling_price_on_receipt": update_selling_price,
    }
    defaults.update(overrides)
    return Creditor.objects.create(**defaults)


class CreditorsAuditFixesTestBase(TestCase):
    def setUp(self):
        self.department = SalesDepartment.objects.create(number=1, name="Groceries")
        self.tax_code = TaxCode.objects.create(
            code=1, description="15% VAT", rate=Decimal("15.00")
        )
        self.stock_item = StockItem.objects.create(
            stock_code="TEST001",
            description="Test Product",
            department=self.department,
            cost_price=Decimal("100.00"),
            quantity_on_hand=Decimal("50"),
            markup_1=Decimal("50.00"),
        )
        self.creditor = _make_creditor()


class GRNStockMovementTests(CreditorsAuditFixesTestBase):
    """Manual §Transactions "GRN": updates Stock Quantity, Cost & Supplier
    Balance simultaneously."""

    def test_grn_line_creation_increases_qoh(self):
        grn = GoodsReceivedNote.objects.create(
            creditor=self.creditor,
            transaction_date=date(2026, 1, 15),
            supplier_invoice_number="INV-1",
        )
        GRNLineItem.objects.create(
            grn=grn,
            line_number=1,
            stock_item=self.stock_item,
            quantity_received=Decimal("10"),
            unit_cost=Decimal("120.00"),
            tax_code=self.tax_code,
        )
        self.stock_item.refresh_from_db()
        self.assertEqual(self.stock_item.quantity_on_hand, Decimal("60"))
        self.assertTrue(
            StockTransaction.objects.filter(
                stock_item=self.stock_item, transaction_type="INCOMING"
            ).exists()
        )

    def test_grn_line_updates_cost_price(self):
        grn = GoodsReceivedNote.objects.create(
            creditor=self.creditor,
            transaction_date=date(2026, 1, 15),
            supplier_invoice_number="INV-1",
        )
        GRNLineItem.objects.create(
            grn=grn,
            line_number=1,
            stock_item=self.stock_item,
            quantity_received=Decimal("10"),
            unit_cost=Decimal("150.00"),
            tax_code=self.tax_code,
        )
        self.stock_item.refresh_from_db()
        self.assertEqual(self.stock_item.cost_price, Decimal("150.00"))

    def test_grn_line_applies_markup_when_supplier_flagged(self):
        creditor = _make_creditor(supplier_number="1002", update_selling_price=True)
        grn = GoodsReceivedNote.objects.create(
            creditor=creditor,
            transaction_date=date(2026, 1, 15),
            supplier_invoice_number="INV-2",
        )
        GRNLineItem.objects.create(
            grn=grn,
            line_number=1,
            stock_item=self.stock_item,
            quantity_received=Decimal("10"),
            unit_cost=Decimal("200.00"),
            tax_code=self.tax_code,
        )
        self.stock_item.refresh_from_db()
        # markup_1 = 50% -> selling_price_1 = 200 * 1.5 = 300
        self.assertEqual(self.stock_item.selling_price_1, Decimal("300.00"))

    def test_grn_line_does_not_apply_markup_when_not_flagged(self):
        grn = GoodsReceivedNote.objects.create(
            creditor=self.creditor,
            transaction_date=date(2026, 1, 15),
            supplier_invoice_number="INV-3",
        )
        GRNLineItem.objects.create(
            grn=grn,
            line_number=1,
            stock_item=self.stock_item,
            quantity_received=Decimal("10"),
            unit_cost=Decimal("200.00"),
            tax_code=self.tax_code,
        )
        self.stock_item.refresh_from_db()
        self.assertEqual(self.stock_item.selling_price_1, Decimal("0.00"))

    def test_grn_updates_purchases_mtd_ytd_exactly_once(self):
        grn = GoodsReceivedNote.objects.create(
            creditor=self.creditor,
            transaction_date=date(2026, 1, 15),
            supplier_invoice_number="INV-4",
        )
        GRNLineItem.objects.create(
            grn=grn,
            line_number=1,
            stock_item=self.stock_item,
            quantity_received=Decimal("10"),
            unit_cost=Decimal("100.00"),
            tax_code=self.tax_code,
        )
        second_item = StockItem.objects.create(
            stock_code="TEST002",
            description="Second Product",
            department=self.department,
            cost_price=Decimal("50.00"),
            quantity_on_hand=Decimal("0"),
        )
        GRNLineItem.objects.create(
            grn=grn,
            line_number=2,
            stock_item=second_item,
            quantity_received=Decimal("5"),
            unit_cost=Decimal("50.00"),
            tax_code=self.tax_code,
        )
        self.creditor.refresh_from_db()
        grn.refresh_from_db()
        # Two lines both contributed to header resaves — purchases must equal
        # the FINAL total exactly once, not be inflated by intermediate fires.
        self.assertEqual(self.creditor.purchases_ytd, grn.total_amount)


class CreditNoteStockMovementTests(CreditorsAuditFixesTestBase):
    def test_credit_note_line_creation_decreases_qoh(self):
        cn = CreditorCreditNote.objects.create(
            creditor=self.creditor,
            transaction_date=date(2026, 1, 15),
            supplier_credit_note_number="CN-1",
        )
        CreditorCreditNoteLineItem.objects.create(
            credit_note=cn,
            line_number=1,
            stock_item=self.stock_item,
            quantity_returned=Decimal("5"),
            unit_cost=Decimal("100.00"),
            tax_code=self.tax_code,
        )
        self.stock_item.refresh_from_db()
        self.assertEqual(self.stock_item.quantity_on_hand, Decimal("45"))
        self.assertTrue(
            StockTransaction.objects.filter(
                stock_item=self.stock_item, transaction_type="RETURN"
            ).exists()
        )


class RFCStockMovementTests(CreditorsAuditFixesTestBase):
    """Manual: RFC crash fix + stock movement between normal stock and the
    RFC bucket."""

    def test_rfc_line_item_save_does_not_crash(self):
        rfc = RFC.objects.create(creditor=self.creditor, rfc_number="000001")
        # Previously raised ValueError: RFC has no field named "total_vat".
        line = RFCLineItem.objects.create(
            rfc=rfc,
            line_number=1,
            stock_item=self.stock_item,
            quantity_returned=Decimal("3"),
            tax_code=self.tax_code,
        )
        rfc.refresh_from_db()
        self.assertGreater(rfc.total_value_inclusive, Decimal("0"))
        self.assertEqual(line.line_value_exclusive, Decimal("300.00"))

    def test_rfc_line_creation_decreases_qoh(self):
        rfc = RFC.objects.create(creditor=self.creditor, rfc_number="000002")
        RFCLineItem.objects.create(
            rfc=rfc,
            line_number=1,
            stock_item=self.stock_item,
            quantity_returned=Decimal("5"),
            tax_code=self.tax_code,
        )
        self.stock_item.refresh_from_db()
        self.assertEqual(self.stock_item.quantity_on_hand, Decimal("45"))
        self.assertTrue(
            StockTransaction.objects.filter(
                stock_item=self.stock_item, transaction_type="RFC_IN"
            ).exists()
        )


class GRNSurchargeApportionmentTests(CreditorsAuditFixesTestBase):
    """Manual §Transactions "GRN": surcharge must be apportioned across
    lines by value and folded into landed stock cost."""

    def test_surcharge_apportioned_by_line_value_share(self):
        second_item = StockItem.objects.create(
            stock_code="TEST003",
            description="Third Product",
            department=self.department,
            cost_price=Decimal("0.00"),
            quantity_on_hand=Decimal("0"),
        )
        grn = GoodsReceivedNote.objects.create(
            creditor=self.creditor,
            transaction_date=date(2026, 1, 15),
            supplier_invoice_number="INV-SUR",
            surcharge_amount=Decimal("30.00"),
        )
        # Line 1: 100.00 (25% of 400 subtotal) -> surcharge share 7.50 / 10 qty = 0.75/unit
        GRNLineItem.objects.create(
            grn=grn,
            line_number=1,
            stock_item=self.stock_item,
            quantity_received=Decimal("10"),
            unit_cost=Decimal("10.00"),
            tax_code=self.tax_code,
        )
        # Line 2: 300.00 (75% of 400 subtotal) -> surcharge share 22.50 / 10 qty = 2.25/unit
        GRNLineItem.objects.create(
            grn=grn,
            line_number=2,
            stock_item=second_item,
            quantity_received=Decimal("10"),
            unit_cost=Decimal("30.00"),
            tax_code=self.tax_code,
        )
        grn.refresh_from_db()
        _apportion_grn_surcharge(grn)

        self.stock_item.refresh_from_db()
        second_item.refresh_from_db()
        self.assertEqual(self.stock_item.cost_price, Decimal("10.75"))
        self.assertEqual(second_item.cost_price, Decimal("32.25"))


class RFCResolutionStockTests(CreditorsAuditFixesTestBase):
    """RFC resolution-side stock movement (RE=replaced, CA=cancelled)."""

    def test_rfc_replaced_brings_stock_back_in(self):
        rfc = RFC.objects.create(creditor=self.creditor, rfc_number="000003")
        RFCLineItem.objects.create(
            rfc=rfc,
            line_number=1,
            stock_item=self.stock_item,
            quantity_returned=Decimal("5"),
            tax_code=self.tax_code,
        )
        self.stock_item.refresh_from_db()
        self.assertEqual(
            self.stock_item.quantity_on_hand, Decimal("45")
        )  # left on RFC send

        _resolve_rfc_stock(rfc, "RE")
        self.stock_item.refresh_from_db()
        self.assertEqual(
            self.stock_item.quantity_on_hand, Decimal("50")
        )  # replacement received

    def test_rfc_cancelled_reverses_original_movement(self):
        rfc = RFC.objects.create(creditor=self.creditor, rfc_number="000004")
        RFCLineItem.objects.create(
            rfc=rfc,
            line_number=1,
            stock_item=self.stock_item,
            quantity_returned=Decimal("5"),
            tax_code=self.tax_code,
        )
        self.stock_item.refresh_from_db()
        self.assertEqual(self.stock_item.quantity_on_hand, Decimal("45"))

        _resolve_rfc_stock(rfc, "CA")
        self.stock_item.refresh_from_db()
        self.assertEqual(self.stock_item.quantity_on_hand, Decimal("50"))


class JournalAgePeriodTests(CreditorsAuditFixesTestBase):
    """Open Item journals must be pinned to a single ageing period rather
    than aging dynamically from a due date."""

    def test_journal_pins_open_item_to_chosen_bucket(self):
        journal = CreditorJournal.objects.create(
            creditor=self.creditor,
            transaction_date=date(2026, 1, 15),
            journal_type="DJ",
            journal_amount=Decimal("500.00"),
            age_period="3",  # 90 days
        )
        open_item = self.creditor.open_items.get(journal=journal)
        self.assertEqual(open_item.ageing_flag, "3")
        self.assertIsNone(open_item.due_date)

        self.creditor.recalculate_aged_balances()
        self.creditor.refresh_from_db()
        self.assertEqual(self.creditor.balance_90_days, Decimal("500.00"))
        self.assertEqual(self.creditor.balance_current, Decimal("0.00"))

    def test_journal_defaults_to_current_period(self):
        journal = CreditorJournal.objects.create(
            creditor=self.creditor,
            transaction_date=date(2026, 1, 15),
            journal_type="CJ",
            journal_amount=Decimal("100.00"),
        )
        open_item = self.creditor.open_items.get(journal=journal)
        self.assertEqual(open_item.ageing_flag, "0")


class ExpenseAccumulationTests(CreditorsAuditFixesTestBase):
    """ExpenseCategoryMonthlyBalance and creditor purchases must accumulate
    from real invoice posting, not just the DBF importer."""

    def setUp(self):
        super().setUp()
        self.expense_category = ExpenseCategory.objects.create(
            number=1, name="Electricity", category_type="CREDITORS"
        )

    def test_invoice_line_creates_expense_transaction_and_monthly_balance(self):
        invoice = CreditorInvoice.objects.create(
            creditor=self.creditor,
            transaction_date=date(2026, 3, 10),
            supplier_invoice_number="EXP-1",
        )
        CreditorInvoiceLineItem.objects.create(
            invoice=invoice,
            line_number=1,
            expense_category=self.expense_category,
            amount=Decimal("1000.00"),
            tax_code=self.tax_code,
        )

        self.assertTrue(
            ExpenseCategoryTransaction.objects.filter(
                expense_category=self.expense_category, creditor=self.creditor
            ).exists()
        )
        balance = ExpenseCategoryMonthlyBalance.objects.get(
            expense_category=self.expense_category, year=2026
        )
        self.assertEqual(balance.exp_month_3, Decimal("1000.00"))
        self.assertEqual(balance.expense_mtd, Decimal("1000.00"))


class PaymentSettlementAndAgeingTests(CreditorsAuditFixesTestBase):
    """Post Payment(s): the settlement discount reduces the supplier balance
    along with the cash paid, and the reduction lands in the ageing period
    the operator chose."""

    def test_payment_with_discount_pinned_to_chosen_period(self):
        from .models import CreditorOpenItem

        payment = CreditorPayment.objects.create(
            creditor=self.creditor,
            transaction_date=date(2026, 3, 7),
            amount_due=Decimal("1000.00"),
            amount_paid=Decimal("950.00"),
            age_period="1",
        )
        self.assertEqual(payment.settlement_discount_amount, Decimal("50.00"))
        self.assertEqual(payment.settlement_discount_percent, Decimal("5.00"))

        item = CreditorOpenItem.objects.get(
            creditor=self.creditor, transaction_number=payment.transaction_number
        )
        self.assertEqual(item.balance_due, Decimal("-1000.00"))
        self.assertEqual(item.ageing_flag, "1")

        self.creditor.refresh_from_db()
        self.assertEqual(self.creditor.balance_30_days, Decimal("-1000.00"))
        self.assertEqual(self.creditor.balance_current, Decimal("0"))


class ExpenseReturnCreditNoteTests(CreditorsAuditFixesTestBase):
    """Returns - Expense Categories: a credit note line against an expense
    category reverses the expense ledger, credits the supplier, and does not
    touch stock."""

    def setUp(self):
        super().setUp()
        self.expense_category = ExpenseCategory.objects.create(
            number=1, name="Electricity", category_type="CREDITORS"
        )

    def _payload(self, **line):
        return {
            "creditor": self.creditor.pk,
            "transaction_date": "2026-03-10",
            "supplier_credit_note_number": "SCN-1",
            "inclusive_exclusive": "EXC",
            "line_items": [
                {"unit_cost": "200.00", "tax_code": self.tax_code.pk, **line}
            ],
        }

    def test_expense_line_reverses_expense_and_credits_supplier(self):
        from .models import CreditorOpenItem
        from .serializers import CreditorCreditNoteWriteSerializer

        serializer = CreditorCreditNoteWriteSerializer(
            data=self._payload(expense_category=self.expense_category.pk)
        )
        self.assertTrue(serializer.is_valid(), serializer.errors)
        cn = serializer.save()
        cn.refresh_from_db()

        self.assertEqual(cn.subtotal, Decimal("200.00"))
        self.assertEqual(cn.total_amount, Decimal("230.00"))

        txn = ExpenseCategoryTransaction.objects.get(
            expense_category=self.expense_category,
            transaction_number=cn.transaction_number,
        )
        self.assertEqual(txn.amount_exclusive, Decimal("-200.00"))
        self.assertEqual(txn.source_type, "CN")

        balance = ExpenseCategoryMonthlyBalance.objects.get(
            expense_category=self.expense_category, year=2026
        )
        self.assertEqual(balance.exp_month_3, Decimal("-200.00"))
        self.assertEqual(balance.input_vat_mtd, Decimal("-30.00"))

        open_item = CreditorOpenItem.objects.get(credit_note=cn)
        self.assertEqual(open_item.balance_due, Decimal("-230.00"))

        self.stock_item.refresh_from_db()
        self.assertEqual(self.stock_item.quantity_on_hand, Decimal("50"))

    def test_line_needs_exactly_one_of_stock_item_or_expense_category(self):
        from .serializers import CreditorCreditNoteWriteSerializer

        neither = CreditorCreditNoteWriteSerializer(data=self._payload())
        self.assertFalse(neither.is_valid())

        both = CreditorCreditNoteWriteSerializer(
            data=self._payload(
                expense_category=self.expense_category.pk,
                stock_item=self.stock_item.pk,
            )
        )
        self.assertFalse(both.is_valid())


@override_settings(
    CACHES={"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}},
    SECURE_SSL_REDIRECT=False,
)
class ReportsEnquiriesSmokeTests(CreditorsAuditFixesTestBase):
    """
    Every one of these routes previously 404'd (unregistered). Exercises
    each through the actual DRF request/response cycle — not just direct
    Python calls — since query-shape bugs (e.g. the Meta.ordering-leaking-
    into-GROUP-BY pattern found elsewhere in this codebase) only surface
    once the ORM actually executes the query. CACHES is overridden to
    locmem because DRF's request throttling reads through the configured
    cache backend, which in this project's local .env is real Redis — not
    available/relevant in a unit test. SECURE_SSL_REDIRECT is overridden
    because CI runs with DEBUG=False (SECURE_SSL_REDIRECT = not DEBUG),
    and the plain-HTTP test client otherwise gets 301'd by SecurityMiddleware
    before ever reaching the view.
    """

    def setUp(self):
        super().setUp()
        User = get_user_model()
        # ShopUser.save() requires tenant context unless is_superuser=True —
        # these are read-only reporting endpoints, no tenant-scoped
        # permission behavior under test, so a superuser sidesteps that
        # requirement cleanly.
        self.user = User.objects.create_user(
            username="reportuser",
            password="testpass123",
            is_superuser=True,  # nosec B106
        )
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

        self.expense_category = ExpenseCategory.objects.create(
            number=2, name="Rent", category_type="CREDITORS"
        )

        grn = GoodsReceivedNote.objects.create(
            creditor=self.creditor,
            transaction_date=date(2026, 3, 5),
            supplier_invoice_number="SMOKE-GRN",
        )
        GRNLineItem.objects.create(
            grn=grn,
            line_number=1,
            stock_item=self.stock_item,
            quantity_received=Decimal("2"),
            unit_cost=Decimal("50.00"),
            tax_code=self.tax_code,
        )

        invoice = CreditorInvoice.objects.create(
            creditor=self.creditor,
            transaction_date=date(2026, 3, 5),
            supplier_invoice_number="SMOKE-INV",
        )
        CreditorInvoiceLineItem.objects.create(
            invoice=invoice,
            line_number=1,
            expense_category=self.expense_category,
            amount=Decimal("200.00"),
            tax_code=self.tax_code,
        )

        cn = CreditorCreditNote.objects.create(
            creditor=self.creditor,
            transaction_date=date(2026, 3, 6),
            supplier_credit_note_number="SMOKE-CN",
        )
        CreditorCreditNoteLineItem.objects.create(
            credit_note=cn,
            line_number=1,
            stock_item=self.stock_item,
            quantity_returned=Decimal("1"),
            unit_cost=Decimal("50.00"),
            tax_code=self.tax_code,
        )

        payment = CreditorPayment.objects.create(
            creditor=self.creditor,
            transaction_date=date(2026, 3, 7),
            amount_due=Decimal("100.00"),
            amount_paid=Decimal("100.00"),
        )
        from .models import CreditorOpenItem, OpenItemAllocation

        open_item = CreditorOpenItem.objects.filter(
            creditor=self.creditor, grn__isnull=False, balance_due__gt=0
        ).first()
        if open_item:
            OpenItemAllocation.objects.create(
                payment=payment,
                open_item=open_item,
                amount_paid=open_item.balance_due,
                settlement_discount=Decimal("0"),
            )

        CreditorJournal.objects.create(
            creditor=self.creditor,
            transaction_date=date(2026, 3, 8),
            journal_type="DJ",
            journal_amount=Decimal("25.00"),
        )

        rfc = RFC.objects.create(creditor=self.creditor, rfc_number="900001")
        RFCLineItem.objects.create(
            rfc=rfc,
            line_number=1,
            stock_item=self.stock_item,
            quantity_returned=Decimal("1"),
            tax_code=self.tax_code,
        )

    def _get(self, path, **params):
        response = self.client.get(f"/api/creditors/{path}", params)
        self.assertEqual(
            response.status_code,
            200,
            f"{path} -> {response.status_code}: {response.content[:500]}",
        )
        return response.json()

    def test_account_details_report(self):
        _make_creditor(
            supplier_number="999",
            name="zebra Supplies",
            postal_address_line1="PO Box 1",
            physical_address_line1="1 Main Road",
            bank_name="FNB",
            account_number="12345",
        )

        # Defaults: postal address, alphabetical, no banking details.
        data = self._get("reports/account_details/")
        self.assertEqual(
            [a["name"] for a in data["accounts"]], ["Test Supplier", "zebra Supplies"]
        )
        self.assertEqual(data["accounts"][1]["address"], ["PO Box 1"])
        self.assertNotIn("banking_details", data["accounts"][1])

        data = self._get(
            "reports/account_details/",
            address="delivery",
            sort="numeric",
            banking="yes",
        )
        first = data["accounts"][0]
        self.assertEqual(first["account_number"], "999")  # not text order
        self.assertEqual(first["address"], ["1 Main Road"])
        self.assertEqual(first["banking_details"]["account_number"], "12345")

        data = self._get("reports/account_details/", address="none")
        self.assertNotIn("address", data["accounts"][0])

    def test_age_analysis_balances_only(self):
        other = _make_creditor(
            supplier_number="999",
            name="zebra Supplies",
            our_account_number="OUR-1",
            bank_name="FNB",
            account_number="12345",
            payment_terms_days=60,
        )

        # Defaults: zero balances, last paid and banking all left out.
        data = self._get("reports/age_analysis/")
        self.assertEqual([a["name"] for a in data["accounts"]], ["Test Supplier"])
        for key in ("terms_days", "banking_details", "transactions"):
            self.assertNotIn(key, data["accounts"][0])

        data = self._get(
            "reports/age_analysis/",
            report_date="2026-02-28",
            sort="numeric",
            include_zero="yes",
            last_paid="yes",
            banking="yes",
        )
        self.assertEqual(data["report_date"], "2026-02-28")
        self.assertEqual(
            [a["account_number"] for a in data["accounts"]], ["999", "1001"]
        )
        first = data["accounts"][0]
        self.assertEqual(first["terms_days"], 60)
        self.assertEqual(first["our_account_number"], "OUR-1")
        self.assertEqual(first["banking_details"]["account_number"], "12345")
        self.assertEqual(
            Decimal(str(data["accounts"][1]["last_paid_amount"])), Decimal("100")
        )

        # Inactive suppliers only appear while money is still owed.
        Creditor.objects.filter(pk__in=[other.pk, self.creditor.pk]).update(
            is_active=False
        )
        data = self._get("reports/age_analysis/", include_zero="yes")
        self.assertEqual([a["name"] for a in data["accounts"]], ["Test Supplier"])

    def test_age_analysis_with_transactions(self):
        _make_creditor(supplier_number="999", name="zebra Supplies")
        imported = _make_creditor(supplier_number="1002", name="Imported")
        Creditor.objects.filter(pk=imported.pk).update(
            balance_60_days=Decimal("75"), total_outstanding_balance=Decimal("75")
        )

        def run(**params):
            data = self._get("reports/age_analysis/", report="transactions", **params)
            return {a["account_number"]: a for a in data["accounts"]}

        accounts = run()
        self.assertEqual(list(accounts), ["1002", "1001"])
        for account in accounts.values():
            self.assertEqual(
                sum(Decimal(str(t["amount"])) for t in account["transactions"]),
                Decimal(str(account["balances"]["total"])),
            )
        self.assertIn(
            "SMOKE-INV", [t["reference"] for t in accounts["1001"]["transactions"]]
        )
        # A balance with no open items behind it is still explained.
        self.assertEqual(
            [t["type_label"] for t in accounts["1002"]["transactions"]],
            ["Balance brought forward"],
        )

        # Account range is inclusive and numeric, not text order.
        ranged = run(include_zero="yes", start_account="999", stop_account="1001")
        self.assertEqual(set(ranged), {"999", "1001"})
        self.assertEqual(ranged["999"]["transactions"], [])
        self.assertEqual(list(run(start_account="1002")), ["1002"])

    def test_age_analysis_rejects_bad_options(self):
        for params in (
            {"report": "x"},
            {"sort": "x"},
            {"report_date": "28/02/2026"},
            {"report": "transactions", "start_account": "1001", "stop_account": "999"},
        ):
            response = self.client.get("/api/creditors/reports/age_analysis/", params)
            self.assertEqual(response.status_code, 400, params)

    def test_remittance_current_period(self):
        from django.utils import timezone

        today = timezone.localdate()
        CreditorPayment.objects.create(
            creditor=self.creditor,
            transaction_date=today,
            amount_due=Decimal("30.00"),
            amount_paid=Decimal("30.00"),
            additional_reference="EFT batch 7",
        )
        _make_creditor(supplier_number="999", name="zebra Supplies")
        self.creditor.refresh_from_db()
        balance = self.creditor.total_outstanding_balance

        data = self._get(
            "reports/remittance_advices/",
            remittance_date="2026-02-28",
            additional_reference="yes",
        )
        self.assertEqual(data["remittance_date"], "2026-02-28")
        self.assertTrue(data["include_additional_reference"])
        self.assertEqual(data["count"], 1)  # zero balance left out
        section = data["advices"][0]["sections"][0]
        self.assertEqual(
            [line["additional_reference"] for line in section["lines"]],
            ["EFT batch 7"],
        )
        self.assertEqual(Decimal(str(section["closing_balance"])), balance)
        self.assertEqual(Decimal(str(section["opening_balance"])), balance + 30)

        data = self._get(
            "reports/remittance_advices/",
            include_zero="yes",
            sort="numeric",
            start_account="999",
            stop_account="1001",
        )
        self.assertEqual(
            [a["supplier"]["account_number"] for a in data["advices"]],
            ["999", "1001"],
        )

    def test_remittance_historical_and_monthly(self):
        self.creditor.refresh_from_db()
        balance = self.creditor.total_outstanding_balance

        data = self._get(
            "reports/remittance_advices/",
            type="historical",
            supplier_id=self.creditor.id,
            start_date="2026-03-05",
            end_date="2026-03-06",
        )
        section = data["advices"][0]["sections"][0]
        self.assertEqual(
            [line["reference"] for line in section["lines"]],
            ["SMOKE-GRN", "SMOKE-INV", "SMOKE-CN"],
        )
        self.assertIsNone(data["advices"][0]["ageing"])

        params = {
            "type": "monthly",
            "supplier_id": self.creditor.id,
            "start_month": "2026-02",
            "end_month": "2026-03",
        }
        advice = self._get("reports/remittance_advices/", **params)["advices"][0]
        feb, mar = advice["sections"]
        self.assertEqual((feb["label"], feb["lines"]), ("February 2026", []))
        self.assertEqual(feb["closing_balance"], mar["opening_balance"])
        self.assertEqual(Decimal(str(mar["closing_balance"])), balance)

        advice = self._get(
            "reports/remittance_advices/", include_current="yes", **params
        )["advices"][0]
        self.assertEqual(advice["sections"][-1]["label"], "Current period")
        self.assertEqual(
            Decimal(str(advice["sections"][-1]["closing_balance"])), balance
        )
        self.assertIsNotNone(advice["ageing"])

    def test_remittance_rejects_bad_options(self):
        from django.utils import timezone

        supplier = {"supplier_id": self.creditor.id}
        this_month = timezone.localdate().strftime("%Y-%m")
        for params in (
            {"type": "x"},
            {"start_account": "1001", "stop_account": "999"},
            {
                "type": "historical",
                "start_date": "2026-01-01",
                "end_date": "2026-02-01",
            },
            {"type": "historical", **supplier},
            {
                "type": "monthly",
                "start_month": "2026-03",
                "end_month": "2026-02",
                **supplier,
            },
            {
                "type": "monthly",
                "start_month": "2026-01",
                "end_month": this_month,
                **supplier,
            },
        ):
            response = self.client.get(
                "/api/creditors/reports/remittance_advices/", params
            )
            self.assertEqual(response.status_code, 400, params)

    def test_transactions_report(self):
        data = self._get(
            "reports/transactions/", start_date="2026-01-01", end_date="2026-12-31"
        )
        self.assertGreaterEqual(len(data["transactions"]), 4)

    def _expense_report(self, **params):
        return self._get("reports/expense_tax/", **params)

    def _make_expense_credit_note(self, when, amount):
        credit_note = CreditorCreditNote.objects.create(
            creditor=self.creditor,
            transaction_date=when,
            supplier_credit_note_number="EXP-CN",
        )
        CreditorCreditNoteLineItem.objects.create(
            credit_note=credit_note,
            line_number=1,
            expense_category=self.expense_category,
            unit_cost=amount,
            tax_code=self.tax_code,
        )

    def test_expense_tax_analysis(self):
        self._make_expense_credit_note(date(2026, 3, 20), Decimal("40.00"))
        imported = ExpenseCategory.objects.create(
            number=10, name="Advertising", category_type="CREDITORS"
        )
        ExpenseCategory.objects.create(
            number=3, name="Unused", category_type="CREDITORS"
        )
        # Imported history: a monthly total with no transactions behind it.
        ExpenseCategoryMonthlyBalance.objects.create(
            expense_category=imported, year=2026, exp_month_1=Decimal("500")
        )

        data = self._expense_report(report_date="2026-03-15")
        self.assertEqual([r["name"] for r in data["rows"]], ["Advertising", "Rent"])
        rent = data["rows"][1]
        # Invoice 200 less credit note 40; tax comes from the captured lines.
        self.assertEqual(float(rent["mtd_value"]), 160)
        self.assertEqual(float(rent["mtd_tax"]), 24)
        self.assertEqual(float(data["totals"]["ytd_value"]), 660)

        data = self._expense_report(
            report_date="2026-03-15",
            sort="numeric",
            include_zero="yes",
            stop_category=3,
        )
        self.assertEqual([r["number"] for r in data["rows"]], [2, 3])

    def test_expense_ytd(self):
        from django.utils import timezone

        today = timezone.localdate()
        ExpenseCategoryMonthlyBalance.objects.update_or_create(
            expense_category=ExpenseCategory.objects.create(number=10, name="Adverts"),
            year=today.year,
            defaults={"exp_month_1": Decimal("500")},
        )
        data = self._expense_report(report="ytd")
        self.assertEqual(len(data["months"]), today.month)
        adverts = next(r for r in data["rows"] if r["name"] == "Adverts")
        self.assertEqual(float(adverts["months"][0]), 500)
        self.assertEqual(float(adverts["total"]), 500)

    def test_expense_detailed_and_by_date(self):
        from django.utils import timezone

        self._make_expense_credit_note(date(2026, 3, 20), Decimal("40.00"))
        march = {"start_date": "2026-03-01", "end_date": "2026-03-31"}

        data = self._expense_report(report="detailed", **march)
        self.assertEqual(
            [float(t["total"]) for t in data["groups"][0]["transactions"]], [230, -46]
        )
        self.assertEqual(float(data["totals"]["total"]), 184)

        data = self._expense_report(report="by_date", period="historical", **march)
        self.assertEqual(data["groups"][0]["category"]["name"], "Rent")
        self.assertEqual(len(data["groups"][0]["transactions"]), 2)
        data = self._expense_report(
            report="by_date", period="historical", output="totals", **march
        )
        self.assertEqual(data["groups"][0]["transactions"], [])
        self.assertEqual(float(data["groups"][0]["tax"]), 24)
        data = self._expense_report(
            report="by_date", period="historical", start_category=3, **march
        )
        self.assertEqual(data["groups"], [])

        # Category order covers the current month.
        self._make_expense_credit_note(timezone.localdate(), Decimal("10.00"))
        data = self._expense_report(report="detailed", order="category")
        self.assertIn(
            -11.5, [float(t["total"]) for t in data["groups"][0]["transactions"]]
        )

    def test_expense_report_rejects_bad_options(self):
        for params in (
            {"report": "x"},
            {"start_category": "5", "stop_category": "2"},
            {"start_category": "abc"},
            {"report": "detailed"},
            {"report": "by_date", "start_date": "2020-01-01", "end_date": "2020-01-31"},
        ):
            response = self.client.get("/api/creditors/reports/expense_tax/", params)
            self.assertEqual(response.status_code, 400, params)

    def test_payouts_report(self):
        self._get("reports/payouts/", start_date="2026-01-01", end_date="2026-12-31")

    def test_transaction_scroll_enquiry_both_modes(self):
        scroll = self._get(
            "enquiries/transaction_scroll/",
            start_date="2026-01-01",
            end_date="2026-12-31",
            enquiry_type="scroll",
        )
        self.assertGreaterEqual(scroll["grand_total"]["count"], 4)
        totals = self._get(
            "enquiries/transaction_scroll/",
            start_date="2026-01-01",
            end_date="2026-12-31",
            enquiry_type="totals",
        )
        self.assertIn("totals", totals)

    def test_expenditure_totals_enquiry(self):
        data = self._get("enquiries/expenditure_totals/", year=2026, month=3)
        self.assertEqual(float(data["expenditure"]["total_exclusive"]), 200.0)

    def test_expense_category_totals_enquiry(self):
        self._get("enquiries/expense_category_totals/", year=2026, month=3)

    def test_expense_category_details_enquiry(self):
        data = self._get(
            "enquiries/expense_category_details/",
            category_id=self.expense_category.id,
            year=2026,
            month=3,
        )
        self.assertEqual(len(data["details"]), 1)

    def test_monthly_expense_details_enquiry(self):
        data = self._get(
            "enquiries/monthly_expense_details/",
            category_id=self.expense_category.id,
            year=2026,
        )
        self.assertEqual(len(data["monthly_data"]), 12)

    def test_purchase_history_enquiry(self):
        data = self._get(
            "enquiries/purchase_history/", year=2026, sort_by="total_purchases"
        )
        self.assertEqual(data["supplier_count"], 1)

    def test_purchase_history_stock_vs_all(self):
        # Stock: GRN net 100 less stock credit-note line net 50 (excl VAT).
        data = self._get(
            "enquiries/purchase_history/", year=2026, purchase_type="stock"
        )
        row = data["purchases"][0]
        self.assertEqual(Decimal(str(row["months"][2])), Decimal("50.00"))
        self.assertEqual(Decimal(str(row["total_purchases"])), Decimal("50.00"))
        self.assertEqual(Decimal(str(data["summary"]["months"][2])), Decimal("50.00"))

        # All: GRN 115 + expense invoice 230 less credit note 57.50 (incl VAT).
        data = self._get("enquiries/purchase_history/", year=2026, purchase_type="all")
        row = data["purchases"][0]
        self.assertEqual(Decimal(str(row["months"][2])), Decimal("287.50"))
        self.assertEqual(
            Decimal(str(data["summary"]["total_purchases"])), Decimal("287.50")
        )
        self.assertEqual(sum(Decimal(str(m)) for m in row["months"][:2]), Decimal("0"))

    def test_individual_account_enquiry(self):
        data = self._get("enquiries/individual_account/", supplier_id=self.creditor.id)
        self.assertEqual(data["supplier"]["account_number"], "1001")
        self.assertGreaterEqual(len(data["recent_transactions"]), 4)
        for key in ("our_account_number", "terms_description", "discount_percent"):
            self.assertIn(key, data["supplier"])

    def test_individual_account_lookup_by_supplier_number(self):
        data = self._get("enquiries/individual_account/", supplier_number="1001")
        self.assertEqual(data["supplier"]["id"], self.creditor.id)

    def test_individual_purchase_history(self):
        data = self._get(
            "enquiries/individual_account/purchase_history/",
            supplier_id=self.creditor.id,
            year=2026,
        )
        march = data["months"][2]
        self.assertEqual(Decimal(str(march["purchases_total"])), Decimal("345.00"))
        self.assertEqual(Decimal(str(march["returns_total"])), Decimal("57.50"))
        self.assertEqual(Decimal(str(march["net_purchases"])), Decimal("287.50"))
        self.assertEqual(march["invoice_count"], 2)
        self.assertEqual(
            Decimal(str(data["totals"]["net_purchases"])), Decimal("287.50")
        )
        self.assertIn(2026, data["available_years"])

    def test_summary_age_analysis_options(self):
        self.creditor.refresh_from_db()
        zero = _make_creditor(supplier_number="1002", name="Aardvark Zero")
        current_only = _make_creditor(supplier_number="0999", name="Zulu Current")
        current_only.balance_current = Decimal("10.00")
        current_only.save()

        data = self._get("enquiries/summary/age_analysis/", skip_zero="false")
        names = [r["name"] for r in data["rows"]]
        self.assertEqual(names[0], "Aardvark Zero")  # alphabetical default
        self.assertIn(zero.name, names)

        data = self._get(
            "enquiries/summary/age_analysis/", skip_zero="true", sort_by="N"
        )
        self.assertNotIn(zero.name, [r["name"] for r in data["rows"]])
        self.assertEqual(data["rows"][0]["account_number"], "0999")

        data = self._get("enquiries/summary/age_analysis/", sort_by="V")
        totals = [Decimal(str(r["balances"]["total"])) for r in data["rows"]]
        self.assertEqual(totals, sorted(totals, reverse=True))

        # Current-only balance on 30-day terms is not on/over terms.
        data = self._get("enquiries/summary/age_analysis/", accounts="over_terms")
        self.assertNotIn("Zulu Current", [r["name"] for r in data["rows"]])

    def test_summary_control_enquiry(self):
        data = self._get("enquiries/summary/control/", start_date="2026-03-01")
        lines = {line["key"]: line for line in data["lines"]}
        self.assertEqual(Decimal(str(lines["invoices"]["amount"])), Decimal("345.00"))
        self.assertEqual(lines["invoices"]["count"], 2)
        self.assertEqual(
            Decimal(str(lines["credit_notes"]["amount"])), Decimal("57.50")
        )
        self.assertEqual(Decimal(str(lines["payments"]["amount"])), Decimal("100.00"))
        self.assertEqual(
            Decimal(str(lines["debit_journals"]["amount"])), Decimal("25.00")
        )
        self.assertEqual(Decimal(str(data["net_movement"])), Decimal("212.50"))
        # Ending today, the new control balance ties to the account balances.
        self.assertEqual(
            Decimal(str(data["closing_balance"])),
            Decimal(str(data["control_total_now"])),
        )
        self.assertEqual(
            Decimal(str(data["opening_balance"])),
            Decimal(str(data["control_total_now"])) - Decimal("212.50"),
        )

    def test_individual_statement_running_balance(self):
        data = self._get(
            "enquiries/individual_account/statement/",
            supplier_id=self.creditor.id,
            start_date="2026-03-06",
            end_date="2026-03-31",
        )
        # GRN 115 + invoice 230 on 03-05 fall before the window.
        self.assertEqual(Decimal(str(data["opening_balance"])), Decimal("345.00"))
        # CN 57.50 (03-06), PY 100 (03-07), DJ 25 raises the balance (03-08).
        self.assertEqual(
            [line["transaction_type"] for line in data["lines"]], ["CN", "PY", "DJ"]
        )
        self.assertEqual(Decimal(str(data["total_credits"])), Decimal("157.50"))
        self.assertEqual(Decimal(str(data["total_charges"])), Decimal("25.00"))
        self.assertEqual(Decimal(str(data["closing_balance"])), Decimal("212.50"))
        self.assertEqual(Decimal(str(data["lines"][-1]["balance"])), Decimal("212.50"))

    def test_expense_categories_list(self):
        data = self._get("expense-categories/")
        self.assertIn("results", data)
        self.assertTrue(any(r["category_name"] == "Rent" for r in data["results"]))


class RFCControlsTests(CreditorsAuditFixesTestBase):
    """RFC Controls: send → credit granted / stock replaced → reports."""

    def _send(self, qty="10", line_value="900.00"):
        from .serializers import RFCWriteSerializer

        s = RFCWriteSerializer(
            data={
                "creditor": self.creditor.pk,
                "return_date": "2026-03-02",
                "date_sent": "2026-03-02",
                "status": "PE",
                "line_items": [
                    {
                        "stock_item": self.stock_item.pk,
                        "quantity_returned": qty,
                        "line_value": line_value,
                        "tax_code": self.tax_code.pk,
                        "reason": "Damaged",
                        "original_transaction_date": "2026-02-01",
                        "supplier_reference_number": "INV-9",
                    }
                ],
            }
        )
        self.assertTrue(s.is_valid(), s.errors)
        rfc = s.save()
        return rfc, rfc.line_items.get()

    def test_send_assigns_number_and_uses_captured_cost(self):
        rfc, line = self._send()
        self.assertTrue(rfc.rfc_number.isdigit() and len(rfc.rfc_number) == 6)
        self.assertEqual(line.unit_cost, Decimal("90.00"))
        self.stock_item.refresh_from_db()
        self.assertEqual(self.stock_item.quantity_on_hand, Decimal("40"))

    def test_credit_granted_creates_credit_note_without_moving_stock(self):
        from . import rfc_services
        from .models import CreditorOpenItem

        rfc, line = self._send()
        cn = rfc_services.record_rfc_credit(
            creditor=self.creditor,
            credit_date=date(2026, 3, 20),
            document_number="SCN-77",
            lines=[
                {
                    "rfc_line": line.id,
                    "quantity": "4",
                    "unit_cost": "90.00",
                    "tax_code": self.tax_code.pk,
                }
            ],
        )
        self.assertEqual(cn.total_amount, Decimal("414.00"))  # 4 × 90 + 15%
        self.assertEqual(
            CreditorOpenItem.objects.get(credit_note=cn).balance_due, Decimal("-414.00")
        )

        self.stock_item.refresh_from_db()
        self.assertEqual(self.stock_item.quantity_on_hand, Decimal("40"))  # unchanged

        line.refresh_from_db()
        rfc.refresh_from_db()
        self.assertEqual(line.quantity_outstanding, Decimal("6"))
        self.assertEqual(rfc.status, "PE")

    def test_replacement_then_credit_closes_rfc(self):
        from . import rfc_services

        rfc, line = self._send()
        rfc_services.record_rfc_replacement(
            creditor=self.creditor,
            replacement_date=date(2026, 3, 15),
            document_number="DN-5",
            lines=[{"rfc_line": line.id, "quantity": "7"}],
        )
        self.stock_item.refresh_from_db()
        self.assertEqual(self.stock_item.quantity_on_hand, Decimal("47"))

        rfc_services.record_rfc_credit(
            creditor=self.creditor,
            credit_date=date(2026, 3, 20),
            document_number="SCN-78",
            lines=[{"rfc_line": line.id, "quantity": "3"}],
        )
        rfc.refresh_from_db()
        self.assertEqual(rfc.status, "CR")
        self.assertEqual(rfc.date_returned, date(2026, 3, 20))

    def test_cannot_resolve_more_than_outstanding(self):
        from rest_framework.exceptions import ValidationError

        from . import rfc_services

        _, line = self._send()
        with self.assertRaises(ValidationError):
            rfc_services.record_rfc_replacement(
                creditor=self.creditor,
                replacement_date=date(2026, 3, 15),
                document_number="DN-6",
                lines=[{"rfc_line": line.id, "quantity": "11"}],
            )

    def test_reports(self):
        from . import rfc_services

        _, line = self._send()
        status = rfc_services.rfc_status_report(stock_code=self.stock_item.stock_code)
        self.assertEqual(len(status["rows"]), 1)
        self.assertEqual(status["totals"]["value_outstanding"], Decimal("900.00"))

        current = rfc_services.rfc_value_report(period="current")
        self.assertEqual(current["totals"]["value_outstanding"], Decimal("900.00"))
        self.assertEqual(current["departments"][0]["department_name"], "Groceries")

        march = rfc_services.rfc_value_report(
            period="2026-03", department_id=self.department.pk
        )
        self.assertEqual(march["totals"]["quantity_returned"], Decimal("10"))
        april = rfc_services.rfc_value_report(period="2026-04")
        self.assertEqual(april["departments"], [])
