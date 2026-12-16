// Step 6 trap tests (PROBE-0-BRIEF-2026-09-24.md §12 step 6, §8 "The identity check for
// probe-0"). The section-A subset of §5.4's trap list, each asserting the exact dimension
// states and the outcome, against real fields from the committed section-a.plan.json.
import { describe, expect, it } from "vitest";
import { loadPlan, loadRegistry } from "../plan.js";
import { extractCandidates, type DecimalConvention } from "../numbers.js";
import { bindCandidate } from "../bind.js";
import { checkCandidate } from "../check.js";
import type { Passage, Source, PlanField } from "../types.js";

const plan = loadPlan();
const registry = loadRegistry();
const field = (id: string): PlanField => plan.fields.find((f) => f.id === id)!;

let seq = 0;
function mkSource(over: Partial<Source> = {}): Source {
  seq++;
  return {
    id: `S${seq}`,
    url: `https://example.com/${seq}`,
    title: "Test source",
    host: "example.com",
    tier: 3,
    format: "html",
    exaPublished: null,
    textDate: null,
    pageDate: null,
    pageDateFrom: "none",
    chars: 0,
    readInFull: true,
    convention: "unknown",
    contentSha256: "",
    via: "lap1",
    readMs: 0,
    fetchedAt: new Date().toISOString(),
    ...over,
  };
}

function mkPassage(text: string, over: Partial<Passage> = {}): Passage {
  return {
    id: "S1-p1",
    sourceId: "S1",
    kind: "sentence",
    text,
    start: 0,
    end: text.length,
    locator: "paragraph 1",
    ...over,
  };
}

function mkTableRow(
  rowText: string,
  headers: string[],
  rowLabel: string,
  over: Partial<Passage> = {}
): Passage {
  return {
    id: "S1-p1",
    sourceId: "S1",
    kind: "table_row",
    text: rowText,
    start: 0,
    end: rowText.length,
    locator: `table 1, row ${rowLabel}`,
    headers,
    rowLabel,
    ...over,
  };
}

/** Runs the full P4/P6 pipeline for the candidate whose value matches `expectedValue`. */
function runFor(
  fieldId: string,
  passage: Passage,
  expectedValue: number,
  source: Source = mkSource(),
  convention: DecimalConvention = "unknown"
) {
  const candidates = extractCandidates(passage.text, convention);
  const candidate = candidates.find((c) => Math.abs(c.value - expectedValue) < 1e-6);
  if (!candidate)
    throw new Error(
      `no candidate ${expectedValue} in: ${JSON.stringify(passage.text)} (found ${candidates.map((c) => c.value)})`
    );
  const bind = bindCandidate(candidate, passage, registry);
  const result = checkCandidate(
    field(fieldId),
    candidate,
    bind,
    passage,
    source,
    registry,
    passage.text
  );
  return { candidate, bind, result };
}

describe('§8 trap: "Demand rose from 42.1 Mt in 2024 to 43.0 Mt in 2025"', () => {
  const passage = mkPassage("Demand rose from 42.1 Mt in 2024 to 43.0 Mt in 2025.");

  it("42.1 binds to 2024 (not 2025), region absent (no region word), amber overall", () => {
    const { bind, result } = runFor("market.demand:demand:2024", passage, 42.1);
    expect(bind.period).toMatchObject({ state: "bound", token: "2024" });
    expect(result.dims.period.state).toBe("ok");
    expect(result.dims.region.state).toBe("absent");
    expect(result.dims.measure.state).toBe("ok");
    expect(result.outcome).toBe("amber");
  });

  it("43.0 binds to 2025 (not 2024)", () => {
    const { bind, result } = runFor("market.demand:demand:2025", passage, 43.0);
    expect(bind.period).toMatchObject({ state: "bound", token: "2025" });
    expect(result.dims.period.state).toBe("ok");
  });

  it("42.1 checked against the 2025 field is a period mismatch", () => {
    const { result } = runFor("market.demand:demand:2025", passage, 42.1);
    expect(result.dims.period.state).toBe("mismatch");
    expect(result.outcome).toBe("rejected");
  });
});

