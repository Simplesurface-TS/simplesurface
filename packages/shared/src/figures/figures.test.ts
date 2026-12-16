/** Wave 1 batch 1, C1: the one reader, the Figure record, context capture and the ratio words. */
import { describe, expect, it } from "vitest";
import {
  backs,
  EXTRACTOR_VERSION,
  entityInHints,
  extractFigures,
  extractFiguresAsync,
  figureIndex,
  periodMatches,
  ratioWordDoubts,
  readFigures,
  sameValue,
  sentenceAt,
  sourceFiguresOf,
  tableCell,
} from "./index.js";
import { periodIn } from "../report-numbers/read.js";
import { designNumberOf } from "../design/numbers.js";

const one = (t: string) => {
  const f = readFigures(t);
  expect(f).toHaveLength(1);
  return f[0]!;
};
const ex = (text: string, extra: Partial<Parameters<typeof extractFigures>[1]> = {}) =>
  extractFigures(text, { sourceId: "s7", how: "read", ...extra });

/** Wall-clock bounds run only with PERF_TIMING=1: a busy CI runner's speed is not the code's (turbo strips the flag). */
const PERF = process.env.PERF_TIMING === "1";

describe("the reader's closed gaps", () => {
  it("reads Indian, Western, thin-space and plain-space grouping as one number", () => {
    expect(one("Rs 11,49,307 crore").value).toBe(11_49_307 * 1e7);
    expect(one("1,149,307 users").value).toBe(1_149_307);
    expect(one("1 149 307 users").value).toBe(1_149_307);
    // A plain space groups too (12 Nov: an annual report's "MSEK 78 259" is 78,259, never 78 and 259).
    expect(readFigures("1 149 307 users").map((f) => f.value)).toEqual([1_149_307]);
    expect(one("1\u202f149\u202f307 users").value).toBe(1_149_307);
  });

  it("does not merge columns of three-digit values pasted side by side", () => {
    expect(readFigures("Revenue 120 340 560").map((f) => f.value)).toEqual([120, 340, 560]);
  });

  it("reads a sign as part of the number", () => {
    expect(one("fell −5.2% in May")).toMatchObject({ value: -5.2, unit: "%" });
    expect(one("a -3.5% move")).toMatchObject({ value: -3.5 });
    expect(one("up +4.5%")).toMatchObject({ value: 4.5 });
    expect(one("a loss of -$2.4 billion")).toMatchObject({ value: -2.4e9, unit: "$" });
    expect(sameValue(one("−5%"), one("5%"))).toBe(false);
    // A hyphen between words and numbers, a bullet and a spaced dash are not signs.
    expect(one("pre-2020 sales of 45%").value).toBe(45);
    expect(one("- 45% of homes").value).toBe(45);
    expect(one("sales — 45%").value).toBe(45);
  });

  it("reads percentage points and multiples as units", () => {
    expect(one("up 2.5 pp on last year")).toMatchObject({ value: 2.5, unit: "pp" });
    expect(one("up 2.5 percentage points")).toMatchObject({ unit: "pp" });
    expect(one("a 3.5x multiple")).toMatchObject({ value: 3.5, unit: "x" });
    expect(readFigures("a 1920x1080 screen")).toEqual([]);
  });

  it("reads every currency of the report reader's table", () => {
    expect(one("JPY 4.5 billion")).toMatchObject({ value: 4.5e9, unit: "JPY" });
    expect(one("¥300 million").unit).toBe("¥");
    expect(one("CHF 12 million").unit).toBe("CHF");
    expect(one("Rs 2 lakh crore")).toMatchObject({ value: 2e12, unit: "₹" });
    expect(one("2 lakh crore rupees")).toMatchObject({ value: 2e12, unit: "₹" });
  });

  it("keeps a range's two ends and the figure's span", () => {
    const t = "between ₹2,000–3,000 crore in all";
    const f = readFigures(t);
    expect(f.map((x) => x.value)).toEqual([2000 * 1e7, 3000 * 1e7]);
    expect(t.slice(f[1]!.start, f[1]!.end)).toBe("3,000 crore");
  });
});

