from django.urls import path
from rest_framework.routers import DefaultRouter

from .views import WebhookDeliveryViewSet, WebhookEndpointViewSet, WebhookEventTypesView

app_name = "webhooks"

router = DefaultRouter()
router.register(r"endpoints", WebhookEndpointViewSet, basename="endpoint")
router.register(r"deliveries", WebhookDeliveryViewSet, basename="delivery")

urlpatterns = [
    path("events/", WebhookEventTypesView.as_view(), name="event-types"),
] + router.urls
