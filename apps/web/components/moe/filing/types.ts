/**
 * What a chat message carries for filing (smart update, add-first): the state of the filing under an answer
 * (`ChatMessage.filing`) and the next questions of an answer no filing gave any for (`ChatMessage.answerNext`). Each
 * carries a `key` so a later step (the filing finished, an answer was given) updates exactly that message.
 */
import type { Filing, MakeChip } from "@simplesurface/shared";
import { isSheetChange, turnHasLiveEntries, turnTakenBack } from "./turn";

/** The tool-call name a stored filing has on the thread (`moe_messages.tool_calls`). */
export const FILING_TOOL = "moe_file";

/**
 * Moe's tool that puts an answer, or content it writes, into the report (#96): its live result carries the filing and
 * the answer it is for.
 */
export const PUT_IN_REPORT_TOOL = "put_in_report";

/** Moe's tool that changes what the simpledoc holds: its live result carries the edit, stored as a filing. */
export const EDIT_SIMPLEDOC_TOOL = "edit_simpledoc";

/** Moe's tool that changes a simplesheet: its live result carries the change, stored as a filing, with Undo. */
export const EDIT_SIMPLESHEET_TOOL = "edit_simplesheet";

export type FilingState =
  /** The message is being considered; nothing is shown yet. */
  | { kind: "pending"; key: string }
  /** "Adding to the simpledoc…" */
  | { kind: "filing"; key: string }
  /** The filing landed (or was stored earlier): the filed line, the question, the off-plan offer, the next links. */
  | {
      kind: "filed";
      key: string;
      filing: Filing;
      /** The turn's earlier filings, oldest first (`filing` is the latest): one turn is one line, see `turn.ts`. */
      earlier?: Filing[];
      /** A call on this filing is in flight (an answer was picked, Undo was pressed). */
      busy?: boolean;
      /** A quiet line under the filed line: why Undo or an answer did not go through. */
      notice?: string;
      /** Set when this was "Add to simpledoc" on one answer: "Try again" asks for the same answer. */
      forceMessageId?: string;
      /** The nudge in the lead line, answered in this chat (release #73). */
      nudgeChoice?: "accepted" | "declined";
    }
  /** A one-line note: why an explicit "Add to simpledoc" or /update added nothing. */
  | { kind: "note"; key: string; text: string }
  /** The request itself failed: one line with the reason and "Try again". */
  | { kind: "failed"; key: string; reason: string; forceMessageId?: string };

/** The id that names an answer to the API: its uuid, its sequence number, or "the newest". */
export function forceIdFor(msg: {
  messageId?: string;
  sequenceNum?: number;
  isNewest: boolean;
}): string | undefined {
  if (msg.messageId) return msg.messageId;
  if (msg.sequenceNum !== undefined) return `seq:${msg.sequenceNum}`;
  return msg.isNewest ? "latest" : undefined;
}

/**
 * The next questions under an answer no filing gave any for ("Next steps"): written by Moe with its answer
 * and saved on the thread state before the run completed, so the finished answer and a reload read the same ones.
 */
export type AnswerNext = {
  key: string;
  /** The answer's saved message id. */
  messageId: string;
  /** At most three. */
  next: string[];
  /** The one step that turns the answer into something (add to the simpledoc, a deck, a spreadsheet), when Moe wrote one. */
  make?: MakeChip | undefined;
};

/** True when the filing has something to show. Nothing fits and nothing is new: no line at all. */
export function filingHasContent(filing: Filing): boolean {
  return (
    filing.entries.length > 0 ||
    filing.question !== null ||
    filing.offPlan !== null ||
    Boolean(filing.notAdded) ||
    filing.notFiled !== null ||
    (filing.notes?.length ?? 0) > 0 ||
    filing.next.length > 0 ||
    Boolean(filing.nudge) ||
    filing.undone ||
    isSheetChange(filing)
  );
}

/** Moe is asking (a figure clash or an off-plan detour waits for an answer): only the question shows under the turn. */
export function filingAsks(state: FilingState | undefined): boolean {
  if (state?.kind !== "filed" || turnTakenBack(state)) return false;
  const f = state.filing;
  return (
    (f.question !== null && f.question.answer === null) ||
    (f.offPlan !== null && f.offPlan.answer === null)
  );
}

/** The answer has a filed line ("Added to …"): "Add to simpledoc" is then not on its byline. */
export function filingIsFiled(state: FilingState | undefined): boolean {
  return state?.kind === "filed" && turnHasLiveEntries(state);
}
