// @vitest-environment jsdom

/**
 * 3.5.12: Moe's change to a deck is kept or undone from its card, and the earlier version is kept. Undo restores the
 * version before the change as an undo; Put the change back restores the change's own; a deck changed since is not
 * undone here (the card points to Versions).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SLIDES_CHANGE_LINES_DEFAULT as L } from "@simplesurface/shared";

const api = vi.hoisted(() => ({ apiFileVersions: vi.fn(), apiRestoreFileVersion: vi.fn() }));
vi.mock("@/lib/api-simpleslides", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-simpleslides")>()),
  ...api,
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  apiFetch: vi.fn(() => Promise.reject(new Error("offline"))),
}));

import { ChangeUndo } from "../change-undo";

const rows = (current: number) =>
  [current, 4, 3].map((n) => ({
    n,
    reason: "moe",
    note: null,
    createdAt: "2026-11-28T10:00:00Z",
    by: null,
    sizeBytes: 1,
    current: n === current,
  }));

beforeEach(() => {
  api.apiFileVersions.mockReset();
  api.apiRestoreFileVersion.mockReset();
});
afterEach(cleanup);

describe("the change card's Undo", () => {
  it("Undo brings the earlier version back as an undo; Put the change back brings the change again", async () => {
    const changed = vi.fn();
    render(<ChangeUndo fileId="d1" earlier={4} now={5} onChanged={changed} />);
    api.apiFileVersions.mockResolvedValueOnce(rows(5));
    api.apiRestoreFileVersion.mockResolvedValueOnce({ version: 9, n: 6, line: "" });
    fireEvent.click(screen.getByTestId("moe-file-card-undo-button"));
    await screen.findByText(L.undone.replace("{{n}}", "4"));
    expect(api.apiRestoreFileVersion).toHaveBeenCalledWith("d1", 4, undefined, true);
    expect(changed).toHaveBeenCalledTimes(1);
    // Undone: the deck is at version 6; putting the change back restores version 5.
    api.apiFileVersions.mockResolvedValueOnce(rows(6));
    api.apiRestoreFileVersion.mockResolvedValueOnce({ version: 10, n: 7, line: "" });
    fireEvent.click(screen.getByTestId("moe-file-card-redo-button"));
    await screen.findByText(L.redone.replace("{{n}}", "5"));
    expect(api.apiRestoreFileVersion).toHaveBeenLastCalledWith("d1", 5, undefined, false);
    // And Undo again from there (version 7) still works.
    api.apiFileVersions.mockResolvedValueOnce(rows(7));
    api.apiRestoreFileVersion.mockResolvedValueOnce({ version: 11, n: 8, line: "" });
    fireEvent.click(screen.getByTestId("moe-file-card-undo-button"));
    await vi.waitFor(() => expect(api.apiRestoreFileVersion).toHaveBeenCalledTimes(3));
  });

  it("a deck changed since the change is not undone here: the card says so and restores nothing", async () => {
    render(<ChangeUndo fileId="d1" earlier={4} now={5} />);
    api.apiFileVersions.mockResolvedValueOnce(rows(8));
    fireEvent.click(screen.getByTestId("moe-file-card-undo-button"));
    await screen.findByText(L.undo_stale);
    expect(api.apiRestoreFileVersion).not.toHaveBeenCalled();
  });
});
