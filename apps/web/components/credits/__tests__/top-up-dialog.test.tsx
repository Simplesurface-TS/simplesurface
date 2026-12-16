// @vitest-environment jsdom

/**
 * TopUpDialog — pay as you go (decision 7 Oct).
 *
 * The dialog lists the top-up packs and says, in dollars, what each adds to the balance. No subscription plans, never
 * credits. No currency switch (Joshua, 23 Oct): prices are in dollars, and in rupees only when the server says the
 * payer's billing is Indian (the packs response's `currency`).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const startSubscriptionMock = vi.fn();
const fetchSubscriptionInfoMock = vi.fn();
const fetchTopupPacksMock = vi.fn();
const createTopupOrderMock = vi.fn();
const confirmTopupMock = vi.fn();
const checkDeclinedPaymentMock = vi.fn();

vi.mock("@/lib/payments-api", () => ({
  fetchTopupPacks: (...a: unknown[]) => fetchTopupPacksMock(...a),
  fetchSubscriptionInfo: (...a: unknown[]) => fetchSubscriptionInfoMock(...a),
  createTopupOrder: (...a: unknown[]) => createTopupOrderMock(...a),
  confirmTopup: (...a: unknown[]) => confirmTopupMock(...a),
  checkDeclinedPayment: (...a: unknown[]) => checkDeclinedPaymentMock(...a),
  startSubscription: (...a: unknown[]) => startSubscriptionMock(...a),
}));

const PACKS = {
  small: { credits: 150, amountMinor: { INR: 83000, USD: 1000 } },
  medium: { credits: 400, amountMinor: { INR: 207500, USD: 2500 } },
  large: { credits: 900, amountMinor: { INR: 415000, USD: 5050 } },
};

const toastMock = vi.fn();
// Partial mock: only `toast` is stubbed; Button has to come through.
vi.mock("@simplesurface/ui", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  toast: (...a: unknown[]) => toastMock(...a),
}));

const openRazorpayCheckoutMock = vi.fn();
const checkout = vi.hoisted(() => ({
  /** RazorPay's payment.failed, as lib/razorpay-checkout reports it. */
  CheckoutFailedError: class extends Error {
    paymentId: string | null;
    constructor(description: string, paymentId: string | null) {
      super(description);
      this.paymentId = paymentId;
    }
  },
}));
vi.mock("@/lib/razorpay-checkout", () => ({
  CheckoutDismissedError: class extends Error {},
  CheckoutFailedError: checkout.CheckoutFailedError,
  openRazorpayCheckout: (...a: unknown[]) => openRazorpayCheckoutMock(...a),
}));

import { INR_AFTER_DECLINE_LINE, TOPUP_NO_REFUND_LINE, TopUpButton } from "../top-up-dialog";
import { MONEY_LINES_DEFAULT } from "@simplesurface/shared";

beforeEach(() => {
  for (const m of [
    startSubscriptionMock,
    fetchSubscriptionInfoMock,
    fetchTopupPacksMock,
    createTopupOrderMock,
    confirmTopupMock,
    checkDeclinedPaymentMock,
    openRazorpayCheckoutMock,
    toastMock,
  ])
    m.mockReset();
  fetchTopupPacksMock.mockResolvedValue({ packs: PACKS });
  fetchSubscriptionInfoMock.mockResolvedValue({ configured: true, tiers: [] });
});

afterEach(() => cleanup());

async function openDialog() {
  const user = userEvent.setup();
  render(<TopUpButton />);
  await user.click(screen.getByTestId("topup-open"));
  await screen.findByTestId("topup-dialog");
  await screen.findAllByTestId("topup-pack");
  return user;
}

