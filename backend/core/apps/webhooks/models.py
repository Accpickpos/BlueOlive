"""
Outbound webhooks: lets a shop tell other systems (online stores, accounting
packages, Zapier/Make, in-house tools) about changes in real time.

A shop registers one or more WebhookEndpoints, each subscribed to a set of
event types (see events.py). When a subscribed event happens, a
WebhookDelivery row is written and a Celery task POSTs the signed payload to
the endpoint, retrying with backoff on failure. Every attempt is recorded so
the shop can see what was sent and resend it.
"""

import secrets
import uuid

from apps.settings.models import TimeStampedModel
from django.db import models
from tenancy.models import EncryptedCharField


def generate_webhook_secret():
    return "whsec_" + secrets.token_urlsafe(32)


class WebhookEndpoint(TimeStampedModel):
    # Endpoint is switched off after this many deliveries in a row that
    # exhausted all their retries, so a dead receiver doesn't keep piling up
    # retry tasks forever. Re-enabling it resets the counter.
    AUTO_DISABLE_AFTER = 20

    name = models.CharField(max_length=100)
    url = models.URLField(max_length=500)
    secret = EncryptedCharField(
        max_length=512,
        default=generate_webhook_secret,
        help_text="HMAC-SHA256 key used to sign every payload sent to this URL",
    )
    events = models.JSONField(
        default=list,
        help_text='Event types to send, e.g. ["stock_item.updated"]. "*" = all.',
    )
    is_active = models.BooleanField(default=True)
    consecutive_failures = models.PositiveIntegerField(default=0)
    disabled_reason = models.CharField(max_length=255, blank=True)
    last_success_at = models.DateTimeField(null=True, blank=True)
    last_failure_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["name"]
        verbose_name = "Webhook Endpoint"
        verbose_name_plural = "Webhook Endpoints"

    def __str__(self):
        return f"{self.name} ({self.url})"

    def is_subscribed_to(self, event_type):
        return "*" in self.events or event_type in self.events


class WebhookDelivery(models.Model):
    STATUS_PENDING = "pending"
    STATUS_SUCCESS = "success"
    STATUS_FAILED = "failed"
    STATUS_CHOICES = [
        (STATUS_PENDING, "Pending"),
        (STATUS_SUCCESS, "Delivered"),
        (STATUS_FAILED, "Failed"),
    ]

    endpoint = models.ForeignKey(
        WebhookEndpoint, on_delete=models.CASCADE, related_name="deliveries"
    )
    # Sent as X-BlueOlive-Delivery so receivers can de-duplicate retries.
    delivery_id = models.UUIDField(default=uuid.uuid4, unique=True, editable=False)
    event_type = models.CharField(max_length=64, db_index=True)
    payload = models.JSONField()
    status = models.CharField(
        max_length=10, choices=STATUS_CHOICES, default=STATUS_PENDING, db_index=True
    )
    attempts = models.PositiveIntegerField(default=0)
    response_status = models.PositiveIntegerField(null=True, blank=True)
    response_body = models.TextField(blank=True)
    last_error = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    last_attempt_at = models.DateTimeField(null=True, blank=True)
    delivered_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-created_at"]
        verbose_name = "Webhook Delivery"
        verbose_name_plural = "Webhook Deliveries"

    def __str__(self):
        return f"{self.event_type} -> {self.endpoint_id} [{self.status}]"
