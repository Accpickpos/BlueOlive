"""
Debtors views.
API viewsets for all debtor-related operations.
Based on DMAST, DEBTRAN, DEBTOPEN, DPDC, DEBTORAUD tables.
"""

import logging
from datetime import date, timedelta
from decimal import Decimal

from apps.common.mixins import LookupActionMixin, ModuleFunctionPermissionMixin
from apps.common.permissions import BaseModelPermission, CanPostTransaction
from apps.pos.models import CashSale, CreditNote, Invoice, JobCard
from apps.purchase_orders.models import PurchaseOrder
from apps.shop_filter_mixin import ShopFilterMixin
from django.db import transaction as db_transaction
from django.db.models import Count, F, Q, Sum
from django.db.models.functions import TruncMonth
from django.http import HttpResponse
from django_filters.rest_framework import DjangoFilterBackend
from rest_framework import filters, status, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import SAFE_METHODS, IsAuthenticated
from rest_framework.response import Response

from .filters import DebteopenFilter, DebtorFilter, DebtorTransactionFilter, DpdcFilter
from .models import Darea, Debtopen, Debtor, DebtorAudit, DebtorTransaction, Dpdc
from .permissions import (
    CanChargeInterest,
    CanModifyDebtor,
    CanPostInvoice,
    HasDebtorPermission,
)
from .serializers import (
    AgeAnalysisSerializer,
    DareaSerializer,
    DebteopenSerializer,
    DebtOpenListSerializer,
    DebtorAuditSerializer,
    DebtorCreateUpdateSerializer,
    DebtorDetailSerializer,
    DebtorListSerializer,
    DebtorLookupSerializer,
    DebtorSummarySerializer,
    DebtorTransactionSerializer,
    DebtranListSerializer,
    DpdcSerializer,
)
from .services import DebtorService

logger = logging.getLogger(__name__)


