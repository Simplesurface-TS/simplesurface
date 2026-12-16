/**
 * Period helpers — fiscal-year jurisdiction logic + ISO range expansion
 * + display rendering. Per `docs/SPRINT_16_PREDICATE_VOCABULARY.md` §7.
 *
 * Fiscal-period jurisdiction conventions (from spec §3 Period type):
 *   - US: federal fiscal year runs Oct–Sep. FY2025 = Oct 1 2024 – Sep 30 2025.
 *   - IN: government fiscal year runs Apr–Mar. FY2025 = Apr 1 2024 – Mar 31 2025.
 *   - JP: standard fiscal year runs Apr–Mar. FY2025 = Apr 1 2025 – Mar 31 2026.
 *     (JP convention: FY label = the calendar year the FY *starts*.)
 *   - EU: typically Jan–Dec but varies. Default to calendar year.
 */

import type { Period } from "../types.js";

type Jurisdiction = "US" | "IN" | "EU" | "JP";

interface FiscalConvention {
  /** Month (1-indexed) the fiscal year begins. */
  startMonth: number;
  /**
   * Whether the FY label refers to the calendar year the FY ENDS (US, IN
   * follow this convention) or STARTS (JP follows this). For EU, the
   * label aligns with the calendar year (Jan–Dec).
   */
  labelMatchesEndYear: boolean;
}

const FISCAL_CONVENTIONS: Record<Jurisdiction, FiscalConvention> = {
  US: { startMonth: 10, labelMatchesEndYear: true },
  IN: { startMonth: 4, labelMatchesEndYear: true },
  JP: { startMonth: 4, labelMatchesEndYear: false },
  EU: { startMonth: 1, labelMatchesEndYear: true },
};

/**
 * Compute the calendar-date start of a fiscal year for a given
 * jurisdiction. Returns ISO 8601 date string (YYYY-MM-DD).
 *
 * Example: fiscalYearStart(2025, "IN") → "2024-04-01"
 *          (FY25 IN runs Apr 1 2024 – Mar 31 2025; label matches end year)
 */
export function fiscalYearStart(year: number, jurisdiction: Jurisdiction = "EU"): string {
  const conv = FISCAL_CONVENTIONS[jurisdiction];
  const startYear = conv.labelMatchesEndYear ? year - 1 : year;
  // Default month 1 (Jan) when jurisdiction doesn't shift; otherwise the
  // fiscal start month.
  const startMonth = conv.startMonth === 1 ? 1 : conv.startMonth;
  // For Jan-start jurisdictions (EU default), FY label = calendar year.
  if (conv.startMonth === 1) {
    return `${year}-01-01`;
  }
  return `${startYear}-${pad2(startMonth)}-01`;
}

/**
 * Compute the calendar-date end (inclusive) of a fiscal year. Returns
 * ISO 8601 date string.
 */
export function fiscalYearEnd(year: number, jurisdiction: Jurisdiction = "EU"): string {
  const conv = FISCAL_CONVENTIONS[jurisdiction];
  if (conv.startMonth === 1) {
    return `${year}-12-31`;
  }
  // End month = startMonth - 1; end year depends on labelMatchesEndYear
  const endMonth = conv.startMonth === 1 ? 12 : conv.startMonth - 1;
  const endYear = conv.labelMatchesEndYear ? year : year + 1;
  // Last day of endMonth — handle Feb specially (28/29). For our four
  // jurisdictions, endMonth is one of Sep, Mar, Dec, so Feb edge case
  // never fires, but the helper handles it for completeness.
  const lastDay = new Date(endYear, endMonth, 0).getDate();
  return `${endYear}-${pad2(endMonth)}-${pad2(lastDay)}`;
}

/**
 * Convert a Period to an ISO range `{ from, to }`. Used by repository
 * queries that filter by overlapping period.
 */
export function periodToIsoRange(period: Period): { from: string; to: string } {
  switch (period.kind) {
    case "instant":
      return { from: period.at, to: period.at };
    case "range":
      return { from: period.from, to: period.to };
    case "fiscal": {
      const j = period.jurisdiction ?? "EU";
      // Quarter-aware expansion when quarter is set; otherwise the full FY.
      if (period.quarter !== undefined) {
        return fiscalQuarterRange(period.year, period.quarter, j);
      }
      return {
        from: fiscalYearStart(period.year, j),
        to: fiscalYearEnd(period.year, j),
      };
    }
  }
}

/**
 * Render a Period for display. Examples:
 *   - { kind: 'fiscal', year: 2025, jurisdiction: 'IN' } → "FY25 (IN)"
 *   - { kind: 'fiscal', year: 2025, quarter: 3, jurisdiction: 'IN' } → "Q3 FY25 (IN)"
 *   - { kind: 'range', from: '2025-01-01', to: '2025-12-31' } → "2025-01-01 — 2025-12-31"
 *   - { kind: 'instant', at: '2025-04-01T00:00:00Z' } → "2025-04-01"
 */
export function renderPeriod(period: Period): string {
  switch (period.kind) {
    case "instant":
      return period.at.split("T")[0] ?? period.at;
    case "range":
      return `${period.from} — ${period.to}`;
    case "fiscal": {
      const yearLabel = `FY${String(period.year).slice(-2)}`;
      const j = period.jurisdiction ? ` (${period.jurisdiction})` : "";
      if (period.quarter !== undefined) {
        return `Q${period.quarter} ${yearLabel}${j}`;
      }
      return `${yearLabel}${j}`;
    }
  }
}

/**
 * Helper: ISO range for fiscal Q1–Q4 of a given fiscal year +
 * jurisdiction. Each quarter spans 3 months.
 */
function fiscalQuarterRange(
  year: number,
  quarter: 1 | 2 | 3 | 4,
  jurisdiction: Jurisdiction
): { from: string; to: string } {
  const fyStart = fiscalYearStart(year, jurisdiction);
  const [yyStart, mmStart] = fyStart.split("-").map(Number) as [number, number, number];
  const offsetMonths = (quarter - 1) * 3;
  const qStartMonth0 = mmStart - 1 + offsetMonths; // 0-indexed for Date constructor
  const qStart = new Date(yyStart, qStartMonth0, 1);
  const qEnd = new Date(yyStart, qStartMonth0 + 3, 0); // last day of quarter end month
  return {
    from: `${qStart.getFullYear()}-${pad2(qStart.getMonth() + 1)}-${pad2(qStart.getDate())}`,
    to: `${qEnd.getFullYear()}-${pad2(qEnd.getMonth() + 1)}-${pad2(qEnd.getDate())}`,
  };
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}
