// 2026-09-25 fix batch 1: bind within the number's OWN sentence (or own table cell), scale words,
// R3 (no bound period -> rejected) and R4 (a bound like "under 100" is never a value). Fixtures are
// short excerpts of the real pages from the 2026-09-24 live run, inlined -- never read from disk.
import { describe, expect, it } from "vitest";
import { loadPlan, loadRegistry } from "../plan.js";
import { cutPage, sentenceSpanAt } from "../cut.js";
import { assembleCandidates } from "../bind.js";
import { checkCandidate } from "../check.js";
import { extractCandidates } from "../numbers.js";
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

/** cut -> bind -> check, exactly the pipeline's own path, for the candidate whose raw is `raw`. */
function pick(text: string, raw: string, fieldId: string, over: Partial<Source> = {}) {
  const source = mkSource(over);
  for (const passage of cutPage(source.id, text)) {
    const c = assembleCandidates(passage, source.convention, registry, {
      title: source.title,
    }).find((x) => x.raw === raw);
    if (c)
      return {
        passage,
        candidate: c,
        result: checkCandidate(field(fieldId), c, c.bind, passage, source, registry, passage.text),
      };
  }
  throw new Error(`no candidate "${raw}" in fixture`);
}

// S2.txt (EMGE, pdf), cut into passage S2-p18 in the run.
const S2_P18 =
  "FIGURE 2. WORLD DEMAND (2000-2024)\n\nEMGE & Co. Ltd. © 2025\n\nIn the year 2000, global containerboard demand was just under 100 million tonnes. By 2024, this had doubled.";
// S22.txt (Statista), passage S22-p1.
const S22_P1 =
  "Survey time period:\n\nFrom 01/01/2021 to 31/12/2032\n\nGlobal containerboard consumption was estimated to be 205 million tons in 2024. The demand for containerboard is expected to increase over the next decade, reaching 244 million tons by 2032.";
// S79.txt (selectdataset mirror of Statista), passage S79-p1.
const S79_P1 =
  "## 资源简介：\n\nGlobal containerboard consumption was estimated to be 185 million tons in 2023. The demand for containerboard is expected to increase over the next decade, reaching 226 million tons by 2032.";
// S78.txt (Fastmarkets), passage S78-p2.
const S78_P2 =
  "## 2023 could see a slow global containerboard bounce back\n\n2021 was a positive time for global containerboard demand. It reached 192 million tons, with Asia accounting for over half that figure (95 million tons).";

describe("bind scope: the candidate's own sentence, not the ~600-character passage window", () => {
  it("S2-p18: 'under 100 million tonnes' binds the year 2000 of its own sentence, not 2024 from the next one", () => {
    const { candidate, result } = pick(S2_P18, "under 100", "market.demand:demand:2024");
    expect(candidate.bind.period).toMatchObject({ state: "bound", token: "2000" });
    expect(result.dims.period.state).toBe("mismatch");
    expect(result.outcome).toBe("rejected"); // was "confirmed", value 100 Mt, in the 2026-09-24 run
  });

  it("S2-p18 without the bound word: sentence scope alone already keeps 2024 off the year-2000 value", () => {
    const { result } = pick(
      S2_P18.replace("just under 100", "100"),
      "100",
      "market.demand:demand:2024"
    );
    expect(result.dims.period.state).toBe("mismatch");
    expect(result.outcome).toBe("rejected");
  });

  it("S22-p1: 205 million tons in 2024 confirms at 205 Mt -- 'expected' in the NEXT sentence no longer marks it a forecast", () => {
    const { candidate, result } = pick(S22_P1, "205", "market.demand:demand:2024");
    expect(candidate.bind.forecast).toBe("none");
    expect(candidate.bind.region).toMatchObject({ state: "bound", token: "global" });
    expect(result.outcome).toBe("confirmed");
    expect(result.convertedValue).toBe(205);
  });

  it("S79-p1: 185 million tons in 2023 confirms at 185 Mt for the 2023 field", () => {
    const { result } = pick(S79_P1, "185", "market.demand:demand:2023");
    expect(result.outcome).toBe("confirmed");
    expect(result.convertedValue).toBe(185);
  });

  it("S78-p2: 'It reached 192 million tons' has no period of its own -- the heading supplies 2023 (R3), and neither 2021 nor 2023 accepts it", () => {
    const r2021 = pick(S78_P2, "192", "market.demand:demand:2021");
    expect(r2021.candidate.bind.period).toMatchObject({
      state: "bound",
      token: "2023",
      via: "heading",
    });
    expect(r2021.result.outcome).toBe("rejected");
    const r2023 = pick(S78_P2, "192", "market.demand:demand:2023");
    expect(r2023.result.dims.region.state).toBe("mismatch"); // "with Asia ..." in the same sentence
    expect(r2023.result.outcome).toBe("rejected");
  });
});

