// @vitest-environment jsdom

/**
 * Walk 10 Nov (pre-release): with the chat open the Versions list ran past the simpledoc pane's right edge and its
 * Restore buttons were half hidden. The list now slides left to stay inside the pane that clips it.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@simplesurface/ui", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));
vi.mock("@/lib/api", () => ({
  apiListSimpleDocVersions: vi.fn(async () => [
    {
      id: "v1",
      createdAt: "2026-11-10T06:14:00.000Z",
      reason:
        "Before Moe edit: Rewrote a paragraph in part 4 · 4. Infrastructure gaps and reefer transport; Remove a long run of words",
      checkinN: null,
    },
  ]),
  apiRestoreSimpleDocVersion: vi.fn(),
}));

import { apiRestoreSimpleDocVersion } from "@/lib/api";
import { SimpleDocVersions } from "../simpledoc-versions";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function rect(left: number, right: number): DOMRect {
  return {
    left,
    right,
    top: 0,
    bottom: 0,
    width: right - left,
    height: 0,
    x: left,
    y: 0,
  } as DOMRect;
}

/** A pane whose clip edge is at `paneRight`; the list's own box starts at the link (`listLeft`) and is 300px wide. */
function renderInPane(paneLeft: number, paneRight: number, listLeft: number) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement
  ) {
    if (this.dataset.testid === "pane") return rect(paneLeft, paneRight);
    if (this.dataset.testid === "simpledoc-versions-list") return rect(listLeft, listLeft + 300);
    return rect(0, 0);
  });
  vi.spyOn(window, "getComputedStyle").mockImplementation(
    (el: Element) =>
      ({
        overflowX: (el as HTMLElement).dataset?.testid === "pane" ? "hidden" : "visible",
      }) as CSSStyleDeclaration
  );
  render(
    <div data-testid="pane">
      <SimpleDocVersions documentId="doc-1" />
    </div>
  );
}

const panel = () => screen.getByTestId("simpledoc-versions-list");

describe("SimpleDocVersions — the list stays inside its pane", () => {
  it("slides left when the link is near the pane's right edge, so Restore is fully visible", async () => {
    renderInPane(0, 700, 560); // the list would end at 860, 160px past the pane
    fireEvent.click(screen.getByTestId("simpledoc-versions"));
    await screen.findByTestId("simpledoc-version");
    await waitFor(() => expect(panel().style.transform).toBe("translateX(-168px)")); // 700 - 8 - 860
  });

  it("does not move when the list already fits", async () => {
    renderInPane(0, 1200, 100);
    fireEvent.click(screen.getByTestId("simpledoc-versions"));
    await screen.findByTestId("simpledoc-version");
    expect(panel().style.transform).toBe("");
  });

  it("in a pane narrower than the list, narrows the list to fit and keeps it off the left edge", async () => {
    renderInPane(40, 260, 50); // room for 204px (pane 220 minus two 8px gaps)
    fireEvent.click(screen.getByTestId("simpledoc-versions"));
    await screen.findByTestId("simpledoc-version");
    await waitFor(() => expect(panel().style.maxWidth).toBe("204px"));
    expect(panel().style.transform).toBe("translateX(-2px)"); // left edge at 48, right edge at 252
  });

  it("a list that fits keeps its usual width", async () => {
    renderInPane(0, 1200, 100);
    fireEvent.click(screen.getByTestId("simpledoc-versions"));
    await screen.findByTestId("simpledoc-version");
    expect(panel().style.maxWidth).toBe("");
  });
});

describe("SimpleDocVersions — a refused restore says so", () => {
  async function pressRestore() {
    render(<SimpleDocVersions documentId="doc-1" />);
    fireEvent.click(screen.getByTestId("simpledoc-versions"));
    await screen.findByTestId("simpledoc-version");
    fireEvent.click(screen.getByText("Restore"));
    fireEvent.click(screen.getByTestId("simpledoc-version-restore"));
  }

  it("shows the API's own message for a blank version (409 version_empty)", async () => {
    const message =
      "That version is a blank simpledoc, so there is nothing to restore. Nothing was changed.";
    vi.mocked(apiRestoreSimpleDocVersion).mockRejectedValueOnce(
      Object.assign(new Error("version_empty"), {
        status: 409,
        body: { error: "version_empty", message },
      })
    );
    await pressRestore();
    expect((await screen.findByTestId("simpledoc-version-refusal")).textContent).toBe(message);
  });

  it("shows a plain line for any other failure", async () => {
    vi.mocked(apiRestoreSimpleDocVersion).mockRejectedValueOnce(new Error("HTTP 500"));
    await pressRestore();
    expect((await screen.findByTestId("simpledoc-version-refusal")).textContent).toBe(
      "That version could not be restored. Nothing was changed."
    );
  });
});
