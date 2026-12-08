#!/usr/bin/env python


import logging
import re
from urllib.parse import urlencode

import diskcache as dc
import pandas as pd
import requests
from prefect import task
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

from cde_harvester.core.observability import run_logger
from cde_harvester.core.record_metadata import from_ckan
from cde_harvester.sources.erddap.client import ERDDAP_FORMER_URLS
from cde_harvester.user_agent import USER_AGENT

CKAN_API_URL = "https://catalogue.cioos.ca/api/3"

# CKAN's Cloudflare/Caddy returns these intermittently.
_RETRY_STATUSES = (408, 429, 500, 502, 503, 504, 520, 522, 524)


def _build_ckan_session() -> requests.Session:
    session = requests.Session()
    session.headers["User-Agent"] = USER_AGENT
    retry = Retry(
        total=4,
        backoff_factor=1.0,         # waits 0s, 2s, 4s, 8s between attempts
        status_forcelist=_RETRY_STATUSES,
        allowed_methods=frozenset(["GET"]),
        raise_on_status=False,      # let raise_for_status() give a clean error
        respect_retry_after_header=True,
    )
    adapter = HTTPAdapter(max_retries=retry)
    session.mount("https://", adapter)
    session.mount("http://", adapter)
    return session


def _ckan_get_result(session, url):
    resp = session.get(url, timeout=120)
    resp.raise_for_status()
    try:
        payload = resp.json()
    except requests.exceptions.JSONDecodeError as e:
        snippet = resp.text[:200].replace("\n", " ").strip()
        raise RuntimeError(
            f"CKAN returned a non-JSON body (HTTP {resp.status_code}) for {url}: {snippet!r}"
        ) from e
    return payload["result"]


def split_erddap_url(url):
    """Also handles a language segment, e.g.
    https://cnodc-cndoc.azure.cloud-nuage.dfo-mpo.gc.ca/erddap/fr/tabledap/cnodc_msc50_pacific.html
    """

    pattern = re.compile(r"/erddap/(?:[a-z]{2}/)?(?:tabledap|griddap)/")
    match = pattern.search(url)
    if match:
        erddap_host, f = re.split(pattern, url, maxsplit=1)
    else:
        error_message = f"Invalid URL format: {url}"
        raise ValueError(error_message)

    # ERDDAP datasetIDs have no dots, so this drops any extension, query or fragment.
    dataset_id = re.match(r"[^/?#.]*", f).group()
    if not dataset_id:
        raise ValueError(f"Invalid URL format: {url}")
    return (erddap_host, dataset_id)


def _bare_url(url):
    return re.sub(r"^https?://", "", url.strip().lower()).rstrip("/")


# CKAN records keep linking a moved server's former URL.
_CURRENT_BY_FORMER = {_bare_url(f): _bare_url(c) for c, f in ERDDAP_FORMER_URLS.items()}


def erddap_join_key(url):
    """Scheme/case-insensitive key so http/https variants of one server still join."""
    key = _bare_url(url)
    return _CURRENT_BY_FORMER.get(key, key)


def ckan_ids_by_dataset(df_ckan, erddap_url):
    """{dataset_id: ckan_id} for one server; None when the catalogue is unknown.

    An empty catalogue counts as unknown: trusting it would re-harvest every
    linked dataset.
    """
    if df_ckan is None or df_ckan.empty:
        return None
    rows = df_ckan[df_ckan["erddap_url"].map(erddap_join_key) == erddap_join_key(erddap_url)]
    return dict(zip(rows["dataset_id"], rows["ckan_id"], strict=True))


def unescape_ascii_list(values):
    return [unescape_ascii(x) for x in values]


def unescape_ascii(x):
    try:
        return bytes(x, "ascii").decode("unicode-escape")
    except Exception:
        return x


def remove_newlines(s):
    s = s.replace("\r", "")
    s = s.replace("\n", "")
    s = s.replace("\\n", "")
    s = s.replace("\\r", "")
    return s


# Owners' CKAN titles are French; these names match the cited organizations.
CKAN_OWNER_NAMES = {
    "slgo": "St. Lawrence Global Observatory (SLGO)",
    "cioos-pacific": "CIOOS Pacific",
    "cioos-atlantic": "CIOOS Atlantic",
    "amundsen-science": "Amundsen Science",
    "datastream": "DataStream",
    "fisheries-and-oceans-canada": "Fisheries and Oceans Canada",
}


def ckan_organizations(record):
    organizations = [
        unescape_ascii(contact.get("organisation-name"))
        for contact in record.get("cited-responsible-party", [])
    ]
    return list(filter(None, set(organizations)))


def ckan_owner(record):
    owner = record.get("organization") or {}
    return CKAN_OWNER_NAMES.get(owner.get("name")) or owner.get("title") or None


# Institutes that publish into a portal through their own metadata pipeline.
# The national harvest rewrites a record's owner to the portal but keeps
# xml_location_url, the source ISO file. Names are as records cite them.
CKAN_INSTITUTES = [
    (
        "Hakai Institute",
        "CIOOS Pacific",
        re.compile(r"https?://metadata-generator-proxy\.server\.hakai\.app/metadata/hakai/"),
    ),
    ("Ocean Networks Canada Society", "CIOOS Pacific", re.compile(r"https?://[^/]*oceannetworks\.ca/")),
]


