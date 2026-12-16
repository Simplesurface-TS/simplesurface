// @vitest-environment jsdom

/**
 * DocPanel — store-invariant guarantor test.
 *
 * Regression coverage for the 2026-05-15 fix. The codebase has two
 * stores feeding the doc surface:
 *
 *   useDocumentStore.activeDocumentId — which doc is being viewed
 *   useWorkspaceStore.openTabs[]      — which docs have tabs
 *
 * Six known code paths set activeDocumentId without populating openTabs
 * (loadDocuments default-active, createDocument, uploadFile, direct
 * switchTo callers like command-palette, sidebar clicks on non-tabbable
 * formats, plus any future regression). The previous architecture
 * stranded the user when this happened — DocPanel rendered the doc via
 * its back-compat single-mount path, but DocTabs returned null at
 * `openTabs.length === 0` so there was no tab strip, no close-X, no
 * escape.
 *
 * The fix lives in DocPanel as a useEffect that detects the orphan
 * state on render and calls workspace-store.openTab() to heal it.
 * This test pins that behavior so the invariant can't silently drift
 * again.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";

// Sprint 3 (F-1) — module-scope mount counter the OnlyOfficeEditor
// mock bumps on every mount. Verifying the reload button forces a
// real unmount+remount (not just a prop update) needs a signal that
// only fires on mount, not on re-render — a ref alone wouldn't
// distinguish "same instance re-rendered" from "new instance mounted".
let onlyOfficeMountCount = 0;

// Mock the heavy viewer modules — they all trigger network / lazy-load
// behavior we don't care about. The stubs render a recognizable
// placeholder so we can assert which surface mounted.
vi.mock("../pdf-viewer-lazy", () => ({
  PdfViewer: ({ fileId }: { fileId: string }) => (
    <div data-testid={`pdf-viewer-${fileId}`}>pdf:{fileId}</div>
  ),
}));
vi.mock("../xlsx-viewer-lazy", () => ({
  XlsxViewer: ({ fileId }: { fileId: string }) => (
    <div data-testid={`xlsx-viewer-${fileId}`}>xlsx:{fileId}</div>
  ),
}));
vi.mock("../pptx-viewer-lazy", () => ({
  PptxViewer: ({ fileId }: { fileId: string }) => (
    <div data-testid={`pptx-viewer-${fileId}`}>pptx:{fileId}</div>
  ),
}));
vi.mock("../plain-file-viewer-lazy", () => ({
  PlainFileViewer: ({ fileId }: { fileId: string }) => (
    <div data-testid={`plain-file-viewer-${fileId}`}>plain:{fileId}</div>
  ),
}));
vi.mock("../onlyoffice-editor", () => ({
  OnlyOfficeEditor: ({ fileId }: { fileId: string }) => {
    // useState's lazy initializer runs exactly once per mount (React
    // does not re-run it across re-renders of the SAME instance), so
    // this is a reliable per-mount identity signal that also makes it
    // into the committed DOM (unlike a ref mutation, which wouldn't
    // trigger a re-render to reflect the new value).
    const [mountIndex] = useState(() => {
      onlyOfficeMountCount += 1;
      return onlyOfficeMountCount;
    });
    return (
      <div data-testid={`onlyoffice-editor-${fileId}`} data-mount-index={mountIndex}>
        docx:{fileId}
      </div>
    );
  },
}));
// DocTabs renders inside DocPanel; we don't care about its internals
// for the heal test, just that it gets a chance to mount once openTabs
// is populated.
vi.mock("../doc-tabs", () => ({
  DocTabs: () => <div data-testid="doc-tabs-mock" />,
}));
// The new-document panel fetches templates on mount; we only need to
// know WHETHER it rendered, so a placeholder stands in for it.
vi.mock("../new-document-panel", () => ({
  NewDocumentPanel: () => <div data-testid="new-document-panel-mock" />,
}));

import { DocPanel } from "../doc-panel";
import { useDocumentStore } from "@/lib/document-store";
import { useWorkspaceStore, type OpenTab } from "@/lib/workspace-store";

type DocFormat = "docx" | "xlsx" | "pptx" | "pdf" | "image" | "other";

function seedDoc(id: string, format: DocFormat, title = "Test doc", mimeType?: string) {
  useDocumentStore.setState((s) => ({
    docsById: {
      ...s.docsById,
      [id]: {
        id,
        workspaceId: "ws-test",
        title,
        format,
        mimeType: mimeType ?? "application/octet-stream",
        sizeBytes: 0,
        fileId: null,
        storagePath: null,
        version: 1,
        position: 0,
        isDirty: false,
        isSaving: false,
        lastSavedAt: null,
        saveError: null,
        lastSaveError: null,
        createdAt: new Date(0).toISOString(),
        updatedAt: new Date(0).toISOString(),
      } as never,
    },
    docOrder: [...s.docOrder, id],
  }));
}

const realOpenTab = useWorkspaceStore.getState().openTab;

beforeEach(() => {
  onlyOfficeMountCount = 0;
  useWorkspaceStore.setState({
    openTabs: [] as OpenTab[],
    docPanelOpen: true,
    docReloadKeys: {},
    openTab: realOpenTab,
  });
  useDocumentStore.setState({
    docsById: {},
    docOrder: [],
    activeDocumentId: null,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("DocPanel store-invariant guarantor", () => {
  it("synthesizes an openTab when activeDocumentId is set but no matching tab exists (PDF)", async () => {
    // Simulate the loadDocuments default-active path: doc-store picks
    // a doc as active, workspace-store openTabs is untouched. Before
    // the heal effect, DocTabs would return null and the user would
    // be stranded with no close affordance.
    seedDoc("pdf-1", "pdf", "Annual report");
    useDocumentStore.setState({ activeDocumentId: "pdf-1" });
    expect(useWorkspaceStore.getState().openTabs).toHaveLength(0);

    render(<DocPanel workspaceId="ws-test" workspaceName="Test" />);

    // After mount, the heal effect should have called openTab and
    // populated the strip.
    await waitFor(() => {
      const tabs = useWorkspaceStore.getState().openTabs;
      expect(tabs).toHaveLength(1);
      expect(tabs[0]?.docId).toBe("pdf-1");
      expect(tabs[0]?.format).toBe("pdf");
      expect(tabs[0]?.live).toBe(true);
    });
  });

  it("synthesizes an openTab for orphan DOCX activeDocumentId", async () => {
    seedDoc("doc-1", "docx", "Strategy memo");
    useDocumentStore.setState({ activeDocumentId: "doc-1" });

    render(<DocPanel workspaceId="ws-test" workspaceName="Test" />);

    await waitFor(() => {
      const tabs = useWorkspaceStore.getState().openTabs;
      expect(tabs).toHaveLength(1);
      expect(tabs[0]?.format).toBe("docx");
    });
  });

  it("is idempotent — no duplicate tab when one already exists", async () => {
    seedDoc("doc-1", "docx", "Already tabbed");
    useDocumentStore.setState({ activeDocumentId: "doc-1" });
    useWorkspaceStore.setState({
      openTabs: [
        {
          docId: "doc-1",
          format: "docx",
          openedAt: 1,
          lastActiveAt: 1,
          live: true,
        },
      ],
    });

    render(<DocPanel workspaceId="ws-test" workspaceName="Test" />);

    // Give the effect a chance to fire; it should detect the existing
    // tab and no-op.
    await waitFor(() => {
      expect(useWorkspaceStore.getState().openTabs).toHaveLength(1);
    });
  });

  it("does not synthesize a tab for non-tabbable formats (image)", async () => {
    // Image/other formats are intentionally not tabbed — they have no
    // inline-editor surface in the panel (the DocPanel renders a
    // "Preview not available" empty state). openTab itself silently
    // no-ops on these per workspace-store.ts:1423; the heal effect
    // delegates to it and inherits the same behavior.
    seedDoc("img-1", "image", "Logo");
    useDocumentStore.setState({ activeDocumentId: "img-1" });

    render(<DocPanel workspaceId="ws-test" workspaceName="Test" />);

    // Wait a tick for any effect to fire; assert no tab was synthesized.
    await new Promise((r) => setTimeout(r, 0));
    expect(useWorkspaceStore.getState().openTabs).toHaveLength(0);
  });

  it("opens a tab and mounts the read-only viewer for a plain file (CSV)", async () => {
    seedDoc("csv-1", "other", "Orbit price list.csv", "text/csv");
    useDocumentStore.setState({ activeDocumentId: "csv-1" });

    render(<DocPanel workspaceId="ws-test" workspaceName="Test" />);

    await waitFor(() => {
      const tabs = useWorkspaceStore.getState().openTabs;
      expect(tabs).toHaveLength(1);
      expect(tabs[0]?.docId).toBe("csv-1");
      expect(tabs[0]?.live).toBe(true);
    });
    await waitFor(() => {
      expect(document.querySelector("[data-testid='plain-file-viewer-csv-1']")).not.toBeNull();
    });
    expect(screen.queryByText("Preview not available for this file type")).toBeNull();
  });

  it("does not synthesize a tab for an unreadable file stored as other (zip)", async () => {
    seedDoc("zip-1", "other", "bundle.zip", "application/zip");
    useDocumentStore.setState({ activeDocumentId: "zip-1" });

    render(<DocPanel workspaceId="ws-test" workspaceName="Test" />);

    await new Promise((r) => setTimeout(r, 0));
    expect(useWorkspaceStore.getState().openTabs).toHaveLength(0);
  });

  it("no heal when activeDocumentId is null", async () => {
    seedDoc("doc-1", "docx");
    // activeDocumentId stays null

    render(<DocPanel workspaceId="ws-test" workspaceName="Test" />);

    await new Promise((r) => setTimeout(r, 0));
    expect(useWorkspaceStore.getState().openTabs).toHaveLength(0);
  });
});

describe("DocPanel reload-key remount (Sprint 3, F-1)", () => {
  it("bumping docReloadKeys for the active tab forces a fresh OnlyOfficeEditor mount", async () => {
    seedDoc("doc-1", "docx", "Strategy memo");
    useDocumentStore.setState({ activeDocumentId: "doc-1" });
    useWorkspaceStore.setState({
      openTabs: [
        {
          docId: "doc-1",
          format: "docx",
          openedAt: 1,
          lastActiveAt: 1,
          live: true,
        },
      ],
    });

    const { rerender } = render(<DocPanel workspaceId="ws-test" workspaceName="Test" />);

    let firstMountIndex: string | null = null;
    await waitFor(() => {
      firstMountIndex =
        document
          .querySelector("[data-testid='onlyoffice-editor-doc-1']")
          ?.getAttribute("data-mount-index") ?? null;
      expect(firstMountIndex).not.toBeNull();
    });

    // Simulate the reload button: bump the per-doc counter directly
    // (the same call doc-tabs.tsx's button makes) and re-render.
    useWorkspaceStore.getState().bumpDocReloadKey("doc-1");
    rerender(<DocPanel workspaceId="ws-test" workspaceName="Test" />);

    await waitFor(() => {
      const secondMountIndex = document
        .querySelector("[data-testid='onlyoffice-editor-doc-1']")
        ?.getAttribute("data-mount-index");
      // A different (higher) mount index proves React tore down the
      // old OnlyOfficeEditor instance and mounted a brand-new one —
      // not just a prop update on the same instance.
      expect(secondMountIndex).not.toBe(firstMountIndex);
    });
    expect(onlyOfficeMountCount).toBe(2);
  });

  it("bumping docReloadKeys for a DIFFERENT (inactive) tab does not remount the active one", async () => {
    seedDoc("doc-1", "docx", "Active doc");
    seedDoc("doc-2", "docx", "Other doc");
    useDocumentStore.setState({ activeDocumentId: "doc-1" });
    useWorkspaceStore.setState({
      openTabs: [
        { docId: "doc-1", format: "docx", openedAt: 1, lastActiveAt: 2, live: true },
        { docId: "doc-2", format: "docx", openedAt: 2, lastActiveAt: 1, live: true },
      ],
    });

    const { rerender } = render(<DocPanel workspaceId="ws-test" workspaceName="Test" />);

    let firstMountIndex: string | null = null;
    await waitFor(() => {
      firstMountIndex =
        document
          .querySelector("[data-testid='onlyoffice-editor-doc-1']")
          ?.getAttribute("data-mount-index") ?? null;
      expect(firstMountIndex).not.toBeNull();
    });

    useWorkspaceStore.getState().bumpDocReloadKey("doc-2");
    rerender(<DocPanel workspaceId="ws-test" workspaceName="Test" />);

    // Give any (incorrect) remount effect a tick to fire, then assert
    // the active tab's mount index is unchanged.
    await new Promise((r) => setTimeout(r, 0));
    const secondMountIndex = document
      .querySelector("[data-testid='onlyoffice-editor-doc-1']")
      ?.getAttribute("data-mount-index");
    expect(secondMountIndex).toBe(firstMountIndex);
  });
});

/**
 * Sprint M3-C (Bundle F) — pointerdown claims activePane="doc".
 *
 * Mirrors canvas-area.tsx's own pointerdown tracker (see
 * canvas-hidden-guards.test.tsx). This is the click-driven signal
 * onlyoffice-editor.tsx's focus-restore effect and canvas-area.tsx's
 * keydown gating both read via `activePane` — without it, clicking
 * from the canvas back into an already-open, already-foreground doc
 * panel (side-by-side) leaves nothing to re-run the restore.
 */
