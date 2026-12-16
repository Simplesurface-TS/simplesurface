/**
 * Where a figure's sources come from, and the foot that names them (G1, 18 Nov).
 *
 *   row     a figure in a table takes its sources from its row: its own cell's mark, else the marks in its row's cells
 *           that hold no figure (a "Source" column), as the shared table reader sources a value cell
 *           (report-numbers/tables.ts). Before G1 a cell with no mark of its own took every mark in the whole table
 *           (slide-maker/facts.ts citesNear): the test below confirms that was the cause.
 *   foot    one rule on every slide: the sources of the figures shown (a page in words, its row's), named up to the
 *           Bench's limit (setting:slides.source_limit, 3), then "+N more"; the page keeps every one (sourceNames,
 *           sourceKeys) for the cover's count and the Sources slide. The foot has a fixed height: a line that would need
 *           more lines names fewer sources.
 * No model, no spend.
 */
import { afterEach, describe, expect, it } from "vitest";
import { readFacts, type Facts, type FactsInput } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { EMPTY_SNAPSHOT, setSnapshot, type Snapshot } from "../../moe-content/store.js";
import { assemblePage, coverSubtitle, footOf, sourceKeysOf, type Envelope } from "../assemble.js";
import { COVER_FOOT_LINES, COVER_FOOT_W, FOOT_LINES, houseCss } from "../frame.js";
import { Measurer } from "../fit.js";
import { ENERGY_17NOV } from "./fixtures/spread-decks.js";

afterEach(() => setSnapshot(EMPTY_SNAPSHOT));

const page = (f: Facts, env: Partial<Envelope>, sources: string[]) =>
  assemblePage(
    { title: "A title", label: "Label", html: "", ...env },
    { facts: f, palette: paletteOf("classic"), rowTitle: "A title", sources }
  );
const cellOf = (f: Facts, written: string, row: string): string =>
  [...f.figures.values()].find((x) => x.written === written && x.context.startsWith(`${row} · `))!
    .key;

describe("a figure in a table takes its sources from its row", () => {
  it("citations in their own column: each cell names its row's, never every mark in the table", () => {
    // The 17 Nov heat pump table (deck B slide 2): a Source column two cells after the figure.
    const f = readFacts(ENERGY_17NOV.input);
    expect(f.figures.get(cellOf(f, "0.7", "2014"))!.cites).toEqual([1]);
    expect(f.figures.get(cellOf(f, "2.8", "2022"))!.cites).toEqual([1]);
    expect(f.figures.get(cellOf(f, "2.88", "2025"))!.cites).toEqual([2]);
  });

  it("another value cell's own mark is that figure's, never its neighbour's; a mark in a Source column is the row's", () => {
    const f = readFacts({
      title: "t",
      sources: [
        {
          id: "P1",
          title: "x",
          publisher: "",
          text:
            "| Country | Installed | Planned | Source |\n| --- | --- | --- | --- |\n" +
            "| UK | 125,000 | 60,000 [4] | [3] |\n| France | 98,000 | 41,000 | [5] |\n",
        },
      ],
      citations: [3, 4, 5].map((n) => ({ n, title: `Report ${n}` })),
    });
    expect(f.figures.get(cellOf(f, "125,000", "UK"))!.cites).toEqual([3]);
    expect(f.figures.get(cellOf(f, "60,000", "UK"))!.cites).toEqual([4]);
    expect(f.figures.get(cellOf(f, "41,000", "France"))!.cites).toEqual([5]);
  });

  it("a row that names no source keeps what its table gives it: no figure loses its source", () => {
    const f = readFacts({
      title: "t",
      sources: [
        {
          id: "P1",
          title: "x",
          publisher: "",
          text: "Sales by year [2]:\n\n| Year | Sales | Source |\n| --- | --- | --- |\n| 2023 | 1.2 | [1] |\n| 2024 | 1.5 |  |\n",
        },
      ],
      citations: [1, 2].map((n) => ({ n, title: `Report ${n}` })),
    });
    expect(f.figures.get(cellOf(f, "1.2", "2023"))!.cites).toEqual([1]);
    expect(f.figures.get(cellOf(f, "1.5", "2024"))!.cites.length).toBeGreaterThan(0);
  });

  it("a table slide's foot names its row's sources", () => {
    const f = readFacts(ENERGY_17NOV.input);
    const p = page(
      f,
      {
        html: '<div data-chart="c1" style="height:320px"></div>',
        charts: [
          {
            id: "c1",
            type: "column",
            title: "Heat pump sales, units sold",
            series: [
              {
                points: [
                  { label: "2014", value: { ref: cellOf(f, "0.7", "2014") } },
                  { label: "2022", value: { ref: cellOf(f, "2.8", "2022") } },
                ],
              },
            ],
          },
        ],
      },
      ["P3"]
    );
    expect(p.source).toBe("Source: Pump it down: why heat pump sales dropped in 2024 (EHPA 2025).");
  });
});

