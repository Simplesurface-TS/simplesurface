/**
 * Tests for the workspace store's activeContext state machine and
 * Moe prompt staging (Pass 14).
 *
 * activeContext is load-bearing for the Pass-1 Moe fix — a regression
 * here means "Ask Moe about this table" goes back to losing its
 * block-id on follow-up turns.
 *
 * stagedMoePrompt is load-bearing for the Pass 14 discipline: Moe
 * never auto-runs. Prompts supplied by call sites land in the
 * textarea for review, not on the wire. If this regresses, callers
 * will start triggering runs the user never confirmed.
 */

/**
 * @vitest-environment jsdom
 *
 * The editorPanelWidth tests (Pass 17) exercise window.localStorage
 * and window.innerWidth, which need a DOM. Store tests for
 * activeContext / stagedMoePrompt don't technically need the DOM but
 * share the file — running the whole suite under jsdom keeps setup
 * simple and only costs a few ms.
 */

import { afterAll, afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";
import {
  MAX_LIVE_OFFICE_TABS,
  MAX_LIVE_SIMPLEDOC_TABS,
  useWorkspaceStore,
  migrateLegacyMoePanelTab,
  dropWorkspaceLayout,
  loadWorkspaceLayout,
  type OpenTab,
  type PersistedWorkspaceLayout,
} from "./workspace-store";
import { useDocumentStore } from "./document-store";
import { useSessionsStore } from "./sessions-store";

describe("workspace-store activeContext", () => {
  beforeEach(() => {
    // Reset the store between tests by calling the public API.
    useWorkspaceStore.setState({
      sidebarCollapsed: false,
      moePanelOpen: false,
      docPanelOpen: false,
      darkMode: false,
      editorPanelWidth: null,
      fullScreenEditor: false,
      stagedMoePrompt: null,
      activeContext: null,
      pendingDocxImport: null,
      fullPageFile: null,
    });
  });

  test("starts with no active context (workspace-level default)", () => {
    expect(useWorkspaceStore.getState().activeContext).toBeNull();
  });

  test("setActiveContext persists scope across reads", () => {
    const { setActiveContext } = useWorkspaceStore.getState();
    setActiveContext({ source: "block", blockId: "abc", label: "Table — Revenue" });

    const ctx = useWorkspaceStore.getState().activeContext;
    expect(ctx).not.toBeNull();
    expect(ctx?.source).toBe("block");
    expect(ctx?.blockId).toBe("abc");
    expect(ctx?.label).toBe("Table — Revenue");
  });

  test("clearActiveContext resets scope to null", () => {
    const { setActiveContext, clearActiveContext } = useWorkspaceStore.getState();
    setActiveContext({ source: "document", label: "Active document" });
    expect(useWorkspaceStore.getState().activeContext).not.toBeNull();

    clearActiveContext();
    expect(useWorkspaceStore.getState().activeContext).toBeNull();
  });

  test("openMoeWithContext opens the panel and sets scope", () => {
    const { openMoeWithContext } = useWorkspaceStore.getState();
    openMoeWithContext({ source: "pdf", pdfFileId: "file-1", label: "PDF — foo.pdf" });

    const state = useWorkspaceStore.getState();
    expect(state.moePanelOpen).toBe(true);
    expect(state.activeContext?.source).toBe("pdf");
    expect(state.activeContext?.pdfFileId).toBe("file-1");
  });

  test("toggleMoePanel closes panel AND resets scope to workspace-level", () => {
    const { openMoeWithContext, toggleMoePanel } = useWorkspaceStore.getState();
    openMoeWithContext({ source: "block", blockId: "x", label: "Table — X" });
    expect(useWorkspaceStore.getState().moePanelOpen).toBe(true);
    expect(useWorkspaceStore.getState().activeContext?.source).toBe("block");

    // Close
    toggleMoePanel();
    expect(useWorkspaceStore.getState().moePanelOpen).toBe(false);
    // Scope should reset so next open doesn't carry stale block id.
    expect(useWorkspaceStore.getState().activeContext).toBeNull();
  });

  test("switching scope from block to document replaces, not appends", () => {
    const { setActiveContext } = useWorkspaceStore.getState();
    setActiveContext({ source: "block", blockId: "a", label: "Block A" });
    setActiveContext({ source: "document", label: "Active doc" });

    const ctx = useWorkspaceStore.getState().activeContext;
    expect(ctx?.source).toBe("document");
    expect(ctx?.blockId).toBeUndefined();
  });
});

describe("workspace-store stagedMoePrompt (Pass 14)", () => {
  beforeEach(() => {
    useWorkspaceStore.setState({
      sidebarCollapsed: false,
      moePanelOpen: false,
      docPanelOpen: false,
      darkMode: false,
      editorPanelWidth: null,
      fullScreenEditor: false,
      stagedMoePrompt: null,
      activeContext: null,
      pendingDocxImport: null,
      fullPageFile: null,
    });
  });

  test("openMoeWithContext without a prompt leaves stagedMoePrompt null", () => {
    // Default case: clicking Ask Moe on a block opens the panel with
    // scope set but no pre-fill. User types their own prompt.
    const { openMoeWithContext } = useWorkspaceStore.getState();
    openMoeWithContext({ source: "block", blockId: "b1", label: "Block — B1" });

    expect(useWorkspaceStore.getState().stagedMoePrompt).toBeNull();
    expect(useWorkspaceStore.getState().moePanelOpen).toBe(true);
  });

  test("openMoeWithContext with a prompt stages it for review", () => {
    // Pass 14 semantics: prompt text is seeded into the input for
    // the user to review/edit before pressing Send. It is NOT sent.
    const { openMoeWithContext } = useWorkspaceStore.getState();
    openMoeWithContext(
      { source: "document", label: "Active document" },
      "Summarize the current document."
    );

    const { stagedMoePrompt, activeContext } = useWorkspaceStore.getState();
    expect(stagedMoePrompt?.prompt).toBe("Summarize the current document.");
    expect(activeContext?.source).toBe("document");
  });

  test("staged prompt carries the blockId through to the panel", () => {
    // sendMessage eventually reads activeContext.blockId, but the
    // staged prompt also keeps a local blockId for trigger-hint
    // re-passing when the user hits Send. Keep them consistent.
    const { openMoeWithContext } = useWorkspaceStore.getState();
    openMoeWithContext(
      { source: "block", blockId: "block-42", label: "Table — 42" },
      "Extract entities from this table."
    );

    expect(useWorkspaceStore.getState().stagedMoePrompt?.blockId).toBe("block-42");
  });

  test("clearStagedPrompt empties the slot after consumption", () => {
    // The panel calls clearStagedPrompt once it has moved the prompt
    // into its local input state. Prevents a stale prompt from re-
    // populating the textarea on unrelated rerenders.
    const { openMoeWithContext, clearStagedPrompt } = useWorkspaceStore.getState();
    openMoeWithContext({ source: "workspace", label: "ws" }, "hello");
    expect(useWorkspaceStore.getState().stagedMoePrompt).not.toBeNull();

    clearStagedPrompt();
    expect(useWorkspaceStore.getState().stagedMoePrompt).toBeNull();
  });

  test("legacy openMoeWithPrompt stages, not fires", () => {
    // The legacy entry still exists for the block-id-inference path,
    // but Pass 14 aligns its behavior with openMoeWithContext: the
    // prompt is staged, never auto-run. Regression here would re-
    // introduce the auto-fire class of bug this pass was written to
    // eliminate.
    const { openMoeWithPrompt } = useWorkspaceStore.getState();
    openMoeWithPrompt({ prompt: "legacy prompt text", blockId: "legacy-b" });

    const { stagedMoePrompt, activeContext, moePanelOpen } = useWorkspaceStore.getState();
    expect(moePanelOpen).toBe(true);
    expect(stagedMoePrompt?.prompt).toBe("legacy prompt text");
    expect(activeContext?.source).toBe("block");
    expect(activeContext?.blockId).toBe("legacy-b");
  });
});

describe("workspace-store editorPanelWidth (Pass 17)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useWorkspaceStore.setState({
      sidebarCollapsed: false,
      moePanelOpen: false,
      docPanelOpen: false,
      darkMode: false,
      editorPanelWidth: null,
      fullScreenEditor: false,
      stagedMoePrompt: null,
      activeContext: null,
      pendingDocxImport: null,
      fullPageFile: null,
    });
  });

  test("setEditorPanelWidth with a valid number persists clamped px", () => {
    // In a jsdom environment window.innerWidth defaults to 1024, so
    // 0.8 * 1024 = 819.2 → ceiling of 819.
    const { setEditorPanelWidth } = useWorkspaceStore.getState();
    setEditorPanelWidth(620);

    expect(useWorkspaceStore.getState().editorPanelWidth).toBe(620);
    expect(window.localStorage.getItem("blitz:editor-panel-width-v1")).toBe("620");
  });

  test("setEditorPanelWidth floors at the minimum (480)", () => {
    const { setEditorPanelWidth } = useWorkspaceStore.getState();
    setEditorPanelWidth(200);

    // Regression guard: if someone lowers the min, OnlyOffice
    // renders toolbar-only with no visible page. Sprint 34
    // (Layout v2) lowered the floor from 600 -> 480 so the
    // restored side-by-side split fits a 13" laptop (1366px).
    expect(useWorkspaceStore.getState().editorPanelWidth).toBe(480);
    expect(window.localStorage.getItem("blitz:editor-panel-width-v1")).toBe("480");
  });

  test("setEditorPanelWidth ceilings at 80vw so the panel can't eat the whole window", () => {
    // jsdom innerWidth is 1024; 80vw = 819.2 → 819.
    const { setEditorPanelWidth } = useWorkspaceStore.getState();
    setEditorPanelWidth(5000);

    const stored = useWorkspaceStore.getState().editorPanelWidth;
    expect(stored).toBeLessThanOrEqual(Math.floor(window.innerWidth * 0.8) + 1);
    expect(stored).toBeGreaterThanOrEqual(480);
  });

  test("setEditorPanelWidth(null) clears in-memory + localStorage (reset to default)", () => {
    const { setEditorPanelWidth } = useWorkspaceStore.getState();
    setEditorPanelWidth(600);
    expect(window.localStorage.getItem("blitz:editor-panel-width-v1")).toBe("600");

    setEditorPanelWidth(null);
    expect(useWorkspaceStore.getState().editorPanelWidth).toBeNull();
    expect(window.localStorage.getItem("blitz:editor-panel-width-v1")).toBeNull();
  });

  test("corrupt stored value would not rehydrate as a sub-minimum width", () => {
    // Simulate a save that somehow landed under the minimum (user
    // pre-minimum version, browser extension, corrupted JSON). The
    // store's hydration must drop it, not rehydrate an unusable
    // panel. We verify the loader indirectly via setState + the
    // behavior the store promises.
    window.localStorage.setItem("blitz:editor-panel-width-v1", "150");
    // Re-read via the setter roundtrip (closest test to hydration
    // without a full import re-run).
    const { setEditorPanelWidth } = useWorkspaceStore.getState();
    setEditorPanelWidth(150);
    // Sprint 34 (Layout v2): the floor was lowered from 600 -> 480
    // to fit the 13" laptop (1366px) restored side-by-side split.
    expect(useWorkspaceStore.getState().editorPanelWidth).toBe(480);
  });
});

// 2026-05-15 — sidebarWidth slice. Mirrors the editorPanelWidth contract:
// null = use default (256), persisted values clamp to [200, 480].
describe("workspace-store sidebarWidth (drag-resize)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useWorkspaceStore.setState({ sidebarWidth: null });
  });

  test("starts at null (use the 256px default)", () => {
    expect(useWorkspaceStore.getState().sidebarWidth).toBeNull();
  });

  test("setSidebarWidth with a valid number persists clamped px", () => {
    const { setSidebarWidth } = useWorkspaceStore.getState();
    setSidebarWidth(320);

    expect(useWorkspaceStore.getState().sidebarWidth).toBe(320);
    expect(window.localStorage.getItem("blitz:sidebar-width-v1")).toBe("320");
  });

  test("setSidebarWidth floors at 200px", () => {
    const { setSidebarWidth } = useWorkspaceStore.getState();
    setSidebarWidth(120);

    expect(useWorkspaceStore.getState().sidebarWidth).toBe(200);
    expect(window.localStorage.getItem("blitz:sidebar-width-v1")).toBe("200");
  });

  test("setSidebarWidth ceilings at 480px so the rail can't eat the row", () => {
    const { setSidebarWidth } = useWorkspaceStore.getState();
    setSidebarWidth(900);

    expect(useWorkspaceStore.getState().sidebarWidth).toBe(480);
    expect(window.localStorage.getItem("blitz:sidebar-width-v1")).toBe("480");
  });

  test("setSidebarWidth(null) clears in-memory + localStorage (reset to default)", () => {
    const { setSidebarWidth } = useWorkspaceStore.getState();
    setSidebarWidth(300);
    expect(window.localStorage.getItem("blitz:sidebar-width-v1")).toBe("300");

    setSidebarWidth(null);
    expect(useWorkspaceStore.getState().sidebarWidth).toBeNull();
    expect(window.localStorage.getItem("blitz:sidebar-width-v1")).toBeNull();
  });

  test("setSidebarWidth rounds fractional inputs", () => {
    const { setSidebarWidth } = useWorkspaceStore.getState();
    setSidebarWidth(287.6);
    expect(useWorkspaceStore.getState().sidebarWidth).toBe(288);
  });
});

