import json
import os
import shutil
import subprocess  # nosec B404 - only builds fake CompletedProcess results
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import SimpleTestCase, override_settings
from tenancy import backups
from tenancy.backups import BackupTarget, DbConn


def _target(label, kind="tenant", name=None):
    return BackupTarget(
        label=label,
        kind=kind,
        conn=DbConn(name or f"db_{label}", "dbhost", 5432, "postgres", "s3cret"),
        tenant_id=1 if kind == "tenant" else None,
        tenant_slug=label,
        tenant_name=label.title(),
    )


def _fake_pg_dump(fail_for=()):
    calls = []

    def run(argv, env=None, capture_output=True, text=True, timeout=None):
        calls.append({"argv": argv, "env": env})
        dbname = argv[argv.index("--dbname") + 1]
        out = next(a for a in argv if a.startswith("--file=")).split("=", 1)[1]
        Path(out).write_bytes(b"PGDMP fake dump of " + dbname.encode())
        if dbname in fail_for:
            return subprocess.CompletedProcess(argv, 1, "", "connection refused")
        return subprocess.CompletedProcess(argv, 0, "", "")

    return run, calls


class BackupTestBase(SimpleTestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix="bo-backup-test-"))
        self.media = Path(tempfile.mkdtemp(prefix="bo-media-test-"))
        (self.media / "logo.png").write_bytes(b"png")
        self.addCleanup(shutil.rmtree, self.root, True)
        self.addCleanup(shutil.rmtree, self.media, True)
        self.settings_ctx = override_settings(
            BACKUP_DIR=str(self.root),
            MEDIA_ROOT=str(self.media),
            BACKUP_UPLOAD_COMMAND="",
            BACKUP_RETENTION_DAYS=14,
            BACKUP_MIN_KEEP=3,
            BACKUP_INCLUDE_MEDIA=True,
        )
        self.settings_ctx.enable()
        self.addCleanup(self.settings_ctx.disable)
        patcher = mock.patch.object(backups, "_pg_bin", side_effect=lambda n: n)
        patcher.start()
        self.addCleanup(patcher.stop)

    def targets(self, *targets):
        p = mock.patch.object(backups, "get_backup_targets", return_value=list(targets))
        p.start()
        self.addCleanup(p.stop)


class RunBackupTests(BackupTestBase):
    def test_backs_up_every_database_with_checksums(self):
        self.targets(_target("platform", "platform"), _target("tenant-1-acme"))
        fake, calls = _fake_pg_dump()
        with mock.patch.object(backups.subprocess, "run", side_effect=fake):
            result = backups.run_backup()

        self.assertEqual(result.status, "ok")
        run_dir = Path(result.path)
        manifest = json.loads((run_dir / "manifest.json").read_text())
        self.assertEqual(manifest["status"], "ok")
        self.assertEqual(
            [e["label"] for e in manifest["entries"]], ["platform", "tenant-1-acme"]
        )
        for entry in manifest["entries"]:
            path = run_dir / entry["file"]
            self.assertEqual(backups.sha256_file(path), entry["sha256"])
        self.assertEqual(manifest["media"]["status"], "ok")
        self.assertTrue((run_dir / "media.tar.gz").exists())
        self.assertEqual(backups.verify_checksums(run_dir), [])

    def test_password_goes_in_env_not_on_command_line(self):
        self.targets(_target("tenant-1-acme"))
        fake, calls = _fake_pg_dump()
        with mock.patch.object(backups.subprocess, "run", side_effect=fake):
            backups.run_backup(include_media=False)
        call = calls[0]
        self.assertNotIn("s3cret", " ".join(call["argv"]))
        self.assertEqual(call["env"]["PGPASSWORD"], "s3cret")
        self.assertIn("--format=custom", call["argv"])

    def test_one_failure_does_not_stop_the_others(self):
        self.targets(
            _target("tenant-1-a"), _target("tenant-2-b"), _target("tenant-3-c")
        )
        fake, _ = _fake_pg_dump(fail_for={"db_tenant-2-b"})
        with mock.patch.object(backups.subprocess, "run", side_effect=fake):
            result = backups.run_backup(include_media=False)

        self.assertEqual(result.status, "partial")
        statuses = {e["label"]: e["status"] for e in result.entries}
        self.assertEqual(
            statuses,
            {"tenant-1-a": "ok", "tenant-2-b": "failed", "tenant-3-c": "ok"},
        )
        run_dir = Path(result.path)
        # The half-written file from the failed dump must not be left behind
        self.assertFalse((run_dir / "tenant-2-b.dump").exists())
        self.assertFalse(list(run_dir.glob("*.partial")))
        self.assertTrue(any("failed" in p for p in backups.verify_checksums(run_dir)))

    def test_upload_failure_marks_run_partial(self):
        self.targets(_target("tenant-1-a"))
        fake_dump, _ = _fake_pg_dump()

        def run(argv, **kw):
            if argv[0] == "rclone":
                return subprocess.CompletedProcess(argv, 5, "", "remote unreachable")
            return fake_dump(argv, **kw)

        with override_settings(
            BACKUP_UPLOAD_COMMAND="rclone copy {path} offsite:bo/{name}"
        ), mock.patch.object(backups.subprocess, "run", side_effect=run):
            result = backups.run_backup(include_media=False)
        self.assertEqual(result.status, "partial")
        self.assertEqual(result.upload["status"], "failed")

    def test_upload_command_placeholders_are_substituted_per_argument(self):
        run_dir = Path("/backups/20261209T020000Z")
        argv = backups._format_upload_argv(
            "rclone copy {path} offsite:bo/{name}", run_dir
        )
        self.assertEqual(
            argv, ["rclone", "copy", str(run_dir), "offsite:bo/20261209T020000Z"]
        )

    def test_backup_command_exits_nonzero_on_failure(self):
        self.targets(_target("tenant-1-a"))
        fake, _ = _fake_pg_dump(fail_for={"db_tenant-1-a"})
        with mock.patch.object(backups.subprocess, "run", side_effect=fake):
            with self.assertRaises(CommandError):
                call_command(
                    "backup_databases", "--no-media", stdout=open(os.devnull, "w")
                )


