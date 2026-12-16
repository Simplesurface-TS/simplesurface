import { describe, expect, it } from "vitest";
import {
  GRACE_CREDITS,
  LOW_BALANCE_MULTIPLIER,
  decideCredit,
  decideSeatCap,
  isTrialExpired,
  isUnmeteredRole,
  shouldBlockForTrialExpiry,
} from "../enforcement.js";

describe("isUnmeteredRole — admin/internal accounts bypass every spend gate", () => {
  it("is true for an admin (either signal)", () => {
    expect(isUnmeteredRole("admin", false)).toBe(true);
    expect(isUnmeteredRole("user", true)).toBe(true);
    expect(isUnmeteredRole("admin", true)).toBe(true);
  });

  it("is false for a normal (non-admin) user", () => {
    expect(isUnmeteredRole("user", false)).toBe(false);
    expect(isUnmeteredRole("member", null)).toBe(false);
  });

  it("is false for a nullish role + isAdmin (unknown user)", () => {
    expect(isUnmeteredRole(null, null)).toBe(false);
    expect(isUnmeteredRole(undefined, undefined)).toBe(false);
  });
});

describe("decideCredit — pure decision matrix", () => {
  it("mode=off always allows, even at zero balance", () => {
    expect(decideCredit({ mode: "off", balance: 0, required: 10 }).decision).toBe("allow");
    expect(decideCredit({ mode: "off", balance: 0, required: 10 }).blocked).toBe(false);
  });

  it("no account (balance=null) always allows — never strand on our provisioning gap", () => {
    expect(decideCredit({ mode: "enforce", balance: null, required: 10 }).decision).toBe("allow");
    expect(decideCredit({ mode: "warn", balance: null, required: 999 }).blocked).toBe(false);
  });

  it("enforce: blocks when balance is below requirement beyond the grace buffer", () => {
    const r = decideCredit({ mode: "enforce", balance: 0, required: GRACE_CREDITS + 20 });
    expect(r.decision).toBe("block");
    expect(r.blocked).toBe(true);
  });

  it("enforce: within the grace buffer, allows with an insufficient warning (not blocked)", () => {
    // balance just inside grace: required - GRACE <= balance < required
    const required = 20;
    const balance = required - 1; // 19, and 19 >= 20 - 10
    const r = decideCredit({ mode: "enforce", balance, required });
    expect(r.decision).toBe("warn_insufficient");
    expect(r.blocked).toBe(false);
  });

  it("warn: never blocks even when far short", () => {
    const r = decideCredit({ mode: "warn", balance: 0, required: 100 });
    expect(r.decision).toBe("warn_insufficient");
    expect(r.blocked).toBe(false);
  });

  it("warn_low: affordable now but within LOW_BALANCE_MULTIPLIER × cost", () => {
    const required = 10;
    const balance = required * LOW_BALANCE_MULTIPLIER - 1; // 29, affordable but low
    const r = decideCredit({ mode: "enforce", balance, required });
    expect(r.decision).toBe("warn_low");
    expect(r.blocked).toBe(false);
  });

  it("allow: comfortable balance", () => {
    const r = decideCredit({ mode: "enforce", balance: 200, required: 10 });
    expect(r.decision).toBe("allow");
    expect(r.blocked).toBe(false);
  });
});

describe("decideSeatCap — per-seat org cap (Phase 5)", () => {
  it("no cap set → always allows", () => {
    expect(decideSeatCap({ mode: "enforce", required: 10, seatCap: null, seatSpent: 999 })).toEqual(
      {
        decision: "allow",
        blocked: false,
      }
    );
  });

  it("mode=off → allows even over cap", () => {
    expect(decideSeatCap({ mode: "off", required: 10, seatCap: 20, seatSpent: 20 })).toEqual({
      decision: "allow",
      blocked: false,
    });
  });

  it("within cap → allows", () => {
    // 50 spent + 10 = 60 <= 100
    expect(
      decideSeatCap({ mode: "enforce", required: 10, seatCap: 100, seatSpent: 50 }).blocked
    ).toBe(false);
  });

  it("enforce: blocks when this run would exceed the cap", () => {
    // 95 spent + 10 = 105 > 100
    const r = decideSeatCap({ mode: "enforce", required: 10, seatCap: 100, seatSpent: 95 });
    expect(r.decision).toBe("block");
    expect(r.blocked).toBe(true);
  });

  it("warn: over cap warns but does not block", () => {
    const r = decideSeatCap({ mode: "warn", required: 10, seatCap: 100, seatSpent: 95 });
    expect(r.decision).toBe("warn_seat_cap");
    expect(r.blocked).toBe(false);
  });

  it("exact-fit run is allowed (boundary)", () => {
    // 90 + 10 = 100, not > 100
    expect(
      decideSeatCap({ mode: "enforce", required: 10, seatCap: 100, seatSpent: 90 }).blocked
    ).toBe(false);
  });
});

