// @vitest-environment jsdom

/**
 * Settings → Billing page coverage: the loading/error mutual-exclusivity
 * + Retry fix (batched with #27), and the new self-serve account
 * deletion section (#23) — disabled until the typed "DELETE" confirmation
 * matches, calls the delete endpoint then signs out on success, surfaces
 * an inline error and stays signed in on failure.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const { signOutMock, routerPush, apiFetchImpl, deleteOwnAccountImpl } = vi.hoisted(() => ({
  signOutMock: vi.fn(async () => undefined),
  routerPush: vi.fn(),
  apiFetchImpl: vi.fn(),
  deleteOwnAccountImpl: vi.fn(),
}));

vi.mock("@clerk/nextjs", () => ({
  useClerk: () => ({ signOut: signOutMock }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: routerPush }),
}));

vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: RequestInit) => apiFetchImpl(path, init),
}));

vi.mock("@/lib/subscription-api", () => ({
  cancelSubscription: vi.fn(),
}));

vi.mock("@/lib/account-api", () => ({
  deleteOwnAccount: () => deleteOwnAccountImpl(),
}));

import SettingsBillingPage from "../page";

const CREDITS_OK = {
  provisioned: true,
  balanceUsd: 4.2,
  bundleUsd: 3,
  topupUsd: 1.2,
  plan: "pro",
  subscriptionStatus: "active",
  subscriptionCurrentPeriodEnd: "2026-08-01T00:00:00Z",
  nextExpiringGrant: null,
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("SettingsBillingPage — loading/error states", () => {
  it("shows only the loading state while the fetch is pending", () => {
    apiFetchImpl.mockReturnValue(new Promise(() => {}));
    render(<SettingsBillingPage />);
    expect(screen.getByText("Loading…")).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("on fetch failure, shows only the error + Retry, never the loading state", async () => {
    apiFetchImpl.mockRejectedValue(new Error("network down"));
    render(<SettingsBillingPage />);

    await waitFor(() => expect(screen.getByRole("alert")).toBeDefined());
    expect(screen.queryByText("Loading…")).toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
  });

  it("Retry re-fetches and renders content on success", async () => {
    apiFetchImpl.mockRejectedValueOnce(new Error("network down"));
    apiFetchImpl.mockResolvedValueOnce(CREDITS_OK);
    render(<SettingsBillingPage />);

    await waitFor(() => expect(screen.getByRole("alert")).toBeDefined());
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => expect(screen.getByTestId("billing-delete-account-card")).toBeDefined());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("Loading…")).toBeNull();
  });
});

describe("SettingsBillingPage — asked too often (collaboration S2)", () => {
  const refused = () =>
    Object.assign(new Error("rate_limited"), { status: 429, retryAfterMs: 1_000 });

  it("asks once more when the wait ends, and shows the balance without a press", async () => {
    apiFetchImpl.mockRejectedValueOnce(refused());
    apiFetchImpl.mockResolvedValueOnce(CREDITS_OK);
    render(<SettingsBillingPage />);
    await waitFor(() => expect(screen.getByTestId("billing-delete-account-card")).toBeDefined(), {
      timeout: 3_000,
    });
    expect(apiFetchImpl).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("refused twice: the error with Retry, never Loading… forever", async () => {
    apiFetchImpl.mockRejectedValue(refused());
    render(<SettingsBillingPage />);
    await waitFor(() => expect(screen.getByRole("alert")).toBeDefined(), { timeout: 3_000 });
    expect(screen.queryByText("Loading…")).toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
  });
});

describe("SettingsBillingPage — an account that is not provisioned", () => {
  it("says so plainly instead of loading forever, with a way to check again", async () => {
    apiFetchImpl.mockResolvedValue({ provisioned: false, scope: "user" });
    render(<SettingsBillingPage />);

    const box = await screen.findByTestId("billing-not-provisioned");
    expect(box.textContent).toContain("Your balance isn't set up yet.");
    expect(screen.queryByText("Loading…")).toBeNull();
    expect(screen.queryByText(/plan|trial|credits/i)).toBeNull();

    apiFetchImpl.mockResolvedValue(CREDITS_OK);
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await screen.findByTestId("billing-credits-card");
    expect(screen.queryByTestId("billing-not-provisioned")).toBeNull();
  });

  it("points an org member at their admin, by name, with no personal action (launch A-N5)", async () => {
    apiFetchImpl.mockResolvedValue({
      provisioned: false,
      scope: "org",
      orgRole: "member",
      orgAdmins: ["Joshua Soans"],
    });
    render(<SettingsBillingPage />);

    const box = await screen.findByTestId("billing-not-provisioned");
    expect(box.textContent).toContain(
      "Your company pays for your research from a shared balance, and it isn't set up yet. Ask Joshua Soans, your company's admin, to set it up."
    );
    expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
    expect(screen.queryByRole("button", { name: /add funds/i })).toBeNull();
    expect(screen.queryByTestId("billing-org-setup")).toBeNull();
  });

  it("a member with no admin on record is still told who to ask", async () => {
    apiFetchImpl.mockResolvedValue({ provisioned: false, scope: "org", orgRole: "member" });
    render(<SettingsBillingPage />);

    const box = await screen.findByTestId("billing-not-provisioned");
    expect(box.textContent).toContain("Ask your company's admin to set it up.");
  });
});

describe("SettingsBillingPage — the company's admin (launch A-N5)", () => {
  /** /user/credits answers `credits`; the Add funds dialog's packs load from /payments/topup/packs. */
  function mockAdmin(credits: Record<string, unknown>) {
    apiFetchImpl.mockImplementation(async (path: string) => {
      if (path === "/payments/topup/packs")
        return {
          packs: {
            small: { credits: 100, amountMinor: { INR: 90000, USD: 1000 } },
            medium: { credits: 250, amountMinor: { INR: 225000, USD: 2500 } },
            large: { credits: 500, amountMinor: { INR: 450000, USD: 5000 } },
          },
        };
      return credits;
    });
  }

  it("owner/admin view: a company with no balance yet shows the set-up step, never 'contact your admin'", async () => {
    mockAdmin({ provisioned: false, scope: "org", orgRole: "admin", orgAdmins: [] });
    render(<SettingsBillingPage />);

    const setup = await screen.findByTestId("billing-org-setup");
    expect(setup.textContent).toContain("Set up your company's balance");
    expect(document.body.textContent).not.toMatch(/contact your admin/i);
    expect(document.body.textContent).not.toMatch(/credit/i);

    // The step leads to Add funds for the company, with the no-refund line before any payment.
    fireEvent.click(screen.getByTestId("billing-org-setup-add-funds"));
    const dialog = await screen.findByTestId("topup-dialog");
    expect(dialog.textContent).toContain("Add funds to your company's balance");
    expect(screen.getByTestId("topup-no-refund").textContent).toContain(
      "Payments are not refundable"
    );
    await waitFor(() => expect(screen.getAllByTestId("topup-pack")).toHaveLength(3));
    expect(screen.getAllByTestId("topup-pack")[0]!.textContent).toContain(
      "to your company's balance"
    );
    // Dollars, with no currency switch (rupees only when the server says the payer's billing is Indian).
    expect(screen.getAllByTestId("topup-pack")[0]!.textContent).toContain("$10");
    expect(screen.queryByTestId("subscription-currency-INR")).toBeNull();
  });

  it("once the company has a balance, the admin sees it in dollars with Add funds", async () => {
    mockAdmin({
      provisioned: true,
      scope: "org",
      orgRole: "admin",
      balanceUsd: 250,
      orgAdmins: [],
    });
    render(<SettingsBillingPage />);

    const card = await screen.findByTestId("billing-org-credits-card");
    expect(card.textContent).toContain("$250.00");
    expect(card.textContent).not.toMatch(/contact your admin/i);
    expect(screen.getByTestId("billing-org-add-funds")).toBeDefined();
  });

  it("a member of a funded company sees the balance, the admin to ask, and no Add funds", async () => {
    apiFetchImpl.mockResolvedValue({
      provisioned: true,
      scope: "org",
      orgRole: "member",
      orgAdmins: ["Joshua Soans", "Priya Rao"],
      balanceUsd: 250,
    });
    render(<SettingsBillingPage />);

    const card = await screen.findByTestId("billing-org-credits-card");
    expect(card.textContent).toContain(
      "Ask Joshua Soans or Priya Rao, your company's admins, to add funds or change your limit."
    );
    expect(screen.queryByTestId("billing-org-add-funds")).toBeNull();
  });
});

