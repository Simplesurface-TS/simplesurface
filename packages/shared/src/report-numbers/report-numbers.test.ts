import { describe, expect, it } from "vitest";

import {
  actionTitle,
  cagr,
  changePoints,
  consistency,
  deriveTable,
  growth,
  operand,
  parseTables,
  planCharts,
  readCell,
  readHeader,
  readPeriodLabel,
  share,
  total,
  type Derived,
  type Operand,
} from "./index.js";

// Two tables exactly as the research loop wrote them (services/research-loop/fixtures/
// section-c.response.json); citations shortened to one URL each.
const JMK = "([JMK Research](https://jmkresearch.com/fy25.pdf))";
const SECTION_C = `## Market size, share and support

### Penetration of two-wheeler sales

| Fiscal year | E2W sales (units) | Penetration (% of two-wheeler sales) | Source |
|---|---|---|---|
| FY2022 | 2,79,943 | 1.78% | ${JMK} |
| FY2023 | 7,83,400 | 4.38% | ${JMK} |
| FY2024 | 10,13,162 | 5.23% | ${JMK} |
| FY2025 | 12,03,223 | 5.97% | ${JMK} |
| FY2026 | 14,53,953 | 6.60% | ${JMK} |

### OEM market shares

| OEM | FY2025 share (%) | FY2026 share (%) | Source |
|---|---|---|---|
| Ola Electric | 29.76% | 11.50% | ${JMK} |
| TVS Motor | 20.84% | 24.40% | ${JMK} |
| Bajaj Auto | 19.73% | 20.41% | ${JMK} |
| Ather Energy | 11.60% | 17.38% | ${JMK} |
| Hero MotoCorp (Vida) | 4.20% | 10.21% | ${JMK} |
| Others | 14.16% | 16.10% | ${JMK} |
`;

const byKind = (ds: Derived[], kind: Derived["kind"]) => ds.filter((d) => d.kind === kind);

function op(partial: Partial<Operand> & Pick<Operand, "value">): Operand {
  return {
    row: 0,
    col: 1,
    label: "x",
    written: String(partial.value),
    decimals: 0,
    measure: { unit: null, currency: null, percent: false, scale: null },
    rate: false,
    period: null,
    cites: [],
    fieldIds: [],
    indian: false,
    note: null,
    ...partial,
  };
}

