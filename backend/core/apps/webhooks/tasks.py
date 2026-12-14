import logging

from celery import shared_task
from tenancy.tenant_context import clear_current, set_current_shop, set_current_tenant

from .models import WebhookDelivery
from .services import RETRY_COUNTDOWNS, attempt_delivery, mark_failed

logger = logging.getLogger(__name__)


@shared_task(bind=True, max_retries=len(RETRY_COUNTDOWNS), acks_late=True)
def deliver_webhook(self, tenant_id, shop_schema, delivery_pk):
    """
    Send one webhook delivery, retrying with backoff on failure.

    Delivery rows live in the shop's schema inside the tenant database, so
    the worker rebuilds that connection first (same as tenancy.tasks).
    acks_late is safe: a redelivered task re-checks status before sending,
    and receivers can de-duplicate on X-BlueOlive-Delivery.
    """
    from tenancy.models import Tenant
    from tenancy.utils import register_tenant_connection

    clear_current()
    try:
        tenant = Tenant.objects.get(pk=tenant_id)
        shop = tenant.shops.filter(schema_name=shop_schema).first()
        if shop is None:
            logger.error("Webhook delivery %s: shop %s gone", delivery_pk, shop_schema)
            return "shop-missing"

        register_tenant_connection(tenant, shop)
        set_current_tenant(tenant)
        set_current_shop(shop_schema)

        delivery = (
            WebhookDelivery.objects.select_related("endpoint")
            .filter(pk=delivery_pk)
            .first()
        )
        if delivery is None or delivery.status != WebhookDelivery.STATUS_PENDING:
            return "skipped"

        if not delivery.endpoint.is_active:
            delivery.last_error = "Endpoint was switched off before this was sent."
            delivery.save(update_fields=["last_error"])
            mark_failed(delivery)
            return "endpoint-inactive"

        if attempt_delivery(delivery):
            return "delivered"

        if self.request.retries < self.max_retries:
            raise self.retry(countdown=RETRY_COUNTDOWNS[self.request.retries])

        mark_failed(delivery)
        return "failed"
    finally:
        clear_current()