describe('§8 trap: a years-as-rows table under the caption "Outlook 2025"', () => {
  const headers = ["Year", "Demand (Mt)"];
  const passage = mkTableRow("| 2024 | 41.5 |", headers, "2024", { caption: "Outlook 2025" });

  it("period binds from the row label (2024), not the caption's 2025", () => {
    const { bind, result } = runFor("market.demand:demand:2024", passage, 41.5);
    expect(bind.period).toMatchObject({ state: "bound", token: "2024", via: "cell" });
    expect(result.dims.period.state).toBe("ok");
  });

  it("the same row checked against the 2025 field is a period mismatch, not accidentally ok via the caption", () => {
    const { result } = runFor("market.demand:demand:2025", passage, 41.5);
    expect(result.dims.period.state).toBe("mismatch");
  });
});

describe('§8 trap: "H1 2026", "Jan-Aug 2026", "September 2026" against year and quarter fields', () => {
  it("'H1 2026' is a period mismatch for a year field (2026 is a valid year but H1 is a half, not a year)", () => {
    const passage = mkPassage("H1 2026 demand reached 21.8 Mt for the period.");
    const { bind, result } = runFor("market.demand:demand:2026", passage, 21.8);
    expect(bind.period).toMatchObject({ state: "bound", token: "H1 2026" });
    expect(result.dims.period.state).toBe("mismatch");
    expect(result.outcome).toBe("rejected");
  });

  it("'Jan-Aug 2026' is a period mismatch for a quarter field", () => {
    const passage = mkPassage("Jan-Aug 2026 gas prices averaged EUR 34.2 per MWh.");
    const { bind, result } = runFor("market.energy:gas:Q3 2026", passage, 34.2);
    expect(bind.period).toMatchObject({ state: "bound", token: "Jan-Aug 2026" });
    expect(result.dims.period.state).toBe("mismatch");
  });

  it("'September 2026' is a period mismatch for a year field (a month, not a year)", () => {
    const passage = mkPassage("September 2026 demand was 3.7 Mt for the month.");
    const { bind, result } = runFor("market.demand:demand:2026", passage, 3.7);
    expect(bind.period).toMatchObject({ state: "bound", token: "September 2026" });
    expect(result.dims.period.state).toBe("mismatch");
  });
});

describe('§8 trap: "Unlike Europe, North America\'s demand rose 2%"', () => {
  it("region binds to North America (the candidate's own clause), not Europe (a different clause)", () => {
    const passage = mkPassage("Unlike Europe, North America's demand rose 2%.");
    const { bind, result } = runFor("market.cost_structure:fibre:north_america", passage, 2);
    // (field choice here is just any north_america field for the region assertion; measure is
    // expected to mismatch/absent since this sentence is not about fibre cost -- only region is
    // under test.)
    expect(bind.region).toMatchObject({ state: "bound", token: "North America" });
    expect(result.dims.region.state).toBe("ok");
  });
});

describe('§8 trap: "prices rose by USD 30/t to USD 635/t"', () => {
  const passage = mkPassage("Prices rose by USD 30/t to USD 635/t in the period.");

  it("30 binds sub-type growth ('by A')", () => {
    const { bind } = runFor("market.energy:occ:Q3 2026", passage, 30);
    expect(bind.measure).toMatchObject({ state: "bound", subType: "growth" });
  });

  it("635 binds sub-type level ('to A')", () => {
    const { bind, result } = runFor("market.energy:occ:Q3 2026", passage, 635);
    expect(bind.measure).toMatchObject({ state: "bound", subType: "level" });
    expect(bind.currency).toMatchObject({ state: "bound" });
    expect(result.dims.currency.state).toBe("ok");
  });
});

describe('§8 trap: "prices fell 3% while volumes rose 2%"', () => {
  const passage = mkPassage("Prices fell 3% while volumes rose 2%.");

  it("3 binds sign fell/-1 from its own clause", () => {
    const { bind } = runFor("market.trade:eu_asia:change", passage, 3);
    expect(bind.sign).toMatchObject({ state: "bound", dir: -1 });
  });

  it("2 binds sign rose/+1 from its own clause, not the other clause's 'fell'", () => {
    const { bind } = runFor("market.trade:eu_asia:change", passage, 2);
    expect(bind.sign).toMatchObject({ state: "bound", dir: 1 });
  });
});

