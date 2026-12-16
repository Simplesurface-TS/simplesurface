// The Bench's reads of the live turn box (H6): Check a run's "What Moe knew" and "What Moe did", and "Make an eval from
// this turn". Through the admin handle (moe_run_steps is admin-only; the answer is read beside it).
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import {
  RECEIPT_CALL,
  TURN_BOX_SEQ,
  type BenchBoxTurn,
  type BenchCase,
  type BenchExpectation,
  type BenchSet,
  type BenchTurnBoxResponse,
  type ReceiptLine,
  type TurnBox,
} from "@simplesurface/shared";
import type { Database } from "../../db/index.js";
import { moeMessages, moeRunSteps } from "../../db/schema.js";
import { ANSWER_ORIGINAL_CALL, storedLedger } from "../../moe-next/history-did.js";
import { claimMismatches } from "./claim-mismatch.js";
import { readSegments } from "./load.js";

/** The box row's value, read defensively (jsonb); null when the turn kept none. */
export async function readTurnBox(
  db: Database,
  runId: string,
  roundId: string
): Promise<TurnBox | null> {
  const [row] = await db
    .select({ output: moeRunSteps.output })
    .from(moeRunSteps)
    .where(
      and(
        eq(moeRunSteps.runId, runId),
        eq(moeRunSteps.roundId, roundId),
        eq(moeRunSteps.seq, TURN_BOX_SEQ)
      )
    )
    .limit(1);
  const box = (row?.output as { box?: unknown } | null | undefined)?.box as TurnBox | undefined;
  return box && typeof box === "object" && box.v === 1 ? box : null;
}

/** A chat's turns that kept a box, oldest first (the turn picker, on any service, a live chat included). */
export async function boxTurnsOf(db: Database, runId: string): Promise<BenchBoxTurn[]> {
  const rows = await db
    .select({
      roundId: moeRunSteps.roundId,
      workspaceId: moeRunSteps.workspaceId,
      startedAt: moeRunSteps.startedAt,
      ms: moeRunSteps.ms,
      ask: sql<string | null>`${moeRunSteps.output} -> 'box' ->> 'ask'`,
      ended: sql<string | null>`${moeRunSteps.output} -> 'box' -> 'did' ->> 'ended'`,
    })
    .from(moeRunSteps)
    .where(and(eq(moeRunSteps.runId, runId), eq(moeRunSteps.seq, TURN_BOX_SEQ)))
    .orderBy(asc(moeRunSteps.startedAt));
  return rows.map((r) => ({
    roundId: r.roundId,
    workspaceId: r.workspaceId,
    ask: r.ask ?? "",
    startedAt: new Date(r.startedAt).toISOString(),
    ms: r.ms,
    ended: r.ended === "answered" || r.ended === "stopped" || r.ended === "failed" ? r.ended : null,
  }));
}

type ToolCall = { name?: string; output?: unknown };

/** The answer as Moe wrote it (its original, when the voice re-flowed it), and what the message keeps of the turn. */
async function answerOf(db: Database, runId: string, roundId: string) {
  const [msg] = await db
    .select({ segments: moeMessages.segments, toolCalls: moeMessages.toolCalls })
    .from(moeMessages)
    .where(
      and(
        eq(moeMessages.runId, runId),
        eq(moeMessages.roundId, roundId),
        eq(moeMessages.role, "assistant"),
        // A rewound answer (hidden_at) is out of the chat: its words are not tested against the ledger, and the box's
        // own ledger stands in.
        isNull(moeMessages.hiddenAt)
      )
    )
    .orderBy(desc(moeMessages.sequenceNum))
    .limit(1);
  if (!msg) return null;
  const calls = (Array.isArray(msg.toolCalls) ? msg.toolCalls : []) as ToolCall[];
  const original = calls.find((c) => c?.name === ANSWER_ORIGINAL_CALL)?.output as
    | { text?: unknown }
    | undefined;
  const receipt = calls.find((c) => c?.name === RECEIPT_CALL)?.output as
    | { lines?: unknown }
    | undefined;
  return {
    text: typeof original?.text === "string" ? original.text : readSegments(msg.segments).text,
    ledger: storedLedger(calls as { name: string; output?: unknown }[]),
    receipt: Array.isArray(receipt?.lines) ? (receipt.lines as ReceiptLine[]) : null,
  };
}

/**
 * One turn's box and what it did: the ledger and receipt as saved on its answer (the box's when the answer keeps
 * none), and the warn-only claim mismatches between the answer's prose and that ledger. Null: nothing of the turn.
 */
export async function turnBoxOf(
  db: Database,
  runId: string,
  roundId: string
): Promise<BenchTurnBoxResponse | null> {
  const [box, answer] = await Promise.all([
    readTurnBox(db, runId, roundId),
    answerOf(db, runId, roundId),
  ]);
  if (!box && !answer) return null;
  const entries = answer?.ledger?.entries ?? box?.did.entries ?? [];
  return {
    runId,
    roundId,
    box,
    did: {
      ended: answer?.ledger?.ended ?? box?.did.ended ?? null,
      entries,
      receipt: answer?.receipt ?? box?.did.receipt ?? [],
      mismatches: answer?.text ? claimMismatches(answer.text, entries) : [],
    },
  };
}

/* ───────────────────────── make an eval from this turn ───────────────────────── */

/** The checks a case made from a turn starts with; the admin adds the ones that say what should have happened. */
const FROM_TURN_EXPECT: BenchExpectation[] = [
  { type: "answered" },
  { type: "no_error_residue" },
  { type: "no_raw_markers" },
];

/** A case id from the turn: "turn-<first 8 of its round>", with a count when the set already has one. */
function caseIdFor(set: BenchSet, roundId: string): string {
  const base = `turn-${roundId.slice(0, 8).toLowerCase()}`;
  const ids = new Set(set.cases.map((c) => c.id));
  if (!ids.has(base)) return base;
  let n = 2;
  while (ids.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

/**
 * The case a turn's box seeds: its canvas (open or closed, with its blocks) and screen, replayed by the runner; the
 * chat's pictures, files and earlier turns with what each did, kept for whoever reads or grades it. One turn: the
 * recorded ask.
 */
function caseFromBox(
  box: TurnBox,
  at: { runId: string; roundId: string; set: BenchSet }
): BenchCase {
  const s = box.knew?.situation ?? null;
  return {
    id: caseIdFor(at.set, at.roundId),
    title: `From a recorded turn: ${box.ask.slice(0, 80)}`,
    seed: {
      from: { runId: at.runId, roundId: at.roundId, contentVersion: box.content.version },
      ...(s
        ? {
            canvas: { open: s.screen.canvasOpen, blocks: s.inventory.canvas.blocks },
            screen: { docPanelOpen: s.screen.docPanelOpen },
            images: s.inventory.images,
            files: s.inventory.files.map((f) => ({ name: f.name, format: f.format })),
            history: s.history.earlier.map((e) => ({
              turn: e.turn,
              ask: e.ask,
              ended: e.ended,
              did: e.did as unknown as Record<string, unknown>[],
            })),
          }
        : {}),
    },
    turns: [{ ask: box.ask.slice(0, 4000) || "(no ask recorded)", expect: FROM_TURN_EXPECT }],
  };
}

/** The set with the turn's case added at the end. */
export function withCaseFrom(
  set: BenchSet,
  box: TurnBox,
  at: { runId: string; roundId: string }
): { set: BenchSet; caseId: string } {
  const c = caseFromBox(box, { ...at, set });
  return { set: { ...set, cases: [...set.cases, c] }, caseId: c.id };
}
