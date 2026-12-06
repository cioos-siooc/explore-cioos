import * as React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { renderWithProviders } from "../../../test/renderWithProviders.jsx";
import { installMockFetch } from "../../../test/mockFetch.js";
import { useSelection } from "../../../state/selection/SelectionProvider.jsx";
import DownloadPanel from "./DownloadPanel.jsx";

const reset = vi.fn();

// Stands in for Cloudflare's widget: buttons fire the callbacks it would.
vi.mock("@marsidev/react-turnstile", async () => {
  const { forwardRef, useImperativeHandle } = await import("react");
  return {
    Turnstile: forwardRef(function Turnstile(
      { onSuccess, onExpire, onError },
      ref,
    ) {
      useImperativeHandle(ref, () => ({ reset }));
      return (
        <>
          <button type="button" onClick={() => onSuccess("turnstile-token")}>
            pass check
          </button>
          <button type="button" onClick={() => onExpire()}>
            expire check
          </button>
          <button type="button" onClick={() => onError("110200")}>
            fail check
          </button>
        </>
      );
    }),
  };
});

describe("DownloadPanel", () => {
  let requests;

  beforeEach(() => {
    reset.mockClear();
    installMockFetch();
    requests = [];
    const realFetch = global.fetch;
    global.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input.url;
      if (url.includes("/download?")) {
        requests.push(JSON.parse(init.body));
        return Promise.resolve(new Response(null, { status: 200 }));
      }
      return realFetch(input, init);
    };
  });

  // Puts the first non-grid dataset in the download basket once it loads.
  function SelectOne() {
    const { pointsData, pointsToReview, handleSelectDataset } = useSelection();
    const point = pointsData.find((row) => row.cdm_data_type !== "Grid");
    React.useEffect(() => {
      if (point && !pointsToReview?.length) handleSelectDataset(point);
    }, [point, pointsToReview, handleSelectDataset]);
    return null;
  }

  async function renderWithEmail() {
    const user = userEvent.setup({ delay: null });
    renderWithProviders(
      <>
        <SelectOne />
        <DownloadPanel />
      </>,
      { providers: "app" },
    );
    await user.type(
      await screen.findByLabelText(
        "Email me a download link",
        {},
        {
          timeout: 3000,
        },
      ),
      "diver@example.com",
    );
    return user;
  }

  const submitButton = () =>
    screen.getByRole("button", { name: "Request download" });

  it("only offers the request once the bot check has passed", async () => {
    const user = await renderWithEmail();
    expect(submitButton()).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "pass check" }));
    await waitFor(() => expect(submitButton()).toBeEnabled());

    await user.click(screen.getByRole("button", { name: "expire check" }));
    expect(submitButton()).toBeDisabled();
  });

  it("spends the token on one request, then fetches a fresh one", async () => {
    const user = await renderWithEmail();
    await user.click(screen.getByRole("button", { name: "pass check" }));
    await waitFor(() => expect(submitButton()).toBeEnabled());

    await user.click(submitButton());

    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0].turnstileToken).toBe("turnstile-token");
    expect(reset).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("button", { name: "Request again" }),
    ).toBeDisabled();
  });

  it("says why requests are impossible when the check can't load", async () => {
    const user = await renderWithEmail();
    await user.click(screen.getByRole("button", { name: "fail check" }));

    expect(screen.getByRole("alert")).toHaveTextContent(
      /bot check couldn't load/,
    );
    expect(submitButton()).toBeDisabled();
  });
});