// 2026-05-15 — moePromptHeight slice. Mirrors the editorPanelWidth
// contract: null = use default (72), persisted values clamp to [72, 360].
describe("workspace-store moePromptHeight (drag-resize)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useWorkspaceStore.setState({ moePromptHeight: null });
  });

  test("starts at null (use the 72px default)", () => {
    expect(useWorkspaceStore.getState().moePromptHeight).toBeNull();
  });

  test("setMoePromptHeight with a valid number persists clamped px", () => {
    const { setMoePromptHeight } = useWorkspaceStore.getState();
    setMoePromptHeight(180);

    expect(useWorkspaceStore.getState().moePromptHeight).toBe(180);
    expect(window.localStorage.getItem("blitz:moe-prompt-height-v1")).toBe("180");
  });

  test("setMoePromptHeight floors at 72px", () => {
    const { setMoePromptHeight } = useWorkspaceStore.getState();
    setMoePromptHeight(40);

    expect(useWorkspaceStore.getState().moePromptHeight).toBe(72);
    expect(window.localStorage.getItem("blitz:moe-prompt-height-v1")).toBe("72");
  });

  test("setMoePromptHeight ceilings at 360px", () => {
    const { setMoePromptHeight } = useWorkspaceStore.getState();
    setMoePromptHeight(500);

    expect(useWorkspaceStore.getState().moePromptHeight).toBe(360);
    expect(window.localStorage.getItem("blitz:moe-prompt-height-v1")).toBe("360");
  });

  test("setMoePromptHeight(null) clears in-memory + localStorage", () => {
    const { setMoePromptHeight } = useWorkspaceStore.getState();
    setMoePromptHeight(200);
    expect(window.localStorage.getItem("blitz:moe-prompt-height-v1")).toBe("200");

    setMoePromptHeight(null);
    expect(useWorkspaceStore.getState().moePromptHeight).toBeNull();
    expect(window.localStorage.getItem("blitz:moe-prompt-height-v1")).toBeNull();
  });

  test("setMoePromptHeight rounds fractional inputs", () => {
    const { setMoePromptHeight } = useWorkspaceStore.getState();
    setMoePromptHeight(140.6);
    expect(useWorkspaceStore.getState().moePromptHeight).toBe(141);
  });
});

describe("workspace-store fullScreenEditor (Pass 18)", () => {
  beforeEach(() => {
    useWorkspaceStore.setState({
      sidebarCollapsed: false,
      moePanelOpen: false,
      docPanelOpen: false,
      darkMode: false,
      editorPanelWidth: null,
      fullScreenEditor: false,
      stagedMoePrompt: null,
      activeContext: null,
      pendingDocxImport: null,
      fullPageFile: null,
    });
  });

  test("starts with full-screen off", () => {
    expect(useWorkspaceStore.getState().fullScreenEditor).toBe(false);
  });

  test("setFullScreenEditor(true) also opens the doc panel if it's closed", () => {
    // "Full-screen with no editor" is a nonsensical state; the setter
    // resolves that by implicitly opening the doc panel when entering
    // full-screen. Matches the user intent of "go full-screen on
    // whatever doc I'm editing" — if there isn't one, start one.
    const { setFullScreenEditor } = useWorkspaceStore.getState();
    setFullScreenEditor(true);

    const state = useWorkspaceStore.getState();
    expect(state.fullScreenEditor).toBe(true);
    expect(state.docPanelOpen).toBe(true);
  });

  test("setFullScreenEditor(false) exits without closing the panel", () => {
    // Exit path: user is just leaving full-screen, panel stays open
    // so they can keep editing at the normal split layout.
    const { setFullScreenEditor } = useWorkspaceStore.getState();
    setFullScreenEditor(true);
    setFullScreenEditor(false);

    const state = useWorkspaceStore.getState();
    expect(state.fullScreenEditor).toBe(false);
    expect(state.docPanelOpen).toBe(true);
  });

  test("toggleFullScreenEditor flips the flag and auto-opens the panel", () => {
    const { toggleFullScreenEditor } = useWorkspaceStore.getState();
    toggleFullScreenEditor();
    expect(useWorkspaceStore.getState().fullScreenEditor).toBe(true);
    expect(useWorkspaceStore.getState().docPanelOpen).toBe(true);

    toggleFullScreenEditor();
    expect(useWorkspaceStore.getState().fullScreenEditor).toBe(false);
    expect(useWorkspaceStore.getState().docPanelOpen).toBe(true);
  });

  test("closing the doc panel also exits full-screen (no orphan mode)", () => {
    // If the user hits the X to close the doc panel while in full-
    // screen, full-screen has to exit too — otherwise the chrome
    // would keep the sidebar + canvas hidden with nothing to show.
    const { setFullScreenEditor, setDocPanelOpen } = useWorkspaceStore.getState();
    setFullScreenEditor(true);
    expect(useWorkspaceStore.getState().fullScreenEditor).toBe(true);

    setDocPanelOpen(false);
    expect(useWorkspaceStore.getState().fullScreenEditor).toBe(false);
    expect(useWorkspaceStore.getState().docPanelOpen).toBe(false);
  });

  // S4 (D16) — full-screen hides the header, the sidebar and Moe by
  // RENDER (each of those components reads `fullScreenEditor`), never by
  // writing their flags. That is what makes leaving full-screen restore
  // the row the analyst had, and it keeps the mode out of the persisted
  // layout, which is written from these same flags.
  test("entering and leaving full-screen leaves the row's own flags untouched", () => {
    useWorkspaceStore.setState({
      moePanelOpen: true,
      docPanelOpen: true,
      canvasVisible: false,
      sidebarCollapsed: false,
    });
    const { toggleFullScreenEditor } = useWorkspaceStore.getState();

    toggleFullScreenEditor();
    let s = useWorkspaceStore.getState();
    expect(s.fullScreenEditor).toBe(true);
    expect(s.moePanelOpen).toBe(true);
    expect(s.sidebarCollapsed).toBe(false);
    expect(s.canvasVisible).toBe(false);

    toggleFullScreenEditor();
    s = useWorkspaceStore.getState();
    expect(s.fullScreenEditor).toBe(false);
    expect(s.moePanelOpen).toBe(true);
    expect(s.docPanelOpen).toBe(true);
    expect(s.sidebarCollapsed).toBe(false);
    expect(s.canvasVisible).toBe(false);
  });

  test("toggleDocPanel closing also exits full-screen", () => {
    const { setFullScreenEditor, toggleDocPanel } = useWorkspaceStore.getState();
    useWorkspaceStore.setState({ docPanelOpen: true });
    setFullScreenEditor(true);

    toggleDocPanel(); // close
    expect(useWorkspaceStore.getState().docPanelOpen).toBe(false);
    expect(useWorkspaceStore.getState().fullScreenEditor).toBe(false);
  });
});

/**
 * Sprint 31 (A.1) — open-tabs slice tests.
 *
 * Cover the three actions (openTab/activateTab/closeTab) plus the
 * quota + LRU + live-cap eviction rules. The cross-store call into
 * useDocumentStore.switchTo is exercised indirectly by stubbing
 * docsById entries so switchTo accepts the docId; we don't assert
 * against switchTo itself (that's a document-store concern).
 */