class DebtorViewSet(
    ModuleFunctionPermissionMixin,
    LookupActionMixin,
    ShopFilterMixin,
    viewsets.ModelViewSet,
):
    """
    ViewSet for managing debtors (customers) - DMAST table.
    """

    access_module = "debtors"
    # Debtor is master-file data (manual's "Maintenance" tier), not a
    # posted transaction.
    action_function_types = {
        "create": "MAINTENANCE",
        "update": "MAINTENANCE",
        "partial_update": "MAINTENANCE",
    }
    queryset = Debtor.objects.all()
    lookup_field = "dno"
    lookup_serializer_class = DebtorLookupSerializer
    permission_classes = [IsAuthenticated, HasDebtorPermission]
    filter_backends = [
        DjangoFilterBackend,
        filters.SearchFilter,
        filters.OrderingFilter,
    ]
    filterset_class = DebtorFilter
    search_fields = ["dno", "dname", "dsname", "dcontact"]
    ordering_fields = ["dno", "dname", "dcrnt", "created_at"]
    ordering = ["dno"]

    def get_permissions(self):
        """
        Read (list/retrieve/lookup/summary/etc — SAFE_METHODS) stays open to
        any authenticated user via HasDebtorPermission's own SAFE_METHODS
        bypass. Writes (create/update/partial_update/destroy and the POST
        actions below: block/unblock/convert_category) additionally require
        CanModifyDebtor's ADMIN/MANAGER role check.
        """
        # A statement run only reads, unless it emails debtors.
        read_only_run = (
            getattr(self, "action", None) == "statements_run"
            and self.request.data.get("mode") != "email"
        )
        if self.request.method in SAFE_METHODS or read_only_run:
            permission_classes = [IsAuthenticated, HasDebtorPermission]
        else:
            permission_classes = [IsAuthenticated, HasDebtorPermission, CanModifyDebtor]
        return [permission() for permission in permission_classes]

    def get_queryset(self):
        """Override to add logging for debugging 500 errors."""
        logger.info(
            f"[DebtorsList] Starting get_queryset for user {self.request.user.id}"
        )
        try:
            queryset = super().get_queryset()
            logger.info(
                f"[DebtorsList] Queryset after super().get_queryset(): {queryset.query}"
            )
            return queryset
        except Exception as e:
            logger.error(
                f"[DebtorsList] Error in get_queryset: {type(e).__name__}: {str(e)}",
                exc_info=True,
            )
            raise

    def get_serializer_class(self):
        if self.action == "list":
            return DebtorListSerializer
        elif self.action in ["create", "update", "partial_update"]:
            return DebtorCreateUpdateSerializer
        return DebtorDetailSerializer

    def perform_destroy(self, instance):
        """
        Manual (§2.1, Account Details Maintenance): "Deletion is not
        permitted when: an account has a balance, or where transactions
        were posted to this account for the current month." Previously
        unenforced — DRF's default destroy() ran with no check at all.
        """
        from rest_framework.exceptions import ValidationError

        if instance.total_balance != 0:
            raise ValidationError(
                f"Cannot delete debtor {instance.dno}: account has an outstanding balance "
                f"of {instance.total_balance}."
            )

        today = date.today()
        has_transactions_this_month = DebtorTransaction.objects.filter(
            debtor=instance,
            transaction_date__year=today.year,
            transaction_date__month=today.month,
        ).exists()
        if has_transactions_this_month:
            raise ValidationError(
                f"Cannot delete debtor {instance.dno}: transactions were posted to this "
                f"account in the current month."
            )

        super().perform_destroy(instance)

    @action(detail=True, methods=["get"])
    def transactions(self, request, dno=None):
        """Get all transactions for a debtor (DEBTRAN)."""
        try:
            debtor = self.get_object()

            start_date = request.query_params.get("start_date")
            end_date = request.query_params.get("end_date")
            transaction_type = request.query_params.get("transaction_type")

            # FIX: use 'debtor' FK and correct field names from DebtorTransaction model
            transactions = DebtorTransaction.objects.filter(debtor=debtor)

            if start_date:
                transactions = transactions.filter(transaction_date__gte=start_date)
            if end_date:
                transactions = transactions.filter(transaction_date__lte=end_date)
            if transaction_type:
                transactions = transactions.filter(transaction_type=transaction_type)

            transactions = transactions.order_by("-transaction_date")

            page = self.paginate_queryset(transactions)
            if page is not None:
                serializer = DebtorTransactionSerializer(page, many=True)
                return self.get_paginated_response(serializer.data)

            serializer = DebtorTransactionSerializer(transactions, many=True)
            return Response(serializer.data)
        except Exception as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=False, methods=["get"])
    def summary(self, request):
        """Get summary statistics for all debtors."""
        try:
            debtors = self.get_queryset()

            total_debtors = debtors.count()
            active_debtors = debtors.filter(is_active=True).count()
            # FIX: block_flag values for blocked accounts are '1','2','3','Y' per model
            blocked_debtors = debtors.filter(blockflag__in=["1", "2", "3", "Y"]).count()

            aggregates = debtors.aggregate(
                total_balance=Sum("dcrnt"),
                current_balance=Sum("dcrnt"),
                d30_total=Sum("d30"),
                d60_total=Sum("d60"),
                d90_total=Sum("d90"),
            )

            overdue_120_plus = sum(
                [
                    debtors.aggregate(Sum("d120"))["d120__sum"] or Decimal("0.00"),
                    debtors.aggregate(Sum("d150"))["d150__sum"] or Decimal("0.00"),
                    debtors.aggregate(Sum("d180"))["d180__sum"] or Decimal("0.00"),
                ]
            )

            data = {
                "total_debtors": total_debtors,
                "active_debtors": active_debtors,
                "blocked_debtors": blocked_debtors,
                "total_balance": float(aggregates["total_balance"] or Decimal("0.00")),
                "current_balance": float(
                    aggregates["current_balance"] or Decimal("0.00")
                ),
                "overdue_30": float(aggregates["d30_total"] or Decimal("0.00")),
                "overdue_60": float(aggregates["d60_total"] or Decimal("0.00")),
                "overdue_90": float(aggregates["d90_total"] or Decimal("0.00")),
                "overdue_120_plus": float(overdue_120_plus),
            }

            serializer = DebtorSummarySerializer(data)
            return Response(serializer.data)
        except Exception as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=True, methods=["post"])
    def block(self, request, dno=None):
        """Block a debtor account."""
        try:
            debtor = self.get_object()
            debtor.set_blocked(True)
            return Response(
                {
                    "status": "success",
                    "message": f"Debtor {debtor.dno} blocked successfully",
                }
            )
        except Exception as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=True, methods=["post"])
    def unblock(self, request, dno=None):
        """Unblock a debtor account."""
        try:
            debtor = self.get_object()
            debtor.set_blocked(False)
            return Response(
                {
                    "status": "success",
                    "message": f"Debtor {debtor.dno} unblocked successfully",
                }
            )
        except Exception as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=True, methods=["get"])
    def balance_details(self, request, dno=None):
        """Get detailed balance breakdown for debtor."""
        try:
            debtor = self.get_object()
            balance_data = {
                "customer_number": debtor.dno,
                "name": debtor.dname,
                "credit_limit": float(debtor.dclimit),
                "balance_breakdown": {
                    "current": float(debtor.dcrnt),
                    "30_days": float(debtor.d30),
                    "60_days": float(debtor.d60),
                    "90_days": float(debtor.d90),
                    "120_days": float(debtor.d120),
                    "150_days": float(debtor.d150),
                    "180_days": float(debtor.d180),
                },
                "total_balance": float(debtor.total_balance),
                "available_credit": float(debtor.dclimit - debtor.total_balance),
                "credit_utilization_pct": float(
                    (debtor.total_balance / debtor.dclimit * 100)
                    if debtor.dclimit > 0
                    else 0
                ),
                "is_blocked": debtor.is_blocked,
                "is_active": debtor.is_active,
                "last_payment": {
                    "date": debtor.ddatlpd,
                    "amount": float(debtor.damtlpd),
                },
                "sales": {
                    "mtd": float(debtor.dsalesm),
                    "ytd": float(debtor.dsalesy),
                },
            }
            return Response(balance_data)
        except Exception as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=False, methods=["get"], url_path="age-analysis")
    def age_analysis(self, request):
        """Get age analysis summary for all debtors."""
        try:
            debtors = self.get_queryset()

            aggregates = debtors.aggregate(
                total_current=Sum("dcrnt"),
                total_30=Sum("d30"),
                total_60=Sum("d60"),
                total_90=Sum("d90"),
                total_120=Sum("d120"),
                total_150=Sum("d150"),
                total_180=Sum("d180"),
            )

            total_balance = sum(
                [
                    aggregates["total_current"] or Decimal("0.00"),
                    aggregates["total_30"] or Decimal("0.00"),
                    aggregates["total_60"] or Decimal("0.00"),
                    aggregates["total_90"] or Decimal("0.00"),
                    aggregates["total_120"] or Decimal("0.00"),
                    aggregates["total_150"] or Decimal("0.00"),
                    aggregates["total_180"] or Decimal("0.00"),
                ]
            )

            def calc_pct(value):
                if total_balance > 0:
                    return float(value or 0) / float(total_balance) * 100
                return 0

            data = {
                "cutoff_date": request.query_params.get("cutoff_date")
                or str(date.today()),
                "total_balance": float(total_balance),
                "buckets": [
                    {
                        "label": "Current",
                        "amount": float(aggregates["total_current"] or 0),
                        "percentage": calc_pct(aggregates["total_current"]),
                    },
                    {
                        "label": "1-30 Days",
                        "amount": float(aggregates["total_30"] or 0),
                        "percentage": calc_pct(aggregates["total_30"]),
                    },
                    {
                        "label": "31-60 Days",
                        "amount": float(aggregates["total_60"] or 0),
                        "percentage": calc_pct(aggregates["total_60"]),
                    },
                    {
                        "label": "61-90 Days",
                        "amount": float(aggregates["total_90"] or 0),
                        "percentage": calc_pct(aggregates["total_90"]),
                    },
                    {
                        "label": "90+ Days",
                        "amount": float(
                            (aggregates["total_120"] or 0)
                            + (aggregates["total_150"] or 0)
                            + (aggregates["total_180"] or 0)
                        ),
                        "percentage": calc_pct(
                            (aggregates["total_120"] or 0)
                            + (aggregates["total_150"] or 0)
                            + (aggregates["total_180"] or 0)
                        ),
                    },
                ],
            }

            return Response(data)
        except Exception as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=False, methods=["get"], url_path="top-accounts")
    def top_accounts(self, request):
        """
        Top Accounts (Debtors Account Performance). Params:
        by_salesman=yes|no (default no) groups accounts by salesman/area
        with subtotals; skip_no_sales=yes|no (default yes);
        salesman_user=<user id> or legacy salesman=<sales area number>
        limits the report to one salesman.
        """
        from .summary_reports import top_accounts_report

        salesman = request.query_params.get("salesman") or None
        salesman_user = request.query_params.get("salesman_user") or None
        if salesman is not None and not salesman.isdigit():
            return Response(
                {"status": "error", "message": "salesman must be a sales area number"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if salesman_user is not None and not salesman_user.isdigit():
            return Response(
                {"status": "error", "message": "salesman_user must be a user id"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        data = top_accounts_report(
            self.get_queryset(),
            by_salesman=self._yes(request, "by_salesman", False),
            skip_no_sales=self._yes(request, "skip_no_sales", True),
            salesman=salesman,
            salesman_user=salesman_user,
        )
        return Response(data)

    @action(detail=False, methods=["get"], url_path="credit-limit-warning")
    def credit_limit_warning(self, request):
        """
        Credit Limit Warning. Params: basis=limit|terms, sort=alpha|numeric,
        salesman_user=<user id> or legacy salesman=<sales area number>.
        """
        from .summary_reports import credit_limit_warning

        try:
            salesman = request.query_params.get("salesman") or None
            if salesman is not None and not salesman.isdigit():
                raise ValueError("salesman must be a sales area number")
            salesman_user = request.query_params.get("salesman_user") or None
            if salesman_user is not None and not salesman_user.isdigit():
                raise ValueError("salesman_user must be a user id")
            data = credit_limit_warning(
                self.get_queryset(),
                basis=request.query_params.get("basis", "limit"),
                sort=request.query_params.get("sort", "alpha"),
                salesman=salesman,
                salesman_user=salesman_user,
            )
            return Response(data)
        except ValueError as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=False, methods=["get"], url_path="account-performance")
    def account_performance_report(self, request):
        """
        Account Performance. ?type=
          sales_gp   report_date, salesmen=<comma list of 'u:<id>' / 'a:<area>'
                     / 'none'> (blank = all), start_account, stop_account,
                     skip_zero_mtd
          ytd_sales  report_date, ignore_inactive, salesman_user=<user id> or
                     legacy salesman=<sales area number>
        """
        from . import account_performance as ap
        from .summary_reports import _filter_salesman

        try:
            kind = request.query_params.get("type", "sales_gp")
            report_date = self._parse_date_param(request, "report_date") or date.today()
            if kind == "sales_gp":
                raw = request.query_params.get("salesmen") or ""
                keys = [("" if k == "none" else k) for k in raw.split(",") if k] or None
                bounds = {}
                for name in ("start_account", "stop_account"):
                    value = request.query_params.get(name) or None
                    if value is not None and not value.isdigit():
                        raise ValueError(f"{name} must be an account number")
                    bounds[name] = int(value) if value else None
                data = ap.sales_gp_report(
                    self.get_queryset(),
                    report_date,
                    salesman_keys=keys,
                    start_dno=bounds["start_account"],
                    stop_dno=bounds["stop_account"],
                    skip_zero_mtd=self._yes(request, "skip_zero_mtd", False),
                )
            elif kind == "ytd_sales":
                salesman = request.query_params.get("salesman") or None
                if salesman is not None and not salesman.isdigit():
                    raise ValueError("salesman must be a sales area number")
                salesman_user = request.query_params.get("salesman_user") or None
                if salesman_user is not None and not salesman_user.isdigit():
                    raise ValueError("salesman_user must be a user id")
                data = ap.ytd_sales_report(
                    _filter_salesman(self.get_queryset(), salesman, salesman_user),
                    report_date,
                    ignore_inactive=self._yes(request, "ignore_inactive", True),
                )
            else:
                raise ValueError("type must be 'sales_gp' or 'ytd_sales'")
            return Response(data)
        except ValueError as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=False, methods=["get"], url_path="items-sold")
    def items_sold_report(self, request):
        """
        Items Sold (account sales). account=<account number> (blank = all). ?type=
          mtd      start_date, end_date, start_dept, end_dept (numbers),
                   start_supplier, end_supplier (supplier numbers),
                   sort=supplier|department|qty|value|profit
          history  report_date, months=3|12
        """
        from . import items_sold
        from .summary_reports import _salesman_of, salesmen_for_debtors

        try:
            kind = request.query_params.get("type", "mtd")
            debtor = None
            account = request.query_params.get("account")
            if account:
                debtor = (
                    self.get_queryset().filter(dno=account).first()
                    if account.isdigit()
                    else None
                )
                if debtor is None:
                    raise ValueError(f"Account {account} not found")
            debtor_id = debtor.id if debtor else None

            if kind == "mtd":
                start = self._parse_date_param(request, "start_date")
                end = self._parse_date_param(request, "end_date")
                if not start or not end:
                    raise ValueError("start_date and end_date are required")
                if start > end:
                    raise ValueError("start_date must be on or before end_date")

                def dept(name):
                    value = request.query_params.get(name) or None
                    if value is not None and not value.isdigit():
                        raise ValueError(f"{name} must be a department number")
                    return int(value) if value else None

                data = items_sold.mtd_report(
                    start,
                    end,
                    debtor_id=debtor_id,
                    start_dept=dept("start_dept"),
                    end_dept=dept("end_dept"),
                    start_supplier=request.query_params.get("start_supplier") or None,
                    end_supplier=request.query_params.get("end_supplier") or None,
                    sort=request.query_params.get("sort", "department"),
                )
            elif kind == "history":
                months = request.query_params.get("months", "3")
                if months not in ("3", "12"):
                    raise ValueError("months must be 3 or 12")
                data = items_sold.history_report(
                    self._parse_date_param(request, "report_date") or date.today(),
                    months=int(months),
                    debtor_id=debtor_id,
                )
            else:
                raise ValueError("type must be 'mtd' or 'history'")

            if debtor:
                area_names = {
                    s["number"]: s["name"]
                    for s in salesmen_for_debtors(self.get_queryset())
                }
                data["account"] = {
                    "dno": debtor.dno,
                    "name": debtor.dname,
                    "salesman": _salesman_of(debtor, area_names)[1],
                }
            else:
                data["account"] = None
            return Response(data)
        except ValueError as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=False, methods=["get"], url_path="address-labels")
    def address_labels(self, request):
        """
        Address labels. Params: sort=alpha|numeric, salesmen=<comma list of
        'u:<id>' / 'a:<area>' / 'none'> (blank = all), start_account,
        stop_account (account numbers, in the chosen order).
        """
        from .summary_reports import address_labels

        try:
            raw = request.query_params.get("salesmen") or ""
            keys = [("" if k == "none" else k) for k in raw.split(",") if k] or None
            bounds = {}
            for name in ("start_account", "stop_account"):
                value = request.query_params.get(name) or None
                if value is not None and not value.isdigit():
                    raise ValueError(f"{name} must be an account number")
                bounds[name] = int(value) if value else None
            labels = address_labels(
                self.get_queryset(),
                sort=request.query_params.get("sort", "alpha"),
                salesman_keys=keys,
                start_dno=bounds["start_account"],
                stop_dno=bounds["stop_account"],
            )
            return Response({"count": len(labels), "labels": labels})
        except ValueError as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=False, methods=["get"], url_path="area-user-report")
    def area_user_report(self, request):
        """
        Area/User report. ?type=
          ytd         report_date, include_zero
          detailed    start_date, end_date, start_user, end_user (usernames),
                      mode=detailed|totals, by_dept, values=cash|account|both,
                      supplier=<id>
          masterfile  salesmen=<comma list of 'u:<id>' / 'a:<area>' /
                      'none'> (blank = all)
        """
        from . import area_user_report as au
        from .summary_reports import salesman_users

        try:
            kind = request.query_params.get("type", "ytd")
            if kind == "ytd":
                report_date = (
                    self._parse_date_param(request, "report_date") or date.today()
                )
                include_zero = self._yes(request, "include_zero", False)
                usernames = (
                    [
                        u["username"]
                        for u in salesman_users(self.get_queryset(), request.user)
                    ]
                    if include_zero
                    else []
                )
                data = au.ytd_report(
                    report_date, include_zero=include_zero, all_usernames=usernames
                )
            elif kind == "detailed":
                start = self._parse_date_param(request, "start_date")
                end = self._parse_date_param(request, "end_date")
                if not start or not end:
                    raise ValueError("start_date and end_date are required")
                if start > end:
                    raise ValueError("start_date must be on or before end_date")
                supplier = request.query_params.get("supplier") or None
                if supplier is not None and not supplier.isdigit():
                    raise ValueError("supplier must be a supplier id")
                data = au.detailed_report(
                    start,
                    end,
                    start_user=request.query_params.get("start_user") or None,
                    end_user=request.query_params.get("end_user") or None,
                    mode=request.query_params.get("mode", "detailed"),
                    by_dept=self._yes(request, "by_dept", False),
                    values=request.query_params.get("values", "both"),
                    supplier_id=int(supplier) if supplier else None,
                )
            elif kind == "masterfile":
                raw = request.query_params.get("salesmen") or ""
                keys = [("" if k == "none" else k) for k in raw.split(",") if k] or None
                data = au.masterfile_report(self.get_queryset(), keys=keys)
            else:
                raise ValueError("type must be ytd, detailed or masterfile")
            return Response(data)
        except ValueError as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=False, methods=["get"], url_path="transactions-report")
    def transactions_report(self, request):
        """
        Transactions report. Params: start_date, end_date (required),
        mode=detailed|totals, kinds=<comma list of transactions_report
        KIND_KEYS> (blank = all).
        """
        from .transactions_report import KIND_KEYS, transactions_report

        try:
            start = self._parse_date_param(request, "start_date")
            end = self._parse_date_param(request, "end_date")
            if not start or not end:
                raise ValueError("start_date and end_date are required")
            if start > end:
                raise ValueError("start_date must be on or before end_date")
            kinds = [
                k for k in (request.query_params.get("kinds") or "").split(",") if k
            ]
            unknown = [k for k in kinds if k not in KIND_KEYS]
            if unknown:
                raise ValueError("Unknown transaction kind: " + ", ".join(unknown))
            data = transactions_report(
                self.get_queryset(),
                start,
                end,
                kinds=kinds,
                mode=request.query_params.get("mode", "detailed"),
            )
            return Response(data)
        except ValueError as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=False, methods=["get"], url_path="department-analysis")
    def department_analysis(self, request):
        """
        Department Analysis report. ?type=
          current       report_date, include_zero, include_vat, start_dept
                        (month to the report date)
          ytd           report_date, include_zero (Jan to the report month)
          detailed      report_date, start_dept, end_dept,
                        mode=detailed|totals, account=<account number>
          cash_account  start_date, end_date, include_qty
        """
        from . import department_analysis as da

        try:
            kind = request.query_params.get("type", "current")
            report_date = self._parse_date_param(request, "report_date") or date.today()

            def dept(name):
                raw = request.query_params.get(name)
                if raw in (None, ""):
                    return None
                if not raw.isdigit():
                    raise ValueError(f"{name} must be a department number")
                return int(raw)

            if kind == "current":
                data = da.current_report(
                    report_date,
                    include_zero=self._yes(request, "include_zero", False),
                    include_vat=self._yes(request, "include_vat", False),
                    start_dept=dept("start_dept"),
                )
            elif kind == "ytd":
                data = da.ytd_report(
                    report_date, include_zero=self._yes(request, "include_zero", False)
                )
            elif kind == "detailed":
                mode = request.query_params.get("mode", "detailed")
                if mode not in ("detailed", "totals"):
                    raise ValueError("mode must be 'detailed' or 'totals'")
                debtor_id = None
                account = request.query_params.get("account")
                if account:
                    debtor = (
                        self.get_queryset().filter(dno=account).first()
                        if account.isdigit()
                        else None
                    )
                    if debtor is None:
                        raise ValueError(f"Account {account} not found")
                    debtor_id = debtor.id
                data = da.detailed_report(
                    report_date,
                    start_dept=dept("start_dept"),
                    end_dept=dept("end_dept"),
                    mode=mode,
                    debtor_id=debtor_id,
                )
            elif kind == "cash_account":
                start = self._parse_date_param(request, "start_date")
                end = self._parse_date_param(request, "end_date")
                if not start or not end:
                    raise ValueError("start_date and end_date are required")
                if start > end:
                    raise ValueError("start_date must be on or before end_date")
                data = da.cash_account_report(
                    start, end, include_qty=self._yes(request, "include_qty", False)
                )
            else:
                raise ValueError("type must be current, ytd, detailed or cash_account")
            return Response(data)
        except ValueError as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=False, methods=["get"], url_path="account-details")
    def account_details(self, request):
        """
        Account Details report. Params: address=postal|delivery|both|none
        (default both), sort=alpha|numeric (default alpha),
        credit_limit=yes|no (default yes), by_salesman=yes|no (default no),
        salesman_user=<user id> or legacy salesman=<sales area number>
        limits the report to one salesman.
        """
        from .summary_reports import account_details_report

        try:
            salesman = request.query_params.get("salesman") or None
            if salesman is not None and not salesman.isdigit():
                raise ValueError("salesman must be a sales area number")
            salesman_user = request.query_params.get("salesman_user") or None
            if salesman_user is not None and not salesman_user.isdigit():
                raise ValueError("salesman_user must be a user id")
            data = account_details_report(
                self.get_queryset(),
                address=request.query_params.get("address", "both"),
                sort=request.query_params.get("sort", "alpha"),
                include_credit_limit=self._yes(request, "credit_limit", True),
                by_salesman=self._yes(request, "by_salesman", False),
                salesman=salesman,
                salesman_user=salesman_user,
            )
            return Response(data)
        except ValueError as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    # ---- Total Debtors Summary enquiry ----

    @staticmethod
    def _parse_date_param(request, name):
        value = request.query_params.get(name)
        if not value:
            return None
        return date.fromisoformat(value)

    @staticmethod
    def _yes(request, name, default):
        value = request.query_params.get(name)
        if value is None or value == "":
            return default
        return value.strip().lower() in ("1", "true", "yes", "y")

    @action(detail=False, methods=["get"], url_path="summary/weekly")
    def summary_weekly(self, request):
        """
        Weekly age analysis. Params: as_of (YYYY-MM-DD, default today),
        sort=alpha|numeric, include_no_transactions=yes|no,
        salesman_user=<user id> or legacy salesman=<sales area number>
        (both optional) limits the report to one salesman.
        """
        from .summary_reports import weekly_age_analysis

        try:
            sort = request.query_params.get("sort", "alpha")
            if sort not in ("alpha", "numeric"):
                raise ValueError("sort must be 'alpha' or 'numeric'")
            salesman = request.query_params.get("salesman") or None
            if salesman is not None and not salesman.isdigit():
                raise ValueError("salesman must be a sales area number")
            salesman_user = request.query_params.get("salesman_user") or None
            if salesman_user is not None and not salesman_user.isdigit():
                raise ValueError("salesman_user must be a user id")
            data = weekly_age_analysis(
                self.get_queryset(),
                as_of=self._parse_date_param(request, "as_of"),
                sort=sort,
                include_no_transactions=self._yes(
                    request, "include_no_transactions", True
                ),
                salesman=salesman,
                salesman_user=salesman_user,
            )
            return Response(data)
        except ValueError as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=False, methods=["get"], url_path="summary/monthly")
    def summary_monthly(self, request):
        """
        Monthly age analysis. Params: sort=alpha|numeric|value,
        skip_zero=yes|no, salesman_user=<user id> or legacy
        salesman=<sales area number> (both optional).
        """
        from .summary_reports import monthly_age_analysis

        try:
            sort = request.query_params.get("sort", "alpha")
            if sort not in ("alpha", "numeric", "value"):
                raise ValueError("sort must be 'alpha', 'numeric' or 'value'")
            salesman = request.query_params.get("salesman") or None
            if salesman is not None and not salesman.isdigit():
                raise ValueError("salesman must be a sales area number")
            salesman_user = request.query_params.get("salesman_user") or None
            if salesman_user is not None and not salesman_user.isdigit():
                raise ValueError("salesman_user must be a user id")
            data = monthly_age_analysis(
                self.get_queryset(),
                sort=sort,
                skip_zero=self._yes(request, "skip_zero", False),
                salesman=salesman,
                salesman_user=salesman_user,
            )
            return Response(data)
        except ValueError as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=False, methods=["get"], url_path="salesman-users")
    def salesman_users(self, request):
        """Active users of this tenant that can be allocated as salesmen."""
        from .summary_reports import salesman_users

        return Response(salesman_users(self.get_queryset(), request.user))

    @action(detail=False, methods=["get"], url_path="summary/salesmen")
    def summary_salesmen(self, request):
        """Salesmen (DAREA numbers) available to filter the monthly summary."""
        from .summary_reports import salesmen_for_debtors

        return Response(salesmen_for_debtors(self.get_queryset()))

    @action(detail=False, methods=["get"], url_path="summary/control")
    def summary_control(self, request):
        """
        Control enquiry. Params: start_date, end_date (YYYY-MM-DD; default
        first of the current month to today).
        """
        from .summary_reports import control_enquiry

        try:
            start_date = self._parse_date_param(request, "start_date")
            end_date = self._parse_date_param(request, "end_date")
            if start_date and end_date and start_date > end_date:
                raise ValueError("start_date must be on or before end_date")
            data = control_enquiry(
                self.get_queryset(), start_date=start_date, end_date=end_date
            )
            return Response(data)
        except ValueError as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=False, methods=["get"])
    def invoices(self, request):
        """Get invoice records for debtors."""
        import logging

        logger = logging.getLogger(__name__)
        try:
            debtor_id = request.query_params.get("debtor")
            start_date = request.query_params.get("start_date")
            end_date = request.query_params.get("end_date")

            # Handle limit parameter with proper error handling
            limit_param = request.query_params.get("limit", "100")
            try:
                limit = int(limit_param)
            except (ValueError, TypeError):
                limit = 100
            limit = min(max(limit, 1), 1000)  # Clamp between 1 and 1000

            logger.info(
                f"Fetching invoices with debtor_id={debtor_id}, start={start_date}, end={end_date}, limit={limit}"
            )

            # FIX: use correct field names from DebtorTransaction model
            invoices = DebtorTransaction.objects.filter(transaction_type="IN")

            if debtor_id:
                invoices = invoices.filter(debtor_id=debtor_id)
            if start_date:
                invoices = invoices.filter(transaction_date__gte=start_date)
            if end_date:
                invoices = invoices.filter(transaction_date__lte=end_date)

            invoices = invoices.order_by("-transaction_date")[:limit]

            serializer = DebtorTransactionSerializer(invoices, many=True)
            return Response(serializer.data)
        except Exception as e:
            logger.error(f"Error fetching invoices: {str(e)}", exc_info=True)
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

    @action(detail=True, methods=["post"])
    def convert_category(self, request, dno=None):
        """
        Convert debtor to a different account category (Open Item <-> BBF).
        See DebtorService.convert_account_category for the Debtopen
        take-on/clear-down this triggers.
        """
        try:
            debtor = self.get_object()
            new_category = request.data.get("category")

            if new_category is None:
                return Response(
                    {"error": "Category is required"},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            valid_categories = {choice[0] for choice in Debtor.ACCOUNT_TYPE_CHOICES}
            if new_category not in valid_categories:
                return Response(
                    {"error": f"Category must be one of {sorted(valid_categories)}"},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            DebtorService.convert_account_category(debtor, new_category)

            return Response(
                {
                    "status": "success",
                    "message": f"Debtor {debtor.dno} converted to category {new_category}",
                }
            )
        except Exception as e:
            return Response({"error": str(e)}, status=status.HTTP_400_BAD_REQUEST)

    @action(detail=True, methods=["get"], url_path="age_analysis")
    def age_analysis_detail(self, request, dno=None):
        """Get the aged-balance breakdown for a single debtor."""
        try:
            debtor = self.get_object()

            buckets = [
                {"label": "Current", "amount": float(debtor.dcrnt)},
                {"label": "1-30 Days", "amount": float(debtor.d30)},
                {"label": "31-60 Days", "amount": float(debtor.d60)},
                {"label": "61-90 Days", "amount": float(debtor.d90)},
                {"label": "91-120 Days", "amount": float(debtor.d120)},
                {"label": "121-150 Days", "amount": float(debtor.d150)},
                {"label": "150+ Days", "amount": float(debtor.d180)},
            ]
            total_balance = float(debtor.total_balance)
            for bucket in buckets:
                bucket["percentage"] = (
                    (bucket["amount"] / total_balance * 100) if total_balance else 0
                )

            data = {
                "debtor_id": debtor.id,
                "debtor_number": str(debtor.dno),
                "debtor_name": debtor.dname,
                "buckets": buckets,
                "total_balance": total_balance,
                "credit_limit": float(debtor.dclimit),
                "utilization_percentage": (
                    float(debtor.total_balance) / float(debtor.dclimit) * 100
                    if debtor.dclimit > 0
                    else 0
                ),
                "analysis_date": str(date.today()),
            }
            return Response(data)
        except Exception as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=True, methods=["get"])
    def statement(self, request, dno=None):
        """Get a debtor statement for a period (opening/closing balance + transactions)."""
        try:
            debtor = self.get_object()
            start_date = request.query_params.get("start_date")
            end_date = request.query_params.get("end_date")

            statement_data = DebtorService.get_debtor_statement(
                debtor, start_date=start_date, end_date=end_date
            )
            # ?output=html returns the printable statement (same markup that
            # email_statement sends). Not ?format= — DRF reserves that for
            # renderer negotiation and would 404 on an unknown format.
            if request.query_params.get("output") == "html":
                html = DebtorService.render_statement_html(
                    statement_data, tenant=getattr(request, "tenant", None)
                )
                return HttpResponse(html, content_type="text/html; charset=utf-8")
            from .services import statement_amount

            txns = statement_data["transactions"]
            serialized = DebtorTransactionSerializer(txns, many=True).data
            # `amount` is the line's effect on the balance (credits
            # negative), whatever sign the row was stored with.
            for row, txn in zip(serialized, txns):
                row["amount"] = statement_amount(txn.transaction_type, txn.total_amount)
            statement_data["transactions"] = serialized
            statement_data["debtor"] = DebtorListSerializer(debtor).data
            return Response(statement_data)
        except Exception as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=False, methods=["post"], url_path="statements/run")
    def statements_run(self, request):
        """
        Current-period statement run for many accounts.

        mode: "preview" (list the accounts, default), "print" (one HTML page
        with every statement) or "email" (send each account its statement).
        Options: see statements.parse_options - period (YYYY-MM),
        statement_date, layout pdf|standard, output_format bbf|open_item,
        accounts all|exclude_zero|exclude_zero_negative, sort alpha|numeric,
        salesman / salesman_user, dno_from, dno_to, start_at, bypass_email,
        only_with_email, include_cod_zero, dnos (explicit accounts),
        remittance, footer, address postal|delivery.
        """
        from . import statements

        mode = request.data.get("mode") or "preview"
        if mode not in ("preview", "print", "email"):
            return Response(
                {"error": "mode must be preview, print or email"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            opts = statements.parse_options(request.data)
            tenant = getattr(request, "tenant", None)
            qs = self.get_queryset()
            if mode == "print":
                html, _ = statements.print_statements(qs, opts, tenant)
                return HttpResponse(html, content_type="text/html; charset=utf-8")
            if mode == "email":
                return Response(statements.email_statements(qs, opts, tenant))
            start, end = statements.period_bounds(opts.period)
            accounts = statements.select_accounts(qs, opts)
        except ValueError as e:
            return Response({"error": str(e)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(
            {
                "start_date": start,
                "end_date": end,
                "count": len(accounts),
                "accounts": [
                    {
                        "dno": d.dno,
                        "name": d.dname,
                        "email": d.email,
                        "salesman": d.salesman_name
                        or (str(d.darea) if d.darea is not None else ""),
                        "amount_due": amount,
                    }
                    for d, amount in accounts
                ],
            }
        )

    @action(detail=True, methods=["post"])
    def email_statement(self, request, dno=None):
        """
        Email a debtor statement for a period.

        Body: start_date, end_date (YYYY-MM-DD), recipient_email (optional —
        defaults to the debtor's email on file), message (optional note shown
        above the statement).
        """
        from django.conf import settings
        from django.core.exceptions import ValidationError as DjangoValidationError
        from django.core.mail import EmailMultiAlternatives
        from django.core.validators import validate_email
        from django.utils.html import strip_tags

        debtor = self.get_object()
        recipient = (request.data.get("recipient_email") or debtor.email or "").strip()
        if not recipient:
            return Response(
                {
                    "error": "This debtor has no email address on file. Enter one to send the statement."
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            validate_email(recipient)
        except DjangoValidationError:
            return Response(
                {"error": f"'{recipient}' is not a valid email address."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            statement_data = DebtorService.get_debtor_statement(
                debtor,
                start_date=request.data.get("start_date") or None,
                end_date=request.data.get("end_date") or None,
            )
        except Exception as e:
            return Response({"error": str(e)}, status=status.HTTP_400_BAD_REQUEST)

        tenant = getattr(request, "tenant", None)
        company = (
            getattr(tenant, "company_name", "") or getattr(tenant, "name", "") or ""
        )
        message = request.data.get("message") or (
            f"Dear {debtor.dname},\n\nPlease find your statement below."
            + (f"\n\nKind regards,\n{company}" if company else "")
        )
        html = DebtorService.render_statement_html(
            statement_data, tenant=tenant, message=message
        )
        end_date = statement_data["end_date"]
        end_label = (
            end_date if isinstance(end_date, str) else end_date.strftime("%d/%m/%Y")
        )
        subject = f"Statement for account {debtor.dno} as at {end_label}"
        if company:
            subject = f"{company} - {subject}"

        sender_email = getattr(tenant, "email", "") or settings.DEFAULT_FROM_EMAIL
        from_email = f"{company} <{sender_email}>" if company else sender_email

        try:
            email = EmailMultiAlternatives(
                subject=subject,
                body=strip_tags(html),
                from_email=from_email,
                to=[recipient],
            )
            email.attach_alternative(html, "text/html")
            email.send(fail_silently=False)
        except Exception as e:
            logger.error(
                f"[DebtorStatement] Failed to email statement for {debtor.dno}: {e}",
                exc_info=True,
            )
            return Response(
                {"error": f"Failed to send email: {e}"},
                status=status.HTTP_502_BAD_GATEWAY,
            )

        return Response(
            {
                "success": True,
                "message": f"Statement emailed to {recipient}",
                "recipient": recipient,
            }
        )

    @action(detail=True, methods=["get"], url_path="sales-history")
    def sales_history(self, request, dno=None):
        """
        Account Sales History: one row per item line sold to this debtor,
        with transaction type (Invoice / Cash Sale / Credit Note ...),
        transaction number, stock code and department.
        """
        from .sales_history import account_sales_history

        try:
            debtor = self.get_object()
            rows = account_sales_history(
                debtor,
                start_date=request.query_params.get("start_date") or None,
                end_date=request.query_params.get("end_date") or None,
            )
            return Response(
                {
                    "account_number": debtor.dno,
                    "account_name": debtor.dname,
                    "sales_transactions": rows,
                }
            )
        except Exception as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )


class DebtorTransactionViewSet(
    ModuleFunctionPermissionMixin, ShopFilterMixin, viewsets.ReadOnlyModelViewSet
):
    """
    ViewSet for debtor transactions (DEBTRAN).
    """

    access_module = "debtors"
    queryset = DebtorTransaction.objects.all()
    serializer_class = DebtorTransactionSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.OrderingFilter]
    filterset_class = DebtorTransactionFilter
    # FIX: use correct field names from DebtorTransaction model
    ordering_fields = ["transaction_date", "total_amount"]
    ordering = ["-transaction_date"]

    def get_queryset(self):
        # FIX: select_related uses correct FK name 'debtor'
        return super().get_queryset().select_related("debtor")

    @action(detail=False, methods=["get"])
    def summary(self, request):
        """Get transaction summary by type."""
        try:
            summary = (
                self.get_queryset()
                .values("transaction_type")
                .annotate(count=Count("id"), total=Sum("total_amount"))
                .order_by("transaction_type")
            )
            return Response(list(summary))
        except Exception as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=False, methods=["get"])
    def monthly_trends(self, request):
        """Get monthly transaction trends for the past year."""
        try:
            trends = (
                self.get_queryset()
                .filter(transaction_date__gte=date.today() - timedelta(days=365))
                .annotate(month=TruncMonth("transaction_date"))
                .values("month", "transaction_type")
                .annotate(count=Count("id"), total=Sum("total_amount"))
                .order_by("month", "transaction_type")
            )
            return Response(list(trends))
        except Exception as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=False, methods=["get"])
    def aging_summary(self, request):
        """Get aging summary for all outstanding transactions."""
        try:
            aging = DebtorTransaction.objects.aging_analysis()
            return Response(aging)
        except Exception as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=False, methods=["get"])
    def debtor_summary(self, request):
        """Get summary of outstanding balance by debtor."""
        try:
            # FIX: use correct FK 'debtor' and field names
            summary = (
                self.get_queryset()
                .filter(transaction_type__in=["IN", "CS"], is_allocated=False)
                .values("debtor", "debtor__name")
                .annotate(
                    outstanding=Sum("total_amount"), transaction_count=Count("id")
                )
                .order_by("-outstanding")
            )
            return Response(list(summary))
        except Exception as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(
        detail=False,
        methods=["post"],
        permission_classes=[IsAuthenticated, CanPostInvoice],
    )
    def post_receipt(self, request):
        """Record a receipt (payment) against a debtor's account."""
        try:
            # NOTE: "debtor_id" here is the debtor's business account number
            # (Debtor.dno) — the value every frontend list/picker calls
            # debtor.id (DebtorListSerializer/DebtorDetailSerializer alias
            # id=dno, and DebtorViewSet itself resolves /debtors/{x}/ via
            # lookup_field="dno"), NOT Django's internal auto pk. A raw
            # pk= lookup here would only coincidentally succeed when dno
            # happens to equal the internal id (e.g. freshly seeded demo
            # data) and fail for any real imported dataset.
            debtor = Debtor.objects.get(dno=request.data.get("debtor_id"))
            amount = Decimal(str(request.data.get("amount", 0)))
            trans = DebtorService.post_receipt(
                debtor=debtor,
                amount=amount,
                custref=request.data.get("reference_number", ""),
            )
            return Response(
                DebtorTransactionSerializer(trans).data, status=status.HTTP_201_CREATED
            )
        except Debtor.DoesNotExist:
            return Response(
                {"status": "error", "message": "Debtor not found"},
                status=status.HTTP_404_NOT_FOUND,
            )
        except ValueError as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )
        except Exception as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(
        detail=False,
        methods=["post"],
        permission_classes=[IsAuthenticated, CanPostInvoice],
    )
    def post_debit(self, request):
        """Post a debit journal (increases the amount owing)."""
        try:
            # NOTE: "debtor_id" here is the debtor's business account number
            # (Debtor.dno) — the value every frontend list/picker calls
            # debtor.id (DebtorListSerializer/DebtorDetailSerializer alias
            # id=dno, and DebtorViewSet itself resolves /debtors/{x}/ via
            # lookup_field="dno"), NOT Django's internal auto pk. A raw
            # pk= lookup here would only coincidentally succeed when dno
            # happens to equal the internal id (e.g. freshly seeded demo
            # data) and fail for any real imported dataset.
            debtor = Debtor.objects.get(dno=request.data.get("debtor_id"))
            amount = Decimal(str(request.data.get("amount", 0)))
            trans = DebtorService.post_journal(
                debtor=debtor,
                journal_type="JD",
                amount=amount,
                custref=request.data.get("description", ""),
                age_period=str(request.data.get("age_period", "0")),
            )
            return Response(
                DebtorTransactionSerializer(trans).data, status=status.HTTP_201_CREATED
            )
        except Debtor.DoesNotExist:
            return Response(
                {"status": "error", "message": "Debtor not found"},
                status=status.HTTP_404_NOT_FOUND,
            )
        except ValueError as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )
        except Exception as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(
        detail=False,
        methods=["post"],
        permission_classes=[IsAuthenticated, CanPostInvoice],
    )
    def post_credit(self, request):
        """Post a credit journal (reduces the amount owing)."""
        try:
            # NOTE: "debtor_id" here is the debtor's business account number
            # (Debtor.dno) — the value every frontend list/picker calls
            # debtor.id (DebtorListSerializer/DebtorDetailSerializer alias
            # id=dno, and DebtorViewSet itself resolves /debtors/{x}/ via
            # lookup_field="dno"), NOT Django's internal auto pk. A raw
            # pk= lookup here would only coincidentally succeed when dno
            # happens to equal the internal id (e.g. freshly seeded demo
            # data) and fail for any real imported dataset.
            debtor = Debtor.objects.get(dno=request.data.get("debtor_id"))
            amount = Decimal(str(request.data.get("amount", 0)))
            trans = DebtorService.post_journal(
                debtor=debtor,
                journal_type="JC",
                amount=amount,
                custref=request.data.get("description", ""),
                age_period=str(request.data.get("age_period", "0")),
            )
            return Response(
                DebtorTransactionSerializer(trans).data, status=status.HTTP_201_CREATED
            )
        except Debtor.DoesNotExist:
            return Response(
                {"status": "error", "message": "Debtor not found"},
                status=status.HTTP_404_NOT_FOUND,
            )
        except ValueError as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )
        except Exception as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(
        detail=False,
        methods=["post"],
        permission_classes=[IsAuthenticated, CanChargeInterest],
    )
    def charge_interest(self, request):
        """
        Charge interest on a single debtor's overdue balance. If `amount` is
        given, that value is charged directly (manual override); otherwise
        it's computed from the debtor's aged balances via
        DebtorService.calculate_interest using `rate` (fraction, e.g. 0.01
        for 1%), `start_period` (2=30 days .. 7=180 days) and
        `charge_credit_balances`.
        """
        try:
            # NOTE: "debtor_id" here is the debtor's business account number
            # (Debtor.dno) — the value every frontend list/picker calls
            # debtor.id (DebtorListSerializer/DebtorDetailSerializer alias
            # id=dno, and DebtorViewSet itself resolves /debtors/{x}/ via
            # lookup_field="dno"), NOT Django's internal auto pk. A raw
            # pk= lookup here would only coincidentally succeed when dno
            # happens to equal the internal id (e.g. freshly seeded demo
            # data) and fail for any real imported dataset.
            debtor = Debtor.objects.get(dno=request.data.get("debtor_id"))
            raw_amount = request.data.get("amount")
            if raw_amount:
                interest = Decimal(str(raw_amount))
            else:
                interest = DebtorService.calculate_interest(
                    debtor,
                    rate=float(request.data.get("rate", 0.01)),
                    start_period=int(request.data.get("start_period", 2)),
                    charge_credit_balances=bool(
                        request.data.get("charge_credit_balances", False)
                    ),
                )
            if interest <= 0:
                return Response(
                    {"status": "error", "message": "No interest to charge"},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            trans = DebtorService.post_debtran(
                debtor=debtor,
                dtype="INT",
                dttot=interest,
                dtsub=interest,
                dtgst=Decimal("0.00"),
                custref="Interest Charge",
            )
            return Response(
                DebtorTransactionSerializer(trans).data, status=status.HTTP_201_CREATED
            )
        except Debtor.DoesNotExist:
            return Response(
                {"status": "error", "message": "Debtor not found"},
                status=status.HTTP_404_NOT_FOUND,
            )
        except ValueError as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )
        except Exception as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(
        detail=False,
        methods=["post"],
        permission_classes=[IsAuthenticated, CanChargeInterest],
    )
    def charge_interest_batch(self, request):
        """
        Month-end interest run — manual §2.2 "3. Interest Charging": "This
        should only be done at month end after a backup." Charges every
        debtor with dintflag='Y' via DebtorService.charge_interest_batch.
        """
        try:
            result = DebtorService.charge_interest_batch(
                rate=float(request.data.get("rate", 0.01)),
                start_period=int(request.data.get("start_period", 2)),
                charge_credit_balances=bool(
                    request.data.get("charge_credit_balances", False)
                ),
            )
            return Response({"status": "success", **result})
        except Exception as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )


