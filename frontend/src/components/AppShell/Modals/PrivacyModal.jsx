import * as React from "react";
import { Trans, useTranslation } from "react-i18next";
import {
  BarChartLine,
  Bug,
  Envelope,
  GeoAlt,
  Laptop,
  Map,
  PersonCheck,
  Robot,
  ShieldLock,
} from "react-bootstrap-icons";

import HelpModal from "../../ui/HelpModal.jsx";
import { useUI } from "../../../state/ui/UIProvider.jsx";

// Required under Quebec's Law 25 and EU ePrivacy. Keep in step with
// usePersistentState, sentry.js, index.html, regionSearch.js, DownloadPanel's
// Turnstile widget and the
// scheduler's email retention.
const SECTIONS = [
  { key: "device", Icon: Laptop },
  { key: "email", Icon: Envelope },
  { key: "verification", Icon: Robot },
  { key: "errors", Icon: Bug },
  { key: "analytics", Icon: BarChartLine },
  { key: "map", Icon: Map },
  { key: "regions", Icon: GeoAlt },
  { key: "rights", Icon: PersonCheck },
];

// The CIOOS privacy guidelines promise a link to each third party's policy.
// eslint-disable-next-line jsx-a11y/anchor-has-content -- <Trans> fills the link text
const link = (href) => <a href={href} target="_blank" rel="noreferrer" />;
const LINKS = {
  guidelines: link("https://cioos.ca/privacy-guidelines/"),
  google: link("https://policies.google.com/privacy"),
  sentry: link("https://sentry.io/privacy/"),
  cloudflare: link("https://www.cloudflare.com/turnstile-privacy-policy/"),
  nrcan: link("https://natural-resources.canada.ca/corporate/terms-conditions"),
};

export default function PrivacyModal() {
  const { t } = useTranslation();
  const { showPrivacyModal, setShowPrivacyModal } = useUI();

  return (
    <HelpModal
      show={showPrivacyModal}
      onHide={() => setShowPrivacyModal(false)}
      id="privacyModal"
      data-testid="privacy-modal"
      icon={<ShieldLock size={20} />}
      title={t("privacyModalTitle")}
      subtitle={t("privacyModalSubtitle")}
      items={SECTIONS.map(({ key, Icon }) => ({
        key,
        icon: <Icon size={16} />,
        title: t(`privacy_${key}_title`),
        body: <Trans i18nKey={`privacy_${key}_body`} components={LINKS} />,
      }))}
    />
  );
}