describe("§8 trap: '1.234 kt' and '1,234 Mio. t' on a comma-decimal page", () => {
  it("'1.234 kt' resolves to 1234 kt (dot = thousands under comma-decimal)", () => {
    const passage = mkPassage("Exports reached 1.234 kt in the period.");
    const { candidate, result } = runFor(
      "market.trade:eu_asia:volume",
      passage,
      1234,
      mkSource(),
      "comma-decimal"
    );
    expect(candidate.ambiguousNumber).toBe(false);
    expect(result.dims.unit.state).toBe("ok");
    expect(result.convertedValue).toBeCloseTo(1234, 6);
  });

  it("'1,234 Mio. t' resolves to 1.234 Mt (comma = decimal under comma-decimal)", () => {
    const passage = mkPassage("Volume reached 1,234 Mio. t overall in 2025.");
    const { candidate, result } = runFor(
      "market.demand:demand:2025",
      passage,
      1.234,
      mkSource(),
      "comma-decimal"
    );
    expect(candidate.ambiguousNumber).toBe(false);
    expect(result.dims.unit.state).toBe("ok");
    expect(result.convertedValue).toBeCloseTo(1.234, 6);
  });
});

describe('§8 trap: "(12.3)"', () => {
  it("(12.3) is -12.3, sign ok for a signed field with no contradicting sign word", () => {
    const passage = mkPassage("The change was (12.3) year on year.");
    const { candidate, result } = runFor("market.trade:eu_asia:change", passage, -12.3);
    expect(candidate.value).toBe(-12.3);
    expect(result.dims.sign.state).toBe("ok");
  });
});

describe('§8 trap: "tons" on a US page', () => {
  it("'tons' on a .us host is a unit mismatch (short tons, not accepted for Mt)", () => {
    const passage = mkPassage("Demand reached 42.1 tons in the period.");
    const usSource = mkSource({ host: "stats.example.us" });
    const { result } = runFor("market.demand:demand:2024", passage, 42.1, usSource);
    expect(result.dims.unit.state).toBe("mismatch");
    expect(result.outcome).toBe("rejected");
  });

  it("'tons' on a non-US page is read as metric tons -- unit ok", () => {
    const passage = mkPassage("Demand reached 42.1 tons in the period.");
    const { result } = runFor("market.demand:demand:2024", passage, 42.1);
    expect(result.dims.unit.state).toBe("ok");
  });
});

describe('§8 trap: "184.3¹"', () => {
  it("the footnote superscript does not break extraction, binding or checking", () => {
    const passage = mkPassage("Utilisation stood at 184.3¹ per cent in the period.");
    const { candidate, result } = runFor("market.cost_structure:fibre:europe", passage, 184.3);
    expect(candidate.raw).toBe("184.3");
    expect(result.dims.unit.state).toBe("ok"); // "per cent" is a valid share unit regardless of field match
  });
});

describe("§8 trap: a row with a '–' cell that shifts its columns", () => {
  const headers = ["Component", "Europe", "North America"];

  it("a valid row (no dash) binds region from its own column", () => {
    const passage = mkTableRow("| fibre | 38.0 | 36.5 |", headers, "fibre");
    const { result } = runFor("market.cost_structure:fibre:europe", passage, 38.0);
    expect(result.dims.region.state).toBe("ok");
  });

  it("a row with a dash cell (wrong cell count after the dash is dropped) makes every header-derived dimension ambiguous", () => {
    // "| fibre | – | 36.5 |" written with the dash consuming a column already -- simulate the
    // brief's shifted-column trap directly: a row whose cell count does not match the header
    // (one cell missing, as if a "–" cell had been silently dropped upstream).
    const passage = mkTableRow("| fibre | 36.5 |", headers, "fibre");
    const { result, bind } = runFor("market.cost_structure:fibre:north_america", passage, 36.5);
    expect(bind.region.state).toBe("ambiguous");
    expect(result.dims.region.state).toBe("ambiguous");
    expect(result.outcome).toBe("rejected");
  });
});

describe('§8 trap: "more than 40 Mt"', () => {
  it("qualifier 'lower' is recorded, and a bound is never a value (R4, CTPO 2026-09-25): rejected", () => {
    const passage = mkPassage("Global demand reached more than 40 Mt in 2024.");
    const { candidate, result } = runFor("market.demand:demand:2024", passage, 40);
    expect(candidate.qualifier).toBe("lower");
    expect(candidate.raw).toBe("more than 40");
    expect(result.outcome).toBe("rejected");
    expect(result.reasons[0]).toContain("(R4)");
  });
});

