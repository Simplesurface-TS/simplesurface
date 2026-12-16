/**
 * Period helpers — fiscal-year jurisdiction logic.
 *
 * Per spec §7 + units/period.ts:
 *   - US: federal FY runs Oct–Sep; FY label = year FY ENDS (FY2025 = Oct 1 2024 – Sep 30 2025)
 *   - IN: government FY runs Apr–Mar; FY label = year FY ENDS (FY2025 = Apr 1 2024 – Mar 31 2025)
 *   - JP: standard FY runs Apr–Mar; FY label = year FY STARTS (FY2025 = Apr 1 2025 – Mar 31 2026)
 *   - EU: typically Jan–Dec; FY label = calendar year (FY2025 = Jan 1 2025 – Dec 31 2025)
 */

import { describe, expect, it } from "vitest";

import { fiscalYearEnd, fiscalYearStart, periodToIsoRange, renderPeriod } from "../period.js";

describe("fiscalYearStart / fiscalYearEnd", () => {
  it("US FY2025 = Oct 1 2024 – Sep 30 2025", () => {
    expect(fiscalYearStart(2025, "US")).toBe("2024-10-01");
    expect(fiscalYearEnd(2025, "US")).toBe("2025-09-30");
  });

  it("IN FY2025 = Apr 1 2024 – Mar 31 2025", () => {
    expect(fiscalYearStart(2025, "IN")).toBe("2024-04-01");
    expect(fiscalYearEnd(2025, "IN")).toBe("2025-03-31");
  });

  it("JP FY2025 = Apr 1 2025 – Mar 31 2026 (label matches start year)", () => {
    expect(fiscalYearStart(2025, "JP")).toBe("2025-04-01");
    expect(fiscalYearEnd(2025, "JP")).toBe("2026-03-31");
  });

  it("EU FY2025 = Jan 1 2025 – Dec 31 2025 (calendar)", () => {
    expect(fiscalYearStart(2025, "EU")).toBe("2025-01-01");
    expect(fiscalYearEnd(2025, "EU")).toBe("2025-12-31");
  });

  it("default jurisdiction is EU (calendar year)", () => {
    expect(fiscalYearStart(2025)).toBe("2025-01-01");
    expect(fiscalYearEnd(2025)).toBe("2025-12-31");
  });
});

describe("periodToIsoRange", () => {
  it("instant kind expands from a single timestamp", () => {
    expect(periodToIsoRange({ kind: "instant", at: "2025-04-01T00:00:00Z" })).toEqual({
      from: "2025-04-01T00:00:00Z",
      to: "2025-04-01T00:00:00Z",
    });
  });

  it("range kind passes through", () => {
    expect(periodToIsoRange({ kind: "range", from: "2025-01-01", to: "2025-12-31" })).toEqual({
      from: "2025-01-01",
      to: "2025-12-31",
    });
  });

  it("fiscal full-year IN", () => {
    expect(periodToIsoRange({ kind: "fiscal", year: 2025, jurisdiction: "IN" })).toEqual({
      from: "2024-04-01",
      to: "2025-03-31",
    });
  });

  it("fiscal Q1 IN = Apr–Jun (calendar)", () => {
    const r = periodToIsoRange({ kind: "fiscal", year: 2025, quarter: 1, jurisdiction: "IN" });
    expect(r.from).toBe("2024-04-01");
    expect(r.to).toBe("2024-06-30");
  });

  it("fiscal Q3 US = Apr–Jun (calendar; FY25 starts Oct 1 2024, Q3 = Apr–Jun 2025)", () => {
    const r = periodToIsoRange({ kind: "fiscal", year: 2025, quarter: 3, jurisdiction: "US" });
    expect(r.from).toBe("2025-04-01");
    expect(r.to).toBe("2025-06-30");
  });
});

describe("renderPeriod", () => {
  it("instant renders as date prefix", () => {
    expect(renderPeriod({ kind: "instant", at: "2025-04-01T00:00:00Z" })).toBe("2025-04-01");
  });

  it("range renders as 'from — to'", () => {
    expect(renderPeriod({ kind: "range", from: "2025-01-01", to: "2025-12-31" })).toBe(
      "2025-01-01 — 2025-12-31"
    );
  });

  it("fiscal full-year IN renders as 'FY25 (IN)'", () => {
    expect(renderPeriod({ kind: "fiscal", year: 2025, jurisdiction: "IN" })).toBe("FY25 (IN)");
  });

  it("fiscal Q3 IN renders as 'Q3 FY25 (IN)'", () => {
    expect(renderPeriod({ kind: "fiscal", year: 2025, quarter: 3, jurisdiction: "IN" })).toBe(
      "Q3 FY25 (IN)"
    );
  });

  it("fiscal without jurisdiction renders bare", () => {
    expect(renderPeriod({ kind: "fiscal", year: 2025 })).toBe("FY25");
  });
});
