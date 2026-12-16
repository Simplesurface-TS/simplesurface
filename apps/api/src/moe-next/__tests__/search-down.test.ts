import { describe, expect, it } from "vitest";
import { SEARCH_DOWN_LINE, withSearchDownLine } from "../search-down.js";

describe("search down line", () => {
  it("adds one plain line under the answer when Exa is down", () => {
    expect(withSearchDownLine("The market was about $4 billion.", true)).toBe(
      `The market was about $4 billion.\n\n${SEARCH_DOWN_LINE}`
    );
  });

  it("leaves an answer alone when search ran, and does not repeat the line", () => {
    expect(withSearchDownLine("Fine.", false)).toBe("Fine.");
    expect(withSearchDownLine(SEARCH_DOWN_LINE, true)).toBe(SEARCH_DOWN_LINE);
  });
});
