import { describe, expect, it } from "vitest";
import { DEFAULT_CREDIT_VALUE_USD, estimateCreditsForCost } from "../metered-usage-math.js";

describe("metered usage credit conversion", () => {
  it("converts provider USD cost to margin-inclusive credits", () => {
    const estimate = estimateCreditsForCost(1, {
      marginPct: 20,
      creditValueUsd: DEFAULT_CREDIT_VALUE_USD,
    });

    expect(estimate.providerCostUsd).toBe(1);
    expect(estimate.customerCostUsd).toBe(1.2);
    // $1.20 customer cost at the $0.10 flat credit = 12 credits.
    expect(estimate.credits).toBe(12);
  });

  it("rounds tiny positive customer costs up to one credit", () => {
    const estimate = estimateCreditsForCost(0.0001, {
      marginPct: 20,
      creditValueUsd: DEFAULT_CREDIT_VALUE_USD,
    });

    expect(estimate.customerCostUsd).toBeGreaterThan(0);
    expect(estimate.credits).toBe(1);
  });

  it("does not charge for zero or invalid provider cost", () => {
    expect(
      estimateCreditsForCost(0, { marginPct: 20, creditValueUsd: DEFAULT_CREDIT_VALUE_USD }).credits
    ).toBe(0);
    expect(
      estimateCreditsForCost(Number.NaN, {
        marginPct: 20,
        creditValueUsd: DEFAULT_CREDIT_VALUE_USD,
      }).credits
    ).toBe(0);
  });
});
