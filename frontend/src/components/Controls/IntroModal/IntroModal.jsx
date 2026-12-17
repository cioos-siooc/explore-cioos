import * as React from "react";
import { useEffect, useState } from "react";
import {
  ArrowRight,
  BarChartLine,
  Download,
  InfoCircle,
  GlobeAmericas,
  Grid3x3Gap,
  Lightbulb,
  Search,
  Water,
} from "react-bootstrap-icons";
import { Trans, useTranslation } from "react-i18next";

import { RELEASE, releaseNotesUrl } from "../../../release.js";
import CioosLogo from "../../ui/CioosLogo.jsx";
import Modal from "../../ui/Modal.jsx";
import FeedbackButton from "../FeedbackButton/FeedbackButton.jsx";
import TrackHeadIcon from "../TrajectoryDate/TrackHeadIcon.jsx";
import { useFilters } from "../../../state/filters/FilterProvider.jsx";
import { useMapState } from "../../../state/map/MapStateProvider.jsx";
import { useSelection } from "../../../state/selection/SelectionProvider.jsx";
import useMediaQuery, {
  REDUCED_MOTION_QUERY,
} from "../../../state/ui/useMediaQuery.js";
import { useUI } from "../../../state/ui/UIProvider.jsx";
import { TIPS, useTips } from "../../../state/tips/TipsProvider.jsx";
import { Notice } from "../../AppShell/NoticeToast.jsx";
import {
  findGridded,
  findTrajectory,
  showGridded,
  showNonna,
  showTrajectory,
} from "../../../state/tips/scenes.js";
import Switch from "../../ui/Switch.jsx";
import "./styles.css";

function TrajectoryIcon({ size }) {
  return (
    <TrackHeadIcon
      size={size}
      color="currentColor"
      className="introTrackHead"
    />
  );
}

const FEATURES = [
  { key: "explore", Icon: GlobeAmericas },
  { key: "search", Icon: Search },
  { key: "download", Icon: Download },
];

// Each uses the same actions the controls do, as a user would have.
function useShowcases(close) {
  const { pointsData, setInspectDataset, selectTrajectoryFromMap } =
    useSelection();
  const { zoomToGeometry, setBathymetryVisible } = useMapState();
  const { setShowCoverageModal, setSidebarOpen } = useUI();

  const trajectory = findTrajectory(pointsData);
  const gridded = findGridded(pointsData);

  return [
    trajectory && {
      key: "trajectory",
      Icon: TrajectoryIcon,
      run: () =>
        showTrajectory(trajectory, {
          selectTrajectoryFromMap,
          setInspectDataset,
          zoomToGeometry,
        }),
    },
    gridded && {
      key: "gridded",
      Icon: Grid3x3Gap,
      // The overlay is drawn by the dataset page, which lives in the sidebar.
      run: () => {
        setSidebarOpen(true);
        showGridded(gridded, { setInspectDataset, zoomToGeometry });
      },
    },
    {
      key: "nonna",
      Icon: Water,
      run: () => showNonna({ setBathymetryVisible, zoomToGeometry }),
    },
    {
      key: "coverage",
      Icon: BarChartLine,
      run: () => setShowCoverageModal(true),
    },
  ]
    .filter(Boolean)
    .map((showcase) => ({
      ...showcase,
      run: () => {
        close();
        showcase.run();
      },
    }));
}

const COUNT_UP_MS = 900;

