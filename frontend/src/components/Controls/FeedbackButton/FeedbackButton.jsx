import * as React from "react";
import { ChatDots } from "react-bootstrap-icons";
import { useTranslation } from "react-i18next";

// The download email's footer links to ?feedback. Read at import, before
// UrlSync rewrites the address without it, and consumed by the first opener.
let feedbackRequested = new URLSearchParams(window.location.search).has(
  "feedback",
);

// Sentry's dialog renders in its own shadow DOM, so labels are handed to it from
// i18n at open time; CIOOS tokens still resolve because custom properties inherit.
async function openFeedbackDialog(t) {
  const { getFeedback } = await import("../../../sentryFeedback.js");
  const feedback = getFeedback();
  // Sentry never initialised (ad-blocker, or SDK load failed).
  if (!feedback) return;

  const form = await feedback.createForm({
    formTitle: t("feedbackFormTitle"),
    messageLabel: t("feedbackMessageLabel"),
    messagePlaceholder: t("feedbackMessagePlaceholder"),
    nameLabel: t("feedbackNameLabel"),
    namePlaceholder: t("feedbackNamePlaceholder"),
    emailLabel: t("feedbackEmailLabel"),
    emailPlaceholder: t("feedbackEmailPlaceholder"),
    submitButtonLabel: t("feedbackSubmitButtonLabel"),
    cancelButtonLabel: t("feedbackCancelButtonLabel"),
    confirmButtonLabel: t("feedbackConfirmButtonLabel"),
    isRequiredLabel: t("feedbackIsRequiredLabel"),
    addScreenshotButtonLabel: t("feedbackAddScreenshotLabel"),
    removeScreenshotButtonLabel: t("feedbackRemoveScreenshotLabel"),
    successMessageText: t("feedbackSuccessMessageText"),
    onFormClose: () => form.removeFromDom(),
    onFormSubmitted: () => form.removeFromDom(),
  });

  form.appendToDom();
  form.open();
}

export default function FeedbackButton({
  className,
  size = 16,
  label,
  openFromUrl = false,
}) {
  const { t } = useTranslation();

  React.useEffect(() => {
    if (!openFromUrl || !feedbackRequested) return;
    feedbackRequested = false;
    openFeedbackDialog(t);
  }, [openFromUrl, t]);

  return (
    <button
      type="button"
      className={className}
      onClick={() => openFeedbackDialog(t)}
      title={t("feedbackButtonTitle")}
      aria-label={label ? undefined : t("feedbackButtonTitle")}
    >
      <ChatDots size={size} aria-hidden="true" />
      {label}
    </button>
  );
}
