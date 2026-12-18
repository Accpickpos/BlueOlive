# tenancy/payment_urls.py
"""Subscription payment routes, mounted under /api/v1/subscription/."""

from django.urls import path

from .payment_views import (
    BillingSummaryView,
    CancelSubscriptionView,
    ChangePlanView,
    CheckoutView,
    ShopCheckoutView,
    payfast_itn,
    stripe_webhook,
)

urlpatterns = [
    path("billing/", BillingSummaryView.as_view(), name="subscription-billing"),
    path("checkout/", CheckoutView.as_view(), name="subscription-checkout"),
    path("cancel/", CancelSubscriptionView.as_view(), name="subscription-cancel"),
    path("change-plan/", ChangePlanView.as_view(), name="subscription-change-plan"),
    path(
        "shop-checkout/", ShopCheckoutView.as_view(), name="subscription-shop-checkout"
    ),
    path("webhooks/payfast/", payfast_itn, name="payfast-itn"),
    path("webhooks/stripe/", stripe_webhook, name="stripe-webhook"),
]
