/**
 * Evals of an admin's drafts (design §5): advisory, driven from the bench tab, stored on the server so a reload
 * resumes at the first ungraded step.
 *
 * 1. startEval picks up to `n` recorded turns from bench chats whose first user message matches the source chat's,
 *    newest first, and stores the plan.
 * 2. The web replays each item per arm (`draft` with content:"draft", `live` too when mode=both) in bench workspaces.
 * 3. gradeEvalTurn grades one replayed turn the way /grade does, appends the result and the spend, and caps.
 * 4. evalView returns the counts per arm and every reply, with the recorded replies in the plan.
 *
 * No model is called here: the replays are the web's, grading is code.
 */

import { and, asc, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import {
  EVAL_DOCUMENT_MAX_CHARS,
  EVAL_WORKSPACE_RE,
  evalCostDiff,
  type EvalArmDocument,
  type BenchExpectation,
  type EvalArmCount,
  type EvalPlanItem,
  type EvalResponse,
  type EvalResultRow,
  type EvalStatus,
  type EvalSummary,
  type EvalTurnBody,
  type StartEvalBody,
  type TurnContentRecord,
} from "@simplesurface/shared";
import type { Database } from "../db/index.js";
import {
  moeBenchResults,
  moeContentDrafts,
  moeContentEvals,
  moeMessages,
  moeRunSteps,
  moeRuns,
  users,
  workspaces,
  type MoeContentEvalRow,
} from "../db/schema.js";
import { BENCH_WORKSPACE_PREFIX } from "../evals/bench/flag.js";
import { grade } from "../evals/bench/grade.js";
import { extrasFor } from "../evals/bench/judge.js";
import { loadGradeInput, readSegments } from "../evals/bench/load.js";
import { filingPartsOf, recordRefs } from "../evals/bench/records.js";
import { fitTexts } from "../moe-next/filing/doc-parts.js";
import { getBenchSet } from "../evals/bench/sets/index.js";
import { draftSetHash, latestVersionNumber } from "./service.js";
import { draftScope } from "./scope.js";
import { contentStoreOn, withContentScope } from "./store.js";

/** The expectations of a replayed turn whose source turn has no bench case. */
export const DEFAULT_EVAL_EXPECT: BenchExpectation[] = [
  { type: "voice_clean" },
  { type: "no_error_residue" },
  { type: "no_raw_markers" },
  { type: "no_broken_grammar" },
  { type: "point_first" },
];

/** Eval workspaces are bench workspaces too; they never feed another eval's plan. */
export const EVAL_WORKSPACE_PREFIX = `${BENCH_WORKSPACE_PREFIX}eval `;
const REPLY_MAX_BYTES = 8 * 1024;

const clip = (s: string): string => {
  const b = Buffer.from(s, "utf8");
  return b.length <= REPLY_MAX_BYTES ? s : b.subarray(0, REPLY_MAX_BYTES).toString("utf8");
};

type ChatTurn = { text: string; roundId: string | null; reply: string };

/** A chat's visible user messages in order, each with the round and reply of the answer after it. */
async function chatTurns(db: Database, runId: string): Promise<ChatTurn[]> {
  const rows = await db
    .select({
      role: moeMessages.role,
      segments: moeMessages.segments,
      roundId: moeMessages.roundId,
    })
    .from(moeMessages)
    .where(and(eq(moeMessages.runId, runId), isNull(moeMessages.hiddenAt)))
    .orderBy(asc(moeMessages.sequenceNum));
  const out: ChatTurn[] = [];
  for (const r of rows) {
    if (r.role === "user")
      out.push({ text: readSegments(r.segments).text, roundId: null, reply: "" });
    else if (r.role === "assistant" && out.length && !out[out.length - 1]!.roundId && r.roundId) {
      const t = out[out.length - 1]!;
      t.roundId = r.roundId;
      t.reply = clip(readSegments(r.segments).text);
    }
  }
  return out;
}

export type StartOutcome =
  | { ok: true; id: string; plan: EvalPlanItem[] }
  | { ok: false; status: 404 | 409 | 422; error: string };

/**
 * The plan of one recorded turn of the source chat (`roundId`): the messages up to it, that turn graded. Empty when the
 * chat is not a platform admin's bench chat (eval arms excluded) or the turn has no record; null when it has no turn.
 */
async function planOneTurn(
  db: Database,
  sourceChatId: string,
  source: ChatTurn[],
  roundId: string
): Promise<EvalPlanItem[] | null> {
  const i = source.findIndex((t) => t.roundId === roundId);
  if (i < 0) return source.length ? [] : null;
  const [chat] = await db
    .select({ tier: moeRuns.tier })
    .from(moeRuns)
    .innerJoin(workspaces, eq(workspaces.id, moeRuns.workspaceId))
    .innerJoin(users, eq(users.id, workspaces.ownerId))
    .where(
      and(
        eq(moeRuns.id, sourceChatId),
        or(eq(users.role, "admin"), eq(users.isAdmin, true)),
        sql`${workspaces.name} LIKE ${`${BENCH_WORKSPACE_PREFIX}%`}`,
        sql`${workspaces.name} NOT LIKE ${`${EVAL_WORKSPACE_PREFIX}%`}`,
        sql`EXISTS (SELECT 1 FROM ${moeRunSteps} WHERE ${moeRunSteps.runId} = ${sourceChatId} AND ${moeRunSteps.roundId} = ${roundId})`
      )
    )
    .limit(1);
  if (!chat) return [];
  const t = source[i]!;
  return [
    {
      sourceRunId: sourceChatId,
      tier: chat.tier ?? "casual",
      messages: source.slice(0, i + 1).map((m) => m.text),
      gradeTurns: [i],
      recorded: {
        [String(i)]: { roundId, reply: t.reply, usd: await recordedUsd(db, sourceChatId, roundId) },
      },
    },
  ];
}

/**
 * The plan: up to `n` recorded turns of bench chats that open like the source chat, newest first; or, with `roundId`,
 * that one turn of the source chat only.
 */
export async function planEval(
  db: Database,
  sourceChatId: string,
  n: number,
  roundId?: string
): Promise<EvalPlanItem[] | null> {
  const source = await chatTurns(db, sourceChatId);
  if (roundId) return planOneTurn(db, sourceChatId, source, roundId);
  const first = source[0]?.text.trim();
  if (!first) return null;
  // Recorded bench chats (eval arms excluded), newest first.
  const chats = await db
    .select({ id: moeRuns.id, tier: moeRuns.tier })
    .from(moeRuns)
    .innerJoin(workspaces, eq(workspaces.id, moeRuns.workspaceId))
    // Only a platform admin's bench workspaces: a name alone is anyone's to choose.
    .innerJoin(users, eq(users.id, workspaces.ownerId))
    .where(
      and(
        or(eq(users.role, "admin"), eq(users.isAdmin, true)),
        sql`${workspaces.name} LIKE ${`${BENCH_WORKSPACE_PREFIX}%`}`,
        sql`${workspaces.name} NOT LIKE ${`${EVAL_WORKSPACE_PREFIX}%`}`,
        sql`EXISTS (SELECT 1 FROM ${moeRunSteps} WHERE ${moeRunSteps.runId} = ${moeRuns.id})`
      )
    )
    .orderBy(desc(moeRuns.startedAt))
    .limit(50);
  const plan: EvalPlanItem[] = [];
  let left = n;
  for (const c of chats) {
    if (left <= 0) break;
    const turns = c.id === sourceChatId ? source : await chatTurns(db, c.id);
    if (turns[0]?.text.trim() !== first) continue;
    const recordedRounds = new Set(
      (
        await db
          .selectDistinct({ roundId: moeRunSteps.roundId })
          .from(moeRunSteps)
          // A turn box alone (seq 0) is no record of the turn.
          .where(and(eq(moeRunSteps.runId, c.id), gt(moeRunSteps.seq, 0)))
      ).map((r) => r.roundId)
    );
    const graded = turns
      .map((t, i) => ({ t, i }))
      .filter(({ t }) => t.roundId && recordedRounds.has(t.roundId))
      .slice(0, left);
    if (!graded.length) continue;
    left -= graded.length;
    const deepest = graded[graded.length - 1]!.i;
    plan.push({
      sourceRunId: c.id,
      tier: c.tier ?? "casual",
      messages: turns.slice(0, deepest + 1).map((t) => t.text),
      gradeTurns: graded.map((g) => g.i),
      recorded: Object.fromEntries(
        await Promise.all(
          graded.map(async ({ t, i }) => [
            String(i),
            { roundId: t.roundId!, reply: t.reply, usd: await recordedUsd(db, c.id, t.roundId!) },
          ])
        )
      ),
    });
  }
  return plan;
}

export async function startEval(
  db: Database,
  userId: string,
  body: StartEvalBody
): Promise<StartOutcome> {
  // With the store off the draft arm would silently equal live.
  if (!contentStoreOn()) return { ok: false, status: 409, error: "store_off" };
  const drafts = await db
    .select({ key: moeContentDrafts.key, value: moeContentDrafts.value })
    .from(moeContentDrafts)
    .where(eq(moeContentDrafts.userId, userId));
  if (!drafts.length) return { ok: false, status: 422, error: "no_drafts" };
  const plan = await planEval(db, body.sourceChatId, body.n, body.roundId);
  if (!plan) return { ok: false, status: 404, error: "source_not_found" };
  if (!plan.length) return { ok: false, status: 422, error: "no_recorded_turns" };
  const [row] = await db
    .insert(moeContentEvals)
    .values({
      createdBy: userId,
      draftHash: draftSetHash(drafts),
      liveVersion: await latestVersionNumber(db),
      mode: body.mode,
      capUsd: body.capUsd.toFixed(4),
      status: "running",
      plan,
    })
    .returning({ id: moeContentEvals.id });
  return { ok: true, id: row!.id, plan };
}

function count(results: EvalResultRow[], arm: "draft" | "live"): EvalArmCount {
  const r = results.filter((x) => x.arm === arm);
  return { passed: r.filter((x) => x.passed).length, total: r.length };
}

export function summaryOf(
  mode: string,
  results: EvalResultRow[],
  usd: number,
  plan: readonly EvalPlanItem[]
): EvalSummary {
  return {
    live: mode === "both" ? count(results, "live") : null,
    draft: count(results, "draft"),
    usd: Math.round(usd * 10_000) / 10_000,
    cost: evalCostDiff(mode, plan, results),
  };
}

/** What a recorded turn cost, as the grader counts it (metered, else its steps): the vs_recording arm's side. */
async function recordedUsd(db: Database, runId: string, roundId: string): Promise<number | null> {
  try {
    const loaded = await loadGradeInput(db, { runId, roundId });
    return grade(loaded.input, []).usd;
  } catch {
    return null;
  }
}

/** How many graded turns the plan expects in all, over the arms. */
const expectedTurns = (plan: EvalPlanItem[], mode: string): number =>
  plan.reduce((n, p) => n + p.gradeTurns.length, 0) * (mode === "both" ? 2 : 1);

/** The expectations of the source turn's bench case, when it was graded against one. */
async function expectationsFor(
  db: Database,
  item: EvalPlanItem,
  turn: number
): Promise<BenchExpectation[]> {
  const roundId = item.recorded[String(turn)]?.roundId;
  if (!roundId) return DEFAULT_EVAL_EXPECT;
  const [r] = await db
    .select({
      setId: moeBenchResults.setId,
      caseId: moeBenchResults.caseId,
      turnIndex: moeBenchResults.turnIndex,
    })
    .from(moeBenchResults)
    .where(and(eq(moeBenchResults.runId, item.sourceRunId), eq(moeBenchResults.roundId, roundId)))
    .orderBy(desc(moeBenchResults.createdAt))
    .limit(1);
  const expect = r
    ? getBenchSet(r.setId)?.cases.find((c) => c.id === r.caseId)?.turns[r.turnIndex]?.expect
    : undefined;
  return expect?.length ? expect : DEFAULT_EVAL_EXPECT;
}

/**
 * Everything this eval has spent: the metered model and provider rows of every turn run in its arm workspaces ("bench
 * eval <id8> …", owned by its admin), graded or not, post-turn records included. The server's own count, so a replayed
 * message that is never graded, or a turn posted twice, still counts exactly once.
 */
export async function evalSpend(
  db: Database,
  ev: { id: string; createdBy: string | null }
): Promise<number> {
  if (!ev.createdBy) return 0;
  const [r] = await db
    .select({ usd: sql<string>`coalesce(sum(${moeRunSteps.usd}), 0)` })
    .from(moeRunSteps)
    .innerJoin(workspaces, eq(workspaces.id, moeRunSteps.workspaceId))
    .where(
      and(
        eq(workspaces.ownerId, ev.createdBy),
        sql`${workspaces.name} LIKE ${`bench eval ${ev.id.slice(0, 8)} %`}`,
        inArray(moeRunSteps.kind, ["model", "spend"])
      )
    );
  return Number(r?.usd ?? 0);
}

/** The content record of a turn's gate step (input.content, or output.content), or null when it has none. */
export async function turnContent(
  db: Database,
  runId: string,
  roundId: string
): Promise<TurnContentRecord | null> {
  const [gate] = await db
    .select({ input: moeRunSteps.input, output: moeRunSteps.output })
    .from(moeRunSteps)
    .where(
      and(
        eq(moeRunSteps.runId, runId),
        eq(moeRunSteps.roundId, roundId),
        eq(moeRunSteps.kind, "gate")
      )
    )
    .orderBy(asc(moeRunSteps.seq))
    .limit(1);
  const c = ((gate?.input as { content?: unknown } | null)?.content ??
    (gate?.output as { content?: unknown } | null)?.content) as
    | Partial<TurnContentRecord>
    | undefined;
  if (!c || typeof c.version !== "number") return null;
  return { version: c.version, draft: c.draft === true, ...(c.keys ? { keys: c.keys } : {}) };
}

/** The eval and arm a workspace name marks, when it is an eval arm's workspace. */
export function evalArmOf(
  name: string
): { id8: string; arm: "draft" | "live"; item: number } | null {
  const m = EVAL_WORKSPACE_RE.exec(name);
  return m ? { id8: m[1]!, arm: m[2] as "draft" | "live", item: Number(m[3]) } : null;
}

export type EvalTurnGate = { ok: true } | { ok: false; why: string };

/**
 * Before a bench turn runs (B's entry points call this through scope.ts `evalTurnGateFor`): a turn in an eval arm's
 * workspace runs only while its eval is running and under its cap. Reaching the cap here marks the eval capped, so the
 * cap holds on the server whatever the client does. Any other workspace passes with one read (its name).
 */
export async function evalTurnGate(db: Database, workspaceId: string): Promise<EvalTurnGate> {
  const [ws] = await db
    .select({ name: workspaces.name, ownerId: workspaces.ownerId })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  const arm = ws ? evalArmOf(ws.name) : null;
  if (!ws || !arm) return { ok: true };
  const [ev] = await db
    .select()
    .from(moeContentEvals)
    .where(
      and(
        eq(moeContentEvals.createdBy, ws.ownerId),
        sql`${moeContentEvals.id}::text LIKE ${`${arm.id8}%`}`
      )
    )
    .orderBy(desc(moeContentEvals.createdAt))
    .limit(1);
  if (!ev) return { ok: false, why: "eval_not_found" };
  if (ev.status !== "running") return { ok: false, why: `eval_${ev.status}` };
  const spent = await evalSpend(db, ev);
  if (spent >= Number(ev.capUsd)) {
    await db
      .update(moeContentEvals)
      .set({ status: "capped", spentUsd: spent.toFixed(4), updatedAt: new Date() })
      .where(and(eq(moeContentEvals.id, ev.id), eq(moeContentEvals.status, "running")));
    return { ok: false, why: "eval_capped" };
  }
  return { ok: true };
}

/** "3.10" after "3.9": part numbers compared number by number. */
const byNumber = (a: string, b: string): number => {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? -1) - (y[i] ?? -1);
    if (d) return d;
  }
  return 0;
};

