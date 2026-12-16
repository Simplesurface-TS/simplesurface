/**
 * What Moe did in earlier turns of the chat (H2, 29 Oct). The turn's ledger (H1, moe-next/ledger.ts) is kept on its
 * answer as a tool call record (`moe_ledger`: how the turn ended and every entry, no migration, like edit_file's
 * outcome and a filing), and every earlier assistant turn reaches Moe prefixed with what it did, built by code from
 * those entries in the strip's own words (their content keys). A stopped or failed turn keeps that line even with no
 * prose, so Moe never does it again; a chat cut to fit says how many turns it lost.
 *
 * One renderer for every kind: canvas, pictures, offers, filings, simpledoc edits, workflows, and edit_file (whose
 * real outcome is the one the page reported, stored on its own row, routes/moe/edit-outcome.ts).
 */
import { and, eq, isNull } from "drizzle-orm";
import { inEffect, isDone, type LedgerEntry } from "@simplesurface/shared";
import type { Database } from "../db/index.js";
import { moeMessages } from "../db/schema.js";
import { withRLS } from "../db/with-rls.js";
import { defineTable, fill } from "../moe-content/store.js";
import { historyFromMessages, type HistoryNote } from "../routes/moe/harness-turn.js";
import type {
  MessageSegment,
  RunPersistContext,
  ToolCallRecord,
} from "../routes/moe/persistence.js";
import { putStepLines } from "../routes/moe/put-in-report.js";
import { answerNumbers } from "./update/material.js";
import { EDIT_CALL, earlierEdits, editOutcomeText, type EarlierEdit } from "./edit-file.js";
import { boundHistory, HISTORY_CHAR_BUDGET } from "./history-bound.js";
import { guardHistoryLines } from "./history-markers.js";
import { IMAGE_TOOL, drawnLine } from "./image.js";
import { canvasLogOf } from "./receipt.js";
import { toolLines, type PutAs } from "./tools.js";

/** How a turn ended: it answered, the analyst stopped it, or it failed (a model error, a deadline, a restart). */
export type TurnEnd = "answered" | "stopped" | "failed";

/** The tool call record a turn's ledger is kept in, on its answer (or its done line when it never answered). */
export const LEDGER_CALL = "moe_ledger";
/**
 * Moe's own markdown, kept on an answer the chat voice re-flowed (a tool call record on the message), with its
 * segments before the re-flow: the history reads Moe's own words, the chat shows the re-flow.
 */
export const ANSWER_ORIGINAL_CALL = "moe_answer_original";
/** What that record keeps: Moe's markdown, and the answer's segments made from it (its citations as session sources). */
export type AnswerOriginal = { text: string; segments: MessageSegment[] };

/** A turn's stored ledger: how it ended and every action it took, with its outcome. */
export type StoredLedger = { ended: TurnEnd; entries: LedgerEntry[] };

/** One earlier turn as the history holds it: its number in the chat (1 = the first question), what it did, how it ended. */
export type EarlierTurn = { turn: number; did: LedgerEntry[]; ended: TurnEnd };

const ENDS = new Set<string>(["answered", "stopped", "failed"]);

/** The record that keeps a turn's ledger on its message. */
export const ledgerCallRecord = (roundId: string, stored: StoredLedger): ToolCallRecord => ({
  tool_use_id: `ledger-${roundId}`,
  name: LEDGER_CALL,
  status: "completed",
  output: stored,
});

/** The ledger a message's tool calls keep, or null (none, or not one this code wrote). */
export function storedLedger(
  toolCalls: readonly { name: string; output?: unknown }[] | null | undefined
): StoredLedger | null {
  const call = (Array.isArray(toolCalls) ? toolCalls : []).find((t) => t?.name === LEDGER_CALL);
  const out = call?.output as { ended?: unknown; entries?: unknown } | null | undefined;
  if (!out || typeof out.ended !== "string" || !ENDS.has(out.ended)) return null;
  const entries = Array.isArray(out.entries)
    ? (out.entries as unknown[]).filter(
        (e): e is LedgerEntry =>
          !!e &&
          typeof e === "object" &&
          typeof (e as LedgerEntry).tool === "string" &&
          typeof (e as LedgerEntry).outcome === "string"
      )
    : [];
  return { ended: out.ended as TurnEnd, entries };
}

