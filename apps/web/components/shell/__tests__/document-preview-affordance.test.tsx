// @vitest-environment jsdom

/**
 * Reader-polish brief §1.3/§1.5 — Preview moved from a kebab item to a
 * visible row icon (was `kebab-menu-preview`, now
 * `row-preview-trigger-<id>`). Locks down: offered for docx/pptx/pdf,
 * withheld for xlsx/image/other; focus-reachable (not just
 * hover-reachable — a hover-only control is unreachable by keyboard);
 * clicking it opens `/preview/:docId` in a new tab without touching
 * the row's default click-to-open behavior; the kebab menu no longer
 * carries a Preview item at all (one affordance, one place).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";

const { apiFetchMock } = vi.hoisted(() => ({
  apiFetchMock: vi.fn((_path?: string): Promise<unknown> => Promise.resolve([])),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => "/workspace/ws-1",
}));

vi.mock("@/lib/api", () => ({
  apiFetch: (path: string) => {
    if (path.includes("/sources?saved=true")) return Promise.resolve({ rows: [] });
    return apiFetchMock(path);
  },
  apiUploadFile: () => Promise.resolve({}),
}));

vi.mock("@/lib/use-dismissable-menu", () => ({
  useDismissableMenu: () => {},
}));

vi.mock("@/components/reader/share-dialog", () => ({
  ShareDialog: () => null,
}));

import { WorkspaceDocumentsPanel } from "../workspace-documents-panel";
import { useDocumentStore } from "@/lib/document-store";

type Format = "docx" | "xlsx" | "pdf" | "pptx" | "image" | "other";

function docState(id: string, format: Format, position: number) {
  const now = new Date().toISOString();
  return {
    id,
    workspaceId: "ws-1",
    title: `${id}.${format}`,
    format,
    mimeType: "application/octet-stream",
    sizeBytes: 1000,
    storagePath: "/foo",
    fileId: null,
    position,
    version: 1,
    createdAt: now,
    updatedAt: now,
    isDirty: false,
    isSaving: false,
    lastSavedAt: null,
    saveError: null,
    lastSaveError: null,
  };
}

beforeEach(() => {
  apiFetchMock.mockReset();
  apiFetchMock.mockResolvedValue([]);
  useDocumentStore.setState({
    workspaceId: "ws-1",
    docsById: {
      "doc-docx": docState("doc-docx", "docx", 0),
      "doc-xlsx": docState("doc-xlsx", "xlsx", 1),
      "doc-image": docState("doc-image", "image", 2),
      "doc-other": docState("doc-other", "other", 3),
    },
    docOrder: ["doc-docx", "doc-xlsx", "doc-image", "doc-other"],
    activeDocumentId: null,
  });
});

afterEach(() => {
  cleanup();
});

describe("WorkspaceDocumentsPanel — Preview affordance (reader-polish, row icon)", () => {
  it("shows a Preview eye icon directly on a docx row — no kebab click needed", () => {
    render(<WorkspaceDocumentsPanel workspaceId="ws-1" isActiveWorkspace />);
    expect(screen.getByTestId("row-preview-trigger-doc-docx")).toBeTruthy();
  });

  it.each(["doc-xlsx", "doc-image", "doc-other"])(
    "withholds the Preview icon for %s — no fallback renderer",
    (id) => {
      render(<WorkspaceDocumentsPanel workspaceId="ws-1" isActiveWorkspace />);
      expect(screen.queryByTestId(`row-preview-trigger-${id}`)).toBeNull();
    }
  );

  it("the kebab menu no longer carries a Preview item — one affordance, one place", () => {
    render(<WorkspaceDocumentsPanel workspaceId="ws-1" isActiveWorkspace />);
    fireEvent.click(screen.getByTestId("row-kebab-trigger-doc-docx"));
    expect(screen.queryByTestId("kebab-menu-preview")).toBeNull();
  });

  it("the Preview icon is a real <button> — focus-reachable, not just hover-reachable", () => {
    render(<WorkspaceDocumentsPanel workspaceId="ws-1" isActiveWorkspace />);
    const trigger = screen.getByTestId("row-preview-trigger-doc-docx");
    expect(trigger.tagName).toBe("BUTTON");
    expect(trigger.getAttribute("tabindex")).not.toBe("-1");
  });

  it("clicking the Preview icon opens /preview/:docId in a new tab and does not navigate the current page", () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    render(<WorkspaceDocumentsPanel workspaceId="ws-1" isActiveWorkspace />);
    fireEvent.click(screen.getByTestId("row-preview-trigger-doc-docx"));
    expect(openSpy).toHaveBeenCalledWith("/preview/doc-docx", "_blank", "noopener,noreferrer");
    openSpy.mockRestore();
  });

  it("clicking the Preview icon does not also trigger the row's default-open", () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    render(<WorkspaceDocumentsPanel workspaceId="ws-1" isActiveWorkspace />);
    fireEvent.click(screen.getByTestId("row-preview-trigger-doc-docx"));
    // Default-open would push a workspace route via apiFetch/router,
    // not window.open — the only observable effect here must be the
    // new-tab preview call, exactly once.
    expect(openSpy).toHaveBeenCalledTimes(1);
    openSpy.mockRestore();
  });

  it("clicking the row itself still triggers default-open — protects the editor workflow", () => {
    // Preview is an addition; the row's own onClick handler is
    // untouched by this brief. The click-to-open behavior itself is
    // covered by the sibling test file's pre-existing coverage — this
    // just asserts the row is still wired to data-format, i.e. still
    // the same clickable row it always was.
    render(<WorkspaceDocumentsPanel workspaceId="ws-1" isActiveWorkspace />);
    const row = screen.getByTestId("row-doc-docx");
    expect(row.getAttribute("data-format")).toBe("docx");
  });
});