/**
 * The document an eval arm's turn wrote (shared bench-docs.ts EvalArmDocument): the parts its filings touched, as they
 * stood after the last of them, from the filing records that name the turn. Null when the turn filed nothing (or wrote
 * no record). Kept on the result row, so the arm's document outlives its workspace.
 */
export async function armDocument(
  db: Database,
  runId: string,
  roundId: string,
  maxChars = EVAL_DOCUMENT_MAX_CHARS
): Promise<EvalArmDocument | null> {
  const refs = (await recordRefs(db, runId)).filter(
    (r) => r.scope === "filing" && r.forRoundId === roundId
  );
  if (!refs.length) return null;
  const found = await filingPartsOf(
    db,
    runId,
    refs.map((r) => r.recordId)
  );
  const filed = refs.filter((r) => found.has(r.recordId));
  if (!filed.length) return null;
  // A turn that filed into two reports keeps the last one's parts only (never two reports' parts mixed).
  const documentId = found.get(filed[filed.length - 1]!.recordId)!.parts.documentId;
  const inDoc = filed.filter((r) => found.get(r.recordId)!.parts.documentId === documentId);
  const parts = new Map<string, EvalArmDocument["parts"][number]>();
  for (const r of inDoc) {
    for (const p of found.get(r.recordId)!.snapshot.parts) {
      const was = parts.get(p.sid);
      // A part this turn added and then removed was never there; one it added and then changed is still added.
      if (was?.change === "added" && p.change === "removed") {
        parts.delete(p.sid);
        continue;
      }
      parts.set(p.sid, {
        sid: p.sid,
        number: p.number,
        title: p.title,
        change: was?.change === "added" ? "added" : p.change,
        markdown: p.after,
      });
    }
  }
  const list = [...parts.values()].sort((a, b) => byNumber(a.number, b.number));
  const cutChars = fitTexts(
    list.map((p) => ({ get: () => p.markdown, set: (t: string) => (p.markdown = t) })),
    maxChars
  );
  return {
    documentId,
    filingIds: inDoc.flatMap((r) => (r.jobId ? [r.jobId] : [])),
    parts: list,
    ...(cutChars ? { cutChars } : {}),
  };
}

