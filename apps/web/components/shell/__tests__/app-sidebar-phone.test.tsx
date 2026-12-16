// @vitest-environment jsdom

/**
 * Walk bug 7 — at phone width inside a workspace the sidebar stayed open at 256px and cut Moe's panel to ~118px.
 * It now starts folded there, opens OVER the content (its place in the row stays the 48px rail), and closes from
 * its close button, the backdrop, Escape, or a change of page.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const { pathname, phone } = vi.hoisted(() => ({
  pathname: { current: "/workspace/w1" },
  phone: { matches: true },
}));

vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true }) }));
vi.mock("next/navigation", () => ({
  usePathname: () => pathname.current,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}));
vi.mock("@/lib/api", () => ({
  apiFetch: async (path: string) => {
    if (path === "/user/credits") return { provisioned: false, prices: {}, recent: [] };
    if (path === "/workspaces") return [{ id: "w1", name: "Kerala", updatedAt: "" }];
    return [];
  },
  getImpersonateToken: () => null,
  setImpersonateToken: () => {},
}));
vi.mock("../workspace-documents-panel", () => ({
  WorkspaceDocumentsPanel: () => <div data-testid="documents-stub" />,
  DOCUMENT_MOVED_EVENT: "simplesurface:document-moved",
}));

import { AppSidebar } from "../app-sidebar";
import { useWorkspaceStore } from "@/lib/workspace-store";

beforeEach(() => {
  pathname.current = "/workspace/w1";
  phone.matches = true;
  window.matchMedia = ((query: string) => ({
    matches: query.includes("max-width: 767px") ? phone.matches : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  useWorkspaceStore.setState({
    sidebarCollapsed: false,
    fullScreenEditor: false,
    activeWorkspace: { id: "w1", name: "Kerala" },
  });
});
afterEach(() => {
  cleanup();
});

const panel = () => screen.getByTestId("sidebar-panel");

describe("AppSidebar at phone width (walk bug 7)", () => {
  it("starts folded to the 48px rail", () => {
    const { container } = render(<AppSidebar />);
    expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(true);
    expect((container.querySelector("aside") as HTMLElement).style.width).toBe("48px");
    expect(panel().getAttribute("data-phone-overlay")).toBeNull();
  });

  it("opens over the content, keeping its place in the row at 48px", () => {
    const { container } = render(<AppSidebar />);
    fireEvent.click(screen.getByRole("button", { name: "Expand sidebar" }));
    expect(panel().getAttribute("data-phone-overlay")).toBe("true");
    expect(panel().className).toContain("fixed");
    expect((container.querySelector("aside") as HTMLElement).style.width).toBe("48px");
    // No drag-to-resize on a phone.
    expect(screen.queryByRole("separator", { name: "Resize sidebar" })).toBeNull();
  });

  // 12 Nov: Help, Send feedback and light/dark left the top bar for the foot; on a phone the drawer carries them.
  it("the drawer's foot has Help, Send feedback and the light/dark switch; the folded rail has them as icons", () => {
    render(<AppSidebar />);
    expect(screen.getByTestId("sidebar-foot-rail")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Expand sidebar" }));
    const row = screen.getByTestId("sidebar-foot-row");
    expect(panel().contains(row)).toBe(true);
    expect(row.textContent).toContain("Help");
    expect(row.textContent).toContain("Send feedback");
    expect(row.querySelector('[data-testid="sidebar-foot-theme"]')).not.toBeNull();
  });

  it("closes from its close button", () => {
    render(<AppSidebar />);
    fireEvent.click(screen.getByRole("button", { name: "Expand sidebar" }));
    fireEvent.click(screen.getByTestId("sidebar-phone-close"));
    expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(true);
  });

  it("closes from the backdrop, which is a pointer target only (not in Tab order, hidden from readers)", () => {
    render(<AppSidebar />);
    fireEvent.click(screen.getByRole("button", { name: "Expand sidebar" }));
    const backdrop = screen.getByTestId("sidebar-phone-backdrop");
    expect(backdrop.getAttribute("tabindex")).toBe("-1");
    expect(backdrop.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getAllByRole("button", { name: "Close sidebar" })).toHaveLength(1);
    fireEvent.click(backdrop);
    expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(true);
  });

  it("focus moves onto the close button when it opens (review N-4)", () => {
    render(<AppSidebar />);
    fireEvent.click(screen.getByRole("button", { name: "Expand sidebar" }));
    expect(document.activeElement).toBe(screen.getByTestId("sidebar-phone-close"));
  });

  it("Escape closes a dialog on top first, and leaves the sidebar open (review N-3)", () => {
    render(<AppSidebar />);
    fireEvent.click(screen.getByRole("button", { name: "Expand sidebar" }));
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.appendChild(dialog);
    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(false);
    dialog.remove();
    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(true);
  });

  it("keeps a 48px place in the row from the server's first paint (review N-2)", () => {
    useWorkspaceStore.setState({ sidebarCollapsed: false });
    phone.matches = false; // as on the server: no viewport known yet
    const { container } = render(<AppSidebar />);
    expect((container.querySelector("aside") as HTMLElement).className).toContain("max-md:w-12!");
    expect(panel().className).toContain("max-md:invisible");
  });

  it("closes on Escape", () => {
    render(<AppSidebar />);
    fireEvent.click(screen.getByRole("button", { name: "Expand sidebar" }));
    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(true);
  });

  it("on a wide screen it stays as the analyst left it, beside the content", () => {
    phone.matches = false;
    render(<AppSidebar />);
    expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(false);
    expect(panel().getAttribute("data-phone-overlay")).toBeNull();
    expect(panel().className).not.toContain("fixed");
  });

  it("Escape folds the open overlay even though the workspace page cancels every Escape (walk H1)", () => {
    // As app/(app)/workspace/[id]/page.tsx does: a window listener, registered first, that cancels Escape.
    const pageEscape = vi.fn((e: KeyboardEvent) => {
      if (e.key === "Escape") e.preventDefault();
    });
    window.addEventListener("keydown", pageEscape);
    try {
      render(<AppSidebar />);
      fireEvent.click(screen.getByRole("button", { name: "Expand sidebar" }));
      act(() => {
        fireEvent.keyDown(screen.getByTestId("sidebar-phone-close"), { key: "Escape" });
      });
      expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(true);
      // The page's own Escape handling still runs.
      expect(pageEscape).toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", pageEscape);
    }
  });

  it("Escape folds it while Moe's panel is open: a non-modal dialog doesn't count (walk F2)", () => {
    // As moe-prompt.tsx renders it, open by default in a workspace.
    const moe = document.createElement("div");
    moe.setAttribute("role", "dialog");
    moe.setAttribute("aria-modal", "false");
    moe.setAttribute("aria-labelledby", "moe-panel-title");
    document.body.appendChild(moe);
    try {
      render(<AppSidebar />);
      fireEvent.click(screen.getByRole("button", { name: "Expand sidebar" }));
      act(() => {
        fireEvent.keyDown(screen.getByTestId("sidebar-phone-close"), { key: "Escape" });
      });
      expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(true);
    } finally {
      moe.remove();
    }
  });

  it("Escape in an open ⋯ menu closes the menu first, not the sidebar (walk F4)", () => {
    render(<AppSidebar />);
    fireEvent.click(screen.getByRole("button", { name: "Expand sidebar" }));
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    document.body.appendChild(menu);
    try {
      act(() => {
        fireEvent.keyDown(window, { key: "Escape" });
      });
      expect(useWorkspaceStore.getState().sidebarCollapsed).toBe(false);
    } finally {
      menu.remove();
    }
  });
});