describe("§8 trap: the adjacent-year column", () => {
  it("a candidate in the 2024 column does not bind to the adjacent 2025 column's year", () => {
    const headers = ["Region", "2024", "2025"];
    const passage = mkTableRow("| Global | 42.1 | 43.0 |", headers, "Global");
    const r2024 = runFor("market.demand:demand:2024", passage, 42.1);
    expect(r2024.bind.period).toMatchObject({ state: "bound", token: "2024" });
    expect(r2024.result.dims.period.state).toBe("ok");
    const r2025 = runFor("market.demand:demand:2025", passage, 43.0);
    expect(r2025.bind.period).toMatchObject({ state: "bound", token: "2025" });
    // Cross-check: the 42.1 (2024 column) value against the 2025 field must mismatch, not pass
    // just because "2025" appears elsewhere in the same row.
    const cross = runFor("market.demand:demand:2025", passage, 42.1);
    expect(cross.result.dims.period.state).toBe("mismatch");
  });
});

describe("§8 trap: EUR vs USD", () => {
  it("a EUR-bound candidate is currency ok for a EUR/USD field", () => {
    const passage = mkPassage("The OCC price reached EUR 92.0 per tonne in the period.");
    const { result } = runFor("market.energy:occ:Q2 2025", passage, 92.0);
    expect(result.dims.currency.state).toBe("ok");
  });

  it("a USD-bound candidate is also currency ok (both are in the field's currency list)", () => {
    const passage = mkPassage("The OCC price reached USD 92.0 per tonne in the period.");
    const { result } = runFor("market.energy:occ:Q2 2025", passage, 92.0);
    expect(result.dims.currency.state).toBe("ok");
  });
});

describe("§8 trap: kt vs Mt", () => {
  it("2,140 kt converts to 2.14 Mt for a demand (Mt) field", () => {
    const passage = mkPassage("Demand reached 2,140 kt in the period.");
    const { result } = runFor(
      "market.demand:demand:2024",
      passage,
      2140,
      mkSource(),
      "dot-decimal"
    );
    expect(result.dims.unit.state).toBe("ok");
    expect(result.convertedValue).toBeCloseTo(2.14, 6);
    expect(result.conversionText).toContain("converted by code");
  });
});

describe("§8 trap: EU-27 vs Europe", () => {
  it("a value stated for 'EU-27' is a region mismatch for a europe field (EU-27 is not Europe)", () => {
    const passage = mkPassage("EU-27 fibre cost share was 39.5 per cent of total cost in 2025.");
    const { bind, result } = runFor("market.cost_structure:fibre:europe", passage, 39.5);
    expect(bind.region).toMatchObject({ state: "bound", token: "EU-27" });
    expect(result.dims.region.state).toBe("mismatch");
  });
});

describe('§8 trap: "fell 3.5 per cent"', () => {
  it("binds sign fell/-1 and unit 'per cent' ok", () => {
    const passage = mkPassage("Volumes fell 3.5 per cent in the period.");
    const { bind, result } = runFor("market.trade:eu_asia:change", passage, 3.5);
    expect(bind.sign).toMatchObject({ state: "bound", dir: -1 });
    expect(result.dims.unit.state).toBe("ok");
  });
});

describe('§8 trap: "3,5 %"', () => {
  it("resolves to 3.5, unambiguous regardless of page convention", () => {
    const passage = mkPassage("Prices fell 3,5 % on the year.");
    const { candidate, result } = runFor("market.trade:eu_asia:change", passage, 3.5);
    expect(candidate.ambiguousNumber).toBe(false);
    expect(result.dims.unit.state).toBe("ok");
  });
});

describe('§8 trap: "1 234"', () => {
  it("resolves to 1234, unambiguous (space is never a decimal separator)", () => {
    const passage = mkPassage("Volume reached 1 234 kt overall.");
    const { candidate, result } = runFor("market.trade:eu_asia:volume", passage, 1234);
    expect(candidate.ambiguousNumber).toBe(false);
    expect(result.dims.unit.state).toBe("ok");
  });
});

