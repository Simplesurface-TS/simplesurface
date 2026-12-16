// @vitest-environment jsdom

/**
 * Bin restore (f-ws8): a restored document is back in the open workspace's list at once, with no reload.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const { apiFetchMock } = vi.hoisted(() => ({ apiFetchMock: vi.fn() }));

vi.mock("@/lib/api", () => ({ apiFetch: apiFetchMock }));
vi.mock("@simplesurface/ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@simplesurface/ui")>()),
  toast: vi.fn(),
}));

import { RecentlyDeletedPanel } from "../recently-deleted-panel";
import { useDocumentStore } from "@/lib/document-store";

const binned = {
  kind: "document",
  id: "d1",
  workspaceId: "w1",
  title: "EV charging market",
  format: "simpledoc",
  mimeType: "application/json",
  sizeBytes: 10,
  deletedAt: new Date().toISOString(),
};

const apiDoc = {
  id: "d1",
  workspaceId: "w1",
  title: "EV charging market",
  format: "simpledoc",
  mimeType: "application/json",
  sizeBytes: 10,
  version: 1,
  position: 0,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

beforeEach(() => {
  apiFetchMock.mockReset();
  apiFetchMock.mockImplementation(async (path: string) => {
    if (path === "/workspaces/w1/recently-deleted") return { documents: [binned] };
    if (path === "/documents/d1/restore") return {};
    if (path === "/documents/d1") return apiDoc;
    throw new Error(`unexpected ${path}`);
  });
  useDocumentStore.setState({ workspaceId: "w1", docsById: {}, docOrder: [] });
});

afterEach(() => {
  cleanup();
});

describe("RecentlyDeletedPanel restore", () => {
  it("lists the restored document in the open workspace without a reload", async () => {
    render(<RecentlyDeletedPanel workspaceId="w1" />);
    const restore = await screen.findByTitle("Restore");
    fireEvent.click(restore);
    await waitFor(() => expect(useDocumentStore.getState().docOrder).toContain("d1"));
    expect(useDocumentStore.getState().docsById["d1"]?.title).toBe("EV charging market");
  });
});
