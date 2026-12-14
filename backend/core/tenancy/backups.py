"""
Backup, verification and restore for the platform database and every
tenant database.

Layout on disk (one directory per run, named by UTC timestamp)::

    <BACKUP_DIR>/
        20261209T020000Z/
            manifest.json
            platform.dump                 # default DB (tenants, shops, plans...)
            tenant-7-acme.dump            # one per tenant DB, all shop schemas
            media.tar.gz                  # uploaded files (logos, attachments)

Dumps use pg_dump's custom format, so a single tenant can be restored on its
own without touching anyone else. A dump is written to ``*.partial`` and only
renamed once pg_dump exits cleanly, so a half-written file can never be
mistaken for a good backup. ``manifest.json`` records a SHA-256 for every
file; restore and verify refuse to use a file whose checksum doesn't match.

Restores never overwrite a live database directly. A restore always goes into
a brand-new database first; ``replace_tenant_database`` then swaps it in by
renaming, keeping the previous database as ``<name>__pre_restore_<ts>`` so a
bad restore can be undone with two renames.

Credentials: tenant DBs are reached with the platform DB user/password (the
same thing tenancy.utils.register_tenant_connection does). Passwords are
passed to pg_dump/pg_restore via the PGPASSWORD environment variable, never
on the command line where ``ps`` would show them.
"""

import hashlib
import json
import logging
import os
import re
import shlex
import shutil
import socket
import subprocess  # nosec B404 - fixed argv lists, never shell=True
import tarfile
import time
import uuid
from dataclasses import asdict, dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path

from django.conf import settings

logger = logging.getLogger(__name__)

MANIFEST_NAME = "manifest.json"
MANIFEST_FORMAT_VERSION = 1
BACKUP_NAME_RE = re.compile(r"^\d{8}T\d{6}Z$")
PLATFORM_LABEL = "platform"
# Tenants in these setup states have a real database worth backing up.
# Inactive (suspended) tenants are included on purpose: their data still
# has to survive.
BACKUP_SETUP_STATUSES = ("db_ready", "ready")


class BackupError(Exception):
    pass


# ---------------------------------------------------------------------------
# Configuration helpers
# ---------------------------------------------------------------------------


def backup_root(override=None) -> Path:
    return Path(override or settings.BACKUP_DIR)


def _pg_bin(name: str) -> str:
    bin_dir = getattr(settings, "BACKUP_PG_BIN_DIR", "") or ""
    if bin_dir:
        candidate = Path(bin_dir) / name
        for path in (candidate, candidate.with_suffix(".exe")):
            if path.exists():
                return str(path)
        raise BackupError(f"{name} not found in BACKUP_PG_BIN_DIR={bin_dir}")
    found = shutil.which(name)
    if not found:
        raise BackupError(
            f"{name} is not installed or not on PATH. Install the PostgreSQL "
            f"client tools (same major version as the server or newer), or set "
            f"BACKUP_PG_BIN_DIR."
        )
    return found


# ---------------------------------------------------------------------------
# Targets
# ---------------------------------------------------------------------------


@dataclass
class DbConn:
    name: str
    host: str | None
    port: int | str | None
    user: str | None
    password: str | None

    def cli_args(self) -> list[str]:
        args = []
        if self.host:
            args += ["--host", str(self.host)]
        if self.port:
            args += ["--port", str(self.port)]
        if self.user:
            args += ["--username", str(self.user)]
        return args

    def env(self) -> dict:
        env = os.environ.copy()
        if self.password:
            env["PGPASSWORD"] = str(self.password)
        env.setdefault("PGCONNECT_TIMEOUT", "15")
        return env

    def with_name(self, name: str) -> "DbConn":
        return DbConn(name, self.host, self.port, self.user, self.password)


@dataclass
class BackupTarget:
    label: str
    kind: str  # "platform" | "tenant"
    conn: DbConn
    tenant_id: int | None = None
    tenant_slug: str = ""
    tenant_name: str = ""

    @property
    def filename(self) -> str:
        return f"{self.label}.dump"


def _platform_conn() -> DbConn:
    db = settings.DATABASES["default"]
    return DbConn(
        name=db["NAME"],
        host=db.get("HOST") or None,
        port=db.get("PORT") or None,
        user=db.get("USER") or None,
        password=db.get("PASSWORD") or None,
    )


def tenant_conn(tenant) -> DbConn:
    base = _platform_conn()
    return DbConn(
        name=tenant.db_name,
        host=tenant.db_host or base.host,
        port=tenant.db_port or base.port,
        user=base.user,
        password=base.password,
    )


