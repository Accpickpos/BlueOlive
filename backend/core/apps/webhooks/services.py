"""
Outbound webhook dispatch, signing and delivery.

Receivers verify a payload with:

    t, v1 = parse "t=<unix ts>,v1=<hex>" from X-BlueOlive-Signature
    expected = HMAC_SHA256(secret, f"{t}." + raw_request_body).hexdigest()
    accept if compare_digest(expected, v1) and t is recent (e.g. < 5 min)

and de-duplicate retries on X-BlueOlive-Delivery.
"""

import hashlib
import hmac
import json
import logging
import time
import uuid

import requests
from django.utils import timezone
from tenancy.tenant_context import get_current_shop, get_current_tenant

from . import events
from .models import WebhookDelivery, WebhookEndpoint
from .security import UnsafeWebhookURL, validate_endpoint_url

logger = logging.getLogger(__name__)

REQUEST_TIMEOUT = (5, 10)  # connect, read (seconds)
RESPONSE_BODY_LIMIT = 1000
USER_AGENT = "BlueOlive-Webhooks/1.0"

# Countdown (seconds) before each retry: 1m, 5m, 30m, 2h, 6h -> 6 attempts
# spread over roughly 8.5 hours before a delivery is marked failed.
RETRY_COUNTDOWNS = [60, 300, 1800, 7200, 21600]


# --------------------------------------------------------------------------
# Signing
# --------------------------------------------------------------------------


def compute_signature(secret, timestamp, body):
    message = f"{timestamp}.".encode() + body
    return hmac.new(secret.encode(), message, hashlib.sha256).hexdigest()


def signature_header(secret, body, timestamp=None):
    timestamp = int(timestamp if timestamp is not None else time.time())
    return f"t={timestamp},v1={compute_signature(secret, timestamp, body)}"


def encode_payload(payload):
    return json.dumps(payload, separators=(",", ":"), default=str).encode()


# --------------------------------------------------------------------------
# Dispatch (event -> delivery rows -> background task)
# --------------------------------------------------------------------------


def build_envelope(event_type, data):
    return {
        "id": str(uuid.uuid4()),
        "type": event_type,
        "created_at": timezone.now().isoformat(),
        "data": data,
    }


def dispatch_event(event_type, data, using="default", tenant=None, shop_schema=None):
    """
    Record a delivery for every active endpoint subscribed to `event_type`
    and queue them for background sending. Call only after the change is
    committed (signals.py wraps this in transaction.on_commit).

    `tenant`/`shop_schema` identify where the delivery rows live so the
    Celery worker can reconnect to the same shop schema. Without them (a
    change made outside a user request, e.g. a management command) the
    deliveries are recorded as failed rather than silently dropped.
    """
    endpoints = [
        ep
        for ep in WebhookEndpoint.objects.using(using).filter(is_active=True)
        if ep.is_subscribed_to(event_type)
    ]
    if not endpoints:
        return []

    payload = build_envelope(event_type, data)
    deliveries = [
        WebhookDelivery.objects.using(using).create(
            endpoint=ep, event_type=event_type, payload=payload
        )
        for ep in endpoints
    ]

    if tenant is None or not shop_schema:
        WebhookDelivery.objects.using(using).filter(
            pk__in=[d.pk for d in deliveries]
        ).update(
            status=WebhookDelivery.STATUS_FAILED,
            last_error=(
                "Not sent: the change was made outside a shop session "
                "(e.g. a bulk import or maintenance command)."
            ),
        )
        return deliveries

    from .tasks import deliver_webhook

    for delivery in deliveries:
        try:
            deliver_webhook.delay(tenant.id, shop_schema, delivery.pk)
        except Exception:  # broker down: leave pending, visible in the log
            logger.exception("Could not queue webhook delivery %s", delivery.pk)
    return deliveries


def current_context():
    """(tenant, shop_schema) for the in-flight request, or (None, None)."""
    return get_current_tenant(), get_current_shop()


# --------------------------------------------------------------------------
# Delivery
# --------------------------------------------------------------------------


