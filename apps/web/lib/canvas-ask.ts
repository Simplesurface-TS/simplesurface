"use client";

/**
 * Ask Moe in place (C3): the analyst selects blocks on the canvas and asks from the box beside them. The canvas runs
 * the turn itself, so nothing here needs the chat to be open; the turn is saved in the workspace's chat (the chat in
 * use, else a new one) with the blocks it was about and who asked (the server stamps both).
 *
 * What comes back:
 *  - New blocks land beside the selection as drafts (Keep / Edit / Discard on the block).
 *  - Changes to blocks already there wait until the answer is done. A change to one block is made then, with the
 *    usual Keep / Undo line. Changes to more than one block are shown first as a plan ("Moe will: …"); nothing
 *    changes until the analyst says go, and then the Keep / Undo line applies.
 *  - When Moe placed and changed nothing (it asked something back, say), its reply is shown in the box.
 */
import { create } from "zustand";
import {
  blockFirstLine,
  blockTitle,
  RECEIPT_CALL,
  receiptOf,
  type CanvasBlock,
  type ReceiptWords,
} from "@simplesurface/shared";
import { isFileCardFrame } from "./api-files";
import { runMoe, type CanvasBlockChangedPayload } from "./moe-run";
import { spawnBlock } from "./canvas-block-spawn-handler";
import { reportMoeCanvasOutcome } from "./moe-canvas-outcome";
import { applyMoeCanvasChange, moeCanvasBatchKey } from "./moe-canvas-changes";
import { useCanvasStore } from "./canvas-store";
import { useSessionsStore } from "./sessions-store";
import { useWorkspaceStore } from "./workspace-store";
import { buildWorkspaceFacts } from "./moe-workspace-facts";

type CanvasAsk = {
  workspaceId: string;
  /** The blocks asked about, as selected. */
  blockIds: string[];
  prompt: string;
  state: "running" | "plan" | "done" | "error";
  /** The chat the turn was saved in. */
  runId?: string;
  /** New blocks Moe placed: drafts, beside the selection. */
  drafts: string[];
  /** Changes to blocks already on the canvas, held until the answer is done (and, for a plan, until approved). */
  pending: CanvasBlockChangedPayload[];
  /** The plan's steps, in the analyst's words ("rewrite “Pricing”"). */
  plan: string[];
  /** The Keep / Undo line's batch, once changes were made. */
  batchKey?: string;
  /** H5: the turn's receipt's words, for the Keep / Undo line (the defaults until the receipt arrives). */
  words?: ReceiptWords;
  /** Moe's reply, shown when it placed and changed nothing. */
  reply: string;
  /** The analyst turned the plan down: nothing was changed. */
  declined?: boolean;
  error?: string;
};

export const useCanvasAsk = create<{ ask: CanvasAsk | null }>(() => ({ ask: null }));

let stopCurrent: (() => void) | null = null;

const put = (patch: Partial<CanvasAsk>) =>
  useCanvasAsk.setState((s) => (s.ask ? { ask: { ...s.ask, ...patch } } : s));

/** A block named for the plan: its title, else its first line, in quotes. */
function named(block: CanvasBlock | undefined): string {
  if (!block) return "a block";
  const name = blockTitle(block) || blockFirstLine(block, 40);
  return name ? `“${name}”` : "a block";
}

/** One step of the plan, from the change Moe asked for. */
export function planStep(
  change: CanvasBlockChangedPayload,
  blocks: readonly CanvasBlock[]
): string {
  const block = blocks.find((b) => b.id === change.blockId);
  if (change.action === "remove") return `remove ${named(block)}`;
  if (change.action === "move") {
    const near = blocks.find((b) => b.id === change.nearBlockId);
    return `move ${named(block)}${near ? ` beside ${named(near)}` : ""}`;
  }
  return `rewrite ${named(block)}`;
}

/** Makes the held changes, into the analyst's undo history; the box then shows the Keep / Undo line. */
function applyPending(ask: CanvasAsk) {
  let batchKey: string | undefined;
  for (const change of ask.pending) {
    applyMoeCanvasChange(change);
    batchKey = moeCanvasBatchKey(change);
  }
  put({ state: "done", pending: [], plan: [], ...(batchKey ? { batchKey } : {}) });
}

/** The answer is done: drafts are already on the canvas; changes are made now, or shown as a plan first. */
function settle() {
  const ask = useCanvasAsk.getState().ask;
  if (!ask || ask.state !== "running") return;
  const blocks = useCanvasStore.getState().blocks;
  // Blocks already on the canvas that Moe changed (its own new drafts are not "changes").
  const changed = new Set(
    ask.pending.map((c) => c.blockId).filter((id) => !ask.drafts.includes(id))
  );
  if (changed.size > 1) {
    put({ state: "plan", plan: ask.pending.map((c) => planStep(c, blocks)) });
    return;
  }
  applyPending(ask);
}

