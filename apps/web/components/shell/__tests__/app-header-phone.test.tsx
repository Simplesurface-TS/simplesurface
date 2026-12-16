// @vitest-environment jsdom

/**
 * The top bar, decluttered (12 Nov):
 * - the light/dark switch is never in the bar (signed in). In a workspace, Help, Send feedback and light/dark are at
 *   the foot of the left panel (app-sidebar tests), not in the account menu; elsewhere they are in the account menu.
 * - under 640px, Search and the notices bell leave the bar for the account menu ("Search", "Notices n"), and the
 *   bell's unread dot sits on the account button. From 640px the menu gains nothing.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

vi.mock("@clerk/nextjs", () => {
  const UserButton = ({ children }: { children?: ReactNode }) => (
    <div data-testid="user-button-stub">{children}</div>
  );
  Object.assign(UserButton, {
    MenuItems: ({ children }: { children?: ReactNode }) => <div role="menu">{children}</div>,
    Action: ({ label, onClick }: { label: string; onClick?: () => void }) => (
      <button type="button" role="menuitem" onClick={onClick}>
        {label}
      </button>
    ),
  });
  return {
    UserButton,
    useAuth: () => ({ isSignedIn: true, userId: "u1" }),
    useUser: () => ({ user: null }),
    useClerk: () => ({ openOrganizationProfile: vi.fn() }),
  };
});

vi.mock("@/lib/api", () => ({
  API_URL: "https://api.test",
  apiFetch: vi.fn(() => Promise.reject(new Error("offline in tests"))),
  getActiveClerkToken: async () => "tok",
}));

const nav = vi.hoisted(() => ({ pathname: "/workspace/w1" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => nav.pathname,
}));

vi.mock("../command-palette", () => ({
  CommandPalette: ({ open }: { open: boolean }) =>
    open ? <div data-testid="command-palette-open" /> : null,
}));

const ws = vi.hoisted(() => ({
  darkMode: false,
  toggleDarkMode: (() => {}) as () => void,
  activeWorkspace: { id: "w1", name: "Q4 plan" },
  setActiveWorkspace: () => {},
  moePanelOpen: false,
  toggleMoePanel: () => {},
  canvasVisible: true,
  toggleCanvas: () => {},
  docPanelOpen: false,
  toggleDocPanel: () => {},
  openTabs: [],
  sourcePaneOpen: false,
  toggleSourcePane: () => {},
  activeAgentId: null,
}));
vi.mock("@/lib/workspace-store", () => ({
  useWorkspaceStore: (selector?: (s: typeof ws) => unknown) => (selector ? selector(ws) : ws),
}));
vi.mock("@/lib/agents/use-agents", () => ({
  useAgents: () => ({ agents: [], isLoading: false, error: null, refetch: () => {} }),
}));
vi.mock("@/lib/commands-store", () => ({
  useCommandsStore: (
    selector?: (s: { workspaces: unknown[]; loadWorkspaces: () => void }) => unknown
  ) => {
    const state = { workspaces: [], loadWorkspaces: () => {} };
    return selector ? selector(state) : state;
  },
}));

import { AppHeader } from "../app-header";
import { useNoticesStore, type NoticeItem } from "@/lib/comms";

const notice = (id: string, unread: boolean): NoticeItem => ({
  id,
  kind: "news",
  title: `Notice ${id}`,
  body: "",
  severity: "normal",
  startsAt: "2026-11-12T00:00:00.000Z",
  unread,
});

/** jsdom has no matchMedia: answer the phone query (max-width: 639px) as `phone` says. */
function setPhone(phone: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: phone && query === "(max-width: 639px)",
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  nav.pathname = "/workspace/w1";
  ws.darkMode = false;
  ws.toggleDarkMode = vi.fn();
  useNoticesStore.setState({ items: [notice("a", true), notice("b", true), notice("c", false)] });
});

afterEach(() => {
  cleanup();
});

const menuItems = () => screen.queryAllByRole("menuitem").map((b) => b.textContent);