describe("workspace-store openTabs slice (Sprint 31 A.1)", () => {
  beforeEach(() => {
    // Reset workspace store.
    useWorkspaceStore.setState({
      sidebarCollapsed: false,
      moePanelOpen: false,
      docPanelOpen: false,
      darkMode: false,
      editorPanelWidth: null,
      fullScreenEditor: false,
      stagedMoePrompt: null,
      activeContext: null,
      pendingDocxImport: null,
      fullPageFile: null,
      openTabs: [],
    });
    // Stub document-store with placeholder docs so switchTo accepts
    // the ids the tests use. switchTo guards on docsById membership;
    // without these stubs the cross-store call would silently no-op
    // (which doesn't break the workspace-store assertions, but
    // matches realistic call-site flow).
    useDocumentStore.setState({
      workspaceId: "ws-1",
      docsById: {
        "doc-a": stubDoc("doc-a", "docx"),
        "doc-b": stubDoc("doc-b", "docx"),
        "doc-c": stubDoc("doc-c", "docx"),
        "doc-d": stubDoc("doc-d", "docx"),
        "doc-e": stubDoc("doc-e", "docx"),
        "doc-f": stubDoc("doc-f", "docx"),
        ...stubDocs("pdf", 12, "pdf"),
        // S4 (B1) — enough of each kind to open a dozen tabs.
        ...stubDocs("many", 12, "docx"),
        ...stubDocs("sd", 6, "simpledoc"),
      },
      docOrder: [],
      activeDocumentId: null,
      isLoaded: true,
      fetchStatus: "ok",
    });
  });

  test("openTab on an empty list adds one live tab and opens the doc panel", () => {
    const { openTab } = useWorkspaceStore.getState();
    openTab("doc-a", "docx");

    const state = useWorkspaceStore.getState();
    expect(state.openTabs).toHaveLength(1);
    expect(state.openTabs[0]?.docId).toBe("doc-a");
    expect(state.openTabs[0]?.format).toBe("docx");
    expect(state.openTabs[0]?.live).toBe(true);
    expect(state.openTabs[0]?.openedAt).toBeGreaterThan(0);
    expect(state.openTabs[0]?.lastActiveAt).toBe(state.openTabs[0]?.openedAt);
    expect(state.docPanelOpen).toBe(true);
    // Cross-store side effect: doc-store's active doc tracks the tab.
    expect(useDocumentStore.getState().activeDocumentId).toBe("doc-a");
  });

  test("openTab dedupes — opening the same docId twice does not duplicate", () => {
    const { openTab } = useWorkspaceStore.getState();
    openTab("doc-a", "docx");
    openTab("doc-a", "docx");

    expect(useWorkspaceStore.getState().openTabs).toHaveLength(1);
    expect(useWorkspaceStore.getState().openTabs[0]?.docId).toBe("doc-a");
  });

  test("openTab silently ignores image and other formats (no inline editor)", () => {
    const { openTab } = useWorkspaceStore.getState();
    openTab("img-1", "image");
    openTab("misc-1", "other");

    const state = useWorkspaceStore.getState();
    expect(state.openTabs).toHaveLength(0);
    // Doc panel should NOT have been opened either — full no-op.
    expect(state.docPanelOpen).toBe(false);
  });

  test("openTab gives a plain file stored as other (CSV, TSV, JSON, text, markdown) a live tab", () => {
    useDocumentStore.setState((s) => ({
      docsById: {
        ...s.docsById,
        "csv-1": { ...stubDoc("csv-1", "other"), title: "Orbit price list.csv" },
        "md-1": { ...stubDoc("md-1", "other"), title: "Notes", mimeType: "text/markdown" },
        "zip-1": { ...stubDoc("zip-1", "other"), title: "bundle.zip" },
      },
    }));
    const { openTab } = useWorkspaceStore.getState();
    openTab("csv-1", "other");
    openTab("md-1", "other");
    openTab("zip-1", "other");

    const state = useWorkspaceStore.getState();
    expect(state.openTabs.map((t) => t.docId)).toEqual(["csv-1", "md-1"]);
    expect(state.openTabs.every((t) => t.live)).toBe(true);
    expect(state.docPanelOpen).toBe(true);
    // The last plain file opened is the active document; the zip never took over.
    expect(useDocumentStore.getState().activeDocumentId).toBe("md-1");
  });

  test("reconcileOpenTabsWithDocuments keeps a plain file's tab", () => {
    useDocumentStore.setState((s) => ({
      docsById: {
        ...s.docsById,
        "csv-1": { ...stubDoc("csv-1", "other"), title: "Orbit price list.csv" },
      },
    }));
    const { openTab, reconcileOpenTabsWithDocuments } = useWorkspaceStore.getState();
    openTab("doc-a", "docx");
    openTab("csv-1", "other");

    reconcileOpenTabsWithDocuments();

    expect(useWorkspaceStore.getState().openTabs.map((t) => t.docId)).toEqual(["doc-a", "csv-1"]);
  });

  test("S4 (B1): opening twelve documents keeps twelve tabs — nothing is evicted", () => {
    // Pre-S4 a per-class quota silently dropped the LRU tab at five
    // documents. Opening a document now never removes another tab;
    // only liveness is bounded (three office editors stay mounted).
    const { openTab } = useWorkspaceStore.getState();

    // Fake timers so each open advances "now" monotonically; without
    // this, two synchronous Date.now() calls in the same ms could
    // leave the LRU pick ambiguous.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-06T00:00:00Z"));

    const ids = Array.from({ length: 12 }, (_, i) => `many-${i + 1}`);
    for (const id of ids) {
      openTab(id, "docx");
      vi.advanceTimersByTime(1000);
    }

    vi.useRealTimers();

    const state = useWorkspaceStore.getState();
    expect(state.openTabs).toHaveLength(12);
    expect(state.openTabs.map((t) => t.docId)).toEqual(ids);
    // The first-opened one is still in the strip — cold, not gone.
    expect(state.openTabs[0]?.live).toBe(false);
    expect(state.openTabs.filter((t) => t.live)).toHaveLength(MAX_LIVE_OFFICE_TABS);
  });

  test("S4 (B1): opening twelve PDFs keeps twelve tabs, all live; doc tabs unaffected", () => {
    const { openTab } = useWorkspaceStore.getState();

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-06T00:00:00Z"));

    // Open one doc tab first to verify it survives alongside the PDFs.
    openTab("doc-a", "docx");
    vi.advanceTimersByTime(1000);

    for (let i = 1; i <= 12; i++) {
      openTab(`pdf-${i}`, "pdf");
      vi.advanceTimersByTime(1000);
    }

    vi.useRealTimers();

    const state = useWorkspaceStore.getState();
    const pdfTabs = state.openTabs.filter((t) => t.format === "pdf");
    const docTabs = state.openTabs.filter((t) => t.format === "docx");

    expect(pdfTabs).toHaveLength(12);
    // PDFs mount nothing while hidden — none of them is ever demoted.
    expect(pdfTabs.every((t) => t.live)).toBe(true);
    expect(docTabs).toHaveLength(1);
    expect(docTabs[0]?.docId).toBe("doc-a");
  });

  test("openTab live cap (office only): opening 4 docx demotes the LRU to cold (last 3 stay live)", () => {
    const { openTab } = useWorkspaceStore.getState();

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-06T00:00:00Z"));

    openTab("doc-a", "docx");
    vi.advanceTimersByTime(1000);
    openTab("doc-b", "docx");
    vi.advanceTimersByTime(1000);
    openTab("doc-c", "docx");
    vi.advanceTimersByTime(1000);
    openTab("doc-d", "docx");

    vi.useRealTimers();

    const state = useWorkspaceStore.getState();
    expect(state.openTabs).toHaveLength(4);
    const live = state.openTabs.filter((t) => t.live);
    const cold = state.openTabs.filter((t) => !t.live);
    expect(live).toHaveLength(MAX_LIVE_OFFICE_TABS);
    expect(cold).toHaveLength(1);
    // doc-a was the LRU live office tab → demoted to cold.
    expect(cold[0]?.docId).toBe("doc-a");
  });

  test("openTab live cap: PDFs are never demoted (5 PDFs all stay live)", () => {
    // PDFs render through a lightweight viewer (no WebSocket, no
    // collab doc model), so the live cap that protects against
    // heavy OnlyOffice iframe stacks doesn't apply. Opening 5 PDFs
    // — well above MAX_LIVE_OFFICE_TABS=3 — should leave all five
    // live (none demoted to cold).
    const { openTab } = useWorkspaceStore.getState();

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-06T00:00:00Z"));

    for (const id of ["pdf-1", "pdf-2", "pdf-3", "pdf-4", "pdf-5"]) {
      openTab(id, "pdf");
      vi.advanceTimersByTime(1000);
    }

    vi.useRealTimers();

    const state = useWorkspaceStore.getState();
    expect(state.openTabs).toHaveLength(5);
    expect(state.openTabs.every((t) => t.live)).toBe(true);
  });

  test("openTab live cap: PDFs don't count against the office cap (3 office + many PDFs all live)", () => {
    // Mixed session: open 3 office tabs (at the cap), then open
    // several PDFs. All office tabs stay live AND all PDFs go live —
    // PDFs don't compete with office tabs for live slots.
    const { openTab } = useWorkspaceStore.getState();

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-06T00:00:00Z"));

    openTab("doc-a", "docx");
    vi.advanceTimersByTime(1000);
    openTab("doc-b", "docx");
    vi.advanceTimersByTime(1000);
    openTab("doc-c", "docx");
    vi.advanceTimersByTime(1000);
    openTab("pdf-1", "pdf");
    vi.advanceTimersByTime(1000);
    openTab("pdf-2", "pdf");
    vi.advanceTimersByTime(1000);
    openTab("pdf-3", "pdf");

    vi.useRealTimers();

    const state = useWorkspaceStore.getState();
    expect(state.openTabs).toHaveLength(6);
    expect(state.openTabs.every((t) => t.live)).toBe(true);
  });

  test("openTab live cap: opening a 4th office tab while PDFs are live demotes the LRU office (PDFs untouched)", () => {
    // Regression guard: an earlier version counted ALL live tabs
    // against MAX_LIVE_TABS, so opening a PDF when 3 office tabs
    // were live would either demote an office tab (bad) or block
    // the PDF from going live. This test pins the correct shape —
    // PDFs are out of the equation entirely.
    const { openTab } = useWorkspaceStore.getState();

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-06T00:00:00Z"));

    openTab("doc-a", "docx");
    vi.advanceTimersByTime(1000);
    openTab("pdf-1", "pdf");
    vi.advanceTimersByTime(1000);
    openTab("doc-b", "docx");
    vi.advanceTimersByTime(1000);
    openTab("pdf-2", "pdf");
    vi.advanceTimersByTime(1000);
    openTab("doc-c", "docx");
    vi.advanceTimersByTime(1000);
    // 4th office tab — should demote doc-a (LRU office) only.
    openTab("doc-d", "docx");

    vi.useRealTimers();

    const state = useWorkspaceStore.getState();
    const byId = Object.fromEntries(state.openTabs.map((t) => [t.docId, t]));
    expect(byId["doc-a"]?.live).toBe(false);
    expect(byId["doc-b"]?.live).toBe(true);
    expect(byId["doc-c"]?.live).toBe(true);
    expect(byId["doc-d"]?.live).toBe(true);
    // Both PDFs stay live — never candidates for demotion.
    expect(byId["pdf-1"]?.live).toBe(true);
    expect(byId["pdf-2"]?.live).toBe(true);
  });

  // ── S4 (B2) — simple.doc live cap (one websocket per live editor) ──

  test("openTab live cap: opening a 5th simple.doc demotes the LRU to cold (last 4 stay live)", () => {
    const { openTab } = useWorkspaceStore.getState();

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-06T00:00:00Z"));

    for (let i = 1; i <= 5; i++) {
      openTab(`sd-${i}`, "simpledoc");
      vi.advanceTimersByTime(1000);
    }

    vi.useRealTimers();

    const state = useWorkspaceStore.getState();
    expect(state.openTabs).toHaveLength(5);
    const live = state.openTabs.filter((t) => t.live);
    const cold = state.openTabs.filter((t) => !t.live);
    expect(live).toHaveLength(MAX_LIVE_SIMPLEDOC_TABS);
    expect(cold).toHaveLength(1);
    // sd-1 was the LRU live simple.doc → its socket is the one dropped.
    expect(cold[0]?.docId).toBe("sd-1");
  });

  test("activateTab on a cold simple.doc promotes it and demotes the LRU live simple.doc", () => {
    const { openTab, activateTab } = useWorkspaceStore.getState();

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-06T00:00:00Z"));

    for (let i = 1; i <= 5; i++) {
      openTab(`sd-${i}`, "simpledoc");
      vi.advanceTimersByTime(1000);
    }
    // After this: sd-1 cold; sd-2..sd-5 live (sd-2 is LRU live).

    activateTab("sd-1");

    vi.useRealTimers();

    const byId = Object.fromEntries(useWorkspaceStore.getState().openTabs.map((t) => [t.docId, t]));
    expect(byId["sd-1"]?.live).toBe(true);
    // Never the tab we just promoted; the LRU among the others.
    expect(byId["sd-2"]?.live).toBe(false);
    expect(byId["sd-3"]?.live).toBe(true);
    expect(byId["sd-4"]?.live).toBe(true);
    expect(byId["sd-5"]?.live).toBe(true);
    expect(useDocumentStore.getState().activeDocumentId).toBe("sd-1");
  });

  test("live caps are per class: 3 office + 4 simple.docs + PDFs are all live at once", () => {
    // The two caps are independent — an open simple.doc never costs an
    // OnlyOffice editor its slot, and PDFs are in neither class.
    const { openTab } = useWorkspaceStore.getState();

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-06T00:00:00Z"));

    for (const id of ["doc-a", "doc-b", "doc-c"]) {
      openTab(id, "docx");
      vi.advanceTimersByTime(1000);
    }
    for (let i = 1; i <= 4; i++) {
      openTab(`sd-${i}`, "simpledoc");
      vi.advanceTimersByTime(1000);
    }
    for (let i = 1; i <= 3; i++) {
      openTab(`pdf-${i}`, "pdf");
      vi.advanceTimersByTime(1000);
    }

    vi.useRealTimers();

    const state = useWorkspaceStore.getState();
    expect(state.openTabs).toHaveLength(10);
    expect(state.openTabs.every((t) => t.live)).toBe(true);
  });

  test("a 5th simple.doc demotes a simple.doc, never an office tab (and vice versa)", () => {
    const { openTab } = useWorkspaceStore.getState();

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-06T00:00:00Z"));

    // Oldest tab in the strip is an office one — the wrong answer if
    // the caps ever got merged into a single live budget.
    openTab("doc-a", "docx");
    vi.advanceTimersByTime(1000);
    for (let i = 1; i <= 5; i++) {
      openTab(`sd-${i}`, "simpledoc");
      vi.advanceTimersByTime(1000);
    }

    vi.useRealTimers();

    const byId = Object.fromEntries(useWorkspaceStore.getState().openTabs.map((t) => [t.docId, t]));
    expect(byId["doc-a"]?.live).toBe(true);
    expect(byId["sd-1"]?.live).toBe(false);
    expect(byId["sd-5"]?.live).toBe(true);
  });

  test("activateTab: promoting a cold PDF doesn't demote any office tab", () => {
    // Mirror the office-cap test but with the cold tab being a PDF.
    // Promoting it to live should NOT trigger any demotion since
    // PDFs don't contribute to the live-office count.
    const { openTab, activateTab } = useWorkspaceStore.getState();

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-06T00:00:00Z"));

    // Set up: 3 live office tabs (at the cap) + one cold PDF.
    openTab("doc-a", "docx");
    vi.advanceTimersByTime(1000);
    openTab("doc-b", "docx");
    vi.advanceTimersByTime(1000);
    openTab("doc-c", "docx");
    vi.advanceTimersByTime(1000);
    // Manually inject a cold PDF (simulating a persisted state where a
    // PDF was demoted before the fix, or simply opened cold for any
    // reason). The store accepts the seeded shape directly.
    useWorkspaceStore.setState({
      openTabs: [
        ...useWorkspaceStore.getState().openTabs,
        {
          docId: "pdf-1",
          format: "pdf",
          openedAt: Date.now(),
          lastActiveAt: Date.now(),
          live: false,
        },
      ],
    });
    vi.advanceTimersByTime(1000);

    activateTab("pdf-1");

    vi.useRealTimers();

    const state = useWorkspaceStore.getState();
    const byId = Object.fromEntries(state.openTabs.map((t) => [t.docId, t]));
    expect(byId["pdf-1"]?.live).toBe(true);
    // All three office tabs stay live — the PDF promotion doesn't
    // compete with them for live slots.
    expect(byId["doc-a"]?.live).toBe(true);
    expect(byId["doc-b"]?.live).toBe(true);
    expect(byId["doc-c"]?.live).toBe(true);
  });

  test("activateTab on a cold tab promotes it to live and demotes the LRU live tab", () => {
    const { openTab, activateTab } = useWorkspaceStore.getState();

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-06T00:00:00Z"));

    openTab("doc-a", "docx");
    vi.advanceTimersByTime(1000);
    openTab("doc-b", "docx");
    vi.advanceTimersByTime(1000);
    openTab("doc-c", "docx");
    vi.advanceTimersByTime(1000);
    openTab("doc-d", "docx");
    vi.advanceTimersByTime(1000);
    // After this: doc-a cold, doc-b/c/d live (b is now LRU live).

    activateTab("doc-a");

    vi.useRealTimers();

    const state = useWorkspaceStore.getState();
    const byId = Object.fromEntries(state.openTabs.map((t) => [t.docId, t]));
    expect(byId["doc-a"]?.live).toBe(true);
    // doc-b was LRU among live → demoted on doc-a's promotion.
    expect(byId["doc-b"]?.live).toBe(false);
    expect(byId["doc-c"]?.live).toBe(true);
    expect(byId["doc-d"]?.live).toBe(true);
    // Cross-store: switchTo fired.
    expect(useDocumentStore.getState().activeDocumentId).toBe("doc-a");
  });

  test("activateTab on an unknown docId is a no-op", () => {
    const { openTab, activateTab } = useWorkspaceStore.getState();
    openTab("doc-a", "docx");
    const before = useWorkspaceStore.getState().openTabs;

    activateTab("doc-zzz-not-open");
    const after = useWorkspaceStore.getState().openTabs;

    // Same length, same docs.
    expect(after).toHaveLength(before.length);
    expect(after.map((t) => t.docId)).toEqual(before.map((t) => t.docId));
  });

  test("reconcileOpenTabsWithDocuments removes tabs whose docs no longer exist", () => {
    const { openTab, reconcileOpenTabsWithDocuments } = useWorkspaceStore.getState();
    openTab("doc-a", "docx");
    openTab("doc-b", "docx");
    useDocumentStore.setState((s) => {
      const docsById = { ...s.docsById };
      delete docsById["doc-b"];
      return { docsById };
    });

    reconcileOpenTabsWithDocuments();

    const state = useWorkspaceStore.getState();
    expect(state.openTabs.map((tab) => tab.docId)).toEqual(["doc-a"]);
    expect(state.docPanelOpen).toBe(true);
  });

  test("reconcileOpenTabsWithDocuments closes the panel when every tab is stale", () => {
    const { openTab, reconcileOpenTabsWithDocuments } = useWorkspaceStore.getState();
    openTab("doc-a", "docx");
    useWorkspaceStore.setState({ canvasVisible: false, fullScreenEditor: true });
    useDocumentStore.setState({ docsById: {} });

    reconcileOpenTabsWithDocuments();

    const state = useWorkspaceStore.getState();
    expect(state.openTabs).toHaveLength(0);
    expect(state.docPanelOpen).toBe(false);
    expect(state.fullScreenEditor).toBe(false);
  });

  // S4 (C) / D4 — closing the last tab used to close the document
  // panel and drop the analyst on the bare canvas. It now KEEPS the
  // panel open with no active document, which is what renders the
  // new-document panel (WORKSPACE.md: "When no document is open, the
  // document panel offers three ways in").
  test("closeTab on the last tab keeps the doc panel open for the new-document panel (D4)", () => {
    const { openTab, closeTab } = useWorkspaceStore.getState();
    openTab("doc-a", "docx");
    expect(useWorkspaceStore.getState().docPanelOpen).toBe(true);

    closeTab("doc-a");
    const state = useWorkspaceStore.getState();
    expect(state.openTabs).toHaveLength(0);
    expect(state.docPanelOpen).toBe(true);
    // No active document is what makes DocPanel render NewDocumentPanel.
    expect(useDocumentStore.getState().activeDocumentId).toBeNull();
    // Sprint 18 contract: an empty panel is never full-screen.
    expect(state.fullScreenEditor).toBe(false);
  });

  test("closeTab on the last tab clears the document-store activeDocumentId (#1 orphan-tab fix)", () => {
    const { openTab, closeTab } = useWorkspaceStore.getState();
    openTab("doc-a", "docx");
    // openTab → switchTo set the active doc.
    expect(useDocumentStore.getState().activeDocumentId).toBe("doc-a");

    closeTab("doc-a");
    // #1 fix — the stale activeDocumentId must be cleared so doc-panel's
    // store-invariant guarantor can't resurrect an orphan tab for it
    // when the panel re-opens later.
    expect(useDocumentStore.getState().activeDocumentId).toBeNull();
  });

  test("closeTab on a NON-last tab does NOT clear activeDocumentId (advances instead)", () => {
    const { openTab, closeTab } = useWorkspaceStore.getState();
    openTab("doc-a", "docx");
    openTab("doc-b", "docx");
    // doc-b is active (most-recent). Closing it advances to doc-a, not null.
    closeTab("doc-b");
    expect(useDocumentStore.getState().activeDocumentId).toBe("doc-a");
    expect(useWorkspaceStore.getState().openTabs).toHaveLength(1);
  });

  test("closeTab on the active tab activates the most-recent live tab", () => {
    const { openTab, closeTab } = useWorkspaceStore.getState();

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-06T00:00:00Z"));

    openTab("doc-a", "docx");
    vi.advanceTimersByTime(1000);
    openTab("doc-b", "docx");
    vi.advanceTimersByTime(1000);
    openTab("doc-c", "docx");
    vi.advanceTimersByTime(1000);
    // After this all three are live; doc-c is most-recent and active.
    expect(useDocumentStore.getState().activeDocumentId).toBe("doc-c");

    closeTab("doc-c");

    vi.useRealTimers();

    const state = useWorkspaceStore.getState();
    expect(state.openTabs).toHaveLength(2);
    // doc-b was the next-most-recent live → becomes active.
    expect(useDocumentStore.getState().activeDocumentId).toBe("doc-b");
    // Panel stays open.
    expect(state.docPanelOpen).toBe(true);
  });

  test("closeTab on a non-active tab leaves the active doc unchanged", () => {
    const { openTab, closeTab } = useWorkspaceStore.getState();

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-06T00:00:00Z"));

    openTab("doc-a", "docx");
    vi.advanceTimersByTime(1000);
    openTab("doc-b", "docx");
    vi.advanceTimersByTime(1000);
    // doc-b is active.
    expect(useDocumentStore.getState().activeDocumentId).toBe("doc-b");

    closeTab("doc-a"); // close the inactive one

    vi.useRealTimers();

    expect(useDocumentStore.getState().activeDocumentId).toBe("doc-b");
    expect(useWorkspaceStore.getState().openTabs).toHaveLength(1);
    expect(useWorkspaceStore.getState().openTabs[0]?.docId).toBe("doc-b");
  });

  // ── S4 (B8) — moveTab (drag to reorder) ──────────────────────────

  /** Open three docx tabs, a→b→c, with doc-a cold (the live cap). */
  function openThree() {
    const { openTab } = useWorkspaceStore.getState();
    for (const id of ["doc-a", "doc-b", "doc-c"]) openTab(id, "docx");
  }

  test("moveTab reorders openTabs", () => {
    openThree();

    useWorkspaceStore.getState().moveTab("doc-a", 2);

    expect(useWorkspaceStore.getState().openTabs.map((t) => t.docId)).toEqual([
      "doc-b",
      "doc-c",
      "doc-a",
    ]);

    useWorkspaceStore.getState().moveTab("doc-a", 0);
    expect(useWorkspaceStore.getState().openTabs.map((t) => t.docId)).toEqual([
      "doc-a",
      "doc-b",
      "doc-c",
    ]);
  });

  test("moveTab leaves live, lastActiveAt and the active tab untouched", () => {
    openThree();
    const before = Object.fromEntries(
      useWorkspaceStore.getState().openTabs.map((t) => [t.docId, { ...t }])
    );
    const activeBefore = useDocumentStore.getState().activeDocumentId;

    useWorkspaceStore.getState().moveTab("doc-c", 0);

    const after = Object.fromEntries(
      useWorkspaceStore.getState().openTabs.map((t) => [t.docId, t])
    );
    for (const id of ["doc-a", "doc-b", "doc-c"]) {
      expect(after[id]?.live).toBe(before[id]?.live);
      expect(after[id]?.lastActiveAt).toBe(before[id]?.lastActiveAt);
      expect(after[id]?.openedAt).toBe(before[id]?.openedAt);
    }
    expect(useDocumentStore.getState().activeDocumentId).toBe(activeBefore);
  });

  test("moveTab no-ops on an unknown docId, an out-of-range index, or a move to the same index", () => {
    openThree();
    const order = () => useWorkspaceStore.getState().openTabs.map((t) => t.docId);
    const before = order();

    useWorkspaceStore.getState().moveTab("doc-zzz-not-open", 0);
    expect(order()).toEqual(before);

    useWorkspaceStore.getState().moveTab("doc-a", 3);
    expect(order()).toEqual(before);

    useWorkspaceStore.getState().moveTab("doc-a", -1);
    expect(order()).toEqual(before);

    useWorkspaceStore.getState().moveTab("doc-a", 0);
    expect(order()).toEqual(before);
  });

  test("a moved order is what the layout persistence writes (survives a reload)", () => {
    openThree();
    useWorkspaceStore.getState().moveTab("doc-c", 0);

    useWorkspaceStore.getState().persistCurrentWorkspaceLayout("ws-1");

    const raw = window.localStorage.getItem("blitz:workspace-layouts-v2");
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw!) as Record<string, { openTabs: OpenTab[] }>;
    expect(parsed["ws-1"].openTabs.map((t) => t.docId)).toEqual(["doc-c", "doc-a", "doc-b"]);
    expect(loadWorkspaceLayout("ws-1")?.openTabs.map((t) => t.docId)).toEqual([
      "doc-c",
      "doc-a",
      "doc-b",
    ]);
  });
});

