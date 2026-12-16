import { describe, expect, it } from "vitest";
import { cardMode, FULL_CARD_MAX, fromCount, heldWhy, materialLine } from "../outline-words";

describe("the outline card's words (S6)", () => {
  it("up to 12 slides the full card; from 13 the summary card and the storyline beside the chat (3.5.16)", () => {
    expect(FULL_CARD_MAX).toBe(12);
    for (const n of [2, 8, 12]) expect(cardMode(n)).toBe("full");
    for (const n of [13, 20, 40]) expect(cardMode(n)).toBe("summary");
  });

  it("what stands behind a row: its key figure, its counts, in the analyst's words; nothing before research", () => {
    expect(materialLine({})).toBeNull();
    expect(materialLine({ material: { figures: 1, tables: 0, series: 0 } })).toEqual({
      key: null,
      rest: ["1 figure"],
    });
    expect(
      materialLine({
        material: {
          figures: 6,
          tables: 2,
          series: 2,
          key: { written: "80–85%", unit: "%", period: null },
        },
      })
    ).toEqual({
      key: { figure: "80–85%", period: null },
      rest: ["6 figures", "2 tables to chart"],
    });
    expect(materialLine({ material: { figures: 0, tables: 1, series: 0 } })).toEqual({
      key: null,
      rest: ["a table"],
    });
    expect(materialLine({ material: { figures: 0, tables: 0, series: 1 } })).toEqual({
      key: null,
      rest: ["a table to chart"],
    });
    expect(materialLine({ material: { figures: 0, tables: 0, series: 0 } })).toEqual({
      key: null,
      rest: ["no figures yet"],
    });
  });

  it("pass 2: the software's words are gone from the card (16 Nov: 'magnitude', 'structure', 'a series', 'words only')", () => {
    const line = (r: Parameters<typeof materialLine>[0]) => JSON.stringify(materialLine(r));
    for (const message of [
      "magnitude",
      "structure",
      "part_to_whole",
      "change",
      "ranking",
    ] as const) {
      const row = { material: { figures: 3, tables: 1, series: 1 }, message };
      expect(line(row)).not.toMatch(/magnitude|structure|share|trend|ranking|series|words only/);
    }
  });

  it("counts the places a row draws on, and points at the rows Make slides waits for", () => {
    expect(fromCount({ answers: [1, 2], parts: ["Pricing"], files: ["a.pdf"] })).toBe(4);
    expect(fromCount({})).toBe(0);
    expect(heldWhy([{}, {}])).toBeNull();
    expect(heldWhy([{ flag: "x" }])).toBe("waits for slide 2");
    expect(heldWhy([{}, { flag: "x" }, {}, { flag: "y" }, { flag: "z" }])).toBe(
      "waits for slides 3, 5 and 6"
    );
  });
});