/**
 * True once every filing record that names the turn has written its `done` row (its parts row comes before it). A
 * filing record is its own buffered writer, so it can land after the turn's own `done`.
 */
async function filingsSettled(db: Database, runId: string, roundId: string): Promise<boolean> {
  const refs = (await recordRefs(db, runId)).filter(
    (r) => r.scope === "filing" && r.forRoundId === roundId
  );
  if (!refs.length) return true;
  const done = await db
    .selectDistinct({ roundId: moeRunSteps.roundId })
    .from(moeRunSteps)
    .where(
      and(
        eq(moeRunSteps.runId, runId),
        inArray(
          moeRunSteps.roundId,
          refs.map((r) => r.recordId)
        ),
        eq(moeRunSteps.kind, "done")
      )
    );
  return done.length >= refs.length;
}

export type TurnOutcome =
  | {
      ok: true;
      spentUsd: number;
      stop: boolean;
      draftApplied: boolean;
      contentVersion: number | null;
    }
  | { ok: false; status: 400 | 404 | 409; error: string };

export type GradeWait = { waitMs: number; pollMs: number };

/**
 * Grade one replayed turn and append it. The spend is the server's count over the eval's workspaces (evalSpend); the
 * eval is capped once that reaches the cap, and evalTurnGate refuses every further turn in its workspaces.
 */
