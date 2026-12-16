// @vitest-environment jsdom

/**
 * Sprint 31 (A.3) → Sprint 41 → Wave 2.1 — DocTabs render + interaction.
 *
 * Wave 2.1 promoted the strip into the AppHeader's middle slot. The
 * chrome changed (no bottom border, no cream background, active-tab
 * mustard-underline retired in favor of a sand pill) and the click
 * handler now invokes `activateTabAndOpenPane` so the doc pane comes
 * back when the user clicks a tab while the pane is closed.
 *
 * Sprint 41 retired the always-present Canvas tab from this strip.
 * Canvas + doc visibility are independent header toggles now (the
 * AppHeader [Moe][Canvas][Doc] cluster), so the strip is strictly
 * a per-doc tab list:
 *   - Renders null when openTabs is empty.
 *   - One chip per open doc, in insertion order.
 *   - The active chip is whichever matches activeDocumentId.
 *
 * S4 (Batch B) rebuilt the strip. What that changes here:
 *   - The right rail is gone (B5). Reload, expand and close live
 *     inside the ACTIVE tab (B4); the save status is the active tab's
 *     status-dot tooltip; the last-save-error chip is the only thing
 *     that may still render beside the tabs.
 *   - "+" sits outside the scroll container (B3) so it can't scroll
 *     away.
 *   - A pptx tab carries the Review pill inside it (B7).
 *   - Chips are dnd-kit sortables (B8) — which is why queries for
 *     role="status" have to skip dnd-kit's own live region.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { DocHeaderActions } from "../doc-header-actions";
import { DocTabs } from "../doc-tabs";
import { useDocumentStore } from "@/lib/document-store";
import { useWorkspaceStore, type OpenTab } from "@/lib/workspace-store";

type DocFormat = OpenTab["format"];

interface SeedDoc {
  id: string;
  title: string;
  format: DocFormat;
}

/**
 * Seed both stores so the component has the data it needs.
 */
function seedStores(
  docs: SeedDoc[],
  options: {
    activeDocumentId?: string | null;
    live?: Record<string, boolean>;
    lastSavedAt?: Date | null;
    isSaving?: boolean;
    isDirty?: boolean;
    saveError?: string | null;
    docPanelOpen?: boolean;
  } = {}
) {
  const docsById: Record<string, unknown> = {};
  for (const d of docs) {
    docsById[d.id] = {
      id: d.id,
      workspaceId: "ws-test",
      title: d.title,
      format: d.format,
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
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
    };
  }
  useDocumentStore.setState({
    docsById: docsById as never,
    docOrder: docs.map((d) => d.id),
    activeDocumentId:
      options.activeDocumentId === undefined ? (docs[0]?.id ?? null) : options.activeDocumentId,
    isDirty: options.isDirty ?? false,
    isSaving: options.isSaving ?? false,
    lastSavedAt: options.lastSavedAt ?? null,
    saveError: options.saveError ?? null,
  });

  const openTabs: OpenTab[] = docs.map((d, i) => ({
    docId: d.id,
    format: d.format,
    openedAt: i,
    lastActiveAt: i,
    live: options.live?.[d.id] ?? true,
  }));
  useWorkspaceStore.setState({
    openTabs,
    docPanelOpen: options.docPanelOpen ?? docs.length > 0,
  });
}

// Wave 2.1 — capture the real workspace-store actions at module load
// so tests that swap them for spies (via setState) can be reset to
// the real implementations in beforeEach. Without this, a test that
// stubs out `activateTabAndOpenPane` corrupts the action for every
// later test that needs the real behavior (Zustand's setState merges
// — there's no per-test reset built in).
const realWorkspaceActions = {
  activateTab: useWorkspaceStore.getState().activateTab,
  activateTabAndOpenPane: useWorkspaceStore.getState().activateTabAndOpenPane,
  closeTab: useWorkspaceStore.getState().closeTab,
  reconcileOpenTabsWithDocuments: useWorkspaceStore.getState().reconcileOpenTabsWithDocuments,
  bumpDocReloadKey: useWorkspaceStore.getState().bumpDocReloadKey,
};
// Sprint 3 (G-2) — same real-action capture for document-store's
// renameDocument, which the double-click-rename tests stub out.
const realDocumentActions = {
  renameDocument: useDocumentStore.getState().renameDocument,
};