describe("SettingsBillingPage — negative balance display (E3)", () => {
  it("never renders a raw negative balance — shows $0.00 plus an honest overage note, forfeiture warning stays hidden", async () => {
    apiFetchImpl.mockResolvedValue({
      ...CREDITS_OK,
      balanceUsd: -0.1,
      bundleUsd: -0.1,
      topupUsd: 0,
    });
    render(<SettingsBillingPage />);

    await waitFor(() => expect(screen.getByTestId("billing-credits-card")).toBeDefined());
    expect(screen.getByText("$0.00")).toBeTruthy();
    expect(screen.queryByText(/-\$?0?\.?1/)).toBeNull();
    expect(screen.getByText(/\$0\.10 over/i)).toBeTruthy();
    // No forfeiture warning when the account is in overdraft.
    expect(screen.queryByText(/unused balance/i)).toBeNull();
  });
});

describe("SettingsBillingPage — pay as you go, in US dollars (decision 7 Oct)", () => {
  it("shows no plan or trial to an account without a subscription", async () => {
    apiFetchImpl.mockResolvedValue({
      ...CREDITS_OK,
      plan: "trial",
      bundleUsd: 0,
      topupUsd: 4.2,
      subscriptionStatus: null,
      subscriptionCurrentPeriodEnd: null,
      hasPurchased: true,
    });
    render(<SettingsBillingPage />);

    await waitFor(() => expect(screen.getByTestId("billing-credits-card")).toBeDefined());
    expect(screen.queryByTestId("billing-plan-card")).toBeNull();
    expect(screen.queryByText(/trial/i)).toBeNull();
    expect(screen.queryByText(/from your subscription/i)).toBeNull();
    expect(screen.getByText("$4.20 from funds you added (never expires)")).toBeTruthy();
  });

  it("a pay-as-you-go account's starting balance never says subscription (review M2)", async () => {
    apiFetchImpl.mockResolvedValue({
      ...CREDITS_OK,
      plan: "payg",
      balanceUsd: 2,
      bundleUsd: 2,
      topupUsd: 0,
      subscriptionStatus: null,
      subscriptionCurrentPeriodEnd: null,
      hasPurchased: false,
    });
    render(<SettingsBillingPage />);

    const card = await screen.findByTestId("billing-credits-card");
    expect(card.textContent).toContain("$2.00 starting balance");
    expect(document.body.textContent).not.toMatch(/subscri|plan|trial|credit/i);
  });

  it("keeps the plan card, with its cancel action, for an active subscription", async () => {
    apiFetchImpl.mockResolvedValue({ ...CREDITS_OK, hasPurchased: true });
    render(<SettingsBillingPage />);

    await waitFor(() => expect(screen.getByTestId("billing-plan-card")).toBeDefined());
    expect(screen.getByText("Purchased ✓")).toBeTruthy();
    expect(screen.getByRole("button", { name: /cancel subscription/i })).toBeTruthy();
  });

  it("shows the balance and its parts in dollars, never credits", async () => {
    apiFetchImpl.mockResolvedValue({
      ...CREDITS_OK,
      nextExpiringGrant: { credits: 25, expiresAt: "2026-11-01T00:00:00Z" },
    });
    render(<SettingsBillingPage />);

    const card = await screen.findByTestId("billing-credits-card");
    expect(card.textContent).toContain("$4.20");
    expect(card.textContent).toContain("$3.00 from your subscription");
    expect(card.textContent).toContain("$1.20 from funds you added (never expires)");
    expect(card.textContent).toContain("$2.50 expires on");
    expect(card.textContent).not.toMatch(/credit/i);
    expect(document.body.textContent).not.toMatch(/credit/i);
  });

  it("shows a zero balance as $0.00 and a balance under a cent as <$0.01", async () => {
    apiFetchImpl.mockResolvedValue({
      ...CREDITS_OK,
      balanceUsd: 0,
      bundleUsd: 0,
      topupUsd: 0,
    });
    render(<SettingsBillingPage />);
    const card = await screen.findByTestId("billing-credits-card");
    expect(card.textContent).toContain("$0.00");
    cleanup();

    apiFetchImpl.mockResolvedValue({
      ...CREDITS_OK,
      balanceUsd: 0.004,
      bundleUsd: 0,
      topupUsd: 0.004,
    });
    render(<SettingsBillingPage />);
    const small = await screen.findByTestId("billing-credits-card");
    expect(small.textContent).toContain("<$0.01");
    expect(small.textContent).not.toMatch(/^\$0\.00/);
  });
});

