"""Download zips are deleted DOWNLOAD_RETENTION_DAYS after they are written, the
lifetime the email and the Download modal state."""

import os
import time

import pytest

from download_scheduler import download_scheduler as ds


def _zip(folder, name, age_days):
    path = folder / name
    path.write_bytes(b"zip")
    mtime = time.time() - age_days * 24 * 60 * 60
    os.utime(path, (mtime, mtime))
    return path


def test_deletes_only_zips_past_retention(tmp_path, monkeypatch):
    monkeypatch.setattr(ds, "output_folder", str(tmp_path))
    expired = _zip(tmp_path, "cde_download_old.zip", ds.DOWNLOAD_RETENTION_DAYS + 1)
    fresh = _zip(tmp_path, "cde_download_new.zip", ds.DOWNLOAD_RETENTION_DAYS - 1)
    heartbeat = _zip(tmp_path, "healthz", ds.DOWNLOAD_RETENTION_DAYS + 1)

    ds.delete_expired_downloads()

    assert not expired.exists()
    assert fresh.exists()
    assert heartbeat.exists()


def test_a_filesystem_error_is_reported_not_raised(tmp_path, monkeypatch):
    monkeypatch.setattr(ds, "output_folder", str(tmp_path))
    _zip(tmp_path, "cde_download_old.zip", ds.DOWNLOAD_RETENTION_DAYS + 1)

    def denied(self, missing_ok=False):
        raise PermissionError("read-only volume")

    captured = []
    monkeypatch.setattr(ds.pathlib.Path, "unlink", denied)
    monkeypatch.setattr(ds.sentry_sdk, "capture_exception", lambda: captured.append(1))

    ds.delete_expired_downloads()  # the worker loop must survive this

    assert captured == [1]


@pytest.mark.parametrize("language,phrase", [("en", "for {} days"), ("fr", "pendant {} jours")])
def test_email_states_the_link_lifetime(monkeypatch, language, phrase):
    sent = []
    monkeypatch.setattr(ds, "send_email", lambda *args: sent.append(args))
    monkeypatch.setenv("DOWNLOAD_WAF_URL", "https://cde.example.ca/downloads")
    report = {
        "erddap_report": [
            {
                "erddap_url": "https://data.cioospacific.ca/erddap",
                "dataset_id": "IOS_CTD_Profiles",
                "ckan_id": None,
                "status": "COMPLETED",
            }
        ]
    }

    ds.email_user("a@b.ca", "completed", "z.zip", report, language)

    _, body, _, html = sent[0]
    assert phrase.format(ds.DOWNLOAD_RETENTION_DAYS) in body
    assert phrase.format(ds.DOWNLOAD_RETENTION_DAYS) in html


def test_abandoned_job_folders_are_deleted(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    abandoned = tmp_path / "cde_download_killed"
    (abandoned / "data").mkdir(parents=True)
    (abandoned / "data" / "part.csv").write_text("a,b\n")
    other = tmp_path / "keep_me"
    other.mkdir()
    a_zip = _zip(tmp_path, "cde_download_done.zip", 0)

    ds.delete_abandoned_job_folders()

    assert not abandoned.exists()
    assert other.exists()
    assert a_zip.exists()