beforeEach(() => {
  // Wipe both stores so leftover state from a prior test doesn't
  // leak into the next render. Restore the real action implementations
  // so spy-based tests don't bleed into integration-style tests.
  useWorkspaceStore.setState({
    openTabs: [],
    docPanelOpen: false,
    docReloadKeys: {},
    activateTab: realWorkspaceActions.activateTab,
    activateTabAndOpenPane: realWorkspaceActions.activateTabAndOpenPane,
    closeTab: realWorkspaceActions.closeTab,
    reconcileOpenTabsWithDocuments: realWorkspaceActions.reconcileOpenTabsWithDocuments,
    bumpDocReloadKey: realWorkspaceActions.bumpDocReloadKey,
  });
  useDocumentStore.setState({
    docsById: {},
    docOrder: [],
    activeDocumentId: null,
    isDirty: false,
    isSaving: false,
    lastSavedAt: null,
    saveError: null,
    renameDocument: realDocumentActions.renameDocument,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("DocTabs", () => {
  // ── Sprint 41 — strip renders nothing without docs ─────────────

  it("renders null when openTabs is empty (no docs open)", () => {
    const { container } = render(<DocTabs />);
    expect(container.querySelector("[data-testid='doc-tabs-strip']")).toBeNull();
  });

  it("does NOT render a Canvas tab (retired in Sprint 41)", () => {
    seedStores([{ id: "d1", title: "Strategy Memo", format: "docx" }]);
    render(<DocTabs />);
    expect(screen.queryByTestId("doc-tab-canvas")).toBeNull();
  });

  // ── Per-doc tab coverage ────────────────────────────────────────

  it("renders one tab per open tab with the doc title", () => {
    seedStores([
      { id: "d1", title: "Strategy Memo", format: "docx" },
      { id: "d2", title: "Q3 Forecast", format: "xlsx" },
      { id: "d3", title: "Pitch Deck", format: "pptx" },
    ]);
    render(<DocTabs />);
    expect(screen.getByTestId("doc-tab-d1")).toBeTruthy();
    expect(screen.getByTestId("doc-tab-d2")).toBeTruthy();
    expect(screen.getByTestId("doc-tab-d3")).toBeTruthy();
    expect(screen.getByText("Strategy Memo")).toBeTruthy();
    expect(screen.getByText("Q3 Forecast")).toBeTruthy();
    expect(screen.getByText("Pitch Deck")).toBeTruthy();
  });

  it("active doc tab has aria-selected='true'; inactive tabs have 'false'", () => {
    seedStores(
      [
        { id: "d1", title: "First", format: "docx" },
        { id: "d2", title: "Second", format: "docx" },
      ],
      { activeDocumentId: "d2", docPanelOpen: true }
    );
    render(<DocTabs />);
    const t1 = screen.getByTestId("doc-tab-d1");
    const t2 = screen.getByTestId("doc-tab-d2");
    expect(t1.getAttribute("aria-selected")).toBe("false");
    expect(t2.getAttribute("aria-selected")).toBe("true");
  });

  it("renders tab wrappers without nesting buttons", () => {
    seedStores([{ id: "d1", title: "First", format: "docx" }], {
      activeDocumentId: "d1",
      docPanelOpen: true,
    });
    render(<DocTabs />);
    expect(screen.getByTestId("doc-tab-d1").tagName).toBe("DIV");
    expect(screen.getByLabelText("Enter fullscreen").tagName).toBe("BUTTON");
  });

  it("click on inactive tab calls activateTabAndOpenPane with that docId (Wave 2.1)", () => {
    // Wave 2.1 — clicking a tab in the header should activate it AND
    // ensure the doc pane is open. The new combined action carries
    // both effects so we never render an intermediate frame where the
    // tab is active but the pane is still closed.
    seedStores(
      [
        { id: "d1", title: "First", format: "docx" },
        { id: "d2", title: "Second", format: "docx" },
      ],
      { activeDocumentId: "d1", docPanelOpen: true }
    );
    const activateAndOpenSpy = vi.fn();
    useWorkspaceStore.setState({ activateTabAndOpenPane: activateAndOpenSpy });

    render(<DocTabs />);
    fireEvent.click(screen.getByTestId("doc-tab-d2"));
    expect(activateAndOpenSpy).toHaveBeenCalledTimes(1);
    expect(activateAndOpenSpy).toHaveBeenCalledWith("d2");
  });

  it("Enter on an inactive tab calls activateTabAndOpenPane with that docId", () => {
    seedStores(
      [
        { id: "d1", title: "First", format: "docx" },
        { id: "d2", title: "Second", format: "docx" },
      ],
      { activeDocumentId: "d1", docPanelOpen: true }
    );
    const activateAndOpenSpy = vi.fn();
    useWorkspaceStore.setState({ activateTabAndOpenPane: activateAndOpenSpy });

    render(<DocTabs />);
    fireEvent.keyDown(screen.getByTestId("doc-tab-d2"), { key: "Enter" });
    expect(activateAndOpenSpy).toHaveBeenCalledTimes(1);
    expect(activateAndOpenSpy).toHaveBeenCalledWith("d2");
  });

  it("does not render stale openTabs whose documents are missing", async () => {
    seedStores([{ id: "d1", title: "First", format: "docx" }], {
      activeDocumentId: "d1",
      docPanelOpen: true,
    });
    useWorkspaceStore.setState({
      openTabs: [
        ...useWorkspaceStore.getState().openTabs,
        {
          docId: "missing-doc",
          format: "docx",
          openedAt: 2,
          lastActiveAt: 2,
          live: true,
        },
      ],
    });

    render(<DocTabs />);
    expect(screen.getByTestId("doc-tab-d1")).toBeTruthy();
    expect(screen.queryByTestId("doc-tab-missing-doc")).toBeNull();
    expect(screen.queryByText("Untitled")).toBeNull();
    await waitFor(() =>
      expect(useWorkspaceStore.getState().openTabs.map((tab) => tab.docId)).toEqual(["d1"])
    );
  });

  it("clicking a tab while doc pane is closed opens the pane AND activates the tab", () => {
    // Wave 2.1 — end-to-end check against the real store action: the
    // combined activateTabAndOpenPane should flip docPanelOpen to
    // true even if it was false before the click, AND drive the
    // document-store's activeDocumentId to the clicked tab.
    seedStores(
      [
        { id: "d1", title: "First", format: "docx" },
        { id: "d2", title: "Second", format: "docx" },
      ],
      { activeDocumentId: "d1", docPanelOpen: false }
    );

    render(<DocTabs />);
    fireEvent.click(screen.getByTestId("doc-tab-d2"));

    expect(useWorkspaceStore.getState().docPanelOpen).toBe(true);
    expect(useDocumentStore.getState().activeDocumentId).toBe("d2");
  });

  it("click on close X calls closeTab and does NOT also activate the tab", () => {
    seedStores(
      [
        { id: "d1", title: "First", format: "docx" },
        { id: "d2", title: "Second", format: "docx" },
      ],
      { activeDocumentId: "d1", docPanelOpen: true }
    );
    const activateAndOpenSpy = vi.fn();
    const closeSpy = vi.fn();
    useWorkspaceStore.setState({
      activateTabAndOpenPane: activateAndOpenSpy,
      closeTab: closeSpy,
    });

    render(<DocTabs />);
    // The close X is the element with aria-label "Close Second" — it
    // sits inside the doc-tab-d2 button. Clicking it should bubble up
    // unless stopPropagation works.
    const closeX = screen.getByLabelText("Close Second");
    fireEvent.click(closeX);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(closeSpy).toHaveBeenCalledWith("d2");
    expect(activateAndOpenSpy).not.toHaveBeenCalled();
  });

  // ── Wave 3.1 — in-panel chrome restored ────────────────────────

  it("strip container has h-9 height, border-b, and cream background (Wave 3.1 in-panel)", () => {
    // Wave 2.1 had dropped `h-9 border-b bg-paper-cream` because the
    // strip lived inside the global AppHeader's `h-12` row and took
    // its height via `h-full`. Wave 3.0 moved the mount back into
    // DocPanel but left the className as `h-full items-center` —
    // which then stretched the strip to the full panel height
    // (~637px on a 13" laptop) and centered the per-tab chip
    // vertically in the middle of the panel ("tab floating in the
    // middle of the canvas" visual). Wave 3.1 restored the 36px
    // strip-at-top register with a bottom border + cream background
    // that visually distinguishes the strip from the viewer below.
    // Regression guard so a future refactor doesn't silently
    // re-introduce the full-height stretch.
    seedStores([{ id: "d1", title: "First", format: "docx" }]);
    render(<DocTabs />);
    const strip = screen.getByTestId("doc-tabs-strip");
    expect(strip.className).toMatch(/\bh-9\b/);
    expect(strip.className).toMatch(/border-b/);
    expect(strip.className).toMatch(/bg-paper-cream/);
    expect(strip.className).not.toMatch(/\bh-full\b/);
  });

  it("active tab uses the bg-paper-sand pill (NOT the retired mustard underline)", () => {
    // Wave 2.1 — the Sprint 34 mustard underline was specifically
    // designed to "tie" the tab to the doc-panel directly below.
    // With tabs now in the header (and the panes potentially N pixels
    // away or hidden entirely) that visual tie no longer maps to
    // anything real. Active state mirrors the [Moe][Canvas][Doc]
    // cluster's active visual (bg-paper-sand) so the header reads as
    // a single band where every active control wears the same
    // affordance.
    seedStores(
      [
        { id: "d1", title: "First", format: "docx" },
        { id: "d2", title: "Second", format: "docx" },
      ],
      { activeDocumentId: "d1", docPanelOpen: true }
    );
    render(<DocTabs />);
    const active = screen.getByTestId("doc-tab-d1");
    const inactive = screen.getByTestId("doc-tab-d2");
    expect(active.className).toMatch(/bg-paper-sand/);
    expect(active.className).toMatch(/text-ink-dark/);
    expect(inactive.className).not.toMatch(/bg-paper-sand(?!.*hover:)/);
    // The retired mustard-underline span must not render anywhere.
    expect(active.querySelector(".bg-accent-mustard")).toBeNull();
  });

  it("close is always visible on the active tab but hover-only on inactive tabs (Wave 3.1)", () => {
    // Wave 3.1 — the CEO wants the close affordance discoverable on
    // the active tab (where a quick close is most likely) while the
    // rest of the strip stays calm with hover-to-reveal.
    seedStores(
      [
        { id: "d1", title: "First", format: "docx" },
        { id: "d2", title: "Second", format: "docx" },
      ],
      { activeDocumentId: "d1", docPanelOpen: true }
    );
    render(<DocTabs />);
    const activeClose = screen.getByLabelText("Close First");
    const inactiveClose = screen.getByLabelText("Close Second");
    // Active: visible by default, no opacity gymnastics.
    expect(activeClose.className).not.toMatch(/opacity-0/);
    expect(activeClose.className).not.toMatch(/group-hover:opacity-100/);
    // Inactive: hover-to-reveal preserved, and out of flow so it can't
    // spend the narrow chip's width on something nothing can see (an
    // in-flow close left one letter of the title at the 96px floor).
    expect(inactiveClose.className).toMatch(/opacity-0/);
    expect(inactiveClose.className).toMatch(/group-hover:opacity-100/);
    expect(inactiveClose.className).toMatch(/\babsolute\b/);
    expect(activeClose.className).not.toMatch(/\babsolute\b/);
  });

  it("keeps an inactive tab's close button in the DOM and clickable while it is out of flow", () => {
    // Out of flow is a layout change, not a removal: the button is
    // still rendered, still labelled, and still closes its own tab.
    seedStores(
      [
        { id: "d1", title: "First", format: "docx" },
        { id: "d2", title: "Second", format: "docx" },
      ],
      { activeDocumentId: "d1", docPanelOpen: true }
    );
    const closeSpy = vi.fn();
    useWorkspaceStore.setState({ closeTab: closeSpy });

    render(<DocTabs />);
    const inactiveClose = screen.getByLabelText("Close Second");
    expect(screen.getByTestId("doc-tab-d2").contains(inactiveClose)).toBe(true);
    fireEvent.click(inactiveClose);
    expect(closeSpy).toHaveBeenCalledWith("d2");
  });

  // ── S4 (B4) — reload, expand and close inside the active tab ─────

  it("the active tab carries reload, expand and close as three uniform icon buttons", () => {
    seedStores(
      [
        { id: "d1", title: "First", format: "docx" },
        { id: "d2", title: "Second", format: "docx" },
      ],
      { activeDocumentId: "d1", docPanelOpen: true }
    );
    useWorkspaceStore.setState({ fullScreenEditor: false });
    render(<DocTabs />);

    const activeTab = screen.getByTestId("doc-tab-d1");
    const reload = screen.getByTestId("doc-panel-reload-button");
    const expand = screen.getByLabelText("Enter fullscreen");
    const close = screen.getByLabelText("Close First");

    for (const control of [reload, expand, close]) {
      expect(activeTab.contains(control)).toBe(true);
      expect(control.tagName).toBe("BUTTON");
    }
    // Uniform box + hit area: the three share one class string (close
    // adds only its own hover colour).
    expect(expand.className).toBe(reload.className);
    expect(close.className).toContain(reload.className);
    // Order inside the tab: reload, then expand, then close.
    const order = Array.from(activeTab.querySelectorAll("button")) as HTMLElement[];
    expect(order.indexOf(reload)).toBeLessThan(order.indexOf(expand));
    expect(order.indexOf(expand)).toBeLessThan(order.indexOf(close));
  });

  it("inactive tabs carry only a close button — no reload, no expand", () => {
    seedStores(
      [
        { id: "d1", title: "First", format: "docx" },
        { id: "d2", title: "Second", format: "docx" },
      ],
      { activeDocumentId: "d1", docPanelOpen: true }
    );
    render(<DocTabs />);
    const inactiveTab = screen.getByTestId("doc-tab-d2");
    expect(inactiveTab.contains(screen.getByTestId("doc-panel-reload-button"))).toBe(false);
    expect(Array.from(inactiveTab.querySelectorAll("button"))).toHaveLength(1);
    expect(inactiveTab.contains(screen.getByLabelText("Close Second"))).toBe(true);
  });

  // ── Sprint 34 chrome-consolidation coverage ──────────────────────

  it("active doc tab renders the inline fullscreen toggle (Enter fullscreen) button", () => {
    seedStores(
      [
        { id: "d1", title: "First", format: "docx" },
        { id: "d2", title: "Second", format: "docx" },
      ],
      { activeDocumentId: "d1", docPanelOpen: true }
    );
    // FullscreenToggleButton's aria-label is "Enter fullscreen" when
    // fullScreenEditor is false (which is the default seeded state).
    useWorkspaceStore.setState({ fullScreenEditor: false });
    render(<DocTabs />);
    const fsButton = screen.getByLabelText("Enter fullscreen");
    expect(fsButton).toBeTruthy();
    // Confirm it sits inside the active tab, not the inactive one.
    const activeTab = screen.getByTestId("doc-tab-d1");
    expect(activeTab.contains(fsButton)).toBe(true);
  });

  it("Esc pressed on the fullscreen button reaches the window (S4 D16)", () => {
    // The shell's Esc-leaves-fullscreen listener is on `window`. Focus
    // is still on this button right after the analyst clicks it, so a
    // wrapper that stops every key here makes Esc a dead key.
    seedStores([{ id: "d1", title: "First", format: "docx" }], {
      activeDocumentId: "d1",
      docPanelOpen: true,
    });
    render(<DocTabs />);
    const seen: string[] = [];
    const onKey = (e: KeyboardEvent) => seen.push(e.key);
    window.addEventListener("keydown", onKey);
    try {
      fireEvent.keyDown(screen.getByLabelText("Enter fullscreen"), { key: "Escape" });
    } finally {
      window.removeEventListener("keydown", onKey);
    }
    expect(seen).toEqual(["Escape"]);
  });

  it("inactive tabs do NOT render a fullscreen toggle button", () => {
    seedStores(
      [
        { id: "d1", title: "First", format: "docx" },
        { id: "d2", title: "Second", format: "docx" },
      ],
      { activeDocumentId: "d1", docPanelOpen: true }
    );
    useWorkspaceStore.setState({ fullScreenEditor: false });
    render(<DocTabs />);
    const inactiveTab = screen.getByTestId("doc-tab-d2");
    // Inactive tab should not contain ANY button with the fullscreen
    // aria-label. queryAllByLabelText returns the active tab's
    // toggle; we just need to check it isn't INSIDE the inactive tab.
    const toggles = screen.queryAllByLabelText("Enter fullscreen");
    expect(toggles).toHaveLength(1);
    expect(inactiveTab.contains(toggles[0]!)).toBe(false);
  });

  it("does NOT render an Open Moe button (retired in Sprint 36 polish — duplicate of header trigger)", () => {
    seedStores([{ id: "d1", title: "First", format: "docx" }]);
    render(<DocTabs />);
    expect(screen.queryByLabelText("Open Moe")).toBeNull();
  });

  // ── S4 (B5) — the save status lives on the active tab's dot ──────

  it("puts the save status on the active tab's dot (title + aria-label), not as text in the strip", () => {
    seedStores(
      [{ id: "d1", title: "Strategy Memo", format: "docx" }],
      // Recent save — falls into "Saved · just now" / "Saved" branch.
      { lastSavedAt: new Date() }
    );
    render(<DocTabs />);
    // The exact label depends on Date.now() vs lastSavedAt math; both
    // "Saved" and "Saved · just now" are valid here.
    const dot = screen.getByTestId("doc-tab-status-d1");
    expect(screen.getByTestId("doc-tab-d1").contains(dot)).toBe(true);
    expect(dot.getAttribute("title") ?? "").toMatch(/^Saved/);
    expect(dot.getAttribute("aria-label") ?? "").toMatch(/^Saved/);
    // Nothing prints the status as text in the strip any more.
    expect(within(screen.getByTestId("doc-tabs-strip")).queryByText(/^Saved/)).toBeNull();
  });

  it("gives an inactive tab's dot no status label", () => {
    seedStores(
      [
        { id: "d1", title: "First", format: "docx" },
        { id: "d2", title: "Second", format: "docx" },
      ],
      { activeDocumentId: "d1", docPanelOpen: true, lastSavedAt: new Date() }
    );
    render(<DocTabs />);
    const dot = screen.getByTestId("doc-tab-status-d2");
    expect(dot.getAttribute("aria-label")).toBeNull();
    expect(dot.getAttribute("title")).toBeNull();
    expect(dot.getAttribute("aria-hidden")).toBe("true");
  });

  it("suppresses the save status when the active doc is a PDF", () => {
    seedStores([{ id: "d1", title: "Source Report", format: "pdf" }], { lastSavedAt: new Date() });
    render(<DocTabs />);
    // PDFs are read-only — there's nothing to say about saving.
    expect(screen.getByTestId("doc-tab-status-d1").getAttribute("aria-label")).toBeNull();
  });

  // ── S4 (B5) — nothing but tabs, "+" and (on error) the chip ──────

  it("renders nothing besides the tabs and the '+' when there is no save error", () => {
    seedStores([{ id: "d1", title: "First", format: "docx" }], {
      activeDocumentId: "d1",
      docPanelOpen: true,
    });
    render(<DocTabs />);
    const strip = screen.getByTestId("doc-tabs-strip");
    // No Deck, no Review, no status text — and the reload button is
    // inside the tab, not loose in the strip.
    expect(screen.queryByTestId("doc-panel-make-deck-button")).toBeNull();
    expect(screen.queryByTestId("doc-panel-review-button")).toBeNull();
    expect(screen.queryByTestId("doc-panel-last-save-error")).toBeNull();
    expect(
      screen.getByTestId("doc-tab-d1").contains(screen.getByTestId("doc-panel-reload-button"))
    ).toBe(true);
    // The tab list, the "+", and the right end holding only the document's own buttons (none here).
    const children = Array.from(strip.children);
    expect(children).toHaveLength(3);
    expect(children[0]!.contains(screen.getByTestId("doc-tabs-scroller"))).toBe(true);
    expect(children[1]).toBe(screen.getByTestId("doc-tabs-new"));
    expect(children[2]!.className).toMatch(/ml-auto/);
    expect(children[2]!.children).toHaveLength(1);
    expect(screen.getByTestId("doc-header-actions").childElementCount).toBe(0);
  });

  it("the active document's own buttons land at the strip's right end (no bar under it)", () => {
    seedStores([{ id: "d1", title: "First", format: "docx" }], {
      activeDocumentId: "d1",
      docPanelOpen: true,
    });
    render(
      <>
        <DocTabs />
        <DocHeaderActions active>
          <button type="button">Versions</button>
        </DocHeaderActions>
        <DocHeaderActions active={false}>
          <button type="button">Hidden tab</button>
        </DocHeaderActions>
      </>
    );
    const slot = screen.getByTestId("doc-header-actions");
    expect(slot.textContent).toBe("Versions");
    expect(screen.queryByText("Hidden tab")).toBeNull();
    expect(screen.queryByTestId("doc-header-actions-inline")).toBeNull();
  });

  it("renders the last-save-error chip, pinned at the far right, only when a save has failed", () => {
    seedStores([{ id: "d1", title: "First", format: "docx" }], {
      activeDocumentId: "d1",
      docPanelOpen: true,
    });
    useDocumentStore.setState((s) => ({
      docsById: {
        ...s.docsById,
        d1: { ...s.docsById.d1!, lastSaveError: new Date().toISOString() },
      },
    }));
    render(<DocTabs />);
    const chip = screen.getByTestId("doc-panel-last-save-error");
    const strip = screen.getByTestId("doc-tabs-strip");
    // In the right-end group, before the document's own buttons.
    expect(strip.lastElementChild!.className).toMatch(/ml-auto/);
    expect(strip.lastElementChild!.firstElementChild).toBe(chip);
  });

  // ── S4 (B3) — the "+" is pinned outside the scrolling area ───────

  it("renders the '+' inside the strip but OUTSIDE the scroll container", () => {
    seedStores([{ id: "d1", title: "First", format: "docx" }], {
      activeDocumentId: "d1",
      docPanelOpen: true,
    });
    render(<DocTabs />);
    const plus = screen.getByTestId("doc-tabs-new");
    const scroller = screen.getByTestId("doc-tabs-scroller");
    expect(screen.getByTestId("doc-tabs-strip").contains(plus)).toBe(true);
    expect(scroller.contains(plus)).toBe(false);
    // The tabs themselves ARE in the scroller.
    expect(scroller.contains(screen.getByTestId("doc-tab-d1"))).toBe(true);
  });

  it("hides the native scrollbar and keeps scroll padding for the edge fade", () => {
    // A native bar under the chips pushed them up inside the 36px row;
    // the chevrons and fades are the affordance instead. The scroll
    // padding is what stops scrollIntoView("nearest") from parking a
    // chip's right end underneath that fade.
    seedStores([{ id: "d1", title: "First", format: "docx" }], {
      activeDocumentId: "d1",
      docPanelOpen: true,
    });
    render(<DocTabs />);
    const scroller = screen.getByTestId("doc-tabs-scroller");
    // globals.css owns the rule ([data-no-scrollbar], unlayered).
    expect(scroller.hasAttribute("data-no-scrollbar")).toBe(true);
    expect(scroller.className).toMatch(/scroll-px-5/);
  });

  it("scrolls the active tab into view after layout, and again when it resizes", async () => {
    // The chip grows when it becomes active (three controls, and the
    // Review pill on a deck), so the scroll has to run after layout —
    // a same-commit call aims at the narrower box.
    const scrollIntoView = vi.fn();
    const had = Object.prototype.hasOwnProperty.call(Element.prototype, "scrollIntoView");
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      seedStores(
        [
          { id: "d1", title: "First", format: "docx" },
          { id: "d2", title: "Second", format: "docx" },
        ],
        { activeDocumentId: "d2", docPanelOpen: true }
      );
      render(<DocTabs />);

      await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
      expect(scrollIntoView.mock.instances[0]).toBe(screen.getByTestId("doc-tab-d2"));
      expect(scrollIntoView).toHaveBeenCalledWith({
        block: "nearest",
        inline: "nearest",
        behavior: "smooth",
      });
    } finally {
      if (had) Element.prototype.scrollIntoView = original;
      else delete (Element.prototype as Partial<Element>).scrollIntoView;
    }
  });

  it("treats a scrollLeft within 2px of an end as being at that end (no chevron pointing at nothing)", () => {
    // The scroller has left padding and fractional chip widths, so
    // "scrolled to the start" lands a pixel or two off zero. Measured
    // strictly, that kept the left chevron up with the first tab fully
    // in view. jsdom reports no layout, so the overflow is faked here:
    // a scrollWidth wider than the box, parked 2px from the start.
    seedStores(
      [
        { id: "d1", title: "First", format: "docx" },
        { id: "d2", title: "Second", format: "docx" },
      ],
      { activeDocumentId: "d1", docPanelOpen: true }
    );
    render(<DocTabs />);
    const scroller = screen.getByTestId("doc-tabs-scroller");
    for (const [prop, value] of [
      ["clientWidth", 200],
      ["scrollWidth", 400],
      ["scrollLeft", 2],
    ] as const) {
      Object.defineProperty(scroller, prop, { configurable: true, value });
    }
    fireEvent.scroll(scroller);

    // The left chevron keeps its slot (so the scroller never changes
    // width mid-scroll) but is inert: nothing is behind it.
    expect((screen.getByTestId("doc-tabs-scroll-left") as HTMLButtonElement).disabled).toBe(true);
    // The other end is genuinely far away — that chevron is live.
    expect((screen.getByTestId("doc-tabs-scroll-right") as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows no scroll chevrons when nothing overflows", () => {
    seedStores([{ id: "d1", title: "First", format: "docx" }], {
      activeDocumentId: "d1",
      docPanelOpen: true,
    });
    render(<DocTabs />);
    expect(screen.queryByTestId("doc-tabs-scroll-left")).toBeNull();
    expect(screen.queryByTestId("doc-tabs-scroll-right")).toBeNull();
  });

  // ── S4 (B7) — Review inside the active presentation tab ──────────

  it("shows no Review control on an active pptx tab: the slide review is parked (22 Oct)", () => {
    seedStores([{ id: "d1", title: "Board Deck", format: "pptx" }], {
      activeDocumentId: "d1",
      docPanelOpen: true,
    });
    render(<DocTabs />);
    expect(screen.getByTestId("doc-tab-d1")).toBeTruthy();
    expect(screen.queryByTestId("doc-panel-review-button")).toBeNull();
  });

  it("does not render Review for other formats, or for an inactive pptx tab", () => {
    seedStores(
      [
        { id: "d1", title: "First", format: "docx" },
        { id: "d2", title: "Board Deck", format: "pptx" },
      ],
      { activeDocumentId: "d1", docPanelOpen: true }
    );
    render(<DocTabs />);
    expect(screen.queryByTestId("doc-panel-review-button")).toBeNull();
  });

  // ── S4 (B8) — the sortable strip still renders its tabs ──────────

  it("renders every tab inside the sortable context (drag to reorder)", () => {
    seedStores(
      [
        { id: "d1", title: "First", format: "docx" },
        { id: "d2", title: "Second", format: "docx" },
        { id: "d3", title: "Third", format: "docx" },
      ],
      { activeDocumentId: "d1", docPanelOpen: true }
    );
    render(<DocTabs />);
    const scroller = screen.getByTestId("doc-tabs-scroller");
    expect(
      Array.from(scroller.querySelectorAll("[role='tab']")).map((el) =>
        el.getAttribute("data-testid")
      )
    ).toEqual(["doc-tab-d1", "doc-tab-d2", "doc-tab-d3"]);
  });

  // ── Sprint 3 (F-1) — manual reload affordance ────────────────────

  it("renders a reload button inside the active tab whenever a doc is active", () => {
    seedStores([{ id: "d1", title: "First", format: "docx" }], {
      activeDocumentId: "d1",
      docPanelOpen: true,
    });
    render(<DocTabs />);
    expect(screen.getByTestId("doc-panel-reload-button")).toBeTruthy();
  });

  it("does not render the reload button when there is no active document", () => {
    seedStores([{ id: "d1", title: "First", format: "docx" }], {
      activeDocumentId: null,
      docPanelOpen: true,
    });
    render(<DocTabs />);
    expect(screen.queryByTestId("doc-panel-reload-button")).toBeNull();
  });

  it("clicking reload bumps docReloadKeys for the active document", () => {
    seedStores([{ id: "d1", title: "First", format: "docx" }], {
      activeDocumentId: "d1",
      docPanelOpen: true,
    });
    render(<DocTabs />);
    expect(useWorkspaceStore.getState().docReloadKeys.d1 ?? 0).toBe(0);
    fireEvent.click(screen.getByTestId("doc-panel-reload-button"));
    expect(useWorkspaceStore.getState().docReloadKeys.d1).toBe(1);
    fireEvent.click(screen.getByTestId("doc-panel-reload-button"));
    expect(useWorkspaceStore.getState().docReloadKeys.d1).toBe(2);
  });

  // ── Sprint 3 (G-2) — double-click-to-rename re-add + race guard ──

  it("double-click on a tab that's been open for a while enters rename mode", () => {
    // seedStores stamps openedAt from the array index (0, 1, ...), which
    // is always well outside RENAME_GUARD_MS relative to Date.now() —
    // this models a tab that's been open for a while, not a freshly
    // created one.
    seedStores([{ id: "d1", title: "Strategy Memo", format: "docx" }], {
      activeDocumentId: "d1",
      docPanelOpen: true,
    });
    render(<DocTabs />);
    fireEvent.doubleClick(screen.getByTestId("doc-tab-d1"));
    const input = screen.getByTestId("doc-tab-rename-input-d1") as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(input.value).toBe("Strategy Memo");
  });

  it("double-click on a tab opened within the guard window does NOT enter rename mode (Sprint 14 race guard)", () => {
    seedStores([{ id: "d1", title: "Strategy Memo", format: "docx" }], {
      activeDocumentId: "d1",
      docPanelOpen: true,
    });
    // Simulate a tab that was JUST opened (e.g. the new-doc
    // auto-activate race the Sprint 14 removal was about) by
    // overwriting openedAt to "now".
    useWorkspaceStore.setState({
      openTabs: useWorkspaceStore
        .getState()
        .openTabs.map((t) => (t.docId === "d1" ? { ...t, openedAt: Date.now() } : t)),
    });
    render(<DocTabs />);
    fireEvent.doubleClick(screen.getByTestId("doc-tab-d1"));
    expect(screen.queryByTestId("doc-tab-rename-input-d1")).toBeNull();
  });

  it("Enter commits the rename via document-store.renameDocument", async () => {
    seedStores([{ id: "d1", title: "Strategy Memo", format: "docx" }], {
      activeDocumentId: "d1",
      docPanelOpen: true,
    });
    const renameSpy = vi.fn().mockResolvedValue(undefined);
    useDocumentStore.setState({ renameDocument: renameSpy });

    render(<DocTabs />);
    fireEvent.doubleClick(screen.getByTestId("doc-tab-d1"));
    const input = screen.getByTestId("doc-tab-rename-input-d1") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Renamed Memo" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(renameSpy).toHaveBeenCalledWith("d1", "Renamed Memo");
    await waitFor(() => expect(screen.queryByTestId("doc-tab-rename-input-d1")).toBeNull());
  });

  it("Escape cancels rename without calling renameDocument", () => {
    seedStores([{ id: "d1", title: "Strategy Memo", format: "docx" }], {
      activeDocumentId: "d1",
      docPanelOpen: true,
    });
    const renameSpy = vi.fn().mockResolvedValue(undefined);
    useDocumentStore.setState({ renameDocument: renameSpy });

    render(<DocTabs />);
    fireEvent.doubleClick(screen.getByTestId("doc-tab-d1"));
    const input = screen.getByTestId("doc-tab-rename-input-d1") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Should not save" } });
    fireEvent.keyDown(input, { key: "Escape" });

    expect(screen.queryByTestId("doc-tab-rename-input-d1")).toBeNull();
    expect(renameSpy).not.toHaveBeenCalled();
  });

  it("clicking the tab while renaming does not activate it", () => {
    seedStores(
      [
        { id: "d1", title: "First", format: "docx" },
        { id: "d2", title: "Second", format: "docx" },
      ],
      { activeDocumentId: "d1", docPanelOpen: true }
    );
    const activateAndOpenSpy = vi.fn();
    useWorkspaceStore.setState({ activateTabAndOpenPane: activateAndOpenSpy });

    render(<DocTabs />);
    fireEvent.doubleClick(screen.getByTestId("doc-tab-d1"));
    expect(screen.getByTestId("doc-tab-rename-input-d1")).toBeTruthy();
    fireEvent.click(screen.getByTestId("doc-tab-d1"));
    expect(activateAndOpenSpy).not.toHaveBeenCalled();
  });
});