describe("workspace-store moePanelTab + moePanelInitialFocus (Sprint 35 Phase B)", () => {
  beforeEach(() => {
    useWorkspaceStore.setState({
      moePanelOpen: false,
      moePanelTab: "chat",
      moePanelInitialFocus: null,
    });
  });

  test("starts on the chat tab by default (matches the open-cold expectation)", () => {
    expect(useWorkspaceStore.getState().moePanelTab).toBe("chat");
  });

  test("setMoePanelTab persists the picked tab id (Sprint 36 — 3-value union)", () => {
    const { setMoePanelTab } = useWorkspaceStore.getState();
    setMoePanelTab("studio");
    expect(useWorkspaceStore.getState().moePanelTab).toBe("studio");
    setMoePanelTab("history");
    expect(useWorkspaceStore.getState().moePanelTab).toBe("history");
    setMoePanelTab("chat");
    expect(useWorkspaceStore.getState().moePanelTab).toBe("chat");
  });

  test("setMoePanelTab does NOT auto-open the panel — callers combine with toggleMoePanel", () => {
    expect(useWorkspaceStore.getState().moePanelOpen).toBe(false);
    useWorkspaceStore.getState().setMoePanelTab("studio");
    expect(useWorkspaceStore.getState().moePanelOpen).toBe(false);
  });

  test("starts with no initial focus", () => {
    expect(useWorkspaceStore.getState().moePanelInitialFocus).toBeNull();
  });

  test("setMoePanelInitialFocus stores + clears the focus target", () => {
    const { setMoePanelInitialFocus } = useWorkspaceStore.getState();
    setMoePanelInitialFocus({ kind: "skill", id: "research" });
    expect(useWorkspaceStore.getState().moePanelInitialFocus).toEqual({
      kind: "skill",
      id: "research",
    });
    setMoePanelInitialFocus({ kind: "run", id: "run-uuid" });
    expect(useWorkspaceStore.getState().moePanelInitialFocus).toEqual({
      kind: "run",
      id: "run-uuid",
    });
    setMoePanelInitialFocus(null);
    expect(useWorkspaceStore.getState().moePanelInitialFocus).toBeNull();
  });
});

/**
 * Sprint 36 — moePanelStudioSection + migrateLegacyMoePanelTab.
 *
 * Locks down the new Studio inner section state + the canonical
 * retire path for the dropped peer tabs (settings / skills / spend).
 */
describe("workspace-store moePanelStudioSection (Sprint 36)", () => {
  beforeEach(() => {
    useWorkspaceStore.setState({
      moePanelStudioSection: "agents",
    });
    // Wipe any persisted value from a previous test so the
    // localStorage path stays isolated test-to-test.
    try {
      window.localStorage.removeItem("blitz:moe-panel-studio-section-v1");
    } catch {
      // jsdom never throws here, but be defensive.
    }
  });

  test("defaults to 'agents' (Agents is the cold-open section)", () => {
    expect(useWorkspaceStore.getState().moePanelStudioSection).toBe("agents");
  });

  test("setMoePanelStudioSection persists the value to localStorage", () => {
    useWorkspaceStore.getState().setMoePanelStudioSection("library");
    expect(useWorkspaceStore.getState().moePanelStudioSection).toBe("library");
    expect(window.localStorage.getItem("blitz:moe-panel-studio-section-v1")).toBe("library");

    useWorkspaceStore.getState().setMoePanelStudioSection("keys");
    expect(useWorkspaceStore.getState().moePanelStudioSection).toBe("keys");
    expect(window.localStorage.getItem("blitz:moe-panel-studio-section-v1")).toBe("keys");

    // PR-D (2026-06) — "experts" removed from the section union. Loader
    // silently drops stale persisted "experts" / "skills" values via
    // isMoePanelStudioSection; this test pins the post-retirement
    // shape of valid sections (agents / library / keys only).
    useWorkspaceStore.getState().setMoePanelStudioSection("agents");
    expect(useWorkspaceStore.getState().moePanelStudioSection).toBe("agents");
    expect(window.localStorage.getItem("blitz:moe-panel-studio-section-v1")).toBe("agents");
  });
});

describe("migrateLegacyMoePanelTab (Sprint 36)", () => {
  test("passes through the 3 v1 tab values unchanged", () => {
    expect(migrateLegacyMoePanelTab("chat")).toEqual({ tab: "chat", section: null });
    expect(migrateLegacyMoePanelTab("studio")).toEqual({ tab: "studio", section: null });
    expect(migrateLegacyMoePanelTab("history")).toEqual({ tab: "history", section: null });
  });

  test("maps deprecated 'settings' to Studio + Keys", () => {
    expect(migrateLegacyMoePanelTab("settings")).toEqual({
      tab: "studio",
      section: "keys",
    });
  });

  // 2026-05-15 — "skills" section retired. The legacy URL param /
  // Ctrl+K result now maps to Studio + Library (where the skill
  // directory + SkillCards live post-retirement).
  test("maps deprecated 'skills' to Studio + Library section (post-retirement)", () => {
    expect(migrateLegacyMoePanelTab("skills")).toEqual({
      tab: "studio",
      section: "library",
    });
  });

  test("maps deprecated 'spend' to Studio + Keys (spend folds in next to BYOK)", () => {
    expect(migrateLegacyMoePanelTab("spend")).toEqual({
      tab: "studio",
      section: "keys",
    });
  });

  test("falls back to chat for unknown values (typo'd URL param, stale persisted state)", () => {
    expect(migrateLegacyMoePanelTab("typo")).toEqual({ tab: "chat", section: null });
    expect(migrateLegacyMoePanelTab("")).toEqual({ tab: "chat", section: null });
  });
});

/**
 * Sprint 35E — pendingScrollToMessage + openMoeWithContext navHint.
 *
 * Phase E closes the canvas → Moe-message round trip: clicking
 * "Ask Moe" on a Moe-generated block carries a { runId, sequenceNum }
 * hint into openMoeWithContext, which (a) switches sessions-store
 * currentRunId to runId, (b) forces moePanelTab to 'chat', and
 * (c) stages a one-shot pendingScrollToMessage that MoePrompt
 * consumes after hydration.
 *
 * These tests pin the store-side surface (the cross-store call into
 * useSessionsStore.setCurrentRunId is exercised here too — we observe
 * the side effect rather than mocking the dependency, mirroring the
 * existing openTabs slice tests' approach).
 */
