// Indian English (2026-09-25, section C): lakh and crore, Indian digit grouping and Indian fiscal
// years (FY2025 = 1 April 2024 to 31 March 2025), read through lang.ts's "en-in" pack. A small
// registry of its own, so these readers are pinned before any section C plan exists.
import { describe, expect, it } from "vitest";
import { assembleCandidates, classifyPeriodToken } from "../bind.js";
import { checkCandidate } from "../check.js";
import { EN, EN_IN, fiscalYearEnd, fiscalYearLabel } from "../lang.js";
import { detectConvention, extractCandidates } from "../numbers.js";
import type { Registry } from "../plan.js";
import type { Passage, PlanField, Source } from "../types.js";

const registry: Registry = {
  languages: ["en-in"],
  regions: { india: ["India", "Indian"] },
  otherRegions: ["China"],
  concepts: {
    e2w_sales: {
      cueWords: ["electric two-wheeler sales", "E2W sales"],
      confusables: ["production", "exports"],
    },
    scheme_outlay: { cueWords: ["outlay"], confusables: ["disbursed"] },
  },
  units: {
    vehicles: {
      kind: "mass",
      for: ["units"],
      accept: { units: 1, "lakh units": 1e5, "million units": 1e6 },
      scalable: ["units"],
      otherwise: "'{token}' is not a count of vehicles",
    },
    inr: {
      kind: "amount",
      for: ["INR crore"],
      scale: "crore",
      otherwise: "'{token}' is not a scale for a rupee amount",
    },
  },
  scaleWords: { lakh: 0.1, million: 1 },
  currencies: { INR: ["INR", "Rs", "₹", "rupees"] },
  usPageRule: { hostSuffixes: [], textMarkers: [] },
  sourceTiers: {},
  queryTemplates: {},
  knownUrls: [],
};
const base = {
  exhibitId: "x",
  targetId: "T1",
  label: "",
  measure: "level" as const,
  region: "india",
  forecast: false,
  currentPeriod: false,
  entity: null,
  signed: false,
  definition: "d",
  notThis: ["n"],
};
const salesFY25: PlanField = {
  ...base,
  id: "sales:FY2025",
  concept: "e2w_sales",
  units: ["units"],
  currencies: [],
  period: "FY2025",
  granularity: "fiscal_year",
};
const sales2024: PlanField = {
  ...salesFY25,
  id: "sales:2024",
  period: "2024",
  granularity: "year",
};
const outlay: PlanField = {
  ...base,
  id: "outlay",
  concept: "scheme_outlay",
  units: ["INR crore"],
  currencies: ["INR"],
  period: "FY2025",
  granularity: "fiscal_year",
};