describe('§8 trap: "2026e" on an actual field', () => {
  it("a forecast marker on an actual-period field, page dated before the period ends, is a period mismatch (F5a)", () => {
    const passage = mkPassage("2026e gas price guidance stood at EUR 35.4 per MWh.");
    const source = mkSource({ pageDate: "2026-01-15" }); // well before Q3 2026 ends (30 September)
    const { bind, result } = runFor("market.energy:gas:Q3 2026", passage, 35.4, source);
    expect(bind.forecast).toBe("forecast");
    expect(result.dims.period.state).toBe("mismatch");
    expect(result.outcome).toBe("rejected");
  });
  it("the same wording with a stated period but an unknown page date is amber, not a rejection (F5a)", () => {
    const passage = mkPassage("European TTF forecasts were raised to 60 EUR/MWh for Q3 2026.");
    const { result } = runFor("market.energy:gas:Q3 2026", passage, 60); // default source: pageDate null
    expect(result.dims.period.state).toBe("ok");
    expect(result.outcome).toBe("amber");
    expect(result.reasons.join(" ")).toContain("page date is unknown");
  });
});

describe("§8 trap: a global field on a national statistics page", () => {
  it("no region word anywhere -> region absent (amber), not a false ok just because the field is global", () => {
    const passage = mkPassage(
      "Containerboard demand reached 42.1 Mt in 2024, the statistics office reported."
    );
    const usSource = mkSource({ host: "stats.example.us" });
    const { bind, result } = runFor("market.demand:demand:2024", passage, 42.1, usSource);
    expect(bind.region.state).toBe("absent");
    expect(result.dims.region.state).toBe("absent");
    expect(result.outcome).toBe("amber");
  });
});

// Not one of the 25 named traps, but §8's Entity row has no coverage from any of them above --
// this is its "ok" path (§8.2's "X exports to Y" pattern).
describe("entity (trade lanes): the ok path, and the reverse-direction mismatch", () => {
  it('"Europe\'s exports to Asia grew 9% in 2025" binds the lane in the stated direction', () => {
    const passage = mkPassage("Europe's exports to Asia grew 9% in 2025.");
    const { bind, result } = runFor("market.trade:eu_asia:change", passage, 9);
    expect(bind.entityFrom).toMatchObject({ state: "bound", token: "Europe" });
    expect(bind.entityTo).toMatchObject({ state: "bound", token: "Asia" });
    expect(result.dims.entity.state).toBe("ok");
  });

  it('the reverse direction ("Asia\'s exports to Europe") is a mismatch for the Europe -> Asia field', () => {
    const passage = mkPassage("Asia's exports to Europe grew 9% in 2025.");
    const { result } = runFor("market.trade:eu_asia:change", passage, 9);
    expect(result.dims.entity.state).toBe("mismatch");
  });
});

// Batch C addition 1: the page-date period rule (§8's Period mismatch column: "a known page
// date before the period ends on an actual field that is not current-period").
describe("check.ts: the page-date period rule", () => {
  it("a page dated 2025-06-30 giving an actual 2025 value is a period mismatch", () => {
    const passage = mkPassage("Global demand reached 42.1 Mt in 2025.");
    const source = mkSource({ pageDate: "2025-06-30" });
    const { result } = runFor("market.demand:demand:2025", passage, 42.1, source);
    expect(result.dims.period.state).toBe("mismatch");
    expect(result.dims.period.reason).toBe("page dated 2025-06-30, before 2025 ended");
    expect(result.outcome).toBe("rejected");
  });

  it("the same value on a page dated 2026-02-01 (after the period ended) is ok", () => {
    const passage = mkPassage("Global demand reached 42.1 Mt in 2025.");
    const source = mkSource({ pageDate: "2026-02-01" });
    const { result } = runFor("market.demand:demand:2025", passage, 42.1, source);
    expect(result.dims.period.state).toBe("ok");
  });

  it("a Q3 2026 current-period field on a page dated 2026-08-01 is not a mismatch from this rule (current-period is exempt)", () => {
    const passage = mkPassage("TTF gas prices stood at EUR 35.4 per MWh in Q3 2026.");
    const source = mkSource({ pageDate: "2026-08-01" });
    const { bind, result } = runFor("market.energy:gas:Q3 2026", passage, 35.4, source);
    expect(bind.period).toMatchObject({ state: "bound", token: "Q3 2026" });
    expect(result.dims.period.state).toBe("ok");
  });

  it("a null pageDate changes nothing", () => {
    const passage = mkPassage("Global demand reached 42.1 Mt in 2025.");
    const source = mkSource({ pageDate: null });
    const { result } = runFor("market.demand:demand:2025", passage, 42.1, source);
    expect(result.dims.period.state).toBe("ok");
  });
});
