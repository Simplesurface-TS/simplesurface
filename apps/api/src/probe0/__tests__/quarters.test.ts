// 2026-09-25 fix batch 2: quarter forms ("Q3-2025", "Q2-25", "Q1-26", "3Q26", "second quarter of
// 2025"), "A in/for/during P" binds the period right after the word, and the year inside a
// quarter token is never counted as a second period. Fixtures: short inline excerpts of the real
// gas pages from the 2026-09-24 live run (S84 European Commission, S85/S87 Elenger, S18 IEA).
import { describe, expect, it } from "vitest";
import { loadPlan, loadRegistry } from "../plan.js";
import { cutPage } from "../cut.js";
import { assembleCandidates, classifyPeriodToken, normalizeQuarter } from "../bind.js";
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

// S84.txt (energy.ec.europa.eu), passage S84-p3.
const S84 =
  "## Gas market - recent developments\n\nThe gas market reports for Q3 and Q4 2025, with an annual overview for 2025, highlights the steady decline in wholesale gas prices falling to 33 €/MWh in Q3-2025, a decrease of 6 % compared to the previous quarter and 6% decrease year-on-year and to 30 €/MWh in Q4 2025, a decline of 7% quarter-on-quarter and 30% year-on-year.";
// S85.txt (Elenger Q1 2026 overview), passage S85-p9.
const S85 =
  "Figure 2. TTF forward prices, Refinitiv \n\nThe average price of the ICE Endex TTF front-month benchmark during Q1-26 was 40.148 EUR/MWh, more than 33% higher than in Q3. Forward contracts for the nearest full month, May 2026, closed at 50.757 EUR/MWh on March 31.";
// S87.txt (Elenger Q2 2025 overview), passage S87-p4.
const S87 =
  "Figure 1. Gas prices, Refinitiv \n\nThe average price for the ICE Endex TTF front-month benchmark during Q2-25 was 35.702 EUR/MWh, with forward contracts for the nearest full month, August 2025, closing at 32.898 EUR/MWh on June 30th (see Fig. 1).";
// S18.txt (IEA Gas Market Report Q3-2026), passage S18-p40.
const S18 =
  "In Europe, TTF spot prices rose by 32% y-o-y to an average close to USD 16/MBtu in Q2 2026 – their highest Q2 levels since 2022.";

describe("quarter forms", () => {
  it("normalise to one spelling", () => {
    expect(normalizeQuarter("Q3-2025")).toBe("Q3 2025");
    expect(normalizeQuarter("Q2-25")).toBe("Q2 2025");
    expect(normalizeQuarter("Q1-26")).toBe("Q1 2026");
    expect(normalizeQuarter("3Q26")).toBe("Q3 2026");
    expect(normalizeQuarter("Q3'25")).toBe("Q3 2025");
    expect(normalizeQuarter("second quarter of 2025")).toBe("Q2 2025");
    expect(normalizeQuarter("Q3 2026")).toBe("Q3 2026");
  });
  it("classify as quarters, not years", () => {
    for (const t of ["Q3-2025", "Q2-25", "Q1-26", "3Q26", "second quarter of 2025", "Q4 2025"])
      expect(classifyPeriodToken(t)).toBe("quarter");
    expect(classifyPeriodToken("2025")).toBe("year");
  });
  it("numbers.ts no longer turns 'Q2-25' / 'Q1-26' / \"Q3'25\" into -25 / -26 / 25 candidates", () => {
    expect(
      extractCandidates("during Q2-25 was 35.702 EUR/MWh", "dot-decimal").map((c) => c.raw)
    ).toEqual(["35.702"]);
    expect(extractCandidates("during Q1-26 was 40.148", "dot-decimal").map((c) => c.raw)).toEqual([
      "40.148",
    ]);
    expect(extractCandidates("Q3'25 average 31", "dot-decimal").map((c) => c.raw)).toEqual(["31"]);
  });
});

describe("the real gas passages now bind their quarter", () => {
  it("S84-p3: '33 €/MWh in Q3-2025' is Q3 2025 (was the year 2025 -> mismatch); '30 €/MWh in Q4 2025' is Q4 2025", () => {
    // The page's real title names Europe (the sentence names no region; R5b needs one or the other).
    const ec = { title: "Market analysis - European Commission" };
    const q3 = pick(S84, "33", "market.energy:gas:Q3 2025", ec);
    expect(q3.candidate.bind.period).toMatchObject({
      state: "bound",
      token: "Q3-2025",
      via: "pattern",
    });
    expect(q3.result.dims.period.state).toBe("ok");
    expect(q3.result.outcome).not.toBe("rejected");
    expect(pick(S84, "33", "market.energy:gas:Q4 2025", ec).result.dims.period.state).toBe(
      "mismatch"
    );
    const q4 = pick(S84, "30", "market.energy:gas:Q4 2025", ec);
    expect(q4.result.dims.period.state).toBe("ok");
    expect(q4.result.outcome).not.toBe("rejected");
  });
  it("S85-p9: 'during Q1-26 was 40.148 EUR/MWh' is Q1 2026 (was ambiguous)", () => {
    const { result } = pick(S85, "40.148", "market.energy:gas:Q1 2026", {
      pageDate: "2026-04-17T00:00:00.000Z",
    });
    expect(result.dims.period.state).toBe("ok");
    expect(result.outcome).not.toBe("rejected");
  });
  it("S87-p4: 'during Q2-25 was 35.702 EUR/MWh' is Q2 2025, not 'August 2025' from later in the sentence", () => {
    const { candidate, result } = pick(S87, "35.702", "market.energy:gas:Q2 2025", {
      pageDate: "2025-07-18T00:00:00.000Z",
    });
    expect(candidate.bind.period).toMatchObject({ state: "bound", token: "Q2-25" });
    expect(result.dims.period.state).toBe("ok");
    expect(result.outcome).not.toBe("rejected");
  });
  it("S18-p40: 'in Q2 2026 – their highest Q2 levels since 2022' binds the period right after 'in' (was ambiguous)", () => {
    const { candidate, result } = pick(S18, "16", "market.energy:gas:Q2 2026");
    expect(candidate.bind.period).toMatchObject({
      state: "bound",
      token: "Q2 2026",
      via: "pattern",
    });
    expect(result.dims.period.state).toBe("ok");
  });
  it("a phrase that does not START with a period does not bind by pattern ('in the period 2020-2025')", () => {
    const { candidate } = pick(
      "Global demand averaged 180 Mt in the period 2020-2025.",
      "180",
      "market.demand:demand:2025"
    );
    expect(candidate.bind.period.via).not.toBe("pattern");
  });
  it("two spellings of one quarter are one period, not an ambiguity", () => {
    // Only the sentence-level scan can bind here (the number's own clause names no period).
    const { candidate } = pick(
      "The Q2 2025 TTF average, Q2-25 in trader shorthand, was 35.7 EUR/MWh.",
      "35.7",
      "market.energy:gas:Q2 2025"
    );
    expect(candidate.bind.period).toMatchObject({ state: "bound", via: "sentence" });
  });
});
