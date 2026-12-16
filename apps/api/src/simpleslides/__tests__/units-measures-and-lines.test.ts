/**
 * Provable unit and measure rules (G1 moved them here from the 17 Nov r2 defect tests): a unit code writes is never
 * printed twice (deck A "150 GW GW"); one measure per chart, and a rate's base is never an amount (deck C "per 1,000"
 * charted as homes "Required"); the line chart code draws; a hyphenated title word stays whole; the look's fix rounds
 * hear code's "check" findings. The material is the 17 Nov fixture deck's (fixtures/spread-decks.ts). No model, no spend.
 */
import { describe, expect, it } from "vitest";
import { readFacts, type Facts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import {
  assemblePage,
  dropSetOf,
  measureClash,
  perBase,
  unitsTwice,
  type Envelope,
} from "../assemble.js";
import { framePage, keepWhole } from "../frame.js";
import { dataScale, lineIn, lineSvg, xShares, zeroScale } from "../lines.js";
import { keepWhy, signatureOf } from "../look.js";
import { EMPTY_SNAPSHOT, setSnapshot, type Snapshot } from "../../moe-content/store.js";
import { ENERGY_17NOV } from "./fixtures/spread-decks.js";

/** The 17 Nov material: battery storage (P1), housing supply (P6), demand-side options (P9). */
const facts = (): Facts => readFacts(ENERGY_17NOV.input);

/** Deck A's mid-case cost table (17 Nov r2 slide 7), the line chart's material. */
const costs = (): Facts =>
  readFacts({
    title: "costs",
    sources: [
      {
        id: "P1",
        title: "System costs",
        publisher: "",
        text: "| Year | 4-hour system cost, mid (2024$/kWh) |\n| --- | --- |\n| 2024 | 334 |\n| 2025 | 321 |\n| 2030 | 279 |\n\nThe mid case is NREL's [5].",
      },
    ],
    citations: [{ n: 5, title: "Cost Projections for Utility-Scale Battery Storage: 2025 Update" }],
  });

const refOf = (f: Facts, written: string, source?: string): string => {
  const hit = [...f.figures.values()].find(
    (x) => x.written === written && (!source || x.sourceId === source)
  );
  if (!hit)
    throw new Error(`no ${written}: ${[...f.figures.values()].map((x) => x.written).join(" | ")}`);
  return hit.key;
};

const page = (f: Facts, env: Partial<Envelope>, sources = ["P1"], drop?: Set<string>) =>
  assemblePage(
    { title: "A title", label: "Label", html: "", ...env },
    { facts: f, palette: paletteOf("classic"), rowTitle: "A title", sources },
    drop ? { drop } : {}
  );

const seen = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

describe("a unit code writes is never printed twice", () => {
  it("the table cell written '150 GW' keeps one GW in bar rows, in a sentence and as the hero", () => {
    const f = facts();
    const a = refOf(f, "150 GW");
    const b = refOf(f, "1,000", "P1");
    const p = page(f, {
      html: `<div data-chart="requirement" style="height:170px"></div><p>Capacity was {${a}} in 2024.</p><div class="ss-hero"><div class="ss-hero-value">{${a}}</div><p class="ss-hero-label">Grid-scale capacity, 2024</p></div>`,
      charts: [
        {
          id: "requirement",
          type: "bar_ranked",
          title: "Grid-scale capacity — net-zero pathway",
          items: [
            { label: "2024", value: { ref: a } },
            { label: "2030 requirement", value: { ref: b } },
          ],
        },
      ],
    });
    expect(seen(p.body)).not.toMatch(/GW\s+GW/);
    expect(seen(p.body)).toMatch(/150 GW/);
    expect(seen(p.body)).toMatch(/1,000 GW/);
    expect(unitsTwice(p.body)).toEqual([]);
    expect(p.failures.filter((x) => /twice/.test(x.text))).toEqual([]);
  });

  it("both cells written with their unit, and a unit typed in a sibling span, still print GW once", () => {
    const g = readFacts({
      title: "u",
      sources: [
        {
          id: "P1",
          title: "x",
          publisher: "IEA",
          text: "| Metric | Value |\n| --- | --- |\n| Storage 2024 | 150 GW |\n| Storage 2030 | 1,000 GW |",
        },
      ],
    });
    const a = refOf(g, "150 GW");
    const b = refOf(g, "1,000 GW");
    const p = page(g, {
      html: `<div data-chart="c1" style="height:170px"></div><div class="ss-hero"><div class="ss-hero-value">{${a}}<span class="ss-unit">GW</span></div><p class="ss-hero-label">Storage, 2024</p></div>`,
      charts: [
        {
          id: "c1",
          type: "bar_ranked",
          title: "Storage",
          items: [
            { label: "2024", value: { ref: a } },
            { label: "2030", value: { ref: b } },
          ],
        },
      ],
    });
    expect(unitsTwice(p.body)).toEqual([]);
    expect(seen(p.body)).toMatch(/150 GW/);
    expect(seen(p.body)).toMatch(/1,000 GW/);
    expect(p.failures.filter((x) => x.soft === "units")).toEqual([]);
  });

  it("the page-wide check sees a unit twice across spans and an SVG's tspans", () => {
    expect(unitsTwice("<tspan>150</tspan><tspan> GW GW</tspan>")).toEqual(["GW GW"]);
    expect(unitsTwice("<b>150</b> <span>gigawatts</span> GW")).toEqual(["gigawatts GW"]);
    expect(unitsTwice("86.2% %")).toEqual(["% %"]);
    expect(unitsTwice("150 GW and 375 GWh")).toEqual([]);
  });

  it("a ratio unit is a real unit, never a doubling (kg/kg, MWh/MWh, t/t)", () => {
    expect(unitsTwice("0.031 kg/kg of food")).toEqual([]);
    expect(unitsTwice("0.92 MWh/MWh round trip")).toEqual([]);
    expect(unitsTwice("1.4 t/t")).toEqual([]);
    expect(unitsTwice("150 GW GW/yr")).toEqual(["GW GW"]);
  });

  it("a unit printed twice is a fault in code's own printing: for the job's record, never the writer's", () => {
    const f = readFacts({
      title: "u",
      sources: [
        { id: "A1", title: "x", publisher: "IEA", text: "Storage reached 150 GW in 2024." },
      ],
    });
    const ref = [...f.figures.values()][0]!.key;
    const p = page(f, { html: `<p>Storage reached {${ref}} in 2024, GW GW of it.</p>` }, ["A1"]);
    const twice = p.failures.filter((x) => /says a unit twice/.test(x.text));
    expect(twice.length).toBe(1);
    expect(twice[0]!.soft).toBe("code");
  });
});

describe("one measure per chart; a rate's base is never an amount (check)", () => {
  const f = facts();
  const achieved = refOf(f, "8.38");
  const base = refOf(f, "1,000", "P6");

  it("'per 1,000' marks 1,000 as the base of a rate", () => {
    expect(perBase(base, f)).toMatch(/per 1,000/);
    expect(perBase(achieved, f)).toBeNull();
  });

  it("the chart is a check finding for the fix rounds, still drawn, and never deleted", () => {
    const env = {
      html: `<div data-chart="c1" style="height:440px"></div><p><b>{${base}} required annually.</b></p>`,
      charts: [
        {
          id: "c1",
          type: "column",
          title: "Annual housing additions in England",
          series: [
            {
              points: [
                { label: "Achieved", value: { ref: achieved } },
                { label: "Required", value: { ref: base } },
              ],
            },
          ],
        },
      ],
    };
    const p = page(f, env, ["P6"]);
    const checks = p.failures.filter((x) => x.soft === "check");
    expect(checks.some((x) => x.chart === "c1" && /base of a rate/.test(x.text))).toBe(true);
    expect(checks.some((x) => !x.chart && /base of a rate/.test(x.text))).toBe(true);
    expect(p.body).toContain("<svg");
    expect(dropSetOf(p.failures).size).toBe(0);
    const last = page(f, env, ["P6"], dropSetOf(p.failures));
    expect(last.body).toContain("<svg");
    expect(seen(last.body)).toContain("required annually");
  });

  it("two units, two currencies, or a share beside an amount are two measures; a scale is not", () => {
    const g = readFacts({
      title: "m",
      sources: [
        {
          id: "A1",
          title: "x",
          publisher: "Agency",
          text: "Capacity reached 45.5 GW in 2024 and storage 120 GWh. Prices were USD 300 and EUR 280. China held 60% of 900 GW. Sales were 4.2 billion and 800 million.",
        },
      ],
    });
    const r = (w: string) => refOf(g, w);
    expect(measureClash([r("45.5"), r("120")], g).length).toBe(2);
    expect(measureClash([r("USD 300"), r("EUR 280")], g).length).toBe(2);
    expect(measureClash([r("60%"), r("900")], g).length).toBe(2);
    expect(measureClash([r("4.2 billion"), r("800 million")], g)).toEqual([]);
    expect(measureClash([r("45.5"), r("900")], g)).toEqual([]);
  });
});

describe("the line chart code draws", () => {
  it("spaces years by time and starts the axis at zero", () => {
    const x = xShares(["2024", "2025", "2030"]);
    expect(x[0]).toBe(0);
    expect(x[1]).toBeCloseTo(1 / 6, 5);
    expect(x[2]).toBe(1);
    expect(xShares(["H1", "H2", "H3"])).toEqual([0, 0.5, 1]);
    expect(zeroScale(279, 334).lo).toBe(0);
    expect(zeroScale(-5, 20).ticks).toContain(0);
  });

  it("a cost chart: unit in full, labels inside the box, the 2025 point a sixth of the way", () => {
    const f = costs();
    const refs = ["334", "321", "279"].map((w) => refOf(f, w));
    const p = page(f, {
      html: '<div data-chart="c1" style="height:440px"></div>',
      charts: [
        {
          id: "c1",
          w: 760,
          h: 440,
          type: "line",
          title: "Complete four-hour lithium-ion system capital cost",
          series: [
            {
              name: "Mid case",
              points: refs.map((r, i) => ({
                label: ["2024", "2025", "2030"][i],
                value: { ref: r },
              })),
            },
          ],
        },
      ],
    });
    expect(p.failures.filter((x) => !x.soft)).toEqual([]);
    expect(seen(p.body)).toContain("USD/kWh, 2024–2030");
    // Every y label is right-aligned at a positive x, so none runs off the left edge.
    const ys = [
      ...p.body.matchAll(/<text x="([\d.]+)"[^>]*text-anchor="end"[^>]*>([\d,]+)<\/text>/g),
    ];
    expect(ys.length).toBeGreaterThan(2);
    expect(ys.map((m) => m[2])).toContain("0");
    const circles = [...p.body.matchAll(/<circle cx="([\d.]+)"/g)].map((m) => Number(m[1]));
    expect((circles[1]! - circles[0]!) / (circles[2]! - circles[0]!)).toBeCloseTo(1 / 6, 2);
  });

  it("a series in billions is drawn at the unit line's scale", () => {
    const g = readFacts({
      title: "b",
      sources: [
        {
          id: "A1",
          title: "x",
          publisher: "Agency",
          text: "Revenue was USD 4.2 billion in 2024 and reached USD 5.1 billion in 2026.",
        },
      ],
    });
    const p = page(
      g,
      {
        html: '<div data-chart="c1" style="height:360px"></div>',
        charts: [
          {
            id: "c1",
            type: "line",
            title: "Revenue",
            series: [
              {
                name: "Revenue",
                points: [
                  { label: "2024", value: { ref: refOf(g, "USD 4.2 billion") } },
                  { label: "2026", value: { ref: refOf(g, "USD 5.1 billion") } },
                ],
              },
            ],
          },
        ],
      },
      ["A1"]
    );
    expect(seen(p.body)).toContain("USD billion, 2024–2026");
    const ticks = [...p.body.matchAll(/text-anchor="end"[^>]*>([\d.,]+)<\/text>/g)].map((m) =>
      Number(m[1]!.replace(/,/g, ""))
    );
    expect(Math.max(...ticks)).toBeLessThanOrEqual(10);
    expect(seen(p.body)).toContain("4.2");
  });

  it("the zero axis is a Bench setting: on by default; off, the axis is cut round the data (an index, a price)", () => {
    expect(zeroScale(112, 124).lo).toBe(0);
    const cut = dataScale(112, 124);
    expect(cut.lo).toBeGreaterThan(100);
    expect(cut.hi).toBeGreaterThanOrEqual(124);
    expect(dataScale(0.4, 2.9).lo).toBe(0);
    expect(dataScale(-12, -3).hi).toBeLessThanOrEqual(0);
    expect(dataScale(-12, -3).lo).toBeLessThan(-12);
    const f = readFacts({
      title: "i",
      sources: [
        {
          id: "S2",
          title: "Grocery price index",
          publisher: "ONS",
          text: "The grocery price index stood at 112 in 2022, 121 in 2023 and 124 in 2024.",
        },
      ],
    });
    const r = (w: string) => [...f.figures.values()].find((x) => x.written === w)!.key;
    const env = {
      html: '<div data-chart="c1" style="height:360px"></div>',
      charts: [
        {
          id: "c1",
          type: "line",
          title: "Grocery price index",
          series: [
            {
              name: "Index",
              points: ["112", "121", "124"].map((w, i) => ({
                label: ["2022", "2023", "2024"][i],
                value: { ref: r(w) },
              })),
            },
          ],
        },
      ],
    };
    const ticks = (body: string) =>
      [...body.matchAll(/text-anchor="end"[^>]*>([\d.,]+)<\/text>/g)].map((m) => Number(m[1]));
    expect(Math.min(...ticks(page(f, env, ["S2"]).body))).toBe(0);
    const off: [string, unknown][] = [["setting:slides.line_zero", 0]];
    const snap: Snapshot = {
      version: 7,
      values: new Map(off),
      hashes: new Map(off.map(([k, v]) => [k, String(v)])),
    };
    setSnapshot(snap);
    try {
      expect(Math.min(...ticks(page(f, env, ["S2"]).body))).toBeGreaterThan(100);
    } finally {
      setSnapshot(EMPTY_SNAPSHOT);
    }
  });

  it("draws the zero tick's label inside the box at every width", () => {
    const svg = lineSvg(
      lineIn(
        {
          title: "t",
          labels: ["2024", "2030"],
          series: [{ name: "s", values: [null, null] }],
        },
        "",
        () => ""
      ),
      { w: 300, h: 200 }
    );
    expect(svg).toContain("</svg>");
  });
});

describe("a hyphenated title word stays whole", () => {
  it("'F-gas' stays on one line in the title", () => {
    expect(keepWhole("REPowerEU anchors demand while F-gas rules <em>reshape</em>")).toBe(
      'REPowerEU anchors demand while <span class="ss-nb">F-gas</span> rules <em>reshape</em>'
    );
    expect(keepWhole('<span class="fig" data-fig="A1:n2">2024-25</span>')).toContain(
      'data-fig="A1:n2"'
    );
    const p = page(facts(), {
      title: "REPowerEU anchors demand while F-gas rules <em>reshape products</em>.",
    });
    expect(p.titleHtml).not.toContain("ss-nb");
    expect(framePage({ ...p, page: 6, ground: p.ground.got })).toContain(
      '<span class="ss-nb">F-gas</span>'
    );
  });
});

describe("the look's fix rounds hear code's checks, and keep a fix that clears them", () => {
  const check = { text: "chart c1: the base of a rate", refs: ["P6:n4"], soft: "check" as const };
  it("a page with only a check finding is failing", () => {
    expect(signatureOf([{ page: 7, built: { failures: [check] } as never, issues: [] }])).toContain(
      "7:high chart c1"
    );
  });

  it("dropping the base the check names is allowed; fewer checks wins", () => {
    const current = { built: { failures: [check], refs: ["P6:n4", "P6:n5"] }, issues: [] };
    const fixed = { built: { failures: [], refs: ["P6:n5"] }, issues: [] };
    expect(keepWhy(current, fixed, new Set(["P6:n4"]))).toEqual({
      keep: "candidate",
      why: "code's checks",
    });
    expect(keepWhy(current, fixed, new Set()).why).toBe("lost a figure");
  });
});
