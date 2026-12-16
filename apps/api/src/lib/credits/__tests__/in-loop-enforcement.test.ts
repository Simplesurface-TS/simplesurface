/**
 * The per-stage budget check (redesign PR-5). (The per-round credit ceiling, shouldStopForCredits, was dead code and
 * is gone: under the agreed billing rule a running answer finishes even past a zero balance, and only the next run is
 * refused. See lib/credits/enforcement.ts.)
 */

import { describe, expect, it } from "vitest";
import { STAGE_OVERAGE_GRACE_CREDITS, shouldStopForStageBudget } from "../enforcement.js";

describe("shouldStopForStageBudget (PR-5)", () => {
  it("stops once stage accrual reaches quote + grace (bounded overshoot)", () => {
    const quote = 5;
    const ceiling = quote + STAGE_OVERAGE_GRACE_CREDITS;
    expect(
      shouldStopForStageBudget({ stageQuoteCredits: quote, stageAccruedCredits: ceiling - 1 })
    ).toBe(false);
    expect(
      shouldStopForStageBudget({ stageQuoteCredits: quote, stageAccruedCredits: ceiling })
    ).toBe(true);
    expect(
      shouldStopForStageBudget({ stageQuoteCredits: quote, stageAccruedCredits: ceiling + 50 })
    ).toBe(true);
  });

  it("a stage well within its quote keeps running", () => {
    expect(shouldStopForStageBudget({ stageQuoteCredits: 8, stageAccruedCredits: 3 })).toBe(false);
  });

  it("honors the quote in EVERY mode (it is a product contract, not a billing gate)", () => {
    // Unlike a billing gate, there is no enforcementMode/unmetered escape
    // hatch — the analyst approved N credits for this stage, so the bound holds
    // regardless of billing configuration.
    expect(shouldStopForStageBudget({ stageQuoteCredits: 2, stageAccruedCredits: 10 })).toBe(true);
  });

  it("respects an explicit grace override", () => {
    expect(
      shouldStopForStageBudget({ stageQuoteCredits: 5, stageAccruedCredits: 6, graceCredits: 0 })
    ).toBe(true);
    expect(
      shouldStopForStageBudget({ stageQuoteCredits: 5, stageAccruedCredits: 6, graceCredits: 2 })
    ).toBe(false);
  });
});
