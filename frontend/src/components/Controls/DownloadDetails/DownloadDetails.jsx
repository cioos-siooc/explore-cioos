import * as React from "react";
import { useMemo, useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import isEmpty from "lodash-es/isEmpty";
import { ExclamationCircle } from "react-bootstrap-icons";

import DatasetsTable from "../DatasetsTable/DatasetsTable.jsx";
import DownloadFormat from "./DownloadFormat.jsx";
import DownloadLinks from "./DownloadLinks.jsx";
import FilterDownloadToggles from "./FilterDownloadToggles.jsx";

import { useActivityTask } from "../../../state/activity/ActivityProvider.jsx";
import { useDownload } from "../../../state/download/DownloadProvider.jsx";
import { useSelection } from "../../../state/selection/SelectionProvider.jsx";

import {
  applyDatasetPKs,
  createDataFilterQueryString,
  formatSize,
  useChanged,
  sumSizeEstimates,
} from "../../../utilities.jsx";
import {
  defaultEndDate,
  defaultEndDepth,
  defaultStartDate,
  defaultStartDepth,
} from "../../config.js";
import { server } from "../../../config.js";
import reportError from "../../../state/reportError.js";
import "./styles.css";

// Note: datasets and points are interchangeable terminology here.
export default function DownloadDetails({
  pointsToReview,
  setPointsToDownload,
  setHoveredDataset,
  polygon,
  query,
  timeFilterActive,
  filterDownloadByTime,
  setFilterDownloadByTime,
  depthFilterActive,
  filterDownloadByDepth,
  setFilterDownloadByDepth,
  polygonFilterActive,
  filterDownloadByPolygon,
  setFilterDownloadByPolygon,
  setSubmissionState,
  children,
}) {
  const { t, i18n } = useTranslation();
  const { areaPlace } = useSelection();
  const { downloadQuery } = useDownload();
  const [pointsData, setPointsData] = useState(
    pointsToReview
      // Griddap is metadata-only and must never reach the estimate/queue flow.
      .filter((ptr) => ptr.cdm_data_type !== "Grid")
      .map((ptr) => {
        return { ...ptr, downloadDisabled: false };
      }),
  );
  // Pruned rather than re-seeded, so the rows left keep their estimates and
  // batch ticks.
  const reviewPks = pointsToReview.map((ptr) => ptr.pk).join(",");
  if (useChanged(reviewPks)) {
    const livePks = new Set(pointsToReview.map((ptr) => ptr.pk));
    setPointsData(pointsData.filter((point) => livePks.has(point.pk)));
  }
  const [dataTotal, setDataTotal] = useState(0);
  const [downloadSizeEstimates, setDownloadSizeEstimates] = useState();
  // Failed is a third state: no sizes, but no spinner either.
  const [estimatesLoading, setEstimatesLoading] = useState(true);
  useActivityTask("activityEstimatesText", estimatesLoading);

  // The three effects below are a pipeline (fetch estimates -> merge into
  // pointsData -> totals + basket) whose dependency arrays are deliberately
  // short: listing `pointsData` would feed the pipeline its own output, and
  // listing `downloadSizeEstimates` in the third would run it on pre-merge rows.
  useEffect(() => {
    let cancelled = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setEstimatesLoading(true);
    setDownloadSizeEstimates();

    const datasetPKs = pointsData.map((ds) => ds.pk);
    // A Datasets filter already writes datasetPKs; applyDatasetPKs replaces it,
    // because a repeated key reaches the API as an array and 500s.
    const estimateUrl = (filterQuery) =>
      `${server}/downloadEstimate?${applyDatasetPKs(filterQuery, datasetPKs)}`;
    const unfilteredUrl = estimateUrl("");
    const isFiltered =
      filterDownloadByPolygon || filterDownloadByTime || filterDownloadByDepth;
    let filteredUrl = unfilteredUrl;
    if (isFiltered) {
      let filterQuery = "";
      if (query) {
        const tempQuery = { ...query };
        if (!filterDownloadByTime) {
          tempQuery.startDate = defaultStartDate;
          tempQuery.endDate = defaultEndDate;
        }
        if (!filterDownloadByDepth) {
          tempQuery.startDepth = defaultStartDepth;
          tempQuery.endDepth = defaultEndDepth;
        }
        filterQuery = createDataFilterQueryString(tempQuery);
      }
      filteredUrl = estimateUrl(filterQuery);
      if (polygon && filterDownloadByPolygon) {
        filteredUrl += `&polygon=${JSON.stringify(polygon)}`;
      }
    }

    const fetchEstimates = (url) =>
      fetch(url).then((response) => {
        if (!response.ok) {
          throw new Error(`downloadEstimate failed: ${response.status}`);
        }
        return response.json();
      });

    Promise.all([
      fetchEstimates(unfilteredUrl),
      isFiltered ? fetchEstimates(filteredUrl) : undefined,
    ])
      .then(([unfiltered, filtered]) => {
        if (cancelled) return;
        const unfilteredSizeByPk = new Map(
          unfiltered.map((e) => [e.pk, e.size]),
        );
        setDownloadSizeEstimates(
          (filtered || unfiltered).map((e) => ({
            ...e,
            unfilteredSize: unfilteredSizeByPk.get(e.pk) ?? e.size,
          })),
        );
      })
      .catch((error) => {
        reportError("download size estimate failed", error);
      })
      .finally(() => {
        if (!cancelled) setEstimatesLoading(false);
      });

    setSubmissionState();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    query,
    polygon,
    filterDownloadByTime,
    filterDownloadByDepth,
    filterDownloadByPolygon,
    setSubmissionState,
  ]);

  useEffect(() => {
    if (downloadSizeEstimates) {
      const estimateByPk = new Map(
        downloadSizeEstimates.map((dse) => [dse.pk, dse]),
      );
      const tempData = pointsData.map((ds) => {
        // A dataset the estimate response didn't cover stays listed, just
        // without a size.
        const tempDS = estimateByPk.get(ds.pk) || {
          size: null,
          unfilteredSize: null,
        };
        const estimates = {
          filteredSize: tempDS.size,
          unfilteredSize: tempDS.unfilteredSize,
        };
        return {
          ...ds,
          selected: estimates.filteredSize < 1000000000,
          sizeEstimate: estimates,
          internalDownload: estimates.filteredSize < 1000000000,
          downloadDisabled: estimates.filteredSize > 1000000000,
        };
      });
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPointsData(tempData);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [downloadSizeEstimates]);

  useEffect(() => {
    if (!isEmpty(pointsData)) {
      setPointsToDownload(
        pointsData.filter((point) => point.selected && !point.downloadDisabled),
      );
      if (downloadSizeEstimates) {
        const filtered = sumSizeEstimates(
          pointsData
            .filter((point) => point.selected)
            .map((point) => point.sizeEstimate.filteredSize),
        );
        const unfiltered = sumSizeEstimates(
          pointsData.map((point) => point.sizeEstimate.unfilteredSize),
        );
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setDataTotal({
          filteredSize: filtered.size,
          unfilteredSize: unfiltered.size,
          filteredPartial: filtered.partial,
          unfilteredPartial: unfiltered.partial,
        });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pointsData, setPointsToDownload]);

  function handleSelectDataset(point) {
    const dataset = pointsData.filter((p) => p.pk === point.pk)[0];
    if (!point.downloadDisabled) {
      dataset.selected = !point.selected;
    }
    const result = pointsData.map((p) => {
      if (p.pk === point.pk) {
        return dataset;
      } else {
        return p;
      }
    });
    setPointsData(result);
  }

  const selectedCount = pointsData.filter((point) => point.selected).length;
  const selectableCount = pointsData.filter(
    (point) => !point.downloadDisabled,
  ).length;
  const overLimitCount = pointsData.length - selectableCount;
  const allSelectableSelected =
    selectableCount > 0 && selectedCount === selectableCount;

  function handleSelectAllDatasets() {
    setPointsData(
      pointsData.map((p) => ({
        ...p,
        selected: !p.downloadDisabled && !allSelectableSelected,
      })),
    );
  }

  // Rows stay unticked when the estimate failed: the queue needs a size.
  const estimatesFailed = !estimatesLoading && !downloadSizeEstimates;
  const showSize = estimatesLoading || estimatesFailed || selectedCount > 0;
  // The estimates reach the rows an effect later; until then nothing is ticked.
  const rowsSized =
    Boolean(downloadSizeEstimates) &&
    pointsData.every((point) => point.sizeEstimate);
  const blockedReason =
    (estimatesFailed || rowsSized) &&
    selectedCount === 0 &&
    (estimatesFailed
      ? t("downloadBlockedNoEstimate")
      : selectableCount === 0
        ? t("downloadBlockedAllOverLimit", { count: overLimitCount })
        : t("downloadBlockedNoneSelected"));
  // Includes datasets the 1 GB ceiling deselected: the queue refuses them, and
  // the source queries have no ceiling. `!== false` because `selected` is unset until
  // the estimates land.
  const linkableDatasets = useMemo(
    () =>
      pointsData.filter(
        (point) => point.selected !== false || point.downloadDisabled,
      ),
    [pointsData],
  );
  const obisCount = pointsData.filter(
    (point) => point.source_type === "obis",
  ).length;

  const polygonFiltered = Boolean(polygon?.length && filterDownloadByPolygon);
  // Built by the API, which agents read too, so the panel and
  // /download/links.csv can't disagree.
  const linksUrl = `${server}/download/links?${downloadQuery(
    pointsData.map((point) => point.pk),
  )}`;
  const [linkByPk, setLinkByPk] = useState(new Map());
  useEffect(() => {
    let cancelled = false;
    fetch(linksUrl)
      .then((response) => {
        if (!response.ok) {
          throw new Error(`download links failed: ${response.status}`);
        }
        return response.json();
      })
      .then((list) => {
        if (!cancelled) setLinkByPk(new Map(list.map((l) => [l.pk, l])));
      })
      .catch((error) => reportError("download links failed", error));
    return () => {
      cancelled = true;
    };
  }, [linksUrl]);
  const links = useMemo(
    () =>
      linkableDatasets.map((point) => linkByPk.get(point.pk)).filter(Boolean),
    [linkableDatasets, linkByPk],
  );

  // Restates where and when the files are cut to, so the order can be checked
  // against what was meant before it is sent.
  const summaryLimits = [
    polygonFiltered &&
      t("downloadSummaryPlace", {
        place: areaPlace?.name ?? t("downloadSummaryAreaUnnamed"),
      }),
    timeFilterActive &&
      filterDownloadByTime &&
      t("downloadSummaryDates", { start: query.startDate, end: query.endDate }),
  ].filter(Boolean);

  const sizeFiltered =
    dataTotal.filteredSize !== dataTotal.unfilteredSize &&
    Number.isFinite(dataTotal.unfilteredSize);

  return (
    <div className="container downloadDetails">
      <p className="downloadSummary" data-testid="download-summary">
        <strong>
          {estimatesLoading || selectedCount === pointsData.length
            ? t("downloadSummaryDatasets", { count: pointsData.length })
            : t("downloadSummaryDatasetsOf", {
                count: selectedCount,
                total: pointsData.length,
              })}
        </strong>
        {!estimatesLoading && overLimitCount > 0 && (
          <span className="downloadSummaryOverLimit">
            {" "}
            {t("downloadSummaryOverLimit", { count: overLimitCount })}
          </span>
        )}
        {showSize && <span aria-hidden="true">{" · "}</span>}
        {estimatesLoading ? (
          <span className="downloadSummaryMuted">
            {t("downloadSummaryEstimating")}
          </span>
        ) : !showSize ? null : Number.isFinite(dataTotal.filteredSize) ? (
          <>
            <strong
              title={
                dataTotal.filteredPartial || dataTotal.unfilteredPartial
                  ? t("downloadSizePartialTitle")
                  : undefined
              }
            >
              {t("downloadSummarySize", {
                size: `${formatSize(dataTotal.filteredSize, i18n.language)}${dataTotal.filteredPartial ? "+" : ""}`,
              })}
            </strong>
            {sizeFiltered && (
              <span className="downloadSummaryMuted">
                {" "}
                {t("downloadSummarySizeFull", {
                  size: `${formatSize(dataTotal.unfilteredSize, i18n.language)}${dataTotal.unfilteredPartial ? "+" : ""}`,
                })}
              </span>
            )}
          </>
        ) : (
          <span className="downloadSummaryMuted">
            {t("downloadSizeUnavailableTitle")}
          </span>
        )}
        {summaryLimits.map((limit) => (
          <React.Fragment key={limit}>
            <span aria-hidden="true">{" · "}</span>
            {limit}
          </React.Fragment>
        ))}
      </p>
      <div className="downloadBandRow">
        <FilterDownloadToggles
          query={query}
          polygon={polygon}
          timeFilterActive={timeFilterActive}
          filterDownloadByTime={filterDownloadByTime}
          setFilterDownloadByTime={setFilterDownloadByTime}
          depthFilterActive={depthFilterActive}
          filterDownloadByDepth={filterDownloadByDepth}
          setFilterDownloadByDepth={setFilterDownloadByDepth}
          polygonFilterActive={polygonFilterActive}
          filterDownloadByPolygon={filterDownloadByPolygon}
          setFilterDownloadByPolygon={setFilterDownloadByPolygon}
        />
      </div>
      <div className="downloadBandRow">
        <DownloadFormat
          erddapCount={pointsData.length - obisCount}
          obisCount={obisCount}
          polygonFiltered={polygonFiltered}
        />
      </div>

      <div className="row downloadDataRow">
        <div className="col">
          <DatasetsTable
            isDownloadModal
            handleSelectAllDatasets={handleSelectAllDatasets}
            handleSelectDataset={handleSelectDataset}
            selectAll={allSelectableSelected}
            selectAllMixed={selectedCount > 0 && !allSelectableSelected}
            selectAllDisabled={!estimatesLoading && selectableCount === 0}
            datasets={pointsData}
            setHoveredDataset={setHoveredDataset}
            downloadSizeEstimates={downloadSizeEstimates}
            estimatesLoading={estimatesLoading}
            downloadLinkByPk={linkByPk}
          />
        </div>
      </div>

      <div className="downloadFooter">
        {blockedReason && (
          <p className="downloadBlockedReason" data-testid="download-blocked">
            <ExclamationCircle size={14} aria-hidden="true" />
            {blockedReason}
          </p>
        )}
        {children}
        <DownloadLinks
          count={linkableDatasets.length}
          links={links}
          polygonFiltered={polygonFiltered}
        />
      </div>
    </div>
  );
}
