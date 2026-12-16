// 2026-09-25 fix batch 3: a table cell's unit comes from its own cell, then its column header /
// caption -- never a neighbouring cell -- and the unit vocabulary covers "Mn Tonnes",
// "million tons" (scale word + bare mass unit) and the IEA's "MBtu" (gas fields only). Fixtures
// are short inline excerpts of the real pages from the 2026-09-24 live run.
import { describe, expect, it } from "vitest";
import { loadPlan, loadRegistry } from "../plan.js";
import { cutPage } from "../cut.js";
import { assembleCandidates } from "../bind.js";
import { checkCandidate } from "../check.js";
import type { Source, PlanField } from "../types.js";

const plan = loadPlan();
const registry = loadRegistry();
const field = (id: string): PlanField => plan.fields.find((f) => f.id === id)!;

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
function pick(text: string, raw: string, fieldId: string, over: Partial<Source> = {}) {
  const source = mkSource(over);
  for (const passage of cutPage(source.id, text)) {
    const c = assembleCandidates(passage, source.convention, registry, {
      title: source.title,
    }).find((x) => x.raw === raw);
    if (c)
      return {
        candidate: c,
        result: checkCandidate(field(fieldId), c, c.bind, passage, source, registry, passage.text),
      };
  }
  throw new Error(`no candidate "${raw}" in fixture`);
}

// S8.txt (kenresearch.com), table 1 -- the run's passages S8-p13 (2022), S8-p16 (2025), S8-p17 (2026).
const S8_TITLE = "Global Packaging Paper Market Share, Companies & Trends Report 2025-2032";
const S8_TABLE = [
  "Market Breakdown Historical Data (2020-2024) • Base Data (2025) • Forecast Data (2026-2032)",
  "",
  "| Year | Market Size (USD Mn) | YoY Growth (%) | Containerboard Volume (Mn Tonnes) | Sack & Other Kraft Volume (Mn Tonnes) | Blended ASP (USD/Tonne) | Period |",
  "| --- | --- | --- | --- | --- | --- | --- |",
  "| 2022 | $128,800 Mn | +5.5% | 204.4 | 12.1 | $#% | Forecast |",
  "| 2025 | $137,100 Mn | +3.5% | 210.3 | 13.0 | $#% | Forecast |",
  "| 2026 | $143,400 Mn | +4.6% | 215.4 | 13.5 | $#% | Forecast |",
].join("\n");

describe("a table cell's unit: own cell, then its column header -- never a neighbouring cell", () => {
  it("S8-p13: 204.4 under 'Containerboard Volume (Mn Tonnes)' is 204.4 Mt, not '%' from the '$#%' cell", () => {
    const { candidate, result } = pick(S8_TABLE, "204.4", "market.demand:demand:2022", {
      title: S8_TITLE,
    });
    expect(candidate.bind.unit).toMatchObject({ state: "bound", token: "tonnes", via: "header" });
    expect(candidate.bind.scale).toEqual({ word: "Mn", factor: 1_000_000 });
    expect(result.dims.unit.state).toBe("ok");
    expect(result.convertedValue).toBe(204.4);
    // period from the row label, region "Global" from the page title; no demand cue word -> amber
    expect(result.dims.period.state).toBe("ok");
    expect(result.dims.region.state).toBe("ok");
    expect(result.outcome).toBe("amber");
  });
  it("S8-p16 (2025) and S8-p17 (2026, a forecast field) are amber at 210.3 / 215.4 Mt", () => {
    const r25 = pick(S8_TABLE, "210.3", "market.demand:demand:2025", { title: S8_TITLE });
    expect([r25.result.outcome, r25.result.convertedValue]).toEqual(["amber", 210.3]);
    const r26 = pick(S8_TABLE, "215.4", "market.demand:demand:2026", { title: S8_TITLE });
    expect([r26.result.outcome, r26.result.convertedValue]).toEqual(["amber", 215.4]);
  });
  it("the same row's 12.1 (sack & kraft column) is not accepted for the 2022 containerboard field as a different year", () => {
    const { result } = pick(S8_TABLE, "12.1", "market.demand:demand:2025", { title: S8_TITLE });
    expect(result.dims.period.state).toBe("mismatch");
  });
});

describe("unit vocabulary", () => {
  it("'Mn tonnes' inline converts via the scale word (S8-p34: '49.5 Mn tonnes (2025, CEPI countries)')", () => {
    const { result } = pick(
      "Global demand reached 49.5 Mn tonnes in 2025.",
      "49.5",
      "market.demand:demand:2025"
    );
    expect(result.convertedValue).toBe(49.5);
    expect(result.dims.unit.state).toBe("ok");
  });
  it("'million tons' converts, and still counts as short tons on a US page", () => {
    expect(
      pick("Global demand reached 205 million tons in 2024.", "205", "market.demand:demand:2024")
        .result.convertedValue
    ).toBe(205);
    const us = pick(
      "Global demand reached 205 million tons in 2024.",
      "205",
      "market.demand:demand:2024",
      { host: "data.example.gov" }
    );
    expect(us.result.dims.unit.state).toBe("mismatch");
  });
  it("'Mn Tonnes' converts to kt for a trade-volume field (the plan's kt/thousand tonnes)", () => {
    const { result } = pick(
      "Europe's exports to Asia reached 1.2 Mn tonnes in 2025.",
      "1.2",
      "market.trade:eu_asia:volume"
    );
    expect(result.dims.unit.state).toBe("ok");
    expect(result.convertedValue).toBe(1200);
  });
  it("S18-p40: 'USD 16/MBtu in Q2 2026' -- MBtu is a gas unit; the value confirms at 16", () => {
    const text =
      "In Europe, TTF spot prices rose by 32% y-o-y to an average close to USD 16/MBtu in Q2 2026 – their highest Q2 levels since 2022.";
    const { candidate, result } = pick(text, "16", "market.energy:gas:Q2 2026");
    expect(candidate.bind.unit).toMatchObject({ state: "bound", token: "MBtu" }); // was "%" from "32%"
    expect(result.outcome).toBe("confirmed");
    expect(result.convertedValue).toBe(16);
  });
  it("MBtu is not a unit for any non-gas field", () => {
    const { result } = pick(
      "Global demand reached 16 MBtu in 2024.",
      "16",
      "market.demand:demand:2024"
    );
    expect(result.dims.unit.state).toBe("mismatch");
  });
});