describe("extracting figures from a page", () => {
  const page = [
    "# Annual report 2025",
    "",
    "Atlas Co is a toolmaker with a long record of steady growth in its markets worldwide.",
    "",
    "## Financial review",
    "",
    "Revenue rose to Rs 2 lakh crore in FY2025, up 12% on the year.",
    "",
    "Table 3: Segment revenue",
    "| Segment | FY2024 (INR crore) | FY2025 (INR crore) |",
    "|---|---|---|",
    "| Tools | 1,20,000 | 1,35,500 |",
    "| Services | 40,100 | about 45,000 |",
    "",
    "Page 12: Net profit was ₹ 9,450 crore.",
  ].join("\n");

  it("gives each figure its sentence, period, heading and offsets", () => {
    const { figures } = ex(page);
    const rev = figures.find((f) => f.unit === "₹" && f.value === 2e12)!;
    expect(rev.id).toBe(`s7@${rev.at}`);
    expect(page.slice(rev.at, rev.end)).toBe("Rs 2 lakh crore");
    expect(rev.sentence).toBe("Revenue rose to Rs 2 lakh crore in FY2025, up 12% on the year");
    expect(rev.period).toMatchObject({ basis: "FY", year: 2025 });
    expect(rev.hints.heading).toBe("Financial review");
    expect(rev.how).toBe("read");
    expect(rev.sourceId).toBe("s7");
    const pct = figures.find((f) => f.unit === "%")!;
    expect(pct.value).toBe(12);
  });

  it("reads a table cell with its row, column, caption and the column's unit", () => {
    const { figures } = ex(page);
    const cell = figures.find(
      (f) => f.cell?.row === "Tools" && f.cell.column.startsWith("FY2025")
    )!;
    expect(cell.sentence).toBe("Tools · FY2025 (INR crore)");
    expect(cell.cell).toMatchObject({ table: 0, row: "Tools", unit: "₹" });
    expect(cell.unit).toBe("₹");
    expect(cell.measure).toMatchObject({ currency: "INR", scale: "crore" });
    expect(cell.value).toBe(135_500 * 1e7);
    expect(cell.hints).toMatchObject({
      heading: "Financial review",
      caption: "Table 3: Segment revenue",
      row: "Tools",
      column: "FY2025 (INR crore)",
    });
    expect(cell.period).toMatchObject({ year: 2025 });
  });

  it("keeps a cell the strict reader leaves as text, read as prose with its row and column, in its column's unit", () => {
    const { figures } = ex(page);
    const about = figures.find((f) => f.cell?.row === "Services" && f.qualifier === "about")!;
    // "about 45,000" under "(INR crore)" is 45,000 crore, as the bare cells beside it are (UAE deck, 26 Nov).
    expect(about.value).toBe(45_000 * 1e7);
    expect(about.measure).toMatchObject({ currency: "INR", scale: "crore" });
    expect(about.hints.column).toBe("FY2025 (INR crore)");
  });

  it("gives the page from a Page N: label and does not read the label as a figure", () => {
    const { figures } = ex(page);
    const profit = figures.find((f) => f.value === 9_450 * 1e7)!;
    expect(profit.page).toBe(12);
    expect(figures.some((f) => f.value === 12 && f.page === 12 && f.unit === null)).toBe(false);
  });

  it("takes the title, first heading and first line as the page's head", () => {
    const { head } = ex(page, { head: { title: "Atlas Co 2025", site: "atlas.example" } });
    expect(head.title).toBe("Atlas Co 2025");
    expect(head.h1).toBe("Annual report 2025");
    expect(head.lead).toContain("Atlas Co is a toolmaker");
  });

  it("ids a figure of a shown passage as S3.2#offset", () => {
    const { figures } = ex("Page 4: Sales were $5.5 billion.", { passage: "S3.2", sourceId: "S3" });
    expect(figures[0]!.id).toBe(`S3.2#${figures[0]!.at}`);
    expect(figures[0]).toMatchObject({ passage: "S3.2", sourceId: "S3", page: 4 });
  });

  it("does not read a number in a URL or a citation mark", () => {
    const { figures } = ex(
      "See https://x.example/report/2024/123456 for sales of $12 million [123]."
    );
    expect(figures.map((f) => f.value)).toEqual([12e6]);
  });

  it("caps at 1,500 figures and says so", () => {
    const text = Array.from({ length: 1700 }, (_, i) => `Item ${i}: $${i + 100}.50 spent.`).join(
      "\n\n"
    );
    const r = ex(text);
    expect(r.figures).toHaveLength(1500);
    expect(r.truncated).toBe(true);
    expect(ex("Sales were $5.5 billion.").truncated).toBe(false);
  });

  it("gives the same figures asynchronously, and lets the loop run on a long text", async () => {
    const text = Array.from(
      { length: 400 },
      (_, i) =>
        `Para ${i}: revenue was $${i + 100}.5 million in FY2024.\n\n${"filler words here. ".repeat(60)}`
    ).join("\n\n");
    let ticks = 0;
    const t = setInterval(() => ticks++, 0);
    const a = await extractFiguresAsync(text, { sourceId: "s1", how: "read" }, 5_000);
    clearInterval(t);
    const b = ex(text, { sourceId: "s1" });
    expect(a.figures.map((f) => f.id)).toEqual(b.figures.map((f) => f.id));
    expect(ticks).toBeGreaterThan(0);
  });

  it("is fast on a 200k-character page", () => {
    const text = Array.from(
      { length: 800 },
      (_, i) => `Paragraph alpha. Sales were $${i + 100} million in 2024. ${"words ".repeat(40)}`
    ).join("\n\n");
    const t0 = performance.now();
    const r = ex(text);
    if (PERF) expect(performance.now() - t0).toBeLessThan(2_000);
    expect(r.figures.length).toBe(800);
  });

  it("builds a source's whole record", () => {
    const rec = sourceFiguresOf("Sales were $5.5 billion in 2024.", {
      sourceId: "s2",
      how: "search",
      state: "search",
    });
    expect(rec).toMatchObject({
      sourceId: "s2",
      state: "search",
      extractor: EXTRACTOR_VERSION,
      chars: 32,
    });
    expect(rec.figures[0]!.how).toBe("search");
  });
});

