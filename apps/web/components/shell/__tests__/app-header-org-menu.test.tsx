// @vitest-environment jsdom

/**
 * Org Console (PR2) — the account-menu "Organization" entry.
 *
 * Isolated from app-header.test.tsx (whose shared Clerk mock renders
 * every `UserButton.Action` as null and pins `isSignedIn: false`) so
 * this file can exercise the actual visibility + navigation behavior:
 * the entry only renders once GET /org/summary confirms the caller
 * belongs to a real org, and clicking it navigates to /organization
 * instead of opening Clerk's own organization-profile modal.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, fireEvent } from "@testing-library/react";

const { apiFetchImpl, openOrganizationProfileMock } = vi.hoisted(() => ({
  apiFetchImpl: vi.fn(),
  openOrganizationProfileMock: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  apiFetch: (path: string) => apiFetchImpl(path),
}));

vi.mock("@clerk/nextjs", () => {
  const UserButton = ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="user-button-stub">{children}</div>
  );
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
    useUser: () => ({ user: null }),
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

import { AppHeader } from "../app-header";

const originalLocation = window.location;

afterEach(() => {
  cleanup();
  apiFetchImpl.mockReset();
  openOrganizationProfileMock.mockReset();
  Object.defineProperty(window, "location", { value: originalLocation, writable: true });
});

describe("AppHeader — Organization account-menu entry (PR2)", () => {
  it("renders and navigates to /organization when the caller belongs to a real org", async () => {
    apiFetchImpl.mockResolvedValue({ role: "member" });
    Object.defineProperty(window, "location", {
      value: { href: "" },
      writable: true,
    });

    render(<AppHeader />);

    const entry = await waitFor(() => screen.getByRole("button", { name: "Organization" }));
    fireEvent.click(entry);

    expect(window.location.href).toBe("/organization");
    expect(openOrganizationProfileMock).not.toHaveBeenCalled();
  });

  it("hides the entry entirely for a personal-org / solo user (GET /org/summary 404s)", async () => {
    apiFetchImpl.mockRejectedValue(Object.assign(new Error("no_organization"), { status: 404 }));

    render(<AppHeader />);

    await waitFor(() => expect(apiFetchImpl).toHaveBeenCalledWith("/org/summary"));
    expect(screen.queryByRole("button", { name: "Organization" })).toBeNull();
  });
});
