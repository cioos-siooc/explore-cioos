"""Back up the database to object storage with pg_dump, and restore it.

A backup is ``<CDE_BACKUP_URL>/<timestamp>/``: ``cde.dump`` (``pg_dump -Fc`` of
the whole database except the download_jobs rows), ``download_jobs.copy.gz``
(those rows with every email address removed), and ``_manifest.json``, written
last. A prefix without a manifest is an interrupted upload and is never restored.

The destination is ``s3://<bucket>/<env>`` on the Juno Ceph gateway
(``AWS_ACCESS_KEY_ID`` / ``AWS_SECRET_ACCESS_KEY`` / ``AWS_ENDPOINT_URL``), or any
other fsspec URL (``file://``, ``memory://`` in tests).
"""

import gzip
import hashlib
import json
import os
import shutil
import subprocess
import tempfile
import urllib.parse
from contextlib import contextmanager, suppress
from datetime import UTC, datetime
from pathlib import Path

import fsspec
from sqlalchemy import text
from sqlalchemy.engine import make_url

from cde_harvester.core import db as core_db
from cde_harvester.loading.loader import DB_LOADER_ADVISORY_LOCK_KEY

MANIFEST = "_manifest.json"
DUMP = "cde.dump"
DOWNLOAD_JOBS = "download_jobs.copy.gz"
_CHUNK = 1 << 20

_S3_SCHEMES = ("s3", "s3a")
_S3_CONFIG = {
    "connect_timeout": 10,
    "read_timeout": 60,
    "retries": {"max_attempts": 3, "mode": "standard"},
    # Juno's gateway has no wildcard DNS or certificate, so virtual-host
    # addressing (<bucket>.objets...) cannot work.
    "s3": {"addressing_style": "path"},
}

# What the download scheduler's forget_expired_emails does after 7 days, applied
# to every row: a backup must not outlive the retention the privacy notice promises.
_ANONYMIZED = {
    "email": "NULL::text",
    "email_domain": "COALESCE(email_domain, lower(split_part(email, '@', 2)))",
    "downloader_input": "(downloader_input::jsonb #- '{user_query,email}')::text",
}


def backup_url():
    """``CDE_BACKUP_URL`` without a trailing slash, or None when unset.

    It must name a prefix below the bucket (``s3://bucket/production``), so two
    databases never list each other's backups as their latest.
    """
    url = (os.environ.get("CDE_BACKUP_URL") or "").strip().rstrip("/")
    if not url:
        return None
    parts = urllib.parse.urlsplit(url)
    if not parts.scheme or not parts.path.strip("/"):
        raise ValueError(
            f"CDE_BACKUP_URL={url!r} must be a URL with a per-database prefix, "
            "e.g. s3://cioos-juno-cde-harvest/production"
        )
    return url


def _fs(url):
    if urllib.parse.urlsplit(url).scheme not in _S3_SCHEMES:
        fs, root = fsspec.core.url_to_fs(url)
        return fs, root.rstrip("/")
    # The Juno gateway answers an unauthenticated request with NoSuchBucket, so a
    # missing key would otherwise look exactly like a deleted bucket.
    missing = [v for v in ("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY") if not os.environ.get(v)]
    if missing:
        raise RuntimeError(f"{url} needs S3 credentials but {' and '.join(missing)} unset")
    fs, root = fsspec.core.url_to_fs(url, config_kwargs=_S3_CONFIG)
    return fs, root.rstrip("/")


def _pg_env():
    """libpq settings for pg_dump/psql; the password stays out of the process list."""
    url = make_url(core_db.database_url())
    return {
        **os.environ,
        "PGHOST": url.host or "localhost",
        "PGPORT": str(url.port or 5432),
        "PGUSER": url.username,
        "PGPASSWORD": url.password,
        "PGDATABASE": url.database,
    }


class _Hashing:
    """Write-through file wrapper recording the size and sha256 of what it stored."""

    def __init__(self, f):
        self.f, self.sha, self.bytes = f, hashlib.sha256(), 0

    def write(self, b):
        self.sha.update(b)
        self.bytes += len(b)
        return self.f.write(b)

    def flush(self):
        self.f.flush()

    def record(self):
        return {"bytes": self.bytes, "sha256": self.sha.hexdigest()}


def _check(proc, stderr, what):
    if proc.wait():
        stderr.seek(0)
        raise RuntimeError(f"{what} exited {proc.returncode}: {stderr.read().decode(errors='replace')[-2000:]}")


def _anonymized_select(conn):
    columns = [r[0] for r in conn.execute(text("""
        SELECT attname FROM pg_attribute
        WHERE attrelid = 'cde.download_jobs'::regclass AND attnum > 0
          AND NOT attisdropped AND attgenerated = ''
        ORDER BY attnum
    """))]
    select = ", ".join(f"{_ANONYMIZED.get(c, c)} AS {c}" for c in columns)
    return columns, f"SELECT {select} FROM cde.download_jobs"


