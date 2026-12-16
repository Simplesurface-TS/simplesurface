// @vitest-environment jsdom

/**
 * H4 — the page tells the turn what it did with Moe's canvas actions. A placed block is applied (added, or there
 * already) or skipped (its content did not fit, the analyst deleted it); a change is applied or skipped (the block is
 * gone, it changed since Moe read it, the edit does not fit). The report goes out only for a live turn's frame, and an
 * applied one only once the canvas is saved.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { blockHash, type CanvasBlock } from "@simplesurface/shared";
import { registerClerkTokenGetter } from "../api";
import { useCanvasStore } from "../canvas-store";
import { spawnBlock } from "../canvas-block-spawn-handler";
import { changeBlock, useMoeCanvasChanges } from "../moe-canvas-changes";
import { reportMoeCanvasOutcome } from "../moe-canvas-outcome";

const note = (id: string, content: string): CanvasBlock =>
  ({
    id,
    type: "note",
    x: 0,
    y: 0,
    width: 320,
    height: 160,
    data: { type: "note", content, category: "insight", collapsed: false, sessionId: "run-0" },
    tags: [],
    locked: false,
    createdAt: "2026-10-28T00:00:00.000Z",
    updatedAt: "2026-10-28T00:00:00.000Z",
  }) as CanvasBlock;

const RUN = "00000000-0000-4000-8000-000000000001";
const ROUND = "00000000-0000-4000-9000-000000000001";
const spawned = (blockId: string, content: Record<string, unknown>) => ({
  blockId,
  blockType: "note" as const,
  content,
  geometry: { x: 0, y: 0, width: 320, height: 160 },
  createdAt: "2026-10-29T10:00:00.000Z",
  sessionId: RUN,
  roundId: ROUND,
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  registerClerkTokenGetter(async () => "test-token");
  useMoeCanvasChanges.setState({ batches: {} });
  useCanvasStore.setState({
    workspaceId: "ws-1",
    blocks: [note("n1", "First.")],
    connections: [],
    deletedBlockIds: ["gone-1"],
    pendingTombstoneAdds: [],
    pendingTombstoneRemoves: [],
    version: 3,
    isDirty: false,
    isSaving: false,
    saveError: null,
  });
});
afterEach(() => vi.restoreAllMocks());

describe("what the page did", () => {
  it("a placed block: applied, already there, deleted by the analyst, or not fitting its type", () => {
    expect(spawnBlock(spawned("new-1", { text: "Moe's note" })).said).toEqual({
      outcome: "applied",
    });
    expect(spawnBlock(spawned("new-1", { text: "Moe's note" })).said).toEqual({
      outcome: "applied",
    });
    expect(spawnBlock(spawned("gone-1", { text: "x" })).said).toEqual({
      outcome: "skipped",
      reason: "gone",
    });
    expect(spawnBlock(spawned("bad-1", { text: "" })).said).toEqual({
      outcome: "skipped",
      reason: "refused",
    });
  });

  it("a change: applied, or skipped because the block is gone or changed since Moe read it", () => {
    const n1 = useCanvasStore.getState().blocks[0]!;
    const change = {
      blockId: "n1",
      action: "edit" as const,
      blockType: "note",
      expectHash: blockHash(n1),
      content: { text: "Shorter." },
      sessionId: RUN,
      sourceMessageSequenceNum: 4,
    };
    expect(changeBlock({ ...change, blockId: "nope" })).toEqual({
      outcome: "skipped",
      reason: "gone",
    });
    expect(changeBlock({ ...change, expectHash: "stale" })).toEqual({
      outcome: "skipped",
      reason: "changed",
    });
    expect(changeBlock(change)).toEqual({ outcome: "applied" });
  });
});

describe("the report", () => {
  it("goes out only for a live turn's frame", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await reportMoeCanvasOutcome({ blockId: "x", sessionId: RUN }, { outcome: "skipped" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("a skip is reported at once, by the frame's id", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(json({ stored: true }));
    await reportMoeCanvasOutcome(
      { blockId: "n1", confirmId: "n1#2", sessionId: RUN, roundId: ROUND },
      { outcome: "skipped", reason: "changed" }
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(String(url)).toContain("/moe/canvas/outcome");
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({
      runId: RUN,
      roundId: ROUND,
      confirmId: "n1#2",
      outcome: "skipped",
      reason: "changed",
    });
  });

  it("an applied block is reported once the canvas is saved, by the block's id", async () => {
    const bodies: { method: string; url: string; body: unknown }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      const r = init as RequestInit;
      bodies.push({
        method: r.method ?? "GET",
        url: String(url),
        body: JSON.parse(String(r.body)),
      });
      return json(String(url).includes("/canvas/outcome") ? { stored: true } : { version: 4 });
    });
    const frame = spawned("new-2", { text: "Moe's note" });
    await reportMoeCanvasOutcome(frame, spawnBlock(frame).said);
    expect(bodies.map((b) => [b.method, b.url.includes("/moe/canvas/outcome")])).toEqual([
      ["PUT", false],
      ["POST", true],
    ]);
    expect((bodies[0]!.body as { blocks: { id: string }[] }).blocks.map((b) => b.id)).toContain(
      "new-2"
    );
    expect(bodies[1]!.body).toMatchObject({ confirmId: "new-2", outcome: "applied" });
  });

  it("two blocks placed in one tick each get their word, over two saves", async () => {
    const puts: string[][] = [];
    const words: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      const body = JSON.parse(String((init as RequestInit).body)) as {
        confirmId?: string;
        blocks?: { id: string }[];
      };
      if (String(url).includes("/moe/canvas/outcome")) {
        words.push(body.confirmId!);
        return json({ stored: true });
      }
      puts.push(body.blocks!.map((b) => b.id));
      await new Promise((r) => setTimeout(r, 10));
      return json({ version: 4 + puts.length });
    });
    const one = spawned("two-1", { text: "First note" });
    const two = spawned("two-2", { text: "Second note" });
    await Promise.all([
      reportMoeCanvasOutcome(one, spawnBlock(one).said),
      reportMoeCanvasOutcome(two, spawnBlock(two).said),
    ]);
    expect(puts).toHaveLength(2);
    expect(puts[1]).toEqual(expect.arrayContaining(["two-1", "two-2"]));
    expect(words.sort()).toEqual(["two-1", "two-2"]);
    expect(useCanvasStore.getState().isDirty).toBe(false);
  });

  it("an applied block whose save failed is not reported: the turn keeps it pending", async () => {
    const posts: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      posts.push(String(url));
      return json({ error: "boom" }, 500);
    });
    const frame = spawned("new-3", { text: "Moe's note" });
    await reportMoeCanvasOutcome(frame, spawnBlock(frame).said);
    expect(posts.some((u) => u.includes("/moe/canvas/outcome"))).toBe(false);
  });
});
