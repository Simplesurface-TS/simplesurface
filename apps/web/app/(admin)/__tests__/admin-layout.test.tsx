// @vitest-environment jsdom

/**
 * The admin nav collapses to an icon rail: each item an icon whose label is its tooltip and accessible name. The
 * viewer's choice is kept per viewer; until they make one, the bench starts collapsed and every other page open.
 * The red "Platform admin" bar stays either way.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const nav = vi.hoisted(() => ({ pathname: "/admin" }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true }) }));
vi.mock("@/lib/api", () => ({
  apiFetch: () => Promise.resolve({ isAdmin: true, userId: "u", email: "a@b.c", name: null }),
}));

import AdminLayout from "../layout";

const navEl = () => document.getElementById("admin-nav")!;

beforeEach(() => window.localStorage.clear());
afterEach(() => cleanup());

describe("the admin nav", () => {
  it("starts as an icon rail on the bench, each item labelled, and keeps the red bar", async () => {
    nav.pathname = "/admin/moe/bench";
    render(<AdminLayout>page</AdminLayout>);
    await screen.findByText("page");
    expect(navEl().getAttribute("data-collapsed")).toBe("true");
    const bench = screen.getByLabelText("Bench");
    expect(bench.getAttribute("title")).toBe("Bench");
    expect(bench.getAttribute("aria-current")).toBe("page");
    expect(screen.getByLabelText("Platform admin mode")).toBeTruthy();
  });

  it("groups the pages into the eight areas and links no retired page", async () => {
    nav.pathname = "/admin/users";
    render(<AdminLayout>page</AdminLayout>);
    await screen.findByText("page");
    for (const h of [
      "People",
      "Comms",
      "Money",
      "Moe",
      "Website & templates",
      "Health",
      "Records",
    ]) {
      expect(screen.getByText(h)).toBeTruthy();
    }
    const hrefs = Array.from(navEl().querySelectorAll("a")).map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual([
      "/admin",
      "/admin/users",
      "/admin/tenants",
      "/admin/runs",
      "/admin/feedback",
      "/admin/notices",
      "/admin/billing",
      "/admin/payments",
      "/admin/profitability",
      "/admin/inference-costs",
      "/admin/spend",
      "/admin/moe/bench",
      "/admin/moe/bench-next",
      "/admin/moe/models",
      "/admin/landing",
      "/admin/library",
      "/admin/workspace-templates",
      "/admin/devops",
      "/admin/audit-log",
    ]);
    expect(screen.getByText("Today")).toBeTruthy();
  });

  it("starts as an icon rail on the Bench preview too, with only the preview marked current", async () => {
    nav.pathname = "/admin/moe/bench-next";
    render(<AdminLayout>page</AdminLayout>);
    await screen.findByText("page");
    expect(navEl().getAttribute("data-collapsed")).toBe("true");
    expect(screen.getByLabelText("Bench (preview)").getAttribute("aria-current")).toBe("page");
    expect(screen.getByLabelText("Bench").getAttribute("aria-current")).toBeNull();
  });

  it("starts open elsewhere, collapses on the control, and remembers the choice", async () => {
    nav.pathname = "/admin/users";
    const { unmount } = render(<AdminLayout>page</AdminLayout>);
    await screen.findByText("page");
    expect(navEl().getAttribute("data-collapsed")).toBe("false");
    fireEvent.click(screen.getByLabelText("Collapse the admin menu"));
    expect(navEl().getAttribute("data-collapsed")).toBe("true");
    expect(window.localStorage.getItem("admin-nav-collapsed")).toBe("1");
    unmount();
    // The viewer's choice wins over the page's default, on the bench too.
    window.localStorage.setItem("admin-nav-collapsed", "0");
    nav.pathname = "/admin/moe/bench";
    render(<AdminLayout>page</AdminLayout>);
    await screen.findByText("page");
    await waitFor(() => expect(navEl().getAttribute("data-collapsed")).toBe("false"));
  });

  it("works when storage throws", async () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    try {
      nav.pathname = "/admin/moe/bench";
      render(<AdminLayout>page</AdminLayout>);
      await screen.findByText("page");
      expect(navEl().getAttribute("data-collapsed")).toBe("true");
    } finally {
      get.mockRestore();
    }
  });
});
