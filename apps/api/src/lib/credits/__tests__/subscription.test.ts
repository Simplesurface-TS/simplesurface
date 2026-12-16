import { afterEach, describe, expect, it, vi } from "vitest";
import type { Database } from "../../../db/index.js";
import { creditAccounts, payments, users } from "../../../db/schema.js";

// Mock the privileged tier-aware cycle grant so we assert the cycle
// allowance is granted correctly without a DB. Same module
// subscription.ts imports.
const grantTierCycleCreditsMock = vi.fn(async (..._args: unknown[]) => ({
  balanceAfter: 80,
  ledgerId: "led-sub-1",
  sweptExpired: 0,
}));
vi.mock("../bundle-grants.js", () => ({
  grantTierCycleCredits: (...args: unknown[]) => grantTierCycleCreditsMock(...args),
  sweepExpiredBundleGrants: vi.fn(async () => 0),
  consumeBundleGrants: vi.fn(),
}));

// Review M1: a charge on a retired-plan link is kept as balance through
// the ordinary privileged grant; mocked so the stub needs no RETURNING.
const grantCreditsMock = vi.fn(async (..._args: unknown[]) => ({
  balanceAfter: 1070,
  ledgerId: "led-bal-1",
}));
vi.mock("../provisioning.js", () => ({
  grantCredits: (...args: unknown[]) => grantCreditsMock(...args),
}));

import {
  activateSubscription,
  recordSubscriptionCharge,
  markSubscriptionStatus,
} from "../subscription.js";

interface AccountRow {
  id: string;
  ownerType: string;
  ownerId: string;
  plan: string;
}

/**
 * A table-aware drizzle stub: `select().from(creditAccounts)` returns the
 * configured account rows; `from(payments)` returns the existing-payment
 * rows (the idempotency fast-path). `update().set()` captures its payload.
 * `insert().returning()` yields a new payments id. `transaction(cb)` runs
 * cb against the same stub.
 */
function makeDb(cfg: {
  // bySub result (resolveAccount's first creditAccounts lookup).
  accountRows?: AccountRow[];
  // byId fallback result (second creditAccounts lookup, only hit when
  // bySub is empty). Rows carry `sub` so the M1 guard can be exercised.
  fallbackRows?: Array<AccountRow & { sub: string | null }>;
  existingPayments?: Array<{ id: string }>;
  // #22 — isOwnerErased's users.erasedAt lookup. Omitted/undefined means
  // "no row" (not erased); every existing test leaves this unset, which
  // resolves the same way it always did (falls through to `[]`).
  userErasedAt?: Date | null;
}) {
  const updateSets: Array<Record<string, unknown>> = [];
  let creditAccountsSelects = 0;
  const select = () => ({
    from: (tbl: unknown) => ({
      where: () => ({
        limit: () => {
          if (tbl === payments) return Promise.resolve(cfg.existingPayments ?? []);
          if (tbl === creditAccounts) {
            creditAccountsSelects += 1;
            // 1st = bySub, 2nd = byId fallback.
            return Promise.resolve(
              creditAccountsSelects === 1 ? (cfg.accountRows ?? []) : (cfg.fallbackRows ?? [])
            );
          }
          if (tbl === users) {
            return Promise.resolve(
              cfg.userErasedAt === undefined ? [] : [{ erasedAt: cfg.userErasedAt }]
            );
          }
          return Promise.resolve([]);
        },
      }),
    }),
  });
  const update = () => ({
    set: (payload: Record<string, unknown>) => {
      updateSets.push(payload);
      return { where: () => Promise.resolve(undefined) };
    },
  });
  const insert = () => ({
    values: () => ({ returning: () => Promise.resolve([{ id: "pay_new" }]) }),
  });
  const stub = {
    select,
    update,
    insert,
    transaction: (cb: (t: unknown) => unknown) => cb(stub),
  };
  return { db: stub as unknown as Database, updateSets };
}

