/**
 * C2 — the screen draws exactly the block types the shared list says it draws: one renderer per type, none extra.
 * (The `satisfies` in canvas-node-types.ts holds this at compile time; this pins it at run time too.)
 */
import { describe, expect, it } from "vitest";
import { BLOCK_NODE_TYPES, CANVAS_BLOCK_TYPES, isGhostBlockType } from "@simplesurface/shared";
import { BLOCK_NODE_COMPONENTS } from "../canvas-node-types";

describe("canvas renderers", () => {
  it("register one renderer per drawn block type in the shared list", () => {
    expect(Object.keys(BLOCK_NODE_COMPONENTS).sort()).toEqual([...BLOCK_NODE_TYPES].sort());
  });

  it("leave the retired types undrawn, so the canvas drops them on load", () => {
    const undrawn = Object.keys(CANVAS_BLOCK_TYPES).filter(isGhostBlockType).sort();
    expect(undrawn).toEqual(["file", "researchPrompt", "skillRefusal"]);
  });
});