def take_backup(base_url):
    """Dump the database to ``<base_url>/<timestamp>``; return that URL.

    The dump and the download_jobs rows read one exported snapshot, so a job
    queued mid-backup is in both or neither.
    """
    url = f"{base_url}/{datetime.now(UTC).strftime('%Y%m%dT%H%M%SZ')}"
    fs, root = _fs(url)
    # Not on s3: s3fs's makedirs creates the *bucket* when it can't see one,
    # which is what a revoked key or a misspelled bucket looks like on Juno.
    if urllib.parse.urlsplit(url).scheme not in _S3_SCHEMES:
        fs.makedirs(root, exist_ok=True)

    engine = core_db.create_db_engine()
    try:
        with engine.connect().execution_options(isolation_level="REPEATABLE READ") as conn:
            snapshot = conn.execute(text("SELECT pg_export_snapshot()")).scalar()
            server_version = conn.execute(text("SHOW server_version")).scalar()

            with fs.open(f"{root}/{DUMP}", "wb") as out, tempfile.TemporaryFile() as err:
                dump = _Hashing(out)
                proc = subprocess.Popen(
                    ["pg_dump", "-Fc", f"--snapshot={snapshot}",
                     "--exclude-table-data=cde.download_jobs"],
                    stdout=subprocess.PIPE, stderr=err, env=_pg_env(),
                )
                try:
                    shutil.copyfileobj(proc.stdout, dump, _CHUNK)
                except BaseException:
                    proc.kill()
                    raise
                _check(proc, err, "pg_dump")

            columns, select = _anonymized_select(conn)
            with fs.open(f"{root}/{DOWNLOAD_JOBS}", "wb") as out:
                jobs = _Hashing(out)
                with gzip.GzipFile(fileobj=jobs, mode="wb", mtime=0) as gz, \
                        conn.connection.cursor() as cur:
                    # Text format, as pg_dump writes it: no data line can be "\.".
                    cur.copy_expert(f"COPY ({select}) TO STDOUT", gz)
    finally:
        engine.dispose()

    manifest = {
        "created_at": datetime.now(UTC).isoformat(),
        "database": make_url(core_db.database_url()).database,
        "server_version": server_version,
        "git_sha": os.environ.get("GIT_SHA"),
        "download_jobs_columns": columns,
        "files": {DUMP: dump.record(), DOWNLOAD_JOBS: jobs.record()},
    }
    fs.pipe_file(f"{root}/{MANIFEST}", json.dumps(manifest, indent=1).encode())
    return url


def _manifest(fs, root):
    try:
        return json.loads(fs.cat_file(f"{root}/{MANIFEST}"))
    except FileNotFoundError:
        return None


def latest_backup(base_url):
    """URL of the newest complete backup under ``base_url``, or None."""
    fs, root = _fs(base_url)
    try:
        entries = fs.ls(root, detail=False)
    except FileNotFoundError:
        return None
    for entry in sorted(entries, reverse=True):
        name = entry.rstrip("/").rsplit("/", 1)[-1]
        if _manifest(fs, f"{root}/{name}"):
            return f"{base_url}/{name}"
    return None


@contextmanager
def fetched(url):
    """Yield ``(folder, manifest)``: a checksum-verified local copy of a backup."""
    fs, root = _fs(url)
    manifest = _manifest(fs, root)
    if not manifest:
        raise FileNotFoundError(f"No {MANIFEST} under {url}: not a backup, or its upload never finished")
    with tempfile.TemporaryDirectory(prefix="cde_backup_") as tmp:
        for name, record in manifest["files"].items():
            with fs.open(f"{root}/{name}", "rb") as src, open(Path(tmp, name), "wb") as dst:
                copy = _Hashing(dst)
                shutil.copyfileobj(src, copy, _CHUNK)
            if copy.record() != record:
                raise ValueError(f"{url}/{name} does not match its manifest; nothing was touched")
        yield tmp, manifest


def restore(folder, manifest):
    """Replace the database's contents with a fetched backup, in ONE transaction.

    The cde schema is dropped first so objects the dump does not have (a newer
    table, an index built differently on a fresh volume) cannot collide with it.
    Any failure rolls back to the data as it was.
    """
    env = _pg_env()
    columns = ", ".join(manifest["download_jobs_columns"])
    with tempfile.TemporaryFile() as psql_err, tempfile.TemporaryFile() as restore_err:
        psql = subprocess.Popen(
            ["psql", "-X", "-q", "--single-transaction", "-v", "ON_ERROR_STOP=1"],
            stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=psql_err, env=env,
        )
        pg_restore = None
        complete = False
        try:
            psql.stdin.write(b"DROP SCHEMA IF EXISTS cde CASCADE;\n")
            pg_restore = subprocess.Popen(
                ["pg_restore", "--clean", "--if-exists", "--no-owner", "--no-acl",
                 "-f", "-", str(Path(folder, DUMP))],
                stdout=subprocess.PIPE, stderr=restore_err, env=env,
            )
            shutil.copyfileobj(pg_restore.stdout, psql.stdin, _CHUNK)
            _check(pg_restore, restore_err, "pg_restore")
            psql.stdin.write(f"COPY cde.download_jobs ({columns}) FROM stdin;\n".encode())
            with gzip.open(Path(folder, DOWNLOAD_JOBS), "rb") as jobs:
                shutil.copyfileobj(jobs, psql.stdin, _CHUNK)
            psql.stdin.write(b"\\.\n")
            complete = True
        except BrokenPipeError:
            pass  # psql stopped on an error; its exit status says which
        finally:
            if pg_restore and pg_restore.poll() is None:
                pg_restore.kill()
            if complete:
                psql.stdin.close()
            else:
                # Never EOF a partial script: --single-transaction COMMITs at EOF.
                # A dropped connection rolls back.
                psql.kill()
        _check(psql, psql_err, "psql")


@contextmanager
def loader_lock(engine):
    """Hold the loader's advisory lock, so no harvest load writes during a restore.

    A session lock on its own connection: the loader takes the same key as a
    transaction lock and waits.
    """
    with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
        conn.execute(text("SELECT pg_advisory_lock(:k)"), {"k": DB_LOADER_ADVISORY_LOCK_KEY})
        try:
            yield
        finally:
            # A connection that dropped has released its session lock with it.
            with suppress(Exception):
                conn.execute(text("SELECT pg_advisory_unlock(:k)"), {"k": DB_LOADER_ADVISORY_LOCK_KEY})
