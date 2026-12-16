import { describe, expect, it } from "vitest";
import { CANVAS_BLOCK_TYPES } from "../types/canvas.js";
import { cannotContradictions, PARITY_CANNOT, PARITY_ROWS } from "./parity.js";
import { QUICKWIN_ENTRIES } from "./quickwins/index.js";

describe("the parity table (H3)", () => {
  it("has a row for every canvas block type: a new type without one fails", () => {
    const typed = new Set(
      PARITY_ROWS.filter((r) => r.surface === "canvas.block" && r.blockType).map((r) => r.blockType)
    );
    const missing = Object.keys(CANVAS_BLOCK_TYPES).filter((t) => !typed.has(t));
    expect(missing).toEqual([]);
  });

  it("gives each row a unique id", () => {
    const ids = PARITY_ROWS.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("points every shared line at a row Moe cannot do", () => {
    for (const r of PARITY_ROWS.filter((x) => x.sameAs)) {
      const target = PARITY_ROWS.find((x) => x.id === r.sameAs);
      expect(target?.moe, r.id).toBe("cannot");
    }
  });

  it("has one prompt:agent.CANNOT entry per row Moe cannot do, plus the plain not-yet line", () => {
    const entries = Object.keys(QUICKWIN_ENTRIES["prompt:agent.CANNOT"] ?? {}).sort();
    expect(entries).toEqual([...PARITY_CANNOT.map((r) => r.id), "not_yet"].sort());
  });

  it("C4d: changing a deck made here is make_file's; only an XLSX is a can't", () => {
    const row = (id: string) => PARITY_ROWS.find((r) => r.id === id);
    expect(row("edit_pptx")?.moe).toEqual({ tool: "make_file" });
    expect(row("edit_xlsx")?.moe).toBe("cannot");
    expect(row("edit_xlsx_pptx")).toBeUndefined();
  });

  it("C4d: a can't line naming what a tool does is a contradiction, by the row's own words", () => {
    expect(cannotContradictions({ edit_xlsx: "You can't change an XLSX file." })).toEqual([]);
    expect(
      cannotContradictions({ edit_xlsx: "You can't edit an XLSX, or a PPTX beyond one slide." })
    ).toEqual([
      { entry: "edit_xlsx", row: "edit_pptx", word: "PPTX" },
      { entry: "edit_xlsx", row: "edit_pptx", word: "slide" },
    ]);
    // Whole words, plurals and any case; a word inside another is not one.
    expect(cannotContradictions({ x: "No SLIDES here" })).toHaveLength(1);
    expect(cannotContradictions({ x: "a slideshow" })).toEqual([]);
  });
});
