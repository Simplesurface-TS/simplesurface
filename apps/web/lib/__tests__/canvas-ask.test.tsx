// @vitest-environment jsdom

/**
 * C3 — Ask Moe in place: the canvas runs the turn itself (the chat may be closed). New blocks land as drafts beside
 * the selection; a change to one block is made when the answer is done, with Keep / Undo; changes to more than one
 * block wait for the plan's go-ahead.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { blockHash, type CanvasBlock, type NoteBlockData } from "@simplesurface/shared";

const runs: Array<Record<string, (...args: never[]) => void> & Record<string, unknown>> = [];
vi.mock("../moe-run", () => ({
  runMoe: vi.fn((opts: Record<string, (...args: never[]) => void> & Record<string, unknown>) => {
    runs.push(opts);
    return () => {};
  }),
}));

import { useCanvasStore } from "../canvas-store";
import { useSessionsStore } from "../sessions-store";
import { useWorkspaceStore } from "../workspace-store";
import { useMoeCanvasChanges } from "../moe-canvas-changes";
import {
  approveCanvasPlan,
  askMoeInPlace,
  cancelCanvasPlan,
  planStep,
  useCanvasAsk,
} from "../canvas-ask";
import type { CanvasBlockChangedPayload, CanvasBlockSpawnedPayload } from "../moe-run";

const note = (id: string, x: number, title: string, content: string): CanvasBlock =>
  ({
    id,
    type: "note",
    x,
    y: 0,
    width: 300,
    height: 120,
    data: { type: "note", content, category: "insight", collapsed: false, title },
    tags: [],
    locked: false,
    createdAt: "2026-10-28T00:00:00.000Z",
    updatedAt: "2026-10-28T00:00:00.000Z",
  }) as CanvasBlock;

const blocks = () => useCanvasStore.getState().blocks;
const run = () => runs[runs.length - 1]!;
const turn = { sessionId: "run-9", sourceMessageSequenceNum: 2 };
const shorten = (id: string, text: string): CanvasBlockChangedPayload => ({
  ...turn,
  blockId: id,
  action: "edit",
  blockType: "note",
  expectHash: blockHash(blocks().find((b) => b.id === id)!),
  content: { text },
});

beforeEach(() => {
  runs.length = 0;
  useCanvasAsk.setState({ ask: null });
  useMoeCanvasChanges.setState({ batches: {} });
  useSessionsStore.setState({ currentRunId: null, currentRunWorkspaceId: null });
  useCanvasStore.setState({
    workspaceId: "ws-1",
    blocks: [
      note("a", 0, "Pricing", "A long note on pricing."),
      note("b", 400, "Risks", "A long note on risks."),
    ],
    connections: [],
    deletedBlockIds: [],
    pendingTombstoneAdds: [],
    pendingTombstoneRemoves: [],
    isDirty: false,
  });
});

describe("askMoeInPlace", () => {
  it("sends the selection as the ask, and the answer lands beside it as a draft that records who asked", async () => {
    await askMoeInPlace({ workspaceId: "ws-1", blockIds: ["a", "b"], prompt: "compare these" });
    expect(run()).toMatchObject({
      workspaceId: "ws-1",
      prompt: "compare these",
      canvasSelection: ["a", "b"],
      canvasAsk: { blockIds: ["a", "b"] },
    });
    run().onRunStarted!("run-9" as never);
    const spawned: CanvasBlockSpawnedPayload = {
      blockId: "t1",
      blockType: "table",
      title: "Pricing vs risks",
      content: {
        columns: [{ id: "c", name: "Topic" }],
        rows: [{ id: "r1", cells: { c: "Pricing" } }],
      },
      geometry: { x: 0, y: 0, width: 400, height: 200 },
      createdAt: "2026-10-28T00:00:00.000Z",
      ...turn,
      nearBlockId: "a",
      ask: { askedBy: "user-7" },
    };
    run().onCanvasBlockSpawned!(spawned as never);
    run().onRunCompleted!({} as never);

    const draft = blocks().find((b) => b.id === "t1")!;
    expect(draft.ask).toEqual({ by: "user-7", draft: true });
    // Beside the selection, on top of nothing.
    for (const other of blocks().filter((b) => b.id !== "t1")) {
      const apart =
        draft.x >= other.x + other.width ||
        other.x >= draft.x + draft.width ||
        draft.y >= other.y + other.height ||
        other.y >= draft.y + draft.height;
      expect(apart).toBe(true);
    }
    expect(useCanvasAsk.getState().ask).toMatchObject({
      state: "done",
      drafts: ["t1"],
      runId: "run-9",
    });
    // The chat continues where the ask was saved.
    expect(useSessionsStore.getState().currentRunIdIn("ws-1")).toBe("run-9");
  });

  it("continues the chat in use", async () => {
    useSessionsStore.setState({ currentRunId: "run-3", currentRunWorkspaceId: "ws-1" });
    await askMoeInPlace({ workspaceId: "ws-1", blockIds: ["a"], prompt: "shorten" });
    expect(run().sessionId).toBe("run-3");
  });

  it("makes a change to one block when the answer is done, with the Keep / Undo line", async () => {
    await askMoeInPlace({ workspaceId: "ws-1", blockIds: ["a"], prompt: "shorten" });
    run().onCanvasBlockChanged!(shorten("a", "Short.") as never);
    // Not before the answer is done.
    expect((blocks()[0]!.data as NoteBlockData).content).toBe("A long note on pricing.");
    run().onRunCompleted!({} as never);
    expect((blocks()[0]!.data as NoteBlockData).content).toBe("Short.");
    const ask = useCanvasAsk.getState().ask!;
    expect(ask.state).toBe("done");
    expect(useMoeCanvasChanges.getState().batches[ask.batchKey!]).toMatchObject({ state: "open" });
  });

  it("shows a plan first when the answer would change more than one block, and changes nothing until go", async () => {
    await askMoeInPlace({ workspaceId: "ws-1", blockIds: ["a", "b"], prompt: "shorten both" });
    run().onCanvasBlockChanged!(shorten("a", "Short A.") as never);
    run().onCanvasBlockChanged!(shorten("b", "Short B.") as never);
    run().onRunCompleted!({} as never);

    expect(useCanvasAsk.getState().ask).toMatchObject({
      state: "plan",
      plan: ["rewrite “Pricing”", "rewrite “Risks”"],
    });
    expect(blocks().map((b) => (b.data as NoteBlockData).content)).toEqual([
      "A long note on pricing.",
      "A long note on risks.",
    ]);

    approveCanvasPlan();
    expect(blocks().map((b) => (b.data as NoteBlockData).content)).toEqual([
      "Short A.",
      "Short B.",
    ]);
    const ask = useCanvasAsk.getState().ask!;
    expect(ask.state).toBe("done");
    expect(useMoeCanvasChanges.getState().batches[ask.batchKey!]).toMatchObject({
      state: "open",
      before: [expect.objectContaining({ id: "a" }), expect.objectContaining({ id: "b" })],
    });
  });

  it("changes nothing when the plan is turned down", async () => {
    await askMoeInPlace({ workspaceId: "ws-1", blockIds: ["a", "b"], prompt: "shorten both" });
    run().onCanvasBlockChanged!(shorten("a", "Short A.") as never);
    run().onCanvasBlockChanged!(shorten("b", "Short B.") as never);
    run().onRunCompleted!({} as never);
    cancelCanvasPlan();
    expect(blocks().map((b) => (b.data as NoteBlockData).content)).toEqual([
      "A long note on pricing.",
      "A long note on risks.",
    ]);
    expect(useCanvasAsk.getState().ask).toMatchObject({ state: "done", declined: true });
  });

  it("keeps Moe's reply when it placed and changed nothing", async () => {
    await askMoeInPlace({ workspaceId: "ws-1", blockIds: ["a"], prompt: "what is this?" });
    run().onText!("Which quarter " as never);
    run().onText!("do you mean?" as never);
    run().onRunCompleted!({} as never);
    expect(useCanvasAsk.getState().ask).toMatchObject({
      state: "done",
      reply: "Which quarter do you mean?",
    });
  });

  // Live, 10 Dec (j12): a card Moe offers is drawn in the chat, never in this box, so the chat opens on the saved turn.
  it("a file card Moe offered: the chat opens on the saved turn, where the card is drawn", async () => {
    useWorkspaceStore.setState({ moePanelOpen: false });
    const opened = useSessionsStore.getState().threadOpenSeq;
    await askMoeInPlace({ workspaceId: "ws-1", blockIds: ["a"], prompt: "make slides of these" });
    run().onRunStarted!("run-9" as never);
    run().onToolCall!({
      name: "make_file",
      tool_use_id: "t1",
      output: { offerId: "of1" },
    } as never);
    run().onText!("Here is what slides of these would be." as never);
    run().onRunCompleted!({} as never);
    expect(useWorkspaceStore.getState().moePanelOpen).toBe(true);
    expect(useSessionsStore.getState().threadOpenSeq).toBe(opened + 1);
    expect(useSessionsStore.getState().currentRunIdIn("ws-1")).toBe("run-9");
  });

  it("a card, then the ask fails: a closed chat stays closed", async () => {
    useWorkspaceStore.setState({ moePanelOpen: false });
    await askMoeInPlace({ workspaceId: "ws-1", blockIds: ["a"], prompt: "make slides of these" });
    run().onRunStarted!("run-9" as never);
    run().onToolCall!({
      name: "make_file",
      tool_use_id: "t1",
      output: { offerId: "of1" },
    } as never);
    run().onError!("Moe is still answering in the chat." as never);
    expect(useWorkspaceStore.getState().moePanelOpen).toBe(false);
  });

  it("no card: a closed chat stays closed", async () => {
    useWorkspaceStore.setState({ moePanelOpen: false });
    await askMoeInPlace({ workspaceId: "ws-1", blockIds: ["a"], prompt: "what is this?" });
    run().onRunStarted!("run-9" as never);
    run().onText!("A note on pricing." as never);
    run().onRunCompleted!({} as never);
    expect(useWorkspaceStore.getState().moePanelOpen).toBe(false);
  });

  it("says why when the ask fails", async () => {
    await askMoeInPlace({ workspaceId: "ws-1", blockIds: ["a"], prompt: "shorten" });
    run().onError!("Moe is still answering in the chat." as never);
    expect(useCanvasAsk.getState().ask).toMatchObject({
      state: "error",
      error: "Moe is still answering in the chat.",
    });
  });
});

describe("planStep", () => {
  it("names the blocks by their titles, in the analyst's words", () => {
    const all = blocks();
    expect(
      planStep(
        { ...turn, blockId: "a", action: "remove", blockType: "note", expectHash: null },
        all
      )
    ).toBe("remove “Pricing”");
    expect(
      planStep(
        {
          ...turn,
          blockId: "a",
          action: "move",
          blockType: "note",
          expectHash: null,
          nearBlockId: "b",
        },
        all
      )
    ).toBe("move “Pricing” beside “Risks”");
  });
});
