import * as React from "react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import classNames from "classnames";
import { Turnstile } from "@marsidev/react-turnstile";
import isEmpty from "lodash-es/isEmpty";

import DownloadDetails from "../../Controls/DownloadDetails/DownloadDetails.jsx";
import Switch from "../../ui/Switch.jsx";
import { downloadRetentionDays } from "../../config.js";
import { useFilters } from "../../../state/filters/FilterProvider.jsx";
import { useSelection } from "../../../state/selection/SelectionProvider.jsx";
import { useDownload } from "../../../state/download/DownloadProvider.jsx";
import { useUI } from "../../../state/ui/UIProvider.jsx";
import "./styles.css";

/*
 * The package (CDE builds and mails it, with a size ceiling) and the download
 * script (the same package built on the user's computer, no ceiling) share
 * one selection and format. This panel only owns the email option; the rest
 * is DownloadDetails.
 */
export default function DownloadPanel() {
  const { t, i18n } = useTranslation();
  const { setShowPrivacyModal } = useUI();
  const turnstile = useRef();
  const [turnstileToken, setTurnstileToken] = useState();
  const [turnstileFailed, setTurnstileFailed] = useState(false);
  const { query, timeFilterActive, depthFilterActive } = useFilters();
  const {
    polygon,
    pointsToReview,
    pointsToDownload,
    setPointsToDownload,
    setHoveredDataset,
  } = useSelection();
  const {
    email,
    emailValid,
    rememberEmail,
    setRememberEmail,
    submissionState,
    setSubmissionState,
    submissionFeedback,
    filterDownloadByTime,
    setFilterDownloadByTime,
    filterDownloadByDepth,
    setFilterDownloadByDepth,
    filterDownloadByPolygon,
    setFilterDownloadByPolygon,
    polygonFilterActive,
    handleEmailChange,
    handleSubmission,
  } = useDownload();

  if (isEmpty(pointsToReview)) {
    return (
      <div
        className="downloadPanel downloadPanelEmpty"
        data-testid="download-panel"
      >
        {t("dockDownloadEmptyMessage")}
      </div>
    );
  }

  return (
    <div className="downloadPanel" data-testid="download-panel">
      <DownloadDetails
        pointsToReview={pointsToReview}
        setPointsToDownload={setPointsToDownload}
        setHoveredDataset={setHoveredDataset}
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
        setSubmissionState={setSubmissionState}
      >
        {/* Passed as children because the submission state lives in this
            panel's providers. */}
        <div className="downloadSubmit">
          <label className="downloadOptionTitle" htmlFor="downloadEmailInput">
            {t("downloadEmailLabelText")}
          </label>
          <div className="downloadSubmitRow">
            <input
              id="downloadEmailInput"
              disabled={submissionState === "submitted"}
              className="emailAddress"
              type="email"
              value={email}
              placeholder={t("downloadEmailPlaceholder")}
              autoComplete="email"
              onInput={(e) => handleEmailChange(e.target.value)}
            />
            <button
              className={classNames("submitRequestButton", {
                disabled:
                  !emailValid ||
                  !turnstileToken ||
                  isEmpty(pointsToDownload) ||
                  submissionState === "submitted",
              })}
              disabled={
                !emailValid ||
                !turnstileToken ||
                isEmpty(pointsToDownload) ||
                submissionState === "submitted"
              }
              onClick={() => {
                handleSubmission(turnstileToken);
                // Tokens are single-use: fetch a fresh one for the next request.
                setTurnstileToken(undefined);
                turnstile.current?.reset();
              }}
            >
              {!isEmpty(pointsToDownload) &&
              submissionFeedback &&
              submissionState !== "submitted"
                ? t("submitRequestButtonResubmitText")
                : t("submitRequestButtonSubmitText")}
            </button>
          </div>
          {/* Invisible unless Cloudflare wants the visitor to interact. */}
          <Turnstile
            ref={turnstile}
            siteKey={process.env.TURNSTILE_SITE_KEY}
            options={{
              action: "download",
              appearance: "interaction-only",
              language: i18n.language,
              size: "flexible",
            }}
            onSuccess={(token) => {
              setTurnstileToken(token);
              setTurnstileFailed(false);
            }}
            onExpire={() => setTurnstileToken(undefined)}
            onError={() => {
              setTurnstileToken(undefined);
              setTurnstileFailed(true);
            }}
          />
          {turnstileFailed && (
            <p className="submissionFeedback error" role="alert">
              {t("downloadVerificationFailedText")}
            </p>
          )}
          <Switch
            id="downloadRememberEmail"
            label={t("downloadRememberEmailLabel")}
            checked={rememberEmail}
            onChange={() => setRememberEmail(!rememberEmail)}
          />
          <p className="downloadEmailNotice">
            {t("downloadLinkLifetime", { count: downloadRetentionDays })}{" "}
            {t("downloadEmailNotice")}{" "}
            <button
              type="button"
              className="downloadEmailNoticeLink"
              onClick={() => setShowPrivacyModal(true)}
            >
              {t("privacyLinkText")}
            </button>
          </p>
          <div
            className={classNames("submissionFeedback", {
              success: submissionState === "successful",
              error: submissionState === "failed",
            })}
            role="status"
          >
            {submissionFeedback && (
              <>
                {submissionFeedback.icon}
                {submissionFeedback.text}
              </>
            )}
          </div>
        </div>
      </DownloadDetails>
    </div>
  );
}
