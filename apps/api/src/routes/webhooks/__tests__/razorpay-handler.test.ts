import { afterEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

// Mock the privileged grant so we assert it's called correctly without
// touching a DB. Path resolves to the same module razorpay.ts imports.
const grantCreditsMock = vi.fn(async (..._args: unknown[]) => ({
  balanceAfter: 350,
  ledgerId: "led-1",
}));
vi.mock("../../../lib/credits/provisioning.js", () => ({
  grantCredits: (...args: unknown[]) => grantCreditsMock(...args),
}));

// Mock the studio-unlock fulfillment path so the kind-dispatch test below
// asserts routing without exercising the real (transaction-based) logic —
// that's covered directly in lib/studio-unlock/__tests__/fulfill.test.ts.
const fulfillStudioUnlockMock = vi.fn(async (..._args: unknown[]) => ({ status: "granted" }));
vi.mock("../../../lib/studio-unlock/fulfill.js", () => ({
  fulfillStudioUnlockByOrderId: (...args: unknown[]) => fulfillStudioUnlockMock(...args),
}));

import { handleRazorpayEvent, type RazorpayWebhookEvent } from "../razorpay.js";

interface ClaimedRowStub {
  id: string;
  accountId: string;
  credits: number;
  pack: string | null;
}

/**
 * Build a fastify whose `adminDb.transaction(cb)` runs `cb(tx)` against a
 * mock tx. The fulfillment does:
 *   1. UPDATE payments SET status='paid' WHERE …status='created' RETURNING …  (the claim)
 *   2. if 0 claimed → SELECT … to distinguish already_settled vs no_row
 *   3. else → grantCredits(tx, …) + UPDATE payments SET ledger_id …
 *
 * `claimRows` drives the claim result; `existingRows` drives the
 * fallback existence check.
 *
 * `paymentKind` backs the kind-lookup SELECT `handleRazorpayEvent` runs
 * OUTSIDE any transaction before dispatching (topup vs studio_unlock) —
 * defaults to `undefined` (no matching row), which falls through to the
 * topup path exactly like every test in this file expects.
 */
function makeFastify(
  claimRows: ClaimedRowStub[],
  existingRows: Array<{ id: string }> = [],
  paymentKind?: string
) {
  const updateSpy = vi.fn(() => ({
    set: () => ({
      where: () => {
        const thenable = Promise.resolve(undefined) as Promise<undefined> & {
          returning: () => Promise<ClaimedRowStub[]>;
        };
        thenable.returning = () => Promise.resolve(claimRows);
        return thenable;
      },
    }),
  }));
  const tx = {
    update: updateSpy,
    select: () => ({
      from: () => ({ where: () => ({ limit: () => Promise.resolve(existingRows) }) }),
    }),
  };
  const kindRows = paymentKind ? [{ kind: paymentKind }] : [];
  const adminDb = {
    transaction: (cb: (t: typeof tx) => unknown) => cb(tx),
    // Top-level (non-transactional) kind lookup used by the dispatcher.
    select: () => ({
      from: () => ({ where: () => ({ limit: () => Promise.resolve(kindRows) }) }),
    }),
  };
  const fastify = {
    adminDb,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  } as unknown as FastifyInstance;
  return { fastify, updateSpy };
}

const capturedEvent = (orderId: string): RazorpayWebhookEvent => ({
  event: "payment.captured",
  payload: { payment: { entity: { id: "pay_1", order_id: orderId } } },
});

afterEach(() => {
  grantCreditsMock.mockClear();
  fulfillStudioUnlockMock.mockClear();
});

describe("handleRazorpayEvent", () => {
  it("grants the server-set credits and marks the payment paid on payment.captured", async () => {
    const { fastify, updateSpy } = makeFastify([
      { id: "p1", accountId: "acc1", credits: 150, pack: "small" },
    ]);

    await handleRazorpayEvent(fastify, capturedEvent("order_1"));

    expect(grantCreditsMock).toHaveBeenCalledTimes(1);
    const arg = grantCreditsMock.mock.calls[0][1] as unknown as {
      accountId: string;
      credits: number;
      kind: string;
    };
    expect(arg.accountId).toBe("acc1");
    expect(arg.credits).toBe(150); // from our row, NOT the payload
    expect(arg.kind).toBe("topup");
    // Three updates: the atomic claim, the ledger-id write-back, and the pending-company-pool flip (a no-op for a
    // personal account: it only matches plan 'org_pending', launch A-N5 review S4).
    expect(updateSpy).toHaveBeenCalledTimes(3);
  });

  it("is idempotent — an already-settled row (claim matches nothing) is a no-op", async () => {
    // Claim returns [] (WHERE status='created' matched nothing); the row
    // still exists (already paid) so it's a settled no-op, not an error.
    const { fastify } = makeFastify([], [{ id: "p1" }]);
    await handleRazorpayEvent(fastify, capturedEvent("order_1"));
    expect(grantCreditsMock).not.toHaveBeenCalled();
  });

  it("ignores unhandled event types", async () => {
    const { fastify } = makeFastify([]);
    await handleRazorpayEvent(fastify, { event: "payment.failed" } as RazorpayWebhookEvent);
    expect(grantCreditsMock).not.toHaveBeenCalled();
  });

  it("no-ops when there's no matching payment row", async () => {
    const { fastify } = makeFastify([], []);
    await handleRazorpayEvent(fastify, capturedEvent("order_unknown"));
    expect(grantCreditsMock).not.toHaveBeenCalled();
  });

  it("no-ops when order_id is missing", async () => {
    const { fastify } = makeFastify([]);
    await handleRazorpayEvent(fastify, { event: "payment.captured", payload: {} });
    expect(grantCreditsMock).not.toHaveBeenCalled();
  });

  it("dispatches a kind='studio_unlock' payment to fulfillStudioUnlockByOrderId, not grantCredits", async () => {
    const { fastify } = makeFastify([], [], "studio_unlock");
    await handleRazorpayEvent(fastify, capturedEvent("order_su_1"));
    expect(fulfillStudioUnlockMock).toHaveBeenCalledTimes(1);
    expect(fulfillStudioUnlockMock).toHaveBeenCalledWith(fastify.adminDb, {
      orderId: "order_su_1",
      paymentId: "pay_1",
    });
    expect(grantCreditsMock).not.toHaveBeenCalled();
  });
});
