from apps.common.mixins import ModuleFunctionPermissionMixin
from rest_framework import mixins, status, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from . import events, services
from .models import WebhookDelivery, WebhookEndpoint, generate_webhook_secret
from .serializers import WebhookDeliverySerializer, WebhookEndpointSerializer


class WebhookEndpointViewSet(ModuleFunctionPermissionMixin, viewsets.ModelViewSet):
    """
    Manage the shop's outbound webhook endpoints (Utilities module,
    Maintenance access to change them).
    """

    access_module = "settings"
    action_function_types = {
        "create": "MAINTENANCE",
        "update": "MAINTENANCE",
        "partial_update": "MAINTENANCE",
        "send_test": "MAINTENANCE",
        "rotate_secret": "MAINTENANCE",  # nosec B105 - permission tier, not a secret
        "deliveries": "ENQUIRY",
    }
    permission_classes = [IsAuthenticated]
    serializer_class = WebhookEndpointSerializer
    queryset = WebhookEndpoint.objects.all()

    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user)

    def perform_update(self, serializer):
        serializer.save(updated_by=self.request.user)

    def create(self, request, *args, **kwargs):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        self.perform_create(serializer)
        data = dict(serializer.data)
        # Only time the secret is shown, apart from rotate-secret.
        data["secret"] = serializer.instance.secret
        return Response(data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"], url_path="test")
    def send_test(self, request, pk=None):
        delivery = services.send_ping(self.get_object())
        return Response(
            WebhookDeliverySerializer(delivery).data,
            status=status.HTTP_200_OK,
        )

    @action(detail=True, methods=["post"], url_path="rotate-secret")
    def rotate_secret(self, request, pk=None):
        endpoint = self.get_object()
        endpoint.secret = generate_webhook_secret()
        endpoint.updated_by = request.user
        endpoint.save(update_fields=["secret", "updated_by", "updated_at"])
        return Response({"id": endpoint.pk, "secret": endpoint.secret})

    @action(detail=True, methods=["get"])
    def deliveries(self, request, pk=None):
        endpoint = self.get_object()
        qs = endpoint.deliveries.all()
        status_filter = request.query_params.get("status")
        if status_filter:
            qs = qs.filter(status=status_filter)
        return Response(WebhookDeliverySerializer(qs[:100], many=True).data)


class WebhookDeliveryViewSet(
    ModuleFunctionPermissionMixin,
    mixins.ListModelMixin,
    mixins.RetrieveModelMixin,
    viewsets.GenericViewSet,
):
    access_module = "settings"
    action_function_types = {"resend": "MAINTENANCE"}
    permission_classes = [IsAuthenticated]
    serializer_class = WebhookDeliverySerializer

    def get_queryset(self):
        qs = WebhookDelivery.objects.select_related("endpoint")
        params = self.request.query_params
        if params.get("endpoint"):
            qs = qs.filter(endpoint_id=params["endpoint"])
        if params.get("status"):
            qs = qs.filter(status=params["status"])
        if params.get("event_type"):
            qs = qs.filter(event_type=params["event_type"])
        return qs

    @action(detail=True, methods=["post"])
    def resend(self, request, pk=None):
        new = services.resend(self.get_object())
        return Response(WebhookDeliverySerializer(new).data)


class WebhookEventTypesView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response(
            [
                {"type": name, "description": events.EVENT_TYPES[name]}
                for name in events.SUBSCRIBABLE_EVENTS
            ]
        )