def _safe_slug(value: str) -> str:
    return re.sub(r"[^a-z0-9_-]+", "-", (value or "").lower()).strip("-") or "x"


def tenant_label(tenant) -> str:
    return f"tenant-{tenant.id}-{_safe_slug(tenant.slug)}"


def get_backup_targets(tenant_slugs=None, include_platform=True):
    from tenancy.models import Tenant

    targets = []
    if include_platform:
        targets.append(BackupTarget(PLATFORM_LABEL, "platform", _platform_conn()))

    qs = Tenant.objects.filter(setup_status__in=BACKUP_SETUP_STATUSES).order_by("id")
    if tenant_slugs:
        qs = qs.filter(slug__in=tenant_slugs)
    for tenant in qs:
        targets.append(
            BackupTarget(
                label=tenant_label(tenant),
                kind="tenant",
                conn=tenant_conn(tenant),
                tenant_id=tenant.id,
                tenant_slug=tenant.slug,
                tenant_name=tenant.name,
            )
        )
    return targets


# ---------------------------------------------------------------------------
# Low-level helpers
# ---------------------------------------------------------------------------


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _run(argv, env=None, timeout=None):
    timeout = timeout or getattr(settings, "BACKUP_TIMEOUT_SECONDS", 3600)
    result = subprocess.run(  # nosec B603 - argv list, no shell
        argv, env=env, capture_output=True, text=True, timeout=timeout
    )
    if result.returncode != 0:
        stderr = (result.stderr or "").strip()
        # pg_dump prints the real cause ("pg_dump: error: ...") first, then
        # can append a huge failing query - keep both ends, drop the middle.
        if len(stderr) > 1200:
            stderr = f"{stderr[:800]} ... {stderr[-300:]}"
        raise BackupError(
            f"{Path(argv[0]).name} exited with {result.returncode}: {stderr}"
        )
    return result


def _write_json_atomic(path: Path, data: dict):
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, indent=2, default=str), encoding="utf-8")
    os.replace(tmp, path)


def _utcnow():
    return datetime.now(timezone.utc)


def dump_database(conn: DbConn, dest: Path):
    partial = dest.with_name(dest.name + ".partial")
    argv = [
        _pg_bin("pg_dump"),
        "--format=custom",
        "--compress=6",
        "--no-password",
        f"--file={partial}",
        *conn.cli_args(),
        "--dbname",
        conn.name,
    ]
    try:
        _run(argv, env=conn.env())
        os.replace(partial, dest)
    finally:
        if partial.exists():
            partial.unlink()


def archive_media(dest: Path) -> bool:
    media_root = Path(settings.MEDIA_ROOT)
    if not media_root.is_dir():
        return False
    partial = dest.with_name(dest.name + ".partial")
    try:
        with tarfile.open(partial, "w:gz") as tar:
            tar.add(media_root, arcname="media")
        os.replace(partial, dest)
    finally:
        if partial.exists():
            partial.unlink()
    return True


def _format_upload_argv(template: str, backup_dir: Path) -> list[str]:
    # Split first, substitute per-argument: a backup path can never inject
    # extra arguments or shell syntax.
    return [
        part.replace("{path}", str(backup_dir)).replace("{name}", backup_dir.name)
        for part in shlex.split(template, posix=os.name != "nt")
    ]


# ---------------------------------------------------------------------------
# Backup run
# ---------------------------------------------------------------------------


@dataclass
class BackupResult:
    name: str
    path: str
    status: str = "ok"  # ok | partial | failed
    entries: list = field(default_factory=list)
    upload: dict | None = None
    pruned: list = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return self.status == "ok"


