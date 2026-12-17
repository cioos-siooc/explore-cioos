"""cde_harvester.core.backup and the flows around it.

pg_dump/pg_restore/psql themselves are exercised against a real Postgres
separately; these cover what can go wrong without one: which backup is
picked, that a corrupt or incomplete one is refused before anything is
touched, that emails never reach the dump, and that a failed restore is
never committed.
"""

import gzip
import hashlib
import io
import json
from pathlib import Path

import pytest
import yaml
from cde_harvester import prefect_pipeline
from cde_harvester.core import backup
from fsspec.implementations.memory import MemoryFileSystem

BASE = "memory://bucket/dev"


@pytest.fixture(autouse=True)
def clean_memory_fs():
    MemoryFileSystem.store.clear()
    MemoryFileSystem.pseudo_dirs[:] = [""]
    yield
    MemoryFileSystem.store.clear()


def _publish(url, files, manifest=True, tamper=None):
    fs = MemoryFileSystem()
    root = url.removeprefix("memory://")
    records = {}
    for name, data in files.items():
        fs.pipe_file(f"{root}/{name}", data)
        records[name] = {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}
    if tamper:
        fs.pipe_file(f"{root}/{tamper}", b"tampered")
    if manifest:
        fs.pipe_file(f"{root}/{backup.MANIFEST}", json.dumps({"files": records}).encode())


class TestBackupUrl:
    def test_unset_means_no_backups(self):
        assert backup.backup_url() is None

    def test_trailing_slash_is_dropped(self, monkeypatch):
        monkeypatch.setenv("CDE_BACKUP_URL", "s3://cioos-juno-cde-harvest/production/")
        assert backup.backup_url() == "s3://cioos-juno-cde-harvest/production"

    def test_a_bare_bucket_is_refused(self, monkeypatch):
        # Two databases would each restore the other's backup as their latest.
        monkeypatch.setenv("CDE_BACKUP_URL", "s3://cioos-juno-cde-harvest")
        with pytest.raises(ValueError, match="per-database prefix"):
            backup.backup_url()

    def test_s3_without_credentials_fails_early(self, monkeypatch):
        monkeypatch.delenv("AWS_ACCESS_KEY_ID", raising=False)
        monkeypatch.delenv("AWS_SECRET_ACCESS_KEY", raising=False)
        with pytest.raises(RuntimeError, match="AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY"):
            backup._fs("s3://bucket/dev")


class TestAnonymizedSelect:
    def test_every_email_is_removed_and_generated_columns_skipped(self):
        class Conn:
            def execute(self, query):
                assert "attgenerated = ''" in str(query)
                return [("pk",), ("job_id",), ("email",), ("email_domain",), ("downloader_input",)]

        columns, select = backup._anonymized_select(Conn())
        assert columns == ["pk", "job_id", "email", "email_domain", "downloader_input"]
        assert "NULL::text AS email," in select
        assert "COALESCE(email_domain, lower(split_part(email, '@', 2))) AS email_domain" in select
        assert "(downloader_input::jsonb #- '{user_query,email}')::text AS downloader_input" in select
        assert select.endswith("FROM cde.download_jobs")


class TestLatestBackup:
    def test_the_newest_complete_backup(self):
        _publish(f"{BASE}/20261201T000000Z", {"cde.dump": b"a"})
        _publish(f"{BASE}/20261210T000000Z", {"cde.dump": b"b"})
        _publish(f"{BASE}/20261215T000000Z", {"cde.dump": b"c"}, manifest=False)
        assert backup.latest_backup(BASE) == f"{BASE}/20261210T000000Z"

    def test_none_when_nothing_was_backed_up(self):
        assert backup.latest_backup(BASE) is None


class TestFetched:
    def test_yields_a_verified_local_copy(self):
        _publish(f"{BASE}/t", {"cde.dump": b"dump", "download_jobs.copy.gz": gzip.compress(b"")})
        with backup.fetched(f"{BASE}/t") as (folder, manifest):
            assert Path(folder, "cde.dump").read_bytes() == b"dump"
            assert set(manifest["files"]) == {"cde.dump", "download_jobs.copy.gz"}

    def test_a_corrupt_file_is_refused(self):
        _publish(f"{BASE}/t", {"cde.dump": b"dump"}, tamper="cde.dump")
        with pytest.raises(ValueError, match="does not match its manifest"), backup.fetched(f"{BASE}/t"):
            pass

    def test_an_interrupted_upload_is_refused(self):
        _publish(f"{BASE}/t", {"cde.dump": b"dump"}, manifest=False)
        with pytest.raises(FileNotFoundError, match="never finished"), backup.fetched(f"{BASE}/t"):
            pass