describe("isTrialExpired — trial 14-day time hard-stop (pure)", () => {
  const NOW = new Date("2026-06-16T00:00:00.000Z");
  const EXPIRED = new Date("2026-06-10T00:00:00.000Z"); // before NOW
  const FUTURE = new Date("2026-06-30T00:00:00.000Z"); // after NOW

  it("an expired trial is expired even if credits remain (time, not budget)", () => {
    expect(isTrialExpired({ plan: "trial", trialEndsAt: EXPIRED, now: NOW })).toBe(true);
  });

  it("a trial still inside its window is not expired", () => {
    expect(isTrialExpired({ plan: "trial", trialEndsAt: FUTURE, now: NOW })).toBe(false);
  });

  it("non-trial plans ignore trialEndsAt entirely", () => {
    expect(isTrialExpired({ plan: "individual", trialEndsAt: EXPIRED, now: NOW })).toBe(false);
    expect(isTrialExpired({ plan: "promax", trialEndsAt: EXPIRED, now: NOW })).toBe(false);
    expect(isTrialExpired({ plan: null, trialEndsAt: EXPIRED, now: NOW })).toBe(false);
  });

  it("a trial with no trialEndsAt is never time-expired", () => {
    expect(isTrialExpired({ plan: "trial", trialEndsAt: null, now: NOW })).toBe(false);
    expect(isTrialExpired({ plan: "trial", trialEndsAt: undefined, now: NOW })).toBe(false);
  });

  it("accepts an ISO string trialEndsAt (not just Date)", () => {
    expect(isTrialExpired({ plan: "trial", trialEndsAt: EXPIRED.toISOString(), now: NOW })).toBe(
      true
    );
  });

  it("an invalid timestamp string is treated as no window (never false-block)", () => {
    expect(isTrialExpired({ plan: "trial", trialEndsAt: "not-a-date", now: NOW })).toBe(false);
  });

  it("the boundary instant itself is not expired (strictly after)", () => {
    expect(isTrialExpired({ plan: "trial", trialEndsAt: NOW, now: NOW })).toBe(false);
  });
});

describe("shouldBlockForTrialExpiry — purchaser carve-out (M1-A paid-but-blocked trap)", () => {
  const NOW = new Date("2026-06-16T00:00:00.000Z");
  const EXPIRED = new Date("2026-06-10T00:00:00.000Z"); // before NOW
  const FUTURE = new Date("2026-06-30T00:00:00.000Z"); // after NOW

  it("blocks an expired trial that has NEVER purchased", () => {
    expect(
      shouldBlockForTrialExpiry({
        plan: "trial",
        trialEndsAt: EXPIRED,
        hasPurchased: false,
        now: NOW,
      })
    ).toBe(true);
  });

  it("does NOT block an expired trial that HAS purchased (a purchaser is not a trial user)", () => {
    expect(
      shouldBlockForTrialExpiry({
        plan: "trial",
        trialEndsAt: EXPIRED,
        hasPurchased: true,
        now: NOW,
      })
    ).toBe(false);
  });

  it("does not block a fresh (in-window) trial regardless of purchase state", () => {
    expect(
      shouldBlockForTrialExpiry({
        plan: "trial",
        trialEndsAt: FUTURE,
        hasPurchased: false,
        now: NOW,
      })
    ).toBe(false);
    expect(
      shouldBlockForTrialExpiry({
        plan: "trial",
        trialEndsAt: FUTURE,
        hasPurchased: true,
        now: NOW,
      })
    ).toBe(false);
  });

  it("never blocks a non-trial plan (purchase state is moot)", () => {
    expect(
      shouldBlockForTrialExpiry({
        plan: "individual",
        trialEndsAt: EXPIRED,
        hasPurchased: false,
        now: NOW,
      })
    ).toBe(false);
  });
});