def run_backup(
    root=None,
    tenant_slugs=None,
    include_platform=True,
    include_media=None,
    upload=True,
    prune=True,
) -> BackupResult:
    """Back up every target into a new timestamped directory.

    One failing database never stops the others: each failure is recorded in
    the manifest and the run's status becomes "partial".
    """
    root = backup_root(root)
    root.mkdir(parents=True, exist_ok=True)
    if include_media is None:
        include_media = getattr(settings, "BACKUP_INCLUDE_MEDIA", True)

    started = _utcnow()
    name = started.strftime("%Y%m%dT%H%M%SZ")
    run_dir = root / name
    suffix = 1
    while run_dir.exists():
        run_dir = root / f"{name}-{suffix}"
        suffix += 1
    run_dir.mkdir()
    result = BackupResult(name=run_dir.name, path=str(run_dir))

    manifest = {
        "format_version": MANIFEST_FORMAT_VERSION,
        "name": run_dir.name,
        "created_at": started.isoformat(),
        "completed_at": None,
        "hostname": socket.gethostname(),
        "status": "running",
        "entries": [],
        "media": None,
        "upload": None,
    }
    _write_json_atomic(run_dir / MANIFEST_NAME, manifest)

    targets = get_backup_targets(tenant_slugs, include_platform)
    for target in targets:
        entry = {
            "label": target.label,
            "kind": target.kind,
            "tenant_id": target.tenant_id,
            "tenant_slug": target.tenant_slug,
            "tenant_name": target.tenant_name,
            "db_name": target.conn.name,
            "file": target.filename,
        }
        t0 = time.monotonic()
        try:
            dest = run_dir / target.filename
            dump_database(target.conn, dest)
            entry.update(
                status="ok", size=dest.stat().st_size, sha256=sha256_file(dest)
            )
        except Exception as exc:  # keep going: one bad DB must not cost the rest
            logger.error("Backup of %s failed: %s", target.label, exc)
            entry.update(status="failed", error=str(exc))
        entry["duration_s"] = round(time.monotonic() - t0, 2)
        manifest["entries"].append(entry)
        _write_json_atomic(run_dir / MANIFEST_NAME, manifest)

    if include_media:
        dest = run_dir / "media.tar.gz"
        try:
            if archive_media(dest):
                manifest["media"] = {
                    "status": "ok",
                    "file": dest.name,
                    "size": dest.stat().st_size,
                    "sha256": sha256_file(dest),
                }
        except Exception as exc:
            logger.error("Media backup failed: %s", exc)
            manifest["media"] = {"status": "failed", "error": str(exc)}

    failed = [e for e in manifest["entries"] if e["status"] != "ok"]
    media_failed = (manifest["media"] or {}).get("status") == "failed"
    if not manifest["entries"]:
        status = "failed"
    elif failed or media_failed:
        status = "partial" if len(failed) < len(manifest["entries"]) else "failed"
    else:
        status = "ok"
    manifest["status"] = status
    manifest["completed_at"] = _utcnow().isoformat()
    _write_json_atomic(run_dir / MANIFEST_NAME, manifest)

    template = getattr(settings, "BACKUP_UPLOAD_COMMAND", "") or ""
    if upload and template:
        argv = _format_upload_argv(template, run_dir)
        try:
            _run(argv)
            manifest["upload"] = {"status": "ok", "command": argv[0]}
        except Exception as exc:
            logger.error("Backup upload failed: %s", exc)
            manifest["upload"] = {"status": "failed", "error": str(exc)}
            if status == "ok":
                status = manifest["status"] = "partial"
        _write_json_atomic(run_dir / MANIFEST_NAME, manifest)

    result.status = status
    result.entries = manifest["entries"]
    result.upload = manifest["upload"]

    if prune:
        result.pruned = prune_backups(root)
    return result


# ---------------------------------------------------------------------------
# Listing / retention
# ---------------------------------------------------------------------------


def load_manifest(run_dir: Path) -> dict | None:
    path = Path(run_dir) / MANIFEST_NAME
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def list_backups(root=None):
    """All backup runs, newest first, as (Path, manifest-or-None)."""
    root = backup_root(root)
    if not root.is_dir():
        return []
    runs = [
        p
        for p in root.iterdir()
        if p.is_dir() and BACKUP_NAME_RE.match(p.name.split("-")[0])
    ]
    runs.sort(key=lambda p: p.name, reverse=True)
    return [(p, load_manifest(p)) for p in runs]


def resolve_backup(name_or_latest: str, root=None) -> Path:
    runs = list_backups(root)
    if name_or_latest in ("latest", "", None):
        for path, manifest in runs:
            if manifest and manifest.get("status") in ("ok", "partial"):
                return path
        raise BackupError("No completed backups found")
    for path, _ in runs:
        if path.name == name_or_latest:
            return path
    raise BackupError(f"Backup '{name_or_latest}' not found in {backup_root(root)}")