describe("one foot on every slide: up to the Bench's limit, then +N more", () => {
  const SIX: FactsInput = {
    title: "six",
    sources: [
      {
        id: "P1",
        title: "x",
        publisher: "",
        text: "A rose 1% [1]. B rose 2% [2]. C rose 3% [3]. D rose 4% [4]. E rose 5% [5]. F rose 6% [6].",
      },
    ],
    citations: [1, 2, 3, 4, 5, 6].map((n) => ({ n, title: `Market report ${n}` })),
  };
  const sixPage = () => {
    const f = readFacts(SIX);
    const refs = [...f.figures.values()].map((x) => x.key);
    return page(f, { html: `<p>${refs.map((r) => `{${r}}`).join(", ")} in turn.</p>` }, ["P1"]);
  };

  it("a page naming six sources shows three and '+3 more', and keeps all six for the cover and the Sources slide", () => {
    const p = sixPage();
    expect(p.source).toBe("Sources: Market report 1; Market report 2; Market report 3 +3 more.");
    expect(p.sourceNames).toHaveLength(6);
    expect(p.sourceKeys).toHaveLength(6);
    expect(p.fit.footLines).toBe(1);
  });

  it("the limit is the Bench's (setting:slides.source_limit)", () => {
    const snap: Snapshot = {
      version: 3,
      values: new Map([["setting:slides.source_limit", 5]]),
      hashes: new Map([["setting:slides.source_limit", "5"]]),
    };
    setSnapshot(snap);
    expect(sixPage().source).toMatch(/Market report 5 \+1 more\.$/);
  });

  it("a page in words names every source its row cites, the first few on its foot", () => {
    const f = readFacts({
      ...SIX,
      sources: [
        {
          id: "P1",
          title: "x",
          publisher: "",
          text: "A rose [1]. B rose [2]. C rose [3]. D rose [4]. E rose [5].",
        },
      ],
    });
    const p = page(f, { html: "<p>Everything rose.</p>" }, ["P1"]);
    expect(p.refs).toEqual([]);
    expect(p.sourceKeys).toHaveLength(5);
    expect(p.source).toMatch(/ \+2 more\.$/);
  });

  it("the foot has a fixed height: names too long for it are fewer, the rest in +N more", () => {
    const long = Array.from(
      { length: 3 },
      (_, i) =>
        `A very long report title number ${i + 1} about European heat pump installation scenarios and market outlook to 2030`
    );
    const foot = footOf(long, true);
    expect(foot.lines).toBeLessThanOrEqual(FOOT_LINES);
    expect(foot.line).toMatch(/\+\d more\./);
    const cover = footOf(long, false, { width: COVER_FOOT_W, lines: COVER_FOOT_LINES });
    expect(cover.lines).toBeLessThanOrEqual(COVER_FOOT_LINES);
    // The stylesheet holds it at that height, whatever a browser does.
    const css = houseCss(paletteOf("classic"));
    expect(css).toMatch(/\.ss-foot\{[^}]*height:48px;overflow:hidden/);
    expect(css).toMatch(/\.ss-source\{[^}]*max-height:30px;overflow:hidden/);
    expect(new Measurer(css, "Geist").footLines(foot.line, 1068)).toBe(foot.lines);
  });

  it("the cover's sources count by what tells them apart, every source the pages stand for", () => {
    const f = readFacts(SIX);
    expect(sourceKeysOf([...f.figures.keys()], f)).toHaveLength(6);
  });
});

describe("a dated source's foot names its year (27 Nov: footers named a title with no year)", () => {
  const one = (title: string, date?: string) => {
    const f = readFacts({
      title: "t",
      sources: [{ id: "P1", title: "x", publisher: "", text: "Sales fell 21% [1] in 2024." }],
      citations: [
        { n: 1, title, url: "https://www.ehpa.org/news/sales", ...(date ? { date } : {}) },
      ],
    });
    return page(f, { html: `<p>{${[...f.figures.keys()][0]}}</p>` }, ["P1"]);
  };

  it("the foot shows ' (2025)' once, and the source's key and name are unchanged", () => {
    const p = one("Heat pump sales drop in Europe", "2025-03-12");
    expect(p.source).toBe("Source: Heat pump sales drop in Europe (2025).");
    expect(p.source.match(/2025/g)).toHaveLength(1);
    expect(p.sourceList[0]!.name).toBe("Heat pump sales drop in Europe");
    expect(p.sourceList[0]!.key).toBe(one("Heat pump sales drop in Europe").sourceList[0]!.key);
    expect(p.sourceList[0]!.date).toBe("2025-03-12");
    expect(p.sourceList[0]!.year).toBe("2025");
    // A name that already ends on its year is not given it again.
    expect(one("Heat pump sales report 2025", "2025-03-12").source).toBe(
      "Source: Heat pump sales report 2025."
    );
  });

  it("the cover's foot names the year the same way, and an undated cover's foot is as before", () => {
    const cover = (date?: string) =>
      coverSubtitle(
        "Heat pump sales fell 21% in 2024.",
        readFacts({
          title: "t",
          sources: [{ id: "P1", title: "x", publisher: "", text: "Sales fell 21% [1] in 2024." }],
          citations: [
            {
              n: 1,
              title: "Heat pump sales drop in Europe",
              url: "https://www.ehpa.org/news/sales",
              ...(date ? { date } : {}),
            },
          ],
        })
      )!;
    expect(cover("2025-03-12").source).toBe("Source: Heat pump sales drop in Europe (2025).");
    expect(cover().source).toBe("Source: Heat pump sales drop in Europe.");
    // What the cover counts and lists is unchanged.
    expect(cover("2025-03-12").sourceNames).toEqual(cover().sourceNames);
  });

  it("a name with '(EHPA 2025)' and no date gets no added year: an old deck's foot draws as before", () => {
    const p = one("Pump it down: why heat pump sales dropped in 2024_EHPA 2025");
    expect(p.source).toBe("Source: Pump it down: why heat pump sales dropped in 2024 (EHPA 2025).");
    expect(p.sourceList[0]!.year).toBe("2025");
    expect(p.sourceList[0]!.date).toBeUndefined();
    expect(one("Heat pump sales drop in Europe").source).toBe(
      "Source: Heat pump sales drop in Europe."
    );
  });
});