// An account already on the individual tier — the account-plan fallback
// path resolves the tier without the plan-id map (renewal shape).
const individualAccount: AccountRow = {
  id: "acc1",
  ownerType: "user",
  ownerId: "user1",
  plan: "individual",
};
// A trial account — the tier can ONLY come from the legacy plan-id map.
const trialAccount: AccountRow = { id: "acc1", ownerType: "user", ownerId: "user1", plan: "trial" };

afterEach(() => {
  grantTierCycleCreditsMock.mockClear();
  grantCreditsMock.mockClear();
});

describe("recordSubscriptionCharge", () => {
  it("RESETS the tier's monthly bundle on a fresh charge (individual renewal → 80)", async () => {
    const { db } = makeDb({ accountRows: [individualAccount], existingPayments: [] });
    const r = await recordSubscriptionCharge(db, {
      subscriptionId: "sub_1",
      paymentId: "pay_abc",
      amountMinor: 800,
      currency: "USD",
      currentPeriodEnd: 1800000000,
    });
    expect(r.status).toBe("granted");
    if (r.status === "granted") {
      expect(r.tier).toBe("individual");
      expect(r.credits).toBe(80);
    }
    expect(grantTierCycleCreditsMock).toHaveBeenCalledTimes(1);
    const arg = grantTierCycleCreditsMock.mock.calls[0][1] as {
      accountId: string;
      credits: number;
    };
    expect(arg.accountId).toBe("acc1");
    expect(arg.credits).toBe(80);
  });

  it("review M1: a payment through a retired-plan link (account not on a tier) is kept as balance, plan NOT activated", async () => {
    for (const plan of ["trial", "payg", "free"]) {
      grantCreditsMock.mockClear();
      const { db, updateSets } = makeDb({
        accountRows: [{ ...trialAccount, plan }],
        existingPayments: [],
      });
      const r = await recordSubscriptionCharge(db, {
        subscriptionId: "sub_old_link",
        paymentId: `pay_${plan}`,
        amountMinor: 8400,
        currency: "USD",
        razorpayPlanId: "plan_EXAMPLE00000003",
      });
      expect(r).toEqual({ status: "granted_as_balance", credits: 1050, balanceAfter: 1070 });
      expect(grantCreditsMock).toHaveBeenCalledTimes(1);
      expect(grantCreditsMock.mock.calls[0]![1]).toMatchObject({ credits: 1050, kind: "topup" });
      expect(grantTierCycleCreditsMock).not.toHaveBeenCalled();
      // No plan flip, no monthly grant; the subscription is marked cancelled.
      expect(updateSets.some((u) => "plan" in u || "monthlyGrant" in u)).toBe(false);
      expect(updateSets.find((u) => "subscriptionStatus" in u)?.subscriptionStatus).toBe(
        "cancelled"
      );
    }
  });

  it("the plan_id mapping BEATS a stale account plan (pro plan_id on an individual account → 220)", async () => {
    const { db } = makeDb({ accountRows: [individualAccount], existingPayments: [] });
    const r = await recordSubscriptionCharge(db, {
      subscriptionId: "sub_1",
      paymentId: "pay_abc",
      amountMinor: 2000,
      currency: "USD",
      razorpayPlanId: "plan_EXAMPLE00000002",
    });
    expect(r.status).toBe("granted");
    if (r.status === "granted") expect(r.tier).toBe("pro");
  });

  it("refuses to grant when the tier cannot be resolved (unknown_tier, nothing reset)", async () => {
    // Trial account + unmapped plan id: never guess a bundle size.
    const { db } = makeDb({ accountRows: [trialAccount], existingPayments: [] });
    const r = await recordSubscriptionCharge(db, {
      subscriptionId: "sub_1",
      paymentId: "pay_abc",
      amountMinor: 800,
      currency: "USD",
      razorpayPlanId: "plan_never_configured",
    });
    expect(r.status).toBe("unknown_tier");
    expect(grantTierCycleCreditsMock).not.toHaveBeenCalled();
  });

  it("is idempotent — a re-delivered charge (payment id already recorded) does NOT reset again", async () => {
    const { db } = makeDb({
      accountRows: [individualAccount],
      existingPayments: [{ id: "pay_existing" }],
    });
    const r = await recordSubscriptionCharge(db, {
      subscriptionId: "sub_1",
      paymentId: "pay_abc",
      amountMinor: 800,
      currency: "USD",
    });
    expect(r.status).toBe("already_processed");
    expect(grantTierCycleCreditsMock).not.toHaveBeenCalled();
  });

  it("no-ops (no_account) when the subscription maps to no account", async () => {
    const { db } = makeDb({ accountRows: [], existingPayments: [] });
    const r = await recordSubscriptionCharge(db, {
      subscriptionId: "sub_unknown",
      paymentId: "pay_abc",
      amountMinor: 800,
      currency: "USD",
    });
    expect(r.status).toBe("no_account");
    expect(grantTierCycleCreditsMock).not.toHaveBeenCalled();
  });

  it("does not fulfill org-pool accounts via this path (no_account)", async () => {
    const { db } = makeDb({
      accountRows: [{ id: "org1", ownerType: "org", ownerId: "orgid", plan: "org" }],
      existingPayments: [],
    });
    const r = await recordSubscriptionCharge(db, {
      subscriptionId: "sub_org",
      paymentId: "pay_abc",
      amountMinor: 800,
      currency: "USD",
    });
    expect(r.status).toBe("no_account");
    expect(grantTierCycleCreditsMock).not.toHaveBeenCalled();
  });

  it("M1: a notes-fallback to an account bound to a DIFFERENT subscription is REFUSED (no double-grant)", async () => {
    // bySub finds nothing (this orphan sub isn't bound); the notes point at
    // an account already bound to sub_OTHER → must NOT grant.
    const { db } = makeDb({
      accountRows: [],
      fallbackRows: [{ ...individualAccount, sub: "sub_OTHER" }],
      existingPayments: [],
    });
    const r = await recordSubscriptionCharge(db, {
      subscriptionId: "sub_orphan",
      paymentId: "pay_abc",
      amountMinor: 800,
      currency: "USD",
      fallbackAccountId: "acc1",
    });
    expect(r.status).toBe("no_account");
    expect(grantTierCycleCreditsMock).not.toHaveBeenCalled();
  });

  it("M1: a notes-fallback to an UNBOUND account is trusted (resets + will bind)", async () => {
    const { db } = makeDb({
      accountRows: [],
      fallbackRows: [{ ...individualAccount, sub: null }],
      existingPayments: [],
    });
    const r = await recordSubscriptionCharge(db, {
      subscriptionId: "sub_new",
      paymentId: "pay_abc",
      amountMinor: 800,
      currency: "USD",
      fallbackAccountId: "acc1",
    });
    expect(r.status).toBe("granted");
    expect(grantTierCycleCreditsMock).toHaveBeenCalledTimes(1);
  });

  it("#22: grants NOTHING when the resolved owner has been erased (account_erased)", async () => {
    const { db } = makeDb({
      accountRows: [individualAccount],
      existingPayments: [],
      userErasedAt: new Date("2026-07-01T00:00:00Z"),
    });
    const r = await recordSubscriptionCharge(db, {
      subscriptionId: "sub_1",
      paymentId: "pay_abc",
      amountMinor: 800,
      currency: "USD",
    });
    expect(r.status).toBe("account_erased");
    expect(grantTierCycleCreditsMock).not.toHaveBeenCalled();
  });

  it("#22: still grants normally when the owner is NOT erased (erasedAt null)", async () => {
    const { db } = makeDb({
      accountRows: [individualAccount],
      existingPayments: [],
      userErasedAt: null,
    });
    const r = await recordSubscriptionCharge(db, {
      subscriptionId: "sub_1",
      paymentId: "pay_abc",
      amountMinor: 800,
      currency: "USD",
    });
    expect(r.status).toBe("granted");
    expect(grantTierCycleCreditsMock).toHaveBeenCalledTimes(1);
  });
});