describe("context", () => {
  it("finds a sentence between full stops, line breaks and table bars", () => {
    const t = "First one. Revenue was 45% of sales here. Last.";
    const s = t.indexOf("45%");
    expect(sentenceAt(t, s, s + 3)).toBe("Revenue was 45% of sales here");
    expect(sentenceAt("a | b | 12.5 | c", 8, 12)).toBe("12.5");
  });

  it("keeps a long sentence to 240 characters around the figure", () => {
    const t = `${"word ".repeat(100)}worth $5 million ${"word ".repeat(100)}`;
    const at = t.indexOf("$5");
    const s = sentenceAt(t, at, at + 2);
    expect(s.length).toBeLessThanOrEqual(240);
    expect(s).toContain("$5");
  });

  it("finds a table cell with its row, column and caption", () => {
    const md =
      "Table 1: Sales by region\n| Region | 2023 | 2024 |\n|---|---|---|\n| China | 10 | 12 |\n";
    const pos = md.indexOf("12");
    const c = tableCell(md, pos)!;
    expect(c.rowLabel).toBe("China");
    expect(c.column).toBe("2024");
    expect(c.caption).toBe("Table 1: Sales by region");
    expect(tableCell(md, 3)).toBeNull();
  });

  it("reads the period beside a figure", () => {
    expect(periodIn("sales rose in FY 2024-25")).toMatchObject({ basis: "FY", year: 2025 });
    const f = ex("In 2023, sales were $5 million, but in FY2025 they were $9 million.").figures;
    expect(f[0]!.period).toMatchObject({ year: 2023 });
    expect(f[1]!.period).toMatchObject({ basis: "FY", year: 2025 });
  });
});

describe("comparing", () => {
  it("backs a claim by value, or by the number as written when the claim has no unit", () => {
    const [claim] = readFigures("Rs 726 cr");
    const [source] = readFigures("725.8 crore");
    expect(backs(claim!, source!)).toBe(true);
    const [bare] = readFigures("23.28 x 95.15", { every: true });
    const [src] = readFigures("USD 23.28 billion");
    expect(backs(bare!, src!)).toBe(true);
  });

  it("matches periods only when both are known", () => {
    const fig = ex("In FY2025 sales were $5 million.").figures[0]!;
    expect(periodMatches(null, fig)).toBe(true);
    expect(periodMatches(periodIn("FY2025"), fig)).toBe(true);
    expect(periodMatches(periodIn("FY2024"), fig)).toBe(false);
  });

  it("tests the entity against hints, sentence and the source's head", () => {
    const r = ex("# Ericsson annual report\n\nGroup sales were SEK 247 billion.", {
      head: { site: "ericsson.com" },
    });
    const fig = r.figures[0]!;
    expect(entityInHints("Ericsson", fig, r.head)).toBe(true);
    expect(entityInHints("Atlas Copco", fig, r.head)).toBe(false);
    expect(entityInHints("", fig, r.head)).toBe(true);
  });

  it("looks figures up by value", () => {
    const idx = figureIndex(
      ex("Sales were $5.5 billion and costs $2.1 billion; 12% share.").figures
    );
    expect(idx.find(5.5e9, 0.05e9)).toHaveLength(1);
    expect(idx.find(2.1e9, 0)).toHaveLength(1);
    expect(idx.find(9e9, 1)).toHaveLength(0);
    expect(idx.size).toBe(3);
  });
});