/**
 * The stored ledger of one message of a run: what that turn did and how it ended (null when it keeps none). The one
 * reader of the record by run and message: the retry, and the screens that show what a turn did, read it here.
 */
export async function turnLedgerOf(
  db: Database,
  ctx: RunPersistContext,
  input: { runId: string; messageId: string }
): Promise<StoredLedger | null> {
  return withRLS(db, ctx, async (tx) => {
    const [row] = await tx
      .select({ toolCalls: moeMessages.toolCalls })
      .from(moeMessages)
      // A rewound message (hidden_at) is out of the chat: its ledger is not read back.
      .where(
        and(
          eq(moeMessages.id, input.messageId),
          eq(moeMessages.runId, input.runId),
          isNull(moeMessages.hiddenAt)
        )
      )
      .limit(1);
    return storedLedger(row?.toolCalls as ToolCallRecord[] | undefined);
  });
}

/**
 * What a turn already did, read from its ledger (H1) and said in the strip's own words (their content keys): each
 * picture drawn, each file offered, each simpledoc step, and the canvas receipt once, where its last block landed. A
 * refused or failed action is not done, so it is not listed. A line said more than once is said once, with its count.
 * With `alt`, a picture's line names it (the history: "did you draw anything?" names the picture).
 * `listed` says which entries are listed: in effect (the correction's "already done", so a block sent and not yet
 * confirmed is not placed twice), or done only (H4: what Moe did, said as done, never a pending one).
 */
export function doneThisTurn(
  entries: readonly LedgerEntry[],
  alt?: (imageId: string) => string | undefined,
  listed: (e: LedgerEntry) => boolean = inEffect
): string[] {
  const done = entries.filter(listed);
  const lastCanvas = done
    .filter(
      (e) =>
        e.tool === "place_on_canvas" ||
        e.tool === "change_on_canvas" ||
        (e.tool === IMAGE_TOOL && e.onCanvas)
    )
    .at(-1);
  const steps = putStepLines();
  const log = canvasLogOf(done, listed);
  const lines: string[] = [];
  for (const e of done) {
    if (e.tool === IMAGE_TOOL) {
      const line = drawnLine(e.onCanvas === true);
      const name = e.ids.image ? alt?.(e.ids.image) : undefined;
      lines.push(name ? fill(didWords().picture, { line, alt: name }) : line);
    } else if (e.tool === "make_file") lines.push(toolLines.offered());
    else if (e.tool === "put_in_report" && e.kind && e.kind in steps)
      lines.push(steps[e.kind as PutAs]);
    // The receipt names every block, so it is said once, at the last one. A lone picture on the canvas is said by its
    // own line: the receipt joins it only beside something else on the canvas.
    if (
      e === lastCanvas &&
      (e.tool !== IMAGE_TOOL || log.placed.length + log.changed.length + log.removed.length > 1)
    )
      lines.push(toolLines.landed(log));
  }
  const counts = new Map<string, number>();
  for (const line of lines) if (line) counts.set(line, (counts.get(line) ?? 0) + 1);
  return [...counts].map(([text, n]) => (n > 1 ? `${text} (×${n})` : text));
}

/**
 * The line in front of an earlier answer: what that turn did (`{{did}}`, joined by code from the strip's own lines).
 * The items no strip line words have their own entries here (a simpledoc edit, a workflow run, the editor's report,
 * an action that failed and may have happened anyway). Bench content (prompt:history.DID).
 */
const didWords = defineTable("prompt:history.DID", {
  line: "[Moe did: {{did}}]",
  joiner: "; ",
  picture: "{{line}} ({{alt}})",
  simpledoc: "Changed the simpledoc",
  workflow: "Ran {{name}}",
  editor: "the editor's report: {{result}}",
  maybe: "{{line}}, but it may have gone through anyway",
});
/**
 * The line a turn that stopped or failed before its answer keeps instead (it has no answer to sit in front of): what
 * it had done by then, so Moe never does it again. Bench content (prompt:history.ENDED).
 */
