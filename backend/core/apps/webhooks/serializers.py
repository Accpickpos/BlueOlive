from rest_framework import serializers

from . import events
from .models import WebhookDelivery, WebhookEndpoint
from .security import UnsafeWebhookURL, validate_endpoint_url


class WebhookEndpointSerializer(serializers.ModelSerializer):
    """The signing secret is never returned here: it's shown once on create
    and on rotate-secret (see views)."""

    class Meta:
        model = WebhookEndpoint
        fields = [
            "id",
            "name",
            "url",
            "events",
            "is_active",
            "consecutive_failures",
            "disabled_reason",
            "last_success_at",
            "last_failure_at",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "consecutive_failures",
            "disabled_reason",
            "last_success_at",
            "last_failure_at",
            "created_at",
            "updated_at",
        ]

    def validate_url(self, value):
        try:
            return validate_endpoint_url(value)
        except UnsafeWebhookURL as exc:
            raise serializers.ValidationError(str(exc))

    def validate_events(self, value):
        if not isinstance(value, list) or not value:
            raise serializers.ValidationError("Choose at least one event.")
        if not all(isinstance(e, str) for e in value):
            raise serializers.ValidationError("Events must be a list of names.")
        unknown = sorted(set(value) - set(events.SUBSCRIBABLE_EVENTS) - {"*"})
        if unknown:
            raise serializers.ValidationError(
                f"Unknown event(s): {', '.join(unknown)}."
            )
        return sorted(set(value))

    def update(self, instance, validated_data):
        # Switching an endpoint back on gives it a clean slate.
        if validated_data.get("is_active") and not instance.is_active:
            instance.consecutive_failures = 0
            instance.disabled_reason = ""
        return super().update(instance, validated_data)


class WebhookDeliverySerializer(serializers.ModelSerializer):
    endpoint_name = serializers.CharField(source="endpoint.name", read_only=True)

    class Meta:
        model = WebhookDelivery
        fields = [
            "id",
            "delivery_id",
            "endpoint",
            "endpoint_name",
            "event_type",
            "payload",
            "status",
            "attempts",
            "response_status",
            "response_body",
            "last_error",
            "created_at",
            "last_attempt_at",
            "delivered_at",
        ]
        read_only_fields = fields
