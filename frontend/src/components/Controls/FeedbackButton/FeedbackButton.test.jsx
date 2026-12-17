import * as React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen } from "@testing-library/react";

import { renderWithProviders } from "../../../test/renderWithProviders.jsx";
import FeedbackButton from "./FeedbackButton.jsx";

const sentry = vi.hoisted(() => ({
  getFeedback: vi.fn(),
  isEnabled: vi.fn(),
  addIntegration: vi.fn(),
  feedbackIntegration: vi.fn((options) => ({ name: "Feedback", options })),
}));
const { getFeedback } = sentry;
vi.mock("@sentry/react", () => sentry);

beforeEach(() => {
  Object.values(sentry).forEach((fn) => fn.mockClear());
  getFeedback.mockReset();
  sentry.isEnabled.mockReturnValue(false);
});

describe("FeedbackButton", () => {
  it("renders with the feedback title as its accessible name", () => {
    renderWithProviders(<FeedbackButton />);
    expect(
      screen.getByRole("button", {
        name: "Please provide feedback on your experience using CIOOS Data Explorer",
      }),
    ).toBeInTheDocument();
  });

  it("does nothing when Sentry never initialised (getFeedback returns undefined)", async () => {
    getFeedback.mockReturnValue(undefined);
    const { user } = renderWithProviders(<FeedbackButton />);
    await user.click(screen.getByRole("button"));
    await vi.waitFor(() => expect(getFeedback).toHaveBeenCalled());
    expect(sentry.addIntegration).not.toHaveBeenCalled();
  });

  it("adds the feedback integration on the first click when Sentry is on", async () => {
    const form = {
      removeFromDom: vi.fn(),
      appendToDom: vi.fn(),
      open: vi.fn(),
    };
    const feedback = { createForm: vi.fn().mockResolvedValue(form) };
    sentry.isEnabled.mockReturnValue(true);
    getFeedback.mockReturnValueOnce(undefined).mockReturnValue(feedback);

    const { user } = renderWithProviders(<FeedbackButton />);
    await user.click(screen.getByRole("button"));

    expect(sentry.feedbackIntegration).toHaveBeenCalledWith(
      expect.objectContaining({ autoInject: false, showName: false }),
    );
    expect(sentry.addIntegration).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(form.open).toHaveBeenCalled());
  });

  it("builds and opens the Sentry feedback form, translating every label", async () => {
    const form = {
      removeFromDom: vi.fn(),
      appendToDom: vi.fn(),
      open: vi.fn(),
    };
    const createForm = vi.fn().mockResolvedValue(form);
    getFeedback.mockReturnValue({ createForm });

    const { user } = renderWithProviders(<FeedbackButton />);
    await user.click(screen.getByRole("button"));

    await vi.waitFor(() => expect(form.open).toHaveBeenCalled());
    expect(createForm).toHaveBeenCalledWith(
      expect.objectContaining({
        formTitle: "Send us feedback",
        messageLabel: "Your feedback",
        onFormClose: expect.any(Function),
        onFormSubmitted: expect.any(Function),
      }),
    );
    expect(form.appendToDom).toHaveBeenCalled();
    expect(form.open).toHaveBeenCalled();

    // Both the "closed without submitting" and "submitted" callbacks tear the
    // form back out of the DOM.
    const { onFormClose, onFormSubmitted } = createForm.mock.calls[0][0];
    onFormClose();
    onFormSubmitted();
    expect(form.removeFromDom).toHaveBeenCalledTimes(2);
  });

  it("passes className and size through to the button and icon", () => {
    renderWithProviders(
      <FeedbackButton className="feedbackButton" size={30} />,
    );
    const button = screen.getByRole("button");
    expect(button).toHaveClass("feedbackButton");
    expect(button.querySelector("svg")).toHaveAttribute("width", "30");
  });

  describe("?feedback in the address (the download email's footer link)", () => {
    async function renderFresh(ui) {
      // The param is read once at import, so each case needs a fresh module.
      vi.resetModules();
      const { default: Fresh } = await import("./FeedbackButton.jsx");
      return renderWithProviders(ui(Fresh));
    }

    function mockForm() {
      const form = {
        removeFromDom: vi.fn(),
        appendToDom: vi.fn(),
        open: vi.fn(),
      };
      getFeedback.mockReturnValue({
        createForm: vi.fn().mockResolvedValue(form),
      });
      return form;
    }

    afterEach(() => window.history.replaceState(null, "", "/"));

    it("opens the form once on load from the instance that asks for it", async () => {
      window.history.replaceState(null, "", "/?feedback");
      const form = mockForm();

      await renderFresh((Button) => (
        <>
          <Button openFromUrl />
          <Button openFromUrl />
        </>
      ));

      await vi.waitFor(() => expect(form.open).toHaveBeenCalled());
      expect(form.open).toHaveBeenCalledTimes(1);
    });

    it("stays closed without the param", async () => {
      const form = mockForm();

      await renderFresh((Button) => <Button openFromUrl />);

      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(form.open).not.toHaveBeenCalled();
    });
  });
});