class FakeProc:
    def __init__(self, stdout=b"", returncode=0):
        self.stdin = io.BytesIO()
        self.stdout = io.BytesIO(stdout)
        self.returncode = returncode
        self.killed = False

    def wait(self):
        return self.returncode

    def poll(self):
        return self.returncode

    def kill(self):
        self.killed = True


@pytest.fixture
def restore_with(tmp_path, monkeypatch):
    monkeypatch.setattr(backup, "_pg_env", dict)
    (tmp_path / backup.DUMP).write_bytes(b"")
    with gzip.open(tmp_path / backup.DOWNLOAD_JOBS, "wb") as f:
        f.write(b"1\tj1\t\\N\texample.org\n")
    manifest = {"download_jobs_columns": ["pk", "job_id", "email", "email_domain"]}

    def run(pg_restore):
        psql = FakeProc()
        psql.stdin.close = lambda: setattr(psql, "closed", True)
        procs = iter([psql, pg_restore])
        monkeypatch.setattr(backup.subprocess, "Popen", lambda *a, **kw: next(procs))
        try:
            backup.restore(tmp_path, manifest)
        finally:
            run.psql = psql
    return run


class TestRestore:
    def test_one_script_drops_restores_and_reloads_download_jobs(self, restore_with):
        restore_with(FakeProc(stdout=b"CREATE TABLE cde.datasets ();\n"))
        script = restore_with.psql.stdin.getvalue().decode()
        assert script == (
            "DROP SCHEMA IF EXISTS cde CASCADE;\n"
            "CREATE TABLE cde.datasets ();\n"
            "COPY cde.download_jobs (pk, job_id, email, email_domain) FROM stdin;\n"
            "1\tj1\t\\N\texample.org\n"
            "\\.\n"
        )
        assert getattr(restore_with.psql, "closed", False) and not restore_with.psql.killed

    def test_a_failed_pg_restore_is_never_committed(self, restore_with):
        # Closing psql's stdin would COMMIT the partial script under --single-transaction.
        with pytest.raises(RuntimeError, match="pg_restore exited 1"):
            restore_with(FakeProc(stdout=b"CREATE TABLE cde.datasets ();\n", returncode=1))
        assert restore_with.psql.killed and not getattr(restore_with.psql, "closed", False)


@pytest.fixture
def harvest_all(tmp_path, monkeypatch):
    monkeypatch.delenv("HARVEST_CONFIG_YAML", raising=False)
    monkeypatch.delenv("HARVEST_CONFIG_FILE", raising=False)

    class Future:
        def __init__(self, lane, ok):
            self.lane, self.ok = lane, ok

        def result(self):
            return [{"source": s, "deployment": "d", "flow_run_id": "x", "completed": self.ok,
                     "state": "COMPLETED" if self.ok else "FAILED", "error": None} for s in self.lane]

    def run(child_ok=True, backup_fails=False):
        def take_backup(base):
            if backup_fails:
                raise ConnectionError("bucket unreachable")
            run.backups.append(base)
            return f"{base}/t"

        monkeypatch.setattr(prefect_pipeline, "_recent_durations", dict)
        monkeypatch.setattr(prefect_pipeline._run_lane, "submit",
                            lambda lane, by, force: Future(lane, child_ok), raising=False)
        monkeypatch.setattr(prefect_pipeline.backup, "take_backup", take_backup)
        monkeypatch.setattr(prefect_pipeline.core_db, "database_is_empty", lambda: False)
        monkeypatch.setattr(prefect_pipeline.sentry_sdk, "capture_exception", lambda e: None)
        config = tmp_path / "harvest_config.yaml"
        config.write_text(yaml.safe_dump({"erddap_urls": ["https://x/erddap"]}))
        prefect_pipeline.cde_harvest_all_run.fn(str(config))

    run.backups = []
    return run


