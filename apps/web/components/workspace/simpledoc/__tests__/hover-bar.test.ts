import { describe, expect, it } from "vitest";
import { hoverBarTop } from "../hover-bar";

describe("simpledoc mark hover bar", () => {
  it("does not sit on the line above the mark", () => {
    // A mark 80px down, 22px tall: the old offset (26px up) landed on the previous line.
    expect(hoverBarTop(80, 22)).toBe(102);
    expect(hoverBarTop(80, 22)).toBeGreaterThan(80);
  });

  it("stays on the first line when the mark is at the top", () => {
    expect(hoverBarTop(0, 22)).toBe(0);
  });
});
