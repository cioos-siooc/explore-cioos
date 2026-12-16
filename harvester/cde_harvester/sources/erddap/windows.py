import logging
import re
from contextlib import contextmanager
from urllib.parse import quote

import diskcache
import pandas as pd

from cde_harvester.core.errors import ResponseTooLargeError

logger = logging.getLogger(__name__)


@contextmanager
def summary_store():
    try:
        store = diskcache.Cache("harvester_cache/summaries", size_limit=10_000_000_000)
    except Exception:
        logger.warning("Cannot open ERDDAP summary cache", exc_info=True)
        yield None
        return
    with store:
        yield store


class Summaries:
    def __init__(self, store, dataset, version, period, incremental):
        self.inventory = None
        self.incremental = incremental
        self.start, self.end = _dates(dataset)
        self.bounded = self.start < self.end <= pd.Timestamp.now(tz="UTC")
        self.store = store if self.bounded or dataset.cdm_data_type == "Profile" else None
        self.namespace = (
            version, period, dataset.erddap_url, dataset.id, dataset.cdm_data_type,
            self.start, tuple(dataset.variables_list),
        )
        self.fingerprint = dataset.content_hash

    def entry(self, query):
        if self.incremental and self.store is not None:
            try:
                entry = self.store.get((self.namespace, query))
                if entry:
                    end, fingerprint, result = entry
                    if not self.bounded and self.inventory is not None:
                        return end, result, fingerprint != self.fingerprint
                    if end <= self.end:
                        return end, result, end == self.end and fingerprint != self.fingerprint
            except Exception:
                logger.warning("Cannot read ERDDAP summary", exc_info=True)
        return None, None, False

    def write(self, query, result):
        if self.store is not None:
            try:
                self.store.set(
                    (self.namespace, query), (self.end, self.fingerprint, result),
                    expire=30 * 86400,
                )
            except Exception:
                logger.warning("Cannot save ERDDAP summary", exc_info=True)

    def constraint(self, since):
        if self.store is None or not self.bounded:
            return ""
        lower = f"&time>{since.isoformat().replace('+00:00', 'Z')}" if since is not None else ""
        return lower + f"&time<={self.end.isoformat().replace('+00:00', 'Z')}"


def _dates(dataset):
    attrs = getattr(dataset, "globals", {})
    return tuple(
        pd.to_datetime(
            attrs.get(f"time_coverage_{key}") or vars(dataset).get(f"listing_time_{bound}") or "",
            errors="coerce", utc=True,
        )
        for key, bound in (("start", "min"), ("end", "max"))
    )


def coverage(dataset):
    start, end = _dates(dataset)
    if pd.isna(start) or pd.isna(end) or start > end:
        return None
    return start.floor("D"), end.floor("D") + pd.Timedelta(days=1)


def time_constraint(start, end):
    return f"&time>={start:%Y-%m-%dT%H:%M:%SZ}&time<{end:%Y-%m-%dT%H:%M:%SZ}"


def feature_inventory(dataset, columns, ids):
    url = f"{','.join(columns)}&distinct()"
    if "time" in ids:
        return grouped_query(dataset, url, columns, "distinct")
    rows = _fetch_groups(dataset, url, columns, "distinct", None)
    summaries = vars(dataset).get("summaries")
    if summaries is not None and not rows.empty and not rows[ids].isna().any().any():
        summaries.inventory = rows[ids].drop_duplicates()
    return rows


def id_constraints(dataset, column, values):
    kind = dataset.df_variables.loc[column, "type"].lower()
    if kind != "string":
        if not all(re.fullmatch(r"-?\d+", value) for value in values):
            return None
        numbers = sorted(map(int, values))
        if len(numbers) == 1:
            return [f"&{column}={numbers[0]}"]
        if numbers[-1] - numbers[0] + 1 == len(numbers):
            return [f"&{column}>={numbers[0]}&{column}<={numbers[-1]}"]
        return None

    # Match the downloader's literal Java regex and encoded URL budget.
    chunks = []
    batch = []
    size = 0
    for value in values:
        if not value or any(c in '\\"[]^' or not c.isprintable() for c in value):
            return None
        literal = "".join(f"[{c}]" if c in ".$*+?(){}|&-" else c for c in value)
        encoded = quote(literal, safe="")
        if len(encoded) > 6000:
            return None
        if size + len(encoded) > 6000:
            chunks.append(batch)
            batch = []
            size = 0
        batch.append(encoded)
        size += len(encoded) + 3
    chunks.append(batch)
    if len(chunks) > 8:
        return None
    return [f"&{column}=~%22({'%7C'.join(chunk)})%22" for chunk in chunks]


