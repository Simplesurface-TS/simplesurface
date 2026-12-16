/**
 * The turn ledger (H1, 29 Oct): one typed record of every action Moe's tools took in a turn, with its real outcome.
 * Code fills it, at one place (apps/api moe-next/run.ts, the tool round); every reader uses it: the answer check's
 * facts, the correction's "already done", the fallback's re-run guard, the canvas receipt and the Bench record. Its
 * fields are facts, never Bench words: the words a reader shows come from content keys, rendered from these fields.
 */

// H5: the receipt written from the ledger at the end of every turn.
export * from "./receipt.js";

/**
 * - done: the tool did what was asked (a block placed, a picture drawn, a filing written, an offer shown).
 * - refused: a check or the tool itself declined; nothing happened.
 * - failed: the tool threw. `mayHaveLanded` says whether the effect could be real anyway.
 * - skipped: the page did not apply it (H4 sets this when the page reports a skip).
 * - pending: sent to the page, not yet confirmed (a canvas change, a DOCX edit). H4 turns it into done or skipped.
 */
export type LedgerOutcome = "done" | "refused" | "failed" | "skipped" | "pending";

/** Which run of the turn took the action: the first, the $ re-run after OpenAI failed, or the correction round. */
export type LedgerPass = "first" | "fallback" | "correction";

/**
 * Why an action did not happen (H4): the turn was stopped before it acted (Stop, or the chat taken by another turn), or
 * the analyst's page did not apply it (the block was gone, it had changed since Moe read it, the page could not take it).
 */
export type LedgerReason = "stopped" | "gone" | "changed" | "refused";

export type LedgerEntry = {
  /** 1-based, in the order the calls were issued (parallel calls of one round keep their call order). */
  seq: number;
  /** The tool's name as Moe called it (a workflow's tool name for a workflow). */
  tool: string;
  outcome: LedgerOutcome;
  /** Code's short label of what was acted on ('table "Peers"', "image", "xlsx"): for the Bench's record, never shown. */
  what: string;
  /**
   * The kind of thing, typed for readers that group by it: a canvas block's kind ("table", "chart"), "image", a file
   * offer's format, a filing's ask ("this", "content", "chart", "answer").
   */
  kind?: string;
  /** `confirm`: the id the analyst's page reports a canvas action by (H4, routes/moe/canvas-outcome.ts). */
  ids: {
    block?: string;
    image?: string;
    filing?: string;
    offer?: string;
    doc?: string;
    confirm?: string;
  };
  /** A picture that also went onto the canvas (generate_image). */
  onCanvas?: boolean;
  /** change_on_canvas: what it did to the block (H5: the receipt says "removed" for a removal). */
  action?: "edit" | "move" | "remove";
  /** The effect is real now (a server row exists: a placement, a drawn picture, a filing, an offer). */
  landed: boolean;
  /**
   * A failed call that threw after it could have acted (a side-effecting tool): the effect may be real. Re-running the
   * turn, or Moe trying again, could do it twice.
   */
  mayHaveLanded?: true;
  /** Why it did not happen: set on a refused or skipped entry when code knows (H4). */
  reason?: LedgerReason;
  /** How the analyst can take it back, when there is a handle (H5). */
  undo?: string;
  pass: LedgerPass;
};

/** The entry as a tool reports it: the ledger stamps `seq` and `pass` when it appends it. */
export type LedgerDraft = Omit<LedgerEntry, "seq" | "pass">;

/** In effect: done, or sent and not yet confirmed. Refused, failed and skipped actions never count as done. */
export const inEffect = (e: Pick<LedgerEntry, "outcome">): boolean =>
  e.outcome === "done" || e.outcome === "pending";

/**
 * Done and confirmed (H4): what the strip's receipts and "[Moe did: …]" say. A pending action (sent to the page, not
 * confirmed) is never claimed as done; readers that must not repeat an action (the correction, the fallback) use
 * {@link inEffect} instead.
 */
export const isDone = (e: Pick<LedgerEntry, "outcome">): boolean => e.outcome === "done";

/**
 * The turn already acted: something landed, is on its way to the page, or may have landed in a call that threw. A turn
 * that has acted cannot be run again without doing it twice (the OpenAI fallback's guard).
 */
export const hasActed = (entries: readonly LedgerEntry[]): boolean =>
  entries.some((e) => e.landed || e.outcome === "pending" || e.mayHaveLanded === true);