def ckan_sources(record):
    """The portal's institute that published the record, or else the portal
    itself plus any of its institutes the record cites (e.g. a Hakai record
    entered through the CIOOS Pacific metadata form)."""
    owner = ckan_owner(record)
    if not owner:
        return []
    institutes = [(name, pattern) for name, portal, pattern in CKAN_INSTITUTES if portal == owner]
    url = record.get("xml_location_url") or ""
    for name, pattern in institutes:
        if pattern.match(url):
            return [name]
    cited = set(ckan_organizations(record))
    return [owner] + [name for name, _ in institutes if name in cited]


@task(task_run_name="fetch-ckan-metadata")
def get_ckan_records(dataset_ids, limit=None, cache=False):
    """Fetch the full CKAN record for each harvested dataset ID.

    Returns None when CKAN is unreachable: an enrichment outage must not fail
    the harvest (the merge falls back to the stored metadata).
    """
    try:
        records = list_ckan_records(cache)
    except (requests.RequestException, RuntimeError, KeyError) as e:
        run_logger(logging.getLogger(__name__)).warning(f"CKAN unavailable, falling back to stored CKAN metadata: {e}")
        return None

    if limit:
        records = records[0:limit]
    out = []
    for record_full in records:
        # A record can list several datasets; keep every ERDDAP resource.
        links = []
        for resource in record_full["resources"]:
            url = resource["url"]
            try:
                (erddap_host, dataset_id) = split_erddap_url(url)
            except ValueError:
                continue
            if dataset_ids and dataset_id not in dataset_ids:
                continue
            links.append((erddap_host, dataset_id, "?" in url))
        if not links:
            continue

        title_translated = record_full.get("title_translated") or {}
        notes_translated = record_full.get("notes_translated")  # noqa: F841

        ckan_record_text = {
            "title": title_translated.get("en"),
            "title_fr": title_translated.get("fr"),
        }

        for k, v in ckan_record_text.items():
            if v:
                ckan_record_text[k] = remove_newlines(unescape_ascii(v))

        organizations = ckan_organizations(record_full)
        metadata = from_ckan(record_full)

        for erddap_host, dataset_id, is_subset in links:
            out.append(
                [
                    erddap_host + "/erddap",
                    dataset_id,
                    record_full["id"],
                    organizations,
                    ckan_record_text,
                    is_subset,
                    metadata,
                    ckan_owner(record_full),
                    ckan_sources(record_full),
                ],
            )

    line = {
        "erddap_url": [x[0].strip("/") for x in out],
        "dataset_id": [x[1] for x in out],
        "ckan_id": [x[2] for x in out],
        "ckan_organizations": [x[3] for x in out],
        "ckan_title": [x[4]["title"] for x in out],
        "title_fr": [x[4]["title_fr"] for x in out],
        "is_subset": [x[5] for x in out],
        "ckan_metadata": [x[6] for x in out],
        "ckan_owner": [x[7] for x in out],
        "ckan_sources": [x[8] for x in out],
    }

    df = pd.DataFrame(line)

    if not df.empty:
        # When several records cite one dataset, prefer one linking the whole
        # dataset over a per-cruise record linking a query-string subset of it.
        df = (
            df.sort_values("is_subset", kind="stable")
            .drop_duplicates(subset=["erddap_url", "dataset_id"])
            .sort_index()
        )
    return df.drop(columns="is_subset")


def list_ckan_records(cache_requests, query="res_url:*erddap*"):
    logger = run_logger(logging.getLogger(__name__))
    logger.info(f"cache_requests: {cache_requests}")
    row_page_limit = 1000
    row_start = 0
    records_remaining = 1
    records_total = []
    session = _build_ckan_session()
    while records_remaining:
        # Search the indexed resource URLs: free-text "erddap" misses records
        # (most of OGSL's) that only mention ERDDAP in a resource link.
        erddap_datasets_query = (
            CKAN_API_URL
            + "/action/package_search?"
            + urlencode({"rows": row_page_limit, "start": row_start, "q": query})
        )
        logger.info(erddap_datasets_query)
        logger.info(f"erddap_dataset_query:\n{erddap_datasets_query}")
        if cache_requests:
            logger.info("checking for ckan cache")
            cache = dc.Cache(
                "ckan_harvester_cache",
                eviction_policy="none",
                size_limit=10000000000,
                cull_limit=0,
            )
            logger.info("Cache stats:")
            logger.info(f"eviction_policy: {cache.eviction_policy}")
            logger.info(f"count: {cache.count}")
            logger.info(f"volume: {cache.volume()}")
            logger.info(f"size_limit {cache.size_limit}")
            if erddap_datasets_query in cache:
                logger.info("Cached CKAN records found")
                result = cache[erddap_datasets_query]

            else:
                result = _ckan_get_result(session, erddap_datasets_query)
                cache[erddap_datasets_query] = result
                logger.info("Cached CKAN records")
        else:
            result = _ckan_get_result(session, erddap_datasets_query)

        count_total = result["count"]
        records_total += result["results"]
        count_page = len(records_total)
        records_remaining = count_total - count_page
        row_start += row_page_limit

    print("Found", len(records_total), " CKAN records")

    return records_total