def _by_id(dataset, url, keys, reduction, previous, since, fingerprint_changed):
    summaries = dataset.summaries
    inventory = summaries.inventory
    ids = list(inventory.columns)
    if not set(ids) <= set(previous.columns):
        return None

    def index(frame):
        return pd.MultiIndex.from_frame(frame[ids].astype(str))

    current = index(inventory)
    old = index(previous)
    keep = old.isin(current)
    missing = current[~current.isin(old)]
    if missing.empty and keep.all() and fingerprint_changed:
        return None

    frames = [previous.loc[keep]]
    if since < summaries.end:
        recent = _fetch_groups(dataset, url + summaries.constraint(since), keys, reduction, since)
        if not recent.empty:
            recent_ids = index(recent)
            frames.append(recent.loc[recent_ids.isin(current)])
            missing = missing[~missing.isin(recent_ids)]

    if not missing.empty:
        column = dataset.profile_id_variable if dataset.profile_id_variable in ids else ids[0]
        values = missing.get_level_values(column).unique().tolist()
        constraints = id_constraints(dataset, column, values)
        if constraints is None:
            return None
        for constraint in constraints:
            rows = _fetch_groups(dataset, url + constraint, keys, reduction, None)
            if rows.empty:
                return None
            # A cast ID can recur at several stations.
            selected = rows.loc[index(rows).isin(missing)]
            if selected.empty:
                return None
            frames.append(selected)

    if len(frames) == 1:
        return previous if keep.all() else frames[0]
    return _merge(frames, keys, reduction)


def grouped_query(dataset, url, keys, reduction):
    summaries = vars(dataset).get("summaries")
    if summaries is None:
        return _fetch_groups(dataset, url, keys, reduction, None)
    since, previous, changed = summaries.entry(url)
    if previous is not None and summaries.inventory is not None:
        rows = _by_id(dataset, url, keys, reduction, previous, since, changed)
        if rows is not None:
            if rows is not previous or since != summaries.end:
                summaries.write(url, rows)
            return rows
        since, previous = None, None
    elif changed:
        since, previous = None, None
    if since is not None and since == summaries.end:
        return previous

    # Keep the initial distinct() eligible for ERDDAP's subset table.
    constraint = "" if since is None and reduction == "distinct" else summaries.constraint(since)
    rows = _fetch_groups(dataset, url + constraint, keys, reduction, since)
    if rows.empty:
        return previous if previous is not None else rows
    if previous is not None:
        rows = _merge([previous, rows], keys, reduction)
    summaries.write(url, rows)
    return rows


def _fetch_groups(dataset, url, keys, reduction, since):
    try:
        return dataset.dataset_tabledap_query(url)
    except ResponseTooLargeError:
        bounds = coverage(dataset)
        if not bounds:
            raise
        start, end = bounds
        if since is not None:
            start = since.floor("D")
        if (end - start).days <= 1:
            raise
        width = pd.Timedelta(days=(end - start).days // 2)

    frames = []
    remaining = 16
    while start < end:
        stop = min(start + width, end)
        try:
            frame = dataset.dataset_tabledap_query(url + time_constraint(start, stop))
        except ResponseTooLargeError:
            if width.days == 1:
                raise
            width = pd.Timedelta(days=width.days // 2)
            if end - start > width * remaining:
                raise ResponseTooLargeError(
                    "Grouped query needs more than 16 time windows"
                ) from None
            continue
        if not frame.empty:
            frames.append(frame)
        remaining -= 1
        start = stop

    if not frames:
        raise ResponseTooLargeError("No rows recovered from oversized grouped query")
    return _merge(frames, keys, reduction)


def _merge(frames, keys, reduction):
    rows = pd.concat(frames, ignore_index=True)
    if reduction == "append":
        return rows
    if reduction == "distinct":
        return rows.drop_duplicates()
    if reduction == "first":
        # Consecutive windows are already in time order.
        return rows.drop_duplicates(keys)
    if reduction == "sum":
        return rows.groupby(keys, dropna=False, as_index=False).sum()
    # Restore the alternating min/max pairs expected by Dataset.get_max_min.
    value = reduction
    groups = rows.groupby(keys, dropna=False)[value]
    return pd.concat([groups.min(), groups.max()]).sort_index(kind="stable").reset_index()