class TestHarvestAllBackup:
    def test_backs_up_after_the_harvest(self, harvest_all, monkeypatch):
        monkeypatch.setenv("CDE_BACKUP_URL", BASE)
        harvest_all()
        assert harvest_all.backups == [BASE]

    def test_nothing_without_a_url(self, harvest_all):
        harvest_all()
        assert harvest_all.backups == []

    def test_an_empty_database_is_not_backed_up(self, harvest_all, monkeypatch):
        # It would become the latest backup a restore picks.
        monkeypatch.setenv("CDE_BACKUP_URL", BASE)
        monkeypatch.setattr(prefect_pipeline.core_db, "database_is_empty", lambda: True)
        assert prefect_pipeline._backup_current_data() is None

    def test_a_failed_backup_fails_the_run(self, harvest_all, monkeypatch):
        monkeypatch.setenv("CDE_BACKUP_URL", BASE)
        with pytest.raises(RuntimeError, match="harvested, but the backup failed"):
            harvest_all(backup_fails=True)

    def test_failed_sources_still_get_a_backup(self, harvest_all, monkeypatch):
        monkeypatch.setenv("CDE_BACKUP_URL", BASE)
        with pytest.raises(RuntimeError, match="did not complete"):
            harvest_all(child_ok=False)
        assert harvest_all.backups == [BASE]


class TestDestructiveFlows:
    @pytest.fixture(autouse=True)
    def database(self, monkeypatch):
        monkeypatch.setenv("DB_NAME", "cde")
        monkeypatch.setenv("CDE_BACKUP_URL", BASE)
        monkeypatch.setattr(prefect_pipeline.core_db, "database_is_empty", lambda: False)

    def test_rebuild_aborts_before_the_drop_when_the_backup_fails(self, monkeypatch):
        monkeypatch.setattr(prefect_pipeline, "ensure_database", lambda *a: False)
        monkeypatch.setattr(prefect_pipeline.core_db, "maintenance_engine",
                            lambda: type("E", (), {"dispose": lambda self: None})())
        monkeypatch.setattr(prefect_pipeline.backup, "take_backup",
                            lambda base: (_ for _ in ()).throw(ConnectionError("down")))
        monkeypatch.setattr(prefect_pipeline, "rebuild_schema",
                            lambda engine: pytest.fail("dropped without a backup"))
        with pytest.raises(RuntimeError, match="nothing was touched"):
            prefect_pipeline.cde_rebuild_database_run.fn(confirm="cde")

    def test_restore_needs_the_database_name(self):
        with pytest.raises(ValueError, match="No confirmation"):
            prefect_pipeline.cde_restore_database_run.fn()

    def test_restore_latest_with_no_backup_touches_nothing(self, monkeypatch):
        monkeypatch.setattr(prefect_pipeline.backup, "restore",
                            lambda *a: pytest.fail("restored without a backup"))
        with pytest.raises(ValueError, match="No complete backup"):
            prefect_pipeline.cde_restore_database_run.fn(confirm="cde")

    def test_restore_backs_up_the_current_data_first(self, monkeypatch):
        _publish(f"{BASE}/20261201T000000Z", {"cde.dump": b"a"})
        events = []
        monkeypatch.setattr(prefect_pipeline.backup, "take_backup",
                            lambda base: events.append("backup") or f"{base}/new")
        monkeypatch.setattr(prefect_pipeline.backup, "restore", lambda *a: events.append("restore"))

        class Lock:
            def __init__(self, engine):
                pass

            def __enter__(self):
                events.append("lock")

            def __exit__(self, *a):
                events.append("unlock")

        monkeypatch.setattr(prefect_pipeline.backup, "loader_lock", Lock)
        monkeypatch.setattr(prefect_pipeline.core_db, "create_db_engine",
                            lambda: type("E", (), {"dispose": lambda self: None})())
        result = prefect_pipeline.cde_restore_database_run.fn(confirm="cde", flush_redis=False)
        assert events == ["backup", "lock", "restore", "unlock"]
        assert result == {"restored": f"{BASE}/20261201T000000Z", "backup": f"{BASE}/new"}