describe("reading cells, headers and periods", () => {
  const units = readHeader("E2W sales (units)");
  it("reads a header's measure, rate, period and name", () => {
    expect(units).toMatchObject({
      measure: { unit: "units", percent: false },
      rate: false,
      name: "E2W sales",
    });
    expect(readHeader("UK QSR sales (GBP bn)").measure).toMatchObject({
      currency: "GBP",
      scale: "billion",
    });
    expect(readHeader("Growth (% y/y)")).toMatchObject({ rate: true, measure: { percent: true } });
    expect(readHeader("FY2025 share (%)")).toMatchObject({
      name: "share",
      period: { label: "FY2025" },
    });
    expect(readHeader("UK sales (GBP m), 2024")).toMatchObject({
      name: "UK sales",
      period: { basis: "year", year: 2024 },
      measure: { currency: "GBP", scale: "million" },
    });
    expect(readHeader("(lakh units)").measure).toMatchObject({ scale: "lakh", unit: "units" });
  });

  it("reads periods: FY, CY, bare years and Indian fiscal spans", () => {
    expect(readPeriodLabel("FY2022")).toEqual({ basis: "FY", year: 2022, label: "FY2022" });
    expect(readPeriodLabel("FY 2024-25")).toEqual({ basis: "FY", year: 2025, label: "FY2025" });
    expect(readPeriodLabel("FY25")).toEqual({ basis: "FY", year: 2025, label: "FY2025" });
    expect(readPeriodLabel("CY2024")).toEqual({ basis: "CY", year: 2024, label: "CY2024" });
    expect(readPeriodLabel("2024")).toEqual({ basis: "year", year: 2024, label: "2024" });
    expect(readPeriodLabel("Ola Electric")).toBeNull();
    expect(readPeriodLabel("2024 (est.)")).toBeNull();
  });

  it("reads Indian and international grouping, scales, currencies and per cents", () => {
    expect(readCell("14,53,953", units)).toMatchObject({
      kind: "number",
      value: 1453953,
      indian: true,
    });
    expect(readCell("948,508", units)).toMatchObject({
      kind: "number",
      value: 948508,
      indian: false,
    });
    const gbp = readHeader("UK QSR sales (GBP bn)");
    expect(readCell("£23.7bn (takeaway & fast-food restaurants)", gbp)).toMatchObject({
      kind: "number",
      value: 23.7e9,
      measure: { currency: "GBP", scale: "billion" },
      note: "takeaway & fast-food restaurants",
    });
    expect(readCell("-2.1%", readHeader("Growth (% y/y)"))).toMatchObject({
      kind: "number",
      value: -2.1,
    });
    expect(readCell("₹10,000 crore", readHeader("Outlay"))).toMatchObject({
      kind: "number",
      value: 1e11,
      measure: { currency: "INR", scale: "crore" },
      indian: true,
    });
    expect(readCell("12.0", readHeader("Sales (lakh units)"))).toMatchObject({
      value: 12e5,
      indian: true,
    });
    expect(readCell("29.76", readHeader("FY2025 share (%)"))).toMatchObject({
      value: 29.76,
      decimals: 2,
      measure: { percent: true },
    });
  });

  it("keeps a figure it cannot read confidently as text, and knows an empty cell", () => {
    for (const t of ["—", "", "Not given", "Not given in GBP", "n/a"])
      expect(readCell(t, units).kind).toBe("empty");
    for (const t of [
      "about 5,000",
      "3–5%",
      "12,03,223*",
      "5 (2023)",
      "~1.2 million",
      "$5bn",
      "1,23",
    ])
      expect(readCell(t, units).kind, t).toBe("text");
    // A currency that contradicts its column.
    expect(readCell("$5bn", readHeader("Sales (GBP bn)"))).toMatchObject({ kind: "text" });
    // Currencies beyond the first four, from the one table (CURRENCY_ISO).
    expect(readCell("PKR 119.20 billion", readHeader("Revenue"))).toMatchObject({
      kind: "number",
      value: 119.2e9,
      measure: { currency: "PKR", scale: "billion" },
    });
    expect(readHeader("Exports (VND trillion)").measure).toMatchObject({
      currency: "VND",
      scale: "trillion",
    });
    expect(readCell("VND 5 trillion", readHeader("Exports (USD bn)"))).toMatchObject({
      kind: "text",
    });
    // Two spellings of one figure agree: a number; two that disagree: text.
    expect(readCell("11,49,307 / 1.149 million", units)).toMatchObject({
      kind: "number",
      value: 1149307,
      note: "also written as 1.149 million",
    });
    expect(readCell("11,49,307 / 1.4 million", units).kind).toBe("text");
  });
});

describe("parsing the recorded India section's tables", () => {
  const [pen, oem] = parseTables(SECTION_C);

  it("finds both tables with their headings, shapes, label and source columns", () => {
    expect(pen!.heading).toBe("Penetration of two-wheeler sales");
    expect(pen!.shape).toBe("time_rows");
    expect(pen!.columns.map((c) => c.role)).toEqual(["label", "value", "value", "source"]);
    expect(oem!.heading).toBe("OEM market shares");
    expect(oem!.shape).toBe("time_cols");
    expect(oem!.rows.map((r) => r.label)).toContain("Hero MotoCorp (Vida)");
  });

  it("gives every value cell its period and its row's citation", () => {
    const cell = pen!.rows[3]!.cells[1]!;
    expect(cell).toMatchObject({ kind: "number", value: 1203223, period: { label: "FY2025" } });
    expect(cell.cites).toEqual([
      { title: "JMK Research", url: "https://jmkresearch.com/fy25.pdf" },
    ]);
    expect(oem!.rows[0]!.cells[2]).toMatchObject({ value: 11.5, period: { label: "FY2026" } });
  });

  it("carries the engine's field ids for the numbers in each cell", () => {
    const start = SECTION_C.indexOf("12,03,223");
    const [t] = parseTables(SECTION_C, [{ fieldId: "market:n40", start, end: start + 9 }]);
    expect(t!.rows[3]!.cells[1]!.fieldIds).toEqual(["market:n40"]);
    expect(t!.rows[2]!.cells[1]!.fieldIds).toEqual([]);
  });
});