describe("workspace-store pendingScrollToMessage + openMoeWithContext navHint (Sprint 35E)", () => {
  beforeEach(() => {
    useWorkspaceStore.setState({
      moePanelOpen: false,
      moePanelTab: "chat",
      moePanelInitialFocus: null,
      stagedMoePrompt: null,
      pendingScrollToMessage: null,
      activeContext: null,
    });
    useSessionsStore.setState({
      currentRunId: null,
    });
  });

  test("starts with pendingScrollToMessage null", () => {
    expect(useWorkspaceStore.getState().pendingScrollToMessage).toBeNull();
  });

  test("setPendingScrollToMessage stores the hint and clears with null", () => {
    const { setPendingScrollToMessage } = useWorkspaceStore.getState();
    setPendingScrollToMessage({ runId: "run-1", sequenceNum: 7 });
    expect(useWorkspaceStore.getState().pendingScrollToMessage).toEqual({
      runId: "run-1",
      sequenceNum: 7,
    });
    setPendingScrollToMessage(null);
    expect(useWorkspaceStore.getState().pendingScrollToMessage).toBeNull();
  });

  test("openMoeWithContext WITHOUT a navHint behaves as before (no scroll target, no run switch)", () => {
    const { openMoeWithContext } = useWorkspaceStore.getState();
    openMoeWithContext({ source: "block", blockId: "b1", label: "Block — B1" });

    const ws = useWorkspaceStore.getState();
    expect(ws.moePanelOpen).toBe(true);
    expect(ws.activeContext?.blockId).toBe("b1");
    // No navHint → no scroll target staged, no sessions-store mutation.
    expect(ws.pendingScrollToMessage).toBeNull();
    expect(useSessionsStore.getState().currentRunId).toBeNull();
  });

  test("openMoeWithContext WITH a navHint stages pendingScrollToMessage, forces chat tab, switches run id", () => {
    // Pre-condition: panel on a non-chat tab so we can prove the call
    // forces it back to chat (the navHint scroll only makes sense on
    // the chat surface).
    // Sprint 36 — narrowed tab union. Use studio (any non-chat tab is
    // fine for this test — the navHint should still force chat).
    useWorkspaceStore.setState({ moePanelTab: "studio" });

    const { openMoeWithContext } = useWorkspaceStore.getState();
    openMoeWithContext({ source: "block", blockId: "b1", label: "Table — Revenue" }, undefined, {
      runId: "run-abc",
      sequenceNum: 12,
    });

    const ws = useWorkspaceStore.getState();
    expect(ws.moePanelOpen).toBe(true);
    expect(ws.moePanelTab).toBe("chat");
    expect(ws.pendingScrollToMessage).toEqual({ runId: "run-abc", sequenceNum: 12 });
    expect(ws.activeContext?.blockId).toBe("b1");
    // Cross-store: sessions-store run id was switched.
    expect(useSessionsStore.getState().currentRunId).toBe("run-abc");
  });

  test("openMoeWithContext with a navHint AND a stagedPrompt stages both (prompt + scroll)", () => {
    const { openMoeWithContext } = useWorkspaceStore.getState();
    openMoeWithContext(
      { source: "block", blockId: "b2", label: "Note — Q3 risks" },
      "Regenerate this note with the latest filings.",
      { runId: "run-xyz", sequenceNum: 4 }
    );

    const ws = useWorkspaceStore.getState();
    expect(ws.stagedMoePrompt?.prompt).toBe("Regenerate this note with the latest filings.");
    expect(ws.stagedMoePrompt?.blockId).toBe("b2");
    expect(ws.pendingScrollToMessage).toEqual({ runId: "run-xyz", sequenceNum: 4 });
  });

  test("a follow-up openMoeWithContext WITHOUT a navHint clears a stale scroll hint", () => {
    // First open carries a hint and stages it.
    const { openMoeWithContext } = useWorkspaceStore.getState();
    openMoeWithContext({ source: "block", blockId: "b1", label: "Block 1" }, undefined, {
      runId: "run-1",
      sequenceNum: 3,
    });
    expect(useWorkspaceStore.getState().pendingScrollToMessage).not.toBeNull();

    // Second open — different block, no hint. The stale hint shouldn't
    // survive into the new context (it would re-trigger a scroll on
    // unrelated rerenders).
    openMoeWithContext({ source: "block", blockId: "b2", label: "Block 2" });
    expect(useWorkspaceStore.getState().pendingScrollToMessage).toBeNull();
  });
});

/**
 * Wave 2.0 — never-empty-center invariant.
 *
 * Outside fullScreenEditor mode, at least one of { canvasVisible,
 * docPanelOpen } must remain true so the center pane is never blank.
 *   - setCanvasVisible(false) is a no-op when doc is also closed.
 *   - setDocPanelOpen(false) auto-restores canvasVisible to true when
 *     canvas was hidden.
 *   - toggleCanvas refusing to hide canvas in the same blank-center
 *     scenario.
 *   - fullScreenEditor mode bypasses the invariant (the canvas can
 *     legitimately stay hidden while the doc takes the full row).
 */
describe("never-empty-center invariant (Wave 2.0)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useWorkspaceStore.setState({
      sidebarCollapsed: false,
      moePanelOpen: false,
      docPanelOpen: false,
      darkMode: false,
      editorPanelWidth: null,
      fullScreenEditor: false,
      stagedMoePrompt: null,
      activeContext: null,
      pendingDocxImport: null,
      fullPageFile: null,
      canvasVisible: true,
    });
  });

  // S4 (C) / D13 — hiding the only surface used to be a silent no-op
  // (CANVAS.md contract 5: "An unavailable action is visibly
  // unavailable rather than appearing to succeed with no effect").
  // The request now always acts: the document panel takes the row.
  test("setCanvasVisible(false) with no doc panel shows the doc panel instead of no-op'ing (D13)", () => {
    // Start: canvas visible, doc closed, not full-screen.
    useWorkspaceStore.setState({
      canvasVisible: true,
      docPanelOpen: false,
      fullScreenEditor: false,
    });

    useWorkspaceStore.getState().setCanvasVisible(false);

    // Something visible changed, and the centre is still not blank.
    const state = useWorkspaceStore.getState();
    expect(state.canvasVisible).toBe(false);
    expect(state.docPanelOpen).toBe(true);
    expect(state.activePane).toBe("doc");
  });

  test("setCanvasVisible(false) succeeds when docPanelOpen is true (doc covers the center)", () => {
    // When the doc panel is open, hiding canvas is allowed —
    // there's still a non-blank surface for the user to see.
    useWorkspaceStore.setState({
      canvasVisible: true,
      docPanelOpen: true,
      fullScreenEditor: false,
    });

    useWorkspaceStore.getState().setCanvasVisible(false);

    expect(useWorkspaceStore.getState().canvasVisible).toBe(false);
  });

  test("setDocPanelOpen(false) auto-restores canvasVisible to true when canvas was hidden", () => {
    // Start: canvas hidden (because doc was filling the center),
    // doc open, not full-screen.
    useWorkspaceStore.setState({
      canvasVisible: false,
      docPanelOpen: true,
      fullScreenEditor: false,
    });

    useWorkspaceStore.getState().setDocPanelOpen(false);

    // Invariant holds: doc closes and canvas auto-restores so the
    // user lands on the canvas surface rather than an empty pane.
    const state = useWorkspaceStore.getState();
    expect(state.docPanelOpen).toBe(false);
    expect(state.canvasVisible).toBe(true);
  });

  test("setDocPanelOpen(false) leaves canvasVisible alone when canvas was already visible", () => {
    // No restoration needed when canvas was already visible — the
    // invariant only kicks in if BOTH would be off.
    useWorkspaceStore.setState({
      canvasVisible: true,
      docPanelOpen: true,
      fullScreenEditor: false,
    });

    useWorkspaceStore.getState().setDocPanelOpen(false);

    const state = useWorkspaceStore.getState();
    expect(state.docPanelOpen).toBe(false);
    expect(state.canvasVisible).toBe(true);
  });

  test("invariant does NOT apply in full-screen-editor mode (canvas can stay hidden)", () => {
    // Full-screen mode explicitly hides canvas to give the doc the
    // whole row — the invariant must NOT force canvas back on. The
    // fullScreenEditor flag is the explicit doc-only mode opt-in.
    useWorkspaceStore.setState({
      canvasVisible: false,
      docPanelOpen: true,
      fullScreenEditor: true,
    });

    // setCanvasVisible(false) is allowed under the bypass even though
    // the doc is the only thing showing — full-screen owns coherence.
    useWorkspaceStore.getState().setCanvasVisible(false);
    expect(useWorkspaceStore.getState().canvasVisible).toBe(false);

    // toggleCanvas can keep canvas hidden too — same bypass.
    useWorkspaceStore.getState().toggleCanvas();
    // The toggle would normally flip false→true; here it does because
    // hiding canvas is the bypass case (we're going TO visible from
    // hidden, which the invariant never blocked anyway). The real
    // bypass is the absence of a no-op when canvasVisible is already
    // false and we try to set it false again — exercised above.
    expect(useWorkspaceStore.getState().canvasVisible).toBe(true);
  });

  test("toggleCanvas hiding the only surface shows the doc panel instead (D13)", () => {
    // toggleCanvas mirrors setCanvasVisible — same S4 (C) contract:
    // the toggle always acts, and the doc panel (its tabs if any,
    // otherwise the new-document panel) takes the row.
    useWorkspaceStore.setState({
      canvasVisible: true,
      docPanelOpen: false,
      fullScreenEditor: false,
    });

    useWorkspaceStore.getState().toggleCanvas();

    const state = useWorkspaceStore.getState();
    expect(state.canvasVisible).toBe(false);
    expect(state.docPanelOpen).toBe(true);
  });

  test("toggleDocPanel auto-restores canvasVisible when closing doc with canvas hidden (outside full-screen)", () => {
    // Reproduces the live-staging bug PR #176 missed: the header
    // [Doc] button calls toggleDocPanel (not setDocPanelOpen), so the
    // PR-176 invariant on setDocPanelOpen never fired. Start: canvas
    // hidden, doc open, not full-screen. Toggle should close doc AND
    // auto-restore canvas so the center is never blank.
    useWorkspaceStore.setState({
      canvasVisible: false,
      docPanelOpen: true,
      fullScreenEditor: false,
    });

    useWorkspaceStore.getState().toggleDocPanel();

    const state = useWorkspaceStore.getState();
    expect(state.docPanelOpen).toBe(false);
    expect(state.canvasVisible).toBe(true);
  });

  test("closeTab on the last tab keeps the doc panel open and leaves the canvas as it was (D4)", () => {
    // S4 (C) / D4 — the panel stays open on the new-document panel,
    // so the centre is never blank and there is nothing to restore:
    // a canvas the analyst (or the focus rule) had hidden stays
    // hidden. We stub the document store with a single doc so
    // openTab is accepted, then close it. openTabs isn't part of
    // this describe's beforeEach reset (it lives in the openTabs-
    // slice describe), so we explicitly reset it here to isolate
    // this test from any prior state.
    useWorkspaceStore.setState({ openTabs: [] });
    useDocumentStore.setState({
      workspaceId: "ws-1",
      docsById: {
        "doc-only": {
          id: "doc-only",
          workspaceId: "ws-1",
          title: "doc-only",
          format: "docx",
          mimeType: "application/octet-stream",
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
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      },
      docOrder: [],
      activeDocumentId: null,
      isLoaded: true,
      fetchStatus: "ok",
    });

    const { openTab, closeTab } = useWorkspaceStore.getState();
    openTab("doc-only", "docx");
    // Simulate the canvas-hidden state the live bug reproduced from.
    useWorkspaceStore.setState({ canvasVisible: false });

    closeTab("doc-only");

    const state = useWorkspaceStore.getState();
    expect(state.openTabs).toHaveLength(0);
    expect(state.docPanelOpen).toBe(true);
    expect(state.canvasVisible).toBe(false);
  });

  test("canvasVisible boots true even when localStorage persists '0' (loader heals on hydration)", async () => {
    // Wave 2.0 + hotfix — at boot, docPanelOpen always initializes to
    // false, so canvasVisible MUST be true to honor the never-empty-
    // center invariant. A stuck user with "0" persisted from a prior
    // session would otherwise boot straight into the blank-center
    // state. The loader now always returns true regardless of the
    // persisted value. Re-import the module after seeding localStorage
    // to "0" so we exercise the boot path with the worst-case input.
    window.localStorage.setItem("blitz:canvas-visible-v1", "0");
    vi.resetModules();

    const mod = await import("./workspace-store");

    // Fresh module-load → loadCanvasVisible ran with "0" persisted
    // and still seeded the store initial state to true.
    expect(mod.useWorkspaceStore.getState().canvasVisible).toBe(true);
  });
});

/**
 * Wave 2.1 — activateTabAndOpenPane.
 *
 * The header DocTabs mount calls this on every tab click so the doc
 * pane comes back when the user clicks a tab while the pane is
 * closed. Behavior mirrors activateTab's tab-activation logic
 * (lastActiveAt bump, cold→live promotion with LRU demotion to honor
 * MAX_LIVE_OFFICE_TABS when the promoted tab is an office format)
 * PLUS the docPanelOpen=true side effect in a single
 * set() call, with the Sprint 41 1280px-tight-viewport sidebar
 * auto-collapse guardrail.
 */
describe("workspace-store activateTabAndOpenPane (Wave 2.1)", () => {
  beforeEach(() => {
    useWorkspaceStore.setState({
      sidebarCollapsed: false,
      moePanelOpen: false,
      docPanelOpen: false,
      darkMode: false,
      editorPanelWidth: null,
      fullScreenEditor: false,
      stagedMoePrompt: null,
      activeContext: null,
      pendingDocxImport: null,
      fullPageFile: null,
      openTabs: [],
      canvasVisible: true,
    });
    useDocumentStore.setState({
      workspaceId: "ws-1",
      docsById: {
        "doc-a": stubDoc("doc-a", "docx"),
        "doc-b": stubDoc("doc-b", "docx"),
      },
      docOrder: [],
      activeDocumentId: null,
      isLoaded: true,
      fetchStatus: "ok",
    });
  });

  test("activates the tab and opens the doc pane in one call", () => {
    // Start with a tab open + the doc pane explicitly closed. Calling
    // activateTabAndOpenPane should drive the pane open AND set the
    // doc-store's activeDocumentId to the clicked tab, in a single
    // set() so the consumer never sees an intermediate frame where
    // the tab is active but the pane is still closed.
    const { openTab, activateTabAndOpenPane } = useWorkspaceStore.getState();
    openTab("doc-a", "docx");
    openTab("doc-b", "docx");
    useWorkspaceStore.setState({ docPanelOpen: false });

    activateTabAndOpenPane("doc-a");

    const ws = useWorkspaceStore.getState();
    expect(ws.docPanelOpen).toBe(true);
    expect(useDocumentStore.getState().activeDocumentId).toBe("doc-a");
    // Tab's lastActiveAt should have been bumped (it's the most-recent).
    const tabA = ws.openTabs.find((t) => t.docId === "doc-a")!;
    const tabB = ws.openTabs.find((t) => t.docId === "doc-b")!;
    expect(tabA.lastActiveAt).toBeGreaterThanOrEqual(tabB.lastActiveAt);
  });

  test("when the doc pane is already open, only activates the tab (pane stays open, no-op on docPanelOpen)", () => {
    // Pane already open → the action devolves to activateTab's
    // behavior. The pane should still be open after the call (we
    // mirror activateTab's unconditional docPanelOpen:true contract;
    // there's no "open if closed" gymnastic — same final state).
    const { openTab, activateTabAndOpenPane } = useWorkspaceStore.getState();
    openTab("doc-a", "docx");
    openTab("doc-b", "docx");
    expect(useWorkspaceStore.getState().docPanelOpen).toBe(true);

    activateTabAndOpenPane("doc-a");

    expect(useWorkspaceStore.getState().docPanelOpen).toBe(true);
    expect(useDocumentStore.getState().activeDocumentId).toBe("doc-a");
  });

  test("respects the 1280px tight-viewport sidebar auto-collapse (Sprint 41)", () => {
    // Mirror toggleDocPanel/setDocPanelOpen's Sprint 41 guardrail.
    // Tight viewport (≤1280px) with Moe + Canvas both visible and the
    // sidebar expanded → opening the doc pane via the tab click
    // collapses the sidebar to recover breathing room.
    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 1280,
    });

    try {
      // Set the precondition state directly so the test stays
      // hermetic against unrelated openTab side effects.
      useWorkspaceStore.setState({
        sidebarCollapsed: false,
        moePanelOpen: true,
        canvasVisible: true,
        docPanelOpen: false,
        openTabs: [
          {
            docId: "doc-a",
            format: "docx",
            openedAt: 1,
            lastActiveAt: 1,
            live: true,
          },
        ],
      });

      useWorkspaceStore.getState().activateTabAndOpenPane("doc-a");

      const ws = useWorkspaceStore.getState();
      expect(ws.docPanelOpen).toBe(true);
      expect(ws.sidebarCollapsed).toBe(true);
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: originalInnerWidth,
      });
    }
  });
});

