/**
 * Moe's canvas tool, shell side: a placement from the engine becomes a canvas block through the canvas tool
 * (`spawn_canvas_block`), with table citations pointing at real workspace sources. The route test drives it through
 * the orchestrator with a scripted turn: the block event reaches the stream, and the durable record the
 * canvas-artifacts drain replays carries the same block.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ToolExecutionContext } from "@simplesurface/registry";

const persisted: Record<string, unknown>[] = [];
vi.mock("../../../db/moe-spawn-artifacts.js", () => ({
  insertSpawnArtifact: vi.fn(async (_tx: unknown, row: Record<string, unknown>) => {
    persisted.push(row);
  }),
  listSpawnArtifactsByRun: vi.fn(async () => []),
}));

import { blockHash, type CanvasBlock } from "@simplesurface/shared";
import {
  createCanvasPlacer,
  createCanvasTools,
  type BoardInput,
  type MintSource,
} from "../canvas-placement.js";
import type { CanvasChange, CanvasPlacement } from "../../../moe-next/canvas.js";
import {
  collectSse,
  createHarness,
  newSessionId,
  type Harness,
} from "../../../test-utils/inject-sse.js";
import { fakeTurn } from "../../../test-utils/fake-turn.js";

const silent = { info: () => {}, warn: () => {}, error: () => {} };

/** A tool context with no database: the canvas tool skips persistence and emits through `send`. */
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

const sources = {
  S1: {
    url: "https://www.zepto.com/annual-report",
    title: "Zepto annual report",
    site: "zepto.com",
  },
  S2: { url: "https://eternal.com/q4", title: "Eternal Q4 letter", site: "eternal.com" },
};
const tablePlacement = (rows: Record<string, string>[]): CanvasPlacement => ({
  kind: "table",
  title: "Quick commerce GOV",
  content: {
    columns: [
      { id: "co", name: "Company" },
      { id: "src", name: "Source", type: "citation", aiLocked: true },
    ],
    rows: rows.map((cells) => ({ cells })),
  },
  sources,
});

describe("canvas placer", () => {
  it("mints each cited page once and emits a table whose pills open those sources", async () => {
    const sent: Record<string, unknown>[] = [];
    const minted: string[] = [];
    const mint: MintSource = async (url) => {
      minted.push(url);
      return { ok: true, id: `00000000-0000-4000-8000-00000000000${minted.length}` };
    };
    const place = createCanvasPlacer(context(sent), { mint });
    const res = await place(
      tablePlacement([
        { co: "Blinkit", src: "S2" },
        { co: "Zepto", src: "S1" },
        { co: "Zepto again", src: "S2" },
        { co: "Unsourced" },
      ])
    );
    expect(res).toMatchObject({ ok: true });
    expect(minted).toEqual(["https://eternal.com/q4", "https://www.zepto.com/annual-report"]);

    expect(sent).toHaveLength(1);
    const event = sent[0] as {
      type: string;
      blockId: string;
      blockType: string;
      sessionId: string;
      sourceMessageSequenceNum: number;
      content: { rows: { cells: Record<string, string>; citations?: Record<string, unknown> }[] };
    };
    expect(event).toMatchObject({
      type: "canvas:block-spawned",
      blockType: "table",
      title: "Quick commerce GOV",
      sessionId: "run-1",
      sourceMessageSequenceNum: 4,
    });
    expect(event.blockId).toBe((res as { blockId: string }).blockId);
    const [blinkit, zepto, again, unsourced] = event.content.rows;
    expect(blinkit!.citations!.src).toEqual({
      sourceId: "00000000-0000-4000-8000-000000000001",
      sourceUrl: "https://eternal.com/q4",
      sourceTitle: "Eternal Q4 letter",
      rank: 1,
    });
    expect(blinkit!.cells.src).toBe("eternal.com");
    expect(zepto!.citations!.src).toMatchObject({
      rank: 2,
      sourceUrl: "https://www.zepto.com/annual-report",
    });
    expect(again!.citations!.src).toMatchObject({ rank: 1 });
    expect(unsourced!.citations).toBeUndefined();
  });

  it("rejects a malformed table with the canvas tool's reason, before minting anything", async () => {
    const sent: Record<string, unknown>[] = [];
    const mint = vi.fn<MintSource>();
    const place = createCanvasPlacer(context(sent), { mint });
    const res = await place(tablePlacement([{ co: "Zepto", region: "India" }]));
    expect(res).toEqual({
      ok: false,
      message: "row.cells key 'region' has no matching column.id (columns: co, src)",
    });
    expect(mint).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
  });

  it("reports a source that could not be saved and places nothing", async () => {
    const sent: Record<string, unknown>[] = [];
    const place = createCanvasPlacer(context(sent), {
      mint: async () => ({ ok: false, message: "db down" }),
    });
    const res = await place(tablePlacement([{ co: "Zepto", src: "S1" }]));
    expect(res).toEqual({
      ok: false,
      message: "the source https://www.zepto.com/annual-report could not be saved (db down)",
    });
    expect(sent).toHaveLength(0);
  });

  it("caps the blocks of one turn, counting parallel calls", async () => {
    const sent: Record<string, unknown>[] = [];
    const place = createCanvasPlacer(context(sent), { maxBlocks: 2 });
    const note: CanvasPlacement = { kind: "note", content: { text: "x" }, sources: {} };
    const results = await Promise.all([place(note), place(note), place(note)]);
    expect(results.map((r) => r.ok)).toEqual([true, true, false]);
    expect(results[2]).toEqual({ ok: false, message: "2 blocks is the most for one answer." });
    expect(sent).toHaveLength(2);
  });
});