const endedWords = defineTable("prompt:history.ENDED", {
  stopped: "[The analyst stopped this turn before the answer. By then Moe had: {{did}}]",
  failed: "[This turn failed before the answer. By then Moe had: {{did}}]",
  stopped_none: "[The analyst stopped this turn before the answer. Nothing had been done yet.]",
  failed_none: "[This turn failed before the answer. Nothing had been done yet.]",
});
/** The line at the head of a history cut to fit (`{{count}}` turns left out). Bench content (prompt:history.CUT). */
const cutWords = defineTable("prompt:history.CUT", {
  one: "[The earliest turn of this chat is not shown: it did not fit.]",
  many: "[The {{count}} earliest turns of this chat are not shown: they did not fit.]",
});

// The analyst never reads these lines, even when Moe copies one into an answer (history-markers.ts withoutMarkers).
guardHistoryLines(() => [
  didWords().line,
  ...Object.values(endedWords()),
  ...Object.values(cutWords()),
]);

/** The tools the strip's lines word; any other acting tool is a published workflow. */
const KNOWN = new Set([
  "place_on_canvas",
  "change_on_canvas",
  "make_file",
  "put_in_report",
  "edit_simpledoc",
  IMAGE_TOOL,
  EDIT_CALL,
]);

/**
 * What one turn did, as the items of `{{did}}`: the strip's lines for what is in effect, then the simpledoc edits and
 * workflow runs, the editor's report on each edit_file (the page's word, not the pending entry), and each action that
 * failed after it could have acted. Empty when the turn did nothing.
 */
function didItems(
  entries: readonly LedgerEntry[],
  edits: readonly EarlierEdit[] = [],
  alt?: (imageId: string) => string | undefined
): string[] {
  const w = didWords();
  // H4: done only. A block the page did not confirm (pending) or did not make (skipped) is not said as done.
  const items = doneThisTurn(entries, alt, isDone);
  for (const e of entries.filter(isDone)) {
    if (e.tool === "edit_simpledoc") items.push(w.simpledoc);
    else if (!KNOWN.has(e.tool)) items.push(fill(w.workflow, { name: e.what || e.tool }));
  }
  for (const e of edits) items.push(fill(w.editor, { result: editOutcomeText(e.name, e.outcome) }));
  for (const e of entries)
    if (e.outcome === "failed" && e.mayHaveLanded)
      items.push(fill(w.maybe, { line: toolLines.failed(e.tool).text }));
  return items;
}

type Msg = Parameters<typeof historyFromMessages>[0][number];

const isText = (s: { type: string }) =>
  s.type === "text" && !!(s as { text?: string }).text?.trim();

/** Moe's own segments for an answer the voice re-flowed (null for any other message, or an older record). */
function ownSegments(m: Msg): MessageSegment[] | null {
  if (m.role !== "assistant") return null;
  const rec = (m.toolCalls ?? []).find((t) => t.name === ANSWER_ORIGINAL_CALL);
  const segs = (rec?.output as { segments?: unknown } | null | undefined)?.segments;
  return Array.isArray(segs) && segs.length ? (segs as MessageSegment[]) : null;
}

/**
 * The note in front of each earlier turn, by the index of the message it sits on: the turn's answer, or, when it
 * stopped or failed before one, the message that keeps its ledger. A turn's edit_file results join its line.
 */