describe("activateSubscription", () => {
  it("review M1: refuses a never-paid retired-plan link (account not on a tier): no plan flip, status cancelled", async () => {
    for (const plan of ["trial", "payg", "free"]) {
      const { db, updateSets } = makeDb({ accountRows: [{ ...trialAccount, plan }] });
      const r = await activateSubscription(db, {
        subscriptionId: "sub_old_link",
        status: "active",
        razorpayPlanId: "plan_EXAMPLE00000002",
        currentPeriodEnd: 1800000000,
      });
      expect(r).toEqual({ updated: false, tier: null, refusedRetiredPlan: true });
      expect(updateSets).toHaveLength(1);
      expect(updateSets[0]).not.toHaveProperty("plan");
      expect(updateSets[0]).not.toHaveProperty("monthlyGrant");
      expect(updateSets[0]!.subscriptionStatus).toBe("cancelled");
    }
  });

  it("an existing subscriber (already on a tier) still activates and binds", async () => {
    const { db, updateSets } = makeDb({ accountRows: [individualAccount] });
    const r = await activateSubscription(db, {
      subscriptionId: "sub_1",
      status: "active",
      razorpayPlanId: "plan_EXAMPLE00000002",
      currentPeriodEnd: 1800000000,
    });
    expect(r.updated).toBe(true);
    expect(r.tier).toBe("pro");
    expect(updateSets).toHaveLength(1);
    expect(updateSets[0].plan).toBe("pro");
    expect(updateSets[0].monthlyGrant).toBe(220);
    expect(updateSets[0].razorpaySubscriptionId).toBe("sub_1");
    expect(updateSets[0].subscriptionStatus).toBe("active");
    // Credits are NOT granted on activation (that's subscription.charged).
    expect(grantTierCycleCreditsMock).not.toHaveBeenCalled();
  });

  it("an unmapped plan id on an existing subscriber keeps its current tier (never guesses another)", async () => {
    const { db, updateSets } = makeDb({ accountRows: [individualAccount] });
    const r = await activateSubscription(db, {
      subscriptionId: "sub_1",
      status: "active",
      razorpayPlanId: "plan_unmapped",
    });
    expect(r.updated).toBe(true);
    expect(r.tier).toBe("individual");
    expect(updateSets[0].plan).toBe("individual");
    expect(updateSets[0].razorpaySubscriptionId).toBe("sub_1");
  });

  it("no-ops when the subscription maps to no account", async () => {
    const { db, updateSets } = makeDb({ accountRows: [] });
    const r = await activateSubscription(db, { subscriptionId: "sub_x", status: "active" });
    expect(r.updated).toBe(false);
    expect(updateSets).toHaveLength(0);
  });

  it("#22: skips the write when the resolved owner has been erased", async () => {
    const { db, updateSets } = makeDb({
      accountRows: [trialAccount],
      userErasedAt: new Date("2026-07-01T00:00:00Z"),
    });
    const r = await activateSubscription(db, {
      subscriptionId: "sub_1",
      status: "active",
      razorpayPlanId: "plan_EXAMPLE00000002",
    });
    expect(r.updated).toBe(false);
    expect(r.tier).toBe(null);
    expect(r.erased).toBe(true);
    expect(updateSets).toHaveLength(0); // no plan/status flip on a tombstone
  });
});

describe("markSubscriptionStatus", () => {
  it("records the lifecycle status without touching credits or plan", async () => {
    const { db, updateSets } = makeDb({ accountRows: [individualAccount] });
    const r = await markSubscriptionStatus(db, { subscriptionId: "sub_1", status: "halted" });
    expect(r.updated).toBe(true);
    expect(updateSets[0].subscriptionStatus).toBe("halted");
    expect(updateSets[0].plan).toBeUndefined(); // plan unchanged
    expect(grantTierCycleCreditsMock).not.toHaveBeenCalled();
  });
});
