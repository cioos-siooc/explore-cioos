import * as React from "react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import isEmpty from "lodash-es/isEmpty";

import { useChanged } from "../../utilities.jsx";
import { usePersistentState } from "../usePersistentState.js";
import { MINIMIZED_PARAM } from "../selection/previewParams.js";
import { useSelection } from "../selection/SelectionProvider.jsx";
import useMediaQuery, { MOBILE_QUERY, SHORT_QUERY } from "./useMediaQuery.js";

const UIContext = createContext();

// Below this a drawn shape does not reveal the list: it would cover the shape.
const WIDE_SCREEN_QUERY = "(min-width: 1400px)";

export function useUI() {
  return useContext(UIContext);
}

// Adjust-during-render rather than an effect so the sidebar and what it is
// raised for land in the same paint; an effect showed a frame of the closed
// sidebar, which on a phone read as a dropped tap.
function useRevealSidebar(value, isPresent, setSidebarOpen) {
  if (useChanged(value) && isPresent(value)) setSidebarOpen(true);
}

export default function UIProvider({ children }) {
  const { polygon, selectedTrajectory, inspectDataset, pointsToReview } =
    useSelection();

  const wideScreen = useMediaQuery(WIDE_SCREEN_QUERY);
  const isMobile = useMediaQuery(MOBILE_QUERY);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [showFiltersModal, setShowFiltersModal] = useState(false);
  const [showDownloadModal, setShowDownloadModal] = useState(false);
  const [showCoverageModal, setShowCoverageModal] = useState(
    () =>
      new URL(window.location.href).searchParams.get("timeCoverage") === "1",
  );
  // Seeded from ?coverageAxis= so a link keeps it.
  const [coverageAxis, setCoverageAxis] = useState(() =>
    new URL(window.location.href).searchParams.get("coverageAxis") ===
    "seasonal"
      ? "seasonal"
      : "timeline",
  );
  const [taxonomyView, setTaxonomyView] = useState(() =>
    new URL(window.location.href).searchParams.get("taxonomy") === "tree"
      ? "tree"
      : "sunburst",
  );
  const [showSelectionHelpModal, setShowSelectionHelpModal] = useState(false);
  const [openFilter, setOpenFilter] = useState();
  const [quickFiltersCollapsed, setQuickFiltersCollapsed] = useState(false);
  // Persisted only on close, so a reload before dismissing still shows it.
  const [introSeen, setIntroSeen] = usePersistentState("introSeen", false);
  const [showIntroModal, setShowIntroModal] = useState(!introSeen);
  useEffect(() => {
    if (!showIntroModal) setIntroSeen(true);
  }, [showIntroModal, setIntroSeen]);
  const [showPrivacyModal, setShowPrivacyModal] = useState(false);
  // The datasets list's density, which the "what's here" card follows. Unset
  // until the viewer picks one, so it follows the window height.
  const shortScreen = useMediaQuery(SHORT_QUERY);
  const [listDensity, setListDensity] = usePersistentState("listDensity", null);
  const compactList = listDensity ? listDensity === "compact" : shortScreen;
  // Opens on the search page rather than whichever filter was open last.
  const openFilters = useCallback(() => {
    setOpenFilter(undefined);
    setShowFiltersModal(true);
  }, []);
  // Set when opened by typing (useFilterSearchShortcut); null otherwise.
  const [filterSearchText, setFilterSearchText] = useState(null);
  const openFilterSearch = useCallback(
    (text = "") => {
      setFilterSearchText(text);
      openFilters();
    },
    [openFilters],
  );
  if (!showFiltersModal && filterSearchText !== null) setFilterSearchText(null);
  // Opened from the Datasets button, the list takes focus on its first card
  // once it has one (DatasetsTable clears this).
  const [listFocusPending, setListFocusPending] = useState(false);
  if (!sidebarOpen && listFocusPending) setListFocusPending(false);
  const openDatasetList = useCallback(() => {
    setListFocusPending(true);
    setSidebarOpen(true);
  }, []);

  // Wide screens only: narrower, the list would cover the shape just drawn.
  useRevealSidebar(
    polygon,
    (value) => wideScreen && !isEmpty(value),
    setSidebarOpen,
  );

  // Keyed on the pk: a results refresh hands the open dataset back as a new
  // object, which must not reopen a sidebar the user collapsed over it. A link
  // to a minimized page skips only the reveals of what it opened on: the page,
  // then its ?track=, which resolves a render later. A phone lands on the map
  // with the dataset card, its page one tap away.
  const [openingMinimized, setOpeningMinimized] = useState(() => {
    const params = new URL(window.location.href).searchParams;
    const minimized = params.get(MINIMIZED_PARAM) === "1";
    return { page: minimized, track: minimized && params.has("track") };
  });
  if (useChanged(inspectDataset?.pk) && inspectDataset) {
    if (openingMinimized.page) {
      setOpeningMinimized((current) => ({ ...current, page: false }));
    } else setSidebarOpen(!isMobile);
  }

  if (useChanged(selectedTrajectory) && selectedTrajectory) {
    if (openingMinimized.track) {
      setOpeningMinimized((current) => ({ ...current, track: false }));
    } else setSidebarOpen(true);
  }

  // Only a growing selection reveals the list (so the basket visibly grows on
  // a phone); unticking must not reopen a list the user put away.
  const previousDownloadCount = useRef(0);
  useEffect(() => {
    const count = isEmpty(pointsToReview) ? 0 : pointsToReview.length;
    if (count > previousDownloadCount.current) setSidebarOpen(true);
    previousDownloadCount.current = count;
  }, [pointsToReview]);

  const value = {
    compactList,
    setListDensity,
    sidebarOpen,
    setSidebarOpen,
    openDatasetList,
    listFocusPending,
    setListFocusPending,
    showFiltersModal,
    setShowFiltersModal,
    showDownloadModal,
    setShowDownloadModal,
    showCoverageModal,
    setShowCoverageModal,
    coverageAxis,
    setCoverageAxis,
    taxonomyView,
    setTaxonomyView,
    showSelectionHelpModal,
    setShowSelectionHelpModal,
    openFilter,
    setOpenFilter,
    quickFiltersCollapsed,
    setQuickFiltersCollapsed,
    showIntroModal,
    setShowIntroModal,
    showPrivacyModal,
    setShowPrivacyModal,
    filterSearchText,
    openFilters,
    openFilterSearch,
  };

  return <UIContext.Provider value={value}>{children}</UIContext.Provider>;
}
