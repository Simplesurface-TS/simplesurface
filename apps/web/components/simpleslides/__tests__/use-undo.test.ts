import { describe, expect, it } from "vitest";
import { undoTarget } from "../use-undo";

const rows = (current: number, ns: number[]) => ns.map((n) => ({ n, current: n === current }));

describe("undoTarget (3.5.13)", () => {
  it("is the newest version below the deck's now", () => {
    expect(undoTarget(rows(7, [7, 6, 3]), null)).toBe(6);
  });
  it("after an undo the deck is still at, goes below where that undo went", () => {
    expect(undoTarget(rows(8, [8, 7, 6, 3]), { at: 8, to: 6 })).toBe(3);
  });
  it("after any other change, starts again from the deck's now", () => {
    expect(undoTarget(rows(9, [9, 8, 7, 6]), { at: 8, to: 6 })).toBe(8);
  });
  it("none below: nothing to undo", () => {
    expect(undoTarget(rows(1, [1]), null)).toBeNull();
    expect(undoTarget([], null)).toBeNull();
  });
});
