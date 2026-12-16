// Which outline a report run writes (report-store.ts outlineOfReport): the one frozen on the report
// row when it was started from a draft (migration 0114), else its outline file.
import { describe, expect, it } from "vitest";
import { outlineOfReport } from "../report-store.js";

describe("outlineOfReport", () => {
  it("reads a draft's outline from the report row, not a file", () => {
    const outline = {
      id: "vietnam-electronics-3f9a2c1b",
      title: "Vietnam electronics",
      brief: "b",
      sections: [{ id: "economy", title: "Economy", covers: "a; b", must_include: ["GDP"] }],
    };
    const o = outlineOfReport({ outlineId: outline.id, outline });
    expect(o.sections.map((s) => s.id)).toEqual(["economy"]);
    expect(o.sections[0]!.tables_wanted).toEqual([]);
  });

  it("loads an outline file when the row has none", () => {
    expect(outlineOfReport({ outlineId: "test-3", outline: null }).id).toBe("test-3");
  });

  it("refuses a stored outline that is not valid", () => {
    expect(() => outlineOfReport({ outlineId: "x", outline: { id: "x" } })).toThrow(
      /is not a valid report outline/
    );
  });
});
