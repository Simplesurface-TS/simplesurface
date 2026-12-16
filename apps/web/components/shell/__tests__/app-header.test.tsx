// @vitest-environment jsdom

/**
 * Sprint 36B — AppHeader composition (post header-consolidation).
 * Wave 2.3 — SimplesurfaceMark relocated out of the header.
 * Wave 2.4 — [Doc] moved out of LEFT cluster into MIDDLE slot
 *            (alongside DocTabs); LEFT section got dynamic
 *            sidebar-tracking padding (now replaced by Wave 2.7).
 * Wave 2.7 — SimplesurfaceLockup returns to the header in a fixed
 *            256px leftmost slot. The Wave 2.4 (C) dynamic paddingLeft
 *            (and closed hotfix #183's static-256px pin) are gone.
 * S4 — toggle regroup: the document is the main work surface, so
 *      [Doc] moved into the LEFT cluster alongside [Moe]; the canvas
 *      is a scratch pad, so [Canvas] moved out to lead the MIDDLE
 *      group of secondary panels.
 *
 * Post-S4 layout:
 *
 *   LOCKUP SLOT (always): ◐ simplesurface                    (256px wide)
 *   LEFT cluster (workspace): [Moe][Doc]                     (shrink-0)
 *   MIDDLE (workspace):  ....[Canvas][simple.data][Sources]  (right-aligned)
 *   RIGHT (always):      Search · Theme · User
 *
 * Specifically:
 *   - The header ALWAYS renders the SimplesurfaceLockup wrapped in a
 *     Link → /dashboard with aria-label="Simplesurface" (BOTH dashboard
 *     and workspace contexts).
 *   - The lockup slot is sized at `w-[256px]` so the [Moe][Doc]
 *     cluster naturally aligns with the workspace content below.
 *   - The header NEVER renders a "Back to dashboard" text affordance —
 *     the lockup Link IS the home affordance.
 *   - On dashboard the LEFT cluster (Moe/Doc) and MIDDLE group
 *     (Canvas/simple.data/Sources) are unmounted.
 *   - In a workspace the LEFT cluster carries [Moe][Doc]. The MIDDLE
 *     group carries [Canvas][simple.data][Sources], right-aligned.
 *   - Each toggle reflects aria-pressed from its workspace-store flag
 *     and dispatches its toggle on click.
 *   - The in-header workspace name (and rename hook) is gone — those
 *     moved to StatusBar (covered in status-bar.test.tsx).
 *   - Right rail still: Search · Theme · User. No undo / redo
 *     (dropped in 36A). No Moe in the right rail.
 *   - Wave 2.7 — header has NO inline-style paddingLeft and NO
 *     sidebarCollapsed dependency. Pre-2.7 either tracked
 *     `sidebarCollapsed` (Wave 2.4 C — animated, distracting) or
 *     pinned `paddingLeft: 256` statically (hotfix #183). Both
 *     superseded by the new w-[256px] lockup slot.
 *
 * Mocking strategy mirrors app-sidebar.test.tsx + the pre-36B
 * app-header.test.tsx: a fake useWorkspaceStore that supports both
 * destructured + selector call shapes (we need to swap workspace
 * fixtures between tests), plus stubs for Clerk, the CommandPalette
 * lazy import, and useCommandsStore.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("@clerk/nextjs", () => {
  const UserButton = ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="user-button-stub">{children}</div>
  );
  (UserButton as unknown as { MenuItems: React.FC<{ children?: React.ReactNode }> }).MenuItems = ({
    children,
  }: {
    children?: React.ReactNode;
  }) => <>{children}</>;
  (UserButton as unknown as { Action: React.FC }).Action = () => null;
  return {
    UserButton,
    useAuth: () => ({ isSignedIn: nav.signedIn }),
    useUser: () => ({ user: null }),
    useClerk: () => ({ openOrganizationProfile: vi.fn() }),
  };
});

const pushSpy = vi.fn();
// Top bar B — mutable, so a workspace test can sit on /workspace/* (the switcher then shows the name).
const nav = vi.hoisted(() => ({ pathname: "/dashboard", signedIn: false }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushSpy, replace: vi.fn(), back: vi.fn() }),
  usePathname: () => nav.pathname,
}));

vi.mock("../command-palette", () => ({
  CommandPalette: () => <div data-testid="command-palette-stub" />,
}));

// Wave 3.0 — DocTabs no longer mounts in the header. The strip lives
// inside DocPanel now (see components/workspace/doc-panel.tsx) so its
// left edge tracks the doc-panel's left edge. The mock below is kept
// solely as a defensive stub in case a transitive import accidentally
// pulls the module in; nothing in the header should reference it.
vi.mock("@/components/workspace/doc-tabs", () => ({
  DocTabs: () => <div data-testid="doc-tabs-stub" />,
}));

// Mutable fixture so individual tests can flip activeWorkspace /
// moePanelOpen / canvasVisible / docPanelOpen without re-declaring
// the whole module mock.
// Wave 2.7 — `sidebarCollapsed` removed; the header no longer reads
// it (Wave 2.4 (C)'s paddingLeft binding was replaced by a fixed-width
// lockup slot).
type FakeWorkspaceState = {
  darkMode: boolean;
  /** Home v3 walk S3 — read again: with the sidebar folded, the slot is content-sized. */
  sidebarCollapsed?: boolean;
  toggleDarkMode: ReturnType<typeof vi.fn>;
  activeWorkspace: { id: string; name: string } | null;
  setActiveWorkspace: ReturnType<typeof vi.fn>;
  moePanelOpen: boolean;
  toggleMoePanel: ReturnType<typeof vi.fn>;
  canvasVisible: boolean;
  toggleCanvas: ReturnType<typeof vi.fn>;
  docPanelOpen: boolean;
  toggleDocPanel: ReturnType<typeof vi.fn>;
  // ux/canvas-hide-doc-chrome — the AppHeader reads openTabs so it
  // can hide the [Doc] toggle when no documents are open. The fixture
  // mirrors the real store shape with a single-element default so
  // pre-existing tests (which assume the toggle is visible in a
  // workspace) keep passing without per-test wiring.
  openTabs: Array<{
    docId: string;
    format: string;
    openedAt: number;
    lastActiveAt: number;
    live: boolean;
  }>;
  // Sources Phase 1.6 — the [Sources] toggle reads + writes these.
  sourcePaneOpen: boolean;
  toggleSourcePane: ReturnType<typeof vi.fn>;
  // PR agent-identity follow-up — the [Moe] toggle's icon/label read
  // the active agent so a custom agent (e.g. Simone) isn't shown under
  // Moe's octopus + name.
  activeAgentId: string | null;
};
const fakeWorkspaceStoreState: FakeWorkspaceState = {
  darkMode: false,
  toggleDarkMode: vi.fn(),
  activeWorkspace: null,
  setActiveWorkspace: vi.fn(),
  moePanelOpen: false,
  toggleMoePanel: vi.fn(),
  canvasVisible: true,
  toggleCanvas: vi.fn(),
  docPanelOpen: false,
  toggleDocPanel: vi.fn(),
  openTabs: [],
  sourcePaneOpen: false,
  toggleSourcePane: vi.fn(),
  activeAgentId: null,
};
vi.mock("@/lib/workspace-store", () => ({
  useWorkspaceStore: (selector?: (s: FakeWorkspaceState) => unknown) =>
    selector ? selector(fakeWorkspaceStoreState) : fakeWorkspaceStoreState,
}));

