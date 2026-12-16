/**
 * Filing — where filings and the thread's report state live: on the thread's own messages, no new table
 * (LEAD-CONTRACT.md Appendix F, "Storage and access").
 *
 *   assistant message  segments []  tool_calls [{tool_use_id: filingId, name: "moe_file", status: "completed",
 *                                                 output: <Filing>, input: <FilingInternals>}]
 *   assistant message  segments []  tool_calls [{tool_use_id: "moe_file_state:<runId>", name: "moe_file_state",
 *                                                 output: {documentId, exploring, offPlanMuted,
 *                                                          consumedThroughSeq, nudges, facts,
 *                                                          answerNext, answerReplies}}]
 *
 * One message per filing; an answer or an undo rewrites that same entry. The filing id carries its thread id
 * (`fil-<runId>-<8 hex>`), so GET /moe/file/:filingId finds the message without a scan. The web folds a
 * filing-only message (no segments, one moe_file tool call) under the answer before it; a state message has no
 * segments either and is never shown.
 */
import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Database } from "../../db/index.js";
import { withRLS } from "../../db/with-rls.js";
import { sanitizeForJsonb } from "../../lib/sanitize-jsonb.js";
import {
  appendMessage,
  appendTurnMessage,
  type RunPersistContext,
  type TurnOwner,
} from "./persistence.js";
import {
  moeWorkspaceFactsSchema,
  nudgeRecordSchema,
  type AnswerReplies,
  type Filing,
  type MoeWorkspaceFacts,
  type NudgeRecord,
} from "@simplesurface/shared";
import {
  EMPTY_INTERNALS,
  type FilingInternals,
  type StoredFiling,
} from "../../moe-next/filing/engine.js";
import {
  FILE_STATE_TOOL,
  FILE_TOOL,
  textOf,
  type ThreadMessage,
} from "../../moe-next/update/material.js";
import { loadThreadMessages, type ThreadMessageRow } from "./update-store.js";
import type { AnswerChips } from "../../moe-next/chips.js";
import type { HeldAnswer } from "../../moe-next/put-in-report.js";
import { MAKE_CHIP_KINDS, type MakeChip } from "@simplesurface/shared";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function newFilingId(runId: string): string {
  return `fil-${runId}-${randomBytes(4).toString("hex")}`;
}

/** An edit of the simpledoc (edit_simpledoc) is stored as a filing; its id says so, so the editor offers Undo on it. */
export function newEditId(runId: string): string {
  return `edit-${runId}-${randomBytes(4).toString("hex")}`;
}

export function runIdOfFiling(filingId: string): string | null {
  const m = /^(?:fil|edit)-([0-9a-f-]{36})-[0-9a-f]{8}$/i.exec(filingId);
  return m && UUID.test(m[1]!) ? m[1]! : null;
}

/* ───────────────────────── the thread's report state ───────────────────────── */

export type ThreadFileState = {
  /** The thread's report (the simple.doc filings go into), once there is one. */
  documentId: string | null;
  /** "Just exploring" (threads from before 14 Oct): Moe never nudges, until a report is made. */
  exploring: boolean;
  /** "Keep it in the chat": no off-plan offer until a filing lands in the plan. */
  offPlanMuted: boolean;
  /**
   * The newest answer any filing has covered, whatever came of it (filed, off the plan, nothing fits), and every
   * older one. Covered answers are never material again; only "Add to report" brings one back.
   */
  consumedThroughSeq: number;
  /** Nudges shown in this thread and what came of them: the nudge budget is applied from these (filing/lead.ts). */
  nudges: NudgeRecord[];
  /** The workspace facts the app sent with the newest question: the filing's briefing reads them. */
  facts: StoredFacts | null;
  /**
   * "Next steps" under the newest answer: the follow-ups Moe wrote with it (moe-next/chips.ts
   * `next_questions`), saved by the turn before run:completed; the live chat and a reload read them here. Older threads
   * hold the ones the removed next-questions call wrote, read the same way.
   */
  answerNext: AnswerNext | null;
  /**
   * "Reply with" under the newest answer: the replies Moe wrote with it (chips.ts `reply_with`), never with
   * `answerNext` for the same answer. Older threads hold the ones the removed replies call wrote.
   */
  answerReplies: AnswerReplies | null;
  /**
   * R2b (5 Dec walk): the answer a put_in_report `answer` call named when it was sent back to ask the analyst where it
   * goes, and the question of that turn. The call again in the next turn files that answer (put-in-report.ts
   * heldAnswerSeq). Absent until one is held; null once it is used or filed.
   */
  heldAnswer?: HeldAnswer | null;
};

