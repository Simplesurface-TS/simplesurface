/**
 * fix-walk-1207: the 7 Dec walks' defects, reproduced from fixtures and held. No database, no browser, no model (the
 * writer and the fixer are stub hosts that return fixed replies).
 *
 * A  Charter s2: a rail hero value "31.05 percentage points" ran out of the rail (unit kept in the numeral, nowrap).
 * D  Atlas s4: a figure whose table row states its unit printed bare ("12" for 12 GW); the writer's unit was stripped.
 * E1 Charter s2/s4: Moe's own section titles cited as sources for figures worked out or restated in its material.
 * F  Charter s4: "Take the chart out" came back with a chart of other figures; the exhibit count never moved (fix-1412b:
 *    also when the new chart's values are written as strings).
 */
import { describe, expect, it } from "vitest";
import "../../moe-content/all-sites.js";
import type { CallResult } from "../../moe-next/llm.js";
import { readFacts, type Facts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { Tally } from "../../slide-maker/make.js";
import { assemblePage, sourcesOf, type Envelope } from "../assemble.js";
import { splitUnit } from "../bars.js";
import { exampleNamed } from "../examples.js";
import { lookRecord, withLook } from "../bench/looks.js";
import { checkPlan, type PlanInputRow } from "../plan.js";
import {
  chartsOfOtherFigures,
  chartsSwapped,
  exhibitsChanged,
  fixLookedPage,
  fixPage,
  thinChartsAdded,
  writePage,
  type DeckContext,
  type Row,
} from "../make.js";
import { RAIL_LIFT } from "../frame.js";
import { ATLAS_PIPELINE_TITLE, WALK_CARD3, atlasPipelineHtml } from "./fixtures/atlas-pipeline.js";

const CHARTER = lookRecord("charter")!;

describe("A: a rail hero value stands in the rail", () => {
  const SRC = [
    {
      id: "A1",
      title: "RTT",
      publisher: "NHS",
      text: "Pathways within the standard were 93.15% in March 2019 and 62.1% in August 2026. The share meeting the RTT standard fell 31.05 percentage points over the period.",
    },
  ];
  const page = (inner: string) => {
    const ex = exampleNamed("example-hero-exhibit-rail")!;
    const facts = readFacts({ title: "t", sources: SRC, citations: [] } as never);
    const html = `<div class="ss-hero"><p class="ss-kicker">RTT access deterioration</p><div class="ss-hero-value">${inner}</div><p class="ss-hero-label">fall in pathways meeting the RTT standard</p></div><p class="ss-takeaway">Recovery should target delays.</p><div data-chart="c1" style="height:340px"></div><p>Rest.</p>`;
    return withLook(
      CHARTER,
      () =>
        assemblePage(
          {
            label: "Access recovery",
            title: ex.title,
            html,
            charts: JSON.parse(ex.charts) as unknown[],
          },
          { facts, palette: paletteOf("classic"), rowTitle: "x", sources: ["A1"], type: "hero" }
        ),
      "charter"
    );
  };

  it("at a hero or tile value, splits a unit of up to three words off its numeral; a longer tail stays", () => {
    expect(splitUnit("31.05 percentage points", { long: true })).toEqual({
      num: "31.05",
      unit: " percentage points",
    });
    // Covers and bar values keep staging's rule (a unit of up to 16 characters).
    expect(splitUnit("31.05 percentage points")).toEqual({
      num: "31.05 percentage points",
      unit: "",
    });
    expect(splitUnit("12 of utility-scale power in the EU", { long: true }).unit).toBe("");
    expect(splitUnit("60%")).toEqual({ num: "60", unit: "%" });
    expect(splitUnit("USD 4.2 billion")).toEqual({ num: "USD 4.2", unit: " billion" });
    expect(splitUnit("12 of utility-scale power in the EU").unit).toBe("");
  });

  it("the walk's value: its unit is set small, the value at a kit size that holds it, and no round is sent for it", () => {
    const a = page("{A1:n3}");
    expect(a.form).toMatchObject({ frame: "rail" });
    expect(a.body).toContain('<span class="fig-u"> percentage points</span>');
    const size = Number(/ss-hero-value" style="font-size:(\d+)px"/.exec(a.body)?.[1]);
    expect(size).toBeGreaterThanOrEqual(28);
    expect(size).toBeLessThan(64);
    expect(a.fit.wide ?? 0).toBe(0);
    expect(a.fit.side!).toBeLessThanOrEqual(RAIL_LIFT.h);
    expect(a.failures.map((f) => f.text).join("\n")).not.toMatch(/run wider than their box/);
  });

  it("a value that fits the rail keeps the rail's own size (no inline size)", () => {
    const a = page("{A1:n1}");
    expect(a.body).toMatch(/<div class="ss-hero-value"><span class="fig"/);
    expect(a.fit.wide ?? 0).toBe(0);
  });
});

describe("D: a unit the figure's table row states", () => {
  const TEXT =
    "| Measure | Scope | Value | Unit | Source |\n|---|---|---|---|---|\n" +
    "| Utility-scale battery power | EU, 2025 | 12 | GW | Ember [2] |\n" +
    "| Utility-scale energy capacity (GWh) | Europe, end-2025 | 41.41 |  | SPE [1] |";
  const facts = readFacts({
    title: "t",
    sources: [{ id: "R1", title: "Investment sizing", text: TEXT, publisher: "" }],
    citations: [
      { n: 1, title: "European Battery", url: "https://gensed.org/x.pdf" },
      { n: 2, title: "Ember", url: "https://ember-energy.org/y.pdf" },
    ],
    figureReader: 2,
  } as never);
  const seen = (h: string) =>
    h
      .replace(/<sup[^>]*>.*?<\/sup>/g, "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  const draw = (html: string) =>
    assemblePage(
      { title: "Baseline", label: "x", html },
      { facts, palette: paletteOf("classic"), rowTitle: "x", sources: ["R1"] }
    );
  const checks = (a: ReturnType<typeof draw>) =>
    a.failures.filter((f) => f.soft === "check" || f.soft === "units").map((f) => f.text);

  it("the writer's unit stays when the row's Unit cell states it, with no finding", () => {
    const a = draw("<p>{R1:n1} GW of utility-scale power in 2025.</p>");
    expect(seen(a.body)).toBe("12 GW of utility-scale power in 2025.");
    expect(checks(a)).toEqual([]);
  });

  it("a figure printed bare whose row states its unit is a check finding (the round hears of it; code fills nothing)", () => {
    const a = draw("<p>{R1:n1} of utility-scale power in 2025.</p>");
    expect(seen(a.body)).toBe("12 of utility-scale power in 2025.");
    expect(checks(a)).toEqual([
      "{R1:n1} (12) prints as a bare number, and its source's table gives it in GW: write GW right after the token",
    ]);
  });

  it("a hero value: the row label's bracketed unit, typed in a unit span, stays; left out, it is a finding", () => {
    const kept = draw(
      '<div class="ss-hero"><div class="ss-hero-value">{R1:n2} <span class="ss-unit">GWh</span></div><p class="ss-hero-label">Europe, end-2025.</p></div>'
    );
    expect(seen(kept.body)).toMatch(/^41\.41 GWh Europe/);
    expect(checks(kept)).toEqual([]);
    const bare = draw(
      '<div class="ss-hero"><div class="ss-hero-value">{R1:n2}</div><p class="ss-hero-label">Europe, end-2025.</p></div>'
    );
    expect(checks(bare)).toEqual([expect.stringMatching(/gives it in GWh/)]);
  });

  it("the writer's ways of stating a unit once are no finding: a range, a table cell, a value whose label says it", () => {
    const facts2 = readFacts({
      title: "t",
      sources: [
        {
          id: "R1",
          title: "Sizing",
          publisher: "",
          text: "| Measure | Value | Unit |\n|---|---|---|\n| Battery power 2024 | 9 | GW |\n| Battery power 2025 | 12 | GW |",
        },
      ],
      citations: [],
    } as never);
    const draw2 = (html: string) =>
      assemblePage(
        { title: "Baseline", label: "x", html },
        { facts: facts2, palette: paletteOf("classic"), rowTitle: "x", sources: ["R1"] }
      );
    const unstated = (html: string) =>
      draw2(html).failures.filter((f) => /prints as a bare number/.test(f.text)).length;
    expect(unstated("<p>Battery power rose from {R1:n1} to {R1:n2} GW.</p>")).toBe(0);
    expect(unstated("<p>Battery power was {R1:n1}–{R1:n2} GW.</p>")).toBe(0);
    expect(
      unstated(
        "<table><tr><th>Year</th><th>Power (GW)</th></tr><tr><td>2024</td><td>{R1:n1}</td></tr><tr><td>2025</td><td>{R1:n2}</td></tr></table>"
      )
    ).toBe(0);
    expect(
      unstated(
        '<div class="ss-tiles"><div class="ss-tile"><div class="ss-tile-value">{R1:n2}</div><p class="ss-tile-label">GW of battery power, 2025</p></div></div>'
      )
    ).toBe(0);
    // Still found: both ends bare, and a unit typed after a prefix ("per GW" is not the figure in GW).
    expect(unstated("<p>Battery power rose from {R1:n1} to {R1:n2} this year.</p>")).toBe(1);
    expect(unstated("<p>Battery power reached {R1:n2} per GW of demand.</p>")).toBe(1);
  });

  describe("fix-1412 S3: the review's probe (outbox/review-1412/unit-probe.ts)", () => {
    const facts3 = readFacts({
      title: "t",
      sources: [
        {
          id: "R1",
          title: "Sizing",
          publisher: "",
          text: "| Measure | Value | Unit |\n|---|---|---|\n| Battery power 2024 | 9 | GW |\n| Battery power 2025 | 12 | GW |\n| Storage (GWh) | 41.41 |  |",
        },
      ],
      citations: [],
    } as never);
    /** The figures each body's unit_unstated findings are about. */
    const on = (html: string) =>
      assemblePage(
        { title: "Baseline", label: "x", html },
        { facts: facts3, palette: paletteOf("classic"), rowTitle: "x", sources: ["R1"] }
      )
        .failures.filter((f) => /prints as a bare number/.test(f.text))
        .flatMap((f) => f.refs ?? []);
    const SILENT = [
      // The review's false findings: the unit stated before the figure in its sentence, or in its card's heading.
      "<p>Battery power (GW) reached {R1:n2} in 2025.</p>",
      "<p>In GW, battery power reached {R1:n2} in 2025.</p>",
      "<p>Battery power, in gigawatts: {R1:n2}.</p>",
      '<div class="ss-card"><h3>Battery power, GW</h3><p>{R1:n2} in 2025, from {R1:n1}.</p></div>',
      // A heading just before the figure's block.
      "<h3>Battery power, GW</h3><p>{R1:n2} in 2025, from {R1:n1}.</p>",
      // fix-1412b: a kicker as the card's heading.
      '<div class="ss-card"><p class="ss-kicker">Battery power, GW</p><p>{R1:n2} in 2025, from {R1:n1}.</p></div>',
      // fix-1412b: a tile's kicker that names the unit states it.
      '<div class="ss-tile"><p class="ss-kicker">Battery power, GW</p><div class="ss-tile-value">{R1:n2}</div></div>',
      // fix-1412b: a heading that names a rate and the unit both still states the unit.
      '<div class="ss-card"><h3>Battery power in GW, per GW of demand</h3><p>{R1:n2} in 2025.</p></div>',
      // The review's arguable one: the unit stated after the first figure, before the second.
      "<p>Power grew from {R1:n1} GW to {R1:n2}.</p>",
      // Already silent: the unit after the figure, however written.
      "<p>Battery power reached {R1:n2} gigawatts in 2025.</p>",
      "<p>Battery power reached {R1:n2}&nbsp;GW in 2025.</p>",
      "<p>Battery power reached {R1:n2}-GW in 2025.</p>",
      "<p>Battery power reached {R1:n2} <b>GW</b> in 2025.</p>",
      '<p>Battery power reached {R1:n2}<span class="ss-unit">GW</span>.</p>',
      "<p>Power was {R1:n1} and {R1:n2} GW in 2024 and 2025.</p>",
      '<div class="ss-hero"><div class="ss-hero-value">{R1:n3}</div><p class="ss-hero-label">gigawatt-hours of storage</p></div>',
      '<div class="ss-hero"><div class="ss-hero-value">{R1:n3}</div><p class="ss-hero-label">GWh of storage</p></div>',
    ];
    for (const html of SILENT)
      it(`no finding: ${html}`, () => {
        expect(on(html)).toEqual([]);
      });

    it("the walk's shape still fires, and so do a unit named only after the figure's sentence, another card's heading and another unit", () => {
      expect(on("<p>Battery power reached {R1:n2} of utility-scale power in 2025.</p>")).toEqual([
        "R1:n2",
      ]);
      // The unit after the figure's sentence, in the next one, is not its own.
      expect(on("<p>Battery power reached {R1:n2} in 2025. That is in GW.</p>")).toEqual(["R1:n2"]);
      // Another card's heading, and a heading that names another unit.
      expect(
        on(
          '<div class="ss-row"><div class="ss-card"><h3>Power, GW</h3><p>Steady.</p></div><div class="ss-card"><h3>Power</h3><p>{R1:n2} in 2025.</p></div></div>'
        )
      ).toEqual(["R1:n2"]);
      expect(on("<h3>Storage, GWh</h3><p>{R1:n2} in 2025.</p>")).toEqual(["R1:n2"]);
      // A sibling card's heading inside a panel, and a heading before a row of cards, speak for no other card.
      expect(
        on(
          '<div class="ss-panel"><div class="ss-card"><h3>Power, GW</h3><p>Steady.</p></div><div class="ss-card"><h3>Power</h3><p>{R1:n2} in 2025.</p></div></div>'
        )
      ).toEqual(["R1:n2"]);
      expect(
        on(
          '<h2>Battery, GW</h2><div class="ss-row"><div class="ss-card"><h3>Power</h3><p>{R1:n2} of utility-scale power.</p></div></div>'
        )
      ).toEqual(["R1:n2"]);
      // The unit in another clause, or a rate's unit, is not the figure's.
      expect(
        on("<p>Wind grew in GW terms; battery power reached {R1:n2} of utility-scale power.</p>")
      ).toEqual(["R1:n2"]);
      expect(
        on("<p>Per GW of demand, battery power reached {R1:n2} of utility-scale power.</p>")
      ).toEqual(["R1:n2"]);
      // fix-1412b: a rate's unit in a card's heading or kicker, or in the heading before, is not the figure's.
      expect(
        on('<div class="ss-card"><h3>Cost per GW</h3><p>{R1:n2} of utility-scale power.</p></div>')
      ).toEqual(["R1:n2"]);
      expect(
        on(
          '<div class="ss-card"><p class="ss-kicker">Cost per GW</p><p>{R1:n2} of utility-scale power.</p></div>'
        )
      ).toEqual(["R1:n2"]);
      expect(on("<h3>Cost per GW</h3><p>{R1:n2} of utility-scale power.</p>")).toEqual(["R1:n2"]);
      // fix-1412b: a tile's or hero's kicker beside its value, naming a rate's unit, is not the value's unit either.
      expect(
        on(
          '<div class="ss-tile"><p class="ss-kicker">Cost per GW</p><div class="ss-tile-value">{R1:n2}</div></div>'
        )
      ).toEqual(["R1:n2"]);
      expect(
        on(
          '<div class="ss-hero"><p class="ss-kicker">Cost per GW</p><div class="ss-hero-value">{R1:n2}</div><p class="ss-hero-label">of utility-scale power</p></div>'
        )
      ).toEqual(["R1:n2"]);
      // fix-1412b: a heading inside a nested card speaks for that card only, not for the outer card's figure.
      expect(
        on(
          '<div class="ss-panel"><p>{R1:n2} of utility-scale power.</p><div class="ss-card"><h3>Power, GW</h3><p>Steady.</p></div></div>'
        )
      ).toEqual(["R1:n2"]);
      expect(
        on(
          '<div class="ss-card"><div class="ss-card"><p class="ss-kicker">Power, GW</p><p>Steady.</p></div><p>{R1:n2} of utility-scale power.</p></div>'
        )
      ).toEqual(["R1:n2"]);
      // The list's second item: its own words state no unit (the review's other arguable case), still a finding.
      expect(
        on("<ul><li>Battery power: {R1:n2} GW</li><li>A year earlier: {R1:n1}</li></ul>")
      ).toEqual(["R1:n1"]);
    });
  });
});

describe("E1: a figure of Moe's own material carries its original sources", () => {
  const ANSWER = [
    "## The answer: target bottlenecks, not appointment totals",
    "",
    "In March 2019, 93.15% of NUH incomplete pathways were within 18 weeks [1]. By August 2026 the share was 62.1% [2].",
    "",
    "The share within the standard fell from 93.15% to 62.1%, a fall of 31.05 percentage points.",
    "",
    "The list could reach 4.5 million patients by 2027.",
  ].join("\n");
  const facts = readFacts({
    title: "Outpatient waits at Nottingham",
    sources: [
      {
        id: "A1",
        title: "The answer: target bottlenecks, not appointment totals",
        text: ANSWER,
        publisher: "",
      },
    ],
    citations: [
      {
        n: 1,
        title: "Performance of the NHS provider sector",
        url: "https://www.england.nhs.uk/a.pdf",
      },
      {
        n: 2,
        title: "NHS England public data gateway",
        url: "https://data.england.nhs.uk/providers/nuh",
      },
    ],
    figureReader: 2,
  } as never);
  const byWritten = (w: string, nth = 0) =>
    [...facts.figures.values()].filter((f) => f.written === w)[nth]!;
  const names = (ref: string) => sourcesOf([ref], facts).map((s) => s.name);

  it("a restatement carries the citation of the cited figure of the same value", () => {
    expect(byWritten("93.15%", 1).cites).toEqual([1]);
    expect(byWritten("62.1%", 1).cites).toEqual([2]);
    expect(names(byWritten("93.15%", 1).key)).toEqual(["Performance of the NHS provider sector"]);
  });

  it("a difference worked out of two cited figures carries both (the walk's 31.05 percentage points)", () => {
    const pp = byWritten("31.05 percentage points");
    expect(pp.cites).toEqual([1, 2]);
    expect(names(pp.key)).toEqual([
      "Performance of the NHS provider sector",
      "NHS England public data gateway",
    ]);
    expect(names(pp.key)).not.toContain("The answer: target bottlenecks, not appointment totals");
  });

  it("a lone figure of a cited value elsewhere, worked into nothing, stays the material's own", () => {
    const f2 = readFacts({
      title: "t",
      sources: [
        {
          id: "A1",
          title: "Our answer",
          publisher: "",
          text: "Germany's share was 12% [1].\n\nOur own estimate for the UK is also 12%.",
        },
      ],
      citations: [{ n: 1, title: "Ember", url: "https://ember-energy.org/a" }],
      figureReader: 2,
    } as never);
    const twelve = [...f2.figures.values()].filter((f) => f.written === "12%");
    expect(twelve.map((f) => f.cites)).toEqual([[1], []]);
  });

  it("a figure nothing backs stays the material's own (code guesses no source)", () => {
    const own = [...facts.figures.values()].find((f) => /4\.5 million/.test(f.written))!;
    expect(own.cites).toEqual([]);
    expect(names(own.key)).toEqual(["The answer: target bottlenecks, not appointment totals"]);
  });
});

describe("F: a page changed by asking", () => {
  const FACTS: Facts = readFacts({
    title: "UK rapid charging",
    sources: [
      {
        id: "A1",
        title: "Census",
        text: "Public charge points numbered 53,700 in 2023 and 73,300 in 2024. The network grew 37% in 2024.",
      },
      {
        id: "A2",
        title: "Review",
        text: "Average utilisation of rapid chargers was 11% in 2023 and 14% in 2024. A rapid site breaks even at about 12% utilisation.",
      },
    ],
    citations: [],
  } as never);
  const refsOf = (s: string) =>
    [...FACTS.figures.values()].filter((f) => f.sourceId === s).map((f) => f.key);
  const A1 = refsOf("A1");
  const A2 = refsOf("A2");
  const ROWS: PlanInputRow[] = [
    { title: "The network grew fast in 2024", sources: ["A1"] },
    { title: "Utilisation passed break-even", sources: ["A2"] },
  ];
  const rows: Row[] = ROWS.map((r) => ({
    title: r.title,
    settled: r.title,
    sources: [...r.sources],
  }));
  const plan = checkPlan(
    {
      cover: "Utilisation passed break-even in 2024.",
      rows: [
        {
          row: 1,
          job: "Show growth",
          claim: "The network grew",
          refs: [A1[0]],
          example: "example-kpi-band",
          exhibit: "Tiles",
        },
        {
          row: 2,
          job: "Show returns",
          claim: "Utilisation passed break-even",
          refs: [A2[0]],
          example: "example-hero-exhibit",
          exhibit: "Line chart of utilisation, 2023 to 2024, 2024 in focus",
          type: "chart",
          chart: "line",
        },
      ],
    },
    ROWS,
    FACTS
  ).plan;
  const chartOf = (id: string, type: string, pts: [string, string][]) => ({
    id,
    type,
    title: "Utilisation, %",
    series: [
      { name: "Utilisation", points: pts.map(([label, ref]) => ({ label, value: { ref } })) },
    ],
  });
  const withChart: Envelope = {
    label: "Returns",
    title: "Utilisation passed break-even",
    html: `<p>Utilisation rose to {${A2[1]}} in 2024.</p><div data-chart="c1" style="height:280px"></div>`,
    charts: [
      chartOf("c1", "line", [
        ["2023", A2[0]!],
        ["2024", A2[1]!],
      ]),
    ] as never,
  };
  /** The walk's reply: the chart asked out replaced by a chart of other figures. */
  const swapped: Envelope = {
    ...withChart,
    html: `<p>Utilisation rose to {${A2[1]}} in 2024, past break-even.</p><div data-chart="c2" style="height:280px"></div>`,
    charts: [
      chartOf("c2", "column", [
        ["Break-even", A2[2]!],
        ["Network growth", A1[2]!],
      ]),
    ] as never,
  };
  /** The same figures redrawn as another kind: no swap. */
  const redrawn: Envelope = {
    ...withChart,
    charts: [
      chartOf("c1", "column", [
        ["2023", A2[0]!],
        ["2024", A2[1]!],
      ]),
    ] as never,
  };
  /** A chart whose values are written as strings ("{A1:n1}"), as the assembler also takes them (fix-1412b). */
  const stringChartOf = (id: string, type: string, pts: [string, string][]) => ({
    id,
    type,
    title: "Utilisation, %",
    series: [
      { name: "Utilisation", points: pts.map(([label, ref]) => ({ label, value: `{${ref}}` })) },
    ],
  });
  /** The review's repro (fix-1412b): the chart asked out replaced by a line of other figures, its values strings. */
  const swappedAsStrings: Envelope = {
    ...swapped,
    charts: [stringChartOf("c2", "line", [["2024", A1[0]!]])] as never,
  };
  /** The same figures redrawn as another kind, the values written as strings: no swap. */
  const redrawnAsStrings: Envelope = {
    ...withChart,
    charts: [
      stringChartOf("c1", "column", [
        ["2023", A2[0]!],
        ["2024", A2[1]!],
      ]),
    ] as never,
  };
  const relaid: Envelope = {
    ...withChart,
    html: `<p>Utilisation rose to {${A2[1]}} in 2024, past the {${A2[2]}} a rapid site needs to break even.</p>`,
    charts: [],
  };
  const ASK = "Take the chart out";
  const host = (replies: unknown[]) => {
    const asked: { messages: { role: string; content: unknown }[] }[] = [];
    const chatJSON = async (o: (typeof asked)[number]) => {
      asked.push(o);
      const data = replies[Math.min(asked.length - 1, replies.length - 1)];
      return {
        data,
        calls: [
          {
            message: { role: "assistant", content: JSON.stringify(data) },
            usd: 0.01,
          } as CallResult,
        ],
      };
    };
    return { asked, model: { chatJSON: chatJSON as never } };
  };
  const ctxOf = (h: ReturnType<typeof host>, changed = false): DeckContext => ({
    tally: new Tally({ model: h.model, signal: new AbortController().signal }),
    facts: FACTS,
    reader: null,
    rows,
    plan,
    palette: paletteOf("classic"),
    signal: new AbortController().signal,
    write: { effort: "high" },
    fix: { effort: "high" },
    ...(changed ? { asked: new Set([1]), asks: new Map([[1, ASK]]) } : {}),
  });
  const text = (m: { content: unknown }[]) =>
    m
      .map((x) => (typeof x.content === "string" ? x.content : JSON.stringify(x.content)))
      .join("\n");
  const lastTurn = (h: ReturnType<typeof host>, n: number) =>
    String(h.asked[n]?.messages.at(-1)?.content ?? "");

  it("code tells a swap from a redraw by the figures the charts draw", () => {
    expect(chartsSwapped(withChart, swapped)).toBe(1);
    expect(chartsSwapped(withChart, redrawn)).toBe(0);
    expect(chartsSwapped(withChart, relaid)).toBe(0);
    expect(chartsOfOtherFigures(relaid, swapped)).toBe(1);
    expect(chartsOfOtherFigures(withChart, redrawn)).toBe(0);
  });

  it("fix-1412b: a chart whose values are strings draws the figures they name (plain and worked-out)", () => {
    expect(chartsSwapped(withChart, swappedAsStrings)).toBe(1);
    expect(chartsOfOtherFigures(withChart, swappedAsStrings)).toBe(1);
    expect(chartsSwapped(withChart, redrawnAsStrings)).toBe(0);
    expect(chartsOfOtherFigures(withChart, redrawnAsStrings)).toBe(0);
    expect(exhibitsChanged(withChart, redrawnAsStrings)).toBe(false);
    const calcAsString = (id: string, a: string, b: string): Envelope => ({
      ...withChart,
      charts: [
        {
          id,
          type: "column",
          title: "Growth, %",
          series: [{ name: "Growth", points: [{ label: "2024", value: `{growth ${a} ${b}}` }] }],
        },
      ] as never,
    });
    expect(chartsOfOtherFigures(withChart, calcAsString("c2", A1[0]!, A1[1]!))).toBe(1);
    expect(chartsOfOtherFigures(withChart, calcAsString("c1", A2[0]!, A2[1]!))).toBe(0);
  });

  it("fix-1412b: a first reply that swaps the chart for one of string values is flagged in the round", async () => {
    const h = host([swappedAsStrings, relaid]);
    const made = await writePage(ctxOf(h, true), 1, [null, null], { env: withChart, ask: ASK });
    expect(h.asked).toHaveLength(2);
    expect(lastTurn(h, 1)).toMatch(/replaced 1 of the page's charts with a chart of other figures/);
    expect(made.outcome.chartOut).toEqual({ n: 1, round: "relaid", swap: true });
  });

  it("F (a): a first reply that swaps the chart sends the round its conditional swap line; no chart after it is relaid", async () => {
    const h = host([swapped, relaid]);
    const made = await writePage(ctxOf(h, true), 1, [null, null], { env: withChart, ask: ASK });
    expect(h.asked).toHaveLength(2);
    expect(lastTurn(h, 1)).toMatch(/replaced 1 of the page's charts with a chart of other figures/);
    // The round's reply took the chart out: the new chart is gone and the page's own is not back: relaid.
    expect(made.env?.charts ?? []).toEqual([]);
    expect(made.outcome.chartOut).toEqual({ n: 1, round: "relaid", swap: true });
  });

  it("F (a): a round that puts the page's own chart back is logged kept", async () => {
    const h = host([swapped, withChart]);
    const made = await writePage(ctxOf(h, true), 1, [null, null], { env: withChart, ask: ASK });
    expect(made.env?.charts?.[0]).toMatchObject({ id: "c1" });
    expect(made.outcome.chartOut).toEqual({ n: 1, round: "kept", swap: true });
  });

  it("F (a): a swap the writer keeps in the round is its choice (the ask may have asked for it)", async () => {
    const h = host([swapped, swapped]);
    const made = await writePage(ctxOf(h, true), 1, [null, null], { env: withChart, ask: ASK });
    expect(made.env?.charts?.[0]).toMatchObject({ id: "c2" });
    expect(made.outcome.chartOut).toEqual({ n: 1, round: "relaid", swap: true });
  });

  it("F (a): a redraw of the same figures is no swap: no swap line, nothing logged", async () => {
    const h = host([redrawn, redrawn]);
    const made = await writePage(ctxOf(h, true), 1, [null, null], {
      env: withChart,
      ask: "Make it a column chart",
    });
    expect(h.asked.map((_, n) => lastTurn(h, n)).join("\n")).not.toMatch(/chart of other figures/);
    expect(made.outcome.chartOut).toBeUndefined();
    expect(made.env?.charts?.[0]).toMatchObject({ id: "c1", type: "column" });
  });

  it("F (b): a round reply that puts a chart of other figures in place of the one taken out is refused", async () => {
    const h = host([relaid, swapped]);
    const made = await writePage(ctxOf(h, true), 1, [null, null], { env: withChart, ask: ASK });
    expect(lastTurn(h, 1)).toMatch(/took 1 of the page's charts out/);
    expect(made.env?.charts ?? []).toEqual([]);
    expect(made.outcome.chartOut).toEqual({ n: 1, round: "swapped" });
  });

  it("F: the changed page's writer reads its plan row as the plan before the change; a fresh page as its plan", async () => {
    const h = host([relaid]);
    await writePage(ctxOf(h, true), 1, [null, null], { env: withChart, ask: ASK });
    expect(text(h.asked[0]!.messages)).toMatch(
      /Its plan before this change \(the change comes first/
    );
    const f = host([withChart]);
    await writePage(ctxOf(f), 1, [null, null]);
    expect(text(f.asked[0]!.messages)).toMatch(/Its plan: job: Show returns/);
    expect(text(f.asked[0]!.messages)).not.toMatch(/Its plan before this change/);
  });

  it("F (c): step D's fixer of a changed page reads the ask; of a fresh page, nothing new", async () => {
    const h = host([relaid]);
    await fixPage(ctxOf(h, true), 1, relaid, ["a large empty area"], [null, null]);
    expect(lastTurn(h, 0)).toMatch(
      /^The analyst changed this slide by asking: «Take the chart out»/
    );
    const f = host([relaid]);
    await fixPage(ctxOf(f), 1, relaid, ["a large empty area"], [null, null]);
    expect(lastTurn(f, 0)).not.toMatch(/The analyst changed this slide/);
  });

  describe("F (c): step D may not change an asked page's exhibits (fix-1412 S1, S2)", () => {
    const LOOK_ASK = [{ type: "text" as const, text: "The chart's labels overlap." }];
    /** Step D's fix of page 2 (row 1), standing on `page`, with the fixer's reply `reply`. */
    const stepD = async (page: Envelope, reply: Envelope, changed = true) => {
      const h = host([reply]);
      const warned: { fields: Record<string, unknown>; msg: string }[] = [];
      const out = await fixLookedPage(
        ctxOf(h, changed),
        { warn: (fields, msg) => void warned.push({ fields, msg }) },
        { i: 1, page: 2, env: page },
        LOOK_ASK,
        [null, null]
      );
      return { out, warned, h };
    };
    const refused = [{ fields: { page: 2 }, msg: "simpleslides.page.fix_chart_refused" }];
    const withTable: Envelope = {
      ...withChart,
      html: `${withChart.html}<table><tr><th>Year</th><th>Utilisation</th></tr><tr><td>2024</td><td>{${A2[1]}}</td></tr></table>`,
    };
    /** A chart whose values are all worked out of figures ({calc, of}): its figures are the ones it is worked from. */
    const calcChart = (id: string, of: [string, string]) => ({
      id,
      type: "column",
      title: "Growth, %",
      series: [
        {
          name: "Growth",
          points: [{ label: "2024", value: { calc: "growth", of: of.map((r) => `{${r}}`) } }],
        },
      ],
    });

    it("an asked page whose fixer adds a chart of other figures is refused and logged; the page stands", async () => {
      const { out, warned, h } = await stepD(withChart, swapped);
      expect(h.asked).toHaveLength(1);
      expect(out).toBeNull();
      expect(warned).toEqual(refused);
    });

    it("an asked page whose fixer redraws the same figures as another kind is not refused", async () => {
      const { out, warned } = await stepD(withChart, redrawn);
      expect(warned).toEqual([]);
      expect(out?.env.charts?.[0]).toMatchObject({ id: "c1", type: "column" });
    });

    it("an asked page whose fixer drops the chart, or adds or drops a table, is refused", async () => {
      expect((await stepD(withChart, relaid)).warned).toEqual(refused);
      expect((await stepD(withChart, withTable)).warned).toEqual(refused);
      expect((await stepD(withTable, withChart)).warned).toEqual(refused);
      // A chart turned into a table keeps the exhibit count and is still a change.
      const tableOnly: Envelope = {
        ...withTable,
        html: withTable.html.replace(/<div data-chart[^>]*><\/div>/, ""),
        charts: [],
      };
      expect((await stepD(withChart, tableOnly)).warned).toEqual(refused);
    });

    it("fix-1412b: an asked page whose fixer swaps in a chart of string values (the review's repro) is refused", async () => {
      const { out, warned, h } = await stepD(withChart, swappedAsStrings);
      expect(h.asked).toHaveLength(1);
      expect(out).toBeNull();
      expect(warned).toEqual(refused);
    });

    it("fix-1412b: an asked page whose fixer redraws the same figures as another kind, as strings, is not refused", async () => {
      const { out, warned } = await stepD(withChart, redrawnAsStrings);
      expect(warned).toEqual([]);
      expect(out?.env.charts?.[0]).toMatchObject({ id: "c1", type: "column" });
    });

    it("a fresh page's fix may change its exhibits (only a change by asking set them)", async () => {
      // prelive-2: a chart of three values, so it is no thin chart (a fix that adds one is refused, below).
      const wide: Envelope = {
        ...swapped,
        charts: [
          chartOf("c2", "column", [
            ["2023", A1[0]!],
            ["2024", A1[1]!],
            ["Break-even", A2[2]!],
          ]),
        ] as never,
      };
      const { out, warned } = await stepD(withChart, wide, false);
      expect(warned).toEqual([]);
      expect(out?.env.charts?.[0]).toMatchObject({ id: "c2" });
    });

    describe("prelive-2 B(1): a fix that adds a thin chart is refused, on any page", () => {
      /** The 8 Dec walk's slide 4: a page of tiles, no chart, and its fix round 2's two-bar chart. */
      const tiles: Envelope = {
        label: "Returns",
        title: "Utilisation passed break-even",
        html: `<div class="ss-row"><div class="ss-card ss-tile"><div class="ss-tile-value">{${A2[0]}}</div><p class="ss-tile-label">utilisation in 2023</p></div><div class="ss-card ss-tile"><div class="ss-tile-value">{${A2[1]}}</div><p class="ss-tile-label">utilisation in 2024</p></div></div><p>Utilisation rose past break-even.</p>`,
        charts: [],
      };
      const twoBars: Envelope = {
        ...tiles,
        html: `${tiles.html}<div data-chart="c9" style="height:280px"></div>`,
        charts: [
          chartOf("c9", "column", [
            ["2023", A2[0]!],
            ["2024", A2[1]!],
          ]),
        ] as never,
      };
      const assembled = (e: Envelope) =>
        assemblePage(e, {
          facts: FACTS,
          palette: paletteOf("classic"),
          rowTitle: e.title,
          sources: ["A2"],
        });
      const thinRefused = [
        {
          fields: { page: 2, charts: [{ chart: "c9", kind: "column", points: 2 }] },
          msg: "simpleslides.page.fix_thin_chart_refused",
        },
      ];

      it("a fresh page whose fixer adds a two-bar chart is refused and logged; the page stands, no round more", async () => {
        const { out, warned, h } = await stepD(tiles, twoBars, false);
        expect(h.asked).toHaveLength(1);
        expect(out).toBeNull();
        expect(warned).toEqual(thinRefused);
        expect(thinChartsAdded(FACTS, tiles, { env: twoBars, slide: assembled(twoBars) })).toEqual([
          { chart: "c9", kind: "column", points: 2 },
        ]);
      });

      it("a thin chart the page already had, redrawn, is the page's own: not refused", async () => {
        const { out, warned } = await stepD(withChart, redrawn, false);
        expect(warned).toEqual([]);
        expect(out?.env.charts?.[0]).toMatchObject({ id: "c1", type: "column" });
      });

      it("a fix that adds a chart of three values or more is not refused", async () => {
        const three: Envelope = {
          ...twoBars,
          charts: [
            chartOf("c9", "column", [
              ["2023", A2[0]!],
              ["2024", A2[1]!],
              ["Break-even", A2[2]!],
            ]),
          ] as never,
        };
        const { out, warned } = await stepD(tiles, three, false);
        expect(warned).toEqual([]);
        expect(out?.env.charts?.[0]).toMatchObject({ id: "c9" });
      });
    });

    it("a chart of worked-out values has the figures it is worked from", () => {
      const own = { ...withChart, charts: [calcChart("c1", [A2[0]!, A2[1]!])] as never };
      const other = { ...withChart, charts: [calcChart("c2", [A1[0]!, A1[1]!])] as never };
      expect(chartsOfOtherFigures(own, other)).toBe(1);
      expect(chartsSwapped(own, other)).toBe(1);
      expect(chartsOfOtherFigures(own, own)).toBe(0);
      expect(exhibitsChanged(own, other)).toBe(true);
      // A new chart that draws any one figure an old chart drew counts as that chart.
      const mixed = { ...withChart, charts: [calcChart("c3", [A2[1]!, A1[1]!])] as never };
      expect(chartsOfOtherFigures(own, mixed)).toBe(0);
    });
  });
});

describe("B: a row of content-sized cards is measured as the browser lays it out", () => {
  it("the walk's page measures as tall as Chromium lays it (462.5 px; it was 421, and the frame clipped the callouts)", async () => {
    const { SOURCES, TITLE } = await import("./fixtures/battery-2026-11-15.js");
    const atlas = lookRecord("atlas")!;
    const draw = (card3: string) =>
      withLook(
        atlas,
        () =>
          assemblePage(
            {
              title: ATLAS_PIPELINE_TITLE,
              label: "Pipeline delivery",
              html: atlasPipelineHtml(card3),
              charts: [],
            },
            {
              facts: readFacts({ title: TITLE, sources: SOURCES }),
              palette: paletteOf("atlas"),
              rowTitle: ATLAS_PIPELINE_TITLE,
              sources: ["S1"],
            }
          ),
        "atlas"
      );
    // Chromium 1243 (outbox/fix-walk-1207.md B): 462.5 px for the walk's card, 439.3 px for the shorter one.
    const walk = draw(WALK_CARD3);
    expect(Math.abs(walk.fit.height - 462.5)).toBeLessThanOrEqual(1.5);
    // Over the room the body has, so it is drawn smaller instead of clipped by the frame.
    expect(walk.fit.scale).toBeLessThan(1);
    const short = draw("Most battery power capacity was already under construction in Germany.");
    expect(Math.abs(short.fit.height - 439.3)).toBeLessThanOrEqual(1.5);
  });
});

describe("fix-1412 N1: an overfull row of content-sized tiles shrinks as the browser shrinks it", () => {
  it("Charter's three tiles (outbox/review-1412/charter-tiles-probe.ts) measure as tall as Chromium lays them (151.7 px; it was 133)", () => {
    const W = (n: number) =>
      "Capacity grew where the grid had room and stalled where connection queues ran for years before any build began on site and the money"
        .split(" ")
        .slice(0, n)
        .join(" ");
    const html = `<div class="ss-row">${["12%", "4.2 GW", "£3.1bn"]
      .map(
        (v, i) =>
          `<div class="ss-tile"><div class="ss-tile-value">${v}</div><p class="ss-tile-label">${W(4 + i * 6)}</p></div>`
      )
      .join("")}</div>`;
    const facts = readFacts({
      title: "T",
      sources: [{ id: "A1", title: "x", text: "Nothing here." }],
    } as never);
    const a = withLook(
      CHARTER,
      () =>
        assemblePage(
          { title: "A title that says what the page shows", label: "Label", html },
          { facts, palette: paletteOf("charter"), rowTitle: "T", sources: ["A1"] }
        ),
      "charter"
    );
    // Chromium 1243 (fit.chromium.test.ts holds the same body against the browser): 151.67 px.
    expect(Math.abs(a.fit.height - 151.67)).toBeLessThanOrEqual(1.5);
  });
});

describe("C: a ranked bar's label never runs under its bar", () => {
  const LABELS = [
    "Ethnic minority",
    "Without long-term limiting condition",
    "Heterosexual",
    "White",
    "LGB or other sexual orientation",
    "With long-term limiting condition",
  ];
  const VALUES = [66, 64, 62, 61, 60, 56];
  const value = (n: number) =>
    ({ text: `${n}`, value: n, measure: { percent: true }, rate: false }) as never;
  const input = (labels: readonly string[]) => ({
    title: "Engagement index by respondent group, 2023",
    items: labels.map((label, i) => ({ label, value: value(VALUES[i] ?? 50), unit: "%" })),
  });
  const firstBarX = (svg: string) => Number(/<rect x="([\d.]+)"/.exec(svg)![1]);
  /** The first bar's label: the drawing's second text (its first is the chart's title). */
  const labelSize = (svg: string) =>
    Number([...svg.matchAll(/<text [^>]*font-size="([\d.]+)"/g)][1]![1]);

  for (const look of ["ledger", "charter", "atlas", "classic"])
    it(`${look}: the walk's labels stand clear of the bars, bold, at the kit's label size`, async () => {
      const { barRowsSvg, barLabelsCut } = await import("../bars.js");
      const { measureIn } = await import("@simplesurface/shared/design");
      const { slidesKit } = await import("../bench/catalogue.js");
      withLook(
        lookRecord(look)!,
        () => {
          const svg = barRowsSvg(input(LABELS), { w: 680, h: 420 });
          const widest = measureIn(slidesKit().font, LABELS[1]!, labelSize(svg), 600);
          expect(firstBarX(svg)).toBeGreaterThan(widest);
          expect(labelSize(svg)).toBe(20);
          expect(barLabelsCut(input(LABELS), { w: 680, h: 420 })).toBe(false);
        },
        look
      );
    });

  it("short labels lay out exactly as before (the column is the longest label, under half the chart)", async () => {
    const { barRowsSvg } = await import("../bars.js");
    const { measureIn } = await import("@simplesurface/shared/design");
    const { slidesKit } = await import("../bench/catalogue.js");
    const short = ["North", "South", "East"];
    const svg = barRowsSvg(input(short), { w: 680, h: 300 });
    const widest = Math.max(...short.map((l) => measureIn(slidesKit().font, l, 20, 600)));
    expect(firstBarX(svg)).toBeCloseTo(widest + 28, 0);
  });

  it("a label too long even a step smaller is drawn a step smaller and the writer hears of it", async () => {
    const { barRowsSvg, barLabelsCut } = await import("../bars.js");
    const long = [...LABELS];
    long[1] =
      "Respondents without any long-term limiting physical or mental health condition or illness";
    const svg = barRowsSvg(input(long), { w: 680, h: 420 });
    expect(labelSize(svg)).toBe(16);
    expect(barLabelsCut(input(long), { w: 680, h: 420 })).toBe(true);
  });
});
