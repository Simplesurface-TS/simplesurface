/**
 * The map's tidy layout: every registry node is placed once, stages left to right as one column each, registry (flow)
 * order top to bottom inside a stage, tiles as tall as `heightOf` says and never overlapping, and the whole map as wide
 * as six 156 px columns.
 */

import { describe, expect, it } from "vitest";
import { MOE_NODES, MOE_STAGES } from "@simplesurface/shared";

import {
  DEFAULT_LAYOUT,
  edgeSides,
  layoutMap,
  sourceHandleId,
  stageGroupId,
  targetHandleId,
  type LayoutRegistry,
} from "../map-layout";

const REGISTRY: LayoutRegistry = { stages: MOE_STAGES, nodes: MOE_NODES };

type Rect = { x: number; y: number; width: number; height: number };
const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const abs = (n: { absX: number; absY: number; width: number; height: number }): Rect => ({
  x: n.absX,
  y: n.absY,
  width: n.width,
  height: n.height,
});

describe("layoutMap", () => {
  const layout = layoutMap(REGISTRY);

  it("places every node of the registry exactly once, in the column of its stage", () => {
    expect(layout.nodes.map((n) => n.id).sort()).toEqual(MOE_NODES.map((n) => n.id).sort());
    for (const n of layout.nodes) {
      const stage = MOE_NODES.find((m) => m.id === n.id)!.stage;
      expect(n.groupId).toBe(stageGroupId(stage));
      expect(n.absX).toBe(layout.groups.find((g) => g.stage === stage)!.x);
    }
  });

  it("makes six columns, left to right, titled by stage", () => {
    expect(layout.groups.map((g) => g.title)).toEqual([
      "1 · The ask",
      "2 · Research",
      "3 · Answer checks",
      "4 · Filing into the simpledoc",
      "5 · Files",
      "6 · Screen and money",
    ]);
    const xs = layout.groups.map((g) => g.x);
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
  });

  it("stacks a stage's nodes in registry order, top to bottom, none overlapping", () => {
    for (const g of layout.groups) {
      const ids = MOE_NODES.filter((n) => n.stage === g.stage).map((n) => n.id);
      const ys = ids.map((id) => layout.nodes.find((n) => n.id === id)!.absY);
      expect(ys).toEqual([...ys].sort((a, b) => a - b));
    }
    for (let i = 0; i < layout.nodes.length; i++)
      for (let j = i + 1; j < layout.nodes.length; j++)
        expect(overlaps(abs(layout.nodes[i]!), abs(layout.nodes[j]!))).toBe(false);
  });

  it("leaves room above the first tile for the Guides' stage labels", () => {
    expect(Math.min(...layout.nodes.map((n) => n.absY))).toBe(DEFAULT_LAYOUT.top);
  });

  it("makes each tile as tall as heightOf says, and the map as tall as its tallest column", () => {
    const tall = layoutMap(REGISTRY, {}, (id) => (id === "turn.research" ? 120 : 60));
    const research = tall.nodes.find((n) => n.id === "turn.research")!;
    expect(research.height).toBe(120);
    const bottom = Math.max(...tall.nodes.map((n) => n.absY + n.height));
    expect(tall.height).toBe(bottom);
  });

  it("is six 156 px columns wide with 16 px between them", () => {
    expect(layout.width).toBe(6 * 156 + 5 * 16);
    expect(DEFAULT_LAYOUT.tileW).toBe(156);
  });

  it("is deterministic and honours its options", () => {
    expect(layoutMap(REGISTRY)).toEqual(layout);
    const narrow = layoutMap(REGISTRY, { tileW: 100 });
    expect(narrow.width).toBeLessThan(layout.width);
  });
});

describe("edgeSides", () => {
  const a = { absX: 100, absY: 100, width: 140 };
  it("goes right to left across columns, forward", () => {
    expect(edgeSides(a, { absX: 300, absY: 40, width: 140 })).toEqual({
      source: "r",
      target: "l",
    });
  });
  it("leaves by the left when the target is back up the pipeline", () => {
    expect(edgeSides(a, { absX: -100, absY: 100, width: 140 })).toEqual({
      source: "l",
      target: "r",
    });
  });
  it("goes down or up inside one column", () => {
    expect(edgeSides(a, { absX: 100, absY: 200, width: 140 })).toEqual({
      source: "b",
      target: "t",
    });
    expect(edgeSides(a, { absX: 100, absY: 10, width: 140 })).toEqual({
      source: "t",
      target: "b",
    });
  });
  it("names handles by kind and side", () => {
    expect(sourceHandleId("r")).toBe("s-r");
    expect(targetHandleId("l")).toBe("t-l");
  });
});
