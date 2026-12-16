import { describe, expect, it } from "vitest";
import {
  cut,
  leftOutNames,
  leftOutNote,
  plainInline,
  remap,
  removalOf,
  replacedNote,
  rowCells,
  tableName,
  type Span,
} from "../leave-out.js";

/** The span of `figure` in `unit`. */
const at = (unit: string, figure: string): Span => {
  const start = unit.indexOf(figure);
  if (start < 0) throw new Error(`no ${figure} in ${unit}`);
  return { start, end: start + figure.length };
};
const left = (unit: string, kind: "prose" | "row", ...figures: string[]) => {
  const r = removalOf(
    unit,
    kind,
    figures.map((f) => at(unit, f))
  );
  return { level: r.level, text: cut(unit, r.ranges).replace(/\s+/g, " ").trim() };
};

describe("a sentence loses the figure's clause when it still reads", () => {
  it("a trailing clause", () => {
    expect(
      left("Lidl leads the German capsule market, with sales of $4.2bn [1].", "prose", "$4.2bn")
    ).toEqual({ level: "clause", text: "Lidl leads the German capsule market [1]." });
  });

  it("a bracketed aside", () => {
    expect(
      left("Nespresso still leads the premium segment (about 38% of sales) [2].", "prose", "38%")
    ).toEqual({ level: "clause", text: "Nespresso still leads the premium segment [2]." });
  });

  it("a clause after a semicolon, and a middle clause", () => {
    expect(left("Retail is steady; online sales rose 12% last year [3].", "prose", "12%")).toEqual({
      level: "clause",
      text: "Retail is steady [3].",
    });
    expect(
      left("Demand held up, up 5% on the year, and prices stayed flat [1].", "prose", "5%")
    ).toEqual({ level: "clause", text: "Demand held up, and prices stayed flat [1]." });
  });

  it("citations the sentence already ends with are not said twice", () => {
    expect(
      left("Capsule demand grew steadily [1], reaching $5bn in 2025 [1].", "prose", "$5bn")
    ).toEqual({ level: "clause", text: "Capsule demand grew steadily [1]." });
  });
});

describe("a sentence goes whole when it would not read without the figure", () => {
  it("the figure is in its only or first clause", () => {
    expect(left("Revenue was $5m [1].", "prose", "$5m")).toEqual({
      level: "sentence",
      text: "",
    });
    expect(
      left("Sales of $4.2bn made Lidl the leader, ahead of Aldi [1].", "prose", "$4.2bn")
    ).toEqual({ level: "sentence", text: "" });
  });

  it("what is left is too short", () => {
    expect(left("Sales grew, reaching $5bn [1].", "prose", "$5bn")).toEqual({
      level: "sentence",
      text: "",
    });
  });
});

describe("a table row loses the figure's cell when the row still has something in it", () => {
  const row = "| Nespresso | 38% | Premium pods [1] |";
  it("the cell", () => {
    expect(left(row, "row", "38%")).toEqual({
      level: "cell",
      text: "| Nespresso | | Premium pods [1] |",
    });
  });

  it("the row, when only the label and the figure were in it", () => {
    expect(left("| Nespresso | 38% [1] |", "row", "38%")).toEqual({ level: "row", text: "" });
    expect(left("| Nespresso | 38% | 41% |", "row", "38%", "41%")).toEqual({
      level: "row",
      text: "",
    });
  });

  it("the row, when the figure is in the label cell", () => {
    expect(left("| 2025 | Nespresso | yes |", "row", "2025")).toEqual({ level: "row", text: "" });
  });

  it("finds the cells of a row with or without edge pipes", () => {
    const r = "| a | b |";
    expect(rowCells(r).map((c) => r.slice(c.start, c.end))).toEqual(["a", "b"]);
    const bare = "a | b";
    expect(rowCells(bare).map((c) => bare.slice(c.start, c.end))).toEqual(["a", "b"]);
  });
});

describe("positions after a cut", () => {
  it("moves positions after the cut, and drops those inside it", () => {
    const ranges = [{ start: 10, end: 20 }];
    expect(remap(5, ranges)).toBe(5);
    expect(remap(25, ranges)).toBe(15);
    expect(remap(14, ranges)).toBeNull();
  });
});

describe("the filed line", () => {
  it("says what went in plain words", () => {
    expect(leftOutNote([{ level: "sentence", text: "x" }])).toBe(
      "I left out 1 sentence: its figure had no source. What went: “x”."
    );
    expect(
      leftOutNote([
        { level: "sentence", text: "x" },
        { level: "sentence", text: "y" },
        { level: "cell", text: "z" },
      ])
    ).toBe(
      "I left out 2 sentences and 1 table cell: their figures had no source. What went: “x”; “y”; “z”."
    );
    expect(leftOutNote([{ level: "clause", text: "a" }])).toBe(
      "I left out 1 phrase: its figure had no source. What went: “a”."
    );
    expect(leftOutNote([])).toBe("");
  });

  it("uses none of the words an analyst should not read", () => {
    const text = [
      leftOutNote([{ level: "row", text: "r" }]),
      replacedNote([{ from: "$2.5m", to: "$2.5m+" }]),
    ].join(" ");
    expect(text).not.toMatch(
      /\b(typed|facts?|support|checks?|dropped|traced|verified|tied|untraced|pipeline|tool)\b/i
    );
  });

  it("says a figure was replaced by the source's own", () => {
    expect(replacedNote([{ from: "$2.5m", to: "$2.5m+" }])).toBe(
      "I used the source's own figure, $2.5m+, in place of $2.5m."
    );
    expect(replacedNote([])).toBe("");
  });
});

describe("what did not go in is named, never dropped silently (23 Nov)", () => {
  it("names a table left out for no source by its header, not only a count of rows", () => {
    const header = "| Item | 2025 (PLN m) | 2026 (PLN m) |";
    expect(tableName(header)).toBe("Item · 2025 (PLN m) · 2026 (PLN m)");
    const table = tableName(header);
    const rows = [
      { level: "row" as const, text: "| Grant outlay | 120 | 140 |", table },
      { level: "row" as const, text: "| Admin cost | 4 | 5 |", table },
    ];
    expect(leftOutNote(rows)).toBe(
      "I left out 2 table rows: their figures had no source. What went: the table “Item · 2025 (PLN m) · 2026 (PLN m)”."
    );
    expect(leftOutNames([{ level: "sentence", text: "Payback is 6 years." }])).toBe(
      "What went: “Payback is 6 years”."
    );
  });
});

// 5 Dec walk (diag-walk2 §3b): the left-out line quoted "**…**" as Moe wrote it.
describe("the left-out line quotes what the analyst reads, not its Markdown", () => {
  it("emphasis, code and link marks are out; a mark a cut left alone goes too", () => {
    expect(
      leftOutNames([
        { level: "sentence", text: "**UK installations** reached 98,000 in 2025." },
        { level: "clause", text: "with `heat pumps` and [MCS data](https://mcs.example/data)" },
        { level: "clause", text: "a target of 600,000**" },
      ])
    ).toBe(
      "What went: “UK installations reached 98,000 in 2025”; “with heat pumps and MCS data”; “a target of 600,000”."
    );
  });

  it("underscores go around words only, never inside one", () => {
    expect(plainInline("_Europe_ grew; __net_sales__ fell; net_sales stays")).toBe(
      "Europe grew; net_sales fell; net_sales stays"
    );
  });

  it("text with no marks is quoted as before", () => {
    expect(leftOutNames([{ level: "sentence", text: "Payback is 6 years [2]." }])).toBe(
      "What went: “Payback is 6 years [2]”."
    );
  });
});