describe("Moe run — placing on the canvas through the chat shell", () => {
  const turn = fakeTurn({
    placements: [
      {
        kind: "text",
        title: "EV share",
        text: "BEVs reached 18% of new-car sales in 2024 [S1.1].",
      },
      { kind: "table", columns: [{ id: "y", name: "Year" }], rows: [{ cells: { y: "2024" } }] },
      { kind: "note", text: "Check 2025 [S4.2]" },
    ],
  });
  let harness: Harness;

  beforeAll(async () => {
    harness = await createHarness({ orchestrator: { runTurn: turn } });
  });
  afterAll(async () => {
    await harness.close();
  });

  it("streams each block, records it for replay, and returns fixable errors to the model", async () => {
    const events = await collectSse(
      harness.injectSseStream(`/workspaces/${harness.fixtures.workspaceId}/moe/run`, {
        prompt: "Put the EV share on the canvas",
        sessionId: newSessionId(),
      })
    );
    expect(events.at(-1)?.type).toBe("run:completed");
    const runId = String(events[0]!.runId);

    const spawned = events.filter((e) => e.type === "canvas:block-spawned");
    expect(spawned.map((e) => e.blockType)).toEqual(["text", "table"]);
    expect(spawned[0]).toMatchObject({
      title: "EV share",
      content: {
        text: "BEVs reached 18% of new-car sales in 2024 ([example.com](https://example.com/ev-2024)).",
      },
      sessionId: runId,
      // The stub numbers the user's message 1, so the answer is message 2.
      sourceMessageSequenceNum: 2,
    });

    // What the canvas-artifacts drain replays after a reload is the block that was streamed.
    expect(persisted).toHaveLength(2);
    for (const [i, row] of persisted.entries()) {
      const e = spawned[i]!;
      expect(row).toMatchObject({
        workspaceId: harness.fixtures.workspaceId,
        moeRunId: runId,
        blockId: e.blockId,
        blockType: e.blockType,
        content: e.content,
        geometry: e.geometry,
        sourceMessageSequenceNum: 2,
      });
    }

    expect(turn.canvasResults[0]).toMatch(/^Placed a text block "EV share" on the canvas/);
    expect(turn.canvasResults[2]).toMatch(
      /"S4.2" is not an id you were shown\. Pages you can cite: S1\./
    );
  });

  it("offers the canvas tools whenever the workspace has a canvas, open or not, named or not (C2)", async () => {
    const before = turn.calls.length;
    const events = await collectSse(
      harness.injectSseStream(`/workspaces/${harness.fixtures.workspaceId}/moe/run`, {
        prompt: "What do we know about margins?",
        sessionId: newSessionId(),
        workspace: { openTabs: [], docPanelOpen: false, canvasOpen: false },
        canvasSelection: ["some-block"],
      })
    );
    expect(events.at(-1)?.type).toBe("run:completed");
    const input = turn.calls[before]!;
    expect(typeof input.canvas).toBe("function");
    expect(input.canvasBoard).toBeDefined();
    expect(typeof input.canvasBoard!.text()).toBe("string");
    // H3 follow-up: the turn's situation offers both canvas tools with the canvas closed, and names neither absent.
    expect(input.situation?.screen.canvasOpen).toBe(false);
    expect(input.situation?.reach.offered).toEqual(
      expect.arrayContaining(["place_on_canvas", "change_on_canvas"])
    );
    expect(input.situation?.reach.absent.map((a) => a.tool)).not.toContain("place_on_canvas");
    expect(input.situation?.reach.absent.map((a) => a.tool)).not.toContain("change_on_canvas");
  });
});

