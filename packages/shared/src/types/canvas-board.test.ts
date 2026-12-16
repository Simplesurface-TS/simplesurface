import { describe, expect, it } from "vitest";
import type { CanvasBlock } from "./canvas.js";
import {
  CANVAS_BLOCK_TYPES,
  DRAWN_BLOCK_TYPES,
  MOE_BLOCK_TYPES,
  SAVED_BLOCK_TYPES,
  isGhostBlockType,
} from "./canvas.js";
import {
  asAnalystCopy,
  blockFirstLine,
  blockHash,
  blockMadeByMoe,
  blockText,
  blockTitle,
  placeNear,
  rectsOverlap,
  type Rect,
} from "./canvas-board.js";
import { saveCanvasSchema } from "../validation/canvas.js";

const note = (over: Partial<CanvasBlock> = {}, data: Record<string, unknown> = {}): CanvasBlock =>
  ({
    id: "n1",
    type: "note",
    x: 100,
    y: 100,
    width: 320,
    height: 160,
    data: {
      type: "note",
      content: "Supply chain is the biggest risk.\nSecond line.",
      category: "insight",
      collapsed: false,
      title: "Q3 risks",
      ...data,
    },
    tags: [],
    locked: false,
    createdAt: "2026-10-28T00:00:00.000Z",
    updatedAt: "2026-10-28T00:00:00.000Z",
    ...over,
  }) as CanvasBlock;

describe("the one list of block types", () => {
  it("drives the server's validation: exactly the saved types are accepted", () => {
    const enumOptions = saveCanvasSchema.shape.blocks.element.shape.type.options;
    expect([...enumOptions].sort()).toEqual([...SAVED_BLOCK_TYPES].sort());
    expect(enumOptions).not.toContain("file");
  });

  it("keeps retired types legal on save but undrawn (ghosts)", () => {
    for (const t of ["researchPrompt", "skillRefusal"] as const) {
      expect(SAVED_BLOCK_TYPES).toContain(t);
      expect(isGhostBlockType(t)).toBe(true);
    }
    expect(isGhostBlockType("noSuchType")).toBe(true);
    expect(isGhostBlockType("text")).toBe(false);
  });

  it("gives Moe text, tables and notes, each of them drawn", () => {
    expect(MOE_BLOCK_TYPES).toEqual(["text", "table", "note", "chart"]);
    for (const t of MOE_BLOCK_TYPES) expect(DRAWN_BLOCK_TYPES).toContain(t);
    expect(Object.keys(CANVAS_BLOCK_TYPES)).toContain("chart");
  });
});

describe("who made a block", () => {
  it("is Moe when the block carries a chat, the analyst otherwise", () => {
    expect(blockMadeByMoe(note({}, { sessionId: "run-1" }))).toBe(true);
    expect(blockMadeByMoe(note())).toBe(false);
    expect(blockMadeByMoe(note({}, { sessionId: "" }))).toBe(false);
  });
});

describe("title and first line", () => {
  it("reads the title and the first content line, cut", () => {
    const b = note();
    expect(blockTitle(b)).toBe("Q3 risks");
    expect(blockFirstLine(b)).toBe("Supply chain is the biggest risk.");
    expect(blockFirstLine(b, 10)).toBe("Supply ch…");
  });
});

describe("what a block says, for the board Moe reads", () => {
  it("is the whole note, its lines joined, without the title, up to the cap", () => {
    expect(blockText(note(), 600)).toBe("Supply chain is the biggest risk. / Second line.");
  });

  it("gives a long one-line note past the first line's 100 characters (the colleague's note Moe could not shorten)", () => {
    const words =
      "Quick commerce in India faces thin margins, high dark-store rents, rising rider costs and heavy discounting " +
      "by well-funded rivals, while regulators look harder at predatory pricing and at the hit to local kiranas.";
    const b = note({}, { content: words, title: "Quick commerce risks" });
    expect(blockFirstLine(b).endsWith("…")).toBe(true);
    expect(blockText(b, 600)).toBe(words);
  });

  it("is cut at the cap with an ellipsis", () => {
    const b = note({}, { content: "x".repeat(700) });
    const text = blockText(b, 600);
    expect(text).toHaveLength(600);
    expect(text.endsWith("…")).toBe(true);
  });
});

