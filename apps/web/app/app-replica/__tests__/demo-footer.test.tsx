// @vitest-environment jsdom
/**
 * Staging smoke, 22 Oct: the home page (the app replica at /) said "Continue to workspace" where the other pages say
 * "Open the app", flashed "Sign in" for a signed-in visitor while Clerk loaded, and had no Pricing / Terms / Privacy
 * links in its footer.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const auth = vi.hoisted(() => ({ state: { isLoaded: true, isSignedIn: true } }));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => auth.state,
  useClerk: () => ({ openSignIn: vi.fn(), openSignUp: vi.fn() }),
}));

import { DemoFooter } from "../replica-client";

afterEach(() => {
  cleanup();
  auth.state = { isLoaded: true, isSignedIn: true };
});

describe("home page footer", () => {
  it("links to Pricing, Terms and Privacy like the other marketing pages", () => {
    render(<DemoFooter activePage="home" onSelectPage={() => {}} />);
    expect(screen.getByRole("link", { name: "Pricing" }).getAttribute("href")).toBe("/pricing");
    expect(screen.getByRole("link", { name: "Terms" }).getAttribute("href")).toBe("/legal/terms");
    expect(screen.getByRole("link", { name: "Privacy" }).getAttribute("href")).toBe(
      "/legal/privacy"
    );
  });

  it("a signed-in visitor gets Open the app (never Continue to workspace)", () => {
    render(<DemoFooter activePage="home" onSelectPage={() => {}} />);
    expect(screen.getByRole("link", { name: "Open the app" }).getAttribute("href")).toMatch(
      /\/dashboard$/
    );
    expect(screen.queryByText(/Continue to workspace/)).toBeNull();
  });

  it("while Clerk loads, no Sign in flashes", () => {
    auth.state = { isLoaded: false, isSignedIn: false };
    render(<DemoFooter activePage="home" onSelectPage={() => {}} />);
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Open the app" })).toBeNull();
  });

  it("a plain click on Pricing still opens the in-canvas panel (no navigation)", () => {
    const onSelectPage = vi.fn();
    render(<DemoFooter activePage="home" onSelectPage={onSelectPage} />);
    const link = screen.getByRole("link", { name: "Pricing" });
    const notPrevented = fireEvent.click(link);
    expect(notPrevented).toBe(false);
    expect(onSelectPage).toHaveBeenCalledWith("pricing");
  });
});

describe("home page footer order (review of #910, N5)", () => {
  it("reads Pricing · Docs · Privacy · Terms, as before", () => {
    render(<DemoFooter activePage="home" onSelectPage={() => {}} />);
    const nav = screen.getByRole("navigation", { name: "Marketing footer" });
    const labels = Array.from(nav.querySelectorAll("a, button"))
      .map((el) => el.textContent?.trim())
      .filter((t) => ["Pricing", "Docs", "Privacy", "Terms"].includes(t ?? ""));
    expect(labels).toEqual(["Pricing", "Docs", "Privacy", "Terms"]);
  });
});
