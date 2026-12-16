// @vitest-environment jsdom

/**
 * Reader-polish brief §1.3/§1.5 — Share stays a kebab item, not a bare
 * row icon: it publishes a document to a public URL, and the prior
 * brief fixed a defect where publishing happened too easily. A
 * one-click always-visible button would re-create that risk.
 * Withheld for formats the share route doesn't accept (image, other).
 * Clicking it opens ShareDialog.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";

const { apiFetchMock, shareDialogMock } = vi.hoisted(() => ({
  apiFetchMock: vi.fn((_path?: string): Promise<unknown> => Promise.resolve([])),
  shareDialogMock: vi.fn(),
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
  ShareDialog: (props: { documentId: string; onClose: () => void }) => {
    shareDialogMock(props.documentId);
    return <div data-testid="mock-share-dialog">{props.documentId}</div>;
  },
}));

import { WorkspaceDocumentsPanel } from "../workspace-documents-panel";
import { useDocumentStore } from "@/lib/document-store";

type Format = "docx" | "xlsx" | "pdf" | "pptx" | "image" | "other" | "simpledoc";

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
  shareDialogMock.mockReset();
  apiFetchMock.mockResolvedValue([]);
  useDocumentStore.setState({
    workspaceId: "ws-1",
    docsById: {
      "doc-docx": docState("doc-docx", "docx", 0),
      "doc-image": docState("doc-image", "image", 1),
      "doc-other": docState("doc-other", "other", 2),
      "doc-simple": docState("doc-simple", "simpledoc", 3),
    },
    docOrder: ["doc-docx", "doc-image", "doc-other", "doc-simple"],
    activeDocumentId: null,
  });
});

afterEach(() => {
  cleanup();
});

describe("WorkspaceDocumentsPanel — Share affordance (reader-polish, kebab item)", () => {
  it("offers Share in the kebab menu for a docx row", () => {
    render(<WorkspaceDocumentsPanel workspaceId="ws-1" isActiveWorkspace />);
    fireEvent.click(screen.getByTestId("row-kebab-trigger-doc-docx"));
    expect(screen.getByTestId("kebab-menu-share")).toBeTruthy();
  });

  it.each(["doc-image", "doc-other"])(
    "withholds Share in the kebab menu for %s — the route doesn't accept the format",
    (id) => {
      render(<WorkspaceDocumentsPanel workspaceId="ws-1" isActiveWorkspace />);
      fireEvent.click(screen.getByTestId(`row-kebab-trigger-${id}`));
      expect(screen.queryByTestId("kebab-menu-share")).toBeNull();
    }
  );

  it("offers Share for a simpledoc and opens ShareDialog for it", () => {
    render(<WorkspaceDocumentsPanel workspaceId="ws-1" isActiveWorkspace />);
    fireEvent.click(screen.getByTestId("row-kebab-trigger-doc-simple"));
    fireEvent.click(screen.getByTestId("kebab-menu-share"));
    expect(shareDialogMock).toHaveBeenCalledWith("doc-simple");
  });

  it("clicking Share opens ShareDialog for that document", () => {
    render(<WorkspaceDocumentsPanel workspaceId="ws-1" isActiveWorkspace />);
    fireEvent.click(screen.getByTestId("row-kebab-trigger-doc-docx"));
    fireEvent.click(screen.getByTestId("kebab-menu-share"));
    expect(screen.getByTestId("mock-share-dialog")).toBeTruthy();
    expect(shareDialogMock).toHaveBeenCalledWith("doc-docx");
  });

  it("there is no always-visible Share icon on the row — only the kebab item", () => {
    // The prior brief's defect was a one-click publish; keeping Share
    // inside the kebab (an extra click) is deliberate, not an oversight.
    render(<WorkspaceDocumentsPanel workspaceId="ws-1" isActiveWorkspace />);
    expect(screen.queryByTestId("row-share-trigger-doc-docx")).toBeNull();
  });
});