export type AnswerNext = { messageId: string; next: string[]; make?: MakeChip };

/** The run request's `workspace` facts, with the open document and when they were sent. */
export type StoredFacts = MoeWorkspaceFacts & { activeDocumentId: string | null; at: string };

export const EMPTY_STATE: ThreadFileState = {
  documentId: null,
  exploring: false,
  offPlanMuted: false,
  consumedThroughSeq: 0,
  nudges: [],
  facts: null,
  answerNext: null,
  answerReplies: null,
};

/** Chips kept per answer at most: the top of setting:voice.max_replies (0–5). */
const CHIPS_STORED_MAX = 5;

const strings = (v: unknown, max: number, len: number): string[] | null =>
  Array.isArray(v)
    ? v
        .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        .map((x) => x.slice(0, len))
        .slice(0, max)
    : null;

function makeChipOf(v: unknown): MakeChip | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const kind = MAKE_CHIP_KINDS.find((k) => k === o.kind);
  return kind && typeof o.text === "string" && o.text.trim()
    ? { kind, text: o.text.slice(0, 200) }
    : null;
}

function answerNextOf(v: unknown): AnswerNext | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const next = strings(o.next, CHIPS_STORED_MAX, 200) ?? [];
  const make = makeChipOf(o.make);
  return typeof o.messageId === "string" && UUID.test(o.messageId) && (next.length || make)
    ? { messageId: o.messageId, next, ...(make ? { make } : {}) }
    : null;
}

function answerRepliesOf(v: unknown): AnswerReplies | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const replies = strings(o.replies, CHIPS_STORED_MAX, 200);
  return typeof o.messageId === "string" && UUID.test(o.messageId) && replies?.length
    ? { messageId: o.messageId, replies }
    : null;
}

function factsOf(v: unknown): StoredFacts | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const facts = moeWorkspaceFactsSchema.safeParse(o);
  if (!facts.success) return null;
  return {
    ...facts.data,
    activeDocumentId:
      typeof o.activeDocumentId === "string" && UUID.test(o.activeDocumentId)
        ? o.activeDocumentId
        : null,
    at: typeof o.at === "string" ? o.at : "",
  };
}

function heldAnswerOf(v: unknown): { heldAnswer?: HeldAnswer } {
  if (!v || typeof v !== "object") return {};
  const { seq, askedAt } = v as Record<string, unknown>;
  return Number.isInteger(seq) && Number.isInteger(askedAt)
    ? { heldAnswer: { seq: seq as number, askedAt: askedAt as number } }
    : {};
}

export type FoundState = { messageId: string | null; state: ThreadFileState };

/** The state from the thread's messages (the newest state message wins; none = the empty state). */
export function stateOf(messages: ThreadMessageRow[]): FoundState {
  let out: FoundState = { messageId: null, state: EMPTY_STATE };
  for (const m of messages) {
    const call = m.toolCalls.find((t) => t.name === FILE_STATE_TOOL);
    if (!call) continue;
    const o = (call.output ?? {}) as Partial<ThreadFileState>;
    out = {
      messageId: m.id,
      state: {
        documentId:
          typeof o.documentId === "string" && UUID.test(o.documentId) ? o.documentId : null,
        exploring: !!o.exploring,
        offPlanMuted: !!o.offPlanMuted,
        consumedThroughSeq:
          typeof o.consumedThroughSeq === "number" && o.consumedThroughSeq > 0
            ? o.consumedThroughSeq
            : 0,
        nudges: Array.isArray(o.nudges)
          ? o.nudges.flatMap((n) => {
              const r = nudgeRecordSchema.safeParse(n);
              return r.success ? [r.data] : [];
            })
          : [],
        facts: factsOf(o.facts),
        answerNext: answerNextOf(o.answerNext),
        answerReplies: answerRepliesOf(o.answerReplies),
        ...heldAnswerOf(o.heldAnswer),
      },
    };
  }
  return out;
}

