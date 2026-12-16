/**
 * T12 (error analysis 28 Nov; E49, E67, F6, F26, C6): "Placed on the canvas: a table" when the analyst asked only for
 * a table, or for a table in the simpledoc, and never mentioned the canvas. #1160 made it go away on one walk; it came
 * back after #1161-#1170 and is on live, because nothing in code held it: the canvas skill told Moe to place "a table
 * they'd want to keep" on its own. These drive the turn's real canvas tools (the chat's board, as the orchestrator
 * builds it): a block is placed only when the analyst asked for the canvas or is working on it. No database.
 */
import { describe, expect, it, vi } from "vitest";
import type { ToolExecutionContext } from "@simplesurface/registry";

vi.mock("../../../db/moe-spawn-artifacts.js", () => ({
  insertSpawnArtifact: vi.fn(async () => undefined),
  listSpawnArtifactsByRun: vi.fn(async () => []),
}));

import type { CanvasBlock } from "@simplesurface/shared";
import { createCanvasTools, type BoardInput } from "../canvas-placement.js";
import type { CanvasPlacement } from "../../../moe-next/canvas.js";

const silent = { info: () => {}, warn: () => {}, error: () => {} };

function context(sent: Record<string, unknown>[]): ToolExecutionContext {
  return {
    logger: silent,
    userId: "user-1",
    workspaceId: "ws-1",
    sessionId: "run-1",
    requestId: "req-1",
    state: {},
    services: {
      send: (e: Record<string, unknown>) => sent.push(e),
      getAssistantSequenceNum: () => 4,
    },
  } as ToolExecutionContext;
}

const note: CanvasPlacement = {
  kind: "note",
  title: "Curation",
  content: { text: "Three curation options, side by side." },
  sources: {},
};
const table: CanvasPlacement = {
  kind: "table",
  title: "Curation options",
  content: {
    columns: [
      { id: "opt", name: "Option" },
      { id: "cost", name: "Cost" },
    ],
    rows: [
      { cells: { opt: "In-house", cost: "high" } },
      { cells: { opt: "Partner", cost: "low" } },
    ],
  },
  sources: {},
};

const pricing = {
  id: "a1",
  type: "note",
  x: 100,
  y: 100,
  width: 320,
  height: 160,
  data: {
    type: "note",
    content: "First line",
    category: "todo",
    collapsed: false,
    title: "Pricing risks",
  },
  tags: [],
  locked: false,
  createdAt: "2026-10-28T00:00:00.000Z",
  updatedAt: "2026-10-28T00:00:00.000Z",
} as unknown as CanvasBlock;

/** The turn's canvas tools with the chat's board, as orchestrator.ts builds them. */
function place(over: Partial<BoardInput>, p: CanvasPlacement = table) {
  const sent: Record<string, unknown>[] = [];
  const tools = createCanvasTools(context(sent), {
    board: {
      blocks: [pricing],
      reread: async () => [pricing],
      selected: [],
      message: "",
      lastAnswer: "",
      connected: () => false,
      ...over,
    },
  });
  return tools.place(p).then((res) => ({ res, sent }));
}

describe("T12: nothing goes on the canvas unless the analyst asked for it", () => {
  it.each([
    "Make a curation table of the three options.",
    "Add this table to the simpledoc.",
    "Put that in the simpledoc as a table.",
    "Compare the three options in a table.",
  ])("refuses a placement for %j, and nothing is written", async (message) => {
    const { res, sent } = await place({ message });
    expect(res.ok).toBe(false);
    expect((res as { message: string }).message).toMatch(
      /^Nothing was placed: the analyst did not ask for the canvas/
    );
    expect(sent).toEqual([]);
  });

  it("a short yes to anything but an offer of the canvas places nothing", async () => {
    const { res } = await place({
      message: "yes",
      lastAnswer: "Shall I add this table to the simpledoc?",
    });
    expect(res.ok).toBe(false);
  });

  it.each<[string, Partial<BoardInput>, CanvasPlacement]>([
    ["names the canvas", { message: "Put a table of the three options on the canvas." }, table],
    ["names the board", { message: "Add a note to my board about curation." }, note],
    ["selects blocks", { message: "Compare these.", selected: ["a1"] }, table],
    [
      "asks from the canvas",
      { message: "Compare these.", ask: { blockIds: ["a1"], askedBy: "user-1" } },
      table,
    ],
    ["names a block by its title", { message: "Put the costs beside Pricing risks." }, table],
    [
      "says yes to Moe's offer of the canvas",
      { message: "yes please", lastAnswer: "Want me to put this table on the canvas?" },
      table,
    ],
  ])("places when the analyst %s", async (_why, over, p) => {
    const { res, sent } = await place(over, p);
    expect(res).toMatchObject({ ok: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: "canvas:block-spawned" });
  });
});