describe("worked out by code, against hand-checked answers", () => {
  const [pen, oem] = parseTables(SECTION_C);

  it("E2W sales: year-on-year growth and CAGR FY2022–FY2026", () => {
    const d = deriveTable(pen!);
    const g = byKind(d.derived, "growth").filter((x) => x.inputs[0]!.col === 1);
    // 7,83,400 ÷ 2,79,943 − 1 = 179.84%; 14,53,953 ÷ 12,03,223 − 1 = 20.84%.
    expect(g.map((x) => Number(x.value.toFixed(2)))).toEqual([179.84, 29.33, 18.76, 20.84]);
    expect(g[3]!.formula).toBe("14,53,953 ÷ 12,03,223 − 1 = 20.8%");
    expect(g[3]!.workedOutFrom).toBe("Worked out from FY2025 · E2W sales and FY2026 · E2W sales");
    expect(g[3]!.inputs[1]!.cites[0]!.title).toBe("JMK Research");
    const c = byKind(d.derived, "cagr");
    // (14,53,953 ÷ 2,79,943)^(1/4) − 1 = 50.96%.
    expect(c).toHaveLength(1);
    expect(Number(c[0]!.value.toFixed(2))).toBe(50.96);
    // A per cent changes in points: 6.60% − 1.78% = 4.82 pp, never "grew 271%".
    const pp = byKind(d.derived, "change_pp").filter((x) => x.inputs[0]!.col === 2);
    expect(Number(pp.at(-1)!.value.toFixed(2))).toBe(4.82);
    expect(byKind(d.derived, "growth").every((x) => x.inputs[0]!.col === 1)).toBe(true);
  });

  it("OEM shares: parts against an implied 100%, change in points per OEM", () => {
    const d = deriveTable(oem!);
    const checks = byKind(d.derived, "consistency");
    expect(checks.map((x) => Number(x.value.toFixed(2)))).toEqual([100.29, 100]);
    expect(checks.every((x) => x.check!.flagged === false)).toBe(true);
    expect(d.breakdowns.map((b) => b.consistent)).toEqual([true, true]);
    const ola = byKind(d.derived, "change_pp").find((x) => x.inputs[0]!.row === 0)!;
    expect(Number(ola.value.toFixed(2))).toBe(-18.26);
    expect(ola.formula).toBe("11.50% − 29.76% = −18.26 pp");
  });

  it("flags parts that miss their total by more than 1% (the recorded not-found run's OEM table)", () => {
    const md = SECTION_C.replace("| Others | 14.16% | 16.10% |", "| Others | 3.78% | 3.34% |");
    const oemBad = parseTables(md)[1]!;
    const d = deriveTable(oemBad);
    const checks = byKind(d.derived, "consistency");
    // 29.76 + 20.84 + 19.73 + 11.60 + 4.20 + 3.78 = 89.91, against 100: off by 10.09%.
    expect(Number(checks[0]!.value.toFixed(2))).toBe(89.91);
    expect(Number((checks[0]!.check!.off * 100).toFixed(2))).toBe(10.09);
    expect(checks.every((x) => x.check!.flagged)).toBe(true);
    expect(planCharts(oemBad, d)).toEqual([
      expect.objectContaining({
        intent: "table",
        reason: expect.stringContaining("add to 89.91%"),
      }),
    ]);
  });

  it("shares of a stated total, and of the parts of a complete breakdown", () => {
    const md = `| Segment | Sales (units) |
|---|---|
| High-speed | 9,000 |
| Low-speed | 1,000 |
| Total | 10,050 |`;
    const t = parseTables(md)[0]!;
    const d = deriveTable(t);
    expect(byKind(d.derived, "share").map((x) => Number(x.value.toFixed(2)))).toEqual([
      89.55, 9.95,
    ]);
    // 9,000 + 1,000 = 10,000 against 10,050: off by 0.5%, within 1%.
    expect(byKind(d.derived, "consistency")[0]!.check).toMatchObject({ flagged: false });
    const md2 = md.replace("| Total | 10,050 |", "| Others | 1,000 |");
    const d2 = deriveTable(parseTables(md2)[0]!);
    expect(byKind(d2.derived, "total")[0]!.value).toBe(11000);
    expect(byKind(d2.derived, "share").map((x) => Number(x.value.toFixed(2)))).toEqual([
      81.82, 9.09, 9.09,
    ]);
  });
});