// Mirrors moe-ribbon.test.tsx's pattern: mutable per-test agent list so
// the toggle-label/icon-swap test below can simulate a custom agent
// being active without a real fetch.
let mockAgents: Array<{ id: string; name: string; description: string }> = [];
vi.mock("@/lib/agents/use-agents", () => ({
  useAgents: () => ({
    agents: mockAgents,
    isLoading: false,
    error: null,
    refetch: () => {},
    deleteAgent: async () => {},
  }),
}));

// K1 — the workspace list carries features.collab; tests flip it here.
const commandsFixture = vi.hoisted(() => ({ workspaces: [] as unknown[] }));
vi.mock("@/lib/commands-store", () => ({
  useCommandsStore: (
    selector?: (s: { workspaces: unknown[]; loadWorkspaces: () => void }) => unknown
  ) => {
    const state = { workspaces: commandsFixture.workspaces, loadWorkspaces: vi.fn() };
    return selector ? selector(state) : state;
  },
}));

import { AppHeader } from "../app-header";
import { useBarPanels } from "@/lib/bar-panels";

beforeEach(() => {
  fakeWorkspaceStoreState.darkMode = false;
  fakeWorkspaceStoreState.activeWorkspace = null;
  fakeWorkspaceStoreState.moePanelOpen = false;
  fakeWorkspaceStoreState.toggleMoePanel = vi.fn();
  fakeWorkspaceStoreState.toggleDarkMode = vi.fn();
  fakeWorkspaceStoreState.setActiveWorkspace = vi.fn();
  fakeWorkspaceStoreState.canvasVisible = true;
  fakeWorkspaceStoreState.toggleCanvas = vi.fn();
  fakeWorkspaceStoreState.docPanelOpen = false;
  fakeWorkspaceStoreState.toggleDocPanel = vi.fn();
  fakeWorkspaceStoreState.openTabs = [];
  fakeWorkspaceStoreState.sourcePaneOpen = false;
  fakeWorkspaceStoreState.toggleSourcePane = vi.fn();
  fakeWorkspaceStoreState.activeAgentId = null;
  mockAgents = [];
  pushSpy.mockReset();
  commandsFixture.workspaces = [];
  nav.pathname = "/dashboard";
  nav.signedIn = false;
  useBarPanels.setState({ userId: null, hidden: [] });
});

