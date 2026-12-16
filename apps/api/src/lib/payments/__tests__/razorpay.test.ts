import crypto from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  TOPUP_PRICING,
  cancelRazorpaySubscription,
  createRazorpayOrder,
  verifyCheckoutSignature,
  verifyWebhookSignature,
  type RazorpayConfig,
} from "../razorpay.js";

const WHSEC = "whsec_123";
const config: RazorpayConfig = {
  keyId: "rzp_test_abc",
  keySecret: "secret_xyz",
  webhookSecret: WHSEC,
};

function sign(body: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(body, "utf8").digest("hex");
}

describe("verifyWebhookSignature", () => {
  it("accepts a correct HMAC-SHA256 signature over the raw body", () => {
    const body = JSON.stringify({ event: "payment.captured" });
    expect(verifyWebhookSignature(body, sign(body, WHSEC), WHSEC)).toBe(true);
  });

  it("rejects a tampered body", () => {
    const body = JSON.stringify({ event: "payment.captured" });
    const sig = sign(body, WHSEC);
    expect(verifyWebhookSignature(body + " ", sig, WHSEC)).toBe(false);
  });

  it("rejects a wrong secret and a malformed/empty signature", () => {
    const body = JSON.stringify({ event: "order.paid" });
    expect(verifyWebhookSignature(body, sign(body, "other"), WHSEC)).toBe(false);
    expect(verifyWebhookSignature(body, "", WHSEC)).toBe(false);
    expect(verifyWebhookSignature(body, "deadbeef", WHSEC)).toBe(false);
  });
});

describe("verifyCheckoutSignature", () => {
  // RazorPay checkout-handler signature = HMAC-SHA256(order|payment, KEY_SECRET).
  function checkoutSign(orderId: string, paymentId: string, keySecret: string): string {
    return crypto
      .createHmac("sha256", keySecret)
      .update(`${orderId}|${paymentId}`, "utf8")
      .digest("hex");
  }

  it("accepts the correct order|payment signature under the key secret", () => {
    const sig = checkoutSign("order_1", "pay_1", config.keySecret);
    expect(verifyCheckoutSignature("order_1", "pay_1", sig, config.keySecret)).toBe(true);
  });

  it("rejects a signature for a different order/payment pair", () => {
    const sig = checkoutSign("order_1", "pay_1", config.keySecret);
    expect(verifyCheckoutSignature("order_2", "pay_1", sig, config.keySecret)).toBe(false);
    expect(verifyCheckoutSignature("order_1", "pay_2", sig, config.keySecret)).toBe(false);
  });

  it("rejects the webhook secret signing the wrong message + empty signatures", () => {
    const sig = checkoutSign("order_1", "pay_1", "wrong_secret");
    expect(verifyCheckoutSignature("order_1", "pay_1", sig, config.keySecret)).toBe(false);
    expect(verifyCheckoutSignature("order_1", "pay_1", "", config.keySecret)).toBe(false);
  });
});

describe("createRazorpayOrder", () => {
  it("POSTs to the orders endpoint with Basic auth and returns the order", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ id: "order_123", amount: 79900, currency: "INR", status: "created" }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }
        )
    ) as unknown as typeof fetch;

    const order = await createRazorpayOrder(
      config,
      { amountMinor: 79900, currency: "INR", receipt: "topup_small_1", notes: { userId: "u1" } },
      fetchImpl
    );

    expect(order.id).toBe("order_123");
    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe("https://api.razorpay.com/v1/orders");
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers.Authorization).toBe(
      `Basic ${Buffer.from("rzp_test_abc:secret_xyz").toString("base64")}`
    );
    expect(JSON.parse((init as RequestInit).body as string).amount).toBe(79900);
  });

  it("throws on a non-2xx response", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("bad request", { status: 400 })
    ) as unknown as typeof fetch;
    await expect(
      createRazorpayOrder(config, { amountMinor: 100, currency: "USD", receipt: "r" }, fetchImpl)
    ).rejects.toThrow(/razorpay_order_failed/);
  });
});

describe("cancelRazorpaySubscription", () => {
  it("POSTs to the cancel endpoint with cancel_at_cycle_end=1", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: "sub_1",
            entity: "subscription",
            plan_id: "plan_pro",
            status: "cancelled",
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }
        )
    ) as unknown as typeof fetch;

    const cancelled = await cancelRazorpaySubscription(
      config,
      { subscriptionId: "sub_1", cancelAtCycleEnd: true },
      fetchImpl
    );

    expect(cancelled.status).toBe("cancelled");
    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe("https://api.razorpay.com/v1/subscriptions/sub_1/cancel");
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.cancel_at_cycle_end).toBe(1);
  });

  it("throws on a non-2xx response", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("bad request", { status: 400 })
    ) as unknown as typeof fetch;
    await expect(
      cancelRazorpaySubscription(
        config,
        { subscriptionId: "sub_1", cancelAtCycleEnd: true },
        fetchImpl
      )
    ).rejects.toThrow(/razorpay_subscription_cancel_failed/);
  });
});

describe("TOPUP_PRICING", () => {
  it("matches the locked pack credit amounts (flat 10¢/credit)", () => {
    expect(TOPUP_PRICING.small.credits).toBe(100); // $10
    expect(TOPUP_PRICING.medium.credits).toBe(250); // $25
    expect(TOPUP_PRICING.large.credits).toBe(500); // $50
    expect(TOPUP_PRICING.small.amountMinor.INR).toBeGreaterThan(0);
    expect(TOPUP_PRICING.large.amountMinor.USD).toBeGreaterThan(0);
  });

  it("USD price = credits × 10¢ exactly (no volume-discount games)", () => {
    for (const pack of Object.values(TOPUP_PRICING)) {
      expect(pack.amountMinor.USD).toBe(pack.credits * 10); // cents
    }
  });
});
