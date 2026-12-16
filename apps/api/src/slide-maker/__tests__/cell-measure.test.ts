/**
 * A table cell is drawn in its column's measure (round 2, job 5b46ad24, deck c-dd07): a bare "109.1" under
 * "2024 (US$ bn)" is US$109.1 billion on every form a slide draws it in, exactly as the same figure written in a
 * sentence ("US$109.1 billion"). Before, its record knew the unit but the drawing side read only "109.1": bars were
 * labelled 109,100,000,000.0, the unit line said no unit, a tile read a bare "285.9".
 */
import { describe, expect, it } from "vitest";
import { checkSlide } from "../checks.js";
import { readFacts, type Facts } from "../facts.js";

const source = (text: string) =>
  readFacts({ title: "AI investment", sources: [{ id: "A1", title: "A", publisher: "", text }] });

const cells = source(
  "## Investment\n\n| Country | 2024 (US$ bn) | 2025 (US$ bn) |\n| --- | --- | --- |\n" +
    "| United States | 109.1 [1] | 285.9 [1] |\n| China | 9.3 | 12.4 |\n\n" +
    "## Trend\n\n| Country | 2021 (US$ bn) | 2022 (US$ bn) | 2023 (US$ bn) | 2024 (US$ bn) | 2025 (US$ bn) |\n" +
    "| --- | --- | --- | --- | --- | --- |\n| India | 1.2 [1] | 1.5 | 2.1 | 2.8 | 3.4 |\n"
);
const prose = source(
  "## Investment\n\nUS private AI investment reached US$109.1 billion in 2024 [1]. It reached US$285.9 billion in 2025 [1].\n"
);

const refOf = (facts: Facts, context: string) =>
  [...facts.figures.values()].find((f) => f.context === context)!.key;
const at = (row: string, col: string) => refOf(cells, `${row} · ${col}`);
const pt = (label: string, ref: string) => ({ label, value: { ref } });

/** A slide with one block, as the slide maker lays it out: every text it prints, and its chart's labels and values. */
function drawn(facts: Facts, block: Record<string, unknown>, slide: Record<string, unknown> = {}) {
  const res = checkSlide(
    { skeleton: "full", headline: "Investment rose", blocks: [block], ...slide },
    facts,
    { section: "x", page: null, summary: false }
  );
  expect(res.check?.layout, JSON.stringify(res.check?.failures)).toBeTruthy();
  const els = res.check!.layout!.elements as {
    kind: string;
    runs?: { text: string }[];
    rows?: unknown;
    marks?: { kind: string; runs?: { text: string }[] }[];
    spec?: { data: { values: number[] }[] };
  }[];
  // A figure keeps its words together with no-break spaces: read as plain spaces.
  const text = (e: { runs?: { text: string }[] }) =>
    (e.runs ?? [])
      .map((r) => r.text)
      .join("")
      .replace(/\s/g, " ");
  const chart = els.find((e) => e.kind === "chart");
  return {
    all: JSON.stringify(els),
    texts: els.flatMap((e) => (e.kind === "text" ? [text(e)] : [])),
    labels: (chart?.marks ?? []).filter((m) => m.kind === "text").map(text),
    values: chart?.spec?.data.map((d) => d.values) ?? [],
  };
}

const NEVER = /109,100,000,000|285,900,000,000|9,300,000,000/;

