// @vitest-environment jsdom

/**
 * simplesheets phase 1, the web: a simplesheet opens under a thin line that says what it is and opens its Versions,
 * the one versions list every file has. Restore uses our dialog, sends no stale version, and opens the editor again on
 * the restored copy. The list names the file as a simplesheet, not a deck.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SIMPLESHEET_LINES_DEFAULT, type FileVersionRow } from "@simplesurface/shared";

const apiFetch = vi.fn();
vi.mock("@/lib/api", async (orig) => ({
  ...(await orig<typeof import("@/lib/api")>()),
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}));

import { SimplesheetFrame } from "../simplesheet-frame";
import { DocHeaderActionsSlot } from "@/components/workspace/doc-header-actions";
import { SimplesheetMarker } from "../simplesheet-marker";
import { __resetSheetLinesForTests } from "@/lib/api-simplesheets";

const SHEET = "33333333-3333-4333-8333-333333333333";

const rows: FileVersionRow[] = [
  {
    n: 3,
    reason: "moe",
    note: "Changed 2 cells in Heat pump model.xlsx",
    createdAt: "2026-11-18T10:00:00.000Z",
    by: { id: "u1", name: "Asha" },
    sizeBytes: 900,
    current: true,
  },
  {
    n: 2,
    reason: "save",
    note: null,
    createdAt: "2026-11-18T09:00:00.000Z",
    by: null,
    sizeBytes: 800,
    current: false,
  },
  // The workbook as Moe made it for the analyst (walk 18 Nov: it read "Saved by" the analyst).
  {
    n: 1,
    reason: "moe",
    note: null,
    createdAt: "2026-11-18T08:00:00.000Z",
    by: { id: "u1", name: "Asha" },
    sizeBytes: 700,
    current: false,
  },
];

function serve(over: Record<string, unknown> = {}) {
  apiFetch.mockImplementation((path: string, init?: { method?: string; body?: string }) => {
    if (path in over) return Promise.resolve(over[path]);
    if (path === `/documents/${SHEET}/file/versions`) return Promise.resolve(rows);
    if (path === `/documents/${SHEET}/file/versions/2/restore` && init?.method === "POST")
      return Promise.resolve({ version: 5, n: 4, line: "Version 2 restored." });
    return Promise.reject(new Error("offline"));
  });
}

beforeEach(() => {
  __resetSheetLinesForTests();
  apiFetch.mockReset();
  serve();
});

afterEach(cleanup);

describe("SimplesheetFrame", () => {
  it("puts its marker and Versions in the document tab strip, with no bar of its own (and none for a hidden tab)", () => {
    const { rerender } = render(
      <>
        <DocHeaderActionsSlot />
        <SimplesheetFrame documentId={SHEET}>{() => <div data-testid="grid" />}</SimplesheetFrame>
      </>
    );
    const slot = screen.getByTestId("doc-header-actions");
    expect(slot.contains(screen.getByTestId("simplesheet-kind"))).toBe(true);
    expect(slot.contains(screen.getByTestId("simplesheet-versions-toggle"))).toBe(true);
    // The grid is the frame's first row now.
    expect(
      screen
        .getByTestId("simplesheet-frame")
        .firstElementChild!.contains(screen.getByTestId("grid"))
    ).toBe(true);
    rerender(
      <>
        <DocHeaderActionsSlot />
        <SimplesheetFrame documentId={SHEET} isHidden>
          {() => <div data-testid="grid" />}
        </SimplesheetFrame>
      </>
    );
    expect(screen.queryByTestId("simplesheet-versions-toggle")).toBeNull();
    expect(screen.getByTestId("grid")).toBeTruthy();
  });

  it("says it is a simplesheet, and why on hover, above the editor", () => {
    render(
      <SimplesheetFrame documentId={SHEET}>{() => <div data-testid="grid" />}</SimplesheetFrame>
    );
    const kind = screen.getByTestId("simplesheet-kind");
    expect(kind.textContent).toBe(SIMPLESHEET_LINES_DEFAULT.marker);
    expect(kind.getAttribute("title")).toBe(SIMPLESHEET_LINES_DEFAULT.marker_title);
    expect(screen.getByTestId("grid")).toBeTruthy();
    expect(screen.queryByTestId("simpleslides-versions")).toBeNull();
  });

  it("Versions lists every version, newest first, with who and why, and no Preview", async () => {
    render(<SimplesheetFrame documentId={SHEET}>{() => <div />}</SimplesheetFrame>);
    fireEvent.click(screen.getByTestId("simplesheet-versions-toggle"));
    await waitFor(() => expect(screen.getAllByTestId("simpleslides-version")).toHaveLength(3));
    // The list's header in sentence case, never all caps (founder, 18 Nov).
    const header = screen.getByRole("heading", { name: "Versions" });
    expect(header.className).not.toMatch(/uppercase|tracking-/);
    const [first, second, made] = screen.getAllByTestId("simpleslides-version");
    // Moe's versions are Moe's, made for the analyst, never "by" them.
    expect(first!.textContent).toContain("Changed by Moe for Asha");
    expect(made!.textContent).toContain("Made by Moe for Asha");
    expect(first!.textContent).toContain("Current");
    expect(second!.getAttribute("data-n")).toBe("2");
    expect(screen.queryByTestId("simpleslides-version-preview")).toBeNull();
  });

  it("Restore asks in our dialog, in the sheet's words, sends no version, and opens the editor again", async () => {
    const editor = vi.fn((reload: number) => <div data-testid="grid" data-reload={reload} />);
    render(<SimplesheetFrame documentId={SHEET}>{editor}</SimplesheetFrame>);
    expect(screen.getByTestId("grid").getAttribute("data-reload")).toBe("0");
    fireEvent.click(screen.getByTestId("simplesheet-versions-toggle"));
    await waitFor(() => expect(screen.getAllByTestId("simpleslides-version")).toHaveLength(3));
    const restore = screen.getAllByTestId("simpleslides-version-restore");
    expect((restore[0] as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(restore[1]!);
    expect(
      screen.getByText(SIMPLESHEET_LINES_DEFAULT.restore_body.replace("{{n}}", "2"))
    ).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByTestId("simpleslides-restore-confirm-confirm"));
    });
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith(`/documents/${SHEET}/file/versions/2/restore`, {
        method: "POST",
        body: "{}",
      })
    );
    await waitFor(() => expect(screen.getByText("Version 2 restored.")).toBeTruthy());
    expect(screen.getByTestId("grid").getAttribute("data-reload")).toBe("1");
  });

  it("a refusal shows the API's line", async () => {
    serve();
    apiFetch.mockImplementation((path: string, init?: { method?: string }) => {
      if (path === `/documents/${SHEET}/file/versions`) return Promise.resolve(rows);
      if (init?.method === "POST")
        return Promise.reject(
          Object.assign(new Error("stale"), {
            status: 409,
            body: { line: "stale", message: SIMPLESHEET_LINES_DEFAULT.stale },
          })
        );
      return Promise.reject(new Error("offline"));
    });
    render(<SimplesheetFrame documentId={SHEET}>{() => <div />}</SimplesheetFrame>);
    fireEvent.click(screen.getByTestId("simplesheet-versions-toggle"));
    await waitFor(() => expect(screen.getAllByTestId("simpleslides-version")).toHaveLength(3));
    fireEvent.click(screen.getAllByTestId("simpleslides-version-restore")[1]!);
    await act(async () => {
      fireEvent.click(screen.getByTestId("simpleslides-restore-confirm-confirm"));
    });
    await waitFor(() => expect(screen.getByText(SIMPLESHEET_LINES_DEFAULT.stale)).toBeTruthy());
  });
});

describe("SimplesheetMarker", () => {
  it("is a quiet sign with its name and reason on hover", () => {
    render(<SimplesheetMarker />);
    const m = screen.getByTestId("simplesheet-marker");
    expect(m.getAttribute("aria-label")).toBe(SIMPLESHEET_LINES_DEFAULT.marker);
    expect(m.getAttribute("title")).toContain(SIMPLESHEET_LINES_DEFAULT.marker_title);
  });
});
