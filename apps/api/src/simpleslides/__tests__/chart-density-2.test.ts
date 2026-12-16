/**
 * fix-chart-density-2 (outbox/diag-chart-density.md, Fix 2): the planner reads what each row's facts hold; no chart of
 * two figures is prompted; code finds a thin chart (a hint, never a round) and a chart that names its figures' unit
 * nowhere (a check: Charter's final walk, 8 Dec, drew "29" and "17" with no "weeks"). No database, no browser, no model.
 *
 * 1  planMessages: under each outline row, what its facts hold that code could chart (measure, values, period): a fact,
 *    never an ask (review-1412 M1).
 * 2  prompt:slides.PLAN: the chart rule.
 * 3  prompt:slides.WRITE: two figures are a pair, not a chart; the worked-token half kept.
 * 4  thinChart: fewer than three values, or a series no one source stands behind: a hint for the reviewer.
 * 6  chartUnitsUnstated: a chart states its unit.
 */
import { describe, expect, it } from "vitest";
import "../../moe-content/all-sites.js";
import { readFacts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { EMPTY_SNAPSHOT, setSnapshot, type Snapshot } from "../../moe-content/store.js";
import { assemblePage, isInfo, sendsRound } from "../assemble.js";
import { holdsLines, planMessages, type PlanInputRow } from "../plan.js";
import { planPrompt, writePrompt } from "../words.js";
import { chartableTables } from "../../document-agents/row-material.js";

/** A cited table of one measure over six years, and a sentence of two figures from two publications. */
const ENGAGEMENT =
  "## Engagement index\n\n" +
  "| Survey | 2019 | 2020 | 2021 | 2022 | 2023 | 2024 |\n|---|---|---|---|---|---|---|\n" +
  "| Civil Service (%) | 63 | 66 | 66 | 65 | 64 | 64 |\n\n" +
  "Source: People Survey [1].";
const facts = readFacts({
  title: "t",
  sources: [
    { id: "A1", title: "People Survey", text: ENGAGEMENT, publisher: "" },
    {
      id: "A2",
      title: "RTT",
      publisher: "",
      text: "In March 2019, 93.15% of incomplete pathways were within 18 weeks [1]. By August 2026 the share was 62.1% [2]. Shares were 80.2% in 2021 [1] and 70.4% in 2023 [1].",
    },
    {
      // Charter's final walk (8 Dec), s4: the wait as Moe's table gives it, its unit in the row's label. A duration in a
      // sentence ("29 weeks") is never read as a figure, so a table is where a chart's weeks come from.
      id: "A3",
      title: "Outpatients",
      publisher: "",
      text: "| Measure | 2019 | 2022 | 2026 |\n|---|---|---|---|\n| Average routine first-outpatient wait (weeks) | 17 | 21 | 29 |\n\nSource: NHS England [1].",
    },
    {
      // The same, its unit in a Unit cell.
      id: "A5",
      title: "Outpatients by year",
      publisher: "",
      text: "| Measure | Period | Value | Unit |\n|---|---|---|---|\n| Average wait | 2019 | 17 | weeks |\n| Average wait | 2026 | 29 | weeks |\n\nSource: NHS England [1].",
    },
    {
      id: "A4",
      title: "Waits table",
      publisher: "NHS",
      text: "| Trust | Average wait (weeks) |\n|---|---|\n| Leeds | 29 |\n| Leicester | 17 |\n| York | 21 |",
    },
  ],
  citations: [
    { n: 1, title: "NHS England RTT", url: "https://england.nhs.uk/rtt.xlsx" },
    { n: 2, title: "NHS Digital", url: "https://digital.nhs.uk/rtt" },
  ],
} as never);
const refOf = (source: string, written: string) =>
  [...facts.figures.values()].find((f) => f.sourceId === source && f.written === written)!.key;

describe("1: the planner reads what each row's facts hold", () => {
  it("a row whose facts hold a table code can chart: its measure, its values and their period", () => {
    expect(chartableTables(facts, ["A1"])).toEqual([
      expect.objectContaining({ points: 6, period: "2019–2024" }),
    ]);
    const lines = holdsLines(facts, { title: "Engagement held", sources: ["A1"] });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(
      /^ {3}its facts hold a table code can chart: 6 values of .+, 2019–2024$/
    );
  });

  it("a row with figures in sentences only, a row in words, and a long deck's own page: no line", () => {
    expect(holdsLines(facts, { title: "Waits rose", sources: ["A2"] })).toEqual([]);
    expect(holdsLines(facts, { title: "In words", sources: [] })).toEqual([]);
    expect(
      holdsLines(facts, {
        title: "Summary",
        sources: ["A1"],
        extra: { kind: "summary" } as never,
      })
    ).toEqual([]);
  });

  it("the line stands under its row in the plan's messages, and is a fact, never an ask (review-1412 M1)", () => {
    const rows: PlanInputRow[] = [
      { title: "Engagement held", sources: ["A1"] },
      { title: "Waits rose", sources: ["A2"] },
    ];
    const user = String(planMessages(facts, null, null, rows)[1]!.content);
    const at = user.indexOf("1. Engagement held");
    const next = user.indexOf("2. Waits rose");
    expect(at).toBeGreaterThan(-1);
    const block = user.slice(at, next);
    expect(block).toContain("its facts hold a table code can chart: 6 values of");
    // Row 2 holds no table code can chart: nothing is said of it.
    expect(user.slice(next).split("\n").slice(0, 2).join("\n")).not.toContain("its facts hold");
    const line = block.split("\n").find((l) => l.includes("its facts hold"))!;
    expect(line).not.toMatch(/\b(?:plan|unless|should|must|chart it)\b/i);
  });

  it("two tables: the fullest is named, and how many there are", () => {
    const two = readFacts({
      title: "t",
      sources: [
        {
          id: "B1",
          title: "Stats",
          publisher: "ONS",
          text:
            "| Region | Jobs (thousands) |\n|---|---|\n| North | 12 |\n| South | 18 |\n| East | 9 |\n\n" +
            "| Year | 2021 | 2022 | 2023 | 2024 |\n|---|---|---|---|---|\n| Vacancies (thousands) | 40 | 44 | 47 | 52 |",
        },
      ],
      citations: [],
    } as never);
    const lines = holdsLines(two, { title: "Jobs", sources: ["B1"] });
    expect(lines[0]).toMatch(/its facts hold 2 tables code can chart; the fullest: 4 values of/);
  });
});

describe("2 and 3: the prompts", () => {
  it("PLAN: chart on three or more comparable values of one measure; a table for mixed units; never two figures", () => {
    const p = planPrompt();
    expect(p).toContain("three or more comparable values of one measure");
    expect(p).toContain(
      "Plan a table when the values differ in unit or the row compares qualities"
    );
    expect(p).toContain("Never plan a chart of two figures");
  });

  it("WRITE: the two-bar rule is gone; two figures are a pair, and the worked token stays", () => {
    const w = writePrompt();
    expect(w).not.toContain("Two figures to compare are two bars");
    expect(w).toContain("Two figures are a pair, not a chart");
    // prelive-2 (C): {growth} only between a year and the year before; {cagr} further apart.
    expect(w).toContain("{growth A1:n3 A1:n9} between a year and the year before");
    expect(w).toContain("A reader left to work out the gap misses the point.");
  });
});

const draw = (html: string, charts: unknown[], sources: string[]) =>
  assemblePage(
    { title: "Waits", label: "x", html, charts },
    { facts, palette: paletteOf("classic"), rowTitle: "x", sources }
  );
const column = (title: string, points: [string, string][]) => ({
  id: "c1",
  w: 600,
  h: 320,
  type: "column",
  title,
  series: [{ name: "Share", points: points.map(([label, ref]) => ({ label, value: { ref } })) }],
});
const SLOT = '<div data-chart="c1" style="height:320px"></div>';

describe("4: a thin chart is a hint for the reviewer", () => {
  const thin = (a: ReturnType<typeof draw>) =>
    a.failures.filter((f) => f.text.includes("a thin chart"));

  it("Charter s2's shape: a start and an end of a monthly series, from two publications", () => {
    const a = draw(
      `<p>The share fell {pp ${refOf("A2", "93.15%")} ${refOf("A2", "62.1%")}}.</p>${SLOT}`,
      [
        column("Pathways within the standard", [
          ["March 2019", refOf("A2", "93.15%")],
          ["August 2026", refOf("A2", "62.1%")],
        ]),
      ],
      ["A2"]
    );
    expect(a.charts).toEqual(["c1"]);
    const found = thin(a);
    expect(found.map((f) => f.text)).toEqual([
      "chart c1: a thin chart: it draws 2 values, and a chart proves its point from 3 or more comparable values of one measure; two figures read as a pair, with the gap between them in words",
      "chart c1: a thin chart: one of its series joins values no one source gives together, so its points may not be comparable",
    ]);
    // A hint: the reviewer reads it; it never sends the page to a round, and the chart is drawn.
    expect(found.every((f) => f.soft === "hint" && isInfo(f) && !sendsRound(f))).toBe(true);
  });

  it("three values of one measure from one source: no hint", () => {
    const a = draw(
      SLOT,
      [
        column("Pathways within the standard", [
          ["2019", refOf("A2", "93.15%")],
          ["2021", refOf("A2", "80.2%")],
          ["2023", refOf("A2", "70.4%")],
        ]),
      ],
      ["A2"]
    );
    expect(a.charts).toEqual(["c1"]);
    expect(thin(a)).toEqual([]);
  });

  it("three values, one of them from another publication: the series hint only", () => {
    const a = draw(
      SLOT,
      [
        column("Pathways within the standard", [
          ["2019", refOf("A2", "93.15%")],
          ["2021", refOf("A2", "80.2%")],
          ["2026", refOf("A2", "62.1%")],
        ]),
      ],
      ["A2"]
    );
    expect(thin(a).map((f) => f.text)).toEqual([
      "chart c1: a thin chart: one of its series joins values no one source gives together, so its points may not be comparable",
    ]);
  });

  it("the threshold is the Bench's (setting:slides.thin_chart_points)", () => {
    const on: [string, unknown][] = [["setting:slides.thin_chart_points", 4]];
    const snap: Snapshot = {
      version: 99,
      values: new Map<string, unknown>(on),
      hashes: new Map(on.map(([k, v]) => [k, String(v)])),
    };
    setSnapshot(snap);
    try {
      const a = draw(
        SLOT,
        [
          column("Pathways within the standard", [
            ["2019", refOf("A2", "93.15%")],
            ["2021", refOf("A2", "80.2%")],
            ["2023", refOf("A2", "70.4%")],
          ]),
        ],
        ["A2"]
      );
      expect(thin(a).map((f) => f.text)[0]).toContain("it draws 3 values");
    } finally {
      setSnapshot(EMPTY_SNAPSHOT);
    }
  });
});

describe("6: a chart states its unit", () => {
  const unitless = (a: ReturnType<typeof draw>) =>
    a.failures.filter((f) => f.text.includes("the chart's figures are in"));

  it("the walk's shape: two bars 29 and 17 under a title that names no weeks: a check (one round)", () => {
    const a = draw(
      SLOT,
      [
        column("Average routine first-outpatient wait", [
          ["2019", refOf("A3", "17")],
          ["2026", refOf("A3", "29")],
        ]),
      ],
      ["A3"]
    );
    expect(a.charts).toEqual(["c1"]);
    const found = unitless(a);
    expect(found.map((f) => f.text)).toEqual([
      "chart c1: the chart's figures are in weeks; say so in its title or labels",
    ]);
    expect(found[0]!.soft).toBe("check");
    expect(sendsRound(found[0]!)).toBe(true);
    // Code never writes the unit itself: the chart as drawn still names no weeks.
    expect(a.body).not.toMatch(/weeks?/i);
  });

  it("the unit in the row's Unit cell: the same check", () => {
    const a = draw(
      SLOT,
      [
        column("Average routine first-outpatient wait", [
          ["2019", refOf("A5", "17")],
          ["2026", refOf("A5", "29")],
        ]),
      ],
      ["A5"]
    );
    expect(a.charts).toEqual(["c1"]);
    expect(unitless(a).map((f) => f.text)).toEqual([
      "chart c1: the chart's figures are in weeks; say so in its title or labels",
    ]);
  });

  it("the unit in the title, in any number, is no finding", () => {
    for (const title of ["Average wait, weeks", "Average wait (week)", "Weeks waited"]) {
      const a = draw(
        SLOT,
        [
          column(title, [
            ["2019", refOf("A3", "17")],
            ["2026", refOf("A3", "29")],
          ]),
        ],
        ["A3"]
      );
      expect(unitless(a)).toEqual([]);
    }
  });

  it("the unit from a table's column header ('Average wait (weeks)'): the same check", () => {
    const bars = (title: string) => ({
      id: "c1",
      w: 600,
      h: 320,
      type: "bar_ranked",
      title,
      items: [
        { label: "Leeds", value: { ref: refOf("A4", "29") } },
        { label: "Leicester", value: { ref: refOf("A4", "17") } },
        { label: "York", value: { ref: refOf("A4", "21") } },
      ],
    });
    expect(unitless(draw(SLOT, [bars("Average routine wait by trust")], ["A4"]))).toHaveLength(1);
    expect(unitless(draw(SLOT, [bars("Average routine wait by trust, weeks")], ["A4"]))).toEqual(
      []
    );
  });

  it("a share, or a physical unit code prints itself, is no finding", () => {
    const shares = draw(
      SLOT,
      [
        column("Pathways within the standard", [
          ["2019", refOf("A2", "93.15%")],
          ["2021", refOf("A2", "80.2%")],
          ["2023", refOf("A2", "70.4%")],
        ]),
      ],
      ["A2"]
    );
    expect(unitless(shares)).toEqual([]);
    const gw = readFacts({
      title: "t",
      sources: [
        {
          id: "G1",
          title: "Ember",
          publisher: "",
          text: "| Year | Battery power (GW) |\n|---|---|\n| 2023 | 5 |\n| 2024 | 9 |\n| 2025 | 12 |\n\nSource: Ember [1].",
        },
      ],
      citations: [{ n: 1, title: "Ember review", url: "https://ember-energy.org/r" }],
    } as never);
    const ref = (w: string) => [...gw.figures.values()].find((f) => f.written === w)!.key;
    const a = assemblePage(
      {
        title: "Batteries",
        label: "x",
        html: SLOT,
        charts: [
          column("Battery power", [
            ["2023", ref("5")],
            ["2024", ref("9")],
            ["2025", ref("12")],
          ]),
        ],
      },
      { facts: gw, palette: paletteOf("classic"), rowTitle: "x", sources: ["G1"] }
    );
    expect(a.charts).toEqual(["c1"]);
    expect(a.body).toContain("GW");
    expect(unitless(a)).toEqual([]);
  });

  describe("the review's false positives (fixed before the PR)", () => {
    const one = (text: string) =>
      readFacts({
        title: "t",
        sources: [{ id: "R1", title: "Stats", publisher: "", text }],
        citations: [{ n: 1, title: "ONS", url: "https://ons.gov.uk/x" }],
      } as never);
    const drawOn = (f: ReturnType<typeof one>, title: string, labels: string[]) => {
      const refs = [...f.figures.values()].map((x) => x.key);
      return assemblePage(
        {
          title: "Stats",
          label: "x",
          html: SLOT,
          charts: [
            column(
              title,
              labels.map((l, k) => [l, refs[k]!] as [string, string])
            ),
          ],
        },
        { facts: f, palette: paletteOf("classic"), rowTitle: "x", sources: ["R1"] }
      );
    };

    it("a unit spelled with a slash, in the title and on code's unit line (mb/d): no finding", () => {
      const f = one(
        "| Year | Oil output (mb/d) |\n|---|---|\n| 2022 | 11.9 |\n| 2023 | 12.9 |\n| 2024 | 13.2 |\n\nSource: EIA [1]."
      );
      const a = drawOn(f, "US oil output, mb/d", ["2022", "2023", "2024"]);
      expect(a.charts).toEqual(["c1"]);
      expect(unitless(a)).toEqual([]);
    });

    it("shares written 'year on year' are counted in no unit of time: no finding", () => {
      const f = one(
        "GDP rose 2.1% year on year in Q1 [1]. It rose 1.8% year on year in Q2 [1]. It rose 1.5% year on year in Q3 [1]."
      );
      const a = drawOn(f, "UK GDP growth by quarter", ["Q1", "Q2", "Q3"]);
      expect(a.charts).toEqual(["c1"]);
      expect(unitless(a)).toEqual([]);
    });

    it("a short form of the unit in the title ('yrs') states it", () => {
      const f = one(
        "| Region | Life expectancy (years) |\n|---|---|\n| North | 78 |\n| South | 81 |\n| East | 80 |\n\nSource: ONS [1]."
      );
      const refs = [...f.figures.values()].map((x) => x.key);
      // Bar rows print no unit a column header names (a column chart prints it on its unit line, so it states it).
      const bars = (title: string) =>
        assemblePage(
          {
            title: "Stats",
            label: "x",
            html: SLOT,
            charts: [
              {
                id: "c1",
                w: 600,
                h: 320,
                type: "bar_ranked",
                title,
                items: ["North", "South", "East"].map((label, k) => ({
                  label,
                  value: { ref: refs[k]! },
                })),
              },
            ],
          },
          { facts: f, palette: paletteOf("classic"), rowTitle: "x", sources: ["R1"] }
        );
      expect(unitless(bars("Life expectancy by region, yrs"))).toEqual([]);
      expect(unitless(bars("Life expectancy by region")).map((x) => x.text)).toEqual([
        "chart c1: the chart's figures are in years; say so in its title or labels",
      ]);
    });

    it("a table of periods whose measure is its row's label names that label, never a year", () => {
      expect(holdsLines(facts, { title: "Waits", sources: ["A3"] })).toEqual([
        "   its facts hold a table code can chart: 3 values of Average routine first-outpatient wait (weeks), 2019–2026",
      ]);
    });
  });
});

describe("review-1417: the fix round", () => {
  const unitless = (a: ReturnType<typeof draw>) =>
    a.failures.filter((f) => f.text.includes("the chart's figures are in"));
  const walk = column("Average routine first-outpatient wait", [
    ["2019", refOf("A3", "17")],
    ["2022", refOf("A3", "21")],
    ["2026", refOf("A3", "29")],
  ]);

  it("B1: the unit in the slide's title only: no finding", () => {
    const a = assemblePage(
      { title: "Waits rose to 29 weeks", label: "x", html: SLOT, charts: [walk] },
      { facts, palette: paletteOf("classic"), rowTitle: "x", sources: ["A3"] }
    );
    expect(a.charts).toEqual(["c1"]);
    expect(unitless(a)).toEqual([]);
  });

  it("B1: the unit in the words beside the chart only: no finding", () => {
    const a = draw(`<p>All waits are in weeks.</p>${SLOT}`, [walk], ["A3"]);
    expect(a.charts).toEqual(["c1"]);
    expect(unitless(a)).toEqual([]);
  });

  it("B1: with no weeks anywhere on the page, the walk's shape still fires", () => {
    expect(unitless(draw(SLOT, [walk], ["A3"])).map((f) => f.text)).toEqual([
      "chart c1: the chart's figures are in weeks; say so in its title or labels",
    ]);
  });

  it("M1: a table of GW beside % is told as its fullest single measure, never as one measure of six values", () => {
    const mixed = readFacts({
      title: "t",
      sources: [
        {
          id: "R1",
          title: "S",
          publisher: "",
          text: "| Region | Capacity (GW) | Share (%) |\n|---|---|---|\n| North | 5 | 10 |\n| South | 9 | 14 |\n| East | 12 | 18 |\n\nSource: X [1].",
        },
      ],
      citations: [{ n: 1, title: "P", url: "https://e.org/x" }],
    } as never);
    expect(holdsLines(mixed, { title: "x", sources: ["R1"] })).toEqual([
      "   its facts hold a table code can chart: 3 values of Capacity (GW)",
    ]);
  });
});