class RetentionAndVerifyTests(BackupTestBase):
    def _make_run(self, days_ago, status="ok"):
        ts = datetime.now(timezone.utc) - timedelta(days=days_ago)
        d = self.root / ts.strftime("%Y%m%dT%H%M%SZ")
        d.mkdir()
        (d / "manifest.json").write_text(
            json.dumps({"status": status, "created_at": ts.isoformat(), "entries": []})
        )
        return d

    def test_prunes_old_runs_but_keeps_min_successful(self):
        recent = self._make_run(1)
        old_ok = [self._make_run(d) for d in (20, 30, 40, 50)]
        old_failed = self._make_run(25, status="failed")

        deleted = backups.prune_backups(retention_days=14, min_keep=3)

        self.assertTrue(recent.exists())
        # newest 3 successful (recent, 20d, 30d) survive despite being old
        self.assertTrue(old_ok[0].exists())
        self.assertTrue(old_ok[1].exists())
        self.assertFalse(old_ok[2].exists())
        self.assertFalse(old_ok[3].exists())
        self.assertFalse(old_failed.exists())
        self.assertEqual(len(deleted), 3)

    def test_never_deletes_last_good_backups_when_backups_have_been_failing(self):
        good = self._make_run(60)
        failing = [self._make_run(d, status="failed") for d in range(1, 5)]
        backups.prune_backups(retention_days=14, min_keep=1)
        self.assertTrue(good.exists())
        self.assertTrue(all(f.exists() for f in failing))  # within retention

    def test_detects_corrupted_dump(self):
        self.targets(_target("tenant-1-a"))
        fake, _ = _fake_pg_dump()
        with mock.patch.object(backups.subprocess, "run", side_effect=fake):
            result = backups.run_backup(include_media=False)
        dump = Path(result.path) / "tenant-1-a.dump"
        dump.write_bytes(b"bit rot")
        problems = backups.verify_checksums(Path(result.path))
        self.assertTrue(any("checksum mismatch" in p for p in problems))

        with self.assertRaises(backups.BackupError):
            backups.restore_as_new_database(
                Path(result.path), "tenant-1-a", _target("x").conn, "restored_db"
            )

    def test_latest_skips_failed_runs(self):
        good = self._make_run(3)
        self._make_run(1, status="failed")
        self.assertEqual(backups.resolve_backup("latest"), good)

    def test_max_age_check_fails_when_backups_are_stale(self):
        self._make_run(3)
        with self.assertRaises(CommandError):
            call_command(
                "verify_backup", "--max-age-hours", "30", stdout=open(os.devnull, "w")
            )


class RestoreCommandTests(BackupTestBase):
    def test_replace_requires_explicit_confirmation(self):
        tenant = mock.Mock(db_name="tenant_acme", slug="acme", id=1)
        tenant.name = "Acme"
        with mock.patch(
            "tenancy.management.commands.restore_tenant.resolve_backup",
            return_value=self.root,
        ), mock.patch(
            "tenancy.management.commands.restore_tenant.Command._get_tenant",
            return_value=tenant,
        ), mock.patch(
            "tenancy.management.commands.restore_tenant.replace_tenant_database"
        ) as replace:
            with self.assertRaisesMessage(CommandError, "--yes"):
                call_command(
                    "restore_tenant", "latest", "--tenant", "acme", "--replace"
                )
            replace.assert_not_called()

    def test_platform_cannot_be_replaced_in_place(self):
        with mock.patch(
            "tenancy.management.commands.restore_tenant.resolve_backup",
            return_value=self.root,
        ):
            with self.assertRaises(CommandError):
                call_command(
                    "restore_tenant",
                    "latest",
                    "--tenant",
                    "platform",
                    "--replace",
                    "--yes",
                )