/**
 * Wave 1 (Club U1.4) — moeModelMode slice tests.
 *
 * Locks the additive slice the InlineModelSelector pill writes into.
 * Mirrors the editorPanelWidth tests in shape: setter persists to
 * localStorage under the v1 key, default is "fast", corrupt persisted
 * values fall back to "fast" via the loader's validator.
 */
describe("workspace-store moeModelMode (Wave 1 Club U1.4)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useWorkspaceStore.setState({ moeModelMode: "fast" });
  });

  test("starts on 'fast' (cheapest tier — explicit upgrade required)", () => {
    expect(useWorkspaceStore.getState().moeModelMode).toBe("fast");
  });

  test("setMoeModelMode persists the picked tier to in-memory state", () => {
    const { setMoeModelMode } = useWorkspaceStore.getState();
    setMoeModelMode("smart");
    expect(useWorkspaceStore.getState().moeModelMode).toBe("smart");
    setMoeModelMode("deep");
    expect(useWorkspaceStore.getState().moeModelMode).toBe("deep");
    setMoeModelMode("fast");
    expect(useWorkspaceStore.getState().moeModelMode).toBe("fast");
  });

  test("setMoeModelMode writes the picked tier to localStorage under the v1 key", () => {
    const { setMoeModelMode } = useWorkspaceStore.getState();
    setMoeModelMode("deep");
    expect(window.localStorage.getItem("blitz:moe-model-mode-v1")).toBe("deep");
    setMoeModelMode("smart");
    expect(window.localStorage.getItem("blitz:moe-model-mode-v1")).toBe("smart");
  });

  test("changing the mode does not disturb other workspace-store slices", () => {
    // Additive-only contract: this slice should be invisible to the
    // panels/tabs/scope state. We snapshot a few unrelated fields and
    // verify they're untouched after a setMoeModelMode call.
    useWorkspaceStore.setState({
      moePanelOpen: true,
      docPanelOpen: true,
      sidebarCollapsed: true,
    });
    const before = useWorkspaceStore.getState();
    const snapshot = {
      moePanelOpen: before.moePanelOpen,
      docPanelOpen: before.docPanelOpen,
      sidebarCollapsed: before.sidebarCollapsed,
      activeContext: before.activeContext,
      stagedMoePrompt: before.stagedMoePrompt,
    };

    useWorkspaceStore.getState().setMoeModelMode("smart");

    const after = useWorkspaceStore.getState();
    expect(after.moeModelMode).toBe("smart");
    expect(after.moePanelOpen).toBe(snapshot.moePanelOpen);
    expect(after.docPanelOpen).toBe(snapshot.docPanelOpen);
    expect(after.sidebarCollapsed).toBe(snapshot.sidebarCollapsed);
    expect(after.activeContext).toBe(snapshot.activeContext);
    expect(after.stagedMoePrompt).toBe(snapshot.stagedMoePrompt);
  });
});

/**
 * Build a minimal DocState shape sufficient for switchTo's
 * docsById guard. Real fields (version, position, mimeType, etc.)
 * don't matter for the open-tabs flow — switchTo only checks
 * membership before mirroring the active doc.
 */
function stubDoc(
  id: string,
  format: "docx" | "pptx" | "xlsx" | "pdf" | "simpledoc" | "image" | "other"
) {
  return {
    id,
    workspaceId: "ws-1",
    title: id,
    format,
    mimeType: "application/octet-stream",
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
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

/** `count` stub docs of one format, ids `${prefix}-1` … `${prefix}-${count}`. */
function stubDocs(
  prefix: string,
  count: number,
  format: "docx" | "pptx" | "xlsx" | "pdf" | "simpledoc"
) {
  return Object.fromEntries(
    Array.from({ length: count }, (_, i) => [
      `${prefix}-${i + 1}`,
      stubDoc(`${prefix}-${i + 1}`, format),
    ])
  );
}

/* ─────────────────────────────────────────────────────────────────
 * WX-1 — applyLandingLayout: every workspace opens on Moe beside the
 * document panel (which shows the new-document panel when no document
 * is active), canvas hidden. WX-2's "Create a report" asks Moe for a
 * fresh thread through startFreshMoeThread.
 * ───────────────────────────────────────────────────────────────── */
describe("applyLandingLayout (WX-1)", () => {
  beforeEach(() => {
    useWorkspaceStore.setState({
      sidebarCollapsed: false,
      moePanelOpen: false,
      moePanelTab: "history",
      docPanelOpen: false,
      canvasVisible: true,
      fullScreenEditor: true,
      pendingFreshMoeThread: null,
    });
    Object.defineProperty(window, "innerWidth", {
      writable: true,
      configurable: true,
      value: 1920,
    });
  });

  test("opens Moe on Chat beside the document panel, hides the canvas without persisting it", () => {
    window.localStorage.setItem("blitz:canvas-visible-v1", "1");

    useWorkspaceStore.getState().applyLandingLayout();

    const s = useWorkspaceStore.getState();
    expect(s.moePanelOpen).toBe(true);
    expect(s.moePanelTab).toBe("chat");
    expect(s.docPanelOpen).toBe(true);
    expect(s.canvasVisible).toBe(false);
    expect(s.fullScreenEditor).toBe(false);
    expect(s.sidebarCollapsed).toBe(false);
    expect(window.localStorage.getItem("blitz:canvas-visible-v1")).toBe("1");
  });

  test('leaves the sidebar as it was, even on a 13" viewport', () => {
    Object.defineProperty(window, "innerWidth", {
      writable: true,
      configurable: true,
      value: 1280,
    });
    useWorkspaceStore.getState().applyLandingLayout();
    expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(false);

    useWorkspaceStore.setState({ sidebarCollapsed: true });
    useWorkspaceStore.getState().applyLandingLayout();
    expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(true);
  });

  test("startFreshMoeThread opens Moe on Chat with the prompt staged for a new thread", () => {
    useWorkspaceStore.getState().startFreshMoeThread("Create a report on ");

    const s = useWorkspaceStore.getState();
    expect(s.moePanelOpen).toBe(true);
    expect(s.moePanelTab).toBe("chat");
    expect(s.pendingFreshMoeThread).toEqual({ prompt: "Create a report on " });

    s.clearPendingFreshMoeThread();
    expect(useWorkspaceStore.getState().pendingFreshMoeThread).toBeNull();
  });
});

/**
 * Sprint 42 — canvasWheelMode slice (pan ↔ zoom toggle from the pane
 * context menu). Locks down the persistence contract: setCanvasWheelMode
 * writes the localStorage key, and toggleCanvasWheelMode flips state
 * + persists in lock-step. Default ("pan") was verified by inspection
 * of `loadCanvasWheelMode` — no preset entry → "pan"; we re-prove it
 * here at the store boundary.
 */
describe("workspace-store canvasWheelMode (Sprint 42)", () => {
  const STORAGE_KEY = "blitz:canvas-wheel-mode-v1";

  beforeEach(() => {
    window.localStorage.removeItem(STORAGE_KEY);
    // Reset the slice — we don't reset every other field because these
    // tests only touch canvasWheelMode + the underlying storage key.
    useWorkspaceStore.setState({ canvasWheelMode: "pan" });
  });

  test("defaults to 'pan' on a fresh store with no localStorage entry", () => {
    expect(useWorkspaceStore.getState().canvasWheelMode).toBe("pan");
  });

  test("setCanvasWheelMode('zoom') persists '​zoom' under the storage key", () => {
    useWorkspaceStore.getState().setCanvasWheelMode("zoom");

    expect(useWorkspaceStore.getState().canvasWheelMode).toBe("zoom");
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("zoom");
  });

  test("toggleCanvasWheelMode flips pan → zoom and persists the new value", () => {
    // Start in the default "pan" state.
    expect(useWorkspaceStore.getState().canvasWheelMode).toBe("pan");

    useWorkspaceStore.getState().toggleCanvasWheelMode();

    expect(useWorkspaceStore.getState().canvasWheelMode).toBe("zoom");
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("zoom");
  });

  test("toggleCanvasWheelMode flips back zoom → pan and persists 'pan'", () => {
    useWorkspaceStore.setState({ canvasWheelMode: "zoom" });
    window.localStorage.setItem(STORAGE_KEY, "zoom");

    useWorkspaceStore.getState().toggleCanvasWheelMode();

    expect(useWorkspaceStore.getState().canvasWheelMode).toBe("pan");
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("pan");
  });
});

describe("workspace-store per-workspace layout persistence (Sprint 3, G-3)", () => {
  const STORAGE_KEY = "blitz:workspace-layouts-v2";
  const LEGACY_KEY = "blitz:last-workspace-layout-v1";
  const wsA = "ws-a";
  const wsB = "ws-b";

  const sampleTabs: OpenTab[] = [
    { docId: "doc-1", format: "docx", openedAt: 1, lastActiveAt: 1, live: true },
    { docId: "doc-2", format: "pdf", openedAt: 2, lastActiveAt: 3, live: true },
  ];
  const otherTabs: OpenTab[] = [
    { docId: "doc-9", format: "xlsx", openedAt: 5, lastActiveAt: 5, live: true },
  ];

  /** Snapshot `tabs` as `workspaceId`'s layout, the way the page does. */
  function save(workspaceId: string, tabs: OpenTab[]): void {
    useWorkspaceStore.setState({ openTabs: tabs, docPanelOpen: true });
    useWorkspaceStore.getState().persistCurrentWorkspaceLayout(workspaceId);
  }

  function readMap(): Record<string, PersistedWorkspaceLayout> {
    return JSON.parse(window.localStorage.getItem(STORAGE_KEY)!);
  }

  beforeEach(() => {
    window.localStorage.removeItem(STORAGE_KEY);
    window.localStorage.removeItem(LEGACY_KEY);
    useWorkspaceStore.setState({
      openTabs: [],
      sourcePaneOpen: false,
      docPanelOpen: false,
    });
  });

  test("loadWorkspaceLayout returns null when nothing is persisted", () => {
    expect(loadWorkspaceLayout(wsA)).toBeNull();
  });

  // S4 (C) / D11 — sourcePaneOpen is no longer part of the record:
  // the Sources panel always starts closed after a reload.
  test("persistCurrentWorkspaceLayout snapshots live openTabs/docPanelOpen and NOT the Sources panel", () => {
    useWorkspaceStore.setState({
      openTabs: sampleTabs,
      sourcePaneOpen: true,
      docPanelOpen: true,
    });

    useWorkspaceStore.getState().persistCurrentWorkspaceLayout(wsA);

    const record = readMap()[wsA] as PersistedWorkspaceLayout & { sourcePaneOpen?: boolean };
    expect(record).toBeDefined();
    expect(record.workspaceId).toBe(wsA);
    expect(record.openTabs).toEqual(sampleTabs);
    expect(record.sourcePaneOpen).toBeUndefined();
    expect(record.docPanelOpen).toBe(true);
    expect(typeof record.savedAt).toBe("number");
  });

  test("loadWorkspaceLayout returns the record for that workspace", () => {
    useWorkspaceStore.setState({ openTabs: sampleTabs, sourcePaneOpen: true, docPanelOpen: true });
    useWorkspaceStore.getState().persistCurrentWorkspaceLayout(wsA);

    const loaded = loadWorkspaceLayout(wsA);
    expect(loaded).not.toBeNull();
    expect(loaded!.openTabs).toEqual(sampleTabs);
    expect(loaded!.docPanelOpen).toBe(true);
  });

  // The defect this replaced: leaving B wiped A's tabs.
  test("each workspace keeps its own tabs — saving B never disturbs A", () => {
    save(wsA, sampleTabs);
    save(wsB, otherTabs);

    expect(loadWorkspaceLayout(wsA)!.openTabs).toEqual(sampleTabs);
    expect(loadWorkspaceLayout(wsB)!.openTabs).toEqual(otherTabs);
  });

  test("a workspace with no record of its own reads null, not a neighbour's", () => {
    save(wsA, sampleTabs);
    expect(loadWorkspaceLayout(wsB)).toBeNull();
  });

  test("an empty tab list round-trips as empty, not as 'nothing saved'", () => {
    // The analyst closed every tab: they must come back to the
    // new-document panel, NOT to the default opening shot.
    save(wsA, []);

    const loaded = loadWorkspaceLayout(wsA);
    expect(loaded).not.toBeNull();
    expect(loaded!.openTabs).toEqual([]);
  });

  test("the map keeps the 30 most recently saved workspaces and drops the oldest", () => {
    // savedAt is what the eviction sorts on, so pin Date.now() to a
    // strictly increasing sequence rather than racing the clock.
    const nowSpy = vi.spyOn(Date, "now");
    for (let i = 0; i < 31; i++) {
      nowSpy.mockReturnValue(1_000 + i);
      save(`ws-${i}`, [{ ...sampleTabs[0], docId: `doc-${i}` }]);
    }
    nowSpy.mockRestore();

    expect(Object.keys(readMap())).toHaveLength(30);
    // ws-0 was saved first, so it is the one that fell off.
    expect(loadWorkspaceLayout("ws-0")).toBeNull();
    expect(loadWorkspaceLayout("ws-1")).not.toBeNull();
    expect(loadWorkspaceLayout("ws-30")!.openTabs[0].docId).toBe("doc-30");
  });

  test("a v1 record for THIS workspace migrates on the first read", () => {
    // Pre-migration payloads also still carry the retired
    // sourcePaneOpen field (S4 / D11) — it is simply ignored.
    window.localStorage.setItem(
      LEGACY_KEY,
      JSON.stringify({
        workspaceId: wsA,
        openTabs: sampleTabs,
        sourcePaneOpen: true,
        dataPanelOpen: false,
        docPanelOpen: true,
      })
    );

    const loaded = loadWorkspaceLayout(wsA);
    expect(loaded).not.toBeNull();
    expect(loaded!.openTabs).toEqual(sampleTabs);
    expect(loaded!.docPanelOpen).toBe(true);
    // Folded into the map, so the next read is a plain hit.
    expect(readMap()[wsA].openTabs).toEqual(sampleTabs);
  });

  test("a v1 record for a DIFFERENT workspace does not migrate", () => {
    window.localStorage.setItem(
      LEGACY_KEY,
      JSON.stringify({ workspaceId: wsB, openTabs: sampleTabs, docPanelOpen: true })
    );

    expect(loadWorkspaceLayout(wsA)).toBeNull();
  });

  test("loadWorkspaceLayout returns null for corrupt JSON, and a later save still works", () => {
    window.localStorage.setItem(STORAGE_KEY, "{not valid json");
    expect(loadWorkspaceLayout(wsA)).toBeNull();

    save(wsA, sampleTabs);
    expect(loadWorkspaceLayout(wsA)!.openTabs).toEqual(sampleTabs);
  });

  test("loadWorkspaceLayout returns null when openTabs is missing/malformed", () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ [wsA]: { workspaceId: wsA, docPanelOpen: true } })
    );
    expect(loadWorkspaceLayout(wsA)).toBeNull();
  });

  test("dropWorkspaceLayout forgets one workspace and leaves the others alone", () => {
    save(wsA, sampleTabs);
    save(wsB, otherTabs);

    dropWorkspaceLayout(wsA);

    expect(loadWorkspaceLayout(wsA)).toBeNull();
    expect(loadWorkspaceLayout(wsB)!.openTabs).toEqual(otherTabs);
  });

  test("restoreWorkspaceLayout applies openTabs, opens the document panel, and leaves Sources closed (D11)", () => {
    // A Sources panel the analyst didn't open this session must not
    // come back — even if it was open when they left.
    useWorkspaceStore.setState({ docPanelOpen: false, sourcePaneOpen: true, activeSourceId: "s1" });
    useWorkspaceStore.getState().restoreWorkspaceLayout({ openTabs: sampleTabs });

    const s = useWorkspaceStore.getState();
    expect(s.openTabs).toEqual(sampleTabs);
    expect(s.sourcePaneOpen).toBe(false);
    expect(s.activeSourceId).toBeNull();
    expect(s.docPanelOpen).toBe(true);
  });

  test("restoreWorkspaceLayout with no tabs left keeps the document panel open for the new-document panel (WX-1)", () => {
    useWorkspaceStore.getState().restoreWorkspaceLayout({ openTabs: [] });

    const s = useWorkspaceStore.getState();
    expect(s.openTabs).toEqual([]);
    expect(s.docPanelOpen).toBe(true);
  });

  test("restoreWorkspaceLayout passes through the focus rule — a reload never yields three columns (D11)", () => {
    // Moe open + canvas showing + a restored document panel is the
    // forbidden row. The restore asks for the document, so the canvas
    // steps aside; the Canvas toggle brings it straight back.
    useWorkspaceStore.setState({
      moePanelOpen: true,
      canvasVisible: true,
      docPanelOpen: false,
      fullScreenEditor: false,
    });

    useWorkspaceStore.getState().restoreWorkspaceLayout({ openTabs: sampleTabs });

    const s = useWorkspaceStore.getState();
    expect(s.docPanelOpen).toBe(true);
    expect(s.canvasVisible).toBe(false);
    expect(s.openTabs).toEqual(sampleTabs);
  });
});

