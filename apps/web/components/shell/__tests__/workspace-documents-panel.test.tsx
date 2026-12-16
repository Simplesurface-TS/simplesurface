// @vitest-environment jsdom

/**
 * Sprint 37 — WorkspaceDocumentsPanel [+] row placement.
 *
 * Locks down:
 *   - Empty state → [+] add-document button sits at the TOP of the
 *     panel (DOM order: trigger before the empty-state message).
 *   - Populated state → [+] add-document button sits at the BOTTOM
 *     of the doc list (DOM order: trigger after the last doc row).
 *
 * Mocking strategy: real Zustand stores seeded via setState so the
 * "documents source" branch resolves to the live doc-store path
 * (usingStore=true). We don't render actual editors — the
 * `WorkspaceDocumentsPanel` itself doesn't import any editor
 * components, so the test stays lightweight.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";

// Hoisted so the mock factories (themselves hoisted by vitest) can close
// over stable spies we assert on / override per-test.
const { pushMock, apiFetchMock } = vi.hoisted(() => ({
  pushMock: vi.fn(),
  apiFetchMock: vi.fn((_path?: string): Promise<unknown> => Promise.resolve([])),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock, replace: vi.fn(), back: vi.fn() }),
  usePathname: () => "/workspace/ws-1",
}));

vi.mock("@/lib/api", () => ({
  apiFetch: (path: string) => {
    if (path.includes("/sources?saved=true")) return Promise.resolve({ rows: [] });
    return apiFetchMock(path);
  },
  apiUploadFile: () => Promise.resolve({}),
}));

const download = vi.hoisted(() => ({ saveSimpledoc: vi.fn(async () => undefined) }));
vi.mock("@/lib/api-simpledoc-download", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-simpledoc-download")>()),
  saveSimpledoc: download.saveSimpledoc,
}));

const deckFile = vi.hoisted(() => ({ saveDeckFile: vi.fn(async () => undefined) }));
vi.mock("@/lib/api-simpleslides", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-simpleslides")>()),
  saveDeckFile: deckFile.saveDeckFile,
}));

vi.mock("@/lib/use-dismissable-menu", () => ({
  useDismissableMenu: () => {},
}));

import { WorkspaceDocumentsPanel } from "../workspace-documents-panel";
import { useDocumentStore } from "@/lib/document-store";
import { useWorkspaceStore, type OpenTab } from "@/lib/workspace-store";

beforeEach(() => {
  pushMock.mockClear();
  apiFetchMock.mockReset();
  apiFetchMock.mockResolvedValue([]);
  useDocumentStore.setState({
    workspaceId: "ws-1",
    docsById: {},
    docOrder: [],
    activeDocumentId: null,
  });
});

afterEach(() => {
  cleanup();
});

describe("WorkspaceDocumentsPanel — [+] row placement (Sprint 37)", () => {
  it("renders [+] at the TOP when the doc list is empty", () => {
    render(<WorkspaceDocumentsPanel workspaceId="ws-1" isActiveWorkspace />);
    const root = screen.getByTestId("workspace-documents-panel");
    expect(root.getAttribute("data-has-items")).toBe("0");
    const trigger = screen.getByTestId("documents-create-trigger");
    const emptyMsg = screen.getByText("Nothing here yet");
    expect(screen.getByText("Add")).toBeTruthy();
    // DOM-order check: the trigger's parent row precedes the empty
    // message in document order. compareDocumentPosition returns a
    // bitmask; FOLLOWING (4) means trigger row is before empty msg.
    const relation = trigger.compareDocumentPosition(emptyMsg);
    expect(relation & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("renders a drag handle on each populated row when usingStore=true (Sprint 38c)", () => {
    const now = new Date().toISOString();
    useDocumentStore.setState({
      workspaceId: "ws-1",
      docsById: {
        "doc-1": {
          id: "doc-1",
          workspaceId: "ws-1",
          title: "Alpha",
          format: "docx",
          mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          sizeBytes: 1000,
          storagePath: "/foo",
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
        },
        "doc-2": {
          id: "doc-2",
          workspaceId: "ws-1",
          title: "Beta",
          format: "docx",
          mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          sizeBytes: 1000,
          storagePath: "/bar",
          fileId: null,
          position: 1,
          version: 1,
          createdAt: now,
          updatedAt: now,
          isDirty: false,
          isSaving: false,
          lastSavedAt: null,
          saveError: null,
          lastSaveError: null,
        },
      },
      docOrder: ["doc-1", "doc-2"],
      activeDocumentId: null,
    });

    render(<WorkspaceDocumentsPanel workspaceId="ws-1" isActiveWorkspace />);

    // Each row should have a drag handle when the panel is wired to
    // the live document store (the only path where reorder writes
    // are safe). Sibling-workspace (lazy-fetch) panels skip the
    // handle since they can't drive the live reorderDocuments action.
    expect(screen.getByTestId("row-drag-handle-doc-1")).toBeTruthy();
    expect(screen.getByTestId("row-drag-handle-doc-2")).toBeTruthy();

    // The sortable slot wrapper is present too — this asserts the
    // DndContext + SortableContext are mounted so the @dnd-kit hooks
    // fire on actual drag gestures.
    expect(screen.getByTestId("sortable-slot-doc-1")).toBeTruthy();
    expect(screen.getByTestId("sortable-slot-doc-2")).toBeTruthy();
  });

  it("keeps the kebab muted-but-visible at rest while pencil/grip stay hidden (M4-1)", () => {
    const now = new Date().toISOString();
    useDocumentStore.setState({
      workspaceId: "ws-1",
      docsById: {
        "doc-1": {
          id: "doc-1",
          workspaceId: "ws-1",
          title: "Alpha",
          format: "docx",
          mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          sizeBytes: 1000,
          storagePath: "/foo",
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
        },
      },
      docOrder: ["doc-1"],
      activeDocumentId: null,
    });

    render(<WorkspaceDocumentsPanel workspaceId="ws-1" isActiveWorkspace />);

    // Resting, inactive row: the kebab is dimmed but present (opacity-60,
    // not opacity-0) so it's discoverable without a hover/focus gesture.
    // Pencil + drag grip are secondary and stay fully hidden at rest —
    // rename is also reachable via the kebab menu.
    const kebab = screen.getByTestId("row-kebab-trigger-doc-1");
    expect(kebab.className).toContain("opacity-60");
    expect(kebab.className).not.toContain("opacity-0");

    const renameTrigger = screen.getByTestId("row-rename-trigger-doc-1");
    expect(renameTrigger.className).toContain("opacity-0");

    const dragHandle = screen.getByTestId("row-drag-handle-doc-1");
    expect(dragHandle.className).toContain("opacity-0");
  });

  it("renders [+] at the BOTTOM when the doc list is populated", () => {
    const now = new Date().toISOString();
    useDocumentStore.setState({
      workspaceId: "ws-1",
      docsById: {
        "doc-1": {
          id: "doc-1",
          workspaceId: "ws-1",
          title: "Alpha",
          format: "docx",
          mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          sizeBytes: 1000,
          storagePath: "/foo",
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
        },
        "doc-2": {
          id: "doc-2",
          workspaceId: "ws-1",
          title: "Beta",
          format: "xlsx",
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          sizeBytes: 2000,
          storagePath: "/bar",
          fileId: null,
          position: 1,
          version: 1,
          createdAt: now,
          updatedAt: now,
          isDirty: false,
          isSaving: false,
          lastSavedAt: null,
          saveError: null,
          lastSaveError: null,
        },
      },
      docOrder: ["doc-1", "doc-2"],
      activeDocumentId: null,
    });

    render(<WorkspaceDocumentsPanel workspaceId="ws-1" isActiveWorkspace />);
    const root = screen.getByTestId("workspace-documents-panel");
    expect(root.getAttribute("data-has-items")).toBe("1");
    const trigger = screen.getByTestId("documents-create-trigger");
    const lastRow = screen.getByTestId("row-doc-2");
    // DOM-order check: trigger row comes AFTER the last doc row.
    const relation = trigger.compareDocumentPosition(lastRow);
    expect(relation & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });

  it("opens a CSV from the sidebar as a tab, the way a PDF opens", () => {
    // Regression: a plain file (stored as format "other") was handed to switchTo only, so clicking it showed
    // nothing. It now goes through openTab and gets its own tab in the strip.
    const now = "2026-01-01T00:00:00.000Z";
    useWorkspaceStore.setState({ openTabs: [] as OpenTab[], docPanelOpen: false });
    useDocumentStore.setState({
      workspaceId: "ws-1",
      docsById: {
        "doc-csv": {
          id: "doc-csv",
          workspaceId: "ws-1",
          title: "Orbit price list.csv",
          format: "other",
          mimeType: "text/csv",
          sizeBytes: 1200,
          storagePath: "/ws-1/doc-csv.csv",
          fileId: "file-csv",
          position: 0,
          version: 1,
          createdAt: now,
          updatedAt: now,
          isDirty: false,
          isSaving: false,
          lastSavedAt: null,
          saveError: null,
          lastSaveError: null,
        },
        "doc-zip": {
          id: "doc-zip",
          workspaceId: "ws-1",
          title: "bundle.zip",
          format: "other",
          mimeType: "application/zip",
          sizeBytes: 900,
          storagePath: "/ws-1/doc-zip.zip",
          fileId: "file-zip",
          position: 1,
          version: 1,
          createdAt: now,
          updatedAt: now,
          isDirty: false,
          isSaving: false,
          lastSavedAt: null,
          saveError: null,
          lastSaveError: null,
        },
      },
      docOrder: ["doc-csv", "doc-zip"],
      activeDocumentId: null,
    });

    render(<WorkspaceDocumentsPanel workspaceId="ws-1" isActiveWorkspace />);
    fireEvent.click(screen.getByTestId("row-doc-csv"));

    const ws = useWorkspaceStore.getState();
    expect(ws.openTabs.map((t) => t.docId)).toEqual(["doc-csv"]);
    expect(ws.openTabs[0]?.live).toBe(true);
    expect(ws.docPanelOpen).toBe(true);
    expect(useDocumentStore.getState().activeDocumentId).toBe("doc-csv");

    // A file with no plain view still opens without a tab, as before.
    fireEvent.click(screen.getByTestId("row-doc-zip"));
    expect(useWorkspaceStore.getState().openTabs.map((t) => t.docId)).toEqual(["doc-csv"]);
    expect(useDocumentStore.getState().activeDocumentId).toBe("doc-zip");
  });

  it("carries the clicked doc id when opening a doc in a SIBLING workspace", async () => {
    // Regression: clicking a doc in a workspace OTHER than the active
    // one used to `router.push('/workspace/<id>')` and DROP the doc id,
    // so the destination opened its default first doc instead of the
    // clicked one. The id must ride along as `?doc=<id>` for the
    // workspace page's mount layout effect to open the right document.
    const now = "2026-01-01T00:00:00.000Z";
    // Store is on ws-1 (beforeEach); this panel renders ws-2 + not the
    // active workspace → usingStore=false → lazy-fetch path.
    apiFetchMock.mockResolvedValueOnce([
      {
        id: "doc-9",
        workspaceId: "ws-2",
        title: "Handshake Deck.pdf",
        format: "pdf",
        mimeType: "application/pdf",
        sizeBytes: 4242,
        storagePath: "/ws-2/doc-9.pdf",
        fileId: "file-9",
        position: 0,
        version: 1,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    render(<WorkspaceDocumentsPanel workspaceId="ws-2" isActiveWorkspace={false} />);

    // Row appears once the async lazy fetch resolves.
    const row = await screen.findByTestId("row-doc-9");
    fireEvent.click(row);

    expect(pushMock).toHaveBeenCalledWith("/workspace/ws-2?doc=doc-9");
  });

  it("exposes a one-click rename affordance without hijacking row open", async () => {
    const now = "2026-01-01T00:00:00.000Z";
    useDocumentStore.setState({
      workspaceId: "ws-1",
      docsById: {
        "doc-1": {
          id: "doc-1",
          workspaceId: "ws-1",
          title: "Alpha",
          format: "docx",
          mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          sizeBytes: 1000,
          storagePath: "/foo",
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
        },
      },
      docOrder: ["doc-1"],
      activeDocumentId: null,
    });

    render(<WorkspaceDocumentsPanel workspaceId="ws-1" isActiveWorkspace />);

    fireEvent.click(screen.getByTestId("row-doc-1"));
    expect(useDocumentStore.getState().activeDocumentId).toBe("doc-1");

    fireEvent.click(screen.getByTestId("row-rename-trigger-doc-1"));
    expect(await screen.findByTestId("row-rename-input-doc-1")).toBeTruthy();
  });

  it("duplicates a document from the row action menu and makes the copy active", async () => {
    const now = "2026-01-01T00:00:00.000Z";
    useDocumentStore.setState({
      workspaceId: "ws-1",
      docsById: {
        "doc-1": {
          id: "doc-1",
          workspaceId: "ws-1",
          title: "Alpha",
          format: "docx",
          mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          sizeBytes: 1000,
          storagePath: "/foo",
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
        },
      },
      docOrder: ["doc-1"],
      activeDocumentId: null,
    });
    apiFetchMock.mockImplementation((path?: string) => {
      if (path === "/documents/doc-1/duplicate") {
        return Promise.resolve({
          id: "doc-copy",
          workspaceId: "ws-1",
          title: "Alpha Copy",
          format: "docx",
          mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          sizeBytes: 1000,
          storagePath: "/copy",
          fileId: null,
          position: 1,
          version: 1,
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
          lastSaveError: null,
        });
      }
      return Promise.resolve([]);
    });

    render(<WorkspaceDocumentsPanel workspaceId="ws-1" isActiveWorkspace />);

    fireEvent.click(screen.getByTestId("row-kebab-trigger-doc-1"));
    fireEvent.click(screen.getByTestId("kebab-menu-duplicate"));

    expect(await screen.findByTestId("row-doc-copy")).toBeTruthy();
    expect(useDocumentStore.getState().activeDocumentId).toBe("doc-copy");
  });

  it("a simpledoc's row menu downloads it as PDF or Word; other files have no Download there", async () => {
    const now = "2026-01-01T00:00:00.000Z";
    const row = (id: string, title: string, format: string, position: number) => ({
      id,
      workspaceId: "ws-1",
      title,
      format,
      mimeType: "application/octet-stream",
      sizeBytes: 1000,
      storagePath: `/${id}`,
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
    });
    useDocumentStore.setState({
      workspaceId: "ws-1",
      docsById: {
        "doc-1": row("doc-1", "Harbor report", "simpledoc", 0),
        "doc-2": row("doc-2", "Alpha", "docx", 1),
      } as never,
      docOrder: ["doc-1", "doc-2"],
      activeDocumentId: null,
    });
    render(<WorkspaceDocumentsPanel workspaceId="ws-1" isActiveWorkspace />);

    fireEvent.click(screen.getByTestId("row-kebab-trigger-doc-2"));
    expect(screen.queryByTestId("kebab-menu-download-pdf")).toBeNull();
    fireEvent.click(screen.getByTestId("row-kebab-trigger-doc-2"));

    fireEvent.click(screen.getByTestId("row-kebab-trigger-doc-1"));
    expect(screen.getByTestId("kebab-menu-download-pdf").textContent).toBe("Download PDF");
    expect(screen.getByTestId("kebab-menu-download-docx").textContent).toBe("Download DOCX");
    fireEvent.click(screen.getByTestId("kebab-menu-download-pdf"));
    await waitFor(() =>
      expect(download.saveSimpledoc).toHaveBeenCalledWith("doc-1", "Harbor report", "pdf")
    );
    fireEvent.click(screen.getByTestId("row-kebab-trigger-doc-1"));
    fireEvent.click(screen.getByTestId("kebab-menu-download-docx"));
    await waitFor(() =>
      expect(download.saveSimpledoc).toHaveBeenLastCalledWith("doc-1", "Harbor report", "docx")
    );
  });

  it("a deck's row menu: Download PDF, Download PPTX, Share (24 Nov: no longer the deck's top bar)", async () => {
    const now = "2026-01-01T00:00:00.000Z";
    useDocumentStore.setState({
      workspaceId: "ws-1",
      docsById: {
        "deck-1": {
          id: "deck-1",
          workspaceId: "ws-1",
          title: "Harbor deck",
          format: "simpleslides",
          mimeType: "application/json",
          sizeBytes: 1000,
          storagePath: "/deck-1",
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
        },
      } as never,
      docOrder: ["deck-1"],
      activeDocumentId: null,
    });
    render(<WorkspaceDocumentsPanel workspaceId="ws-1" isActiveWorkspace />);

    fireEvent.click(screen.getByTestId("row-kebab-trigger-deck-1"));
    const items = [
      ...screen.getByTestId("row-kebab-menu-deck-1").querySelectorAll("[role=menuitem]"),
    ]
      .map((b) => b.textContent)
      .filter((t) => /Download|Share/.test(t ?? ""));
    expect(items).toEqual(["Download PDF", "Download PPTX", "Share"]);
    fireEvent.click(screen.getByTestId("kebab-menu-download-pptx"));
    await waitFor(() =>
      expect(deckFile.saveDeckFile).toHaveBeenCalledWith("deck-1", "Harbor deck", "pptx")
    );
    fireEvent.click(screen.getByTestId("row-kebab-trigger-deck-1"));
    fireEvent.click(screen.getByTestId("kebab-menu-download-pdf"));
    await waitFor(() =>
      expect(deckFile.saveDeckFile).toHaveBeenLastCalledWith("deck-1", "Harbor deck", "pdf")
    );
  });
});

describe("K7 collaboration — the lock marker on a checked-out document", () => {
  const doc = (id: string, title: string, format: string, position: number) => {
    const now = new Date().toISOString();
    return {
      id,
      workspaceId: "ws-1",
      title,
      format,
      mimeType: "application/octet-stream",
      sizeBytes: 1000,
      storagePath: `/${id}`,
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
  };
  const seed = () =>
    useDocumentStore.setState({
      workspaceId: "ws-1",
      docsById: {
        d1: doc("d1", "EV charging market in India", "simpledoc", 0),
        d2: doc("d2", "EV-charger-counts.xlsx", "xlsx", 1),
        d3: doc("d3", "Client brief.pdf", "pdf", 2),
      } as never,
      docOrder: ["d1", "d2", "d3"],
      activeDocumentId: null,
    });
  afterEach(async () => {
    const { collabSwitch } = await import("@/lib/collab/__tests__/collab-test-utils");
    collabSwitch(false);
  });

  it("adds nothing while the switch is off", async () => {
    const { collabIds, collabSwitch } = await import("@/lib/collab/__tests__/collab-test-utils");
    collabSwitch(false);
    seed();
    render(<WorkspaceDocumentsPanel workspaceId="ws-1" isActiveWorkspace />);
    expect(collabIds()).toEqual([]);
  });

  it("with the switch on: the holder on the simpledoc and on the xlsx, nothing on the pdf", async () => {
    const { collabSwitch } = await import("@/lib/collab/__tests__/collab-test-utils");
    const { useLeaseStore } = await import("@/lib/collab/leases");
    useLeaseStore.setState({ byWorkspace: {} });
    const lease = (itemId: string, holderId: string, holderName: string) => ({
      itemId,
      itemType: itemId === "d1" ? "simpledoc" : "file",
      holderId,
      holderName,
      acquiredAt: "2026-10-30T08:32:00.000Z",
      expiresAt: "2026-10-30T12:32:00.000Z",
    });
    apiFetchMock.mockImplementation((path?: string) =>
      Promise.resolve(
        path === "/workspaces/ws-1/leases"
          ? {
              me: "u-arjun",
              team: true,
              leases: [lease("d1", "u-priya", "Priya"), lease("d2", "u-arjun", "Arjun")],
            }
          : []
      )
    );
    collabSwitch(true);
    seed();
    render(<WorkspaceDocumentsPanel workspaceId="ws-1" isActiveWorkspace />);
    await waitFor(() => expect(screen.getAllByTestId("collab-lock-marker")).toHaveLength(2));
    const marks = screen.getAllByTestId("collab-lock-marker").map((m) => m.textContent);
    expect(marks).toEqual(["Priya", "You"]);
  });
});
