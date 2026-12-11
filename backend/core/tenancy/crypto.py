"""
Encryption for secrets stored in the database (EncryptedCharField).

Values are encrypted with Fernet (AES-128-CBC + HMAC-SHA256) and stored as
``fernet:<token>``. Someone who can read the database, a dump or a backup sees
only the token; they also need FIELD_ENCRYPTION_KEYS to read the secret.

Keys
----
``settings.FIELD_ENCRYPTION_KEYS`` is a list of Fernet keys. The first one
encrypts; all of them are tried when decrypting, so a key can be rotated:

1. Put the new key first, keep the old one after it, restart.
2. ``python manage.py reencrypt_fields``  (rewrites every value with the new key)
3. Remove the old key, restart.

When the setting is empty, a key is derived from SECRET_KEY so development
works with no setup. Production should set its own key (check blueolive.W004):
otherwise anyone holding SECRET_KEY can decrypt, and changing SECRET_KEY makes
every stored secret unreadable.

Generate a key with:
    python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
"""

import base64
import hashlib
import logging
from functools import lru_cache

from cryptography.fernet import Fernet, InvalidToken, MultiFernet
from django.conf import settings
from django.core import signing

logger = logging.getLogger(__name__)

PREFIX = "fernet:"


class DecryptionError(ValueError):
    """A stored value is encrypted, but none of the configured keys open it."""


def derived_key(secret_key):
    digest = hashlib.sha256(
        b"blueolive.field-encryption.v1:" + secret_key.encode()
    ).digest()
    return base64.urlsafe_b64encode(digest)


def configured_keys():
    keys = getattr(settings, "FIELD_ENCRYPTION_KEYS", None) or []
    if isinstance(keys, str):
        keys = keys.split(",")
    return tuple(k.strip() for k in keys if k and k.strip())


@lru_cache(maxsize=8)
def _fernet_for(keys, secret_key):
    if keys:
        return MultiFernet([Fernet(k.encode()) for k in keys])
    return MultiFernet([Fernet(derived_key(secret_key))])


def get_fernet():
    return _fernet_for(configured_keys(), settings.SECRET_KEY)


def is_encrypted(value):
    return isinstance(value, str) and value.startswith(PREFIX)


def encrypt(plaintext):
    if plaintext is None:
        return None
    token = get_fernet().encrypt(str(plaintext).encode())
    return PREFIX + token.decode()


def decrypt(stored):
    """
    Turn a stored value back into the secret.

    Also reads the two older formats, so existing rows keep working until
    ``reencrypt_fields`` (or the migration) rewrites them:
    - ``django.core.signing`` output (signed only, not encrypted)
    - plain text
    """
    if stored is None:
        return None
    if is_encrypted(stored):
        try:
            return get_fernet().decrypt(stored[len(PREFIX) :].encode()).decode()
        except InvalidToken:
            raise DecryptionError(
                "An encrypted value could not be decrypted with any key in "
                "FIELD_ENCRYPTION_KEYS. Was a key removed, or SECRET_KEY changed "
                "while FIELD_ENCRYPTION_KEYS was empty?"
            ) from None
    if stored == "":
        return stored
    try:
        return str(signing.loads(stored))
    except signing.BadSignature:
        return stored


def needs_rewrite(stored):
    """True if the value is legacy or not encrypted with the current first key."""
    if stored is None or stored == "":
        return False
    if not is_encrypted(stored):
        return True
    primary = get_fernet()._fernets[0]
    try:
        primary.decrypt(stored[len(PREFIX) :].encode())
        return False
    except InvalidToken:
        return True


def reencrypt_table(connection, table, columns, schema=None, dry_run=False):
    """
    Rewrite every value in ``columns`` of ``table`` that's legacy or encrypted
    with an old key. Uses raw SQL so it works from migrations, commands and any
    schema. Returns the number of values changed (or that would change).
    """
    qn = connection.ops.quote_name
    target = f"{qn(schema)}.{qn(table)}" if schema else qn(table)
    cols = ", ".join(qn(c) for c in columns)
    changed = 0
    with connection.cursor() as cursor:
        cursor.execute(f"SELECT id, {cols} FROM {target}")  # nosec B608
        rows = cursor.fetchall()
        for row in rows:
            pk, values = row[0], row[1:]
            updates = {}
            for col, value in zip(columns, values):
                if needs_rewrite(value):
                    updates[col] = encrypt(decrypt(value))
            if not updates:
                continue
            changed += len(updates)
            if dry_run:
                continue
            assignments = ", ".join(f"{qn(c)} = %s" for c in updates)
            cursor.execute(
                f"UPDATE {target} SET {assignments} WHERE id = %s",  # nosec B608
                [*updates.values(), pk],
            )
    return changed


def widen_to_text(connection, table, columns, schema=None):
    """Encrypted values are longer than the plain secret; store them as text."""
    if connection.vendor != "postgresql":
        return
    qn = connection.ops.quote_name
    target = f"{qn(schema)}.{qn(table)}" if schema else qn(table)
    alters = ", ".join(f"ALTER COLUMN {qn(c)} TYPE text" for c in columns)
    with connection.cursor() as cursor:
        cursor.execute(f"ALTER TABLE {target} {alters}")  # nosec B608


def encrypt_columns_migration(app_label, model_name, columns):
    """
    A RunPython operation for a migration: widen ``columns`` to text and encrypt
    the values already in them. Runs in whatever schema the migration runs in,
    so it works for shop-schema apps too.
    """
    from django.db import migrations

    def forwards(apps, schema_editor):
        table = apps.get_model(app_label, model_name)._meta.db_table
        widen_to_text(schema_editor.connection, table, columns)
        reencrypt_table(schema_editor.connection, table, columns)

    return migrations.RunPython(forwards, migrations.RunPython.noop)
