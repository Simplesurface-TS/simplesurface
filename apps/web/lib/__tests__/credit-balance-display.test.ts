import { describe, expect, it } from "vitest";
import { formatBalanceDisplay } from "../credit-balance-display";

describe("formatBalanceDisplay", () => {
  it("passes a non-negative balance through unchanged, with no overage", () => {
    expect(formatBalanceDisplay(42)).toEqual({ display: 42, overage: null });
    expect(formatBalanceDisplay(0)).toEqual({ display: 0, overage: null });
  });

  it("clamps a negative balance to 0 for display and surfaces the overage amount", () => {
    expect(formatBalanceDisplay(-1)).toEqual({ display: 0, overage: 1 });
    expect(formatBalanceDisplay(-17)).toEqual({ display: 0, overage: 17 });
  });
});
