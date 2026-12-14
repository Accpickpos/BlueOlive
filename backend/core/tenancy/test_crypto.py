from cryptography.fernet import Fernet
from django.core import signing
from django.db import connection
from django.test import SimpleTestCase, TestCase, override_settings
from tenancy import crypto
from tenancy.models import Tenant

KEY_A = Fernet.generate_key().decode()
KEY_B = Fernet.generate_key().decode()


@override_settings(FIELD_ENCRYPTION_KEYS=[KEY_A])
class CryptoTests(SimpleTestCase):
    def test_round_trip_hides_plaintext(self):
        stored = crypto.encrypt("s3cret-pass")
        self.assertTrue(stored.startswith("fernet:"))
        self.assertNotIn("s3cret", stored)
        self.assertEqual(crypto.decrypt(stored), "s3cret-pass")

    def test_reads_legacy_signed_and_plain_values(self):
        self.assertEqual(crypto.decrypt(signing.dumps("old-pass")), "old-pass")
        self.assertEqual(crypto.decrypt("plain-pass"), "plain-pass")
        self.assertEqual(crypto.decrypt(""), "")
        self.assertIsNone(crypto.decrypt(None))
        self.assertTrue(crypto.needs_rewrite(signing.dumps("old-pass")))
        self.assertTrue(crypto.needs_rewrite("plain-pass"))
        self.assertFalse(crypto.needs_rewrite(crypto.encrypt("x")))

    def test_rotation_keeps_old_values_readable(self):
        old = crypto.encrypt("rotate-me")
        with override_settings(FIELD_ENCRYPTION_KEYS=[KEY_B, KEY_A]):
            self.assertEqual(crypto.decrypt(old), "rotate-me")
            self.assertTrue(crypto.needs_rewrite(old))
            self.assertFalse(crypto.needs_rewrite(crypto.encrypt("new")))

    def test_missing_key_fails_loudly(self):
        old = crypto.encrypt("lost")
        with override_settings(FIELD_ENCRYPTION_KEYS=[KEY_B]):
            with self.assertRaises(crypto.DecryptionError):
                crypto.decrypt(old)

    @override_settings(FIELD_ENCRYPTION_KEYS=[], SECRET_KEY="x" * 50)
    def test_falls_back_to_key_derived_from_secret_key(self):
        stored = crypto.encrypt("dev")
        self.assertEqual(crypto.decrypt(stored), "dev")
        derived = crypto.derived_key("x" * 50).decode()
        with override_settings(FIELD_ENCRYPTION_KEYS=[derived], SECRET_KEY="y" * 50):
            self.assertEqual(crypto.decrypt(stored), "dev")


@override_settings(FIELD_ENCRYPTION_KEYS=[KEY_A])
class EncryptedFieldDbTests(TestCase):
    def _tenant(self):
        return Tenant.objects.create(
            name="Crypto Co",
            slug="crypto-co",
            subdomain="cryptoco",
            db_name="crypto_co_db",
            db_user="u",
            db_password="hunter2-" + "p" * 200,  # longer than the old column
            db_host="localhost",
            db_port=5432,
        )

    def _raw(self, pk):
        with connection.cursor() as cur:
            cur.execute(
                f"SELECT db_password FROM {Tenant._meta.db_table} WHERE id = %s",  # nosec B608
                [pk],
            )
            return cur.fetchone()[0]

    def test_value_is_encrypted_in_database(self):
        tenant = self._tenant()
        raw = self._raw(tenant.pk)
        self.assertTrue(raw.startswith("fernet:"))
        self.assertNotIn("hunter2", raw)
        tenant.refresh_from_db()
        self.assertEqual(tenant.db_password, "hunter2-" + "p" * 200)

    def test_reencrypt_table_upgrades_legacy_rows_and_rotates(self):
        tenant = self._tenant()
        table = Tenant._meta.db_table
        with connection.cursor() as cur:
            cur.execute(
                f"UPDATE {table} SET db_password = %s WHERE id = %s",  # nosec B608
                [signing.dumps("legacy-pass"), tenant.pk],
            )
        self.assertEqual(crypto.reencrypt_table(connection, table, ["db_password"]), 1)
        self.assertTrue(self._raw(tenant.pk).startswith("fernet:"))
        tenant.refresh_from_db()
        self.assertEqual(tenant.db_password, "legacy-pass")
        # nothing left to do with the same key
        self.assertEqual(crypto.reencrypt_table(connection, table, ["db_password"]), 0)

        before = self._raw(tenant.pk)
        with override_settings(FIELD_ENCRYPTION_KEYS=[KEY_B, KEY_A]):
            self.assertEqual(
                crypto.reencrypt_table(connection, table, ["db_password"]), 1
            )
        self.assertNotEqual(self._raw(tenant.pk), before)
        with override_settings(FIELD_ENCRYPTION_KEYS=[KEY_B]):
            tenant.refresh_from_db()
            self.assertEqual(tenant.db_password, "legacy-pass")

    def test_migration_step_widens_column_and_encrypts_legacy_rows(self):
        with connection.cursor() as cur:
            cur.execute(
                "CREATE TABLE legacy_secrets (id serial PRIMARY KEY, secret varchar(200))"
            )
            cur.execute(
                "INSERT INTO legacy_secrets (secret) VALUES (%s), (%s), (NULL)",
                [signing.dumps("p" * 60), "plain"],
            )
        crypto.widen_to_text(connection, "legacy_secrets", ["secret"])
        self.assertEqual(
            crypto.reencrypt_table(connection, "legacy_secrets", ["secret"]), 2
        )
        with connection.cursor() as cur:
            cur.execute("SELECT secret FROM legacy_secrets ORDER BY id")
            rows = [r[0] for r in cur.fetchall()]
            cur.execute(
                "SELECT data_type FROM information_schema.columns "
                "WHERE table_name = 'legacy_secrets' AND column_name = 'secret'"
            )
            self.assertEqual(cur.fetchone()[0], "text")
        self.assertTrue(all(r.startswith("fernet:") for r in rows[:2]))
        self.assertEqual([crypto.decrypt(r) for r in rows], ["p" * 60, "plain", None])
