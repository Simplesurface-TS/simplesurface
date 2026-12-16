import { describe, expect, it } from "vitest";
import type { CanvasBlock } from "@simplesurface/shared";
import {
  asShared,
  connectedSet,
  copyOfShared,
  isOwnBlock,
  linksWithin,
  sharedContent,
} from "../canvas-shared.js";

const T = "2026-10-29T00:00:00.000Z";
const block = (id: string, data: CanvasBlock["data"], extra: Partial<CanvasBlock> = {}) =>
  ({
    id,
    type: data.type,
    x: 10,
    y: 20,
    width: 300,
    height: 100,
    data,
    tags: [],
    locked: false,
    createdAt: T,
    updatedAt: T,
    ...extra,
  }) as CanvasBlock;

const table = block("t", { type: "table", columns: [], rows: [] });
const chart = block("c", {
  type: "chart",
  kind: "bar",
  series: [{ name: "a", values: [{ x: "a", y: 1 }] }],
  fromTable: { blockId: "t" },
});
const group = block(
  "g",
  { type: "group", label: "G", collapsed: false, childIds: [] },
  {
    x: 100,
    y: 200,
  }
);
const member = block("m", { type: "text", content: "<p>in</p>" }, { parentId: "g", x: 5, y: 6 });
const loose = block("x", { type: "text", content: "<p>alone</p>" });

describe("K4 shared-block rules", () => {
  it("whose a block is: author, else the Moe asker, else the canvas owner", () => {
    expect(isOwnBlock({ author: "u1" }, "u1")).toBe(true);
    expect(isOwnBlock({ author: "u2" }, "u1")).toBe(false);
    expect(isOwnBlock({ ask: { by: "u1" } }, "u1")).toBe(true);
    expect(isOwnBlock({ ask: { by: "u2" } }, "u1")).toBe(false);
    expect(isOwnBlock({}, "u1")).toBe(true);
  });

  it("the connected set: a chart takes its table, a group its members; nothing else", () => {
    const all = [table, chart, group, member, loose];
    expect(connectedSet(["c"], all)).toEqual(["c", "t"]);
    expect(connectedSet(["g"], all)).toEqual(["g", "m"]);
    expect(connectedSet(["x"], all)).toEqual(["x"]);
    expect(connectedSet(["nope"], all)).toEqual([]);
  });

  it("links travel only when both ends are shared", () => {
    const links = linksWithin(
      [
        { id: "e1", fromBlockId: "c", toBlockId: "t" },
        { id: "e2", fromBlockId: "x", toBlockId: "t" },
      ],
      new Set(["c", "t"])
    );
    expect([...links.keys()]).toEqual(["c"]);
    expect(links.get("c")!.map((l) => l.id)).toEqual(["e1"]);
  });

  it("a shared group member leaves its group at its place on the canvas", () => {
    const out = asShared(member, [group, member], "u1");
    expect(out.parentId).toBeUndefined();
    expect({ x: out.x, y: out.y }).toEqual({ x: 105, y: 206 });
    expect(out.author).toBe("u1");
  });

  it("content ignores place, size, lock and the cached summary", () => {
    const a = block("t", { type: "text", content: "<p>a</p>" });
    expect(sharedContent({ ...a, x: 900, width: 50, locked: true })).toBe(sharedContent(a));
    expect(
      sharedContent({
        ...a,
        data: { type: "text", content: "<p>a</p>", summary: { text: "s" } as never },
      })
    ).toBe(sharedContent(a));
    // Keys in another order (as jsonb gives them back) are the same block.
    const reordered = Object.fromEntries(Object.entries(a).reverse()) as unknown as CanvasBlock;
    expect(sharedContent({ ...reordered, data: { content: "<p>a</p>", type: "text" } })).toBe(
      sharedContent(a)
    );
    expect(sharedContent({ ...a, data: { type: "text", content: "<p>b</p>" } })).not.toBe(
      sharedContent(a)
    );
  });

  it("a copy is a plain block of mine: new id, my name, no ask or note link", () => {
    const src = block(
      "t",
      { type: "text", content: "<p>a</p>" },
      {
        author: "u2",
        ask: { by: "u2" },
        noteOn: "z",
      }
    );
    const copy = copyOfShared(src, "u1", "new", { x: 1, y: 2 }, T);
    expect(copy).toMatchObject({ id: "new", author: "u1", x: 1, y: 2 });
    expect(copy.ask).toBeUndefined();
    expect(copy.noteOn).toBeUndefined();
  });
});