describe("cut.ts sentenceSpanAt: where one sentence ends inside a passage window", () => {
  const span = (text: string, needle: string) => {
    const s = sentenceSpanAt(text, text.indexOf(needle));
    return text.slice(s.start, s.end).trim();
  };
  it("ends at a heading line and at sentence punctuation", () => {
    expect(span(S78_P2, "192")).toBe(
      "It reached 192 million tons, with Asia accounting for over half that figure (95 million tons)."
    );
  });
  it("a blank line after a short title-like line ends a sentence", () => {
    expect(span(S2_P18, "under 100")).toBe(
      "In the year 2000, global containerboard demand was just under 100 million tonnes."
    );
  });
  it("a blank line after a long unpunctuated line does not (a pdf page break mid-sentence, S18.txt)", () => {
    const pdf = `${"x".repeat(120)} provided upward pressure on Asian spot\n\nLNG prices rose to USD 17.5/MBtu.`;
    expect(span(pdf, "17.5")).toContain("Asian spot");
  });
});

describe("scale words (registry.scaleWords) in unit conversion", () => {
  it("'192 million tons' is 192 Mt, not 0.000192 Mt", () => {
    const { candidate, result } = pick(
      "Global containerboard demand reached 192 million tons in 2021.",
      "192",
      "market.demand:demand:2021"
    );
    expect(candidate.bind.scale).toEqual({ word: "million", factor: 1_000_000 });
    expect(result.outcome).toBe("confirmed");
    expect(result.convertedValue).toBe(192);
    expect(result.conversionText).toContain("192 million");
  });
  it("a unit that already carries its scale is not scaled twice ('43.0 Mt')", () => {
    const { result } = pick(
      "Global containerboard demand reached 43.0 Mt in 2025.",
      "43.0",
      "market.demand:demand:2025"
    );
    expect(result.convertedValue).toBe(43);
  });
  it("'million tons' on a US page is still short tons -- a unit mismatch", () => {
    const { result } = pick(
      "Global containerboard demand reached 192 million tons in 2021.",
      "192",
      "market.demand:demand:2021",
      { host: "stats.example.us" }
    );
    expect(result.dims.unit.state).toBe("mismatch");
  });
});

describe("R3: a value with no bound period cannot fill a dated field", () => {
  it("S69-p20 (tradingeconomics stats row, no period anywhere) is rejected -- it was amber for all six gas quarters in the run", () => {
    const text =
      "Prices are indicative only.\n\n| Actual | Previous | Highest | Lowest | Dates | Unit | Frequency |\n| --- | --- | --- | --- | --- | --- | --- |\n| 58.50 | 60.57 | 345.00 | 3.37 | 2010 - 2026 | EUR/MWh | Daily |";
    const { result } = pick(text, "58.50", "market.energy:gas:Q2 2025", {
      title: "EU Natural Gas - Price - Chart - Historical Data - News",
    });
    expect(result.dims.period.state).toBe("absent");
    expect(result.outcome).toBe("rejected");
  });
  it("every other dimension fine but no period anywhere -> rejected on R3 alone (was amber)", () => {
    const { result } = pick(
      "European TTF gas prices averaged 40.148 EUR/MWh.",
      "40.148",
      "market.energy:gas:Q1 2026"
    );
    expect(result.dims.period.state).toBe("absent");
    expect(result.outcome).toBe("rejected");
    expect(result.reasons).toEqual([expect.stringContaining("(R3)")]);
  });
  it("the page title may supply the period when it names exactly one", () => {
    const { candidate } = pick(
      "The average TTF price was 40.1 EUR/MWh.",
      "40.1",
      "market.energy:gas:Q1 2026",
      { title: "Gas market overview Q1 2026" }
    );
    expect(candidate.bind.period).toMatchObject({ state: "bound", token: "Q1 2026", via: "page" });
  });
  it("a title naming two periods supplies none (S8: 'Report 2025-2032')", () => {
    const { result } = pick(
      "Volume reached 210.3 Mt globally.",
      "210.3",
      "market.demand:demand:2025",
      { title: "Global Packaging Paper Market Share, Companies & Trends Report 2025-2032" }
    );
    expect(result.dims.period.state).toBe("absent");
    expect(result.outcome).toBe("rejected");
  });
});

describe("R4: a bound is never a value", () => {
  it("S8-p35 'More than 4 Bn tonnes annually (2024, global)' is rejected as a bound", () => {
    const { candidate, result } = pick(
      "More than 4 Bn tonnes annually (2024, global) creates a large underlying material flow.",
      "More than 4",
      "market.demand:demand:2024"
    );
    expect(candidate.qualifier).toBe("lower");
    expect(result.outcome).toBe("rejected");
    expect(result.reasons[0]).toContain("R4");
  });
  it("'at least' and 'no more than' are recognised as bounds", () => {
    expect(extractCandidates("at least 12 Mt", "dot-decimal")[0]!.qualifier).toBe("lower");
    expect(extractCandidates("no more than 12 Mt", "dot-decimal")[0]!.qualifier).toBe("upper");
  });
});