def _post(url, body, headers):
    return requests.post(
        url,
        data=body,
        headers=headers,
        timeout=REQUEST_TIMEOUT,
        allow_redirects=False,
    )


def attempt_delivery(delivery):
    """
    Make one HTTP attempt for `delivery` and record the outcome on it.
    Returns True on a 2xx response. Leaves status 'pending' on failure so
    the caller decides whether to retry or call mark_failed().
    """
    endpoint = delivery.endpoint
    db = delivery._state.db
    delivery.attempts += 1
    delivery.last_attempt_at = timezone.now()
    delivery.response_status = None
    delivery.response_body = ""
    delivery.last_error = ""

    body = encode_payload(delivery.payload)
    headers = {
        "Content-Type": "application/json",
        "User-Agent": USER_AGENT,
        "X-BlueOlive-Event": delivery.event_type,
        "X-BlueOlive-Delivery": str(delivery.delivery_id),
        "X-BlueOlive-Signature": signature_header(endpoint.secret, body),
    }

    ok = False
    try:
        validate_endpoint_url(endpoint.url)
        response = _post(endpoint.url, body, headers)
        delivery.response_status = response.status_code
        delivery.response_body = (response.text or "")[:RESPONSE_BODY_LIMIT]
        ok = 200 <= response.status_code < 300
        if not ok:
            delivery.last_error = f"Receiver responded with HTTP {response.status_code}"
    except UnsafeWebhookURL as exc:
        delivery.last_error = str(exc)
    except requests.RequestException as exc:
        delivery.last_error = f"{type(exc).__name__}: {exc}"[:RESPONSE_BODY_LIMIT]

    if ok:
        delivery.status = WebhookDelivery.STATUS_SUCCESS
        delivery.delivered_at = timezone.now()
        WebhookEndpoint.objects.using(db).filter(pk=endpoint.pk).update(
            consecutive_failures=0, last_success_at=delivery.delivered_at
        )
    delivery.save(using=db)
    return ok


def mark_failed(delivery):
    """Give up on `delivery`; count it against its endpoint (may auto-disable)."""
    db = delivery._state.db
    delivery.status = WebhookDelivery.STATUS_FAILED
    delivery.save(using=db, update_fields=["status"])

    endpoint = WebhookEndpoint.objects.using(db).get(pk=delivery.endpoint_id)
    endpoint.consecutive_failures += 1
    endpoint.last_failure_at = timezone.now()
    fields = ["consecutive_failures", "last_failure_at"]
    if (
        endpoint.is_active
        and endpoint.consecutive_failures >= WebhookEndpoint.AUTO_DISABLE_AFTER
    ):
        endpoint.is_active = False
        endpoint.disabled_reason = (
            f"Switched off automatically after {endpoint.consecutive_failures} "
            "failed deliveries in a row."
        )
        fields += ["is_active", "disabled_reason"]
        logger.warning("Webhook endpoint %s auto-disabled", endpoint.pk)
    endpoint.save(using=db, update_fields=fields)


def send_now(endpoint, event_type, data):
    """
    Create and send a single delivery synchronously (one attempt, no
    retries). Used by 'Send test' and 'Resend' so the user sees the result
    straight away.
    """
    db = endpoint._state.db
    delivery = WebhookDelivery.objects.using(db).create(
        endpoint=endpoint,
        event_type=event_type,
        payload=build_envelope(event_type, data),
    )
    if not attempt_delivery(delivery):
        delivery.status = WebhookDelivery.STATUS_FAILED
        delivery.save(using=db, update_fields=["status"])
    return delivery


def send_ping(endpoint):
    return send_now(
        endpoint,
        events.WEBHOOK_PING,
        {"message": "Test event from BlueOlive", "endpoint": endpoint.name},
    )


def resend(delivery):
    """Send a past delivery's payload again as a new delivery (same event id)."""
    db = delivery._state.db
    new = WebhookDelivery.objects.using(db).create(
        endpoint=delivery.endpoint,
        event_type=delivery.event_type,
        payload=delivery.payload,
    )
    if not attempt_delivery(new):
        new.status = WebhookDelivery.STATUS_FAILED
        new.save(using=db, update_fields=["status"])
    return new