export async function gradeEvalTurn(
  db: Database,
  userId: string,
  evalId: string,
  body: EvalTurnBody,
  wait: GradeWait = { waitMs: 10_000, pollMs: 500 }
): Promise<TurnOutcome> {
  const ev = await ownEval(db, userId, evalId);
  if (!ev) return { ok: false, status: 404, error: "eval_not_found" };
  if (ev.status !== "running") return { ok: false, status: 409, error: `eval_${ev.status}` };
  const plan = ev.plan as EvalPlanItem[];
  const item = plan[body.item];
  if (!item || !item.gradeTurns.includes(body.turn))
    return { ok: false, status: 400, error: "not_in_plan" };
  if (body.arm === "live" && ev.mode !== "both")
    return { ok: false, status: 400, error: "no_live_arm" };

  // Only this eval's own arm workspace is graded, for the arm its name marks: never a user's run, never the other arm.
  const [run] = await db
    .select({ name: workspaces.name, ownerId: workspaces.ownerId })
    .from(moeRuns)
    .innerJoin(workspaces, eq(workspaces.id, moeRuns.workspaceId))
    .where(eq(moeRuns.id, body.runId))
    .limit(1);
  if (!run) return { ok: false, status: 404, error: "run_not_found" };
  const marked = evalArmOf(run.name);
  if (
    !marked ||
    marked.id8 !== evalId.slice(0, 8) ||
    marked.arm !== body.arm ||
    marked.item !== body.item ||
    run.ownerId !== userId
  )
    return { ok: false, status: 400, error: "not_this_arm_workspace" };

  // The record's done row lands after the stream ends: wait for it briefly, then grade what there is.
  const deadline = Date.now() + wait.waitMs;
  for (;;) {
    const [r] = await db
      .select({ done: sql<boolean>`coalesce(bool_or(${moeRunSteps.kind} = 'done'), false)` })
      .from(moeRunSteps)
      .where(and(eq(moeRunSteps.runId, body.runId), eq(moeRunSteps.roundId, body.roundId)));
    if (r?.done || Date.now() >= deadline) break;
    await new Promise((res) => setTimeout(res, wait.pollMs));
  }
  // The turn's filings write their own records: wait for them too, within the same deadline, so the arm's document
  // is never read before its parts rows land.
  while (Date.now() < deadline && !(await filingsSettled(db, body.runId, body.roundId)))
    await new Promise((res) => setTimeout(res, wait.pollMs));
  // What the turn ran on, from its gate step: the draft arm must have had the drafts, the live arm must not.
  const content = await turnContent(db, body.runId, body.roundId);
  const draftApplied = content?.draft === true;
  const contentVersion = content ? content.version : null;
  if (draftApplied !== (body.arm === "draft")) {
    const invalid =
      body.arm === "draft"
        ? `draft arm item ${body.item} turn ${body.turn} ran without the drafts`
        : `live arm item ${body.item} turn ${body.turn} ran with drafts`;
    await db
      .update(moeContentEvals)
      .set({
        status: "failed",
        summary: {
          ...summaryOf(ev.mode, ev.results as EvalResultRow[], Number(ev.spentUsd), plan),
          invalid,
        },
        updatedAt: new Date(),
      })
      .where(and(eq(moeContentEvals.id, evalId), eq(moeContentEvals.status, "running")));
    return { ok: true, spentUsd: Number(ev.spentUsd), stop: true, draftApplied, contentVersion };
  }
  const loaded = await loadGradeInput(db, { runId: body.runId, roundId: body.roundId });
  // The draft arm is graded on its own content (a budget draft moves the tier's per-turn allowance, a draft of a stored
  // eval set changes its criteria), the live arm on live.
  const scope = body.arm === "draft" ? await draftScope(db, userId) : null;
  const inArm = <T>(fn: () => T): T => (scope ? withContentScope(scope, fn) : fn());
  const expect = await inArm(() => expectationsFor(db, item, body.turn));
  const extras = await extrasFor(
    db,
    { runId: body.runId, roundId: body.roundId, input: loaded.input },
    expect
  );
  const result = inArm(() => grade({ ...loaded.input, ...extras }, expect));
  const row: EvalResultRow = {
    arm: body.arm,
    item: body.item,
    turn: body.turn,
    passed: result.passed,
    checks: result.checks.map((c) => ({ id: c.type, passed: c.pass, detail: c.detail })),
    usd: result.usd,
    reply: clip(loaded.input.answer?.text ?? ""),
    draftApplied,
    contentVersion,
    // The document the arm wrote, kept so the bench can show live and draft side by side.
    document: await armDocument(db, body.runId, body.roundId).catch(() => null),
  };

  return db.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(moeContentEvals)
      .where(eq(moeContentEvals.id, evalId))
      .for("update");
    if (!locked || locked.status !== "running")
      return {
        ok: false as const,
        status: 409 as const,
        error: `eval_${locked?.status ?? "gone"}`,
      };
    // A re-post of the same turn replaces its row.
    const results = (locked.results as EvalResultRow[]).filter(
      (x) => !(x.arm === row.arm && x.item === row.item && x.turn === row.turn)
    );
    results.push(row);
    const spent = await evalSpend(tx as unknown as Database, locked);
    const capped = spent >= Number(locked.capUsd);
    const done = results.length >= expectedTurns(plan, locked.mode);
    const status: EvalStatus = capped ? "capped" : done ? "done" : "running";
    await tx
      .update(moeContentEvals)
      .set({
        results,
        spentUsd: spent.toFixed(4),
        status,
        summary: summaryOf(locked.mode, results, spent, plan),
        updatedAt: new Date(),
      })
      .where(eq(moeContentEvals.id, evalId));
    return {
      ok: true as const,
      spentUsd: Math.round(spent * 10_000) / 10_000,
      stop: status !== "running",
      draftApplied,
      contentVersion,
    };
  });
}

