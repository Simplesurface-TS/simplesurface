import { describe, expect, it } from "vitest";
import type { Database } from "../../../db/index.js";
import { payments, studioUnlockRequests } from "../../../db/schema.js";
import { fulfillStudioUnlockByOrderId } from "../fulfill.js";

interface PaymentsClaimRow {
  id: string;
  userId: string;
}

/**
 * A mock `db.transaction` whose `tx.update(table)` branches on the exact
 * table object (payments vs studio_unlock_requests) so each of the two
 * conditional UPDATEs inside `fulfillStudioUnlockByOrderId` can be driven
 * independently — unlike the generic single-table mock in
 * routes/webhooks/__tests__/razorpay-handler.test.ts.
 */
function makeDb(opts: {
  paymentsClaim: PaymentsClaimRow[];
  paymentsExisting?: Array<{ id: string }>;
  requestUpdate?: Array<{ id: string }>;
}): Database {
  const paymentsExisting = opts.paymentsExisting ?? [];
  const requestUpdate = opts.requestUpdate ?? [{ id: "req-1" }];

  function returningStub<T>(rows: T[]) {
    return {
      set: () => ({
        where: () => {
          const thenable = Promise.resolve(undefined) as Promise<undefined> & {
            returning: () => Promise<T[]>;
          };
          thenable.returning = () => Promise.resolve(rows);
          return thenable;
        },
      }),
    };
  }

  const tx = {
    update: (table: unknown) => {
      if (table === payments) return returningStub(opts.paymentsClaim);
      if (table === studioUnlockRequests) return returningStub(requestUpdate);
      throw new Error("unexpected table in mock tx.update");
    },
    select: () => ({
      from: () => ({ where: () => ({ limit: () => Promise.resolve(paymentsExisting) }) }),
    }),
  };

  return {
    transaction: (cb: (t: typeof tx) => unknown) => cb(tx),
  } as unknown as Database;
}

describe("fulfillStudioUnlockByOrderId", () => {
  it("flips the payments row and the buyer's request row to paid", async () => {
    const db = makeDb({ paymentsClaim: [{ id: "pay-1", userId: "user-1" }] });
    const result = await fulfillStudioUnlockByOrderId(db, {
      orderId: "order_1",
      paymentId: "pay_1",
    });
    expect(result).toEqual({ status: "granted" });
  });

  it("is idempotent — an already-settled payment row is a no-op", async () => {
    const db = makeDb({ paymentsClaim: [], paymentsExisting: [{ id: "pay-1" }] });
    const result = await fulfillStudioUnlockByOrderId(db, {
      orderId: "order_1",
      paymentId: "pay_1",
    });
    expect(result).toEqual({ status: "already_settled" });
  });

  it("returns no_row when there's no matching payment at all", async () => {
    const db = makeDb({ paymentsClaim: [], paymentsExisting: [] });
    const result = await fulfillStudioUnlockByOrderId(db, {
      orderId: "order_x",
      paymentId: "pay_1",
    });
    expect(result).toEqual({ status: "no_row" });
  });

  it("flags granted_request_mismatch when the request row isn't 'approved' at settlement", async () => {
    const db = makeDb({
      paymentsClaim: [{ id: "pay-1", userId: "user-1" }],
      requestUpdate: [],
    });
    const result = await fulfillStudioUnlockByOrderId(db, {
      orderId: "order_1",
      paymentId: "pay_1",
    });
    expect(result).toEqual({ status: "granted_request_mismatch" });
  });
});