describe("job 5b46ad24: a cell under '(US$ bn)' is drawn as US$ billions on every form", () => {
  it("kpi tiles print the figure with its unit", () => {
    const d = drawn(cells, {
      type: "kpi_tiles",
      tiles: [
        pt("US, 2024", at("United States", "2024 (US$ bn)")),
        pt("US, 2025", at("United States", "2025 (US$ bn)")),
      ],
    });
    expect(d.texts).toEqual(expect.arrayContaining(["USD 109.1 billion", "USD 285.9 billion"]));
    expect(d.all).not.toMatch(NEVER);
  });

  it("a column chart labels 109.1 and says 'USD billion' on its unit line", () => {
    const d = drawn(cells, {
      type: "column",
      title: "Investment",
      series: [
        {
          name: "United States",
          points: [
            pt("2024", at("United States", "2024 (US$ bn)")),
            pt("2025", at("United States", "2025 (US$ bn)")),
          ],
        },
        {
          name: "China",
          points: [
            pt("2024", at("China", "2024 (US$ bn)")),
            pt("2025", at("China", "2025 (US$ bn)")),
          ],
        },
      ],
    });
    expect(d.texts).toContain("USD billion, 2024–2025");
    expect(d.labels).toEqual(expect.arrayContaining(["109.1", "285.9", "9.3", "12.4"]));
    expect(d.values).toEqual([
      [109.1, 285.9],
      [9.3, 12.4],
    ]);
    expect(d.all).not.toMatch(NEVER);
  });

  it("a line chart and a ranked bar do the same", () => {
    const years = ["2021", "2022", "2023", "2024", "2025"];
    const line = drawn(cells, {
      type: "line",
      title: "Trend",
      series: [{ name: "India", points: years.map((y) => pt(y, at("India", `${y} (US$ bn)`))) }],
    });
    expect(line.texts).toContain("USD billion, 2021–2025");
    expect(line.labels).toEqual(expect.arrayContaining(["1.2", "3.4"]));
    expect(line.all).not.toMatch(/1,200,000,000/);
    const bar = drawn(cells, {
      type: "bar_ranked",
      title: "Investment",
      items: [
        pt("United States", at("United States", "2024 (US$ bn)")),
        pt("China", at("China", "2024 (US$ bn)")),
      ],
    });
    expect(bar.texts).toContain("USD billion, 2024");
    expect(bar.labels).toEqual(expect.arrayContaining(["109.1", "9.3"]));
    expect(bar.all).not.toMatch(NEVER);
  });

  it("a table block puts the unit in its column headers and prints each cell as written", () => {
    const d = drawn(cells, {
      type: "table",
      title: "Investment",
      columns: ["2024", "2025"],
      rows: [
        {
          label: "United States",
          cells: [
            { ref: at("United States", "2024 (US$ bn)") },
            { ref: at("United States", "2025 (US$ bn)") },
          ],
        },
        {
          label: "China",
          cells: [{ ref: at("China", "2024 (US$ bn)") }, { ref: at("China", "2025 (US$ bn)") }],
        },
      ],
    });
    expect(d.all).toContain("2024 (USD billion)");
    expect(d.all).toContain('"text":"109.1"');
    expect(d.all).not.toMatch(NEVER);
  });

  it("truth guard: the cell and the same figure in a sentence draw the same labels, values and unit line", () => {
    const chart = (facts: Facts, a: string, b: string) =>
      drawn(facts, {
        type: "column",
        title: "Investment",
        series: [{ name: "United States", points: [pt("2024", a), pt("2025", b)] }],
      });
    const fromCells = chart(
      cells,
      at("United States", "2024 (US$ bn)"),
      at("United States", "2025 (US$ bn)")
    );
    const [p1, p2] = [...prose.figures.values()].map((f) => f.key);
    const fromProse = chart(prose, p1!, p2!);
    expect(fromCells.labels).toEqual(fromProse.labels);
    expect(fromCells.values).toEqual(fromProse.values);
    expect(fromCells.texts).toContain("USD billion, 2024–2025");
    expect(fromProse.texts).toContain("USD billion, 2024–2025");
  });

  it("in a sentence a cell ref prints as written, as before: the model's own unit words stand, never twice", () => {
    const n = at("United States", "2025 (US$ bn)");
    const three = [
      `US investment reached US\${${n}} billion`,
      `{${n}} bn in 2025`,
      `It stood at {${n}} in 2025`,
    ];
    const want = [
      "US investment reached US$285.9 billion",
      "285.9 bn in 2025",
      "It stood at 285.9 in 2025",
    ];
    // A headline and the points of a points block.
    const points = drawn(
      cells,
      {
        type: "points",
        items: [
          { heading: "Scale", text: three[1] },
          { heading: "Level", text: three[2] },
        ],
      },
      { headline: three[0] }
    );
    for (const w of want) expect(points.texts.join(" | ")).toContain(w);
    // The takeaways of a panel beside a tile: the tile stands alone and says its unit; the sentences do not change.
    const panel = drawn(
      cells,
      {
        type: "kpi_tiles",
        tiles: [pt("US, 2025", n), pt("China, 2025", at("China", "2025 (US$ bn)"))],
      },
      {
        skeleton: "panel",
        takeaways: three.map((text, i) => ({ lead: ["Scale", "Size", "Level"][i]!, text })),
      }
    );
    for (const w of want) expect(panel.texts.join(" | ")).toContain(w);
    expect(panel.texts).toContain("USD 285.9 billion");
    for (const d of [points, panel])
      expect(d.texts.join(" | ")).not.toMatch(
        /USD 285\.9 billion billion|US\$USD|billion bn|285\.9 billion in 2025/
      );
  });
});