describe("blockHash", () => {
  it("is stable for the same block, whatever the key order", () => {
    const a = note();
    const b = { ...note(), data: { ...(note().data as object) } } as CanvasBlock;
    expect(blockHash(a)).toBe(blockHash(b));
  });

  it("changes when the content, title or place changes", () => {
    const base = blockHash(note());
    expect(blockHash(note({}, { content: "Changed." }))).not.toBe(base);
    expect(blockHash(note({}, { title: "Other" }))).not.toBe(base);
    expect(blockHash(note({ x: 400 }))).not.toBe(base);
  });

  it("ignores the background summary and the edit time", () => {
    const base = blockHash(note());
    expect(blockHash(note({ updatedAt: "2027-01-01T00:00:00.000Z" }))).toBe(base);
    expect(
      blockHash(
        note(
          {},
          {
            summary: {
              text: "s",
              model: "m",
              promptVersion: "1",
              sourceHash: "h",
              generatedAt: "now",
            },
          }
        )
      )
    ).toBe(base);
  });
});

describe("placeNear", () => {
  const size = { width: 320, height: 160 };

  it("goes right of the block it relates to when that side is free", () => {
    const anchor: Rect = { x: 100, y: 100, width: 300, height: 200 };
    expect(placeNear(size, [anchor], anchor)).toEqual({ x: 432, y: 100 });
  });

  it("goes below when the right side is taken", () => {
    const anchor: Rect = { x: 100, y: 100, width: 300, height: 200 };
    const blocker: Rect = { x: 432, y: 0, width: 400, height: 300 };
    const p = placeNear(size, [anchor, blocker], anchor);
    expect(p).toEqual({ x: 100, y: 332 });
  });

  it("never overlaps any block, on many crowded boards", () => {
    // A seeded pseudo-random board: dense clusters, the anchor anywhere among them.
    let seed = 7;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let board = 0; board < 300; board++) {
      const blocks: Rect[] = [];
      const n = 1 + Math.floor(rand() * 40);
      for (let i = 0; i < n; i++)
        blocks.push({
          x: Math.floor(rand() * 1600),
          y: Math.floor(rand() * 1200),
          width: 120 + Math.floor(rand() * 500),
          height: 80 + Math.floor(rand() * 400),
        });
      const anchor = rand() < 0.2 ? null : blocks[Math.floor(rand() * blocks.length)]!;
      const s = { width: 160 + Math.floor(rand() * 500), height: 100 + Math.floor(rand() * 400) };
      const p = placeNear(s, blocks, anchor);
      const placed = { ...p, ...s };
      for (const b of blocks) expect(rectsOverlap(placed, b)).toBe(false);
    }
  });

  it("lands on an empty board at a fixed spot", () => {
    expect(placeNear(size, [], null)).toEqual({ x: 200, y: 200 });
  });
});

describe("asAnalystCopy", () => {
  it("a copy of Moe's draft is no draft (C3)", () => {
    const draft = { ...note({}, { sessionId: "run-1" }), ask: { by: "user-7", draft: true } };
    const copy = asAnalystCopy(draft);
    expect(copy.ask).toBeUndefined();
    expect(blockMadeByMoe(copy)).toBe(false);
    expect(draft.ask).toEqual({ by: "user-7", draft: true });
  });
  it("makes the analyst's copy of a Moe block the analyst's", () => {
    const copy = asAnalystCopy(note({}, { sessionId: "run-1", sourceMessageSequenceNum: 2 }));
    expect(blockMadeByMoe(copy)).toBe(false);
    expect(
      (copy.data as { sourceMessageSequenceNum?: number }).sourceMessageSequenceNum
    ).toBeUndefined();
    const own = note();
    expect(asAnalystCopy(own)).toBe(own);
  });
});