export async function saveState(
  db: Database,
  ctx: RunPersistContext,
  runId: string,
  found: FoundState,
  state: ThreadFileState
): Promise<FoundState> {
  if (found.messageId) {
    // Only the fields this caller changed: a caller holding an older copy never undoes another's change.
    const changed = Object.fromEntries(
      Object.entries(state).filter(([k, v]) => found.state[k as keyof ThreadFileState] !== v)
    );
    if (!Object.keys(changed).length) return { messageId: found.messageId, state };
    const patch = JSON.stringify(sanitizeForJsonb(changed));
    await withRLS(db, ctx, (tx) =>
      tx.execute(
        sql`UPDATE moe_messages
            SET tool_calls = jsonb_set(tool_calls, '{0,output}', coalesce(tool_calls->0->'output', '{}'::jsonb) || ${patch}::jsonb)
            WHERE id = ${found.messageId} AND tool_calls->0->>'name' = ${FILE_STATE_TOOL}`
      )
    );
    return { messageId: found.messageId, state };
  }
  const row = await appendMessage(db, ctx, {
    runId,
    role: "assistant",
    segments: [],
    toolCalls: [
      {
        tool_use_id: `${FILE_STATE_TOOL}:${runId}`,
        name: FILE_STATE_TOOL,
        status: "completed",
        output: state,
      },
    ],
  });
  return { messageId: row.id, state };
}

/**
 * The chips Moe wrote with its answer (moe-next/chips.ts), onto the thread state for that answer: `reply_with` becomes
 * `answerReplies`, `next_questions` becomes `answerNext`, and the other is cleared, so the chat never shows both. No
 * chips clears both. Read again first, as put_in_report or the turn's facts may have written the state since.
 */
export async function saveAnswerChips(
  db: Database,
  ctx: RunPersistContext,
  runId: string,
  messageId: string,
  chips: AnswerChips | null
): Promise<void> {
  const found = stateOf(await loadThreadMessages(db, ctx, runId));
  // Nothing to save and nothing to clear: no state message is made for it.
  if (!chips && !found.state.answerReplies && !found.state.answerNext) return;
  await saveState(db, ctx, runId, found, {
    ...found.state,
    answerReplies: chips?.kind === "reply_with" ? { messageId, replies: chips.items } : null,
    answerNext:
      chips?.kind === "next_questions"
        ? { messageId, next: chips.items, ...(chips.make ? { make: chips.make } : {}) }
        : null,
  });
}

/**
 * Which report a filing the analyst asked for goes into (LEAD-CONTRACT.md Appendix F §1, §6): the thread's report once
 * it has one, else the simple.doc open in the editor (which becomes the report); nothing when there is no report.
 * Moe's put_in_report first asks Moe whether new work belongs in the open one (put-in-report.ts placeOf, 11 Nov), and
 * passes no open document when it starts a new one.
 */
export function fileTarget(
  state: ThreadFileState,
  openDocumentId: string | null
): { documentId: string; adopt: boolean } | null {
  const documentId = state.documentId ?? openDocumentId;
  if (!documentId) return null;
  return { documentId, adopt: !state.documentId };
}

/**
 * The simpledoc a DOCX is made from (11 Nov): the one the analyst attached to their message, when they attached exactly
 * one (of the workspace, not empty: the caller reads that), else the chat's own (or the one open beside it). Attaching
 * a document says which one they mean; it never becomes the chat's simpledoc.
 */
export function docxSource(
  chatDocumentId: string | null,
  attachedSimpledocs: readonly string[]
): string | null {
  const attached = [...new Set(attachedSimpledocs)];
  return attached.length === 1 ? attached[0]! : chatDocumentId;
}

/* ───────────────────────── filings ───────────────────────── */

export type FoundFiling = { messageId: string; runId: string; stored: StoredFiling };

function storedOf(call: { output?: unknown; input?: unknown }): StoredFiling | null {
  const filing = call.output as Filing | undefined;
  if (!filing || typeof filing !== "object" || typeof filing.id !== "string") return null;
  const internals = (call.input ?? {}) as Partial<FilingInternals>;
  return { filing, internals: { ...EMPTY_INTERNALS, ...internals } };
}

/** Every filing stored on the thread, oldest first. */
export function filingsOf(messages: ThreadMessageRow[]): FoundFiling[] {
  const out: FoundFiling[] = [];
  for (const m of messages) {
    const call = m.toolCalls.find((t) => t.name === FILE_TOOL);
    if (!call) continue;
    const stored = storedOf(call);
    if (stored) out.push({ messageId: m.id, runId: stored.filing.threadId, stored });
  }
  return out;
}

/**
 * Stores a filing on the thread. `owner`: the running turn that filed it (persistence.ts TurnOwner); once another turn
 * owns the chat the filing is stored hidden, so its Undo record is kept and nothing shows under the next question.
 */
export async function appendFiling(
  db: Database,
  ctx: RunPersistContext,
  runId: string,
  stored: StoredFiling,
  owner?: TurnOwner
): Promise<{ id: string; sequenceNum: number; hidden: boolean } | null> {
  return appendTurnMessage(db, ctx, {
    ...(owner ? { owner } : {}),
    runId,
    role: "assistant",
    segments: [],
    toolCalls: [
      {
        tool_use_id: stored.filing.id,
        name: FILE_TOOL,
        status: "completed",
        input: stored.internals,
        output: stored.filing,
      },
    ],
  });
}