describe("derivation refuses mismatched units, currencies and periods", () => {
  const fy = (year: number) => ({ basis: "FY" as const, year, label: `FY${year}` });
  const cy = (year: number) => ({ basis: "CY" as const, year, label: `CY${year}` });
  const units = { unit: "units", currency: null, percent: false, scale: null };
  const pct = { unit: null, currency: null, percent: true, scale: null };
  const inr = { unit: null, currency: "INR", percent: false, scale: "crore" as const };
  const usd = { unit: null, currency: "USD", percent: false, scale: "million" as const };

  it("never grows across a fiscal and a calendar year", () => {
    const r = growth(
      op({ value: 100, measure: units, period: fy(2024) }),
      op({ value: 120, measure: units, period: cy(2025) })
    );
    expect(r).toMatchObject({
      ok: false,
      refused: { reason: "different period bases (FY2024 and CY2025)" },
    });
    expect(
      cagr(
        op({ value: 100, measure: units, period: fy(2022) }),
        op({ value: 120, measure: units, period: cy(2025) })
      ).ok
    ).toBe(false);
  });

  it("never grows across years that are not one apart, or a figure with no period", () => {
    expect(
      growth(
        op({ value: 100, measure: units, period: fy(2022) }),
        op({ value: 120, measure: units, period: fy(2024) })
      )
    ).toMatchObject({
      ok: false,
      refused: { reason: "FY2022 and FY2024 are not one year apart" },
    });
    expect(
      growth(
        op({ value: 100, measure: units }),
        op({ value: 120, measure: units, period: fy(2024) })
      ).ok
    ).toBe(false);
  });

  it("never combines units with a per cent, or two currencies", () => {
    expect(
      growth(
        op({ value: 100, measure: units, period: fy(2024) }),
        op({ value: 6, measure: pct, period: fy(2025) })
      )
    ).toMatchObject({
      ok: false,
      refused: { reason: expect.stringContaining("different units") },
    });
    expect(
      share(
        op({ value: 5e9, measure: inr, period: fy(2025) }),
        op({ value: 1e9, measure: usd, period: fy(2025) })
      )
    ).toMatchObject({
      ok: false,
      refused: { reason: "different currencies (INR and USD)" },
    });
    expect(total([op({ value: 1, measure: inr }), op({ value: 2, measure: usd })]).ok).toBe(false);
    expect(
      changePoints(
        op({ value: 5, measure: units, period: fy(2024) }),
        op({ value: 6, measure: units, period: fy(2025) })
      ).ok
    ).toBe(false);
  });

  it("never sums or shares across periods, and never grows a per cent", () => {
    expect(
      total([
        op({ value: 1, measure: units, period: fy(2024) }),
        op({ value: 2, measure: units, period: fy(2025) }),
      ])
    ).toMatchObject({
      ok: false,
      refused: { reason: "different periods (FY2024 and FY2025)" },
    });
    expect(
      share(
        op({ value: 1, measure: units, period: fy(2024) }),
        op({ value: 2, measure: units, period: fy(2025) })
      ).ok
    ).toBe(false);
    expect(
      consistency(
        [
          op({ value: 60, measure: pct, period: fy(2025) }),
          op({ value: 40, measure: pct, period: fy(2024) }),
        ],
        "implied_100"
      ).ok
    ).toBe(false);
    expect(
      growth(
        op({ value: 5, measure: pct, period: fy(2024) }),
        op({ value: 6, measure: pct, period: fy(2025) })
      )
    ).toMatchObject({
      ok: false,
      refused: { reason: "a per cent changes in points, not per cent" },
    });
  });

  it("never grows, sums or shares a stated growth rate", () => {
    const md = `| Year | Sales (GBP bn) | Growth (% y/y) |
|---|---|---|
| 2023 | £24.2bn | 3.0% |
| 2024 | £23.7bn | -2.1% |`;
    const t = parseTables(md)[0]!;
    const d = deriveTable(t);
    expect(d.derived.every((x) => x.inputs.every((i) => i.col === 1))).toBe(true);
    expect(growth(operand(t, 0, 2)!, operand(t, 1, 2)!)).toMatchObject({ ok: false });
    // Titles work growth out from the levels (24.2 to 23.7 is −2.07%), never from the rate column.
    const plan = {
      intent: "table" as const,
      columns: [1, 2],
      rows: [0, 1],
      seriesIn: "columns" as const,
      reason: "",
    };
    expect(actionTitle(t, d, plan, { fallback: "UK" })).toMatchObject({
      template: "level_growth",
      text: "Sales fell 2.1% to £23.7bn in 2024",
    });
  });

  it("never states a figure whose note narrows what it counts", () => {
    // As the recorded UK section writes it: one year given, the one before not.
    const md = `| Year | UK QSR sales (GBP bn) | Growth (% y/y) |
|---|---|---|
| 2023 | Not given | Not given |
| 2024 | £23.7bn (takeaway & fast-food restaurants) | -2.1% |`;
    const t = parseTables(md)[0]!;
    const d = deriveTable(t);
    const plan = {
      intent: "table" as const,
      columns: [1, 2],
      rows: [0, 1],
      seriesIn: "columns" as const,
      reason: "",
    };
    expect(actionTitle(t, d, plan, { fallback: "UK QSR market" })).toMatchObject({
      template: "fallback",
      text: "UK QSR market",
    });
    // Without the note, the table's own growth rate beside it is stated as written.
    const bare = parseTables(md.replace(" (takeaway & fast-food restaurants)", ""))[0]!;
    expect(actionTitle(bare, deriveTable(bare), plan, { fallback: "UK QSR market" })).toMatchObject(
      {
        template: "stated_rate",
        text: "UK QSR sales fell 2.1% to £23.7bn in 2024",
      }
    );
    // A second spelling of the same figure is no such note.
    const md2 = `| Fiscal year | E2W sales (units) |
|---|---|
| FY2025 | 11,49,307 / 1.149 million |
| FY2026 | 14,01,663 / 1.40 million |`;
    const t2 = parseTables(md2)[0]!;
    const d2 = deriveTable(t2);
    const plan2 = {
      intent: "table" as const,
      columns: [1],
      rows: [0, 1],
      seriesIn: "columns" as const,
      reason: "",
    };
    expect(actionTitle(t2, d2, plan2, { fallback: "E2W" }).text).toBe(
      "E2W sales rose 22% to 14 lakh units in FY2026"
    );
  });

  it("a table mixing fiscal and calendar years grows nothing across them", () => {
    const md = `| Year | Sales (units) |
|---|---|
| FY2023 | 100 |
| CY2024 | 120 |
| FY2025 | 150 |`;
    const t = parseTables(md)[0]!;
    const d = deriveTable(t);
    expect(byKind(d.derived, "growth")).toHaveLength(0);
    expect(d.refused.map((r) => r.reason)).toContain("different period bases (FY2023 and CY2024)");
  });
});

