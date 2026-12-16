import { describe, it, expect } from "vitest";
import {
  USD_PER_CREDIT,
  formatBalanceUsd,
  formatDollars,
  formatSpentUsd,
  formatUsd,
} from "./money-format";

describe("money-format", () => {
  it("one credit is a dime", () => {
    expect(USD_PER_CREDIT).toBe(0.1);
  });
});

describe("formatUsd", () => {
  it("reads cents under a dollar and dollars from one", () => {
    expect(formatUsd(0.13)).toBe("13¢");
    expect(formatUsd(0.004)).toBe("<1¢");
    expect(formatUsd(0)).toBe("0¢");
    expect(formatUsd(4.82)).toBe("$4.82");
  });

  it("reads 0¢ for a negative or non-finite price", () => {
    expect(formatUsd(-1)).toBe("0¢");
    expect(formatUsd(Number.NaN)).toBe("0¢");
  });
});

describe("formatBalanceUsd — a balance in US dollars", () => {
  it("reads a zero balance as $0.00", () => {
    expect(formatBalanceUsd(0)).toBe("$0.00");
  });

  it("never reads a negative balance below $0.00 (the overdraft is shown apart)", () => {
    expect(formatBalanceUsd(-12)).toBe("$0.00");
  });

  it("rounds to the cent and groups thousands", () => {
    expect(formatBalanceUsd(38)).toBe("$3.80");
    expect(formatBalanceUsd(4000)).toBe("$400.00");
    expect(formatBalanceUsd(123456.78)).toBe("$12,345.68");
    expect(formatBalanceUsd(0.05)).toBe("$0.01"); // half a cent rounds up
  });

  it("never reads $0.00 for a positive balance under one cent", () => {
    expect(formatBalanceUsd(0.04)).toBe("<$0.01");
    expect(formatBalanceUsd(0.0001)).toBe("<$0.01");
  });

  it("treats a missing number as zero", () => {
    expect(formatBalanceUsd(Number.NaN)).toBe("$0.00");
  });
});

describe("formatDollars — a balance the API states in dollars (money M2)", () => {
  it("reads the exact dollars to the cent, never a 10¢ step", () => {
    expect(formatDollars(1.88)).toBe("$1.88");
    expect(formatDollars(1234.5)).toBe("$1,234.50");
  });

  it("zero and below read $0.00; a positive balance under a cent reads <$0.01", () => {
    expect(formatDollars(-0.15)).toBe("$0.00");
    expect(formatDollars(0.003)).toBe("<$0.01");
    expect(formatDollars(Number.NaN)).toBe("$0.00");
  });
});

describe("formatSpentUsd — a spend in dollars and cents", () => {
  it("reads zero as 0¢ and a positive spend under half a cent as <1¢", () => {
    expect(formatSpentUsd(0)).toBe("0¢");
    expect(formatSpentUsd(0.01)).toBe("<1¢");
    expect(formatSpentUsd(-3)).toBe("0¢");
  });

  it("reads cents under a dollar and dollars from one, thousands grouped", () => {
    expect(formatSpentUsd(3)).toBe("30¢");
    expect(formatSpentUsd(12)).toBe("$1.20");
    expect(formatSpentUsd(25000)).toBe("$2,500.00");
  });
});
