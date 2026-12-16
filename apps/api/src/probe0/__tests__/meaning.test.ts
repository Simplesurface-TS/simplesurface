// 2026-09-25 fix batch 4: ambiguity is counted by meaning (alias groups), not by alias word --
// region, measure cue and currency -- plus R1 (a table row keeps its column headers when its cell
// count matches and the number's own cell is not "-"). Fixtures: short inline excerpts of the real
// pages from the 2026-09-24 live run.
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

// S17.txt (focus-economics.com), passage S17-p4 -- shown to the T9 pointer at lap 1 and lap 2a.
const S17_TITLE = "Natural Gas EU: Charts, Forecasts & News - FocusEconomics";
const S17_TABLE = [
  "## European TTF Natural Gas (prices in US$/MMBtu, aop)",
  "",
  "| | Q1 2024 | Q2 2024 | Q3 2024 | Q4 2024 | Q1 2025 | Q2 2025 | Q3 2025 | Q4 2025 | Q1 2026 | Q2 2026 | Q3 2026 | Q4 2026 |",
  "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  "| European TTF Natural Gas | - | - | 11.49 | 13.55 | 14.42 | 11.87 | 11.31 | 10.26 | 13.67 | 15.60 | - | - |",
].join("\n");

describe("R1 + alias groups: S17-p4, FocusEconomics' quarterly TTF row", () => {
  const cases: [string, string][] = [
    ["market.energy:gas:Q2 2025", "11.87"],
    ["market.energy:gas:Q3 2025", "11.31"],
    ["market.energy:gas:Q4 2025", "10.26"],
    ["market.energy:gas:Q1 2026", "13.67"],
    ["market.energy:gas:Q2 2026", "15.60"],
  ];
  for (const [fieldId, raw] of cases) {
    it(`${raw} is accepted for ${fieldId.split(":").pop()} (was rejected: "-" cells voided every header; "TTF" + "Natural Gas" counted as two cues)`, () => {
      const { candidate, result } = pick(S17_TABLE, raw, fieldId, { title: S17_TITLE });
      expect(candidate.bind.period.state).toBe("bound");
      expect(result.dims.period.state).toBe("ok");
      expect(result.dims.region.state).toBe("ok"); // row label "European"
      expect(result.dims.unit.state).toBe("ok"); // caption "US$/MMBtu"
      expect(result.dims.currency.state).toBe("ok");
      expect(result.dims.measure.state).not.toBe("ambiguous");
      expect(result.outcome).toBe("amber"); // no level/price sub-type pattern in a bare table cell
      expect(result.convertedValue).toBe(Number(raw));
    });
  }
  it("a value is never read from a neighbouring column: 11.87 is not Q3 2025", () => {
    expect(
      pick(S17_TABLE, "11.87", "market.energy:gas:Q3 2025", { title: S17_TITLE }).result.dims.period
        .state
    ).toBe("mismatch");
  });
  it("a row whose cell count does NOT match still voids its headers (the shifted-column trap)", () => {
    const shifted = S17_TABLE.replace("| - | - | 11.49", "| - | 11.49"); // one "-" dropped upstream
    const { result } = pick(shifted, "11.87", "market.energy:gas:Q2 2025", { title: S17_TITLE });
    expect(result.outcome).toBe("rejected");
  });
});

describe("ambiguity by meaning, not by alias word", () => {
  it("region: 'Global' + 'worldwide' in one clause are one region (S22.txt used both)", () => {
    const { result } = pick(
      "Global (worldwide) containerboard consumption reached 205 million tons in 2024.",
      "205",
      "market.demand:demand:2024"
    );
    expect(result.dims.region.state).toBe("ok");
    expect(result.outcome).toBe("confirmed");
  });
  it("region: two DIFFERENT regions in one clause are still ambiguous", () => {
    const { result } = pick(
      "Europe and Asia together consumed 80 Mt of containerboard in 2024.",
      "80",
      "market.demand:demand:2024"
    );
    expect(result.dims.region.state).toBe("ambiguous");
  });
  it("measure: 'containerboard demand' + 'consumption' are one concept, not 'two concept cue words'", () => {
    const { result } = pick(
      "Global containerboard demand (consumption) reached 205 million tons in 2024.",
      "205",
      "market.demand:demand:2024"
    );
    expect(result.dims.measure.state).toBe("ok");
  });
  it("measure: a confusable with no cue is still a mismatch", () => {
    const { result } = pick(
      "Global containerboard production reached 205 million tons in 2024.",
      "205",
      "market.demand:demand:2024"
    );
    expect(result.dims.measure.state).toBe("mismatch");
  });
  it("currency: '€' and 'EUR' in one clause are one currency", () => {
    const { candidate } = pick(
      "In Europe the TTF averaged 30 €/MWh (EUR) in Q4 2025.",
      "30",
      "market.energy:gas:Q4 2025"
    );
    expect(candidate.bind.currency.state).toBe("bound");
  });
});