/** Rewrites a filing's entry in place (an answer, an undo). */
export async function updateFiling(
  db: Database,
  ctx: RunPersistContext,
  messageId: string,
  stored: StoredFiling
): Promise<void> {
  const filing = JSON.stringify(sanitizeForJsonb(stored.filing));
  const internals = JSON.stringify(sanitizeForJsonb(stored.internals));
  await withRLS(db, ctx, (tx) =>
    tx.execute(
      sql`UPDATE moe_messages
          SET tool_calls = jsonb_set(jsonb_set(tool_calls, '{0,output}', ${filing}::jsonb), '{0,input}', ${internals}::jsonb)
          WHERE id = ${messageId} AND tool_calls->0->>'name' = ${FILE_TOOL}`
    )
  );
}

/**
 * A filing by id, with the thread's messages as the chat shows them. A filing on a message a rewind took out is still
 * found: the chat keeps its Undo ("Changes kept from rewound turns"). The messages returned (what an answer to it
 * reads) never include rewound ones.
 */
export async function findFiling(
  db: Database,
  ctx: RunPersistContext,
  filingId: string
): Promise<(FoundFiling & { messages: ThreadMessageRow[]; hidden: boolean }) | null> {
  const runId = runIdOfFiling(filingId);
  if (!runId) return null;
  const all = await loadThreadMessages(db, ctx, runId, { includeHidden: true });
  const found = filingsOf(all).find((f) => f.stored.filing.id === filingId);
  if (!found) return null;
  const visible = all.filter((m) => !m.hidden);
  return {
    ...found,
    messages: visible,
    hidden: !visible.some((m) => m.id === found.messageId),
  };
}

/* ───────────────────────── what the next filing reads ───────────────────────── */

/**
 * The newest answer already covered: the thread's marker (every filing that did not fail moves it, whatever came of
 * it; "Add to report" and "Use as the report's parts" to the answer they name), and for filings stored before the
 * marker existed, their material (a stored forced or failed filing adds nothing there).
 */
export function lastFilingSeq(
  filings: FoundFiling[],
  state: ThreadFileState = EMPTY_STATE
): number {
  let seq = state.consumedThroughSeq;
  for (const { stored } of filings) {
    const f = stored.filing;
    if (stored.internals.forced) continue;
    if (f.notFiled && !f.entries.length && !f.question) continue;
    seq = Math.max(seq, stored.internals.materialThroughSeq);
  }
  return seq;
}

/**
 * Whether the next filing may offer a detour (LEAD-CONTRACT.md Appendix F §5): not when the previous filing was already
 * off-plan, and not after "Keep it in the chat" until a filing lands in the plan.
 */
export function mayOfferOffPlan(filings: FoundFiling[], documentId: string): boolean {
  const mine = filings.filter((f) => f.stored.filing.documentId === documentId);
  const prev = mine[mine.length - 1];
  if (prev && (prev.stored.filing.offPlan || prev.stored.internals.offPlan)) return false;
  for (let i = mine.length - 1; i >= 0; i--) {
    const f = mine[i]!.stored.filing;
    if (f.offPlan?.answer === "chat") return false;
    if (f.entries.length) return true;
  }
  return true;
}

/**
 * `forceMessageId` as the web sends it: a message uuid, `seq:<n>`, or `latest` (the newest assistant answer).
 * The answer's sequence number, null for an unknown message, or "invalid" for any other form.
 */
export function resolveForceMessage(
  messages: ThreadMessage[] | ThreadMessageRow[],
  forceMessageId: string
): number | null | "invalid" {
  const answers = (messages as ThreadMessageRow[]).filter(
    (m) => m.role === "assistant" && textOf(m)
  );
  if (forceMessageId === "latest") {
    const last = answers.reduce<ThreadMessageRow | null>(
      (best, m) => (!best || m.sequenceNum > best.sequenceNum ? m : best),
      null
    );
    return last ? last.sequenceNum : null;
  }
  const seq = /^seq:(\d{1,9})$/.exec(forceMessageId);
  if (seq) {
    const n = Number(seq[1]);
    return answers.some((m) => m.sequenceNum === n) ? n : null;
  }
  if (UUID.test(forceMessageId)) {
    const m = answers.find((x) => x.id === forceMessageId);
    return m ? m.sequenceNum : null;
  }
  return "invalid";
}
