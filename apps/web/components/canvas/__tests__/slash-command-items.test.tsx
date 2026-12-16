import { describe, expect, it } from "vitest";
import { COMMAND_COPY } from "@simplesurface/shared";
import { nearestTableTitle, itemsFor } from "../slash-command";

describe("canvas text-block '/' items", () => {
  it("come from the shared list, and Chart this table waits for a table", () => {
    const labels = (have: Parameters<typeof itemsFor>[0]) =>
      itemsFor(have, () => {}).map((i) => i.label);
    expect(labels({})).toEqual(
      ["picture", "web", "insert_table", "summarize", "expand"].map((id) => COMMAND_COPY[id]!.label)
    );
    expect(labels({ table_block: true })).toContain("Chart this table");
  });

  it("names the table nearest the block", () => {
    const blocks = [
      { type: "table", x: 900, y: 0, data: { title: "Far" } },
      { type: "table", x: 40, y: 20, data: { title: "Near" } },
      { type: "text", x: 0, y: 0 },
    ];
    expect(nearestTableTitle(blocks, { x: 0, y: 0 })).toBe("Near");
    expect(nearestTableTitle([{ type: "text", x: 0, y: 0 }], { x: 0, y: 0 })).toBeNull();
  });
});