// Lands on `target` at once when motion is reduced.
function useCountUp(target) {
  const reduced = useMediaQuery(REDUCED_MOTION_QUERY);
  const [value, setValue] = useState(0);
  useEffect(() => {
    if (!target || reduced) return undefined;
    let frame;
    const start = performance.now();
    const step = (now) => {
      const progress = Math.min((now - start) / COUNT_UP_MS, 1);
      setValue(Math.round(target * (1 - (1 - progress) ** 3)));
      if (progress < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target, reduced]);
  return reduced ? target : value;
}

function Stat({ value, label, language }) {
  const shown = useCountUp(value);
  if (!value) return null;
  return (
    <li className="introStat">
      <span className="introStatValue">{shown.toLocaleString(language)}</span>
      <span className="introStatLabel">{label}</span>
    </li>
  );
}

export default function IntroModal({ showModal, setShowModal, notices = [] }) {
  const { t, i18n } = useTranslation();
  const { setShowSelectionHelpModal, setShowPrivacyModal } = useUI();
  const { tipsEnabled, setTipsEnabled, startTour } = useTips();
  const { totalNumberOfDatasets, orgsSelected } = useFilters();
  const close = () => setShowModal(false);
  const showcases = useShowcases(close);

  return (
    <Modal
      show={showModal}
      size="xl"
      centered
      aria-label={t("CIOOSDataExplorer")}
      onHide={close}
      scrollable
      className="introModal"
      sheet
      fullscreen="lg-down"
    >
      <Modal.Header closeButton>
        <a
          className="introBrand"
          href={
            i18n.language === "fr" ? "https://siooc.ca/" : "https://cioos.ca/"
          }
          target="_blank"
          rel="noreferrer"
          title={t("CIOOSLogoButtonTitle")}
        >
          <CioosLogo />
        </a>
        <Modal.Title className="introTitle">
          <span className="introTitleName">{t("dataExplorer")}</span>
          <span className="tagLine">{t("CIOOSQuote")}</span>
        </Modal.Title>
        <p className="introReopen">
          <Trans
            i18nKey="introReopenText"
            components={{
              icon: (
                <InfoCircle
                  className="introGlyph"
                  size={14}
                  role="img"
                  aria-label={t("dockIntroButtonTitle")}
                />
              ),
            }}
          />
        </p>
      </Modal.Header>
      <Modal.Body>
        {notices.length > 0 && (
          <ul className="introNotices">
            {notices.map((notice) => (
              <li key={notice.id}>
                <Notice notice={notice} />
              </li>
            ))}
          </ul>
        )}
        <section className="introHero">
          <svg
            className="introHeroWaves"
            viewBox="0 0 1200 120"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <path d="M0 60 C200 20 400 100 600 60 S1000 20 1200 60 V120 H0Z" />
            <path d="M0 80 C200 40 400 120 600 80 S1000 40 1200 80 V120 H0Z" />
          </svg>
          <div className="introHeroCopy">
            <h2 className="introHeroTitle">{t("introHeroTitle")}</h2>
            <p className="introHeroText">{t("introHeroText")}</p>
            <div className="introHeroActions">
              <button type="button" className="introCta" onClick={close}>
                {t("introHeroCta")}
              </button>
              <button
                type="button"
                className="introCta introCtaSecondary"
                onClick={() => {
                  close();
                  startTour(TIPS[0]);
                }}
              >
                {t("introTourCta")}
              </button>
            </div>
          </div>
          <ul className="introStats" aria-label={t("introStatsLabel")}>
            <Stat
              value={totalNumberOfDatasets}
              label={t("introStatDatasets")}
              language={i18n.language}
            />
            <Stat
              value={orgsSelected?.length}
              label={t("introStatOrganizations")}
              language={i18n.language}
            />
          </ul>
        </section>

        <ol className="introFeatures">
          {FEATURES.map(({ key, Icon }, index) => (
            <li
              key={key}
              className="introFeature"
              style={{ "--intro-feature-index": index }}
            >
              <span className="introFeatureIcon" aria-hidden="true">
                <Icon size={22} />
              </span>
              <h3>{t(`introFeature_${key}_title`)}</h3>
              <p>
                <span className="introFeatureBody">
                  {t(`introFeature_${key}_body`)}
                </span>
                {key === "download" && (
                  <>
                    {" "}
                    <button
                      type="button"
                      className="introLink"
                      onClick={() => setShowSelectionHelpModal(true)}
                    >
                      {t("introFeature_download_help")}
                    </button>
                  </>
                )}
              </p>
            </li>
          ))}
        </ol>

        <h2 className="introHeading">{t("introShowcasesHeading")}</h2>
        <ul className="introShowcases">
          {showcases.map(({ key, Icon, run }) => (
            <li key={key}>
              <button type="button" className="introShowcase" onClick={run}>
                <span className="introShowcaseIcon" aria-hidden="true">
                  <Icon size={20} />
                </span>
                <span className="introShowcaseText">
                  <span className="introShowcaseTitle">
                    {t(`introShowcase_${key}_title`)}
                  </span>
                  <span className="introShowcaseBody">
                    {t(`introShowcase_${key}_body`)}
                  </span>
                </span>
                <ArrowRight
                  className="introShowcaseArrow"
                  size={14}
                  aria-hidden="true"
                />
              </button>
            </li>
          ))}
        </ul>

        <footer className="introFooter">
          <div className="introFooterCards">
            <Switch
              className="introFooterCard"
              data-testid="intro-tips"
              aria-labelledby="introTipsHeading"
              aria-describedby="introTipsText"
              checked={tipsEnabled}
              onChange={setTipsEnabled}
            >
              <Lightbulb size={20} aria-hidden="true" />
              <span className="introFooterText">
                <span id="introTipsHeading" className="introFooterHeading">
                  {t("introTipsHeading")}
                </span>
                <span id="introTipsText">
                  <Trans
                    i18nKey="introTipsText"
                    components={{
                      icon: (
                        <Lightbulb
                          className="introGlyph"
                          size={14}
                          role="img"
                          aria-label={t("tipCardOpen")}
                        />
                      ),
                    }}
                  />
                </span>
              </span>
            </Switch>
            <FeedbackButton
              className="introFooterCard"
              size={20}
              label={
                <>
                  <span className="introFooterText">
                    <span className="introFooterHeading">
                      {t("introFeedbackHeading")}
                    </span>
                    <span>{t("tipInfoFeedback")}</span>
                  </span>
                  <ArrowRight
                    className="introShowcaseArrow"
                    size={14}
                    aria-hidden="true"
                  />
                </>
              }
            />
          </div>
          <p className="introSources">
            {t("introSources")}{" "}
            <button
              type="button"
              className="introLink"
              onClick={() => setShowPrivacyModal(true)}
            >
              {t("privacyLinkText")}
            </button>
          </p>
          <p className="introSources">
            {RELEASE && <>{t("introVersion", { version: RELEASE })} · </>}
            <a
              className="introLink"
              href={releaseNotesUrl(RELEASE)}
              target="_blank"
              rel="noreferrer"
            >
              {t("introReleaseNotes")}
            </a>
          </p>
        </footer>
      </Modal.Body>
    </Modal>
  );
}