afterEach(() => {
  cleanup();
});

describe("AppHeader — Sprint 36B header consolidation", () => {
  describe("right zone", () => {
    // The theme button is in the bar for everyone, just before the account button.
    // Rewritten on purpose (12 Nov): the light/dark switch left the bar (the account menu, or a workspace's foot).
    it("renders Search and the account button, no theme button; no undo/redo", () => {
      render(<AppHeader />);

      expect(screen.getByLabelText("Open command palette")).toBeTruthy();
      expect(screen.queryByLabelText(/switch to (dark|light) mode/i)).toBeNull();
      expect(screen.getByTestId("user-button-stub")).toBeTruthy();

      // 36A migration — undo/redo are NOT in the header.
      expect(screen.queryByLabelText("Undo")).toBeNull();
      expect(screen.queryByLabelText("Redo")).toBeNull();
    });

    it("the demo shows the theme button in the bar too", () => {
      render(<AppHeader demoMode />);
      expect(screen.getByLabelText(/switch to (dark|light) mode/i)).toBeTruthy();
    });

    it("Search is always there: a box with its Ctrl K hint from 1280px, an icon below (never hidden)", () => {
      render(<AppHeader />);
      const search = screen.getByLabelText("Open command palette");
      expect(search.className.split(/\s+/)).not.toContain("hidden");
      expect(search.getAttribute("title")).toBe("Search (Ctrl+K)");
      const hint = search.querySelector("kbd")!;
      expect(hint.textContent).toBe("Ctrl K");
      expect(hint.className).toContain("max-xl:hidden");
    });
  });

  describe("LEFT segment — dashboard context (no active workspace)", () => {
    it("renders the SimplesurfaceLockup as a Link → /dashboard (Wave 2.7)", () => {
      // Wave 2.7 — the lockup that Wave 2.3 had moved to the sidebar
      // footer is back in the header's leftmost slot. It renders on
      // BOTH dashboard and workspace contexts (no `inWorkspace` gate).
      render(<AppHeader />);
      const lockup = screen.getByLabelText("Simplesurface");
      expect(lockup.tagName).toBe("A");
      expect(lockup.getAttribute("href")).toBe("/dashboard");
      // The two-tone wordmark text renders inside the lockup.
      expect(screen.getByText("simple")).toBeTruthy();
      expect(screen.getByText("surface")).toBeTruthy();
    });

    it("does NOT render a Back-to-dashboard text affordance", () => {
      // The lockup Link IS the home affordance; no separate text
      // button exists.
      render(<AppHeader />);
      expect(screen.queryByLabelText("Back to dashboard")).toBeNull();
    });

    it("does NOT render the Moe / Canvas / Documents triggers on dashboard", () => {
      render(<AppHeader />);
      expect(screen.queryByLabelText(/Toggle Moe/)).toBeNull();
      expect(screen.queryByLabelText(/Toggle Canvas/)).toBeNull();
      expect(screen.queryByLabelText(/Toggle Documents/)).toBeNull();
      expect(screen.queryByTestId("header-panels")).toBeNull();
    });

    it("does NOT render DocTabs in the header on dashboard (Wave 3.0)", () => {
      // Wave 3.0 — DocTabs moved out of the header entirely; the strip
      // now lives inside DocPanel so it tracks the panel's left edge.
      // The header should never render DocTabs in any context post-3.0.
      render(<AppHeader />);
      expect(screen.queryByTestId("doc-tabs-stub")).toBeNull();
    });

    it("does NOT render an in-header workspace name button", () => {
      render(<AppHeader />);
      // Workspace name relocated to StatusBar in 36B.
      expect(screen.queryByTestId("status-bar-workspace-name")).toBeNull();
      // No header-level rename input either.
      expect(screen.queryByLabelText("Workspace name")).toBeNull();
    });

    it("uses the lockup as a demo home affordance in demo mode", () => {
      const onDemoHome = vi.fn();
      render(<AppHeader demoMode onDemoHome={onDemoHome} />);
      fireEvent.click(screen.getByLabelText("Simplesurface"));
      expect(onDemoHome).toHaveBeenCalledTimes(1);
    });
  });

  describe("LEFT segment — workspace context (activeWorkspace set)", () => {
    beforeEach(() => {
      fakeWorkspaceStoreState.activeWorkspace = { id: "w1", name: "Q4 plan" };
      // A workspace with one document open — the ordinary case these
      // assertions describe. (S4 (C) / D4: the [Doc] toggle no longer
      // depends on this; the describe block below covers the empty
      // case explicitly.)
      fakeWorkspaceStoreState.openTabs = [
        { docId: "d1", format: "docx", openedAt: 0, lastActiveAt: 0, live: true },
      ];
    });

    it("renders the mark alone as a Link → /dashboard, so the room goes to the name (top bar B)", () => {
      // Rewritten on purpose: B drops the wordmark inside a workspace (Home keeps it, tested above). Same
      // affordance, same target.
      render(<AppHeader />);
      const lockup = screen.getByLabelText("Simplesurface");
      expect(lockup.tagName).toBe("A");
      expect(lockup.getAttribute("href")).toBe("/dashboard");
      expect(screen.queryByText("simple")).toBeNull();
      expect(screen.queryByText("surface")).toBeNull();
    });

    it("does NOT render a Back-to-dashboard text affordance", () => {
      // The lockup Link IS the home affordance; no separate text
      // button exists.
      render(<AppHeader />);
      expect(screen.queryByLabelText("Back to dashboard")).toBeNull();
    });

    it("renders the Moe trigger with aria-pressed=false when panel closed", () => {
      fakeWorkspaceStoreState.moePanelOpen = false;
      render(<AppHeader />);
      const moe = screen.getByLabelText("Toggle Moe (Ctrl+M)");
      expect(moe.getAttribute("aria-pressed")).toBe("false");
    });

    it("renders the Moe trigger with aria-pressed=true when panel open", () => {
      fakeWorkspaceStoreState.moePanelOpen = true;
      render(<AppHeader />);
      const moe = screen.getByLabelText("Toggle Moe (Ctrl+M)");
      expect(moe.getAttribute("aria-pressed")).toBe("true");
    });

    it("clicking the Moe trigger calls toggleMoePanel", () => {
      const toggleSpy = vi.fn();
      fakeWorkspaceStoreState.toggleMoePanel = toggleSpy;
      render(<AppHeader />);
      fireEvent.click(screen.getByLabelText("Toggle Moe (Ctrl+M)"));
      expect(toggleSpy).toHaveBeenCalledTimes(1);
    });

    // PR agent-identity follow-up — with a custom agent active, the
    // toggle's label/title/icon must say that agent's name, not Moe's.
    // Moe (activeAgentId null, or not found in the loaded list) keeps
    // today's behaviour exactly.
    it("relabels the toggle to the active custom agent's name", () => {
      mockAgents = [{ id: "agent-simone", name: "Simone", description: "Deep research" }];
      fakeWorkspaceStoreState.activeAgentId = "agent-simone";
      render(<AppHeader />);
      expect(screen.getByLabelText("Toggle Simone (Ctrl+M)")).toBeTruthy();
      expect(screen.queryByLabelText("Toggle Moe (Ctrl+M)")).toBeNull();
    });

    it("falls back to Moe when activeAgentId isn't in the loaded agent list", () => {
      mockAgents = [];
      fakeWorkspaceStoreState.activeAgentId = "agent-not-loaded-yet";
      render(<AppHeader />);
      expect(screen.getByLabelText("Toggle Moe (Ctrl+M)")).toBeTruthy();
    });

    // Sprint 41 — Canvas + Doc toggles originally joined Moe as a
    // 3-button cluster. S4 split them across the LEFT cluster ([Moe]
    // [Doc]) and the right-aligned MIDDLE group ([Canvas][simple.data]
    // [Sources]) — see the structural tests below.

    it("renders the Canvas trigger with aria-pressed reflecting canvasVisible", () => {
      fakeWorkspaceStoreState.canvasVisible = true;
      render(<AppHeader />);
      const canvas = screen.getByLabelText("Toggle Canvas (Ctrl+Shift+C)");
      expect(canvas.getAttribute("aria-pressed")).toBe("true");
      cleanup();
      fakeWorkspaceStoreState.canvasVisible = false;
      render(<AppHeader />);
      expect(
        screen.getByLabelText("Toggle Canvas (Ctrl+Shift+C)").getAttribute("aria-pressed")
      ).toBe("false");
    });

    it("clicking the Canvas trigger calls toggleCanvas", () => {
      const toggleSpy = vi.fn();
      fakeWorkspaceStoreState.toggleCanvas = toggleSpy;
      render(<AppHeader />);
      fireEvent.click(screen.getByLabelText("Toggle Canvas (Ctrl+Shift+C)"));
      expect(toggleSpy).toHaveBeenCalledTimes(1);
    });

    it("renders the Documents trigger with aria-pressed reflecting docPanelOpen", () => {
      fakeWorkspaceStoreState.docPanelOpen = false;
      render(<AppHeader />);
      const doc = screen.getByLabelText("Toggle Documents (Ctrl+Shift+D)");
      expect(doc.getAttribute("aria-pressed")).toBe("false");
      cleanup();
      fakeWorkspaceStoreState.docPanelOpen = true;
      render(<AppHeader />);
      expect(
        screen.getByLabelText("Toggle Documents (Ctrl+Shift+D)").getAttribute("aria-pressed")
      ).toBe("true");
    });

    it("clicking the Documents trigger calls toggleDocPanel", () => {
      const toggleSpy = vi.fn();
      fakeWorkspaceStoreState.toggleDocPanel = toggleSpy;
      render(<AppHeader />);
      fireEvent.click(screen.getByLabelText("Toggle Documents (Ctrl+Shift+D)"));
      expect(toggleSpy).toHaveBeenCalledTimes(1);
    });

    it("does NOT mount DocTabs in the header in workspace context either (Wave 3.0)", () => {
      // Wave 3.0 — the strip relocated into DocPanel so the tabs track
      // the panel's left edge (Joshua's directive). The header keeps
      // the [Doc] toggle as the always-visible affordance for opening
      // a closed panel, but never renders the tab list itself.
      render(<AppHeader />);
      expect(screen.queryByTestId("doc-tabs-stub")).toBeNull();
    });

    // Rewritten on purpose (recce: the old "no name in the header" test passed only because the pathname was
    // mocked to /dashboard). In B the name IS the bar's title: the switcher shows it on /workspace/*.
    it("shows the workspace's name in the left zone on a workspace page", () => {
      nav.pathname = "/workspace/w1";
      nav.signedIn = true;
      render(<AppHeader />);
      const zone = screen.getByTestId("header-zone-left");
      expect(within(zone).getByTestId("workspace-switcher").textContent).toContain("Q4 plan");
      expect(screen.queryByTestId("status-bar-workspace-name")).toBeNull();
    });

    // Top bar B (rewritten on purpose): the S4 split ([Moe][Doc] at the left, [Canvas][simple.data][Sources] in a
    // right-aligned MIDDLE) becomes ONE segmented control in the centre zone, same order, a divider after the
    // first two.
    it("puts all five toggles in one segmented control in the centre zone, in today's order", () => {
      render(<AppHeader />);
      const group = screen.getByRole("group", { name: "Panels" });
      expect(screen.getByTestId("header-zone-centre").contains(group)).toBe(true);
      const ids = within(group)
        .getAllByRole("button")
        .map((el) => el.getAttribute("data-testid"));
      expect(ids).toEqual([
        "header-toggle-moe",
        "header-toggle-doc",
        "header-toggle-canvas",
        "header-toggle-simple-data",
        "header-toggle-sources",
      ]);
    });

    it("draws the divider after the first two (Moe, Documents)", () => {
      render(<AppHeader />);
      const group = screen.getByTestId("header-panels");
      const order = [...group.children].map((el) => el.getAttribute("data-testid"));
      expect(order).toEqual([
        "header-toggle-moe",
        "header-toggle-doc",
        "header-panels-divider",
        "header-toggle-canvas",
        "header-toggle-simple-data",
        "header-toggle-sources",
      ]);
    });

    it("labels each toggle with what its panel calls itself; aria-label and title carry the word and shortcut", () => {
      render(<AppHeader />);
      const expected: Array<[string, string, string]> = [
        ["header-toggle-moe", "Moe", "Toggle Moe (Ctrl+M)"],
        ["header-toggle-doc", "Documents", "Toggle Documents (Ctrl+Shift+D)"],
        ["header-toggle-canvas", "Canvas", "Toggle Canvas (Ctrl+Shift+C)"],
        ["header-toggle-simple-data", "simple.data", "Toggle simple.data"],
        ["header-toggle-sources", "Sources", "Toggle Sources"],
      ];
      for (const [id, word, label] of expected) {
        const button = screen.getByTestId(id);
        expect(button.getAttribute("aria-label")).toBe(label);
        expect(button.getAttribute("title")).toBe(label);
        const shown = within(button).getByTestId("header-toggle-word");
        expect(shown.textContent).toBe(word);
        // Words from 1280px; icons only below.
        expect(shown.className).toContain("hidden xl:inline");
      }
      // The Documents pane holds simpledocs, decks, spreadsheets and files: never "simpledoc" or "Doc" alone.
      const doc = screen.getByTestId("header-toggle-doc");
      expect(doc.textContent).not.toMatch(/simpledoc/i);
      expect(doc.getAttribute("aria-label")).not.toMatch(/\bDoc\b/);
    });

    it("fixes the glued class names: every toggle keeps its ink colour and focus ring", () => {
      fakeWorkspaceStoreState.moePanelOpen = true;
      render(<AppHeader />);
      for (const el of screen.getByTestId("header-panels").querySelectorAll("button")) {
        const classes = el.className.split(/\s+/);
        expect(classes).toContain("focus-visible:ring-accent-amber/30");
        expect(classes.some((c) => c === "text-ink-black" || c === "text-ink-medium")).toBe(true);
        expect(el.className).not.toMatch(/\/30(text|shrink)/);
      }
    });

    it("in the demo the chat toggle says Chat, never Moe (no Moe before sign-in)", () => {
      render(<AppHeader demoMode />);
      const toggle = screen.getByTestId("header-toggle-moe");
      expect(toggle.getAttribute("aria-label")).toBe("Toggle chat");
      expect(toggle.textContent).toBe("Chat");
      // The octopus's own "Moe" label sits inside an aria-hidden wrapper.
      expect(toggle.querySelector('[aria-label="Moe"]')?.closest("[aria-hidden]")).toBeTruthy();
      expect(screen.queryByTestId("header-toggle-doc")).toBeNull();
    });
  });

  // Top bar B — "Hide from the bar": right-click a toggle (or the context-menu key); it goes, remembered per person
  // (lib/bar-panels.ts, its own test); Show all panels in the account menu brings it back
  // (app-header-account-menu.test.tsx). A hidden panel still opens by its shortcut: the shortcuts live in the
  // workspace page, untouched.
  describe("Hide from the bar", () => {
    beforeEach(() => {
      fakeWorkspaceStoreState.activeWorkspace = { id: "w1", name: "Q4 plan" };
    });

    it("right-clicking a toggle offers Hide from the bar, which takes it off", async () => {
      render(<AppHeader />);
      fireEvent.contextMenu(screen.getByTestId("header-toggle-canvas"));
      fireEvent.click(await screen.findByText("Hide from the bar"));
      await waitFor(() => expect(screen.queryByTestId("header-toggle-canvas")).toBeNull());
      expect(useBarPanels.getState().hidden).toEqual(["canvas"]);
      expect(screen.getByTestId("header-toggle-doc")).toBeTruthy();
      expect(screen.getByTestId("header-toggle-simple-data")).toBeTruthy();
    });

    it("a hidden panel stays off the bar, and the divider goes when one side is empty", () => {
      useBarPanels.setState({ hidden: ["canvas", "data", "sources"] });
      render(<AppHeader />);
      expect(screen.queryByTestId("header-toggle-canvas")).toBeNull();
      expect(screen.queryByTestId("header-panels-divider")).toBeNull();
      expect(screen.getByTestId("header-toggle-doc")).toBeTruthy();
    });

    it("the demo offers no menu to hide its chat toggle", () => {
      render(<AppHeader demoMode />);
      fireEvent.contextMenu(screen.getByTestId("header-toggle-moe"));
      expect(screen.queryByText("Hide from the bar")).toBeNull();
    });
  });

  // Top bar B (rewritten on purpose): the fixed 256px band that lined the toggles up with the sidebar starved the
  // workspace name (recce H2). The left and right zones now share what the centre leaves.
  describe("zones (top bar B)", () => {
    it("has no fixed 256px band: left and right share the room, the name truncates inside the left", () => {
      fakeWorkspaceStoreState.activeWorkspace = { id: "w1", name: "Q4 plan" };
      render(<AppHeader />);
      const left = screen.getByTestId("header-zone-left");
      expect(left.className).not.toContain("256px");
      expect(left.className).toContain("flex-1");
      expect(left.className).toContain("basis-0");
      expect(left.className).toContain("min-w-0");
      expect(screen.getByLabelText("Simplesurface").parentElement).toBe(left);
      const right = screen.getByTestId("header-zone-right");
      expect(right.className).toContain("flex-1");
      expect(right.className).toContain("basis-0");
      // Never squeezed below its content: the name gives way instead.
      expect(right.className).not.toContain("min-w-0");
    });

    it("the same zones whether the sidebar is open or folded (no sidebar coupling)", () => {
      fakeWorkspaceStoreState.activeWorkspace = { id: "w1", name: "Q4 plan" };
      render(<AppHeader />);
      const openClass = screen.getByTestId("header-zone-left").className;
      cleanup();
      fakeWorkspaceStoreState.sidebarCollapsed = true;
      try {
        render(<AppHeader />);
        expect(screen.getByTestId("header-zone-left").className).toBe(openClass);
      } finally {
        fakeWorkspaceStoreState.sidebarCollapsed = false;
      }
    });

    it("on Home: the wordmark, the name and the right zone; no centre", () => {
      render(<AppHeader />);
      expect(screen.getByText("simple")).toBeTruthy();
      expect(screen.queryByTestId("header-zone-centre")).toBeNull();
    });

    it("does NOT bind an inline paddingLeft on <header> (Wave 2.7 cleanup)", () => {
      // Wave 2.4 (C) used `style={{ paddingLeft: ... }}` to inset the
      // LEFT cluster (a dynamic value tracking sidebarCollapsed).
      // Hotfix #183 changed it to a static `paddingLeft: 256`.
      // Wave 2.7 replaces both with the lockup slot above; the inline
      // style is gone. Asserting on the empty paddingLeft is a
      // regression guard against re-introducing either approach.
      fakeWorkspaceStoreState.activeWorkspace = { id: "w1", name: "Q4 plan" };
      const { container } = render(<AppHeader />);
      const header = container.querySelector("header[role='banner']") as HTMLElement;
      expect(header).toBeTruthy();
      expect(header.style.paddingLeft).toBe("");
    });

    it("does NOT carry a padding transition class on <header>", () => {
      // The Wave 2.4 (C) `transition-[padding] duration-base` class
      // was paired with the dynamic paddingLeft; both are removed.
      fakeWorkspaceStoreState.activeWorkspace = { id: "w1", name: "Q4 plan" };
      const { container } = render(<AppHeader />);
      const header = container.querySelector("header[role='banner']") as HTMLElement;
      expect(header.className).not.toContain("transition-[padding]");
    });
  });

  // S4 (C) / D4 — the [Doc] toggle is ALWAYS in the header inside a
  // workspace. The earlier ux/canvas-hide-doc-chrome rule hid it while
  // openTabs was empty, on the reasoning that it pointed at nothing.
  // It points at the new-document panel — the three ways into a
  // document — so hiding it removed the door precisely when the
  // analyst had no document and most needed one.
  describe("[Doc] toggle visibility — always present in a workspace (S4 C / D4)", () => {
    beforeEach(() => {
      fakeWorkspaceStoreState.activeWorkspace = { id: "w1", name: "Q4 plan" };
    });

    it("renders the [Doc] toggle in a workspace with no open docs", () => {
      // Empty openTabs → the panel shows the new-document panel, so
      // the toggle has a real surface to reveal.
      fakeWorkspaceStoreState.openTabs = [];
      render(<AppHeader />);
      expect(screen.getByTestId("header-toggle-doc")).toBeTruthy();
      expect(screen.getByLabelText(/Toggle Documents/)).toBeTruthy();
    });

    it("renders the [Doc] toggle when at least one doc is open", () => {
      // One open tab is enough — the toggle's purpose is to surface
      // the panel that holds whatever docs are live.
      fakeWorkspaceStoreState.openTabs = [
        { docId: "d1", format: "docx", openedAt: 0, lastActiveAt: 0, live: true },
      ];
      render(<AppHeader />);
      expect(screen.getByTestId("header-toggle-doc")).toBeTruthy();
    });

    it("stays put across 0 → 1 → 0 open docs (the chrome never flickers away)", () => {
      // Each render is a fresh mount with the fixture in the target
      // state — together they cover opening a doc and closing the
      // last one, which used to make the toggle vanish mid-session.
      fakeWorkspaceStoreState.openTabs = [];
      const first = render(<AppHeader />);
      expect(first.container.querySelector("[data-testid='header-toggle-doc']")).not.toBeNull();
      cleanup();

      fakeWorkspaceStoreState.openTabs = [
        { docId: "d1", format: "docx", openedAt: 0, lastActiveAt: 0, live: true },
      ];
      const second = render(<AppHeader />);
      expect(second.container.querySelector("[data-testid='header-toggle-doc']")).not.toBeNull();
      cleanup();

      fakeWorkspaceStoreState.openTabs = [];
      const third = render(<AppHeader />);
      expect(third.container.querySelector("[data-testid='header-toggle-doc']")).not.toBeNull();
    });

    it("aria-pressed tracks docPanelOpen, not the tab count", () => {
      // D13's honesty requirement applied to the header: the pressed
      // state must say whether the panel is showing.
      fakeWorkspaceStoreState.openTabs = [];
      fakeWorkspaceStoreState.docPanelOpen = false;
      const closed = render(<AppHeader />);
      expect(
        closed.container
          .querySelector("[data-testid='header-toggle-doc']")
          ?.getAttribute("aria-pressed")
      ).toBe("false");
      cleanup();

      fakeWorkspaceStoreState.docPanelOpen = true;
      const open = render(<AppHeader />);
      expect(
        open.container
          .querySelector("[data-testid='header-toggle-doc']")
          ?.getAttribute("aria-pressed")
      ).toBe("true");
    });

    it("does NOT render the [Doc] toggle on dashboard regardless of openTabs", () => {
      // The dashboard gate (no activeWorkspace) is the outer guard —
      // openTabs alone should never force the toggle to render
      // outside a workspace. (In practice openTabs is empty on
      // dashboard, but the regression test pins the contract.)
      fakeWorkspaceStoreState.activeWorkspace = null;
      fakeWorkspaceStoreState.openTabs = [
        { docId: "d1", format: "docx", openedAt: 0, lastActiveAt: 0, live: true },
      ];
      render(<AppHeader />);
      expect(screen.queryByTestId("header-toggle-doc")).toBeNull();
    });
  });

  // Sources Phase 1.6 — [Sources] toggle sits in the same MIDDLE
  // slot as the [Doc] toggle. Unlike [Doc], it renders in EVERY
  // workspace regardless of whether the library has any pinned
  // rows — the pane itself surfaces the empty state.
  describe("[Sources] toggle (Sources Phase 1.6)", () => {
    beforeEach(() => {
      fakeWorkspaceStoreState.activeWorkspace = { id: "w1", name: "Q4 plan" };
    });

    it("renders the [Sources] toggle inside a workspace", () => {
      render(<AppHeader />);
      expect(screen.getByTestId("header-toggle-sources")).toBeTruthy();
      expect(screen.getByLabelText("Toggle Sources")).toBeTruthy();
    });

    it("does NOT render the [Sources] toggle on dashboard", () => {
      fakeWorkspaceStoreState.activeWorkspace = null;
      render(<AppHeader />);
      expect(screen.queryByTestId("header-toggle-sources")).toBeNull();
    });

    it("renders the [Sources] toggle even when openTabs is empty (independent of doc chrome)", () => {
      // Unlike [Doc], [Sources] has no openTabs gate — pinned
      // sources can exist in a workspace with zero open docs.
      fakeWorkspaceStoreState.openTabs = [];
      render(<AppHeader />);
      expect(screen.getByTestId("header-toggle-sources")).toBeTruthy();
    });

    it("reflects aria-pressed from sourcePaneOpen", () => {
      fakeWorkspaceStoreState.sourcePaneOpen = false;
      const first = render(<AppHeader />);
      expect(first.getByTestId("header-toggle-sources").getAttribute("aria-pressed")).toBe("false");
      cleanup();
      fakeWorkspaceStoreState.sourcePaneOpen = true;
      const second = render(<AppHeader />);
      expect(second.getByTestId("header-toggle-sources").getAttribute("aria-pressed")).toBe("true");
    });

    it("dispatches toggleSourcePane on click", () => {
      const spy = vi.fn();
      fakeWorkspaceStoreState.toggleSourcePane = spy;
      render(<AppHeader />);
      fireEvent.click(screen.getByTestId("header-toggle-sources"));
      expect(spy).toHaveBeenCalledTimes(1);
    });
  });
});

