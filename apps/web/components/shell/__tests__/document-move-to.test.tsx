// @vitest-environment jsdom

/**
 * Home v3 round 2 — a sidebar document's "Move to…" replaces dragging it onto another workspace in the old
 * sidebar list. Same move call; the document leaves this list and its tab closes.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type * as SimplesurfaceUi from "@simplesurface/ui";

const { apiFetchMock, toastMock } = vi.hoisted(() => ({
  apiFetchMock: vi.fn(),
  toastMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => "/workspace/ws-1",
}));
vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: RequestInit) => {
    if (path.includes("/sources?saved=true")) return Promise.resolve({ rows: [] });
    return apiFetchMock(path, init);
  },
  apiUploadFile: () => Promise.resolve({}),
}));
vi.mock("@/lib/use-dismissable-menu", () => ({ useDismissableMenu: () => {} }));
vi.mock("@simplesurface/ui", async () => {
  const actual = await vi.importActual<typeof SimplesurfaceUi>("@simplesurface/ui");
  return { ...actual, toast: toastMock };
});

import { WorkspaceDocumentsPanel } from "../workspace-documents-panel";
import { useDocumentStore } from "@/lib/document-store";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useCommandsStore } from "@/lib/commands-store";
import { MOVE_DOCUMENT_COPY } from "@/lib/home/home-copy";
import { DOCUMENT_MOVED_EVENT } from "@/lib/move-document";

const now = "2026-10-21T10:00:00Z";
const WORKSPACES = [
  { id: "ws-1", name: "Kerala ports", updatedAt: now, status: "active" },
  { id: "ws-2", name: "Coffee prices", updatedAt: now, status: "active" },
  { id: "ws-3", name: "Old work", updatedAt: now, status: "archived" },
];
const alpha = {
  id: "doc-1",
  workspaceId: "ws-1",
  title: "Alpha.docx",
  format: "docx",
  mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  sizeBytes: 1000,
  storagePath: "/a",
  fileId: null,
  position: 0,
  version: 1,
  createdAt: now,
  updatedAt: now,
  isDirty: false,
  isSaving: false,
  lastSavedAt: null,
  saveError: null,
  lastSaveError: null,
};

beforeEach(() => {
  toastMock.mockReset();
  apiFetchMock.mockReset();
  apiFetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === "/workspaces" && !init?.method) return WORKSPACES;
    if (path === "/documents/doc-1/move") return { ...alpha, workspaceId: "ws-2" };
    return [];
  });
  useCommandsStore.getState().reset();
  useDocumentStore.setState({
    workspaceId: "ws-1",
    docsById: { "doc-1": alpha } as never,
    docOrder: ["doc-1"],
    activeDocumentId: "doc-1",
  });
  useWorkspaceStore.setState({ openTabs: [{ docId: "doc-1", format: "docx" }] as never });
});
afterEach(cleanup);

async function openMoveTo() {
  render(<WorkspaceDocumentsPanel workspaceId="ws-1" isActiveWorkspace />);
  fireEvent.click(screen.getByTestId("row-kebab-trigger-doc-1"));
  expect(screen.getByTestId("kebab-menu-move").textContent).toContain(MOVE_DOCUMENT_COPY.item);
  fireEvent.click(screen.getByTestId("kebab-menu-move"));
  const dialog = await screen.findByTestId("move-document-dialog");
  await within(dialog).findByText("Coffee prices");
  return dialog;
}

describe("document ⋯ menu — Move to…", () => {
  it("lists the other active workspaces only", async () => {
    const dialog = await openMoveTo();
    expect(within(dialog).queryByText("Kerala ports")).toBeNull();
    expect(within(dialog).queryByText("Old work")).toBeNull();
  });

  it("moves the document: the same move call, it leaves this list, its tab closes, and a toast says where", async () => {
    const moved = vi.fn();
    window.addEventListener(DOCUMENT_MOVED_EVENT, moved);
    const dialog = await openMoveTo();
    fireEvent.click(within(dialog).getByText("Coffee prices"));
    await waitFor(() =>
      expect(apiFetchMock).toHaveBeenCalledWith("/documents/doc-1/move", {
        method: "PATCH",
        body: JSON.stringify({ targetWorkspaceId: "ws-2" }),
      })
    );
    await waitFor(() => expect(screen.queryByTestId("row-doc-1")).toBeNull());
    expect(useWorkspaceStore.getState().openTabs).toEqual([]);
    expect(toastMock).toHaveBeenCalledWith(MOVE_DOCUMENT_COPY.moved("Alpha.docx", "Coffee prices"));
    expect(moved).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByTestId("move-document-dialog")).toBeNull());
    window.removeEventListener(DOCUMENT_MOVED_EVENT, moved);
  });

  it("a move that fails says so and leaves the document where it was", async () => {
    apiFetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === "/workspaces" && !init?.method) return WORKSPACES;
      if (path === "/documents/doc-1/move") throw new Error("HTTP 500");
      return [];
    });
    const dialog = await openMoveTo();
    fireEvent.click(within(dialog).getByText("Coffee prices"));
    await waitFor(() => expect(toastMock).toHaveBeenCalledWith(MOVE_DOCUMENT_COPY.failed));
    expect(screen.getByTestId("row-doc-1")).toBeDefined();
  });

  it("with no other workspace, says there's nowhere to move it", async () => {
    apiFetchMock.mockImplementation(async (path: string) =>
      path === "/workspaces" ? [WORKSPACES[0]] : []
    );
    render(<WorkspaceDocumentsPanel workspaceId="ws-1" isActiveWorkspace />);
    fireEvent.click(screen.getByTestId("row-kebab-trigger-doc-1"));
    fireEvent.click(screen.getByTestId("kebab-menu-move"));
    expect(await screen.findByText(MOVE_DOCUMENT_COPY.empty)).toBeDefined();
  });

  it("document rows are not draggable any more: nothing accepts that drag", () => {
    render(<WorkspaceDocumentsPanel workspaceId="ws-1" isActiveWorkspace />);
    expect(screen.getByTestId("row-doc-1").getAttribute("draggable")).toBeNull();
  });

  it("after Move to… closes, focus goes back to the row's ⋯ (review N-5)", async () => {
    const dialog = await openMoveTo();
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("move-document-dialog")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId("row-kebab-trigger-doc-1"))
    );
  });

  it("the ⋯ menu works from the keyboard: focus on its first item, arrows move, Home and End jump (walk H7)", () => {
    render(<WorkspaceDocumentsPanel workspaceId="ws-1" isActiveWorkspace />);
    fireEvent.click(screen.getByTestId("row-kebab-trigger-doc-1"));
    const menu = screen.getByTestId("row-kebab-menu-doc-1");
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((el) => el.textContent?.trim())).toEqual([
      "Rename",
      "Duplicate",
      MOVE_DOCUMENT_COPY.item,
      "Share",
      "Delete",
    ]);
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(items[4]);
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(document.activeElement).toBe(items[4]);
  });

  it("Escape in the ⋯ menu closes it and puts focus back on the ⋯ button (walk F4)", () => {
    render(<WorkspaceDocumentsPanel workspaceId="ws-1" isActiveWorkspace />);
    const trigger = screen.getByTestId("row-kebab-trigger-doc-1");
    fireEvent.click(trigger);
    const first = within(screen.getByTestId("row-kebab-menu-doc-1")).getAllByRole("menuitem")[0]!;
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: "Escape" });
    expect(screen.queryByTestId("row-kebab-menu-doc-1")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
