"""
White-label branding: per-shop logos and tenant-wide UI preferences.

Endpoints (mounted under /api/v1/tenants/):
    GET    branding/              any tenant member - theme default, hidden nav
    PATCH  branding/              ADMIN only
    GET    shops/<id>/logo/       any tenant member - the logo as PNG
    POST   shops/<id>/logo/       ADMIN only - multipart field "logo"
    DELETE shops/<id>/logo/       ADMIN only

Logos are served through Django rather than /media/ because production nginx
does not expose MEDIA_ROOT (see deploy/nginx/nginx.conf).
"""

import hashlib
import io
import logging
import re

from django.core.files.base import ContentFile
from django.http import FileResponse, Http404
from PIL import Image, UnidentifiedImageError
from rest_framework import status
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from tenancy.models import Shop, Tenant
from tenancy.permissions import IsTenantMember
from tenancy.tenant_context import get_current_tenant

logger = logging.getLogger(__name__)

MAX_LOGO_BYTES = 2 * 1024 * 1024
MAX_LOGO_SOURCE_PIXELS = 4096 * 4096
LOGO_MAX_SIDE = 512
# SVG is deliberately absent: it can carry script.
ALLOWED_LOGO_FORMATS = {"PNG", "JPEG", "WEBP", "GIF"}

NAV_PATH_RE = re.compile(r"^/dashboard(/[a-z0-9-]+)*$")
MAX_HIDDEN_NAV_ITEMS = 100


class LogoError(ValueError):
    pass


def process_logo(uploaded) -> ContentFile:
    """
    Validate an uploaded image and re-encode it as a PNG of at most 512px.

    Re-encoding drops metadata and anything appended to the image bytes, so
    what we store and serve is always a plain PNG regardless of the upload.
    """
    if uploaded.size > MAX_LOGO_BYTES:
        raise LogoError("Logo must be 2 MB or smaller.")

    try:
        with Image.open(uploaded) as probe:
            fmt = probe.format
            width, height = probe.size
            if fmt not in ALLOWED_LOGO_FORMATS:
                raise LogoError("Logo must be a PNG, JPEG, WebP or GIF image.")
            # Checked from the header, before decoding pixels.
            if width * height > MAX_LOGO_SOURCE_PIXELS:
                raise LogoError("Logo is too large; use an image under 4096x4096.")
            probe.verify()

        uploaded.seek(0)
        with Image.open(uploaded) as img:
            img.seek(0)  # first frame of an animated GIF/WebP
            img = img.convert("RGBA")
            img.thumbnail((LOGO_MAX_SIDE, LOGO_MAX_SIDE))
            out = io.BytesIO()
            img.save(out, format="PNG", optimize=True)
    except LogoError:
        raise
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError):
        raise LogoError("That file is not a readable image.")

    return ContentFile(out.getvalue(), name="logo.png")


def logo_version(shop: Shop) -> str | None:
    """Short fingerprint of the stored file name; changes on every upload."""
    if not shop.logo:
        return None
    return hashlib.sha256(shop.logo.name.encode()).hexdigest()[:12]


def _is_tenant_admin(user) -> bool:
    return getattr(user, "role", None) == "ADMIN"


def _get_tenant_shop(shop_id: int) -> Shop:
    tenant = get_current_tenant()
    try:
        return Shop.objects.using("default").get(pk=shop_id, tenant_id=tenant.id)
    except Shop.DoesNotExist:
        raise Http404


def branding_payload(tenant: Tenant) -> dict:
    return {
        "company_name": tenant.company_name or tenant.name,
        "default_theme": tenant.default_theme,
        "hidden_nav_items": list(tenant.hidden_nav_items or []),
    }


@api_view(["GET", "PATCH"])
@permission_classes([IsAuthenticated, IsTenantMember])
def tenant_branding(request):
    tenant = Tenant.objects.using("default").get(pk=get_current_tenant().id)

    if request.method == "GET":
        return Response(branding_payload(tenant))

    if not _is_tenant_admin(request.user):
        return Response(
            {"detail": "Only administrators can change branding."},
            status=status.HTTP_403_FORBIDDEN,
        )

    errors = {}
    update_fields = []

    if "default_theme" in request.data:
        theme = request.data.get("default_theme")
        valid = {choice for choice, _ in Tenant.THEME_CHOICES}
        if theme not in valid:
            errors["default_theme"] = f"Must be one of {sorted(valid)}."
        else:
            tenant.default_theme = theme
            update_fields.append("default_theme")

    if "hidden_nav_items" in request.data:
        items = request.data.get("hidden_nav_items")
        if (
            not isinstance(items, list)
            or len(items) > MAX_HIDDEN_NAV_ITEMS
            or not all(isinstance(i, str) and NAV_PATH_RE.match(i) for i in items)
        ):
            errors["hidden_nav_items"] = (
                "Must be a list of sidebar paths such as /dashboard/gas."
            )
        else:
            tenant.hidden_nav_items = sorted(set(items))
            update_fields.append("hidden_nav_items")

    if errors:
        return Response(errors, status=status.HTTP_400_BAD_REQUEST)

    if update_fields:
        tenant.save(using="default", update_fields=update_fields)

    return Response(branding_payload(tenant))


@api_view(["GET", "POST", "DELETE"])
@permission_classes([IsAuthenticated, IsTenantMember])
def shop_logo(request, shop_id: int):
    shop = _get_tenant_shop(shop_id)

    if request.method == "GET":
        if not shop.logo:
            raise Http404
        try:
            handle = shop.logo.open("rb")
        except (FileNotFoundError, OSError):
            raise Http404
        response = FileResponse(handle, content_type="image/png")
        response["X-Content-Type-Options"] = "nosniff"
        response["Content-Security-Policy"] = "default-src 'none'"
        # The client asks with ?v=<logo_version>, so a long private cache is safe.
        response["Cache-Control"] = "private, max-age=86400"
        return response

    if not _is_tenant_admin(request.user):
        return Response(
            {"detail": "Only administrators can change the shop logo."},
            status=status.HTTP_403_FORBIDDEN,
        )

    old_name = shop.logo.name if shop.logo else None

    if request.method == "DELETE":
        shop.logo = None
        shop.save(using="default", update_fields=["logo"])
    else:
        uploaded = request.FILES.get("logo")
        if not uploaded:
            return Response(
                {"logo": "Choose an image to upload."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            content = process_logo(uploaded)
        except LogoError as exc:
            return Response({"logo": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        shop.logo.save(content.name, content, save=False)
        shop.save(using="default", update_fields=["logo"])

    if old_name and old_name != (shop.logo.name if shop.logo else None):
        try:
            shop.logo.storage.delete(old_name)
        except Exception:  # an orphaned file must not fail the request
            logger.warning("Could not delete old logo %s", old_name)

    return Response(
        {
            "id": shop.id,
            "has_logo": bool(shop.logo),
            "logo_version": logo_version(shop),
        }
    )