describe("SettingsBillingPage — org-truthful billing (PR1)", () => {
  it("renders the org branch (pool balance, no upgrade CTA/plan card) when scope is org", async () => {
    apiFetchImpl.mockResolvedValue({
      provisioned: true,
      scope: "org",
      balanceUsd: 1234.5,
      subscriptionStatus: null,
      subscriptionCurrentPeriodEnd: null,
      nextExpiringGrant: null,
    });
    render(<SettingsBillingPage />);

    await waitFor(() => expect(screen.getByTestId("billing-org-credits-card")).toBeDefined());
    expect(screen.getByText("Company balance")).toBeTruthy();
    expect(screen.getByText("$1,234.50")).toBeTruthy();
    expect(screen.getByText(/your company's admin/i)).toBeTruthy();
    expect(screen.queryByTestId("billing-org-add-funds")).toBeNull();

    // The personal-subscription furniture must not render at all.
    expect(screen.queryByTestId("billing-plan-card")).toBeNull();
    expect(screen.queryByTestId("billing-credits-card")).toBeNull();
    expect(screen.queryByRole("button", { name: /cancel subscription/i })).toBeNull();

    await waitFor(() => expect(screen.getByTestId("billing-delete-account-card")).toBeDefined());
    // The org pool balance must never be shown as this member's personal
    // forfeiture amount.
    expect(screen.queryByText(/unused balance/i)).toBeNull();
    expect(document.body.textContent).not.toMatch(/credit/i);
  });

  it("renders today's personal view unchanged when scope is absent/user", async () => {
    apiFetchImpl.mockResolvedValue(CREDITS_OK);
    render(<SettingsBillingPage />);

    await waitFor(() => expect(screen.getByTestId("billing-plan-card")).toBeDefined());
    expect(screen.getByTestId("billing-credits-card")).toBeDefined();
    expect(screen.queryByTestId("billing-org-credits-card")).toBeNull();
  });
});

describe("SettingsBillingPage — self-serve delete account (#23)", () => {
  it("keeps the delete button disabled until the confirmation text is exactly DELETE", async () => {
    apiFetchImpl.mockResolvedValue(CREDITS_OK);
    render(<SettingsBillingPage />);

    await waitFor(() => expect(screen.getByTestId("billing-delete-account-card")).toBeDefined());
    const deleteButton = screen.getByRole("button", {
      name: /delete my account/i,
    }) as HTMLButtonElement;
    const confirmInput = screen.getByLabelText(/type "DELETE" to confirm/i);

    expect(deleteButton.disabled).toBe(true);

    fireEvent.change(confirmInput, { target: { value: "delete" } });
    expect(deleteButton.disabled).toBe(true);

    fireEvent.change(confirmInput, { target: { value: "DELETE" } });
    expect(deleteButton.disabled).toBe(false);
  });

  it("surfaces the unused balance, in dollars, in the warning copy", async () => {
    apiFetchImpl.mockResolvedValue(CREDITS_OK);
    render(<SettingsBillingPage />);

    await waitFor(() => expect(screen.getByTestId("billing-delete-account-card")).toBeDefined());
    expect(screen.getByText("$4.20 of unused balance")).toBeDefined();
  });

  it("on confirmed delete: calls the delete endpoint then signs out", async () => {
    apiFetchImpl.mockResolvedValue(CREDITS_OK);
    deleteOwnAccountImpl.mockResolvedValue({ ok: true });
    render(<SettingsBillingPage />);

    await waitFor(() => expect(screen.getByTestId("billing-delete-account-card")).toBeDefined());
    fireEvent.change(screen.getByLabelText(/type "DELETE" to confirm/i), {
      target: { value: "DELETE" },
    });
    fireEvent.click(screen.getByRole("button", { name: /delete my account/i }));

    await waitFor(() => expect(deleteOwnAccountImpl).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(signOutMock).toHaveBeenCalledTimes(1));
  });

  it("on a failed delete: shows an inline error and does NOT sign out", async () => {
    apiFetchImpl.mockResolvedValue(CREDITS_OK);
    deleteOwnAccountImpl.mockRejectedValue(new Error("server exploded"));
    render(<SettingsBillingPage />);

    await waitFor(() => expect(screen.getByTestId("billing-delete-account-card")).toBeDefined());
    fireEvent.change(screen.getByLabelText(/type "DELETE" to confirm/i), {
      target: { value: "DELETE" },
    });
    fireEvent.click(screen.getByRole("button", { name: /delete my account/i }));

    await waitFor(() => expect(screen.getByText(/couldn't delete your account/i)).toBeDefined());
    expect(signOutMock).not.toHaveBeenCalled();
  });
});

// Staging smoke, 22 Oct (S3).
describe("SettingsBillingPage — an admin who pays personally, company not set up", () => {
  it("shows the personal balance that pays here, and a Your company card to set the company's balance up", async () => {
    apiFetchImpl.mockImplementation(async (path: string) => {
      if (path === "/payments/topup/packs")
        return { packs: { small: { credits: 100, amountMinor: { INR: 90000, USD: 1000 } } } };
      return {
        provisioned: true,
        scope: "user",
        balanceUsd: 38,
        bundleUsd: 0,
        topupUsd: 38,
        companyBalanceToSetUp: { orgName: "Acme" },
      };
    });
    render(<SettingsBillingPage />);

    const balance = await screen.findByTestId("billing-credits-card");
    expect(balance.textContent).toContain("$38.00");
    const company = screen.getByTestId("billing-company-setup");
    expect(company.textContent).toContain("Your company");
    expect(company.textContent).toContain("Set up your company's balance");
    fireEvent.click(screen.getByTestId("billing-company-setup-add-funds"));
    const dialog = await screen.findByTestId("topup-dialog");
    expect(dialog.textContent).toContain("Add funds to your company's balance");
  });

  it("no company card without companyBalanceToSetUp (member, or a personal workspace)", async () => {
    apiFetchImpl.mockResolvedValue({
      provisioned: true,
      scope: "user",
      balanceUsd: 38,
      topupUsd: 38,
    });
    render(<SettingsBillingPage />);
    await screen.findByTestId("billing-credits-card");
    expect(screen.queryByTestId("billing-company-setup")).toBeNull();
  });
});

// Review of #910, SF-3: a personal balance above $0 is never hidden.
describe("SettingsBillingPage — the caller's own balance in a company's scope", () => {
  it("shows it beside the company's balance, and the delete warning says it will be forfeited", async () => {
    apiFetchImpl.mockResolvedValue({
      provisioned: true,
      scope: "org",
      orgRole: "admin",
      balanceUsd: 500,
      personalBalanceUsd: 38,
    });
    render(<SettingsBillingPage />);

    const line = await screen.findByTestId("billing-personal-balance");
    expect(line.textContent).toBe(
      "Your personal balance: $38.00 — used in your personal workspaces."
    );
    const danger = screen.getByTestId("billing-delete-account-card");
    expect(danger.textContent).toContain("$38.00 of unused balance");
    expect(danger.textContent).not.toContain("$500.00");
  });

  // 11 Nov: a solo analyst paying from a pool made before the fix has one balance to think about, not two, and no
  // "personal workspaces" to use another in. The delete warning still counts their own money.
  it("a solo analyst (orgIsCompany false): no second-balance line, the forfeiture note still counts it", async () => {
    apiFetchImpl.mockResolvedValue({
      provisioned: true,
      scope: "org",
      orgRole: "admin",
      orgIsCompany: false,
      balanceUsd: 10,
      personalBalanceUsd: 0.3,
    });
    render(<SettingsBillingPage />);
    const card = await screen.findByTestId("billing-org-credits-card");
    expect(screen.queryByTestId("billing-personal-balance")).toBeNull();
    // One balance, in plain words: no company label, no "everyone's research".
    expect(card.textContent).not.toMatch(/company/i);
    expect(card.textContent).not.toMatch(/everyone/i);
    expect(screen.getByTestId("billing-delete-account-card").textContent).toContain(
      "$0.30 of unused balance"
    );
  });

  it("no line and no forfeiture note when the caller has no personal balance", async () => {
    apiFetchImpl.mockResolvedValue({
      provisioned: true,
      scope: "org",
      orgRole: "admin",
      balanceUsd: 500,
      personalBalance: null,
    });
    render(<SettingsBillingPage />);
    await screen.findByTestId("billing-org-credits-card");
    expect(screen.queryByTestId("billing-personal-balance")).toBeNull();
    expect(screen.getByTestId("billing-delete-account-card").textContent).not.toMatch(
      /unused balance/
    );
  });
});

// Money M3: Billing in dollars, "not charged", and Recent charges.
describe("SettingsBillingPage — money M3", () => {
  const RUPEE_PACKS = {
    packs: {
      small: { credits: 100, amountMinor: { INR: 90000, USD: 1000 } },
      medium: { credits: 250, amountMinor: { INR: 225000, USD: 2500 } },
      large: { credits: 500, amountMinor: { INR: 450000, USD: 5000 } },
    },
    currency: "INR",
  };
  const serve = (credits: Record<string, unknown>) =>
    apiFetchImpl.mockImplementation(async (path: string) =>
      path === "/payments/topup/packs" ? RUPEE_PACKS : credits
    );

  it("an account never charged (the admin): its balance reads not charged, and no company card", async () => {
    serve({
      provisioned: true,
      scope: "user",
      balanceUsd: 38,
      bundleUsd: 0,
      topupUsd: 38,
      charged: false,
      companyBalanceToSetUp: { orgName: "Acme" },
    });
    render(<SettingsBillingPage />);
    const card = await screen.findByTestId("billing-credits-card");
    expect(screen.getByTestId("billing-balance").textContent).toBe("$38.00 · not charged");
    expect(card.textContent).toContain("Your own work with Moe is not charged.");
    expect(screen.queryByTestId("billing-company-setup")).toBeNull();
  });

  it("a charged account reads its balance alone", async () => {
    serve({ provisioned: true, scope: "user", balanceUsd: 1.88, topupUsd: 1.88, charged: true });
    render(<SettingsBillingPage />);
    await screen.findByTestId("billing-credits-card");
    expect(screen.getByTestId("billing-balance").textContent).toBe("$1.88");
    expect(document.body.textContent).not.toMatch(/not charged/);
  });

  it("Recent charges: every row at its own amount, labelled; a 3¢ answer the ledger carried reads 3¢", async () => {
    serve({
      provisioned: true,
      scope: "user",
      balanceUsd: 11.6,
      topupUsd: 11.6,
      recent: [
        { at: "2026-11-06T10:05:00Z", what: "answer", usd: -0.03, title: null, by: null },
        { at: "2026-11-06T10:04:00Z", what: "suggestions", usd: -0.01, title: null, by: null },
        { at: "2026-11-06T10:03:00Z", what: "summaries", usd: -0.02, title: null, by: null },
        {
          at: "2026-11-06T10:02:00Z",
          what: "file",
          usd: -0.19,
          title: "Market map — slides",
          by: "Gina",
        },
        { at: "2026-11-06T10:01:00Z", what: "topup", usd: 10, title: null, by: null },
      ],
    });
    render(<SettingsBillingPage />);
    const rows = await screen.findAllByTestId("billing-recent-row");
    const text = rows.map((r) => r.textContent ?? "");
    expect(text[0]).toMatch(/Answer3¢$/);
    expect(text[1]).toMatch(/Suggested next questions1¢$/);
    expect(text[2]).toMatch(/Canvas summaries2¢$/);
    expect(text[3]).toMatch(/File: Market map — slides · Gina19¢$/);
    expect(text[4]).toMatch(/Funds added\+\$10\.00$/);
  });

  it("no ₹ and no credits anywhere on Billing or Add funds, for every kind of account", async () => {
    const accounts: Record<string, unknown>[] = [
      { provisioned: true, scope: "user", balanceUsd: 4.2, bundleUsd: 2, topupUsd: 2.2 },
      { provisioned: true, scope: "user", balanceUsd: 38, topupUsd: 38, charged: false },
      { provisioned: true, scope: "org", orgRole: "admin", balanceUsd: 250, orgAdmins: [] },
      { provisioned: true, scope: "org", orgRole: "member", balanceUsd: 250, orgAdmins: ["Ann"] },
      { provisioned: false, scope: "org", orgRole: "admin", orgAdmins: [] },
    ];
    for (const account of accounts) {
      serve(account);
      const { unmount } = render(<SettingsBillingPage />);
      await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
      const add =
        screen.queryByTestId("billing-org-add-funds") ??
        screen.queryByTestId("billing-org-setup-add-funds");
      if (add) {
        fireEvent.click(add);
        await waitFor(() => expect(screen.getAllByTestId("topup-pack")).toHaveLength(3));
        expect(screen.getByTestId("topup-inr-checkout")).toBeTruthy();
      }
      expect(document.body.textContent).not.toMatch(/₹|credit/i);
      unmount();
    }
  });
});
