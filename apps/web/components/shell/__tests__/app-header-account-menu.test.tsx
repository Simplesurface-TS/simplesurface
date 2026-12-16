// @vitest-environment jsdom

/**
 * Home v3 — the account menu carries the balance (US dollars only), Add
 * funds and the bin. Same Clerk stub as app-header-org-menu.test.tsx.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import { cleanup, render, screen, waitFor, fireEvent } from "@testing-library/react";

const { apiFetchImpl, openOrganizationProfileMock, theme, userButtonProps } = vi.hoisted(() => ({
  apiFetchImpl: vi.fn(),
  openOrganizationProfileMock: vi.fn(),
  theme: {
    dark: false,
    toggle: (() => {}) as () => void,
    user: null as null | Record<string, unknown>,
  },
  userButtonProps: { last: null as null | { appearance?: unknown } },
}));

vi.mock("@/lib/api", () => ({
  apiFetch: (path: string) => apiFetchImpl(path),
  apiUploadFile: vi.fn(),
}));

vi.mock("@clerk/nextjs", () => {
  const UserButton = ({
    children,
    appearance,
  }: {
    children?: React.ReactNode;
    appearance?: unknown;
  }) => {
    userButtonProps.last = { appearance };
    return <div data-testid="user-button-stub">{children}</div>;
  };
  (UserButton as unknown as { MenuItems: React.FC<{ children?: React.ReactNode }> }).MenuItems = ({
    children,
  }: {
    children?: React.ReactNode;
  }) => <>{children}</>;
  (
    UserButton as unknown as {
      Action: React.FC<{ label: string; onClick?: () => void }>;
    }
  ).Action = ({ label, onClick }) => (
    <button type="button" onClick={onClick}>
      {label}
    </button>
  );
  return {
    UserButton,
    useAuth: () => ({ isLoaded: true, isSignedIn: true }),
    useUser: () => ({ user: theme.user }),
    useClerk: () => ({ openOrganizationProfile: openOrganizationProfileMock }),
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => "/dashboard",
}));

vi.mock("../command-palette", () => ({
  CommandPalette: () => <div data-testid="command-palette-stub" />,
}));

vi.mock("@/components/workspace/doc-tabs", () => ({
  DocTabs: () => <div data-testid="doc-tabs-stub" />,
}));

vi.mock("@/lib/workspace-store", () => ({
  useWorkspaceStore: (selector?: (s: Record<string, unknown>) => unknown) => {
    const state = {
      darkMode: theme.dark,
      toggleDarkMode: theme.toggle,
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
    };
    return selector ? selector(state) : state;
  },
}));

vi.mock("@/lib/commands-store", () => ({
  useCommandsStore: (selector?: (s: Record<string, unknown>) => unknown) => {
    const state = { workspaces: [], loadWorkspaces: vi.fn() };
    return selector ? selector(state) : state;
  },
}));

import { AppHeader, CLERK_MENU_DARK } from "../app-header";
import { useBarPanels } from "@/lib/bar-panels";
import { useFeedbackStore } from "@/lib/comms";

vi.mock("@/components/credits/top-up-dialog", () => ({
  TopUpDialog: () => <div data-testid="topup-dialog-stub" />,
}));

const originalLocation = window.location;

afterEach(() => {
  cleanup();
  theme.dark = false;
  theme.user = null;
  useBarPanels.setState({ userId: null, hidden: [] });
  userButtonProps.last = null;
  apiFetchImpl.mockReset();
  Object.defineProperty(window, "location", { value: originalLocation, writable: true });
});

function credits(body: Record<string, unknown> | Error) {
  apiFetchImpl.mockImplementation(async (path: string) => {
    if (path === "/user/credits") {
      if (body instanceof Error) throw body;
      return body;
    }
    throw Object.assign(new Error("not_found"), { status: 404 });
  });
}

describe("AppHeader — walk S1/P6: the account button never mismatches the server's HTML", () => {
  it("renders a same-size placeholder on the server (and so on the first client render), not Clerk's UserButton", () => {
    credits({ provisioned: true, scope: "user", balanceUsd: 0.1 });
    const html = renderToString(<AppHeader />);
    expect(html).toContain('data-testid="user-button-placeholder"');
    expect(html).not.toContain("user-button-stub");
  });

  it("mounts Clerk's UserButton inside the same reserved 28px slot (re-walk P6: Search never shifts)", async () => {
    credits({ provisioned: true, scope: "user", balanceUsd: 0.1 });
    render(<AppHeader />);
    const stub = await waitFor(() => screen.getByTestId("user-button-stub"));
    const slot = screen.getByTestId("user-button-placeholder").parentElement!;
    expect(slot.className).toContain("h-7 w-7 shrink-0");
    expect(slot.contains(stub)).toBe(true);
  });
});

describe("AppHeader — Home v3 account menu: balance, Add funds, Bin", () => {
  it("shows the balance in US dollars (never credits), Add funds and Bin; Billing folds into the balance row", async () => {
    credits({ provisioned: true, scope: "user", balanceUsd: 38 });
    Object.defineProperty(window, "location", { value: { href: "" }, writable: true });
    render(<AppHeader />);
    const balance = await waitFor(() => screen.getByRole("button", { name: /^Balance: \$/ }));
    expect(balance.textContent).toMatch(/^Balance: \$\d+\.\d{2}$/);
    expect(document.body.textContent?.toLowerCase()).not.toContain("credit");
    expect(screen.queryByRole("button", { name: "Billing" })).toBeNull();
    fireEvent.click(balance);
    expect(window.location.href).toBe("/settings/billing");

    fireEvent.click(screen.getByRole("button", { name: "Add funds" }));
    expect(screen.getByTestId("topup-dialog-stub")).toBeDefined();
    expect(screen.getByRole("button", { name: "Bin" })).toBeDefined();
  });

  it("a balance below zero reads $0.00 with the overage, like the sidebar", async () => {
    credits({ provisioned: true, scope: "user", balanceUsd: -0.1 });
    render(<AppHeader />);
    const row = await waitFor(() => screen.getByRole("button", { name: /^Balance: / }));
    expect(row.textContent).toBe("Balance: $0.00 ($0.10 over)");
  });

  it("an org member sees the company balance and no Add funds", async () => {
    credits({ provisioned: true, scope: "org", balanceUsd: 5 });
    render(<AppHeader />);
    await waitFor(() => screen.getByRole("button", { name: /^Company balance: \$/ }));
    expect(screen.queryByRole("button", { name: "Add funds" })).toBeNull();
  });

  it("no balance yet (failed to load): Billing stays, and Add funds stays hidden until the account type is known", async () => {
    credits(new Error("boom"));
    render(<AppHeader />);
    await waitFor(() => screen.getByRole("button", { name: "Billing" }));
    expect(screen.queryByRole("button", { name: /Balance/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add funds" })).toBeNull();
    expect(screen.getByRole("button", { name: "Bin" })).toBeDefined();
  });
});

describe("AppHeader — Comms: Send feedback and the bell", () => {
  it("Send feedback in the account menu opens the feedback dialog with no answer attached; the bell is in the bar", async () => {
    credits({ provisioned: true, scope: "user", balanceUsd: 1 });
    render(<AppHeader />);
    fireEvent.click(await waitFor(() => screen.getByRole("button", { name: "Send feedback" })));
    expect(useFeedbackStore.getState()).toMatchObject({ open: true, turn: null });
    expect(screen.getByTestId("notice-bell")).toBeDefined();
    useFeedbackStore.getState().close();
  });
});

describe("AppHeader — walk bug 2: the dark account menu's name, email and footer are readable", () => {
  it("in dark mode, pins the identity and footer to our theme tokens and sets Clerk's current colour names", async () => {
    theme.dark = true;
    credits({ provisioned: true, scope: "user", balanceUsd: 0.1 });
    render(<AppHeader />);
    await waitFor(() => screen.getByTestId("user-button-stub"));
    // Top bar B (rewritten on purpose): the dark menu's colours now travel with the avatar's own elements, so the
    // appearance is CLERK_MENU_DARK plus those, not CLERK_MENU_DARK itself.
    const appearance = userButtonProps.last?.appearance as typeof CLERK_MENU_DARK;
    expect(appearance.variables).toBe(CLERK_MENU_DARK.variables);
    expect(appearance.elements).toMatchObject(CLERK_MENU_DARK.elements);
    expect(appearance.elements.userPreviewMainIdentifier).toContain("text-ink-black");
    expect(appearance.elements.userPreviewSecondaryIdentifier).toContain("text-ink-medium");
    expect(appearance.elements.userButtonPopoverFooter).toContain("text-ink-medium");
    // The served menu reads these; with only colorText/colorTextSecondary it fell back to near-black (1.08:1).
    expect(appearance.variables.colorForeground).toBe("#e8e0d4");
    expect(appearance.variables.colorMutedForeground).toBe("#9a9286");
  });

  // Top bar B (rewritten on purpose): light mode used to pass no appearance at all; now the avatar is styled with our
  // tokens in both themes, while the light menu keeps Clerk's own colours (no variables).
  it("light mode keeps Clerk's own menu colours; only the avatar is ours", async () => {
    credits({ provisioned: true, scope: "user", balanceUsd: 0.1 });
    render(<AppHeader />);
    await waitFor(() => screen.getByTestId("user-button-stub"));
    const appearance = userButtonProps.last?.appearance as {
      variables?: unknown;
      elements: Record<string, string>;
    };
    expect(appearance.variables).toBeUndefined();
    expect(appearance.elements.userButtonAvatarBox).toContain("!h-7 !w-7");
    expect(appearance.elements.userPreviewMainIdentifier).toBeUndefined();
  });
});

describe("AppHeader — top bar B: the account avatar in our colours", () => {
  it("no photo: our two-letter initials on the person's accent show under Clerk's button, whose default picture is hidden", async () => {
    credits({ provisioned: true, scope: "user", balanceUsd: 0.1 });
    theme.user = { id: "user_abc", fullName: "Joshua Soans", hasImage: false };
    render(<AppHeader />);
    await waitFor(() => screen.getByTestId("user-button-stub"));
    const slot = screen.getByTestId("user-button-placeholder");
    expect(slot.textContent).toBe("JS");
    expect(slot.className).toMatch(/bg-accent-(amber|cobalt|teal-dark|salmon)/);
    // Still the reserved 28px slot.
    expect(slot.parentElement!.className).toContain("h-7 w-7 shrink-0");
    const appearance = userButtonProps.last?.appearance as { elements: Record<string, string> };
    expect(appearance.elements.userButtonAvatarImage).toContain("opacity-0");
  });

  it("a photo the person uploaded still shows", async () => {
    credits({ provisioned: true, scope: "user", balanceUsd: 0.1 });
    theme.user = { id: "user_abc", fullName: "Joshua Soans", hasImage: true };
    render(<AppHeader />);
    await waitFor(() => screen.getByTestId("user-button-stub"));
    expect(screen.getByTestId("user-button-placeholder").textContent).toBe("");
    const appearance = userButtonProps.last?.appearance as { elements: Record<string, string> };
    expect(appearance.elements.userButtonAvatarImage).toBeUndefined();
  });
});

// Rewritten on purpose (12 Nov, top bar decluttered): the light/dark switch left the bar. On a page without a left
// panel (this file sits on /dashboard) it is a line in the account menu; in a workspace it is at the panel's foot.
describe("AppHeader — light/dark and Show all panels in the account menu", () => {
  it("signed in: no theme button in the bar; the menu's Dark mode line toggles the theme", async () => {
    const toggle = vi.fn();
    theme.toggle = toggle;
    credits({ provisioned: true, scope: "user", balanceUsd: 0.1 });
    render(<AppHeader />);
    expect(screen.queryByLabelText(/switch to (dark|light) mode/i)).toBeNull();
    fireEvent.click(await waitFor(() => screen.getByRole("button", { name: "Dark mode" })));
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it("dark: the menu's line reads Light mode", async () => {
    theme.dark = true;
    credits({ provisioned: true, scope: "user", balanceUsd: 0.1 });
    render(<AppHeader />);
    expect(await waitFor(() => screen.getByRole("button", { name: "Light mode" }))).toBeTruthy();
  });

  it("Show all panels appears only while something is hidden, and brings everything back", async () => {
    credits({ provisioned: true, scope: "user", balanceUsd: 0.1 });
    const { unmount } = render(<AppHeader />);
    await waitFor(() => screen.getByTestId("user-button-stub"));
    expect(screen.queryByRole("button", { name: "Show all panels" })).toBeNull();
    unmount();
    useBarPanels.setState({ userId: null, hidden: ["canvas", "sources"] });
    render(<AppHeader />);
    fireEvent.click(await waitFor(() => screen.getByRole("button", { name: "Show all panels" })));
    expect(useBarPanels.getState().hidden).toEqual([]);
  });
});
