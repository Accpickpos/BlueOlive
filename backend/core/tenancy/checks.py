"""
Startup checks that catch settings which work on one server but quietly break
when the app runs on several (docs/SCALING.md). They only fire when
DEBUG=False, so local development stays quiet. Run them on demand with
``python manage.py check``.
"""

from pathlib import Path

from django.conf import settings
from django.core.checks import Error, Warning, register


@register()
def field_encryption_keys(app_configs, **kwargs):
    from cryptography.fernet import Fernet

    issues = []
    for i, key in enumerate(getattr(settings, "FIELD_ENCRYPTION_KEYS", []) or []):
        try:
            Fernet(key.encode())
        except Exception:
            issues.append(
                Error(
                    f"FIELD_ENCRYPTION_KEYS entry #{i + 1} is not a valid Fernet key.",
                    hint=(
                        'Generate one with: python -c "from cryptography.fernet import '
                        'Fernet; print(Fernet.generate_key().decode())"'
                    ),
                    id="blueolive.E001",
                )
            )
    if settings.DEBUG or getattr(settings, "TESTING", False):
        return issues
    if not getattr(settings, "FIELD_ENCRYPTION_KEYS", None):
        issues.append(
            Warning(
                "FIELD_ENCRYPTION_KEYS is not set, so stored secrets are encrypted "
                "with a key derived from SECRET_KEY.",
                hint=(
                    "Set FIELD_ENCRYPTION_KEYS to its own key so a leaked SECRET_KEY "
                    "can't decrypt them, and changing SECRET_KEY doesn't lose them. "
                    "To switch: put the new key first, add the derived key after it "
                    "(python manage.py reencrypt_fields --print-derived-key), restart, "
                    "run reencrypt_fields, then drop the derived key."
                ),
                id="blueolive.W004",
            )
        )
    return issues


@register()
def multi_server_readiness(app_configs, **kwargs):
    if settings.DEBUG or getattr(settings, "TESTING", False):
        return []
    issues = []

    backend = settings.CACHES.get("default", {}).get("BACKEND", "")
    if "locmem" in backend or "dummy" in backend:
        issues.append(
            Warning(
                "The cache is per-process (LocMemCache).",
                hint=(
                    "Set CACHE_BACKEND=redis and REDIS_URL. With more than one web "
                    "process, rate limits are counted separately on each one, and "
                    "a suspended tenant can stay cached on other servers."
                ),
                id="blueolive.W001",
            )
        )

    broker = getattr(settings, "CELERY_BROKER_URL", "") or ""
    if broker.startswith("memory://"):
        issues.append(
            Warning(
                "Celery is using the in-memory broker.",
                hint="Set CELERY_BROKER_URL to Redis so workers on other servers receive tasks.",
                id="blueolive.W002",
            )
        )

    backup_dir = Path(getattr(settings, "BACKUP_DIR", "")).resolve()
    base_dir = Path(settings.BASE_DIR).resolve()
    if getattr(settings, "BACKUP_ENABLED", True) and not getattr(
        settings, "BACKUP_UPLOAD_COMMAND", ""
    ):
        same_tree = base_dir == backup_dir or base_dir in backup_dir.parents
        issues.append(
            Warning(
                "Backups are not copied off this server (BACKUP_UPLOAD_COMMAND is empty)"
                + (" and BACKUP_DIR is inside the app folder." if same_tree else "."),
                hint=(
                    "Point BACKUP_DIR at a separate volume and set BACKUP_UPLOAD_COMMAND "
                    "(e.g. rclone/aws s3) so a lost server doesn't take the backups with it."
                ),
                id="blueolive.W003",
            )
        )
    return issues