const SOURCE: Source = {
  id: "S1",
  url: "https://example.in/1",
  title: "",
  host: "example.in",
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
// `convention`: the page's decimal convention; a lone "10,000" is ambiguous (§7 P4) until the
// rest of the page decides it, so a one-sentence test states it.
function run(
  text: string,
  field: PlanField,
  value: number,
  source: Source = SOURCE,
  convention = detectConvention(text)
) {
  const passage: Passage = {
    id: "S1-p1",
    sourceId: "S1",
    kind: "sentence",
    text,
    start: 0,
    end: text.length,
    locator: "paragraph 1",
  };
  const candidate = assembleCandidates(passage, convention, registry, { title: "" }).find(
    (c) => Math.abs(c.value - value) < 1e-9
  );
  if (!candidate) throw new Error(`no candidate ${value} in ${JSON.stringify(text)}`);
  return {
    bind: candidate.bind,
    result: checkCandidate(field, candidate, candidate.bind, passage, source, registry, text),
  };
}

describe("Indian digit grouping", () => {
  it.each<[string, number]>([
    ["9,48,561 units", 948561],
    ["10,00,000 units", 1000000],
    ["1,23,45,678.5 rupees", 12345678.5],
    ["1,234,567 units", 1234567], // Western grouping still reads as before
    ["12,345.6 units", 12345.6],
  ])("%s", (text, value) => {
    expect(extractCandidates(text, detectConvention(text)).map((c) => c.value)).toEqual([value]);
  });
  it("an Indian-grouped number votes dot-decimal, never comma-decimal", () => {
    expect(detectConvention("sales of 9,48,561 units and 17,52,406 units")).toBe("dot-decimal");
  });
});

describe("the en pack is unchanged (sections A and B)", () => {
  it("reads no fiscal years and no lakh or crore; only en-in does", () => {
    expect(EN.fiscalYear).toBeUndefined();
    expect(Object.keys(EN.scale)).not.toContain("lakh");
    expect(Object.keys(EN_IN.scale)).toEqual(
      expect.arrayContaining(["lakh", "crore", "cr", "lakh crore"])
    );
  });
});

describe("fiscal-year labels", () => {
  it.each<[string, string | undefined]>([
    ["FY25", "FY2025"],
    ["FY 2025", "FY2025"],
    ["FY'25", "FY2025"],
    ["FY2024-25", "FY2025"],
    ["FY24-25", "FY2025"],
    ["2024-25", "FY2025"],
    ["2024–25", "FY2025"],
    ["2024-2025", "FY2025"],
    ["fiscal 2025", "FY2025"],
    ["financial year 2024-25", "FY2025"],
    ["FY26E", "FY2026"],
    ["FY21-25", undefined],
    ["2020-24", undefined],
    ["2025", undefined],
  ])("%s -> %s", (token, label) => {
    expect(fiscalYearLabel(token)).toBe(label);
  });
  it("FY2025 ends on 31 March 2025", () => {
    expect(fiscalYearEnd("FY2025")?.toISOString().slice(0, 10)).toBe("2025-03-31");
  });
  it.each<[string, string]>([
    ["FY25", "fiscal_year"],
    ["2024-25", "fiscal_year"],
    ["fiscal 2025", "fiscal_year"],
    ["FY21-25", "other"],
    ["Q3FY25", "other"],
    ["H1 FY26", "other"],
    ["9MFY25", "other"],
    ["2024", "year"],
  ])("%s is a %s period", (token, kind) => {
    expect(classifyPeriodToken(token)).toBe(kind);
  });
  it("fiscal-year spellings and their quarters are never number candidates", () => {
    const text = "Sales were 4.2 lakh units in Q3FY25, 11.5 lakh units in FY25 and 9.5 in 2023-24.";
    expect(extractCandidates(text, "dot-decimal", [EN_IN]).map((c) => c.value)).toEqual([
      4.2, 11.5, 9.5,
    ]);
  });
});

describe("lakh, crore and fiscal years through bind and check", () => {
  it.each<[string, number, number]>([
    ["Electric two-wheeler sales in India reached 11.5 lakh units in FY25.", 11.5, 1150000],
    ["Electric two-wheeler sales in India reached 11,49,334 units in 2024-25.", 1149334, 1149334],
    ["In fiscal 2025, E2W sales in India stood at 1.15 million units.", 1.15, 1150000],
    ["Electric two-wheeler sales in India reached 11.5 lakh units in FY2024-25.", 11.5, 1150000],
  ])("%s", (text, value, converted) => {
    const { result } = run(text, salesFY25, value);
    expect(result.dims.period.state).toBe("ok");
    expect(result.dims.unit.state).toBe("ok");
    expect(result.convertedValue).toBe(converted);
  });
  it.each<[string, number, number]>([
    ["The scheme's outlay in India is Rs 10,000 crore for FY25.", 10000, 10000],
    ["The scheme's outlay in India is ₹500 cr for FY25.", 500, 500],
    ["The scheme's outlay in India is INR 2,671 crore for FY25.", 2671, 2671],
    ["The scheme's outlay in India is Rs 1.5 lakh crore for FY25.", 1.5, 150000],
  ])("%s", (text, value, converted) => {
    const { result } = run(text, outlay, value, SOURCE, "dot-decimal");
    expect(result.dims.unit.state).toBe("ok");
    expect(result.dims.currency.state).toBe("ok");
    expect(result.convertedValue).toBe(converted);
  });
  it("a calendar-year field refuses a fiscal-year figure", () => {
    const { result } = run(
      "Electric two-wheeler sales in India reached 11.5 lakh units in FY25.",
      sales2024,
      11.5
    );
    expect(result.dims.period).toMatchObject({
      state: "mismatch",
      reason: "'FY25' is a fiscal_year, field wants a year",
    });
  });
  it("a fiscal-year field refuses a calendar-year figure", () => {
    const { result } = run(
      "Electric two-wheeler sales in India reached 11.4 lakh units in 2024.",
      salesFY25,
      11.4
    );
    expect(result.dims.period).toMatchObject({
      state: "mismatch",
      reason: "'2024' is a year, field wants a fiscal_year",
    });
  });
  it("another fiscal year, a fiscal quarter or a span of years is refused", () => {
    expect(
      run("Electric two-wheeler sales in India reached 9.5 lakh units in 2023-24.", salesFY25, 9.5)
        .result.dims.period.state
    ).toBe("mismatch");
    expect(
      run("Electric two-wheeler sales in India reached 3.1 lakh units in Q3FY25.", salesFY25, 3.1)
        .result.dims.period.state
    ).toBe("mismatch");
    expect(
      run(
        "Electric two-wheeler sales in India grew to 11.5 lakh units over FY21-25.",
        salesFY25,
        11.5
      ).result.dims.period.state
    ).toBe("mismatch");
  });
  it("a page dated before 31 March 2025 cannot report FY2025 as actual", () => {
    const early = { ...SOURCE, pageDate: "2025-02-10" };
    const { result } = run(
      "Electric two-wheeler sales in India reached 11.5 lakh units in FY25.",
      salesFY25,
      11.5,
      early
    );
    expect(result.dims.period.state).toBe("mismatch");
  });
});
