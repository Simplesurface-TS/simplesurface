// @vitest-environment jsdom

/**
 * Plan-label-coherence fix: the admin Users power-users table must never
 * render "Paid" under a "Plan" header again — Plan (tier) and Purchased
 * (payment status) are two separate columns, and the KPI cards use
 * "Never purchased" / "Purchased" instead of the tier-colliding "Free".
 */

import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";

const { apiFetchImpl } = vi.hoisted(() => ({
  apiFetchImpl: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  apiFetch: (path: string) => apiFetchImpl(path),
}));

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

import { UserHealthPanel } from "../user-health-panel";

const HEALTH_RESPONSE = {
  window: { key: "7d", sinceIso: null, untilIso: null },
  loginEventsAvailable: true,
  totals: { totalUsers: 3, freeUsers: 1, paidUsers: 2, activeUsers: 2 },
  powerUsers: [
    {
      userId: "u-trial-purchased",
      email: "trial-purchaser@example.test",
      name: "Trial Purchaser",
      plan: "trial",
      isPaid: true,
      moeRuns: 5,
      documents: 1,
      logins: 3,
      lastActiveAt: "2026-07-20T10:00:00Z",
    },
    {
      userId: "u-individual-never-purchased",
      email: "individual-comp@example.test",
      name: "Individual Comp",
      plan: "individual",
      isPaid: false,
      moeRuns: 2,
      documents: 0,
      logins: 1,
      lastActiveAt: "2026-07-19T10:00:00Z",
    },
  ],
  otherUsers: { count: 1, moeRuns: 0, documents: 0, logins: 0 },
};

afterEach(() => {
  cleanup();
  apiFetchImpl.mockReset();
});

describe("UserHealthPanel — plan vs purchased split", () => {
  it("renders the tier display name in the Plan column and a distinct Purchased badge, never 'Paid' under 'Plan'", async () => {
    apiFetchImpl.mockResolvedValue(HEALTH_RESPONSE);
    render(<UserHealthPanel />);

    await waitFor(() => expect(screen.getByText("Trial Purchaser")).toBeDefined());
    // Scope to <tbody> — the <thead> also has a literal "Purchased" column
    // header, which would otherwise collide with the badge text below.
    const tbody = within(screen.getByRole("table").querySelector("tbody")!);

    // The trial-plan purchaser: Plan column shows the tier ("Trial"),
    // Purchased column shows the badge — never "Paid" as a tier value.
    expect(tbody.getByText("Trial")).toBeTruthy();
    expect(tbody.getByText("Purchased")).toBeTruthy();
    expect(tbody.queryByText("Paid")).toBeNull();

    // The individual-plan non-purchaser (e.g. a comped account before
    // any top-up): Plan column shows "Individual", Purchased column "—".
    expect(tbody.getByText("Individual")).toBeTruthy();
    expect(tbody.getByText("—")).toBeTruthy();
  });

  it("labels the KPI cards 'Never purchased' / 'Purchased', not the tier-colliding 'Free' / 'Paid'", async () => {
    apiFetchImpl.mockResolvedValue(HEALTH_RESPONSE);
    render(<UserHealthPanel />);

    await waitFor(() => expect(screen.getByText("Total users")).toBeDefined());

    // "Never purchased" is unique to the KPI card (the table's badge for
    // a non-purchaser is "—", not this phrase) — ties the rename to the
    // freeUsers count (1) via the StatCard's label→value sibling pair.
    const neverPurchasedLabel = screen.getByText("Never purchased");
    expect(neverPurchasedLabel.nextElementSibling?.textContent).toBe("1");

    // "Purchased" is ambiguous with the table badge, so pick the KPI
    // occurrence specifically: the one whose sibling is the paidUsers
    // count (2), not a bare badge with no numeric sibling.
    const purchasedKpiLabel = screen
      .getAllByText("Purchased")
      .find((el) => el.nextElementSibling?.textContent === "2");
    expect(purchasedKpiLabel).toBeTruthy();
  });
});
