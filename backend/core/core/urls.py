"""
URL configuration for core project.

The `urlpatterns` list routes URLs to views. For more information please see:
    https://docs.djangoproject.com/en/5.2/topics/http/urls/
Examples:
Function views
    1. Add an import:  from my_app import views
    2. Add a URL to urlpatterns:  path('', views.home, name='home')
Class-based views
    1. Add an import:  from other_app.views import Home
    2. Add a URL to urlpatterns:  path('', Home.as_view(), name='home')
Including another URLconf
    1. Import the include() function: from django.urls import include, path
    2. Add a URL to urlpatterns:  path('blog/', include('blog.urls'))
"""

from apps.cash_book.urls import router as cash_book_router
from apps.common.urls import urlpatterns as common_urls
from apps.creditors.urls import urlpatterns as creditors_urls

# Import routers from business apps
from apps.debtors.urls import debtors_router
from apps.gas.urls import router as gas_router
from apps.general_ledger.urls import urlpatterns as general_ledger_urls
from apps.messaging.urls import urlpatterns as messaging_urls
from apps.pos.urls import router as pos_router
from apps.purchase_orders.urls import router as purchase_orders_router
from apps.settings.tax_views import TaxRatesView
from apps.settings.urls import router as settings_router
from apps.settings.views import EmailDocumentView
from apps.stock_control.urls import router as stock_control_router
from apps.stockfinder.urls import router as stockfinder_router

# Health check endpoints
from core.health_checks import health, metrics, ready

# API versioning
from core.versioning import api_version_info, version_detail
from django.conf import settings
from django.conf.urls.static import static
from django.contrib import admin
from django.contrib.auth.mixins import LoginRequiredMixin
from django.urls import include, path, re_path
from django.views.generic import TemplateView
from drf_spectacular.views import (
    SpectacularAPIView,
    SpectacularRedocView,
    SpectacularSwaggerView,
)

# Import subscription router from tenancy
from tenancy.urls import subscription_router


class LoginRequiredTemplateView(LoginRequiredMixin, TemplateView):
    pass


# SECURITY: Tenant staff/admin/manager/accountant users all get is_staff=True
# (see ShopUser.save()), which is Django admin's default login requirement.
# Restrict /admin/ to real platform superusers so tenant users can never
# reach it, even with valid credentials.
def _require_superuser(self, request):
    return bool(request.user and request.user.is_active and request.user.is_superuser)


admin.site.has_permission = _require_superuser.__get__(admin.site, type(admin.site))


# API v1 routes - All endpoints versioned under /api/v1/
v1_api_patterns = [
    # Platform Management
    path("tenants/", include("tenancy.urls")),
    path("shops/", include("tenancy.shops_urls")),  # Root-level shops endpoint
    path("users/", include("shop_users.shops_urls")),  # Root-level users endpoint
    path(
        "users/auth/", include("shop_users.urls")
    ),  # Auth endpoints at /api/v1/users/auth/
    # SaaS Administration (superuser only)
    path("saas-admin/", include("apps.saas_admin.urls")),
    # Subscription Plans (platform-level)
    # Billing, checkout and PayFast/Stripe webhooks (before the router so
    # "billing"/"checkout"/"webhooks" aren't taken as router prefixes)
    path("subscription/", include("tenancy.payment_urls")),
    path("subscription/", include(subscription_router.urls)),
    # Business Applications
    path("common/", include(common_urls)),
    path("debtors/", include(debtors_router.urls)),
    path("creditors/", include(creditors_urls)),
    path("cash-book/", include(cash_book_router.urls)),
    path("stock-control/", include(stock_control_router.urls)),
    path("purchase-orders/", include(purchase_orders_router.urls)),
    path("pos/", include(pos_router.urls)),
    # Not on the router, so it must be routed explicitly (it was 404 before).
    path(
        "settings/email-document/", EmailDocumentView.as_view(), name="email-document"
    ),
    # Read-only tax rates for every VAT screen (no Settings module needed).
    path("settings/tax-rates/", TaxRatesView.as_view(), name="tax-rates"),
    path("settings/", include(settings_router.urls)),
    path("general-ledger/", include(general_ledger_urls)),
    path("messaging/", include(messaging_urls)),
    path("stockfinder/", include(stockfinder_router.urls)),
    path("webhooks/", include("apps.webhooks.urls")),
    path("gas/", include(gas_router.urls)),
]

urlpatterns = [
    path("admin/", admin.site.urls),
    path("", health, name="home"),
    # Health Checks (Priority: HIGH - for monitoring and orchestration)
    path("health/", health, name="health"),
    path("ready/", ready, name="ready"),
    path("metrics/", metrics, name="metrics"),
    # API Schema and Documentation
    path("api/schema/", SpectacularAPIView.as_view(), name="schema"),
    path(
        "api/docs/",
        SpectacularSwaggerView.as_view(url_name="schema"),
        name="swagger-ui",
    ),
    path(
        "api/redoc/", SpectacularRedocView.as_view(url_name="schema"), name="redoc-ui"
    ),
    # API Versioning Information
    path("api/", api_version_info, name="api-version-info"),
    path("api/versions/<str:version>/", version_detail, name="api-version-detail"),
    # API v1 - Current version (Priority: HIGH - API versioning)
    path("api/v1/", include(v1_api_patterns)),
    # Backward compatibility: also serve under /api/ (will be removed in v2)
    # These redirect or serve v1 endpoints
    path("api/tenants/", include("tenancy.urls")),
    path("api/shops/", include("tenancy.shops_urls")),
    path("api/users/", include("shop_users.shops_urls")),
    path(
        "api/users/auth/", include("shop_users.urls")
    ),  # Auth endpoints for backward compatibility
    path("api/common/", include(common_urls)),
    path("api/debtors/", include(debtors_router.urls)),
    path("api/creditors/", include(creditors_urls)),
    path("api/cash-book/", include(cash_book_router.urls)),
    path("api/stock-control/", include(stock_control_router.urls)),
    path("api/purchase-orders/", include(purchase_orders_router.urls)),
    path("api/pos/", include(pos_router.urls)),
    path("api/settings/email-document/", EmailDocumentView.as_view()),
    path("api/settings/", include(settings_router.urls)),
    path("api/general-ledger/", include(general_ledger_urls)),
    path("api/messaging/", include(messaging_urls)),
    # Template views for SPA
    # path('', TemplateView.as_view(template_name='index.html'), name='home'),
    # path('home/', TemplateView.as_view(template_name='home.html'), name='tenant_home'),
    # path('login/', TemplateView.as_view(template_name='login.html'), name='login'),
    # path('dashboard/', LoginRequiredTemplateView.as_view(template_name='dashboard.html'), name='dashboard'),
]

# Serve media files in development
if settings.DEBUG:
    urlpatterns += static(settings.MEDIA_URL, document_root=settings.MEDIA_ROOT)
