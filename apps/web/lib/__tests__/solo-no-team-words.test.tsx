// @vitest-environment jsdom

/**
 * A solo user (a personal account) never sees team wording (CEO, 22 Oct): they see "you/your" and their own
 * balance only. Company words are for members of a real company. This renders the surfaces a solo user meets about
 * money and runs (Billing, the sidebar balance chip, Moe's done line, the run-gate lines) for a personal account and
 * fails on any team word, in text or in labels and titles.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const { apiFetchImpl } = vi.hoisted(() => ({ apiFetchImpl: vi.fn() }));

vi.mock("@clerk/nextjs", () => ({
  useClerk: () => ({ signOut: vi.fn() }),
  useAuth: () => ({ isLoaded: true, isSignedIn: true }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: RequestInit) => apiFetchImpl(path, init),
}));
vi.mock("@/lib/subscription-api", () => ({ cancelSubscription: vi.fn() }));
vi.mock("@/lib/account-api", () => ({ deleteOwnAccount: vi.fn() }));

import SettingsBillingPage from "../../app/(app)/settings/billing/page";
import { CreditChip } from "@/components/shell/credit-chip";
import { doneLine, workFromSummary } from "@/components/moe/working/state";
import type { MoeRunSummary } from "@/lib/chat-shapes";
import { humanizeMoeError, moeErrorAction, moeErrorHeading } from "@/lib/moe-error-messages";
import { billingRefusalLine } from "@/lib/org-billing-copy";

const TEAM_WORDS =
  /\b(teams?|teammates?|company|company's|companies|organi[sz]ations?|org|members?|seats?|admins?|pool)\b/i;

/** Everything a person can read on the page: text, plus labels, titles and placeholders. */
function readable(root: HTMLElement): string {
  const attrs = Array.from(
    root.querySelectorAll("[aria-label],[title],[placeholder],[alt]")
  ).flatMap((el) =>
    ["aria-label", "title", "placeholder", "alt"].map((a) => el.getAttribute(a) ?? "")
  );
  return [root.textContent ?? "", ...attrs].join("\n");
}

function expectNoTeamWords(text: string) {
  const hit = TEAM_WORDS.exec(text);
  expect(
    hit
      ? `team word "${hit[0]}" in: ${text.slice(Math.max(0, hit.index - 60), hit.index + 60)}`
      : null
  ).toBeNull();
}

/** /user/credits for a solo user's personal account: their own pay-as-you-go balance, nothing else. */
const PERSONAL_CREDITS = {
  provisioned: true,
  scope: "user",
  balanceUsd: 2,
  bundleUsd: 0,
  topupUsd: 2,
  plan: "payg",
  subscriptionStatus: null,
  subscriptionCurrentPeriodEnd: null,
  nextExpiringGrant: null,
};

const SUMMARY: MoeRunSummary = {
  elapsedMs: 37000,
  searches: 10,
  reads: 4,
  sources: 18,
  claims: 12,
  priceUsd: 0.13,
  charged: false,
  steps: [],
};

afterEach(() => {
  cleanup();
  apiFetchImpl.mockReset();
});

describe("a solo user never sees team wording", () => {
  it("Billing, for a personal account", async () => {
    apiFetchImpl.mockResolvedValue(PERSONAL_CREDITS);
    const { container } = render(<SettingsBillingPage />);
    await waitFor(() => expect(screen.getByTestId("billing-delete-account-card")).toBeDefined());
    expectNoTeamWords(readable(container));
  });

  it("Billing, for a personal account that is not set up yet", async () => {
    apiFetchImpl.mockResolvedValue({ provisioned: false, scope: "user", prices: {}, recent: [] });
    const { container } = render(<SettingsBillingPage />);
    await waitFor(() => expect(screen.getByTestId("billing-not-provisioned")).toBeDefined());
    expectNoTeamWords(readable(container));
  });

  it("the sidebar balance chip", async () => {
    apiFetchImpl.mockResolvedValue(PERSONAL_CREDITS);
    const { container } = render(<CreditChip />);
    await waitFor(() => screen.getByText("$2.00"));
    expectNoTeamWords(readable(container));
  });

  it("Moe's done line on an unmetered run, and on a charged one", () => {
    expect(doneLine(workFromSummary(SUMMARY))).toBe(
      "Worked 37s · 10 searches, 4 pages · 13¢ · not charged"
    );
    expectNoTeamWords(doneLine(workFromSummary(SUMMARY)));
    expectNoTeamWords(doneLine(workFromSummary({ ...SUMMARY, charged: true })));
  });

  it("the run-gate lines (the chat's, and any paid request's)", () => {
    // What the API sends a personal account: no scope, no admins (standaloneCreditRefusal / the Moe run gate).
    const lines = [
      billingRefusalLine({
        status: 402,
        body: { error: "out_of_budget", balanceUsd: 0, required: 5 },
      }),
      billingRefusalLine({ status: 402, body: { error: "trial_expired", balanceUsd: 0 } }),
      billingRefusalLine({ status: 402, body: undefined }),
      ...[
        "out_of_budget",
        "insufficient_credit",
        "insufficient_budget",
        "trial_expired",
        "402",
      ].flatMap((code) => [humanizeMoeError(code), moeErrorHeading(code), moeErrorAction(code)]),
    ];
    for (const line of lines) {
      expect(line).toBeTruthy();
      expectNoTeamWords(line ?? "");
    }
  });

  it("the check bites: a company member's Billing does trip it", async () => {
    apiFetchImpl.mockResolvedValue({
      ...PERSONAL_CREDITS,
      scope: "org",
      orgRole: "member",
      orgName: "Acme",
      orgAdmins: ["Priya"],
      personalBalance: null,
    });
    const { container } = render(<SettingsBillingPage />);
    await waitFor(() => expect(screen.getByTestId("billing-org-credits-card")).toBeDefined());
    expect(TEAM_WORDS.test(readable(container))).toBe(true);
  });
});