describe("ratio words", () => {
  const doubts = (t: string) => ratioWordDoubts(t).map((d) => `${d.word}:${d.why}`);

  it("passes a word the figures bear out", () => {
    expect(doubts("Revenue doubled from $2.1 billion to $4.3 billion.")).toEqual([]);
    expect(doubts("Revenue tripled, from Rs 10 crore to Rs 31 crore.")).toEqual([]);
    expect(doubts("Costs halved, from 80 to 41 units.")).toEqual([]);
    expect(doubts("It grew 3.5x, from $2 million to $7 million.")).toEqual([]);
    expect(doubts("A fivefold rise from 100,000 to 510,000 homes.")).toEqual([]);
  });

  it("doubts a word the figures do not bear out", () => {
    expect(doubts("Revenue tripled from $2.1 billion to $4.3 billion.")).toEqual(["tripled:off"]);
    expect(doubts("Sales more than doubled from 100 to 150 stores.")).toEqual([
      "more than doubled:off",
    ]);
    expect(doubts("Profit was three times as high: $5 million against $4 million.")).toEqual([
      "three times:off",
    ]);
  });

  it("doubts a ratio word with no two figures beside it", () => {
    expect(doubts("Revenue doubled last year.")).toEqual(["doubled:no_figures"]);
    expect(doubts("The share was halving at 12%.")).toEqual(["halving:no_figures"]);
  });

  it("knows the other spellings", () => {
    for (const w of [
      "tripling",
      "trebled",
      "doubling",
      "halved",
      "threefold",
      "twice as",
      "2.5 times",
      "4-fold",
      "4x",
    ])
      expect(ratioWordDoubts(`Sales were ${w} on 1.0 versus 1.01 million.`), w).toHaveLength(1);
  });

  it("compares growth with growth, never a size with a rate", () => {
    // 9.5% against 4% is 2.4 times: "more than twice" is right; the market size beside it is no pair.
    expect(
      doubts(
        "India's coffee market is Rs 9,000 crore and grows 9.5% a year, more than twice the global 4% a year."
      )
    ).toEqual([]);
    expect(
      doubts(
        "The market, 9,000 crore, grew 9.5% a year against 4% globally: more than twice as fast."
      )
    ).toEqual([]);
    // A size and a rate alone give no ratio for the word to be judged by.
    expect(doubts("The market of 9,000 crore grows twice as fast at 4%.")).toEqual([
      "twice as:no_figures",
    ]);
  });

  it("still catches a wrong 'twice' once the growth is corrected", () => {
    expect(doubts("India grows 6% a year, more than twice the global 4% a year.")).toEqual([
      "more than twice the:off",
    ]);
    expect(doubts("India grows 6% a year, twice as fast as the global 4%.")).toEqual([
      "twice as:off",
    ]);
  });

  it("does not take double-digit or a lone 'twice a year' for a ratio", () => {
    expect(doubts("Double-digit growth, reported twice a year, reached 12%.")).toEqual([]);
  });
});

describe("design numbers from the ledger", () => {
  it("gives a figure as the number a slide shows", () => {
    const fig = ex("In FY2025 revenue reached Rs 2 lakh crore.").figures[0]!;
    const n = designNumberOf(fig);
    expect(n.key).toBe(fig.id);
    expect(n.value).toBe(2e12);
    expect(n.measure.currency).toBe("INR");
    expect(n.period?.label).toBe("FY2025");
  });
});