/** Sends the ask. One at a time: a new ask stops the one before. */
export async function askMoeInPlace(input: {
  workspaceId: string;
  blockIds: string[];
  prompt: string;
}): Promise<void> {
  const prompt = input.prompt.trim();
  if (!prompt || input.blockIds.length === 0) return;
  stopCurrent?.();
  useCanvasAsk.setState({
    ask: {
      workspaceId: input.workspaceId,
      blockIds: [...input.blockIds],
      prompt,
      state: "running",
      drafts: [],
      pending: [],
      plan: [],
      reply: "",
    },
  });
  // Moe reads the canvas as saved: an edit made in the last seconds is saved first.
  const canvas = useCanvasStore.getState();
  if (canvas.isDirty) await canvas.flushPendingSave().catch(() => undefined);
  const sessions = useSessionsStore.getState();
  const sessionId = sessions.currentRunIdIn(input.workspaceId) ?? undefined;

  // The turn ends once: completed, or failed.
  let ended = false;
  // Moe offered a file card (live, 10 Dec): the card is drawn in the chat, never in this box, so the chat opens on it.
  let cardOffered = false;
  const end = (then: () => void) => {
    if (ended) return;
    ended = true;
    stopCurrent = null;
    then();
    // The chat shows the saved turn: re-read when it is open, and the History list either way.
    const runId = useCanvasAsk.getState().ask?.runId;
    const workspace = useWorkspaceStore.getState();
    if (runId && cardOffered && !workspace.moePanelOpen) workspace.toggleMoePanel();
    if (runId && useWorkspaceStore.getState().moePanelOpen)
      useSessionsStore.getState().openThread(runId, input.workspaceId);
    void useSessionsStore.getState().refreshSessions(input.workspaceId);
  };

  stopCurrent = runMoe({
    workspaceId: input.workspaceId,
    prompt,
    sessionId,
    canvasSelection: input.blockIds,
    canvasAsk: { blockIds: input.blockIds },
    workspace: buildWorkspaceFacts(useWorkspaceStore.getState()),
    onRunStarted: (runId) => {
      put({ runId });
      // The chat continues in the chat this ask was saved in.
      if (!useSessionsStore.getState().currentRunIdIn(input.workspaceId))
        useSessionsStore.getState().setCurrentRunId(runId, input.workspaceId);
    },
    onText: (chunk) => {
      const ask = useCanvasAsk.getState().ask;
      if (ask?.state === "running") put({ reply: ask.reply + chunk });
    },
    onCanvasBlockSpawned: (event) => {
      const { block, said } = spawnBlock(event);
      void reportMoeCanvasOutcome(event, said);
      const ask = useCanvasAsk.getState().ask;
      if (block && ask) put({ drafts: [...ask.drafts, block.id] });
    },
    onToolCall: (call) => {
      if (isFileCardFrame(call)) cardOffered = true;
      if (call.name !== RECEIPT_CALL) return;
      const receipt = receiptOf(call.output);
      if (receipt) put({ words: receipt.words });
    },
    onCanvasBlockChanged: (event) => {
      const ask = useCanvasAsk.getState().ask;
      if (ask?.state !== "running") return;
      put({ pending: [...ask.pending, event] });
      // H4 — held for the analyst's go once the answer is done: the turn keeps it pending, never "done".
      void reportMoeCanvasOutcome(event, { outcome: "held" });
    },
    onRunCompleted: () => end(settle),
    onError: (message) => {
      // A failed ask opens nothing.
      cardOffered = false;
      end(() => put({ state: "error", error: message }));
    },
  });
}

/** The plan's go-ahead: Moe's changes are made, into the analyst's undo history. */
export function approveCanvasPlan(): void {
  const ask = useCanvasAsk.getState().ask;
  if (ask?.state === "plan") applyPending(ask);
}

/** The plan turned down: nothing is changed. */
export function cancelCanvasPlan(): void {
  const ask = useCanvasAsk.getState().ask;
  if (ask?.state === "plan") put({ state: "done", pending: [], plan: [], declined: true });
}

/** Stops a running ask (the box's Stop), or closes a finished one. */
export function closeCanvasAsk(): void {
  stopCurrent?.();
  stopCurrent = null;
  useCanvasAsk.setState({ ask: null });
}
