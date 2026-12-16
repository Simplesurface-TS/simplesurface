/**
 * A figure on a slide is exactly what its source says (sprint A1). The tester's deck "US midterms and Indian stocks"
 * (build job 1cd99503, slide 4) printed the Fed's "3¾–4%" as "4.00" and the US 10-year's 4.835% as "4.84": the reader
 * could not read "¾", so fact P3:n1 was stored as "4%", and the table padded and rounded its column to two decimals.
 * The round 2 decks sent slides to the fallback for dates and an index name read as typed figures (c-dd05/2, job
 * a7d33ab8; c-dd10/3 and /11, job 6653fbfc); a real typed figure still fails (c-dd04/6, job 065da5ac: "52 TWh").
 */
import { describe, expect, it } from "vitest";
import type { TableEl } from "@simplesurface/shared/design";
import { checkSlide, printedLines } from "../checks.js";
import { dropUnsupported } from "../mend.js";
import { readFacts, type FactsInput } from "../facts.js";

/** Slide 4's material as the fill prompt printed it (job 1cd99503 seq 17), marks taken out. */
const input = (): FactsInput => ({
  title: "November 2026 US midterms: What changes for Indian stocks",
  sources: [
    {
      id: "P3",
      title: "4. The rates channel: cheaper global money is not guaranteed",
      text: [
        "## 4. The rates channel: cheaper global money is not guaranteed",
        "",
        "Neither central bank had declared an easing cycle [17, 18].",
        "",
        "| Financial-condition indicator | Dated observation | Source |",
        "| --- | --- | --- |",
        "| Fed policy-rate range, October 28 | 3¾–4% | [17] |",
        "| US Treasury yield, November 5 | 10-year: 4.835% | [19] |",
        "| RBI repo rate, October 7 | 5.50% | [18] |",
        "| RBI fiscal-year inflation projection | FY2026–27: 5.2% | [18] |",
      ].join("\n"),
    },
  ],
});

const LABEL: Record<string, string> = {
  "P3:n1": "Fed policy-rate range",
  "P3:n2": "US Treasury yield",
  "P3:n3": "RBI repo rate",
};
const place = { section: "Rates", page: null, summary: false };
const written = (f: ReturnType<typeof readFacts>) => [...f.figures.values()].map((x) => x.written);

const tableCells = (res: ReturnType<typeof checkSlide>) =>
  (res.check?.layout?.elements ?? [])
    .filter((e): e is TableEl => e.kind === "table")
    .flatMap((t) =>
      t.rows.slice(1).map((r) => r.cells.map((c) => c.runs.map((x) => x.text).join("")))
    );

describe("the Fed's range and the 10-year's decimals (job 1cd99503, slide 4)", () => {
  it("the facts hold the Fed's range whole, as written", () => {
    expect(written(readFacts(input()))).toEqual(["3¾–4%", "4.835%", "5.50%", "5.2%"]);
  });

  it("the table prints every figure as its source writes it", () => {
    const facts = readFacts(input());
    const res = checkSlide(
      {
        skeleton: "full",
        headline: "Cheaper global money is not guaranteed while the Fed holds its range",
        blocks: [
          {
            type: "table",
            title: "Financial conditions",
            columns: ["Dated observation"],
            rows: [
              { label: "Fed policy-rate range", cells: [{ ref: "P3:n1" }] },
              { label: "US 10-year Treasury yield", cells: [{ ref: "P3:n2" }] },
              { label: "RBI repo rate", cells: [{ ref: "P3:n3" }] },
              { label: "RBI inflation projection", cells: [{ ref: "P3:n4" }] },
            ],
          },
        ],
        from: ["P3.t1"],
      },
      facts,
      place
    );
    expect(tableCells(res).map((r) => r.at(-1))).toEqual(["3¾–4%", "4.835%", "5.50%", "5.2%"]);
  });

  it("a bar chart cannot show the Fed's range: the block fails, and a chart of single figures passes", () => {
    const facts = readFacts(input());
    const bars = (refs: string[]) =>
      checkSlide(
        {
          skeleton: "full",
          headline: "Policy rates stay high",
          blocks: [
            {
              type: "bar_ranked",
              title: "Policy and market rates",
              items: refs.map((ref) => ({ label: LABEL[ref]!, value: { ref } })),
            },
          ],
          from: ["P3.t1"],
        },
        facts,
        place
      ).failures;
    expect(bars(["P3:n1", "P3:n2", "P3:n3"])).toContain(
      "The bars: 3¾–4% is a range, and a chart draws one value for it (use a table or tiles)"
    );
    expect(bars(["P3:n2", "P3:n3"]).filter((f) => /range|types a figure/.test(f))).toEqual([]);
  });

  it("the last mend draws a chart holding a range as a table, every point kept (job 4a00d1b5 slide 4 fell back without it)", () => {
    const facts = readFacts(input());
    const slide = {
      skeleton: "full",
      headline: "Policy rates stay high",
      blocks: [
        {
          type: "bar_ranked",
          title: "Policy and market rates",
          items: ["P3:n1", "P3:n2", "P3:n3"].map((ref) => ({ label: LABEL[ref]!, value: { ref } })),
        },
      ],
      from: ["P3.t1"],
    };
    const mended = dropUnsupported(slide, facts, place);
    expect(mended).not.toBeNull();
    const block = (
      mended!.slide as { blocks: { type: string; rows: { cells: { ref: string }[] }[] }[] }
    ).blocks[0]!;
    expect(block.type).toBe("table");
    expect(block.rows.map((r) => r.cells[0]!.ref)).toEqual(["P3:n1", "P3:n2", "P3:n3"]);
    const res = checkSlide(mended!.slide, facts, place);
    expect(res.failures).toEqual([]);
    expect(tableCells(res).map((r) => r.at(-1))).toEqual(["3¾–4%", "4.835%", "5.50%"]);
  });

  it("a stacked bar's total has its own parts' decimals, never the chart's (review of PR 1074, sample deck)", () => {
    const facts = readFacts(input());
    const res = checkSlide(
      {
        skeleton: "full",
        headline: "Policy rates stay high",
        blocks: [
          {
            type: "stacked",
            title: "Two rates",
            labels: ["First", "Second"],
            series: [
              { name: "Repo", values: [{ ref: "P3:n3" }, { ref: "P3:n4" }] },
              { name: "Inflation", values: [{ ref: "P3:n4" }, { ref: "P3:n4" }] },
            ],
          },
        ],
        from: ["P3.t1"],
      },
      facts,
      place
    );
    const lines = printedLines(res.check!.layout!);
    expect(lines).toContain("10.70"); // 5.50 + 5.2
    expect(lines).toContain("10.4"); // 5.2 + 5.2
    expect(lines).not.toContain("10.400");
  });

  it("tiles show a range as written: no failure, nothing for the mend to change", () => {
    const facts = readFacts(input());
    const tiles = {
      skeleton: "full",
      headline: "Policy rates stay high",
      blocks: [
        {
          type: "kpi_tiles",
          title: "Policy and market rates",
          tiles: ["P3:n1", "P3:n2"].map((ref) => ({ label: LABEL[ref]!, value: { ref } })),
        },
      ],
      from: ["P3.t1"],
    };
    expect(checkSlide(tiles, facts, place).failures).toEqual([]);
    expect(dropUnsupported(tiles, facts, place)).toBeNull();
  });
});
