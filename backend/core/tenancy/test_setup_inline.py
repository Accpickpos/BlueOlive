from unittest import mock

from django.test import TestCase
from tenancy import tasks
from tenancy.models import Tenant
from tenancy.signals import setup_inline


class SetupInlineTests(TestCase):
    def _create(self, slug):
        return Tenant.objects.create(
            name=slug,
            slug=slug,
            subdomain=slug,
            db_name=f"db_{slug}",
            db_user="u",
            db_password="p",  # nosec B106 - test fixture
            db_host="localhost",
            db_port=5432,
        )

    @mock.patch.object(tasks.setup_tenant_database_async, "delay")
    def test_normal_create_queues_background_setup(self, delay):
        with self.captureOnCommitCallbacks(execute=True):
            self._create("queued")
        delay.assert_called_once()

    @mock.patch.object(tasks.setup_tenant_database_async, "delay")
    def test_setup_inline_does_not_queue(self, delay):
        with self.captureOnCommitCallbacks(execute=True):
            with setup_inline():
                self._create("inline")
        delay.assert_not_called()
        # the switch is scoped to the block
        with self.captureOnCommitCallbacks(execute=True):
            self._create("after")
        delay.assert_called_once()
