import { describe, expect, it } from "vitest";
import { markdownToDoc } from "../serialize.js";
import { documentMap, sectionHashes } from "../map.js";
import { ensureIdsJSON } from "../ids.js";

/** A stored doc: every write path assigns ids, so the fixtures get them too. */
const stored = (md: string) => {
  const json = markdownToDoc(md);
  ensureIdsJSON(json.content ?? []);
  return json;
};

const REPORT = [
  "# EV charging in India",
  "",
  "Intro paragraph with no figures.",
  "",
  "## Market size",
  "",
  "The market was $16.1B in 2024 [[1]](https://a.com/x). It grows 12% a year \\[[2](https://b.com), [1](https://a.com/x)\\]. Another sentence.",
  "",
  "Revenue by year",
  "",
  "| Year | Revenue | Share |",
  "| --- | --- | --- |",
  "| 2023 | 10 | 5% |",
  "| 2024 | 12 | 6% |",
  "",
  '```chart\n{"tableId":"t1","kind":"bar","title":"Revenue","labelCol":0,"valueCols":[1]}\n```',
  "",
  "### Segments",
  "",
  "Two-wheelers lead with ₹4,200 crore of spend [2].",
  "",
  "## Players",
  "",
  "- Tata Power runs 5,000 chargers.",
  "",
  "## Sources",
  "",
  "1. [Report A](https://a.com/x), 2024-01-02 — https://a.com/x",
  "2. [Site B](https://b.com) — https://b.com",
  "",
].join("\n");

/** Wall-clock bounds run only with PERF_TIMING=1: a busy CI runner's speed is not the code's (turbo strips the flag). */
const PERF = process.env.PERF_TIMING === "1";

describe("documentMap", () => {
  const map = documentMap(stored(REPORT));

  it("finds the title, numbers sections by depth and leaves Sources out", () => {
    expect(map.title).toBe("EV charging in India");
    expect(map.sections.map((s) => [s.number, s.title, s.level])).toEqual([
      ["", "EV charging in India", 1],
      ["1", "Market size", 2],
      ["1.1", "Segments", 3],
      ["2", "Players", 2],
    ]);
  });

  it("parses the managed Sources list", () => {
    expect(map.sources).toEqual([
      { n: 1, title: "Report A", url: "https://a.com/x" },
      { n: 2, title: "Site B", url: "https://b.com" },
    ]);
  });

  it("collects tables, charts, citations and figures per section (own content only)", () => {
    const market = map.sections[1]!;
    expect(market.tables).toEqual([
      {
        tid: expect.any(String),
        caption: "Revenue by year",
        columns: ["Year", "Revenue", "Share"],
        rowCount: 2,
      },
    ]);
    expect(market.charts).toEqual([{ cid: expect.any(String), tableId: "t1", title: "Revenue" }]);
    expect(market.citations).toEqual([1, 2]);
    const figs = market.figures.map((f) => [f.text, f.citations]);
    expect(figs).toEqual([
      ["$16.1B", [1]],
      ["12%", [2, 1]],
    ]);
    expect(market.figures[0]!.sentence).toContain("The market was $16.1B in 2024");
    // Subsection content is not counted in its parent.
    expect(market.figures.some((f) => f.text.includes("crore"))).toBe(false);
    expect(map.sections[2]!.figures.map((f) => f.text)).toEqual(["₹4,200 crore"]);
    expect(map.sections[2]!.citations).toEqual([2]);
  });

  it("counts own body words and gives every section a sid and hash", () => {
    expect(map.sections[3]!.words).toBe(5);
    for (const s of map.sections) {
      expect(s.sid).toMatch(/^[a-z0-9]{10}$/);
      expect(s.hash).toMatch(/^[0-9a-f]{14}$/);
    }
  });

  it("hash ignores ids/headline but changes with content", () => {
    const a = stored("## A\n\nText one.\n");
    const b = markdownToDoc('## A <!-- ss {"sid":"zzzzzzzzzz","headline":"h"} -->\n\nText one.\n');
    const c = markdownToDoc("## A\n\nText two.\n");
    const ha = documentMap(a).sections[0]!.hash;
    expect(documentMap(b).sections[0]!.hash).toBe(ha);
    expect(documentMap(c).sections[0]!.hash).not.toBe(ha);
    expect(Object.values(sectionHashes(a))).toEqual([ha]);
  });

  it("a doc with several H1s has no title and numbers from 1", () => {
    const m = documentMap(markdownToDoc("# One\n\nx\n\n# Two\n\n#### Deep\n"));
    expect(m.title).toBeNull();
    expect(m.sections.map((s) => s.number)).toEqual(["1", "2", "2.1"]);
  });

  it("an empty or odd doc never throws", () => {
    expect(documentMap({ type: "doc" }).sections).toEqual([]);
    expect(documentMap(null).sections).toEqual([]);
  });
});

/** ~200 pages: 200 sections of ~500 words, with a table and a figure-heavy paragraph each. */
function bigReport(): string {
  const parts: string[] = ["# Big report", ""];
  const sentence =
    "The segment reached $12.5B in 2024 while margins held near 14% across the region [1]. ";
  for (let i = 0; i < 200; i++) {
    parts.push(`## Section ${i}`, "");
    for (let p = 0; p < 6; p++) parts.push(sentence.repeat(6), "");
    if (i % 10 === 0) parts.push(`### Detail ${i}`, "", sentence.repeat(3), "");
    parts.push("| Year | Value |", "| --- | --- |", "| 2023 | 1 |", "| 2024 | 2 |", "");
  }
  parts.push("## Sources", "", "1. [A](https://a.com) — https://a.com", "");
  return parts.join("\n");
}

describe("documentMap — 200-page benchmark", () => {
  it("maps a ~200-page document fast", () => {
    const json = markdownToDoc(bigReport());
    const medianOf = (fn: () => void): number => {
      fn(); // warm-up (JIT)
      const runs: number[] = [];
      for (let i = 0; i < 5; i++) {
        const t = performance.now();
        fn();
        runs.push(performance.now() - t);
      }
      return runs.sort((a, b) => a - b)[2]!;
    };
    const median = medianOf(() => expect(documentMap(json).sections.length).toBe(221));
    // Wall-clock alone is meaningless on a loaded machine (the full turbo
    // test run once measured 540 ms for what takes ~30 ms alone), so the
    // gate is relative to one pass of JSON.stringify over the same doc,
    // measured under the same load. Target on an idle machine: < 50 ms.
    const baseline = medianOf(() => JSON.stringify(json));
    const words = documentMap(json).sections.reduce((n, s) => n + s.words, 0);
    console.log(
      `[bench] documentMap: ${words} words, median ${median.toFixed(1)} ms (JSON.stringify of the doc: ${baseline.toFixed(1)} ms)`
    );
    if (PERF) expect(median).toBeLessThan(Math.max(50, baseline * 15));
  }, 60_000);
});