/**
 * Sprint M3-C (Bundle F) — activePane.
 *
 * `activePane` is the click-driven "who's focused" signal that closes
 * the side-by-side residual: `docPanelOpen`/`canvasVisible` alone can't
 * tell whether the user's last click landed in the canvas or the doc
 * panel when BOTH are visible, so nothing else re-fires
 * onlyoffice-editor.tsx's focus-restore effect or gates
 * canvas-area.tsx's keydown handlers for that layout. These tests pin
 * that every action which deliberately opens/shows a pane also claims
 * activePane for it, matching the click-tracker pointerdown handlers
 * in canvas-area.tsx / doc-panel.tsx.
 */
describe("workspace-store activePane (Sprint M3-C, Bundle F)", () => {
  beforeEach(() => {
    useWorkspaceStore.setState({
      docPanelOpen: false,
      canvasVisible: true,
      fullScreenEditor: false,
      activePane: "canvas",
      openTabs: [],
    });
    useDocumentStore.setState({
      workspaceId: "ws-1",
      docsById: { "doc-a": stubDoc("doc-a", "docx") },
      docOrder: [],
      activeDocumentId: null,
      isLoaded: true,
      fetchStatus: "ok",
    });
  });

  test("setActivePane sets the pane directly", () => {
    useWorkspaceStore.getState().setActivePane("doc");
    expect(useWorkspaceStore.getState().activePane).toBe("doc");
    useWorkspaceStore.getState().setActivePane("canvas");
    expect(useWorkspaceStore.getState().activePane).toBe("canvas");
  });

  test('toggleDocPanel(open) claims "doc"; toggleDocPanel(close) hands back to "canvas"', () => {
    const { toggleDocPanel } = useWorkspaceStore.getState();
    toggleDocPanel(); // open
    expect(useWorkspaceStore.getState().activePane).toBe("doc");

    toggleDocPanel(); // close
    expect(useWorkspaceStore.getState().activePane).toBe("canvas");
  });

  test('setDocPanelOpen(true) claims "doc"; setDocPanelOpen(false) hands back to "canvas"', () => {
    const { setDocPanelOpen } = useWorkspaceStore.getState();
    setDocPanelOpen(true);
    expect(useWorkspaceStore.getState().activePane).toBe("doc");

    setDocPanelOpen(false);
    expect(useWorkspaceStore.getState().activePane).toBe("canvas");
  });

  test('openTab claims "doc"', () => {
    useWorkspaceStore.getState().openTab("doc-a", "docx");
    expect(useWorkspaceStore.getState().activePane).toBe("doc");
  });

  test('activateTab claims "doc"', () => {
    useWorkspaceStore.setState({
      openTabs: [{ docId: "doc-a", format: "docx", openedAt: 1, lastActiveAt: 1, live: true }],
      activePane: "canvas",
    });
    useWorkspaceStore.getState().activateTab("doc-a");
    expect(useWorkspaceStore.getState().activePane).toBe("doc");
  });

  test('activateTabAndOpenPane claims "doc"', () => {
    useWorkspaceStore.setState({
      openTabs: [{ docId: "doc-a", format: "docx", openedAt: 1, lastActiveAt: 1, live: true }],
      activePane: "canvas",
    });
    useWorkspaceStore.getState().activateTabAndOpenPane("doc-a");
    expect(useWorkspaceStore.getState().activePane).toBe("doc");
  });

  test('toggleCanvas(show) claims "canvas"; leaves activePane alone when hiding', () => {
    useWorkspaceStore.setState({ docPanelOpen: true, canvasVisible: false, activePane: "doc" });
    const { toggleCanvas } = useWorkspaceStore.getState();

    toggleCanvas(); // show
    expect(useWorkspaceStore.getState().activePane).toBe("canvas");

    useWorkspaceStore.setState({ activePane: "doc" });
    toggleCanvas(); // hide again — doc panel is open, so this is allowed
    expect(useWorkspaceStore.getState().canvasVisible).toBe(false);
    // Hiding canvas doesn't hand focus anywhere — nothing to claim it.
    expect(useWorkspaceStore.getState().activePane).toBe("doc");
  });

  test('setCanvasVisible(true) claims "canvas"; setCanvasVisible(false) leaves activePane alone', () => {
    useWorkspaceStore.setState({ docPanelOpen: true, canvasVisible: false, activePane: "doc" });
    const { setCanvasVisible } = useWorkspaceStore.getState();

    setCanvasVisible(true);
    expect(useWorkspaceStore.getState().activePane).toBe("canvas");

    useWorkspaceStore.setState({ activePane: "doc" });
    setCanvasVisible(false);
    expect(useWorkspaceStore.getState().activePane).toBe("doc");
  });
});

/**
 * S4 (C) — the focus rule.
 *
 * With Moe open the workspace shows Moe plus ONE work surface. These
 * tests walk the rule from every mutator that can move the flags,
 * because that is the whole point of routing them all through
 * `applyFocusRule`: the rule has to hold from any entry point — a
 * header toggle, a tab click, a citation chip, a layout restore —
 * rather than only from the one the last sprint happened to patch.
 */
