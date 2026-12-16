import { describe, expect, it } from "vitest";
import {
  addedPages,
  deckSplit,
  LONG_DECK_FROM,
  sectionsOf,
  splitLine,
  splitPages,
  STORYLINE_FROM,
} from "./deck-split.js";

/** `n` rows in sections of `per` rows each ("S1", "S2", …). */
const rows = (n: number, per: number) =>
  Array.from({ length: n }, (_, i) => ({ section: `S${Math.floor(i / per) + 1}` }));

describe("3.5.16: a long deck's split under the ceiling", () => {
  it("40 with the cover, 5 section openers and a summary: 33 content rows in five sections", () => {
    const s = deckSplit(rows(33, 7), 40);
    expect(s).toMatchObject({ total: 40, content: 33, openers: 5, summary: true });
    expect(s.sections.map((x) => [x.name, x.first, x.rows])).toEqual([
      ["S1", 0, 7],
      ["S2", 7, 7],
      ["S3", 14, 7],
      ["S4", 21, 7],
      ["S5", 28, 5],
    ]);
    expect(splitLine(s)).toBe("40 with the cover, 5 section openers and a summary");
  });

  it("an opener never displaces a content slide asked for: 39 rows are 40 with the cover, nothing added", () => {
    const s = deckSplit(rows(39, 8), 40);
    expect(s).toMatchObject({ total: 40, content: 39, openers: 0, summary: false });
    expect(splitLine(s)).toBe("40 with the cover");
  });

  it("past the ceiling the rows are cut to 39 first, as everywhere; extras only in the room left", () => {
    expect(deckSplit(rows(45, 9), 40)).toMatchObject({ total: 40, content: 39, openers: 0 });
  });

  it("room for the summary but not every opener: the summary alone (openers are all or none)", () => {
    const s = deckSplit(rows(36, 8), 40);
    expect(s).toMatchObject({ total: 38, content: 36, openers: 0, summary: true });
    expect(splitLine(s)).toBe("38 with the cover and a summary");
  });

  it("no sections, or one: rows plus the cover, as before", () => {
    expect(
      deckSplit(
        Array.from({ length: 20 }, () => ({})),
        40
      )
    ).toMatchObject({
      total: 21,
      openers: 0,
      summary: false,
    });
    expect(deckSplit(rows(20, 20), 40).total).toBe(21);
    expect(splitLine(deckSplit([{}, {}], 40))).toBe("3 with the cover");
  });

  it("sections are runs of consecutive rows; unnamed rows join the section around them", () => {
    expect(
      sectionsOf([{}, { section: "A" }, {}, { section: " B " }, { section: "B" }]).map((s) => [
        s.name,
        s.first,
        s.rows,
      ])
    ).toEqual([
      ["A", 0, 3],
      ["B", 3, 2],
    ]);
    // A name that comes back later is a new section (the rows were reordered apart).
    expect(sectionsOf([{ section: "A" }, { section: "B" }, { section: "A" }])).toHaveLength(3);
  });

  it("the pages: each opener before its rows, the summary last", () => {
    const p = splitPages(deckSplit(rows(20, 10), 40));
    expect(p.rows).toEqual([
      3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23,
    ]);
    expect(p.sections).toEqual([
      { name: "S1", opener: 2, from: 3, to: 12, first: 0 },
      { name: "S2", opener: 13, from: 14, to: 23, first: 10 },
    ]);
    expect(p.summary).toBe(24);
  });

  it("walk 5 Dec: openers and a summary only from 20 slides as agreed; a shorter deck in sections is its rows and the cover", () => {
    expect(LONG_DECK_FROM).toBe(20);
    // The walk's Board paper: 10 slides asked, nine rows in four sections. It stays 10 (it came out 15 or 16).
    const walk = deckSplit(
      ["Ask", "Ask", "Market", "Market", "Options", "Options", "Decide", "Decide", "Decide"].map(
        (section) => ({ section })
      ),
      40
    );
    expect(walk).toMatchObject({ total: 10, content: 9, openers: 0, summary: false });
    expect(walk.sections).toHaveLength(4);
    expect(splitLine(walk)).toBe("10 with the cover");
    // 18 rows (19 slides): none. 19 rows (20 slides): every opener and the summary.
    expect(deckSplit(rows(18, 5), 40)).toMatchObject({ total: 19, openers: 0, summary: false });
    expect(deckSplit(rows(19, 5), 40)).toMatchObject({ total: 25, openers: 4, summary: true });
    // 21 rows in four sections (22 slides as agreed): the openers and the summary are added, and counted.
    expect(splitLine(deckSplit(rows(21, 6), 40))).toBe(
      "27 with the cover, 4 section openers and a summary"
    );
  });

  it("CTO 5 Dec: sections the analyst asked for get their openers and summary at any length", () => {
    expect(deckSplit(rows(9, 3), 40, true)).toMatchObject({
      total: 14,
      content: 9,
      openers: 3,
      summary: true,
    });
    expect(splitLine(deckSplit(rows(9, 3), 40, true))).toBe(
      "14 with the cover, 3 section openers and a summary"
    );
    // Asked or not, an outline in one section has nothing to open, and the ceiling still holds.
    expect(deckSplit(rows(9, 9), 40, true)).toMatchObject({
      total: 10,
      openers: 0,
      summary: false,
    });
    expect(deckSplit(rows(39, 8), 40, true)).toMatchObject({
      total: 40,
      openers: 0,
      summary: false,
    });
    expect(addedPages(rows(9, 3), 40, true)).toMatchObject({
      total: 14,
      pages: [2, 6, 10, 14],
    });
  });

  it("walk 5 Dec: what Moe is told about the card: the count with the pages added, what they are, where, and each row's page", () => {
    expect(addedPages(rows(9, 3), 40)).toBeNull();
    expect(addedPages(rows(20, 10), undefined)).toBeNull();
    expect(addedPages(rows(20, 20), 40)).toBeNull();
    const a = addedPages(rows(20, 10), 40)!;
    expect(a).toMatchObject({
      total: 24,
      what: "2 section openers and a summary",
      pages: [2, 13, 24],
    });
    expect(a.rows[0]).toBe(3);
    expect(a.rows[10]).toBe(14);
    expect(addedPages(rows(36, 8), 40)).toMatchObject({
      total: 38,
      what: "a summary",
      pages: [38],
    });
  });

  it("the storyline opens from 13 slides", () => {
    expect(STORYLINE_FROM).toBe(13);
  });
});
