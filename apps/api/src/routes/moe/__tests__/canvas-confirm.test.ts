/**
 * H4: the page confirms Moe's canvas actions, shell side (no database).
 *
 * - The channel: a turn waiting for the page's word hears it at once from this instance, or from Redis when the word
 *   landed on another instance; the first word wins; no word in time, or a Stop, is null.
 * - The canvas tools: a placement and a change wait for the word while a page listens, and carry it back; a change's
 *   frame carries the id the page reports it by. Grace window: with the asking tab gone and a resumed reader attached,
 *   a change and a placement both go through (one notion of "the page is listening"); with nobody listening a change is
 *   refused and a placement lands pending, without waiting.
 * - The guard: a stopped turn places and sends nothing.
 */
import { describe, expect, it, vi } from "vitest";
import type { ToolExecutionContext } from "@simplesurface/registry";
import type { FastifyInstance } from "fastify";

vi.mock("../../../db/moe-spawn-artifacts.js", () => ({
  insertSpawnArtifact: vi.fn(async () => undefined),
  listSpawnArtifactsByRun: vi.fn(async () => []),
}));

import type { CanvasBlock } from "@simplesurface/shared";
import { createCanvasTools, type BoardInput } from "../canvas-placement.js";
import { createCanvasConfirm, deliverCanvasReport, type CanvasConfirm } from "../canvas-outcome.js";
import { TurnStopped } from "../../../moe-next/turn-guard.js";
import type { CanvasChange } from "../../../moe-next/canvas.js";

const silent = { info: () => {}, warn: () => {}, error: () => {} };
let n = 0;
/** A fresh run and round for each test: the channel keeps words by both. */
const turnIds = () => ({
  runId: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
  roundId: `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`,
});

function fakeRedis() {
  const store = new Map<string, string>();
  const redis = {
    store,
    async set(key: string, value: string, ..._opts: unknown[]) {
      const nx = _opts.includes("NX");
      if (nx && store.has(key)) return null;
      store.set(key, value);
      return "OK";
    },
    async get(key: string) {
      return store.get(key) ?? null;
    },
  };
  return redis as unknown as FastifyInstance["redis"] & { store: Map<string, string> };
}

describe("the confirm channel", () => {
  it("a waiting turn hears the page's word from this instance, and the first word wins", async () => {
    const t = turnIds();
    const confirm = createCanvasConfirm(null, t);
    const waiting = confirm.wait("blk-1", 5_000);
    expect(
      await deliverCanvasReport(null, { ...t, confirm: "blk-1" }, { outcome: "applied" })
    ).toEqual({
      stored: true,
    });
    await expect(waiting).resolves.toEqual({ outcome: "applied" });
    expect(
      await deliverCanvasReport(
        null,
        { ...t, confirm: "blk-1" },
        { outcome: "skipped", reason: "gone" }
      )
    ).toEqual({ stored: false });
    await expect(confirm.peek("blk-1")).resolves.toEqual({ outcome: "applied" });
  });

  it("hears a word that landed on another instance, through Redis", async () => {
    const t = turnIds();
    const redis = fakeRedis();
    const confirm = createCanvasConfirm(redis, t);
    const waiting = confirm.wait("blk-2", 5_000);
    // Written by the route on another instance: only the Redis key is there.
    redis.store.set(
      `blitz-moe-canvas:${t.runId}:${t.roundId}:blk-2`,
      JSON.stringify({ outcome: "skipped", reason: "refused" })
    );
    await expect(waiting).resolves.toEqual({ outcome: "skipped", reason: "refused" });
  });

  it("no word in time, or a Stop, is null", async () => {
    const t = turnIds();
    await expect(createCanvasConfirm(null, t).wait("blk-3", 30)).resolves.toBeNull();
    const stop = new AbortController();
    const waiting = createCanvasConfirm(null, { ...t, signal: stop.signal }).wait("blk-4", 5_000);
    stop.abort();
    await expect(waiting).resolves.toBeNull();
  });
});

/** A tool context with no database: the canvas tool emits through `send`. */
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

const mine = {
  id: "m1",
  type: "note",
  x: 0,
  y: 10,
  width: 280,
  height: 160,
  data: {
    type: "note",
    content: "First line",
    category: "todo",
    collapsed: false,
    title: "Moe's note",
    sessionId: "run-0",
  },
  tags: [],
  locked: false,
  createdAt: "2026-10-28T00:00:00.000Z",
  updatedAt: "2026-10-28T00:00:00.000Z",
} as unknown as CanvasBlock;

