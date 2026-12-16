// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { CheckoutFailedError, openRazorpayCheckout } from "../razorpay-checkout";

interface FakeCheckout {
  close: ReturnType<typeof vi.fn>;
  fail: (resp: unknown) => void;
  succeed: () => void;
}

function installCheckout(): { current: () => FakeCheckout } {
  let opened: FakeCheckout | null = null;
  class Razorpay {
    close = vi.fn();
    open = vi.fn();
    private failed: ((resp: unknown) => void) | null = null;
    constructor(opts: { handler: (resp: unknown) => void; modal?: { ondismiss?: () => void } }) {
      opened = {
        close: this.close,
        fail: (resp) => this.failed?.(resp),
        succeed: () =>
          opts.handler({
            razorpay_order_id: "order_1",
            razorpay_payment_id: "pay_ok",
            razorpay_signature: "sig",
          }),
      };
    }
    on(event: string, handler: (resp: unknown) => void) {
      if (event === "payment.failed") this.failed = handler;
    }
  }
  vi.stubGlobal("Razorpay", Razorpay);
  return {
    current: () => {
      if (!opened) throw new Error("Checkout was not opened");
      return opened;
    },
  };
}

const order = {
  keyId: "rzp_test",
  orderId: "order_1",
  amountMinor: 2400,
  currency: "USD",
  description: "Studio unlock",
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("openRazorpayCheckout", () => {
  it("leaves Checkout open on a failed payment unless the caller asked it to close", async () => {
    const installed = installCheckout();
    let settled = false;
    const pending = openRazorpayCheckout(order).then((success) => {
      settled = true;
      return success;
    });
    const fake = await vi.waitFor(() => installed.current());
    fake.fail({ error: { description: "Payment failed", metadata: { payment_id: "pay_no" } } });
    await Promise.resolve();
    expect(fake.close).not.toHaveBeenCalled();
    expect(settled).toBe(false);
    fake.succeed();
    await expect(pending).resolves.toMatchObject({ razorpay_payment_id: "pay_ok" });
  });

  it("closes Checkout and rejects when Add funds asked it to, so a decline can be offered in rupees", async () => {
    const installed = installCheckout();
    const pending = openRazorpayCheckout({
      ...order,
      closeOnFailure: true,
      description: "Add funds",
    });
    const fake = await vi.waitFor(() => installed.current());
    fake.fail({
      error: { description: "Payment failed", metadata: { payment_id: "pay_declined" } },
    });
    await expect(pending).rejects.toBeInstanceOf(CheckoutFailedError);
    expect(fake.close).toHaveBeenCalledOnce();
  });
});
