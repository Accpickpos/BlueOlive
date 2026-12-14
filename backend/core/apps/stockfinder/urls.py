from django.urls import path
from rest_framework.routers import DefaultRouter

from . import external_api
from .views import (
    StockFinderConfigViewSet,
    StockFinderOrderViewSet,
    StockFinderPurchaseOrderViewSet,
    StockFinderWebhookView,
)

app_name = "stockfinder"

router = DefaultRouter()
router.register(r"orders", StockFinderOrderViewSet, basename="order")
router.register(
    r"purchase-orders", StockFinderPurchaseOrderViewSet, basename="purchase-order"
)
router.register(r"configs", StockFinderConfigViewSet, basename="config")

# API that Stockfinder itself calls, authenticated by the shop's connection key.
external_urlpatterns = [
    path("external/ping/", external_api.PingView.as_view(), name="ext-ping"),
    path("external/stock/", external_api.StockView.as_view(), name="ext-stock"),
    path(
        "external/stock/query/",
        external_api.StockQueryView.as_view(),
        name="ext-stock-query",
    ),
    path(
        "external/sales-orders/",
        external_api.SalesOrderView.as_view(),
        name="ext-sales-orders",
    ),
    path(
        "external/purchase-orders/",
        external_api.PurchaseOrderView.as_view(),
        name="ext-purchase-orders",
    ),
    path(
        "external/documents/<str:doc_type>/",
        external_api.DocumentsView.as_view(),
        name="ext-documents",
    ),
]

urlpatterns = (
    [
        # Webhook endpoint for receiving events from Stockfinder
        path("webhook/", StockFinderWebhookView.as_view(), name="webhook"),
    ]
    + external_urlpatterns
    + router.urls
)
