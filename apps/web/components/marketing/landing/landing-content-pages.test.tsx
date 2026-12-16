// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { marketingStartCta } from "@/components/marketing/pricing-copy";
import { LandingCanvasContentPage } from "./landing-content-pages";

const openSignUp = vi.fn();

vi.mock("@clerk/nextjs", () => ({
  useClerk: () => ({
    openSignUp,
  }),
}));

afterEach(() => {
  cleanup();
  openSignUp.mockClear();
});

const RETIRED_PRICING = /Pro Max|\$8\b|\$84|14-day|two weeks|₹|INR|switch plans|\/ month/i;
const CREDITS_WORD = /\bcredits?\b/i;

describe("LandingCanvasContentPage", () => {
  it("opens Clerk when the replica pricing CTA receives a React Flow-safe click", () => {
    render(<LandingCanvasContentPage page="pricing" />);

    expect(screen.getByRole("heading", { name: /honest pricing/i })).toBeTruthy();
    // Pay as you go, in dollars (launch blocker 1): one card, no plans,
    // no trial, no rupee switch, never "credits".
    expect(screen.getByTestId("landing-payg-card")).toBeTruthy();
    expect(screen.getByText(/About the price/i)).toBeTruthy();
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(CREDITS_WORD);
    expect(text).not.toMatch(RETIRED_PRICING);
    expect(screen.queryByText(/coming soon/i)).toBeNull();

    // React Flow's canvas pane is the hit target unless the CTA explicitly
    // opts back into pointer events. Its drag/pan filters also require the
    // no-drag/no-pan classes before the browser can deliver a click.
    // Button label is `${marketingStartCta()} ->` (nbsp + ASCII arrow).
    const cta = screen.getByRole("button", {
      name: new RegExp(marketingStartCta().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"),
    });
    expect(cta.classList.contains("nodrag")).toBe(true);
    expect(cta.classList.contains("nopan")).toBe(true);
    expect(cta.classList.contains("pointer-events-auto")).toBe(true);

    fireEvent.pointerDown(cta);
    fireEvent.mouseDown(cta);
    fireEvent.mouseUp(cta);
    fireEvent.click(cta);
    expect(openSignUp).toHaveBeenCalledTimes(1);
  });

  it("renders docs, privacy, and terms snapshots", () => {
    render(<LandingCanvasContentPage page="docs" />);
    expect(screen.getByRole("heading", { name: "Getting started" })).toBeTruthy();
    expect(screen.getByText(/Ask for research on a topic/i)).toBeTruthy();
    cleanup();

    render(<LandingCanvasContentPage page="privacy" />);
    expect(screen.getByRole("heading", { name: "Privacy Policy" })).toBeTruthy();
    expect(screen.getByText(/We never sell personal data/i)).toBeTruthy();
    cleanup();

    render(<LandingCanvasContentPage page="terms" />);
    expect(screen.getByRole("heading", { name: "Terms of Service" })).toBeTruthy();
    expect(screen.getByText(/You pay as you go, in US dollars/i)).toBeTruthy();
    expect(document.body.textContent ?? "").not.toMatch(
      /free trial|subscription plans|metered in credits/i
    );
  });
});