def prune_backups(root=None, retention_days=None, min_keep=None) -> list[str]:
    """Delete runs older than retention_days, but never the newest
    ``min_keep`` successful runs - if backups silently break for a month we
    must not end up deleting every good copy we have."""
    if retention_days is None:
        retention_days = settings.BACKUP_RETENTION_DAYS
    if min_keep is None:
        min_keep = settings.BACKUP_MIN_KEEP
    cutoff = _utcnow() - timedelta(days=retention_days)

    runs = list_backups(root)  # newest first
    successful = [p for p, m in runs if m and m.get("status") == "ok"]
    protected = set(successful[:min_keep])

    deleted = []
    for path, _manifest in runs:
        if path in protected:
            continue
        try:
            created = datetime.strptime(
                path.name.split("-")[0], "%Y%m%dT%H%M%SZ"
            ).replace(tzinfo=timezone.utc)
        except ValueError:
            continue
        if created < cutoff:
            shutil.rmtree(path, ignore_errors=True)
            deleted.append(path.name)
    return deleted


# ---------------------------------------------------------------------------
# Verify
# ---------------------------------------------------------------------------


def verify_checksums(run_dir: Path) -> list[str]:
    """Return a list of problems (empty == every file matches the manifest)."""
    manifest = load_manifest(run_dir)
    if manifest is None:
        return [f"{run_dir.name}: manifest missing or unreadable"]
    problems = []
    files = [e for e in manifest.get("entries", []) if e.get("status") == "ok"]
    media = manifest.get("media")
    if media and media.get("status") == "ok":
        files.append(media)
    for entry in files:
        path = run_dir / entry["file"]
        if not path.exists():
            problems.append(f"{entry['file']}: missing")
        elif sha256_file(path) != entry["sha256"]:
            problems.append(f"{entry['file']}: checksum mismatch (file is corrupt)")
    for entry in manifest.get("entries", []):
        if entry.get("status") != "ok":
            problems.append(
                f"{entry['file']}: backup failed at the time - {entry.get('error')}"
            )
    return problems


def _entry_for(manifest: dict, label: str) -> dict:
    for entry in manifest.get("entries", []):
        if entry["label"] == label:
            return entry
    raise BackupError(f"'{label}' is not in this backup")


def _maintenance_connect(conn: DbConn):
    import psycopg2

    c = psycopg2.connect(
        dbname="postgres",
        host=conn.host or None,
        port=conn.port or None,
        user=conn.user or None,
        password=conn.password or None,
        connect_timeout=15,
    )
    c.autocommit = True
    return c


def database_exists(conn: DbConn, name: str) -> bool:
    with _maintenance_connect(conn) as c, c.cursor() as cur:
        cur.execute("SELECT 1 FROM pg_database WHERE datname = %s", [name])
        return cur.fetchone() is not None


def create_database(conn: DbConn, name: str):
    from psycopg2 import sql

    c = _maintenance_connect(conn)
    try:
        with c.cursor() as cur:
            cur.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(name)))
    finally:
        c.close()


def drop_database(conn: DbConn, name: str):
    from psycopg2 import sql

    c = _maintenance_connect(conn)
    try:
        with c.cursor() as cur:
            cur.execute(
                "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
                "WHERE datname = %s AND pid <> pg_backend_pid()",
                [name],
            )
            cur.execute(
                sql.SQL("DROP DATABASE IF EXISTS {}").format(sql.Identifier(name))
            )
    finally:
        c.close()


def restore_dump(dump_path: Path, conn: DbConn):
    """pg_restore into an existing, empty database."""
    argv = [
        _pg_bin("pg_restore"),
        "--no-owner",
        "--no-privileges",
        "--exit-on-error",
        "--single-transaction",
        "--no-password",
        *conn.cli_args(),
        "--dbname",
        conn.name,
        str(dump_path),
    ]
    _run(argv, env=conn.env())


def _count_user_tables(conn: DbConn) -> int:
    import psycopg2

    c = psycopg2.connect(
        dbname=conn.name,
        host=conn.host or None,
        port=conn.port or None,
        user=conn.user or None,
        password=conn.password or None,
        connect_timeout=15,
    )
    try:
        with c.cursor() as cur:
            cur.execute(
                "SELECT count(*) FROM information_schema.tables "
                "WHERE table_schema NOT IN ('pg_catalog', 'information_schema')"
            )
            return cur.fetchone()[0]
    finally:
        c.close()


