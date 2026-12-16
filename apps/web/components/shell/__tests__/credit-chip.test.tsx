// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";

import { CreditChip } from "../credit-chip";
import { broadcastCreditsRefresh } from "@/lib/credits-events";
import { resetCameBackForTests } from "@/lib/use-came-back";
import { BALANCE_RETRY_MS } from "@/lib/use-credit-balance";

const apiFetchMock = vi.fn();
vi.mock("@/lib/api", () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true }),
}));

afterEach(() => {
  cleanup();
  apiFetchMock.mockReset();
  vi.restoreAllMocks();
  resetCameBackForTests();
});

describe("<CreditChip>: the balance moves with the charge (walk 11 Nov: a whole answer behind)", () => {
  it("shows the balance a settled charge states at once, before its own read answers", async () => {
    apiFetchMock.mockResolvedValueOnce({ provisioned: true, balanceUsd: 2.13 });
    render(<CreditChip />);
    await waitFor(() => screen.getByText("$2.13"));
    // The read that follows the charge is slow (a server starting): the chip does not wait for it.
    apiFetchMock.mockReturnValueOnce(new Promise(() => {}));
    act(() => broadcastCreditsRefresh({ balanceUsd: 1.58 }));
    await waitFor(() => screen.getByText("$1.58"));
  });

  it("keeps the newest read: an older answer landing late never puts an older balance back", async () => {
    let answerFirst: (v: unknown) => void = () => {};
    apiFetchMock.mockResolvedValueOnce({ provisioned: true, balanceUsd: 2.13 });
    render(<CreditChip />);
    await waitFor(() => screen.getByText("$2.13"));
    apiFetchMock.mockReturnValueOnce(new Promise((r) => (answerFirst = r)));
    apiFetchMock.mockResolvedValueOnce({ provisioned: true, balanceUsd: 1.58 });
    act(() => broadcastCreditsRefresh());
    act(() => broadcastCreditsRefresh());
    await waitFor(() => screen.getByText("$1.58"));
    await act(async () => answerFirst({ provisioned: true, balanceUsd: 2.13 }));
    expect(screen.getByText("$1.58")).toBeTruthy();
    expect(screen.queryByText("$2.13")).toBeNull();
  });

  it("a read that fails is tried once more", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      apiFetchMock.mockRejectedValueOnce(new Error("503"));
      apiFetchMock.mockResolvedValueOnce({ provisioned: true, balanceUsd: 1.58 });
      render(<CreditChip />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(BALANCE_RETRY_MS + 10);
      });
      await waitFor(() => screen.getByText("$1.58"));
      expect(apiFetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("<CreditChip>", () => {
  // Money M2: the balance is the API's dollars, net of the part of a charge the ledger carries. Four answers of 2, 2,
  // 4 and 4¢ from $2.00 read $1.88, not the $1.90 the 19 whole credits would say.
  it("money M2: shows the balance in dollars as the API states it, never whole credits times 10¢", async () => {
    apiFetchMock.mockResolvedValue({ provisioned: true, balance: 19, balanceUsd: 1.88 });
    render(<CreditChip />);
    await waitFor(() => screen.getByText("$1.88"));
    expect(screen.getByLabelText("Your balance").title).toBe("$1.88 left");
  });

  it("money M2: re-reads when the tab comes back after a while away, at most once a minute", async () => {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    apiFetchMock.mockResolvedValue({ provisioned: true, balanceUsd: 2 });
    render(<CreditChip />);
    await waitFor(() => screen.getByText("$2.00"));
    expect(apiFetchMock).toHaveBeenCalledTimes(1);

    // Away 45 s, then back: a colleague's charge on the shared balance shows without a reload.
    apiFetchMock.mockResolvedValue({ provisioned: true, balanceUsd: 1.87 });
    window.dispatchEvent(new Event("blur"));
    now += 45_000;
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => screen.getByText("$1.87"));
    expect(apiFetchMock).toHaveBeenCalledTimes(2);

    // Away again, back 40 s later: under a minute since the last re-read, so nothing is read.
    window.dispatchEvent(new Event("blur"));
    now += 40_000;
    window.dispatchEvent(new Event("focus"));
    expect(apiFetchMock).toHaveBeenCalledTimes(2);
  });

  it("shows the balance in dollars, never credits or a trial", async () => {
    apiFetchMock.mockResolvedValue({
      provisioned: true,
      balanceUsd: 38,
      plan: "trial",
      trialEndsAt: new Date(Date.now() + 12 * 86_400_000).toISOString(),
    });

    render(<CreditChip />);

    await waitFor(() => screen.getByText("$38.00"));
    expect(screen.getByText("left")).toBeTruthy();
    const chip = screen.getByLabelText("Your balance");
    expect(chip.textContent).not.toMatch(/credit|trial|\d+d/i);
    expect(chip.title).toBe("$38.00 left");
  });

  // Staging smoke, 22 Oct (S3): the chip shows the same balance as Billing's main one, the balance that pays here,
  // even when the caller also has a company to set up.
  it("an admin paying personally with a company to set up: the chip shows the personal balance Billing shows", async () => {
    apiFetchMock.mockResolvedValue({
      provisioned: true,
      scope: "user",
      balanceUsd: 38,
      companyBalanceToSetUp: { orgName: "Acme" },
    });
    render(<CreditChip />);
    await waitFor(() => screen.getByText("$38.00"));
    expect(screen.getByLabelText("Your balance").title).toBe("$38.00 left");
  });

  it("renders nothing when the account isn't provisioned yet", async () => {
    apiFetchMock.mockResolvedValue({ provisioned: false, prices: {}, recent: [] });

    const { container } = render(<CreditChip />);

    await waitFor(() => expect(apiFetchMock).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("stays silent on fetch error (no sidebar noise)", async () => {
    apiFetchMock.mockRejectedValue(new Error("boom"));

    const { container } = render(<CreditChip />);

    await waitFor(() => expect(apiFetchMock).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("E3: never renders a raw negative balance — shows $0.00 plus an honest overage note", async () => {
    apiFetchMock.mockResolvedValue({ provisioned: true, balanceUsd: -0.1, plan: "individual" });

    render(<CreditChip />);

    await waitFor(() => screen.getByLabelText("Your balance"));
    expect(screen.getByText("$0.00")).toBeTruthy();
    expect(screen.getByText("($0.10 over)")).toBeTruthy();
    expect(screen.getByLabelText("Your balance").title).toContain("$0.10 over");
  });

  it("ignores legacy cost-meter payloads", async () => {
    apiFetchMock.mockResolvedValue({
      provisioned: true,
      balanceUsd: 4.2,
      costMeter: { balanceInr: 150, allowanceInr: 150, balanceUsd: 1.666667 },
    });

    render(<CreditChip />);

    await waitFor(() => screen.getByText("$4.20"));
    expect(screen.queryByLabelText("Your budget")).toBeNull();
  });

  it("#27: re-fetches on a CROSS-TAB refresh broadcast, not just a same-tab one", async () => {
    apiFetchMock.mockResolvedValue({ provisioned: true, balanceUsd: 1 });

    render(<CreditChip />);
    await waitFor(() => screen.getByText("$1.00"));
    expect(apiFetchMock).toHaveBeenCalledTimes(1);

    apiFetchMock.mockResolvedValue({ provisioned: true, balanceUsd: 1.7 });
    // Simulate another tab calling broadcastCreditsRefresh(): that writes to
    // localStorage, which fires a real `storage` event in every OTHER tab.
    // jsdom doesn't auto-fire `storage` for same-window localStorage writes
    // (correctly — browsers don't either), so the cross-tab case is
    // exercised by dispatching the StorageEvent directly, exactly as this
    // tab's own listener would receive it from a sibling tab.
    window.dispatchEvent(
      new StorageEvent("storage", { key: "ss:credits-refresh-ping", newValue: String(Date.now()) })
    );

    await waitFor(() => screen.getByText("$1.70"));
    expect(apiFetchMock).toHaveBeenCalledTimes(2);
  });

  it("org-truthful-billing: labels the balance as the company's when scope is org", async () => {
    apiFetchMock.mockResolvedValue({ provisioned: true, scope: "org", balanceUsd: 500 });

    render(<CreditChip />);

    await waitFor(() => screen.getByText("$500.00"));
    expect(screen.getByText("left (company)")).toBeTruthy();
    expect(screen.getByLabelText("Your company's balance")).toBeTruthy();
  });

  it("org-truthful-billing: reports the resolved scope to onScopeChange", async () => {
    apiFetchMock.mockResolvedValue({ provisioned: true, scope: "org", balanceUsd: 500 });
    const onScopeChange = vi.fn();

    render(<CreditChip onScopeChange={onScopeChange} />);

    await waitFor(() => expect(onScopeChange).toHaveBeenCalledWith("org"));
  });

  it("still re-fetches on the same-tab broadcast path (unchanged behavior)", async () => {
    apiFetchMock.mockResolvedValue({ provisioned: true, balanceUsd: 0.5 });
    render(<CreditChip />);
    await waitFor(() => screen.getByText("$0.50"));

    apiFetchMock.mockResolvedValue({ provisioned: true, balanceUsd: 0.9 });
    broadcastCreditsRefresh();

    await waitFor(() => screen.getByText("$0.90"));
  });
});
