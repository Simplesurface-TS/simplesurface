// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const auth = vi.hoisted(() => ({ state: { isLoaded: true, isSignedIn: false } }));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => auth.state }));
import { PaygCard } from "./payg-card";
import PricingPage from "./page";

afterEach(() => {
  cleanup();
  auth.state = { isLoaded: true, isSignedIn: false };
});

describe("/pricing — pay as you go (launch blocker 1)", () => {
  it("the card sells pay as you go in dollars and links to sign-up", () => {
    render(<PaygCard signUpHref="/sign-up" />);
    const card = screen.getByTestId("pricing-payg-card");
    expect(card.textContent).toMatch(/Pay as you go/);
    expect(card.textContent).toMatch(/\$2/);
    expect(screen.getByRole("link").getAttribute("href")).toBe("/sign-up");
  });

  it("the page shows no retired plan, trial, rupee price or plan switching", () => {
    render(<PricingPage />);
    const text = document.body.textContent ?? "";
    expect(text).toMatch(/Pay as you go/);
    expect(text).not.toMatch(/Individual|Pro Max|\$8\b|\$20\b|\$84|\/ month/);
    expect(text).not.toMatch(/14-day|two weeks|₹|INR|switch plans|Coming soon/i);
    expect(text).not.toMatch(/\bcredits?\b/i);
    expect(text).not.toMatch(/deleted immediately/i);
  });

  // Review N5: a signed-in visitor is not sold a sign-up.
  it("a signed-in visitor gets Open the app instead of Start free", () => {
    auth.state = { isLoaded: true, isSignedIn: true };
    render(<PaygCard signUpHref="/sign-up" appHomeHref="/dashboard" />);
    const link = screen.getByRole("link");
    expect(link.textContent).toMatch(/Open the app/);
    expect(link.getAttribute("href")).toBe("/dashboard");
    expect(screen.queryByText(/Start free/)).toBeNull();
  });
});