describe("DocPanel activePane tracking (Sprint M3-C, Bundle F)", () => {
  it('pointerdown on the panel root sets activePane to "doc"', async () => {
    seedDoc("doc-1", "docx", "Strategy memo");
    useDocumentStore.setState({ activeDocumentId: "doc-1" });
    useWorkspaceStore.setState({
      openTabs: [{ docId: "doc-1", format: "docx", openedAt: 1, lastActiveAt: 1, live: true }],
      activePane: "canvas",
    });

    render(<DocPanel workspaceId="ws-test" workspaceName="Test" />);
    await waitFor(() => {
      expect(document.querySelector("[data-testid='onlyoffice-editor-doc-1']")).not.toBeNull();
    });

    fireEvent.pointerDown(screen.getByTestId("document-panel"));

    expect(useWorkspaceStore.getState().activePane).toBe("doc");
  });
});

/**
 * S4 (C) — what the focus rule leans on.
 *
 * The rule HIDES a surface rather than closing it, and D4 makes the
 * document panel the place an analyst with no document lands. Both
 * claims are about what DocPanel renders, so they are pinned here
 * rather than inferred from the store.
 */
describe("DocPanel under the focus rule (S4 C)", () => {
  it("renders the new-document panel when the panel is open with no tabs (D4)", () => {
    useWorkspaceStore.setState({ openTabs: [], docPanelOpen: true });
    useDocumentStore.setState({ activeDocumentId: null });

    render(<DocPanel workspaceId="ws-test" workspaceName="Test" />);

    expect(screen.getByTestId("new-document-panel-mock")).toBeTruthy();
  });

  it("stays mounted but takes no space when the rule hides it (hidden, not closed)", async () => {
    seedDoc("doc-1", "docx", "Strategy memo");
    useDocumentStore.setState({ activeDocumentId: "doc-1" });
    useWorkspaceStore.setState({
      openTabs: [{ docId: "doc-1", format: "docx", openedAt: 1, lastActiveAt: 1, live: true }],
      docPanelOpen: false,
    });

    render(<DocPanel workspaceId="ws-test" workspaceName="Test" />);

    // The editor keeps its mount — re-showing the panel must not
    // cold-reload the document — while the panel itself paints nothing.
    await waitFor(() => {
      expect(document.querySelector("[data-testid='onlyoffice-editor-doc-1']")).not.toBeNull();
    });
    expect(screen.getByTestId("document-panel").style.display).toBe("none");
  });

  // Live bug 10-06 (#8): Moe open + a document with five tabs + canvas
  // hidden → the header Sources toggle showed the reader for a moment,
  // then it vanished. The panel's flex floor was its tab strip's
  // min-content, so it would not give the reader its column and the
  // reader (flex 0 1 auto; min-w-0) shrank to ~0px. jsdom has no
  // layout engine, so the contract is pinned on the class that
  // carries it; the geometry was reproduced in Chromium.
  it("can shrink below its tab strip's width, so a companion beside it keeps its column", async () => {
    const tabs: OpenTab[] = [];
    for (let i = 1; i <= 5; i++) {
      seedDoc(`doc-${i}`, "docx", `Document number ${i}`);
      tabs.push({ docId: `doc-${i}`, format: "docx", openedAt: i, lastActiveAt: i, live: true });
    }
    useDocumentStore.setState({ activeDocumentId: "doc-1" });
    useWorkspaceStore.setState({
      openTabs: tabs,
      docPanelOpen: true,
      canvasVisible: false,
      fullScreenEditor: false,
    });

    render(<DocPanel workspaceId="ws-test" workspaceName="Test" />);

    const panel = screen.getByTestId("document-panel");
    // Canvas hidden: the panel takes the rest of the row…
    expect(panel.style.flex).toBe("1 1 0%");
    // …and must be allowed to give it up to the reader.
    expect(panel.className.split(/\s+/)).toContain("min-w-0");
  });
});
