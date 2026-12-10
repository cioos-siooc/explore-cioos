import * as React from "react";
import { useTranslation } from "react-i18next";
import { BoxArrowUpRight } from "react-bootstrap-icons";

import { PopoverButton } from "../../ui/Dropdown.jsx";
import { shortLabelFor } from "./previewVariables.js";
import { usePreviewPlot } from "./PreviewPlotProvider.jsx";

const HEADING_ID = "erddapGraphLinksHeading";

// The plot handed to ERDDAP's Make A Graph, one link per panel since ERDDAP
// draws one pair of axes per graph.
export default function ErddapGraphLinks() {
  const { t } = useTranslation();
  const { erddapGraphs, variablesByName, customLabels } = usePreviewPlot();
  if (!erddapGraphs.length) return null;

  // Each panel's link is named by what sets it apart from the others.
  const varying = ["x", "y", "color"].filter(
    (key) => new Set(erddapGraphs.map((graph) => graph[key])).size > 1,
  );
  const labelFor = (graph) =>
    varying.length
      ? varying
          .map(
            (key) =>
              customLabels[graph[key]] ||
              shortLabelFor(variablesByName.get(graph[key])),
          )
          .join(" · ")
      : t("datasetPreviewErddapGraphThisPlot");
  const buttonText = t("datasetPreviewErddapGraphButton");

  return (
    <PopoverButton
      className="erddapGraphPopover"
      toggleClassName="copyLinkButton"
      menuClassName="erddapGraphMenu"
      align="end"
      tooltip={buttonText}
      aria-label={buttonText}
      title={<BoxArrowUpRight size={16} aria-hidden="true" />}
    >
      <h3 id={HEADING_ID} className="erddapGraphHeading">
        {t("datasetPreviewErddapGraphHeading")}
      </h3>
      <p className="erddapGraphHelp">
        {t(
          erddapGraphs.length > 1
            ? "datasetPreviewErddapGraphHelpPanels"
            : "datasetPreviewErddapGraphHelp",
        )}
      </p>
      <ul className="erddapGraphList" aria-labelledby={HEADING_ID}>
        {erddapGraphs.map((graph) => (
          <li key={graph.url}>
            <a
              className="erddapGraphLink"
              href={graph.url}
              target="_blank"
              rel="noreferrer"
            >
              <BoxArrowUpRight size={12} aria-hidden="true" />
              {labelFor(graph)}
            </a>
          </li>
        ))}
      </ul>
    </PopoverButton>
  );
}