describe("K1 collaboration — the header's right cluster", () => {
  const ws = (collab: boolean) => ({
    id: "w1",
    name: "Q4 plan",
    description: null,
    ownerId: "u1",
    createdAt: "2026-10-29T00:00:00.000Z",
    updatedAt: "2026-10-29T00:00:00.000Z",
    lastActivityAt: "2026-10-29T00:00:00.000Z",
    features: { collab },
  });
  const on = async (mode: "team" | "solo" = "team") => {
    const { useCollabStore } = await import("@/lib/collab/store");
    useCollabStore.getState().reset();
    // K6: everything but People shows once a second member is in (the list's count, until People loads).
    commandsFixture.workspaces = [
      {
        ...ws(true),
        role: "editor",
        people: { count: mode === "solo" ? 1 : 4, ownerName: "Priya" },
      },
    ];
  };

  it("adds nothing while the switch is off (the list says collab: false)", () => {
    fakeWorkspaceStoreState.activeWorkspace = { id: "w1", name: "Q4 plan" };
    commandsFixture.workspaces = [ws(false)];
    const { container } = render(<AppHeader />);
    expect(container.querySelectorAll('[data-testid^="collab-"]')).toHaveLength(0);
  });

  // Top bar B (rewritten on purpose): a team gets Shared (whatever the canvas), the faces (their slot held while People
  // loads) and Share, all in the right zone before Search.
  it("with the switch on, a team: Shared, the faces' slot and Share, before Search", async () => {
    await on();
    fakeWorkspaceStoreState.activeWorkspace = { id: "w1", name: "Q4 plan" };
    fakeWorkspaceStoreState.canvasVisible = false;
    render(<AppHeader />);
    const cluster = screen.getByTestId("collab-header");
    expect(screen.getByTestId("header-zone-right").contains(cluster)).toBe(true);
    // People hasn't loaded here: the faces' place is already held.
    expect(screen.getByTestId("collab-presence-pending")).toBeTruthy();
    expect(screen.getByTestId("collab-shared-button")).toBeTruthy();
    expect(screen.getByTestId("collab-people-button").textContent).toBe("Share");
    const search = screen.getByLabelText("Open command palette");
    expect(cluster.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // Top bar B (rewritten on purpose): solo shows Share, with no count ("People 1" said "you have no team").
  it("a solo workspace gains the Share button only: no count, no team wording", async () => {
    await on("solo");
    fakeWorkspaceStoreState.activeWorkspace = { id: "w1", name: "Q4 plan" };
    const { container } = render(<AppHeader />);
    expect(screen.getByTestId("collab-people-button").textContent).toBe("Share");
    expect(screen.queryByTestId("collab-presence")).toBeNull();
    expect(screen.queryByTestId("collab-shared-button")).toBeNull();
    expect(
      [...container.querySelectorAll('[data-testid^="collab-"]')].map((e) =>
        e.getAttribute("data-testid")
      )
    ).toEqual(["collab-header", "collab-people-button"]);
    expect(screen.getByTestId("collab-header").textContent).not.toMatch(/\d|people|team/i);
  });

  it("is never shown on the dashboard", async () => {
    await on();
    const { container } = render(<AppHeader />);
    expect(container.querySelectorAll('[data-testid^="collab-"]')).toHaveLength(0);
  });
});