describe("chart plans and action titles on the recorded India section", () => {
  const [pen, oem] = parseTables(SECTION_C);
  const dPen = deriveTable(pen!);
  const dOem = deriveTable(oem!);

  it("splits sales and penetration into two time series; the OEM shares are a whole over time", () => {
    expect(planCharts(pen!, dPen).map((p) => [p.intent, p.columns])).toEqual([
      ["time_series", [1]],
      ["time_series", [2]],
    ]);
    const [o] = planCharts(oem!, dOem);
    expect(o).toMatchObject({ intent: "breakdown_over_time", columns: [1, 2], seriesIn: "rows" });
    // Largest first in the latest period, Others last.
    expect(o!.rows.map((r) => oem!.rows[r]!.label)).toEqual([
      "TVS Motor",
      "Bajaj Auto",
      "Ather Energy",
      "Ola Electric",
      "Hero MotoCorp (Vida)",
      "Others",
    ]);
  });

  it("titles each slide from its own values", () => {
    const [sales, penetration] = planCharts(pen!, dPen);
    const opts = { fallback: "Market size, share and support" };
    expect(actionTitle(pen!, dPen, sales!, opts)).toMatchObject({
      text: "E2W sales rose 21% to 14.5 lakh units in FY2026",
      template: "level_growth",
    });
    expect(actionTitle(pen!, dPen, penetration!, opts).text).toBe(
      "Penetration rose from 1.78% to 6.60% between FY2022 and FY2026"
    );
    const t = actionTitle(oem!, dOem, planCharts(oem!, dOem)[0]!, opts);
    expect(t.text).toBe("TVS Motor, Bajaj Auto and Ather Energy held 62% in FY2026");
    // 24.40 + 20.41 + 17.38 = 62.19.
    expect(Number(t.derived[0]!.value.toFixed(2))).toBe(62.19);
  });

  it("never states a number the grader doubts: the next template, else the fallback", () => {
    const start = SECTION_C.indexOf("14,53,953");
    const [p] = parseTables(SECTION_C, [{ fieldId: "market:n50", start, end: start + 9 }]);
    const d = deriveTable(p!);
    const plan = planCharts(p!, d)[0]!;
    const t = actionTitle(p!, d, plan, { fallback: "Market", doubtful: new Set(["market:n50"]) });
    expect(t.text).toBe("Market");
    expect(t.template).toBe("fallback");
  });

  it("stays at 12 words or fewer, else falls back", () => {
    const md = `| Company | FY2025 share (%) |
|---|---|
| Alpha Beta Gamma Holdings | 40% |
| Delta Epsilon Zeta Industries | 35% |
| Eta Theta Iota Manufacturing | 20% |
| Others | 5% |`;
    const t = parseTables(md)[0]!;
    const d = deriveTable(t);
    const plan = planCharts(t, d)[0]!;
    expect(plan.intent).toBe("breakdown");
    const title = actionTitle(t, d, plan, { fallback: "Shares" });
    // Three names (and then two) run past 12 words: the leader says what can be said.
    expect(title).toMatchObject({
      text: "Alpha Beta Gamma Holdings led with 40% in FY2025",
      template: "leader",
    });
    expect(title.text.split(" ").length).toBeLessThanOrEqual(12);
  });
});
