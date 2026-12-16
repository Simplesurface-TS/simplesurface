"use client";

/**
 * H4 — the page tells the turn what it did with a block Moe placed or a change Moe made (POST /moe/canvas/outcome,
 * apps/api routes/moe/canvas-outcome.ts). Until it does, the turn holds the action as sent, not done: the strip's
 * receipt and Moe's next turn never claim it.
 *
 * - applied: the block is on this canvas and the canvas was saved (K4: into the asker's own canvas row). The save is
 *   asked for now rather than after the store's debounce, so the turn hears within a second; a save that fails sends
 *   no word, and the action stays pending. Two blocks landing together each get their word (H7).
 * - skipped: the page did not make it (the block was gone, it had changed since Moe read it, the page could not take it).
 * - held: a change asked from the canvas waits for the analyst's go (canvas-ask.ts): pending, not skipped.
 *
 * Only a frame of a live turn carries the turn's round id; a block replayed from a run's record on reload does not, so
 * nothing is reported for it. A failed report is not the analyst's to see: the canvas already shows what happened.
 */
import { apiFetch } from "./api";
import { useCanvasStore } from "./canvas-store";

export type MoeCanvasWord = {
  outcome: "applied" | "skipped" | "held";
  reason?: "gone" | "changed" | "refused";
};

/** The longest the page waits for a save already on its way before it asks for its own. */
const SAVE_WAIT_MS = 8000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Saves the canvas now and says whether it was saved: keeps saving until the canvas is clean or the wait is up. Another
 * edit can land while a save is on its way (Moe's second block of the round, H7), and that save leaves the canvas dirty.
 */
async function savedNow(): Promise<boolean> {
  const store = useCanvasStore.getState;
  const until = Date.now() + SAVE_WAIT_MS;
  while (Date.now() < until) {
    const s = store();
    if (s.isSaving) await sleep(100);
    else if (!s.isDirty) return !s.saveError;
    else {
      await s.flushPendingSave();
      if (store().saveError) return false;
    }
  }
  return false;
}

/**
 * Reports one of Moe's canvas actions to the turn that sent it. `frame` is the spawn or change payload: its chat
 * (`sessionId`), its turn (`roundId`) and its id (`confirmId`; a placed block is reported by its own id).
 */
export async function reportMoeCanvasOutcome(
  frame: { sessionId?: string; roundId?: string; confirmId?: string; blockId: string },
  word: MoeCanvasWord
): Promise<void> {
  const confirmId = frame.confirmId ?? frame.blockId;
  if (!frame.sessionId || !frame.roundId || !confirmId) return;
  if (word.outcome === "applied" && !(await savedNow())) return;
  const body = JSON.stringify({
    runId: frame.sessionId,
    roundId: frame.roundId,
    confirmId,
    outcome: word.outcome,
    ...(word.reason ? { reason: word.reason } : {}),
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await apiFetch("/moe/canvas/outcome", { method: "POST", body });
      return;
    } catch {
      if (attempt === 0) await sleep(1000);
    }
  }
}
