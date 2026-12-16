// @vitest-environment jsdom
/** Local walk, 21 Oct: a signed-in visitor on /pricing and /legal/* gets "Open the app", not "Sign in"/start CTA. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { marketingStartCta } from "@/components/marketing/pricing-copy";

const auth = vi.hoisted(() => ({ state: { isLoaded: true, isSignedIn: false } }));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => auth.state }));

import { MarketingFooter, MarketingNav, TRADEMARK_NOTICE } from "../site-chrome";
import { AUTH_SLOT_WAIT_MS } from "../account-links";

afterEach(() => {
  cleanup();
  auth.state = { isLoaded: true, isSignedIn: false };
  document.documentElement.classList.remove("dark");
});

describe("marketing account links", () => {
  it("a signed-out visitor sees Sign in and the shared start CTA", () => {
    render(
      <>
        <MarketingNav />
        <MarketingFooter />
      </>
    );
    expect(screen.getByTestId("nav-sign-in")).toBeDefined();
    expect(screen.getByTestId("nav-start-cta").textContent).toBe(marketingStartCta());
    expect(screen.queryByTestId("nav-open-app")).toBeNull();
  });

  // Staging smoke, 22 Oct: a signed-in visitor saw signed-out links flash before "Open the app".
  it("while Clerk loads, the slot shows nothing (its space is kept, hidden and out of the tab order)", () => {
    auth.state = { isLoaded: false, isSignedIn: false };
    render(
      <>
        <MarketingNav />
        <MarketingFooter />
      </>
    );
    // Role queries skip the aria-hidden reserved space; testids would still find it.
    expect(screen.queryByRole("link", { name: marketingStartCta() })).toBeNull();
    expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull();
    expect(screen.queryByRole("link", { name: /Open the app/ })).toBeNull();
    for (const slot of screen.getAllByTestId("auth-slot-pending")) {
      expect(slot.getAttribute("aria-hidden")).toBe("true");
      expect(slot.className).toContain("invisible");
    }
  });

  it("a signed-in visitor gets Open the app, pointing at the app, and no Sign in / start CTA", () => {
    auth.state = { isLoaded: true, isSignedIn: true };
    render(
      <>
        <MarketingNav />
        <MarketingFooter />
      </>
    );
    const open = screen.getByTestId("nav-open-app");
    expect(open.getAttribute("href")).toMatch(/\/dashboard$/);
    expect(screen.queryByTestId("nav-sign-in")).toBeNull();
    expect(screen.queryByTestId("nav-start-cta")).toBeNull();
  });

  // Review of #910, SF-2: never blank for good.
  it("if Clerk has not answered within 2 s, the signed-out links show; a later sign-in swaps to Open the app", () => {
    vi.useFakeTimers();
    try {
      auth.state = { isLoaded: false, isSignedIn: false };
      const { rerender } = render(<MarketingNav />);
      expect(screen.queryByRole("link", { name: marketingStartCta() })).toBeNull();
      act(() => {
        vi.advanceTimersByTime(AUTH_SLOT_WAIT_MS + 1);
      });
      expect(screen.getByRole("link", { name: marketingStartCta() })).toBeDefined();
      expect(screen.getByRole("link", { name: "Sign in" })).toBeDefined();

      auth.state = { isLoaded: true, isSignedIn: true };
      rerender(<MarketingNav />);
      expect(screen.getByRole("link", { name: /Open the app/ })).toBeDefined();
      expect(screen.queryByRole("link", { name: marketingStartCta() })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  // Final walk F1, 22 Oct: on a hard load the server's "loaded, signed out" guess flashed Sign in / start CTA.
  it("the server render shows no visible Sign in / start CTA, even when Clerk's server state says signed out", () => {
    auth.state = { isLoaded: true, isSignedIn: false };
    const html = renderToString(
      <>
        <MarketingNav />
        <MarketingFooter />
      </>
    );
    const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
    // <noscript> is for visitors without JavaScript only.
    for (const n of Array.from(doc.querySelectorAll("noscript"))) n.remove();
    const visible = Array.from(doc.querySelectorAll("a")).filter(
      (a) => !a.closest('[style*="visibility:hidden"]')
    );
    const words = visible.map((a) => a.textContent ?? "").join(" | ");
    expect(words).not.toMatch(/Sign in|Start with|Open the app/);
    // The reserved space is there (hidden, so nothing shifts when the real links appear).
    expect(doc.querySelectorAll('[data-testid="auth-slot-pending"]').length).toBeGreaterThan(0);
    // And no-JS visitors still get the signed-out links.
    expect(html).toMatch(/<noscript>/);
  });
});

describe("marketing chrome trademark + links", () => {
  it("footer names the product, legal links, Docs, Pricing, and the trademark notice", () => {
    render(<MarketingFooter />);
    expect(screen.getByText("Simplesurface")).toBeDefined();
    expect(screen.getByRole("link", { name: "Terms" }).getAttribute("href")).toBe("/legal/terms");
    expect(screen.getByRole("link", { name: "Privacy" }).getAttribute("href")).toBe(
      "/legal/privacy"
    );
    expect(screen.getByRole("link", { name: "Pricing" }).getAttribute("href")).toBe("/pricing");
    expect(screen.getByRole("link", { name: "Docs" }).getAttribute("href")).toBe("/docs");
    expect(screen.getByTestId("trademark-notice").textContent).toBe(TRADEMARK_NOTICE);
    expect(TRADEMARK_NOTICE).toContain("Joshua Soans");
    expect(TRADEMARK_NOTICE).not.toMatch(/®/);
  });

  it("nav exposes the theme toggle and Pricing", () => {
    render(<MarketingNav />);
    expect(screen.getByTestId("marketing-theme-toggle")).toBeDefined();
    expect(screen.getByRole("link", { name: "Pricing" }).getAttribute("href")).toBe("/pricing");
  });

  it("never writes Moe in the header (trademark line is the only exception)", () => {
    const { container } = render(
      <>
        <MarketingNav />
        <MarketingFooter />
      </>
    );
    const nav = container.querySelector("nav");
    expect(nav?.textContent ?? "").not.toMatch(/moe/i);
    expect(screen.getByTestId("trademark-notice").textContent).toMatch(/Moe/);
  });
});
