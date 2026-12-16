import { describe, expect, it } from "vitest";

import { buildDefaultCanvasBlockData, defaultCanvasBlockSize } from "../canvas-block-defaults";

describe("canvas block defaults", () => {
  it("creates a useful starter table with title, columns, and rows", () => {
    const data = buildDefaultCanvasBlockData("table", "Table 1");

    expect(data.type).toBe("table");
    if (data.type !== "table") throw new Error("expected table defaults");
    expect(data).toMatchObject({
      type: "table",
      title: "Table 1",
      columns: [
        { id: "c1", name: "Column 1", type: "text" },
        { id: "c2", name: "Column 2", type: "text" },
        { id: "c3", name: "Column 3", type: "text" },
      ],
    });
    expect(data.rows).toHaveLength(2);
    expect(data.rows[0]!.cells).toEqual({ c1: "", c2: "", c3: "" });
  });

  it("creates a code block default that is empty but code-shaped", () => {
    expect(buildDefaultCanvasBlockData("code", "Code 1")).toEqual({
      type: "code",
      content: "",
      language: "plaintext",
      title: "Code 1",
    });
  });

  it("uses the aligned manual/Moe fallback sizes", () => {
    expect(defaultCanvasBlockSize("text")).toEqual({ width: 480, height: 240 });
    expect(defaultCanvasBlockSize("table")).toEqual({ width: 640, height: 280 });
    expect(defaultCanvasBlockSize("note")).toEqual({ width: 320, height: 160 });
    expect(defaultCanvasBlockSize("code")).toEqual({ width: 560, height: 320 });
  });
});
