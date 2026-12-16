// F5a (2026-09-25): forecast wording must not fill a field that wants an actual figure. The
// failure: gas Q3 2026 (a non-forecast, current-period field) was filled with 60 EUR/MWh from
// pages/S84.txt, a Goldman Sachs page dated 21 July 2026 whose own table row is a forecast ("TTF
// Price Forecast (Bal 3Q26)") -- the rest of Q3 2026 had not happened yet. Fixtures below are the
// real S84 table row (2026-09-25T04-26-14-632Z-live run, passage S84-p4) and the real S8 table
// (Ken Research, pages/S8.txt), whose "Period" column says "Forecast" on every row 2020-2032
// alike, including years long past on its own page date (2026-08-17).
import { describe, expect, it } from "vitest";
import { loadPlan, loadRegistry } from "../plan.js";
import { cutPage } from "../cut.js";
import { assembleCandidates } from "../bind.js";
import { checkCandidate } from "../check.js";
import type { Source } from "../types.js";

const plan = loadPlan();
const registry = loadRegistry();

function mkSource(over: Partial<Source> = {}): Source {
  return {
    id: "S1",
    url: "https://example.com/p",
    title: "Test page",
    host: "example.com",
    tier: 4,
    format: "html",
    exaPublished: null,
    textDate: null,
    pageDate: null,
    pageDateFrom: "none",
    chars: 0,
    readInFull: true,
    convention: "dot-decimal",
    contentSha256: "",
    via: "lap1",
    readMs: 0,
    fetchedAt: "2026-09-24T00:00:00Z",
    ...over,
  };
}
function pick(text: string, raw: string, fieldId: string, sourceOver: Partial<Source> = {}) {
  const source = mkSource(sourceOver);
  for (const passage of cutPage(source.id, text)) {
    const c = assembleCandidates(passage, source.convention, registry, {
      title: source.title,
    }).find((x) => x.raw === raw);
    if (c)
      return {
        candidate: c,
        result: checkCandidate(
          plan.fields.find((f) => f.id === fieldId)!,
          c,
          c.bind,
          passage,
          source,
          registry,
          passage.text
        ),
      };
  }
  throw new Error(`no candidate "${raw}" in fixture`);
}

// The real S84 table (Finvaulta/Goldman Sachs, dated 21 July 2026): passage S84-p4 in the live run.
const S84_TABLE = [
  "We raise our near-term TTF and JKM forecasts",
  "",
  "| Metric | Estimate | Context |",
  "| --- | --- | --- |",
  "| TTF Price Forecast (Bal 3Q26) | 60 EUR/MWh | Raised from 41 EUR/MWh |",
].join("\n");

describe("F5a: the real S84 case -- a forecast value rejected for the non-forecast, current-period Q3 2026 field", () => {
  it("page dated 21 July 2026 (before Q3 2026 ends) -- period mismatch, rejected", () => {
    const { candidate, result } = pick(S84_TABLE, "60", "market.energy:gas:Q3 2026", {
      pageDate: "2026-07-21",
      title: "Goldman Sachs Raises TTF Gas Price Forecast (July 2026) | Finvaulta",
    });
    expect(candidate.bind.forecast).toBe("forecast");
    expect(result.dims.period.state).toBe("mismatch");
    expect(result.reasons.join(" ")).toContain("forecast wording bound on an actual field");
    expect(result.outcome).toBe("rejected");
  });
});

// The real S8 table (Ken Research, dated 2026-08-17): every row's "Period" column says "Forecast",
// 2020 to 2032 alike (units.test.ts/s3-column-header.test.ts carry the same fixture for other
// rules; this file only exercises F5a's own new period/forecast rule on it).
const S8_TABLE = [
  "Market Breakdown Historical Data (2020-2024) • Base Data (2025) • Forecast Data (2026-2032)",
  "",
  "| Year | Market Size (USD Mn) | YoY Growth (%) | Containerboard Volume (Mn Tonnes) | Sack & Other Kraft Volume (Mn Tonnes) | Blended ASP (USD/Tonne) | Period |",
  "| --- | --- | --- | --- | --- | --- | --- |",
  "| 2025 | $137,100 Mn | +3.5% | 210.3 | 13.0 | $#% | Forecast |",
  "| 2026 | $143,400 Mn | +4.6% | 215.4 | 13.5 | $#% | Forecast |",
].join("\n");
const S8_TITLE = "Global Packaging Paper Market Share, Companies & Trends Report 2025-2032";
const S8_OVER = { pageDate: "2026-08-17", title: S8_TITLE };

describe("F5a: the real S8 case -- a past-year row's own 'Forecast' period-column cell does not reject it", () => {
  it("2025 (an actual field) is unchanged: still 'ok' on period, still amber (not rejected) -- the row's period already ended before the page date", () => {
    const before = pick(S8_TABLE, "210.3", "market.demand:demand:2025", S8_OVER);
    expect(before.candidate.bind.forecast).toBe("forecast"); // the row-wide scan (F5a) does see it...
    expect(before.result.dims.period.state).toBe("ok"); // ...but it does not reject, because 2025 had already closed by 2026-08-17
    expect(before.result.outcome).toBe("amber"); // unchanged from before F5a (still amber on measure, no demand cue in this column)
    expect(before.result.reasons.join(" ")).not.toContain("F5a");
  });

  it("2026 (a forecast field) is unaffected either way -- forecast fields are exempt from this rule", () => {
    const r = pick(S8_TABLE, "215.4", "market.demand:demand:2026", S8_OVER);
    expect(r.candidate.bind.forecast).toBe("forecast");
    expect(r.result.reasons.join(" ")).not.toContain(
      "forecast field with no bound forecast marker"
    );
    expect(r.result.outcome).not.toBe("rejected");
  });
});

describe("F5a: wording coverage -- plural, phrasal and 'Bal' + quarter markers", () => {
  it("'raised its forecasts' (plural) on an actual field, page dated before the period ends, mismatches", () => {
    const r = pick(
      "Analysts raised their TTF forecasts to 45 EUR/MWh for Q2 2026.",
      "45",
      "market.energy:gas:Q2 2026",
      { pageDate: "2026-01-01" }
    );
    expect(r.result.dims.period.state).toBe("mismatch");
  });
  it("'balance of the year' phrasing on an actual field (2025), page dated mid-year, mismatches", () => {
    const r = pick(
      "Demand for the balance of the year is projected at 44.0 Mt in 2025.",
      "44.0",
      "market.demand:demand:2025",
      { pageDate: "2025-06-01" }
    );
    expect(r.result.dims.period.state).toBe("mismatch");
  });
});
