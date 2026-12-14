"""
URL safety for outbound webhooks.

Endpoint URLs are typed in by shop users and the server then POSTs to them,
which makes them an SSRF vector: without checks a user could point a webhook
at the database host, the cloud metadata service (169.254.169.254) or any
other internal address and use the delivery log to read the response. So:

- only https (http too when WEBHOOKS_ALLOW_HTTP is on, for local testing),
- no credentials embedded in the URL,
- every address the host resolves to must be publicly routable, checked both
  when the endpoint is saved and again right before every delivery (DNS can
  change in between),
- redirects are never followed (see services._post).

WEBHOOKS_ALLOW_PRIVATE_HOSTS=1 lifts the address check for local development
(e.g. a receiver on localhost). Never enable it in production.
"""

import ipaddress
import socket
from urllib.parse import urlsplit

from django.conf import settings


class UnsafeWebhookURL(ValueError):
    pass


def _allow_http():
    return getattr(settings, "WEBHOOKS_ALLOW_HTTP", False)


def _allow_private():
    return getattr(settings, "WEBHOOKS_ALLOW_PRIVATE_HOSTS", False)


def _is_public(ip):
    return ip.is_global and not ip.is_multicast


def validate_endpoint_url(url):
    """Raise UnsafeWebhookURL unless `url` is safe to POST to. Returns url."""
    try:
        parts = urlsplit(url)
    except ValueError as exc:
        raise UnsafeWebhookURL("Invalid URL.") from exc

    allowed_schemes = {"https", "http"} if _allow_http() else {"https"}
    if parts.scheme not in allowed_schemes:
        raise UnsafeWebhookURL("Webhook URLs must use https://.")
    if parts.username or parts.password:
        raise UnsafeWebhookURL("Webhook URLs must not contain a username or password.")
    host = parts.hostname
    if not host:
        raise UnsafeWebhookURL("Webhook URL has no host.")

    try:
        port = parts.port or (443 if parts.scheme == "https" else 80)
    except ValueError as exc:
        raise UnsafeWebhookURL("Webhook URL has an invalid port.") from exc

    if _allow_private():
        return url

    try:
        infos = socket.getaddrinfo(host, port, proto=socket.IPPROTO_TCP)
    except socket.gaierror as exc:
        raise UnsafeWebhookURL(f"Could not resolve host '{host}'.") from exc

    addresses = {info[4][0] for info in infos}
    if not addresses:
        raise UnsafeWebhookURL(f"Could not resolve host '{host}'.")
    for addr in addresses:
        ip = ipaddress.ip_address(addr.split("%", 1)[0])
        if not _is_public(ip):
            raise UnsafeWebhookURL(
                "Webhook URL points to a private or internal network address."
            )
    return url