describe("In a workspace: Help, Send feedback and light/dark live at the foot of the left panel", () => {
  it.each([false, true])("none of them is in the bar or the account menu (phone: %s)", (phone) => {
    setPhone(phone);
    render(<AppHeader />);
    expect(screen.queryByLabelText(/switch to (dark|light) mode/i)).toBeNull();
    expect(menuItems()).not.toContain("Help");
    expect(menuItems()).not.toContain("Send feedback");
    expect(menuItems()).not.toContain("Dark mode");
  });
});

describe("Outside a workspace (no left panel): they are in the account menu", () => {
  it.each([false, true])(
    "Home: no theme button in the bar; Help, Send feedback and Dark mode in the menu, in that order (phone: %s)",
    (phone) => {
      nav.pathname = "/dashboard";
      setPhone(phone);
      render(<AppHeader />);
      expect(screen.queryByLabelText(/switch to (dark|light) mode/i)).toBeNull();
      const items = menuItems();
      const at = items.indexOf("Help");
      expect(at).toBeGreaterThanOrEqual(0);
      expect(items.slice(at, at + 3)).toEqual(["Help", "Send feedback", "Dark mode"]);
      fireEvent.click(screen.getByRole("menuitem", { name: "Dark mode" }));
      expect(ws.toggleDarkMode).toHaveBeenCalledTimes(1);
    }
  );
});

describe("Top bar on a phone (under 640px)", () => {
  it("the account menu carries Search and Notices with its count, first", () => {
    setPhone(true);
    render(<AppHeader />);
    expect(menuItems().slice(0, 2)).toEqual(["Search", "Notices (2)"]);
  });

  it("Search opens the palette", () => {
    setPhone(true);
    render(<AppHeader />);
    fireEvent.click(screen.getByRole("menuitem", { name: "Search" }));
    expect(screen.getByTestId("command-palette-open")).toBeTruthy();
  });

  it("Notices opens the list; closing it marks the notices read and the count goes", async () => {
    setPhone(true);
    render(<AppHeader />);
    fireEvent.click(screen.getByRole("menuitem", { name: "Notices (2)" }));
    const dialog = await screen.findByTestId("notices-dialog");
    expect(dialog.querySelectorAll('[data-testid="notice-item"]')).toHaveLength(3);
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("notices-dialog")).toBeNull());
    expect(useNoticesStore.getState().items.some((n) => n.unread)).toBe(false);
    expect(screen.getByRole("menuitem", { name: "Notices" })).toBeTruthy();
  });

  it("the bell's unread dot sits on the account button, a phone-only mark; none when all is read", () => {
    setPhone(true);
    const { unmount } = render(<AppHeader />);
    const dot = screen.getByTestId("account-notice-dot");
    expect(dot.className.split(/\s+/)).toContain("sm:hidden");
    unmount();
    useNoticesStore.setState({ items: [notice("c", false)] });
    render(<AppHeader />);
    expect(screen.queryByTestId("account-notice-dot")).toBeNull();
  });

  it("the workspace's name keeps a place beside the mark: no '/', narrower toggles (classes, measured in Chromium)", () => {
    setPhone(true);
    render(<AppHeader />);
    expect(screen.getByTestId("workspace-switcher").className.split(/\s+/)).toContain(
      "max-sm:px-1"
    );
    expect(screen.getByTestId("header-toggle-moe").className.split(/\s+/)).toContain("max-sm:w-6");
  });

  it("Search and the bell leave the bar under 640px (and only there)", () => {
    setPhone(true);
    render(<AppHeader />);
    for (const el of [
      screen.getByLabelText("Open command palette"),
      screen.getByTestId("notice-bell"),
    ]) {
      const classes = el.className.split(/\s+/);
      expect(classes).toContain("max-sm:hidden");
      expect(classes).not.toContain("hidden");
    }
  });
});

describe("Top bar from 640px", () => {
  it("the account menu gains nothing: Search and Notices stay in the bar", () => {
    setPhone(false);
    render(<AppHeader />);
    expect(menuItems()).not.toContain("Search");
    expect(menuItems().some((t) => t?.startsWith("Notices"))).toBe(false);
    expect(screen.getByTestId("notice-bell")).toBeTruthy();
  });
});