describe("TopUpDialog", () => {
  it("speaks in dollars: Add funds, and what each pack adds to the balance (never credits)", async () => {
    await openDialog();
    expect(screen.getByRole("heading", { name: "Add funds" })).toBeTruthy();
    expect(screen.getByText(/Your balance never expires/i)).toBeTruthy();
    expect(screen.getByText("Adds $15.00 to your balance")).toBeTruthy();
    expect(screen.getByText("Adds $40.00 to your balance")).toBeTruthy();
    expect(screen.getByText("Adds $90.00 to your balance")).toBeTruthy();
    const text = screen.getByTestId("topup-dialog").textContent ?? "";
    expect(text).not.toMatch(/credit/i);
    expect(text).not.toMatch(/budget|trial|top.?up/i);
  });

  it("spells the payment company one way, Razorpay, as it does in the rupee line (walk 11 Nov)", async () => {
    await openDialog();
    const text = screen.getByTestId("topup-dialog").textContent ?? "";
    expect(text).toContain("Razorpay");
    expect(text).not.toContain("RazorPay");
    expect(MONEY_LINES_DEFAULT.inr_checkout).not.toContain("RazorPay");
  });

  it("prices every pack in US dollars, with no rupee line", async () => {
    await openDialog();
    expect(screen.queryByTestId("topup-inr-checkout")).toBeNull();
    const packs = screen.getAllByTestId("topup-pack");
    expect(packs[0]!.textContent).toContain("$10");
    expect(packs[1]!.textContent).toContain("$25");
    expect(packs[2]!.textContent).toContain("$50.50");
  });

  it("says payments are not refundable before any pack can be bought, with a link to the Terms", async () => {
    await openDialog();
    const line = screen.getByTestId("topup-no-refund");
    expect(line.textContent).toContain(TOPUP_NO_REFUND_LINE);
    expect(line.querySelector("a")?.getAttribute("href")).toBe("/legal/terms");
    // Shown above the packs, i.e. before the buyer clicks one.
    const firstPack = screen.getAllByTestId("topup-pack")[0]!;
    expect(line.compareDocumentPosition(firstPack) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(openRazorpayCheckoutMock).not.toHaveBeenCalled();
  });

  it("shows no subscription plans and no currency switch: dollars only", async () => {
    await openDialog();
    const text = screen.getByTestId("topup-dialog").textContent ?? "";
    expect(text).not.toMatch(/plan|\/mo|subscri|credit/i);
    expect(screen.queryByRole("group", { name: "Currency" })).toBeNull();
    expect(screen.queryByTestId("subscription-currency-INR")).toBeNull();
    expect(text).not.toMatch(/INR|₹|rupee|indian/i);
    expect(screen.queryByTestId("subscribe-card-individual")).toBeNull();
    expect(fetchSubscriptionInfoMock).not.toHaveBeenCalled();
    expect(startSubscriptionMock).not.toHaveBeenCalled();
  });

  it("orders in USD by default", async () => {
    createTopupOrderMock.mockResolvedValue({
      keyId: "rzp_test",
      orderId: "order_1",
      amountMinor: 1000,
      currency: "USD",
      credits: 150,
    });
    openRazorpayCheckoutMock.mockResolvedValue({ razorpay_payment_id: "pay_1" });
    confirmTopupMock.mockResolvedValue({ status: "granted", creditsAdded: 150, balanceUsd: 53 });
    const user = await openDialog();
    expect(screen.getAllByTestId("topup-pack")[0]!.textContent).toContain("$10");
    await user.click(screen.getAllByTestId("topup-pack")[0]!);
    await waitFor(() => expect(createTopupOrderMock).toHaveBeenCalledWith("small", "user"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith("$15.00 added. New balance: $53.00.")
    );
    expect(openRazorpayCheckoutMock).toHaveBeenCalledWith(
      expect.objectContaining({
        currency: "USD",
        description: "Adds $15.00 to your balance",
        closeOnFailure: true,
      })
    );
  });

  // Money M3: dollars only on our pages. A rupee payer's order is priced in rupees on the server; the dialog shows what
  // each pack adds in dollars, no price figure, and one line saying the rupees are in RazorPay's own checkout.
  it("a payer whose billing is Indian (the server says INR) sees no ₹ and no price, one checkout line, and pays in INR", async () => {
    fetchTopupPacksMock.mockResolvedValue({
      packs: PACKS,
      currency: "INR",
      lines: { ...MONEY_LINES_DEFAULT, inr_checkout: "Rupees at checkout (Bench words)." },
    });
    createTopupOrderMock.mockResolvedValue({
      keyId: "rzp_test",
      orderId: "order_1",
      amountMinor: 83000,
      currency: "INR",
      credits: 150,
    });
    openRazorpayCheckoutMock.mockResolvedValue({ razorpay_payment_id: "pay_1" });
    confirmTopupMock.mockResolvedValue({ status: "granted", creditsAdded: 150, balanceUsd: 15 });
    const user = await openDialog();
    expect((await screen.findByTestId("topup-inr-checkout")).textContent).toBe(
      "Rupees at checkout (Bench words)."
    );
    const packs = screen.getAllByTestId("topup-pack");
    // Rewritten on purpose (12 Nov): no pack names (Starter/Standard/Pro read like plans); the amounts only.
    expect(packs.map((p) => p.textContent)).toEqual([
      "Adds $15.00 to your balance",
      "Adds $40.00 to your balance",
      "Adds $90.00 to your balance",
    ]);
    expect(screen.getByTestId("topup-dialog").textContent).not.toMatch(/Starter|Standard|\bPro\b/);
    expect(screen.getByTestId("topup-dialog").textContent).not.toMatch(/₹|\bINR\b/);
    expect(screen.queryByRole("group", { name: "Currency" })).toBeNull();
    await user.click(screen.getAllByTestId("topup-pack")[0]!);
    await waitFor(() => expect(createTopupOrderMock).toHaveBeenCalledWith("small", "user"));
    expect(openRazorpayCheckoutMock).toHaveBeenCalledWith(
      expect.objectContaining({ currency: "INR", amountMinor: 83000, closeOnFailure: false })
    );
  });

  // final-fixes R2 should-fix 4: an Indian-issued card often can't pay in dollars; the decline offers rupees.
  it("a USD payment declined on an Indian card switches the packs to rupees with one line, and pays in INR", async () => {
    createTopupOrderMock
      .mockResolvedValueOnce({
        keyId: "rzp_test",
        orderId: "order_usd",
        amountMinor: 1000,
        currency: "USD",
        credits: 150,
      })
      .mockResolvedValueOnce({
        keyId: "rzp_test",
        orderId: "order_inr",
        amountMinor: 83000,
        currency: "INR",
        credits: 150,
      });
    openRazorpayCheckoutMock
      .mockRejectedValueOnce(new checkout.CheckoutFailedError("Payment failed", "pay_declined1"))
      .mockResolvedValueOnce({ razorpay_payment_id: "pay_inr1" });
    checkDeclinedPaymentMock.mockResolvedValue({ inr: true });
    confirmTopupMock.mockResolvedValue({ status: "granted", creditsAdded: 150, balanceUsd: 15 });
    const user = await openDialog();
    expect(screen.queryByTestId("topup-inr-line")).toBeNull();
    await user.click(screen.getAllByTestId("topup-pack")[0]!);
    await waitFor(() => expect(checkDeclinedPaymentMock).toHaveBeenCalledWith("pay_declined1"));
    expect((await screen.findByTestId("topup-inr-line")).textContent).toBe(INR_AFTER_DECLINE_LINE);
    // Dollars only on our page: the pack says what it adds, the rupee amount is in RazorPay's checkout.
    expect(screen.getAllByTestId("topup-pack")[0]!.textContent).toBe("Adds $15.00 to your balance");
    expect(screen.getByTestId("topup-inr-checkout").textContent).toBe(
      MONEY_LINES_DEFAULT.inr_checkout
    );
    expect(screen.getByTestId("topup-dialog").textContent).not.toMatch(/₹/);
    // No failure toast: the line says what to do.
    expect(toastMock).not.toHaveBeenCalled();
    await user.click(screen.getAllByTestId("topup-pack")[0]!);
    await waitFor(() =>
      expect(createTopupOrderMock).toHaveBeenLastCalledWith("small", "user", "pay_declined1")
    );
    expect(openRazorpayCheckoutMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ currency: "USD", closeOnFailure: true })
    );
    await waitFor(() =>
      expect(openRazorpayCheckoutMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ currency: "INR", amountMinor: 83000, closeOnFailure: false })
      )
    );
  });

  it("a USD decline on another card stays in dollars and says the payment failed", async () => {
    createTopupOrderMock.mockResolvedValue({
      keyId: "rzp_test",
      orderId: "order_usd",
      amountMinor: 1000,
      currency: "USD",
      credits: 150,
    });
    openRazorpayCheckoutMock.mockRejectedValue(
      new checkout.CheckoutFailedError("Payment failed", "pay_declined2")
    );
    checkDeclinedPaymentMock.mockResolvedValue({ inr: false });
    const user = await openDialog();
    await user.click(screen.getAllByTestId("topup-pack")[0]!);
    await waitFor(() =>
      expect(openRazorpayCheckoutMock).toHaveBeenCalledWith(
        expect.objectContaining({ currency: "USD", closeOnFailure: true })
      )
    );
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith("Couldn't add funds — Payment failed")
    );
    expect(screen.queryByTestId("topup-inr-line")).toBeNull();
    expect(screen.getAllByTestId("topup-pack")[0]!.textContent).toContain("$10");
  });

  // Launch A-N5: an org admin's Add funds goes to the company's shared balance, same rail, same no-refund line.
  it("a company top-up says whose balance it adds to and orders with scope org", async () => {
    createTopupOrderMock.mockResolvedValue({
      keyId: "rzp_test",
      orderId: "order_org",
      amountMinor: 1000,
      currency: "USD",
      credits: 100,
    });
    openRazorpayCheckoutMock.mockResolvedValue({ razorpay_payment_id: "pay_org" });
    confirmTopupMock.mockResolvedValue({ status: "granted", creditsAdded: 100, balanceUsd: 10 });
    const user = userEvent.setup();
    render(<TopUpButton scope="org" />);
    expect(screen.getByTestId("topup-open").getAttribute("aria-label")).toBe(
      "Add funds to your company's balance"
    );
    await user.click(screen.getByTestId("topup-open"));
    await screen.findAllByTestId("topup-pack");
    expect(
      screen.getByRole("heading", { name: "Add funds to your company's balance" })
    ).toBeTruthy();
    expect(screen.getByTestId("topup-no-refund").textContent).toContain(TOPUP_NO_REFUND_LINE);
    expect(screen.getAllByTestId("topup-pack")[0]!.textContent).toContain(
      "to your company's balance"
    );
    await user.click(screen.getAllByTestId("topup-pack")[0]!);
    await waitFor(() => expect(createTopupOrderMock).toHaveBeenCalledWith("small", "org"));
    expect(openRazorpayCheckoutMock).toHaveBeenCalledWith(
      expect.objectContaining({ description: "Adds $10.00 to your company's balance" })
    );
  });

  // Local walk, 22 Oct: focus moves in, stays in, and goes back to the opener.
  it("moves focus into the dialog on open, keeps Tab inside it, and returns focus to Add funds on Escape", async () => {
    const user = userEvent.setup();
    render(
      <>
        <TopUpButton />
        <button type="button">Something behind</button>
      </>
    );
    const opener = screen.getByTestId("topup-open");
    opener.focus();
    await user.click(opener);
    const dialog = await screen.findByTestId("topup-dialog");
    await screen.findAllByTestId("topup-pack");
    expect(dialog.contains(document.activeElement)).toBe(true);

    for (let i = 0; i < 12; i++) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    for (let i = 0; i < 12; i++) {
      await user.tab({ shift: true });
      expect(dialog.contains(document.activeElement)).toBe(true);
    }

    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("topup-dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});