function turnNotes(messages: readonly Msg[]): Map<number, HistoryNote> {
  const out = new Map<number, HistoryNote>();
  let turn = 0;
  let start = 0;
  const close = (end: number) => {
    const group = messages.slice(start, end).map((m, k) => ({ m, i: start + k }));
    const answers = group.filter(({ m }) => m.role === "assistant");
    if (!answers.length) return;
    const ledgers = answers.flatMap(({ m, i }) => {
      const l = storedLedger(m.toolCalls);
      return l ? [{ l, i }] : [];
    });
    const entries = ledgers.flatMap(({ l }) => l.entries);
    const ended: TurnEnd = ledgers.at(-1)?.l.ended ?? "answered";
    // edit_file's report is on its own row (no text); a turn's entry for it stays pending, so the report speaks.
    const edits = earlierEdits(
      answers.filter(({ m }) => !m.segments.some(isText)).map(({ m }) => m)
    );
    const ledgerEntries = entries.filter((e) => e.tool !== EDIT_CALL);
    const withText = answers.filter(({ m }) => m.segments.some(isText)).at(-1);
    const at = withText?.i ?? (entries.length ? ledgers.at(-1)!.i : -1);
    if (at < 0) return;
    const images = new Map<string, string>();
    for (const { m } of answers)
      for (const s of m.segments as readonly { type: string; imageId?: string; alt?: string }[])
        if (s.type === "image" && s.imageId && s.alt?.trim()) images.set(s.imageId, s.alt.trim());
    const items = didItems(ledgerEntries, edits, (id) => images.get(id));
    const w = didWords();
    const did = items.join(w.joiner);
    let text = "";
    if (!withText && ended !== "answered") {
      const e = endedWords();
      text = did
        ? fill(ended === "stopped" ? e.stopped : e.failed, { did })
        : ended === "stopped"
          ? e.stopped_none
          : e.failed_none;
    } else if (did) text = fill(w.line, { did });
    if (!text) return;
    out.set(at, {
      text,
      ...(entries.length ? { did: { turn, did: entries, ended } } : {}),
    });
  };
  messages.forEach((m, i) => {
    if (m.role !== "user") return;
    close(i);
    turn += 1;
    start = i;
  });
  close(messages.length);
  return out;
}

/**
 * Earlier turns for the harness: each question and answer (Moe's own words, its citations as `citeIds` gives them),
 * every answer prefixed with what its turn did, and a turn that stopped or failed before answering kept as what it had
 * done by then. Each answer that carries a ledger keeps it (`did`) for the bound below.
 */
export function earlierHistory(
  messages: readonly Msg[],
  citeIds?: ReadonlyMap<string, string>
): HistoryItem[] {
  // An answer reads in Moe's own words, and keeps the card or job it carried (the re-flow's record holds text only).
  const own = messages.map((m) => {
    const segs = ownSegments(m);
    return segs
      ? { ...m, segments: [...segs, ...m.segments.filter((s) => FILE_SEGMENTS.has(s.type))] }
      : m;
  });
  // Numbered as the chat stored them (answerNumbers), the same numbers the outline's `from.answers` reads.
  return historyFromMessages(own, citeIds, turnNotes(messages), answerNumbers(messages));
}

const FILE_SEGMENTS: ReadonlySet<string> = new Set(["file_offer", "file_job"]);

/** One earlier message as the harness reads it; an answer whose turn kept a ledger carries it. */
export type HistoryItem = { role: "user" | "assistant"; text: string; did?: EarlierTurn };

/** The history a turn sends, cut to fit, and what Moe can know of it. */
export type BoundEarlier = {
  /** The messages sent, newest last; the head says how many turns were cut, when any were. */
  history: { role: "user" | "assistant"; text: string }[];
  /** The kept turns that did something, oldest first (MoeSituation's `history.earlier`). */
  earlier: EarlierTurn[];
  turnsKept: number;
  turnsCut: number;
  /** The newest turn alone is over the budget: nothing is sent (the chat says this chat is too long). */
  tooLong: boolean;
};

/**
 * The newest earlier turns that fit (history-bound.ts), with one line at the head when older ones were left out, so
 * Moe knows it cannot see them. When the kept history opens on an answer, the line is the analyst's side of it.
 */
export function boundEarlier(
  history: readonly HistoryItem[],
  maxChars = HISTORY_CHAR_BUDGET
): BoundEarlier {
  const bounded = boundHistory(
    history.filter((m) => m.text.trim()),
    maxChars
  );
  const kept = bounded.history;
  const dropped = history.filter((m) => m.text.trim()).slice(0, bounded.dropped);
  const turnsCut = bounded.tooLong ? 0 : dropped.filter((m) => m.role === "user").length;
  const out = kept.map((m) => ({ role: m.role, text: m.text }));
  if (turnsCut > 0) {
    const w = cutWords();
    const line = turnsCut === 1 ? w.one : fill(w.many, { count: String(turnsCut) });
    if (out[0]?.role === "user") out[0] = { role: "user", text: `${line}\n\n${out[0].text}` };
    else out.unshift({ role: "user", text: line });
  }
  return {
    history: out,
    earlier: kept.flatMap((m) => (m.did ? [m.did] : [])),
    turnsKept: kept.filter((m) => m.role === "user").length,
    turnsCut,
    tooLong: bounded.tooLong,
  };
}