const edit: CanvasChange = {
  action: "edit",
  ref: "B1",
  placement: { kind: "note", content: { text: "Shorter." }, sources: {} },
};
const note = { kind: "note" as const, content: { text: "A note" }, sources: {} };

/** A page that answers each frame as it arrives, with the word `said` gives it (or never, for null). */
function pageThatAnswers(
  said: (frame: Record<string, unknown>) => Parameters<typeof deliverCanvasReport>[2] | null
) {
  const t = turnIds();
  const sent: Record<string, unknown>[] = [];
  const send = (e: Record<string, unknown>) => {
    sent.push(e);
    const word = said(e);
    const confirm = String(e.confirmId ?? e.blockId ?? "");
    if (word) void deliverCanvasReport(null, { ...t, confirm }, word);
  };
  const ctx = context(sent);
  (ctx.services as { send: typeof send }).send = send;
  return { t, sent, ctx };
}

function tools(
  ctx: ToolExecutionContext,
  confirm: CanvasConfirm,
  over: Partial<BoardInput> = {},
  guard?: () => Promise<void>
) {
  return createCanvasTools(ctx, {
    mint: async () => ({ ok: true, id: "src-1" }),
    confirm,
    ...(guard ? { guard } : {}),
    board: {
      blocks: [mine],
      reread: async () => [mine],
      selected: [],
      // T12: a placement needs an ask for the canvas.
      message: "make it shorter, and put a note on the canvas",
      lastAnswer: "",
      connected: () => true,
      ...over,
    },
  });
}

describe("the canvas tools wait for the page's word", () => {
  it("a placement the page applied, and a change the page skipped, come back with the page's word", async () => {
    const { t, sent, ctx } = pageThatAnswers((e) =>
      e.type === "canvas:block-changed"
        ? { outcome: "skipped", reason: "changed" }
        : { outcome: "applied" }
    );
    const confirm = createCanvasConfirm(null, t);
    const { place, board } = tools(ctx, confirm);
    const placed = await place(note);
    expect(placed).toMatchObject({ ok: true, page: { said: "applied" } });
    const changed = await board!.change(edit);
    expect(changed).toMatchObject({ ok: true, page: { said: "skipped", why: "changed" } });
    // The change's frame carries the id the page reports it by.
    const frame = sent.find((e) => e.type === "canvas:block-changed")!;
    expect(frame.confirmId).toBe("m1#1");
    expect((changed as { page: { confirm: string } }).page.confirm).toBe("m1#1");
  });

  it("grace window: with a resumed reader attached, a change and a placement both go through", async () => {
    const { t, ctx } = pageThatAnswers(() => ({ outcome: "applied" }));
    const confirm = createCanvasConfirm(null, t);
    // The asking tab's socket is gone; a reader resumed the turn (the orchestrator's pageListening).
    const socketOpen = false;
    const readerPresent = async () => true;
    const { place, board } = tools(ctx, confirm, {
      connected: async () => socketOpen || (await readerPresent()),
    });
    expect(await board!.change(edit)).toMatchObject({ ok: true, page: { said: "applied" } });
    expect(await place(note)).toMatchObject({ ok: true, page: { said: "applied" } });
  });

  it("with nobody listening: a change is refused, a placement lands pending without waiting", async () => {
    const { t, sent, ctx } = pageThatAnswers(() => null);
    const confirm = createCanvasConfirm(null, t);
    const wait = vi.spyOn(confirm, "wait");
    const { place, board } = tools(ctx, confirm, { connected: async () => false });
    expect(await board!.change(edit)).toMatchObject({ ok: false });
    const placed = await place(note);
    expect(placed).toMatchObject({ ok: true, page: { said: null } });
    expect(wait).not.toHaveBeenCalled();
    expect(sent.map((e) => e.type)).toEqual(["canvas:block-spawned"]);
  });

  it("a stopped turn places nothing and sends no change", async () => {
    const { t, sent, ctx } = pageThatAnswers(() => ({ outcome: "applied" }));
    const confirm = createCanvasConfirm(null, t);
    const stopped = async () => {
      throw new TurnStopped();
    };
    const { place, board } = tools(ctx, confirm, {}, stopped);
    await expect(place(note)).rejects.toBeInstanceOf(TurnStopped);
    await expect(board!.change(edit)).rejects.toBeInstanceOf(TurnStopped);
    expect(sent).toEqual([]);
  });
});
