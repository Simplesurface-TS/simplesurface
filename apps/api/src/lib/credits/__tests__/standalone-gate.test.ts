/**
 * final-fixes R2 should-fix 1: the standalone credit gate refuses with 503 `billing_unavailable` when no billing
 * account exists even after provisioning, as the Moe run gate does, instead of letting the work run free.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  account: null as { accountId: string; ownerType: string } | null,
  mode: "enforce" as string,
}));

vi.mock("../../../db/with-rls.js", () => ({
  withRLS: async (_db: unknown, _ctx: unknown, fn: (tx: unknown) => unknown) => fn({}),
}));
vi.mock("../enforcement.js", () => ({
  isUnmeteredUser: async () => false,
  shouldBlockForTrialExpiry: () => false,
  decideCredit: () => ({ blocked: false }),
}));
vi.mock("../ledger.js", () => ({
  resolveBillingAccountId: async () => state.account,
  getAccountGateState: async () => ({
    balanceCredits: 100,
    plan: "payg",
    trialEndsAt: null,
    hasPurchased: true,
  }),
}));
vi.mock("../metered-usage.js", () => ({
  getBillingPolicy: async () => ({ enforcementMode: state.mode }),
}));
vi.mock("../org-billing.js", () => ({
  companyBalanceRefusal: async () => null,
  companyRefusalContext: async () => ({}),
}));

import { standaloneCreditGate, standaloneCreditRefusal } from "../standalone-gate.js";

function harness() {
  const ensureUserBillingAccount = vi.fn(async () => {});
  const fastify = {
    db: {},
    log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
    ensureUserBillingAccount,
  };
  const sent: { status?: number; body?: Record<string, unknown> } = {};
  const reply = {
    status(n: number) {
      sent.status = n;
      return reply;
    },
    send(b: Record<string, unknown>) {
      sent.body = b;
      return reply;
    },
  };
  return { fastify, reply, sent, ensureUserBillingAccount };
}

describe("standaloneCreditGate with no billing account", () => {
  beforeEach(() => {
    state.account = null;
    state.mode = "enforce";
  });

  it("refuses with 503 billing_unavailable when provisioning still leaves no account", async () => {
    const h = harness();
    const ok = await standaloneCreditGate(h.fastify as never, h.reply as never, "u1", null, 5);
    expect(ok).toBe(false);
    expect(h.ensureUserBillingAccount).toHaveBeenCalledWith("u1");
    expect(h.sent.status).toBe(503);
    expect(h.sent.body?.error).toBe("billing_unavailable");
    expect(typeof h.sent.body?.message).toBe("string");
  });

  it("refuses the same way when billing is not enforced (the work would run unmetered)", async () => {
    state.mode = "observe";
    const h = harness();
    const refusal = await standaloneCreditRefusal(h.fastify as never, "u1", null, 5);
    expect(refusal?.error).toBe("billing_unavailable");
  });

  it("lets the work through once an account exists", async () => {
    state.account = { accountId: "acc-1", ownerType: "user" };
    const h = harness();
    const ok = await standaloneCreditGate(h.fastify as never, h.reply as never, "u1", null, 5);
    expect(ok).toBe(true);
    expect(h.sent.status).toBeUndefined();
  });
});