describe("the board: Moe changes blocks already on the canvas (C2)", () => {
  const block = (id: string, over: Partial<CanvasBlock> = {}, data: Record<string, unknown> = {}) =>
    ({
      id,
      type: "note",
      x: 100,
      y: 100,
      width: 320,
      height: 160,
      data: { type: "note", content: "First line", category: "todo", collapsed: false, ...data },
      tags: [],
      locked: false,
      createdAt: "2026-10-28T00:00:00.000Z",
      updatedAt: "2026-10-28T00:00:00.000Z",
      ...over,
    }) as CanvasBlock;
  const mine = block("m1", { y: 10 }, { title: "Moe's note", sessionId: "run-0" });
  const theirs = block("a1", { y: 400 }, { title: "Q3 risks" });

  function tools(
    sent: Record<string, unknown>[],
    over: Partial<BoardInput> = {},
    saved: CanvasBlock[] = [mine, theirs]
  ) {
    return createCanvasTools(context(sent), {
      board: {
        blocks: [mine, theirs],
        reread: async () => saved,
        selected: [],
        message: "make it shorter",
        lastAnswer: "",
        connected: () => true,
        ...over,
      },
    });
  }
  const edit = (ref: string): CanvasChange => ({
    action: "edit",
    ref,
    placement: { kind: "note", content: { text: "Shorter." }, sources: {} },
  });

  it("lists the board in reading order, with who made each block", () => {
    const { board } = tools([]);
    const text = board!.text();
    expect(text).toContain('B1 · note "Moe\'s note" · yours');
    expect(text).toContain('B2 · note "Q3 risks" · the analyst\'s');
  });

  it("edits Moe's own block, carrying the hash it read and keeping the note's kind and title", async () => {
    const sent: Record<string, unknown>[] = [];
    const res = await tools(sent).board!.change(edit("B1"));
    expect(res).toMatchObject({ ok: true });
    expect((res as { text: string }).text).toMatch(/^Changed B1 on the canvas\. Under your answer/);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: "canvas:block-changed",
      blockId: "m1",
      action: "edit",
      expectHash: blockHash(mine),
      title: "Moe's note",
      content: { text: "Shorter.", category: "todo" },
      sessionId: "run-1",
      sourceMessageSequenceNum: 4,
    });
  });

  it("refuses the analyst's block unless the message selects or names it", async () => {
    const sent: Record<string, unknown>[] = [];
    const refused = await tools(sent).board!.change(edit("B2"));
    expect(refused.ok).toBe(false);
    expect((refused as { message: string }).message).toContain(
      "Ask in one line which block they mean, naming it by its title in quotes"
    );
    expect(sent).toHaveLength(0);

    expect((await tools(sent, { selected: ["a1"] }).board!.change(edit("B2"))).ok).toBe(true);
    expect(
      (
        await tools(sent, { message: "Shorten Q3 risks" }).board!.change({
          action: "remove",
          ref: "B2",
        })
      ).ok
    ).toBe(true);
    expect(sent.map((e) => e.blockId)).toEqual(["a1", "a1"]);
  });

  it("refuses a block that changed since Moe read it, then checks a retry against what it is now", async () => {
    const sent: Record<string, unknown>[] = [];
    const edited = block(
      "m1",
      { y: 10 },
      { title: "Moe's note", sessionId: "run-0", content: "Analyst edit" }
    );
    const { board } = tools(sent, {}, [edited, theirs]);
    const first = await board!.change(edit("B1"));
    expect(first).toEqual({
      ok: false,
      message:
        "Nothing was changed: B1 changed since you read it. It now reads: Analyst edit. Decide again from this.",
    });
    expect(sent).toHaveLength(0);
    const second = await board!.change(edit("B1"));
    expect(second.ok).toBe(true);
    expect(sent[0]).toMatchObject({ expectHash: blockHash(edited) });
  });

  it("says when the block is gone, the canvas cannot be read, or no tab is open", async () => {
    const sent: Record<string, unknown>[] = [];
    expect(await tools(sent, {}, [theirs]).board!.change(edit("B1"))).toEqual({
      ok: false,
      message: "Nothing was changed: B1 is no longer on the canvas.",
    });
    expect((await tools(sent, { reread: async () => null }).board!.change(edit("B1"))).ok).toBe(
      false
    );
    const closed = await tools(sent, { connected: () => false }).board!.change(edit("B1"));
    expect((closed as { message: string }).message).toContain(
      "The canvas isn't open, so I didn't change anything."
    );
    expect(sent).toHaveLength(0);
  });

  it("places a block beside the one it relates to, and puts it on the board", async () => {
    const sent: Record<string, unknown>[] = [];
    // T12: a placement needs an ask for the canvas (canvas-not-asked.test.ts).
    const { place, board } = tools(sent, { message: "Add a note on the canvas beside it" });
    const res = await place({ kind: "note", content: { text: "x" }, sources: {}, near: "B2" });
    expect(res).toMatchObject({ ok: true, ref: "B3" });
    expect(sent[0]).toMatchObject({
      type: "canvas:block-spawned",
      geometry: { nearBlockId: "a1" },
    });
    expect(await place({ kind: "note", content: { text: "x" }, sources: {}, near: "B9" })).toEqual({
      ok: false,
      message: "B9 is not a block in THE CANVAS. Use an id from that list.",
    });
    // Moe's new block is its own: a change in the same answer skips the saved-copy check.
    expect((await board!.change({ action: "move", ref: "B3", near: "B1" })).ok).toBe(true);
    expect(sent[1]).toMatchObject({ action: "move", expectHash: null, nearBlockId: "m1" });
  });
});

