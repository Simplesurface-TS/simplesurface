// @vitest-environment jsdom

/**
 * Org Console page (PR2) coverage:
 *   - Overview renders the four figures (pool balance, spend this
 *     month, seats in use, storage placeholder pending PR3).
 *   - Members (admin) sorts and filters; the cap editor round-trips
 *     (edit -> save -> clear back to "No limit").
 *   - Members (plain member) sees only their own figures, never a
 *     roster.
 *   - The console is absent (redirects to /dashboard) for a personal
 *     org / no-org caller — GET /org/summary 404s.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const { replaceMock, pushMock, openOrgProfileMock } = vi.hoisted(() => ({
  replaceMock: vi.fn(),
  pushMock: vi.fn(),
  openOrgProfileMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: replaceMock, push: pushMock, back: vi.fn() }),
}));

const authState = vi.hoisted(() => ({
  current: { isLoaded: true, isSignedIn: true, sessionId: "sess_1" } as {
    isLoaded: boolean;
    isSignedIn: boolean;
    sessionId: string | null;
  },
}));
vi.mock("@clerk/nextjs", () => ({
  useClerk: () => ({ openOrganizationProfile: openOrgProfileMock }),
  useAuth: () => authState.current,
}));

const {
  fetchOrgSummaryMock,
  fetchOrgMembersMock,
  fetchOrgMeMock,
  fetchOrgUsageMock,
  setOrgMemberCapMock,
} = vi.hoisted(() => ({
  fetchOrgSummaryMock: vi.fn(),
  fetchOrgMembersMock: vi.fn(),
  fetchOrgMeMock: vi.fn(),
  fetchOrgUsageMock: vi.fn(),
  setOrgMemberCapMock: vi.fn(),
}));

vi.mock("@/lib/org-api", () => ({
  fetchOrgSummary: () => fetchOrgSummaryMock(),
  fetchOrgMembers: (opts: unknown) => fetchOrgMembersMock(opts),
  fetchOrgMe: () => fetchOrgMeMock(),
  fetchOrgUsage: (days: number) => fetchOrgUsageMock(days),
  setOrgMemberCap: (userId: string, cap: number | null) => setOrgMemberCapMock(userId, cap),
}));

vi.mock("@/lib/payments-api", () => ({
  fetchTopupPacks: async () => ({
    packs: { small: { credits: 100, amountMinor: { INR: 90000, USD: 1000 } } },
  }),
  createTopupOrder: vi.fn(),
  confirmTopup: vi.fn(),
}));

import OrganizationPage from "../page";

const ADMIN_SUMMARY = {
  role: "admin" as const,
  orgName: "Acme Audits",
  plan: "org",
  poolBalance: 42000,
  monthToDateSpend: 1234,
  seatsUsed: 12,
  storageUsedBytes: null,
  spendSeries: [
    { date: "2026-07-01", credits: 100 },
    { date: "2026-07-02", credits: 50 },
  ],
};

const MEMBER_SUMMARY = { ...ADMIN_SUMMARY, role: "member" as const };

const MEMBERS = [
  {
    userId: "u-1",
    name: "Ada Admin",
    email: "ada@acme.test",
    role: "admin",
    creditsUsedThisMonth: 300,
    monthlyCap: null,
  },
  {
    userId: "u-2",
    name: "Bo Member",
    email: "bo@acme.test",
    role: "member",
    creditsUsedThisMonth: 50,
    monthlyCap: 200,
  },
];

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  authState.current = { isLoaded: true, isSignedIn: true, sessionId: "sess_1" };
});

describe("OrganizationPage — Overview", () => {
  it("renders the four Overview figures", async () => {
    fetchOrgSummaryMock.mockResolvedValue(ADMIN_SUMMARY);
    render(<OrganizationPage />);

    await waitFor(() => expect(screen.getByText("Acme Audits")).toBeDefined());
    expect(screen.getByText("Company balance")).toBeTruthy();
    expect(screen.getByText("$4,200.00")).toBeTruthy();
    expect(screen.getByText("Spend this month")).toBeTruthy();
    expect(screen.getByText("$123.40")).toBeTruthy();
    expect(screen.getByText("Seats in use")).toBeTruthy();
    expect(screen.getByText("12")).toBeTruthy();
    expect(screen.getByText("Storage used")).toBeTruthy();
  });

  it("redirects to /dashboard when GET /org/summary 404s (personal org / no org)", async () => {
    fetchOrgSummaryMock.mockRejectedValue(
      Object.assign(new Error("no_organization"), { status: 404 })
    );
    const { container } = render(<OrganizationPage />);

    await waitFor(() => expect(replaceMock).toHaveBeenCalledWith("/dashboard"));
    expect(container.textContent).toBe("");
  });
});

describe("OrganizationPage — Members (admin)", () => {
  it("sorts and filters the roster", async () => {
    fetchOrgSummaryMock.mockResolvedValue(ADMIN_SUMMARY);
    fetchOrgMembersMock.mockResolvedValue({ members: MEMBERS });
    render(<OrganizationPage />);

    await waitFor(() => expect(screen.getByTestId("organization-tab-members")).toBeDefined());
    fireEvent.click(screen.getByTestId("organization-tab-members"));

    await waitFor(() => expect(screen.getByTestId("org-members-table")).toBeDefined());
    expect(screen.getByText("Ada Admin")).toBeTruthy();
    expect(screen.getByText("Bo Member")).toBeTruthy();
    // No cap (null) reads "No limit", not 0.
    expect(screen.getByText("No limit")).toBeTruthy();
    expect(screen.getByText("$20.00")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Search members"), { target: { value: "bo@" } });
    await waitFor(() =>
      expect(fetchOrgMembersMock).toHaveBeenLastCalledWith(expect.objectContaining({ q: "bo@" }))
    );
  });

  it("the cap editor round-trips: edit -> save -> clear back to No limit", async () => {
    fetchOrgSummaryMock.mockResolvedValue(ADMIN_SUMMARY);
    fetchOrgMembersMock.mockResolvedValue({ members: MEMBERS });
    setOrgMemberCapMock.mockResolvedValue({ userId: "u-1", monthlyCap: 400 });
    render(<OrganizationPage />);

    fireEvent.click(await screen.findByTestId("organization-tab-members"));
    await screen.findByTestId("org-members-table");

    // Ada Admin's row starts "No limit" — edit it to $40 (400 credits on the wire, unchanged).
    const adaRow = screen.getByText("Ada Admin").closest("tr")!;
    fireEvent.click(within(adaRow).getByRole("button", { name: "Edit" }));
    const capInput = within(adaRow).getByLabelText("Monthly cap for Ada Admin, in US dollars");
    fireEvent.change(capInput, { target: { value: "40" } });

    fetchOrgMembersMock.mockResolvedValue({
      members: [{ ...MEMBERS[0], monthlyCap: 400 }, MEMBERS[1]],
    });
    fireEvent.click(within(adaRow).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(setOrgMemberCapMock).toHaveBeenCalledWith("u-1", 400));

    // Now clear it back to pooled.
    setOrgMemberCapMock.mockResolvedValue({ userId: "u-1", monthlyCap: null });
    fetchOrgMembersMock.mockResolvedValue({ members: MEMBERS });
    const adaRowAfter = (await screen.findByText("Ada Admin")).closest("tr")!;
    fireEvent.click(within(adaRowAfter).getByRole("button", { name: "Edit" }));
    fireEvent.click(within(adaRowAfter).getByRole("button", { name: "Clear" }));

    await waitFor(() => expect(setOrgMemberCapMock).toHaveBeenCalledWith("u-1", null));
  });
});

describe("OrganizationPage — Members (plain member)", () => {
  it("shows only the caller's own figures, never a roster", async () => {
    fetchOrgSummaryMock.mockResolvedValue(MEMBER_SUMMARY);
    fetchOrgMeMock.mockResolvedValue({
      poolBalance: 42000,
      monthlyCap: null,
      creditsUsedThisMonth: 75,
    });
    render(<OrganizationPage />);

    fireEvent.click(await screen.findByTestId("organization-tab-members"));

    await waitFor(() => expect(fetchOrgMeMock).toHaveBeenCalled());
    expect(fetchOrgMembersMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId("org-members-table")).toBeNull();
    expect(screen.getByText(/only admins can see other members/i)).toBeTruthy();
  });

  it("shows the caller's own figures in dollars, never credits", async () => {
    fetchOrgSummaryMock.mockResolvedValue(MEMBER_SUMMARY);
    fetchOrgMeMock.mockResolvedValue({
      poolBalance: 42000,
      monthlyCap: 500,
      creditsUsedThisMonth: 75,
    });
    render(<OrganizationPage />);

    fireEvent.click(await screen.findByTestId("organization-tab-members"));
    await waitFor(() => expect(screen.getByText("$7.50")).toBeTruthy());
    expect(screen.getByText("$4,200.00")).toBeTruthy();
    expect(screen.getByText("$50.00")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/credit/i);
  });
});

describe("OrganizationPage — dollars, never credits (decision 7 Oct)", () => {
  it("names the pool a shared balance and shows a negative pool as $0.00", async () => {
    fetchOrgSummaryMock.mockResolvedValue({ ...ADMIN_SUMMARY, poolBalance: -30 });
    render(<OrganizationPage />);

    await waitFor(() => expect(screen.getByText("Acme Audits")).toBeDefined());
    expect(screen.getByText("Your company's shared balance and members.")).toBeTruthy();
    expect(screen.getByText("$0.00")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/credit/i);
  });

  it("opens an existing cap in dollars and saves dollars as the same credits", async () => {
    fetchOrgSummaryMock.mockResolvedValue(ADMIN_SUMMARY);
    fetchOrgMembersMock.mockResolvedValue({ members: MEMBERS });
    setOrgMemberCapMock.mockResolvedValue({ userId: "u-2", monthlyCap: 125 });
    render(<OrganizationPage />);

    fireEvent.click(await screen.findByTestId("organization-tab-members"));
    const table = await screen.findByTestId("org-members-table");
    expect(within(table).getByText("$30.00")).toBeTruthy(); // Ada used 300 credits
    const boRow = screen.getByText("Bo Member").closest("tr")!;
    fireEvent.click(within(boRow).getByRole("button", { name: "Edit" }));
    const input = within(boRow).getByLabelText(
      "Monthly cap for Bo Member, in US dollars"
    ) as HTMLInputElement;
    expect(input.value).toBe("20.00");
    fireEvent.change(input, { target: { value: "12.5" } });
    fireEvent.click(within(boRow).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(setOrgMemberCapMock).toHaveBeenCalledWith("u-2", 125));
  });

  it("refuses a negative cap without saving", async () => {
    fetchOrgSummaryMock.mockResolvedValue(ADMIN_SUMMARY);
    fetchOrgMembersMock.mockResolvedValue({ members: MEMBERS });
    render(<OrganizationPage />);

    fireEvent.click(await screen.findByTestId("organization-tab-members"));
    await screen.findByTestId("org-members-table");
    const boRow = screen.getByText("Bo Member").closest("tr")!;
    fireEvent.click(within(boRow).getByRole("button", { name: "Edit" }));
    fireEvent.change(within(boRow).getByLabelText("Monthly cap for Bo Member, in US dollars"), {
      target: { value: "-5" },
    });
    fireEvent.click(within(boRow).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByText(/\$0 or more/)).toBeTruthy());
    expect(setOrgMemberCapMock).not.toHaveBeenCalled();
  });
});

describe("OrganizationPage — the company's balance (launch A-N5)", () => {
  it("an admin whose company has no balance yet gets the set-up step, which opens Add funds for the company", async () => {
    fetchOrgSummaryMock.mockResolvedValue({ ...ADMIN_SUMMARY, poolBalance: 0, poolSetUp: false });
    render(<OrganizationPage />);

    const setup = await screen.findByTestId("organization-setup");
    expect(setup.textContent).toContain("Set up your company's balance");
    expect(document.body.textContent).not.toMatch(/contact your admin/i);
    fireEvent.click(screen.getByTestId("organization-add-funds-button"));
    const dialog = await screen.findByTestId("topup-dialog");
    expect(dialog.textContent).toContain("Add funds to your company's balance");
    expect(screen.getByTestId("topup-no-refund")).toBeDefined();
  });

  it("an admin of a funded company can add funds", async () => {
    fetchOrgSummaryMock.mockResolvedValue({ ...ADMIN_SUMMARY, poolSetUp: true });
    render(<OrganizationPage />);
    await screen.findByTestId("organization-add-funds");
    expect(screen.getByTestId("organization-add-funds-button").textContent).toBe("Add funds");
  });

  it("a member is told which admin to ask, with no Add funds", async () => {
    fetchOrgSummaryMock.mockResolvedValue({
      ...MEMBER_SUMMARY,
      poolBalance: 0,
      poolSetUp: false,
      admins: ["Joshua Soans"],
    });
    render(<OrganizationPage />);
    const line = await screen.findByTestId("organization-ask-admin");
    expect(line.textContent).toContain("Ask Joshua Soans, your company's admin, to set it up.");
    expect(screen.queryByTestId("organization-add-funds-button")).toBeNull();
  });
});

describe("OrganizationPage — heading (local walk, 21 Oct)", () => {
  it("never shows a raw Clerk org id; falls back to 'Your company'", async () => {
    fetchOrgSummaryMock.mockResolvedValue({
      ...ADMIN_SUMMARY,
      orgName: "org_2abcdefghijklmnopqrstuvwxyz",
    });
    render(<OrganizationPage />);
    expect(await screen.findByRole("heading", { level: 1, name: "Your company" })).toBeDefined();
    expect(document.body.textContent).not.toContain("org_2abc");
    cleanup();

    fetchOrgSummaryMock.mockResolvedValue({ ...ADMIN_SUMMARY, orgName: "" });
    render(<OrganizationPage />);
    await screen.findByTestId("organization-tabs");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Your company");
  });
});

describe("OrganizationPage — wording and the unset balance (local walk, 22 Oct)", () => {
  it("before the company's balance is set up, the set-up step replaces the $0.00 balance tile", async () => {
    fetchOrgSummaryMock.mockResolvedValue({ ...ADMIN_SUMMARY, poolBalance: 0, poolSetUp: false });
    render(<OrganizationPage />);
    await screen.findByTestId("organization-setup");
    expect(screen.queryByTestId("organization-balance-tile")).toBeNull();
    expect(screen.queryByText("$0.00")).toBeNull();
  });

  it("once set up, the tile reads Company balance; no screen says Pool", async () => {
    fetchOrgSummaryMock.mockResolvedValue({ ...ADMIN_SUMMARY, poolSetUp: true });
    fetchOrgMembersMock.mockResolvedValue({ members: MEMBERS });
    render(<OrganizationPage />);
    const tile = await screen.findByTestId("organization-balance-tile");
    expect(tile.textContent).toContain("Company balance");
    expect(document.body.textContent).not.toMatch(/\bpool/i);
    fireEvent.click(screen.getByTestId("organization-tab-members"));
    await screen.findByTestId("org-members-table");
    expect(document.body.textContent).not.toMatch(/\bpool/i);
  });
});

describe("OrganizationPage — recovers by itself once sign-in arrives (staging smoke, 22 Oct)", () => {
  it("slow Clerk: asks nothing until Clerk has a session, then loads", async () => {
    authState.current = { isLoaded: false, isSignedIn: false, sessionId: null };
    fetchOrgSummaryMock.mockResolvedValue(ADMIN_SUMMARY);
    const { rerender } = render(<OrganizationPage />);
    expect(fetchOrgSummaryMock).not.toHaveBeenCalled();
    expect(screen.getByText("Loading…")).toBeTruthy();

    authState.current = { isLoaded: true, isSignedIn: true, sessionId: "sess_1" };
    rerender(<OrganizationPage />);
    await screen.findByText("Acme Audits");
    expect(screen.queryByText(/Couldn't load this page/)).toBeNull();
  });

  it("a 401 while the session settles is not the end: a new session loads the page without Retry", async () => {
    fetchOrgSummaryMock
      .mockRejectedValueOnce(Object.assign(new Error("unauthorized"), { status: 401 }))
      .mockResolvedValue(ADMIN_SUMMARY);
    const { rerender } = render(<OrganizationPage />);
    await screen.findByText(/Couldn't load this page/);

    authState.current = { isLoaded: true, isSignedIn: true, sessionId: "sess_2" };
    rerender(<OrganizationPage />);
    await screen.findByText("Acme Audits");
    expect(screen.queryByText(/Couldn't load this page/)).toBeNull();
  });
});

describe("OrganizationPage — only the latest summary counts (review of #910, N3)", () => {
  it("an older answer that lands last never replaces the newer one", async () => {
    let answerFirst: (v: unknown) => void = () => {};
    fetchOrgSummaryMock
      .mockReturnValueOnce(new Promise((r) => (answerFirst = r)))
      .mockResolvedValueOnce({ ...ADMIN_SUMMARY, orgName: "New Name" });
    const { rerender } = render(<OrganizationPage />);
    authState.current = { isLoaded: true, isSignedIn: true, sessionId: "sess_2" };
    rerender(<OrganizationPage />);
    await screen.findByText("New Name");
    answerFirst({ ...ADMIN_SUMMARY, orgName: "Old Name" });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByText("New Name")).toBeTruthy();
    expect(screen.queryByText("Old Name")).toBeNull();
  });
});