describe("a table cell's unit stated in words", () => {
  const cells = (md: string) => ex(md).figures.map((f) => [f.raw, f.value, f.unit]);
  it("takes it from the header, the caption above, or the row label; a cell's own unit wins", () => {
    expect(cells("| Item | INR crore |\n| --- | --- |\n| Sales | 92,500 [1] |")).toEqual([
      ["92,500", 925e9, "₹"],
    ]);
    expect(
      cells("Sales (USD billions)\n\n| Item | 2024 |\n| --- | --- |\n| Sales | 12.5 |")
    ).toEqual([["12.5", 12.5e9, "$"]]);
    expect(cells("| Item | Value |\n| --- | --- |\n| Sales (INR crore) | 92,500 |")).toEqual([
      ["92,500", 925e9, "₹"],
    ]);
    expect(cells("| Item | INR crore |\n| --- | --- |\n| Sales | 925 billion |")).toEqual([
      ["925 billion", 925e9, null],
    ]);
  });

  // 18 Nov deck B slide 8: "500,000 million" and "50,000 million" heat pumps a year. The line above the peer table
  // states the peers' funding ("EUR 300 million"): that "million" is a figure's own word, not the table's unit.
  const PEERS =
    "| Peer | Funding | Target heat pumps per year |\n| --- | --- | --- |\n" +
    "| Panasonic | EUR 320 million | up to 1,400,000 |\n" +
    "| Aira | EUR 300 million | 500,000 |\n" +
    "| Qvantum | EUR 108 million | 50,000 |";
  const full = (md: string) =>
    ex(md)
      .figures.filter((f) => /^[\d,]+$/.test(f.raw))
      .map((f) => [f.raw, f.value, f.scale]);
  it("a scale word that is a figure's own in the line above is not the table's unit", () => {
    for (const above of [
      "Panasonic is investing EUR 320 million, Aira EUR 300 million and Qvantum raised EUR 108 million [13][14][15].",
      "Peers commit EUR 300 million or more each:",
    ]) {
      for (const gap of ["\n", "\n\n"])
        expect(full(`${above}${gap}${PEERS}`), `${gap.length} ${above}`).toEqual([
          ["500,000", 500_000, 1],
          ["50,000", 50_000, 1],
        ]);
    }
  });
  it("nor is one in the row label or the first column's header", () => {
    expect(
      full(
        "| Peer | Target heat pumps per year |\n| --- | --- |\n| Aira (EUR 300 million plant) | 500,000 |"
      )
    ).toEqual([["500,000", 500_000, 1]]);
    expect(
      full(
        "| Peer, EUR 300 million each | Target heat pumps per year |\n| --- | --- |\n| Aira | 500,000 |"
      )
    ).toEqual([["500,000", 500_000, 1]]);
    // A scale stated as a unit still holds there ("Sales (INR crore)" above).
    expect(full("| Peer | Target |\n| --- | --- |\n| Aira (thousand units) | 500 |")).toEqual([
      ["500", 500_000, 1000],
    ]);
  });
  it("a scale stated beside a year or with its currency is still the table's unit", () => {
    const bare = "| Item | Value |\n| --- | --- |\n| Sales | 12.5 |";
    expect(cells(`Sales 2024, USD billions\n\n${bare}`)).toEqual([["12.5", 12.5e9, "$"]]);
    expect(cells(`Exports 2019–2024, million tonnes\n\n${bare}`)).toEqual([["12.5", 12.5e6, null]]);
    expect(cells("| Item | FY2025 INR crore |\n| --- | --- |\n| Sales | 92,500 |")).toEqual([
      ["92,500", 925e9, "₹"],
    ]);
  });
  it("a scale a column's header gives its cells is not one the cells write", () => {
    expect(
      cells(
        "All figures in INR crore\n\n| Item | FY24 | Market (USD bn) |\n| --- | --- | --- |\n| Sales | 92,500 | 4.2 |"
      )
    ).toEqual([
      ["92,500", 925e9, "₹"],
      ["4.2", 4.2e9, "$"],
    ]);
  });
  it("a scale the words around a table state never lands on a table whose cells write their own", () => {
    // The caption states a scale, but the table's cells write theirs: a bare cell is a full number.
    expect(full(`Peer plans (EUR million)\n\n${PEERS}`)).toEqual([
      ["500,000", 500_000, 1],
      ["50,000", 50_000, 1],
    ]);
    // The column's own header still scales its bare cells.
    expect(
      full(
        "| Peer | Funding | Target (thousand units) |\n| --- | --- | --- |\n| Aira | EUR 300 million | 500 |"
      )
    ).toEqual([["500", 500_000, 1000]]);
  });
});
