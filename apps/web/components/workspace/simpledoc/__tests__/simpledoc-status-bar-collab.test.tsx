// @vitest-environment jsdom

/** K7 — check-out above the simpledoc's status bar: only while the switch is on and more than one person. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

vi.mock("@/lib/api", () => ({
  apiFetch: vi.fn(async (path: string) =>
    path === "/workspaces/ws-1/leases"
      ? {
          me: "u-rahul",
          team: true,
          leases: [
            {
              itemId: "doc-1",
              itemType: "simpledoc",
              holderId: "u-priya",
              holderName: "Priya",
              acquiredAt: "2026-10-30T08:32:00.000Z",
              expiresAt: "2026-10-30T12:32:00.000Z",
            },
          ],
        }
      : { lines: {} }
  ),
}));
vi.mock("../filing-status", () => ({ FilingStatus: () => null }));
vi.mock("../simpledoc-versions", () => ({ SimpleDocVersions: () => null }));

import { SimpleDocStatusBar } from "../simpledoc-status-bar";
import { collabIds, collabSwitch } from "@/lib/collab/__tests__/collab-test-utils";

const bar = () => (
  <SimpleDocStatusBar
    editor={null}
    loading={false}
    saveState="saved"
    collaborators={[]}
    readOnly={false}
    documentId="doc-1"
  />
);

afterEach(() => {
  cleanup();
  collabSwitch(false);
});

describe("SimpleDocStatusBar — K7 check-out", () => {
  it("is today's bar, unchanged, while the switch is off", () => {
    collabSwitch(false);
    const off = render(bar()).container.innerHTML;
    expect(collabIds()).toEqual([]);
    cleanup();
    collabSwitch(true, "solo");
    // A solo workspace is the same bar as with the switch off.
    expect(render(bar()).container.innerHTML).toBe(off);
  });

  it("with the switch on, shows who holds the simpledoc above the bar", async () => {
    collabSwitch(true);
    render(bar());
    expect(screen.getByTestId("collab-checkout")).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByTestId("collab-holder-line").textContent).toContain(
        "Priya is editing this"
      )
    );
    expect(screen.getByTestId("simpledoc-save-state")).toBeTruthy();
  });
});