def restore_test(run_dir: Path, labels=None) -> list[dict]:
    """Really restore each dump into a throwaway database on the platform
    DB server, count its tables, then drop it. A checksum only proves the
    file wasn't damaged after it was written; this proves it can be restored."""
    manifest = load_manifest(run_dir)
    if manifest is None:
        raise BackupError(f"{run_dir.name}: manifest missing")
    base = _platform_conn()
    results = []
    for entry in manifest["entries"]:
        if entry.get("status") != "ok" or (labels and entry["label"] not in labels):
            continue
        scratch = f"blueolive_verify_{uuid.uuid4().hex[:12]}"
        outcome = {"label": entry["label"], "scratch_db": scratch}
        try:
            create_database(base, scratch)
            restore_dump(run_dir / entry["file"], base.with_name(scratch))
            outcome["tables"] = _count_user_tables(base.with_name(scratch))
            outcome["status"] = "ok" if outcome["tables"] > 0 else "empty"
        except Exception as exc:
            outcome.update(status="failed", error=str(exc))
        finally:
            try:
                drop_database(base, scratch)
            except Exception as exc:  # report, but don't mask the real result
                logger.error("Could not drop scratch DB %s: %s", scratch, exc)
        results.append(outcome)
    return results


# ---------------------------------------------------------------------------
# Restore
# ---------------------------------------------------------------------------


def _checked_dump(run_dir: Path, label: str) -> tuple[Path, dict]:
    manifest = load_manifest(run_dir)
    if manifest is None:
        raise BackupError(f"{run_dir.name}: manifest missing")
    entry = _entry_for(manifest, label)
    if entry.get("status") != "ok":
        raise BackupError(
            f"'{label}' failed during that backup run and cannot be restored"
        )
    dump = run_dir / entry["file"]
    if not dump.exists():
        raise BackupError(f"{dump} is missing")
    if sha256_file(dump) != entry["sha256"]:
        raise BackupError(f"{dump.name} is corrupt (checksum mismatch); refusing")
    return dump, entry


def restore_as_new_database(run_dir: Path, label: str, conn: DbConn, new_name: str):
    """Restore one dump into a new database. Never touches existing data."""
    dump, _ = _checked_dump(run_dir, label)
    if database_exists(conn, new_name):
        raise BackupError(f"Database '{new_name}' already exists; pick another name")
    create_database(conn, new_name)
    try:
        restore_dump(dump, conn.with_name(new_name))
    except Exception:
        drop_database(conn, new_name)
        raise
    return new_name


def replace_tenant_database(run_dir: Path, tenant) -> dict:
    """Replace a tenant's live DB with a backup.

    1. restore into <db>__restoring_<ts> (live DB untouched; any failure stops here)
    2. disconnect sessions, rename live DB -> <db>__pre_restore_<ts>
    3. rename the restored DB -> <db>

    The old database is kept so the swap can be reversed.
    """
    from psycopg2 import sql

    conn = tenant_conn(tenant)
    live = tenant.db_name
    stamp = _utcnow().strftime("%Y%m%d%H%M%S")
    staging = f"{live}__restoring_{stamp}"[:63]
    previous = f"{live}__pre_restore_{stamp}"[:63]

    restore_as_new_database(run_dir, tenant_label(tenant), conn, staging)

    c = _maintenance_connect(conn)
    try:
        with c.cursor() as cur:
            # Block new connections, kick existing ones, then swap.
            cur.execute(
                sql.SQL("ALTER DATABASE {} ALLOW_CONNECTIONS false").format(
                    sql.Identifier(live)
                )
            )
            try:
                cur.execute(
                    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
                    "WHERE datname = %s AND pid <> pg_backend_pid()",
                    [live],
                )
                cur.execute(
                    sql.SQL("ALTER DATABASE {} RENAME TO {}").format(
                        sql.Identifier(live), sql.Identifier(previous)
                    )
                )
            except Exception:
                cur.execute(
                    sql.SQL("ALTER DATABASE {} ALLOW_CONNECTIONS true").format(
                        sql.Identifier(live)
                    )
                )
                raise
            cur.execute(
                sql.SQL("ALTER DATABASE {} RENAME TO {}").format(
                    sql.Identifier(staging), sql.Identifier(live)
                )
            )
            cur.execute(
                sql.SQL("ALTER DATABASE {} ALLOW_CONNECTIONS true").format(
                    sql.Identifier(previous)
                )
            )
    finally:
        c.close()
    return {"live": live, "previous": previous}


def latest_backup_age_hours(root=None) -> float | None:
    for path, manifest in list_backups(root):
        if manifest and manifest.get("status") == "ok":
            created = datetime.fromisoformat(manifest["created_at"])
            return (_utcnow() - created).total_seconds() / 3600
    return None


def result_as_dict(result: BackupResult) -> dict:
    return asdict(result)
