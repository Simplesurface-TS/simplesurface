// Fix 2 (CTPO 2026-09-25): the typographic minus U+2212, and the en dash a table uses as a minus,
// are read as negative wherever a plain "-" is -- never where they join a range ("2020–2024",
// "10–12%", "25–30 percent"). The English sentences are the 2026-09-24 live run's own pages (S84's
// IEA gas imports, S7's capacity declines); the French ones follow the section B fixtures' style.
import { describe, expect, it } from "vitest";
import { extractCandidates } from "../numbers.js";
import { loadPlanById, loadRegistryById } from "../plan.js";
import { assembleCandidates } from "../bind.js";
import { checkCandidate } from "../check.js";
import { detectConvention } from "../numbers.js";
import type { Passage, Source } from "../types.js";

const MINUS = String.fromCodePoint(0x2212); // "−"
const EN_DASH = String.fromCodePoint(0x2013); // "–"
const values = (text: string) => extractCandidates(text, "dot-decimal").map((c) => c.value);

describe("fix 2: numbers.ts reads U+2212 as a minus", () => {
  it(`S84: "(${MINUS}8% year-on-year)" is -8`, () => {
    const text = `While pipeline gas imports fell to 158 bcm in 2025 (${MINUS}8% year-on-year), LNG imports rose further to 131 bcm.`;
    const c = extractCandidates(text, "dot-decimal").find((x) => x.value === -8)!;
    expect(c.raw).toBe(`${MINUS}8`);
    expect(values(text)).toEqual([158, -8, 131]);
  });

  it(`S7: "North America ${MINUS}2 percent, Europe ${MINUS}0.4 percent" are -2 and -0.4`, () => {
    expect(
      values(
        `market trends like capacity declines (North America ${MINUS}2 percent, Europe ${MINUS}0.4 percent in 2022)`
      )
    ).toEqual([-2, -0.4]);
  });

  it(`French: "recule de ${MINUS}1,8 %" is -1.8`, () => {
    expect(
      extractCandidates(
        `le chiffre d'affaires en ville recule de ${MINUS}1,8 %.`,
        "comma-decimal"
      ).map((c) => c.value)
    ).toEqual([-1.8]);
  });

  it(`a range is never a negative: "10${MINUS}12%", "2020${MINUS}2024"`, () => {
    expect(values(`fibre accounted for 10${MINUS}12% of total production costs`)).toEqual([10, 12]);
    expect(values(`over 2020${MINUS}2024 the market grew 3%`)).toEqual([3]);
  });

  it(`S43: a "${MINUS}" bullet before words is no sign ("${MINUS} The share of Asia has grown from 35%")`, () => {
    expect(values(`${MINUS} The share of Asia has grown from 35% in the early 2000s`)).toEqual([
      35,
    ]);
  });
});

describe("fix 2: the en dash is a minus only as a table cell's own sign", () => {
  it(`"| 2025 | ${EN_DASH}1,8 | +4,6 |" is -1.8 and 4.6`, () => {
    const c = extractCandidates(`| 2025 | ${EN_DASH}1,8 | +4,6 |`, "comma-decimal");
    expect(c.map((x) => x.value)).toEqual([-1.8, 4.6]);
    expect(c[0]!.raw).toBe(`${EN_DASH}1,8`);
  });

  it(`in prose and inside a cell it is a range or a separator: "25${EN_DASH}30 percent", "| 10${EN_DASH}12% |", "Q2 2026 ${EN_DASH} 16"`, () => {
    expect(values(`typically 25${EN_DASH}30 percent of total volume`)).toEqual([25, 30]);
    expect(values(`| Europe | 10${EN_DASH}12% |`)).toEqual([10, 12]);
    expect(
      values(`TTF averaged USD 16/MBtu in Q2 2026 ${EN_DASH} their highest Q2 levels since 2022`)
    ).toEqual([16]);
    expect(values(`prices fell ${EN_DASH}3% in prose`)).toEqual([3]); // an en dash in prose stays as today
  });
});

const plan = loadPlanById("section-b");
const registry = loadRegistryById("section-b");
const SOURCE: Source = {
  id: "S1",
  url: "https://example.fr/1",
  title: "",
  host: "example.fr",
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
  fetchedAt: "",
};
function run(text: string, fieldId: string, value: number, over: Partial<Passage> = {}) {
  const passage: Passage = {
    id: "S1-p1",
    sourceId: "S1",
    kind: "sentence",
    text,
    start: 0,
    end: text.length,
    locator: "paragraph 1",
    ...over,
  };
  const candidate = assembleCandidates(passage, detectConvention(text), registry, {
    title: "",
  }).find((c) => Math.abs(c.value - value) < 1e-9);
  if (!candidate) throw new Error(`no candidate ${value} in ${JSON.stringify(text)}`);
  const field = plan.fields.find((f) => f.id === fieldId)!;
  return {
    candidate,
    result: checkCandidate(field, candidate, candidate.bind, passage, SOURCE, registry, text),
  };
}

describe("fix 2: through bind and check", () => {
  it(`"recule de ${MINUS}1,8 %" agrees with its down verb: -1.8, never negated twice`, () => {
    const { result } = run(
      `En 2025, en France, le chiffre d'affaires des médicaments en ville recule de ${MINUS}1,8 %.`,
      "market.segments:retail:change_2025",
      -1.8
    );
    expect(result).toMatchObject({ outcome: "confirmed", convertedValue: -1.8 });
  });

  it(`"progresse de ${MINUS}2,3 %" contradicts its up verb, as "-2,3" does`, () => {
    const { result } = run(
      `En France, le chiffre d'affaires hospitalier progresse de ${MINUS}2,3 % en 2023.`,
      "market.segments:hospital:change_2023",
      -2.3
    );
    expect(result.dims.sign.state).toBe("mismatch");
    expect(result.outcome).toBe("rejected");
  });

  it("a table cell's en-dash minus keeps its sign; the range guard still flags range ends", () => {
    const over = {
      kind: "table_row" as const,
      caption: "Chiffre d'affaires des médicaments en France",
      headers: ["Année", "Ville (%)", "Hôpital (%)"],
      rowLabel: "2025",
    };
    const { candidate, result } = run(
      `| 2025 | ${EN_DASH}1,8 | +4,6 |`,
      "market.segments:retail:change_2025",
      -1.8,
      over
    );
    expect(candidate.bind.range).toBeUndefined();
    expect(result.convertedValue).toBe(-1.8);
    const range = run(
      `Les ventes de médicaments en ville reculent de 10${MINUS}12 % en 2025 en France.`,
      "market.segments:retail:change_2025",
      12
    );
    expect(range.candidate.bind.range).toBe(true);
    expect(range.result.outcome).toBe("rejected");
  });
});