describe("an ask from the canvas (C3)", () => {
  const note = (id: string, y: number, title: string) =>
    ({
      id,
      type: "note",
      x: 100,
      y,
      width: 320,
      height: 160,
      data: { type: "note", content: "First line", category: "insight", collapsed: false, title },
      tags: [],
      locked: false,
      createdAt: "2026-10-28T00:00:00.000Z",
      updatedAt: "2026-10-28T00:00:00.000Z",
    }) as CanvasBlock;
  const a = note("a1", 10, "Pricing");
  const b = note("a2", 300, "Risks");
  const c = note("a3", 600, "Hiring");

  const tools = (sent: Record<string, unknown>[]) =>
    createCanvasTools(context(sent), {
      board: {
        blocks: [a, b, c],
        reread: async () => [a, b, c],
        selected: [],
        message: "shorten these",
        lastAnswer: "",
        connected: () => true,
        ask: { blockIds: ["a3", "a1"], askedBy: "user-1" },
      },
    });

  it("tells Moe which blocks the ask is about, by their board ids in reading order", () => {
    const text = tools([]).board!.text();
    expect(text).toContain(
      "The analyst asked this from the canvas, about B1, B3 (they selected them)."
    );
  });

  it("lands a new block as a draft beside the first block asked about, carrying who asked", async () => {
    const sent: Record<string, unknown>[] = [];
    const res = await tools(sent).place({ kind: "note", content: { text: "x" }, sources: {} });
    expect(res.ok).toBe(true);
    expect(sent[0]).toMatchObject({
      type: "canvas:block-spawned",
      geometry: { nearBlockId: "a1", ask: { askedBy: "user-1" } },
    });
  });

  it("lets Moe change the analyst's blocks the ask is about, and only those", async () => {
    const sent: Record<string, unknown>[] = [];
    const board = tools(sent).board!;
    const edit = (ref: string): CanvasChange => ({
      action: "edit",
      ref,
      placement: { kind: "note", content: { text: "Shorter." }, sources: {} },
    });
    expect((await board.change(edit("B1"))).ok).toBe(true);
    expect((await board.change(edit("B3"))).ok).toBe(true);
    expect((await board.change(edit("B2"))).ok).toBe(false);
    expect(sent.map((e) => e.blockId)).toEqual(["a1", "a3"]);
  });
});