describe("workspace-store focus rule (S4 C)", () => {
  beforeEach(() => {
    useWorkspaceStore.setState({
      moePanelOpen: false,
      canvasVisible: true,
      docPanelOpen: false,
      activePane: "canvas",
      fullScreenEditor: false,
      sourcePaneOpen: false,
      activeSourceId: null,
      sidebarCollapsed: true,
      openTabs: [],
    });
    useDocumentStore.setState({
      workspaceId: "ws-1",
      docsById: { "doc-a": stubDoc("doc-a", "docx"), "doc-b": stubDoc("doc-b", "docx") },
      docOrder: ["doc-a", "doc-b"],
      activeDocumentId: null,
      isLoaded: true,
      fetchStatus: "ok",
    });
  });

  test("showing the canvas with Moe + doc up hides the doc panel, keeping its tabs", () => {
    useWorkspaceStore.getState().openTab("doc-a", "docx");
    useWorkspaceStore.setState({ moePanelOpen: true, canvasVisible: false });

    useWorkspaceStore.getState().toggleCanvas();

    const s = useWorkspaceStore.getState();
    expect(s.canvasVisible).toBe(true);
    expect(s.docPanelOpen).toBe(false);
    // Hidden, not closed: the tab strip and the active document survive.
    expect(s.openTabs.map((t) => t.docId)).toEqual(["doc-a"]);
    expect(useDocumentStore.getState().activeDocumentId).toBe("doc-a");
    expect(s.activePane).toBe("canvas");
  });

  test("opening a tab with Moe + canvas up hides the canvas", () => {
    useWorkspaceStore.setState({ moePanelOpen: true, canvasVisible: true, docPanelOpen: false });

    useWorkspaceStore.getState().openTab("doc-a", "docx");

    const s = useWorkspaceStore.getState();
    expect(s.docPanelOpen).toBe(true);
    expect(s.canvasVisible).toBe(false);
    expect(s.activePane).toBe("doc");
  });

  test("activateTabAndOpenPane hides the canvas too (the tab-strip entry point)", () => {
    useWorkspaceStore.getState().openTab("doc-a", "docx");
    useWorkspaceStore.setState({ moePanelOpen: true, canvasVisible: true, docPanelOpen: false });

    useWorkspaceStore.getState().activateTabAndOpenPane("doc-a");

    const s = useWorkspaceStore.getState();
    expect(s.docPanelOpen).toBe(true);
    expect(s.canvasVisible).toBe(false);
  });

  test("opening Moe over canvas + doc keeps whichever surface activePane names", () => {
    useWorkspaceStore.setState({ canvasVisible: true, docPanelOpen: true, activePane: "doc" });
    useWorkspaceStore.getState().toggleMoePanel();
    expect(useWorkspaceStore.getState().docPanelOpen).toBe(true);
    expect(useWorkspaceStore.getState().canvasVisible).toBe(false);

    // Same starting row, the other way round.
    useWorkspaceStore.setState({
      moePanelOpen: false,
      canvasVisible: true,
      docPanelOpen: true,
      activePane: "canvas",
    });
    useWorkspaceStore.getState().toggleMoePanel();
    expect(useWorkspaceStore.getState().canvasVisible).toBe(true);
    expect(useWorkspaceStore.getState().docPanelOpen).toBe(false);
  });

  test("with Moe closed, canvas and document may show together", () => {
    useWorkspaceStore.setState({ moePanelOpen: false, canvasVisible: true, docPanelOpen: false });

    useWorkspaceStore.getState().openTab("doc-a", "docx");

    const s = useWorkspaceStore.getState();
    expect(s.docPanelOpen).toBe(true);
    expect(s.canvasVisible).toBe(true);
  });

  test("the reader opens BESIDE a bare canvas — it never takes its place", () => {
    // Canvas blocks carry citation chips that open the reader
    // (components/canvas/blocks/citation-pill.tsx), so canvas + reader
    // is a state the product requires. An earlier revision hid the
    // canvas for the reader and handed it back on close; that made the
    // chip close the thing it was clicked in.
    useWorkspaceStore.setState({ moePanelOpen: true, canvasVisible: true, docPanelOpen: false });

    useWorkspaceStore.getState().setActiveSourceId("src-1");

    let s = useWorkspaceStore.getState();
    expect(s.canvasVisible).toBe(true);
    expect(s.sourcePaneOpen).toBe(true);
    // Moe + canvas + reader is the maximum row; no document panel is
    // conjured up beside them.
    expect(s.docPanelOpen).toBe(false);

    useWorkspaceStore.getState().setSourcePaneOpen(false);
    s = useWorkspaceStore.getState();
    // Nothing was borrowed, so nothing is handed back.
    expect(s.canvasVisible).toBe(true);
    expect(s.activeSourceId).toBeNull();
  });

  test("Canvas and Doc toggles swap the surface under an open reader, leaving it open", () => {
    useWorkspaceStore.setState({ moePanelOpen: true, canvasVisible: true, docPanelOpen: false });
    useWorkspaceStore.getState().setActiveSourceId("src-1");

    // Canvas → document.
    useWorkspaceStore.getState().openTab("doc-a", "docx");
    let s = useWorkspaceStore.getState();
    expect(s.docPanelOpen).toBe(true);
    expect(s.canvasVisible).toBe(false);
    expect(s.sourcePaneOpen).toBe(true);

    // Document → canvas, via the header toggle.
    useWorkspaceStore.getState().toggleCanvas();
    s = useWorkspaceStore.getState();
    expect(s.canvasVisible).toBe(true);
    expect(s.docPanelOpen).toBe(false);
    // The reader is untouched by either swap — it belongs to neither.
    expect(s.sourcePaneOpen).toBe(true);
    expect(s.activeSourceId).toBe("src-1");
  });

  test("with Moe closed the reader still just sits beside the canvas", () => {
    useWorkspaceStore.setState({ moePanelOpen: false, canvasVisible: true, docPanelOpen: false });

    useWorkspaceStore.getState().setActiveSourceId("src-1");

    expect(useWorkspaceStore.getState().canvasVisible).toBe(true);
  });

  test("closing Moe lifts the rule but re-opens nothing on its own", () => {
    useWorkspaceStore.setState({ moePanelOpen: true, canvasVisible: false, docPanelOpen: true });

    useWorkspaceStore.getState().toggleMoePanel();

    const s = useWorkspaceStore.getState();
    expect(s.moePanelOpen).toBe(false);
    expect(s.docPanelOpen).toBe(true);
    // The analyst brings the canvas back with its toggle; nothing
    // pops open behind their back.
    expect(s.canvasVisible).toBe(false);
  });

  test("full-screen editor keeps its exemption", () => {
    useWorkspaceStore.setState({
      moePanelOpen: true,
      canvasVisible: true,
      docPanelOpen: true,
      fullScreenEditor: true,
    });

    useWorkspaceStore.getState().openTab("doc-a", "docx");

    const s = useWorkspaceStore.getState();
    expect(s.fullScreenEditor).toBe(true);
    expect(s.canvasVisible).toBe(true);
    expect(s.docPanelOpen).toBe(true);
  });

  test("closing the last tab leaves the document panel on the new-document panel (D4)", () => {
    useWorkspaceStore.setState({ moePanelOpen: true });
    useWorkspaceStore.getState().openTab("doc-a", "docx");

    useWorkspaceStore.getState().closeTab("doc-a");

    const s = useWorkspaceStore.getState();
    expect(s.openTabs).toEqual([]);
    expect(s.docPanelOpen).toBe(true);
    expect(useDocumentStore.getState().activeDocumentId).toBeNull();
  });

  /**
   * S4 (C) — the reader's sidebar loan.
   *
   * On the commonest laptop row the reader did not fit beside the
   * document: 1440 viewport − 256 sidebar − 388 Moe = 796 of slot,
   * and 796 − 480 (the document's floor) = 316, four pixels short of
   * a readable 320 reader. So the drawer fell back to COVERING the
   * document on the setup most analysts use — the very defect the
   * companion layout exists to fix. Collapsing the rail to 48 returns
   * 208px and both fit. We borrow it, and we give it back.
   */
  describe("sidebar loan", () => {
    const realInnerWidth = window.innerWidth;

    function setRow(viewportWidth: number) {
      // jsdom does no layout, so documentElement.clientWidth is 0 and
      // readViewportWidth() falls through to innerWidth.
      window.innerWidth = viewportWidth;
    }

    beforeEach(() => {
      // 1440 with Moe stretched to 683 in a row that had no companion
      // in it. Order of yielding: the rail goes first, Moe only after
      // (see collapsingSidebarSeatsCompanion).
      setRow(1440);
      useWorkspaceStore.setState({
        moePanelOpen: true,
        moePanelWidth: 683,
        canvasVisible: false,
        docPanelOpen: true,
        sidebarCollapsed: false,
        sidebarWidth: 256,
        sourcePaneOpen: false,
        activeSourceId: null,
        companionSidebarClaim: "none",
      });
    });

    afterAll(() => {
      window.innerWidth = realInnerWidth;
    });

    test("opening the reader beside a document collapses the sidebar to make room", () => {
      useWorkspaceStore.getState().setActiveSourceId("src-1");

      const s = useWorkspaceStore.getState();
      expect(s.sidebarCollapsed).toBe(true);
      expect(s.companionSidebarClaim).toBe("companion");
      // 1440 − 48 = 1392 row; Moe then yields to 1392 − 480 − 320 = 592
      // and the reader gets its 320. With the rail still open Moe would
      // have had to drop to 384 while 256px of navigation sat unused.
      expect(1392 - 480 - 320).toBe(592);
      // The document is still there — the reader took width, not the doc.
      expect(s.docPanelOpen).toBe(true);
    });

    test("closing the reader gives the sidebar back", () => {
      useWorkspaceStore.getState().setActiveSourceId("src-1");
      expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(true);

      useWorkspaceStore.getState().setSourcePaneOpen(false);

      const s = useWorkspaceStore.getState();
      expect(s.sidebarCollapsed).toBe(false);
      expect(s.companionSidebarClaim).toBe("none");
    });

    test("an analyst who re-expands the rail keeps it — no re-collapse, no forced restore", () => {
      useWorkspaceStore.getState().setActiveSourceId("src-1");
      expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(true);

      // Their gesture, their rail.
      useWorkspaceStore.getState().toggleSidebar();
      expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(false);
      expect(useWorkspaceStore.getState().companionSidebarClaim).toBe("analyst");

      // Any later recompute while the reader shows must not take it again.
      useWorkspaceStore.getState().setActiveSourceId("src-2");
      expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(false);

      // And closing the reader must not "restore" a state they chose.
      useWorkspaceStore.getState().setSourcePaneOpen(false);
      const s = useWorkspaceStore.getState();
      expect(s.sidebarCollapsed).toBe(false);
      // Claim resets, so the next reader may ask for the rail again.
      expect(s.companionSidebarClaim).toBe("none");
    });

    test("an analyst who collapses the rail themselves keeps it collapsed after the reader closes", () => {
      useWorkspaceStore.setState({ sidebarCollapsed: true });
      useWorkspaceStore.getState().setActiveSourceId("src-1");
      // Already collapsed, so nothing was borrowed.
      expect(useWorkspaceStore.getState().companionSidebarClaim).toBe("none");

      useWorkspaceStore.getState().setSourcePaneOpen(false);
      expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(true);
    });

    test("a window too narrow to seat both even collapsed leaves the sidebar alone", () => {
      // 1100 − 48 − 388 = 664 of slot; 664 − 480 = 184 < 320. The
      // overlay fallback is the honest answer, and taking the rail
      // would cost the analyst their navigation for nothing.
      setRow(1100);

      useWorkspaceStore.getState().setActiveSourceId("src-1");

      const s = useWorkspaceStore.getState();
      expect(s.sidebarCollapsed).toBe(false);
      expect(s.companionSidebarClaim).toBe("none");
    });

    test("does NOT touch the rail when Moe is at its default and the reader already fits", () => {
      // 1440 − 256 rail = 1184 row; 1184 − 480 surface − 320 reader
      // leaves 384, and Moe only wants 380. Nothing has to yield, so
      // the analyst keeps their navigation.
      useWorkspaceStore.setState({ moePanelWidth: 380 });

      useWorkspaceStore.getState().setActiveSourceId("src-1");

      const s = useWorkspaceStore.getState();
      expect(s.sidebarCollapsed).toBe(false);
      expect(s.companionSidebarClaim).toBe("none");
    });

    test("lends on a 13\" row even at Moe's default width", () => {
      // 1280 − 256 = 1024; 1024 − 480 − 320 = 224, under Moe's 388.
      // Collapsed: 1232 − 480 − 320 = 432, room for Moe's 320 floor.
      setRow(1280);
      useWorkspaceStore.setState({ moePanelWidth: 388 });

      useWorkspaceStore.getState().setActiveSourceId("src-1");

      const s = useWorkspaceStore.getState();
      expect(s.sidebarCollapsed).toBe(true);
      expect(s.companionSidebarClaim).toBe("companion");
    });

    test("simple.data borrows the rail the same way, and gives it back", () => {
      // Same row, the other companion. Its floor is wider (400 vs the
      // reader's 320), so it needs the rail at least as badly.
      useWorkspaceStore.getState().toggleDataPanel();

      let s = useWorkspaceStore.getState();
      expect(s.dataPanelOpen).toBe(true);
      expect(s.sidebarCollapsed).toBe(true);
      expect(s.companionSidebarClaim).toBe("companion");

      useWorkspaceStore.getState().toggleDataPanel();
      s = useWorkspaceStore.getState();
      expect(s.dataPanelOpen).toBe(false);
      expect(s.sidebarCollapsed).toBe(false);
      expect(s.companionSidebarClaim).toBe("none");
    });

    test("borrows the rail for a reader opened beside the CANVAS too", () => {
      // Since the S4 (C) rework the reader never replaces the canvas,
      // so a canvas row needs the same room a document row does.
      useWorkspaceStore.setState({ canvasVisible: true, docPanelOpen: false });

      useWorkspaceStore.getState().setActiveSourceId("src-1");

      const s = useWorkspaceStore.getState();
      expect(s.canvasVisible).toBe(true);
      expect(s.sidebarCollapsed).toBe(true);
      expect(s.companionSidebarClaim).toBe("companion");
    });
  });

  /**
   * S4 (C) — the two right-hand companions. The layout reserves ONE
   * gutter, which is only sound because the store keeps them mutually
   * exclusive. These pin that, and pin the one way simple.data differs
   * from the reader: it feeds the work surface, so it never replaces it.
   */
  describe("companions (Source reader + simple.data)", () => {
    test("opening one companion closes the other, both ways round", () => {
      useWorkspaceStore.getState().setActiveSourceId("src-1");
      expect(useWorkspaceStore.getState().sourcePaneOpen).toBe(true);

      useWorkspaceStore.getState().toggleDataPanel();
      let s = useWorkspaceStore.getState();
      expect(s.dataPanelOpen).toBe(true);
      expect(s.sourcePaneOpen).toBe(false);
      expect(s.activeSourceId).toBeNull();

      useWorkspaceStore.getState().setActiveSourceId("src-2");
      s = useWorkspaceStore.getState();
      expect(s.activeSourceId).toBe("src-2");
      expect(s.dataPanelOpen).toBe(false);

      // And through the header [Sources] toggle, not just a citation.
      useWorkspaceStore.getState().toggleDataPanel();
      expect(useWorkspaceStore.getState().dataPanelOpen).toBe(true);
      useWorkspaceStore.getState().setSourcePaneOpen(true);
      expect(useWorkspaceStore.getState().dataPanelOpen).toBe(false);
    });

    test("simple.data sits beside the canvas — it never takes its place", () => {
      // The reader displaces a bare canvas (it IS the work then); the
      // data panel exists to pull a series INTO that canvas, so the
      // canvas has to stay on screen.
      useWorkspaceStore.setState({
        moePanelOpen: true,
        canvasVisible: true,
        docPanelOpen: false,
      });

      useWorkspaceStore.getState().toggleDataPanel();

      const s = useWorkspaceStore.getState();
      expect(s.dataPanelOpen).toBe(true);
      expect(s.canvasVisible).toBe(true);
    });

    test("swapping reader → simple.data leaves the canvas exactly where it was", () => {
      useWorkspaceStore.setState({
        moePanelOpen: true,
        canvasVisible: true,
        docPanelOpen: false,
      });
      useWorkspaceStore.getState().setActiveSourceId("src-1");
      expect(useWorkspaceStore.getState().canvasVisible).toBe(true);

      useWorkspaceStore.getState().toggleDataPanel();

      const s = useWorkspaceStore.getState();
      expect(s.dataPanelOpen).toBe(true);
      expect(s.sourcePaneOpen).toBe(false);
      expect(s.canvasVisible).toBe(true);
    });
  });

  test("toggling the doc panel off while it is the only surface shows the canvas (D13)", () => {
    useWorkspaceStore.setState({ moePanelOpen: true, canvasVisible: false, docPanelOpen: true });

    useWorkspaceStore.getState().toggleDocPanel();

    const s = useWorkspaceStore.getState();
    expect(s.docPanelOpen).toBe(false);
    expect(s.canvasVisible).toBe(true);
    expect(s.activePane).toBe("canvas");
  });
});

describe("Home v3 walk S3 — a new workspace's launch layout keeps the sidebar", () => {
  const original = window.innerWidth;
  const setWidth = (value: number) =>
    Object.defineProperty(window, "innerWidth", { configurable: true, value });
  afterEach(() => setWidth(original));

  it("on a wide screen the sidebar stays as the analyst left it", () => {
    setWidth(1440);
    useWorkspaceStore.setState({ sidebarCollapsed: false });
    useWorkspaceStore.getState().applyWorkspaceLaunchLayout();
    expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(false);
  });

  it("on a tight screen (<=1280px) it folds to its rail, the same rule as opening Moe", () => {
    setWidth(1280);
    useWorkspaceStore.setState({ sidebarCollapsed: false });
    useWorkspaceStore.getState().applyWorkspaceLaunchLayout();
    expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(true);
  });
});