class DebteopenViewSet(
    ModuleFunctionPermissionMixin, ShopFilterMixin, viewsets.ModelViewSet
):
    """
    ViewSet for open item transactions (DEBTOPEN).
    """

    access_module = "debtors"
    queryset = Debtopen.objects.all()
    serializer_class = DebteopenSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.OrderingFilter]
    filterset_class = DebteopenFilter
    ordering_fields = ["date", "total"]
    ordering = ["-date"]

    def get_queryset(self):
        # FIX: select_related uses correct FK name 'dno'
        return super().get_queryset().select_related("dno")

    @action(detail=False, methods=["get"])
    def outstanding(self, request):
        """Get all outstanding open items."""
        try:
            outstanding = self.get_queryset().filter(balancedue__gt=0, posted="Y")

            page = self.paginate_queryset(outstanding)
            if page is not None:
                serializer = DebteopenSerializer(page, many=True)
                return self.get_paginated_response(serializer.data)

            serializer = DebteopenSerializer(outstanding, many=True)
            return Response(serializer.data)
        except Exception as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(
        detail=True,
        methods=["post"],
        permission_classes=[IsAuthenticated, CanPostInvoice],
    )
    def allocate(self, request, pk=None):
        """
        Allocate payment against a single open item. Routes through
        DebtorService.apply_receipt_allocation — same audited path as
        allocate_receipt (the batch/multi-item variant) — so every
        allocation gets a ReceiptAllocation row and DebtorAudit entry and
        the full-settlement-only discount rule is enforced, rather than
        directly mutating balancedue with no trail.
        """
        try:
            open_item = self.get_object()
            allocation_amount = Decimal(str(request.data.get("amount", 0)))
            settlement_discount = request.data.get("settlement_discount", 0)
            receipt_id = request.data.get("receipt_transaction_id") or request.data.get(
                "receipt_id"
            )

            with db_transaction.atomic():
                if receipt_id:
                    receipt_transaction = DebtorTransaction.objects.get(
                        pk=receipt_id, debtor=open_item.dno
                    )
                else:
                    debtor = Debtor.objects.select_for_update().get(pk=open_item.dno_id)
                    receipt_transaction = DebtorService.post_receipt(
                        debtor=debtor, amount=allocation_amount
                    )

                DebtorService.apply_receipt_allocation(
                    open_item=open_item,
                    amount_paid=allocation_amount,
                    settlement_discount=settlement_discount,
                    receipt_transaction=receipt_transaction,
                )

            open_item.refresh_from_db()
            return Response(
                {
                    "status": "success",
                    "message": "Payment allocated successfully",
                    "new_balance": float(open_item.balancedue),
                }
            )
        except DebtorTransaction.DoesNotExist:
            return Response(
                {"status": "error", "message": "Receipt transaction not found"},
                status=status.HTTP_404_NOT_FOUND,
            )
        except ValueError as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )
        except Exception as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(
        detail=False,
        methods=["post"],
        url_path="allocate",
        permission_classes=[IsAuthenticated, CanPostInvoice],
    )
    def allocate_receipt(self, request):
        """
        Batch-allocate a single receipt across one or more open items for a
        debtor. Payload: {debtor_id, receipt_amount, allocations: [{open_item_id, amount}, ...]}
        """
        debtor_id = request.data.get("debtor_id")
        allocations = request.data.get("allocations") or []

        if not allocations:
            return Response(
                {"status": "error", "message": "No allocations provided"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        receipt_id = request.data.get("receipt_transaction_id") or request.data.get(
            "receipt_id"
        )

        results = []
        try:
            with db_transaction.atomic():
                # debtor_id here is the business account number (Debtor.dno)
                # — same convention as DebtorTransactionViewSet's actions —
                # not Django's internal pk. Resolve it once up front so
                # every lookup below uses the real internal pk.
                debtor = Debtor.objects.select_for_update().get(dno=debtor_id)

                # Route through the same DebtorTransaction the receipt was
                # posted against — required now that allocations persist a
                # ReceiptAllocation row (FK to DebtorTransaction). Falls back
                # to synthesizing one for callers that only ever used this
                # endpoint's old "just reduce balancedue" behavior without
                # posting a receipt first.
                if receipt_id:
                    receipt_transaction = DebtorTransaction.objects.get(
                        pk=receipt_id, debtor=debtor
                    )
                else:
                    total_amount = sum(Decimal(str(a["amount"])) for a in allocations)
                    receipt_transaction = DebtorService.post_receipt(
                        debtor=debtor, amount=total_amount
                    )

                for alloc in allocations:
                    open_item = Debtopen.objects.select_for_update().get(
                        pk=alloc["open_item_id"], dno=debtor
                    )
                    DebtorService.apply_receipt_allocation(
                        open_item=open_item,
                        amount_paid=alloc["amount"],
                        settlement_discount=alloc.get("settlement_discount", 0),
                        receipt_transaction=receipt_transaction,
                    )
                    results.append(
                        {
                            "open_item_id": open_item.id,
                            "new_balance": float(open_item.balancedue),
                        }
                    )

            return Response({"status": "success", "allocations": results})
        except Debtor.DoesNotExist:
            return Response(
                {"status": "error", "message": "Debtor not found"},
                status=status.HTTP_404_NOT_FOUND,
            )
        except Debtopen.DoesNotExist:
            return Response(
                {"status": "error", "message": "Open item not found for this debtor"},
                status=status.HTTP_404_NOT_FOUND,
            )
        except (ValueError, KeyError) as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )


class DpdcViewSet(
    ModuleFunctionPermissionMixin, ShopFilterMixin, viewsets.ModelViewSet
):
    """
    ViewSet for post-dated cheques (DPDC).
    """

    access_module = "debtors"
    # "process" (mark received) and "cancel" (mark dishonoured) are cheque
    # lifecycle transactions, not the MAINTENANCE the fallback would assign
    # "process" (no keyword match) or the ambiguous match "cancel" gets
    # from the MAINTENANCE keyword list (meant for cancelling documents,
    # not this cheque-status transition).
    action_function_types = {"process": "TRANSACTIONS", "cancel": "TRANSACTIONS"}
    queryset = Dpdc.objects.all()
    serializer_class = DpdcSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.OrderingFilter]
    filterset_class = DpdcFilter
    ordering_fields = ["date", "amount"]
    ordering = ["date"]

    def get_queryset(self):
        return super().get_queryset().select_related("dno")

    @action(detail=False, methods=["get"])
    def active(self, request):
        """Get all outstanding post-dated cheques."""
        try:
            active = self.get_queryset().filter(status="OUTSTANDING")

            page = self.paginate_queryset(active)
            if page is not None:
                serializer = DpdcSerializer(page, many=True)
                return self.get_paginated_response(serializer.data)

            serializer = DpdcSerializer(active, many=True)
            return Response(serializer.data)
        except Exception as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=False, methods=["get"])
    def due_today(self, request):
        """Get PDCs due today."""
        try:
            today = date.today()
            pdcs = self.get_queryset().filter(date=today, status="OUTSTANDING")

            if not pdcs.exists():
                return Response(
                    {
                        "status": "no_data",
                        "message": "No post-dated cheques due today",
                        "data": [],
                    }
                )

            serializer = DpdcSerializer(pdcs, many=True)
            return Response(serializer.data)
        except Exception as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=True, methods=["post"])
    def process(self, request, pk=None):
        """Mark cheque as received (banked, awaiting clearance)."""
        try:
            pdc = self.get_object()

            if pdc.status == "CLEARED":
                return Response(
                    {"status": "error", "message": "PDC already cleared"},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            pdc.status = "RECEIVED"
            pdc.received_date = date.today()
            pdc.save(update_fields=["status", "received_date"])

            return Response({"status": "success", "message": "PDC marked as received"})
        except Exception as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        """Mark a post-dated cheque as dishonoured."""
        try:
            pdc = self.get_object()

            if pdc.status == "DISHONOURED":
                return Response(
                    {"error": "PDC already marked dishonoured"},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            if pdc.status == "CLEARED":
                return Response(
                    {"error": "Cannot dishonour a cleared PDC"},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            pdc.status = "DISHONOURED"
            update_fields = ["status"]

            cancellation_note = request.data.get("notes")
            reason = request.data.get("cancellation_reason")
            if cancellation_note or reason:
                note_line = f"[Cancelled{f' - {reason}' if reason else ''}] {cancellation_note or ''}".strip()
                pdc.notes = (
                    f"{pdc.notes}\n{note_line}".strip() if pdc.notes else note_line
                )
                update_fields.append("notes")

            pdc.save(update_fields=update_fields)

            return Response(
                {"status": "success", "message": "PDC marked as dishonoured"}
            )
        except Exception as e:
            return Response({"error": str(e)}, status=status.HTTP_400_BAD_REQUEST)


class DebtorAuditViewSet(
    ModuleFunctionPermissionMixin, ShopFilterMixin, viewsets.ReadOnlyModelViewSet
):
    """
    ViewSet for debtor audit records (DEBTORAUD).
    """

    access_module = "debtors"
    queryset = DebtorAudit.objects.all()
    serializer_class = DebtorAuditSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.OrderingFilter]
    # FIX: 'customer_number' → 'dno' to match DebtorAudit model FK
    filterset_fields = ["dno", "type", "date"]
    ordering_fields = ["date"]
    ordering = ["-date"]

    def get_queryset(self):
        # FIX: select_related uses correct FK name 'dno'
        return super().get_queryset().select_related("dno")


class DareaViewSet(
    ModuleFunctionPermissionMixin, ShopFilterMixin, viewsets.ModelViewSet
):
    """
    ViewSet for sales area/salesman data (DAREA).
    """

    access_module = "debtors"
    action_function_types = {
        "create": "MAINTENANCE",
        "update": "MAINTENANCE",
        "partial_update": "MAINTENANCE",
    }
    queryset = Darea.objects.all()
    serializer_class = DareaSerializer
    permission_classes = [IsAuthenticated]
    ordering_fields = ["darea", "dareaname"]
    ordering = ["darea"]


class DocumentSearchViewSet(ModuleFunctionPermissionMixin, viewsets.ViewSet):
    """
    Unified document search endpoint for Stockfinder API integration.
    """

    access_module = "debtors"
    permission_classes = [IsAuthenticated]

    @action(detail=False, methods=["get"], url_path="search")
    def search(self, request):
        try:
            doc_type = request.query_params.get("type", "all").lower()
            doc_number = request.query_params.get("number", "").strip()
            date_from = request.query_params.get("date_from")
            date_to = request.query_params.get("date_to")
            debtor_id = request.query_params.get("debtor_id")
            doc_status = request.query_params.get("status")

            results = {
                "invoices": [],
                "credit_notes": [],
                "cash_sales": [],
                "purchase_orders": [],
                "job_cards": [],
                "total_documents": 0,
            }

            if doc_type in ["invoice", "all"]:
                invoices = Invoice.objects.all()
                if doc_number:
                    invoices = invoices.filter(invoice_number__icontains=doc_number)
                if debtor_id:
                    invoices = invoices.filter(debtor__dno=debtor_id)
                if doc_status:
                    invoices = invoices.filter(status=doc_status)
                if date_from:
                    invoices = invoices.filter(invoice_date__gte=date_from)
                if date_to:
                    invoices = invoices.filter(invoice_date__lte=date_to)
                invoices = invoices.select_related("debtor").values(
                    "id",
                    "invoice_number",
                    "invoice_date",
                    "debtor__name",
                    "total_amount",
                    "status",
                )[:50]
                results["invoices"] = [
                    {
                        "document_id": inv["id"],
                        "document_number": inv["invoice_number"],
                        "document_type": "invoice",
                        "document_date": inv["invoice_date"],
                        "customer": inv["debtor__name"],
                        "amount": float(inv["total_amount"]),
                        "status": inv["status"],
                    }
                    for inv in invoices
                ]

            if doc_type in ["credit_note", "all"]:
                credit_notes = CreditNote.objects.all()
                if doc_number:
                    credit_notes = credit_notes.filter(
                        credit_number__icontains=doc_number
                    )
                if debtor_id:
                    credit_notes = credit_notes.filter(debtor_account=debtor_id)
                if date_from:
                    credit_notes = credit_notes.filter(credit_date__gte=date_from)
                if date_to:
                    credit_notes = credit_notes.filter(credit_date__lte=date_to)
                credit_notes = credit_notes.values(
                    "id",
                    "credit_number",
                    "credit_date",
                    "customer_name",
                    "total_amount",
                    "is_posted",
                )[:50]
                results["credit_notes"] = [
                    {
                        "document_id": cn["id"],
                        "document_number": cn["credit_number"],
                        "document_type": "credit_note",
                        "document_date": cn["credit_date"],
                        "customer": cn["customer_name"],
                        "amount": float(cn["total_amount"]),
                        "status": "POSTED" if cn["is_posted"] else "DRAFT",
                    }
                    for cn in credit_notes
                ]

            if doc_type in ["cash_sale", "all"]:
                cash_sales = CashSale.objects.all()
                if doc_number:
                    cash_sales = cash_sales.filter(sale_number__icontains=doc_number)
                if date_from:
                    cash_sales = cash_sales.filter(sale_date__gte=date_from)
                if date_to:
                    cash_sales = cash_sales.filter(sale_date__lte=date_to)
                cash_sales = cash_sales.values(
                    "id",
                    "sale_number",
                    "sale_date",
                    "customer_name",
                    "total_amount",
                    "is_posted",
                )[:50]
                results["cash_sales"] = [
                    {
                        "document_id": cs["id"],
                        "document_number": cs["sale_number"],
                        "document_type": "cash_sale",
                        "document_date": cs["sale_date"],
                        "customer": cs["customer_name"],
                        "amount": float(cs["total_amount"]),
                        "status": "POSTED" if cs["is_posted"] else "DRAFT",
                    }
                    for cs in cash_sales
                ]

            if doc_type in ["purchase_order", "all"]:
                purchase_orders = PurchaseOrder.objects.all()
                if doc_number:
                    purchase_orders = purchase_orders.filter(
                        po_number__icontains=doc_number
                    )
                if doc_status:
                    purchase_orders = purchase_orders.filter(status=doc_status)
                if date_from:
                    purchase_orders = purchase_orders.filter(po_date__gte=date_from)
                if date_to:
                    purchase_orders = purchase_orders.filter(po_date__lte=date_to)
                purchase_orders = purchase_orders.select_related("supplier").values(
                    "id",
                    "po_number",
                    "po_date",
                    "supplier__cname",
                    "total_amount",
                    "status",
                )[:50]
                results["purchase_orders"] = [
                    {
                        "document_id": po["id"],
                        "document_number": po["po_number"],
                        "document_type": "purchase_order",
                        "document_date": po["po_date"],
                        "supplier": po["supplier__cname"],
                        "amount": float(po["total_amount"]),
                        "status": po["status"],
                    }
                    for po in purchase_orders
                ]

            if doc_type in ["job_card", "all"]:
                job_cards = JobCard.objects.all()
                if doc_number:
                    job_cards = job_cards.filter(job_number__icontains=doc_number)
                if doc_status:
                    job_cards = job_cards.filter(status=doc_status)
                if date_from:
                    job_cards = job_cards.filter(job_date__gte=date_from)
                if date_to:
                    job_cards = job_cards.filter(job_date__lte=date_to)
                job_cards = job_cards.values(
                    "id",
                    "job_number",
                    "job_date",
                    "customer_name",
                    "total_amount",
                    "status",
                )[:50]
                results["job_cards"] = [
                    {
                        "document_id": jc["id"],
                        "document_number": jc["job_number"],
                        "document_type": "job_card",
                        "document_date": jc["job_date"],
                        "customer": jc["customer_name"],
                        "amount": float(jc["total_amount"]),
                        "status": jc["status"],
                    }
                    for jc in job_cards
                ]

            results["total_documents"] = (
                len(results["invoices"])
                + len(results["credit_notes"])
                + len(results["cash_sales"])
                + len(results["purchase_orders"])
                + len(results["job_cards"])
            )

            return Response(results)

        except Exception as e:
            return Response(
                {"status": "error", "message": str(e)},
                status=status.HTTP_400_BAD_REQUEST,
            )
