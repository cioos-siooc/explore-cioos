"""Read-only lookup of previously-harvested dataset content hashes (fail-open)."""

import logging

from sqlalchemy import text

from cde_harvester.core.db import create_db_engine
from cde_harvester.core.observability import run_logger

_module_logger = logging.getLogger(__name__)


def hashes_with_current_links(rows, ckan_ids):
    """{dataset_id: content_hash}, leaving out datasets whose stored CKAN link
    differs from the catalogue's: the content hash only covers ERDDAP, so a
    re-created or newly linked record would otherwise never reach them."""
    if ckan_ids is None:
        return {dataset_id: content_hash for dataset_id, content_hash, _ in rows}
    return {
        dataset_id: content_hash
        for dataset_id, content_hash, ckan_id in rows
        if ckan_id == ckan_ids.get(dataset_id)
    }


def load_previous_hashes(erddap_url, ckan_ids=None):
    """{dataset_id: content_hash} for a server; {} on any error (harvest all).

    ckan_ids is the catalogue's {dataset_id: ckan_id}, None if unknown.
    """
    logger = run_logger(_module_logger)
    try:
        engine = create_db_engine()
        with engine.connect() as conn:
            rows = conn.execute(
                text(
                    "SELECT dataset_id, content_hash, ckan_id FROM cde.datasets "
                    "WHERE erddap_url = :url AND content_hash IS NOT NULL"
                ),
                {"url": erddap_url.rstrip("/")},
            ).all()
        hashes = hashes_with_current_links(rows, ckan_ids)
        logger.info(
            "Loaded %d previous content hashes for %s (%d dropped for a changed CKAN link)",
            len(hashes), erddap_url, len(rows) - len(hashes),
        )
        return hashes
    except Exception as e:
        logger.warning(
            "Could not load previous content hashes for %s (harvesting all): %s",
            erddap_url, e,
        )
        return {}