async function ownEval(
  db: Database,
  userId: string,
  evalId: string
): Promise<MoeContentEvalRow | null> {
  const [ev] = await db
    .select()
    .from(moeContentEvals)
    .where(and(eq(moeContentEvals.id, evalId), eq(moeContentEvals.createdBy, userId)))
    .limit(1);
  return ev ?? null;
}

export async function stopEval(db: Database, userId: string, evalId: string): Promise<boolean> {
  const rows = await db
    .update(moeContentEvals)
    .set({ status: "stopped", updatedAt: new Date() })
    .where(
      and(
        eq(moeContentEvals.id, evalId),
        eq(moeContentEvals.createdBy, userId),
        inArray(moeContentEvals.status, ["running"])
      )
    )
    .returning({ id: moeContentEvals.id });
  return rows.length > 0;
}

export async function evalView(
  db: Database,
  userId: string,
  evalId: string
): Promise<EvalResponse | null> {
  const ev = await ownEval(db, userId, evalId);
  if (!ev) return null;
  const drafts = await db
    .select({ key: moeContentDrafts.key, value: moeContentDrafts.value })
    .from(moeContentDrafts)
    .where(eq(moeContentDrafts.userId, userId));
  const results = ev.results as EvalResultRow[];
  const spent = Number(ev.spentUsd);
  return {
    id: ev.id,
    status: ev.status as EvalStatus,
    mode: ev.mode as EvalResponse["mode"],
    capUsd: Number(ev.capUsd),
    spentUsd: spent,
    draftHash: ev.draftHash,
    liveVersion: ev.liveVersion,
    stale: draftSetHash(drafts) !== ev.draftHash,
    plan: ev.plan as EvalPlanItem[],
    results,
    summary: {
      ...summaryOf(ev.mode, results, spent, ev.plan as EvalPlanItem[]),
      ...((ev.summary as EvalSummary | null)?.invalid
        ? { invalid: (ev.summary as EvalSummary).invalid }
        : {}),
    },
    createdAt: ev.createdAt.toISOString(),
  };
}
