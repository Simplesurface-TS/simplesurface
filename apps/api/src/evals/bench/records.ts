// The Moe bench's reads of whole chats and file jobs (Move 2a): the records of one chat, a job's lineage with every
// record about it, through the admin handle. A chat is a Moe thread (moe_runs.id = moe_run_steps.run_id). A record is
// one writer's rows (run_id, round_id); a record written outside a turn starts with a header row (trace.ts
// writeRecordHeader), which is how these reads tell it from a turn and find what it is about.
import { and, asc, eq, gt, inArray, or, sql } from "drizzle-orm";
import {
  FILING_PARTS_LABEL,
  TRACE_RECORD_HEADER_LABEL,
  TRACE_RECORD_SCOPES,
  type BenchFileJobRow,
  type BenchRecordRef,
  type BenchRunFile,
  type BenchRunListItem,
  type FilingParts,
  type FilingSnapshot,
  type TraceRecordHeader,
  type TraceRecordScope,
  type TraceStep,
} from "@simplesurface/shared";
import type { Database } from "../../db/index.js";
import { fileJobs, moeRunSteps, type FileJobRow, type MoeRunStepRow } from "../../db/schema.js";
import { asTier, DEFAULT_TIER } from "../../moe-next/models.js";
import { BENCH_WORKSPACE_PREFIX } from "./flag.js";
import { toServedSteps } from "./load.js";

/** A turn with no `done` row this long after it began is read as lost (the process died), not running. */
const LOST_AFTER_MS = 30 * 60_000;

function rowsOf<T>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  const rows = (res as { rows?: unknown } | null)?.rows;
  return Array.isArray(rows) ? (rows as T[]) : [];
}
const iso = (v: unknown): string => new Date(v as string | number | Date).toISOString();
const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

/** SQL: true for a group of rows (one record) that starts with a header, i.e. was written outside a turn. */
const IS_RECORD = sql`coalesce(bool_or(seq = 1 AND kind = 'note' AND label = ${TRACE_RECORD_HEADER_LABEL}), false)`;

/** The options of a turn list (GET /admin/moe/bench/runs, and one chat's turns). */
type ListTurnsOptions = {
  limit: number;
  /** One chat's turns. */
  runId?: string;
  now?: number;
  /** Only turns in bench workspaces ("bench …"), the eval arms' ("bench eval …") left out (R11: other testers' asks). */
  bench?: boolean;
  /** Only turns that began at or after it. */
  since?: Date;
  /** Only turns that began at or before it: the page behind the oldest turn a list already shows. */
  before?: Date;
  /** Only turns that read this content key (their done row's `content.read`). */
  key?: string;
  /** One turn. */
  roundId?: string;
  /** These turns (a graded batch's rows): their content and the file each led to. */
  roundIds?: readonly string[];
};

/** How long after a turn's first row its last can be written: the `since` window's indexed read reaches this far back. */
const TURN_ROWS_SPAN_MS = 24 * 60 * 60_000;

const strOrNull = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const objOf = (v: unknown): Record<string, unknown> | null => {
  const o = typeof v === "string" ? safeJson(v) : v;
  return o && typeof o === "object" && !Array.isArray(o) ? (o as Record<string, unknown>) : null;
};
const stringsOf = (v: unknown): string[] | null => {
  const a = typeof v === "string" ? safeJson(v) : v;
  return Array.isArray(a) ? a.filter((x): x is string => typeof x === "string") : null;
};

/** A gate row's content record, read defensively; null when it says nothing. */
function contentOf(v: unknown): BenchRunListItem["content"] {
  const c = objOf(v);
  if (!c || typeof c.version !== "number") return null;
  const keys = stringsOf(c.keys);
  return {
    version: c.version,
    draft: c.draft === true,
    ...(keys ? { keys } : {}),
    ...(c.askedDraft === true ? { askedDraft: true } : {}),
  };
}

/**
 * The traced turns, newest first: of every chat, or of one (`runId`), filtered as `o` says. A record written outside a
 * turn is no turn. Each turn says what its own rows record it did (BenchRunResult): the done row (ok, why it ended,
 * asked first, the keys read), the last answer check (claims, doubts), the doubt rows, the parts filed and the offers
 * made; the file it led to is read from file_jobs in one more query. The outcome words and the "Failed" rule are the
 * shared benchRunVerdict's.
 */
export async function listTurns(db: Database, o: ListTurnsOptions): Promise<BenchRunListItem[]> {
  const where = [
    // The turn box (seq 0, moe-next/turn-box.ts) is no step: a turn is its record's rows.
    sql`seq > 0`,
    o.runId ? sql`run_id = ${o.runId}` : null,
    o.roundId ? sql`round_id = ${o.roundId}` : null,
    o.roundIds
      ? o.roundIds.length
        ? sql`round_id IN (${sql.join(
            o.roundIds.map((id) => sql`${id}`),
            sql`, `
          )})`
        : sql`false`
      : null,
    // created_at is indexed; the HAVING below keeps the window exact.
    // Times go in as ISO text with a cast: postgres-js does not bind a Date inside a raw sql template.
    o.since
      ? sql`created_at >= ${new Date(o.since.getTime() - TURN_ROWS_SPAN_MS).toISOString()}::timestamptz`
      : null,
    o.bench
      ? sql`workspace_id IN (SELECT id FROM workspaces WHERE name LIKE ${`${BENCH_WORKSPACE_PREFIX}%`} AND name NOT LIKE ${`${BENCH_WORKSPACE_PREFIX}eval %`})`
      : null,
  ].filter((w) => w !== null);
  const having = [
    sql`NOT ${IS_RECORD}`,
    o.since ? sql`min(started_at) >= ${o.since.toISOString()}::timestamptz` : null,
    // started_at has microseconds, the ISO text a client sends back has milliseconds: the bound is the whole of that millisecond.
    o.before
      ? sql`min(started_at) < ${new Date(o.before.getTime() + 1).toISOString()}::timestamptz`
      : null,
    o.key
      ? sql`bool_or(kind = 'done' AND output -> 'content' -> 'read' @> ${JSON.stringify([o.key])}::jsonb)`
      : null,
  ].filter((h) => h !== null);
  const res = await db.execute(sql`
    SELECT t.*, w.name AS workspace_name
    FROM (
      SELECT
        run_id,
        round_id,
        (array_agg(workspace_id))[1]                                AS workspace_id,
        min(started_at)                                             AS started_at,
        count(*)::int                                               AS steps,
        coalesce(sum(usd) FILTER (WHERE kind IN ('model', 'spend')), 0) AS usd,
        max(ms) FILTER (WHERE kind = 'done')                        AS done_ms,
        bool_or(kind = 'done')                                      AS has_done,
        (array_agg(output ->> 'ok') FILTER (WHERE kind = 'done'))[1] AS ok,
        (array_agg(output) FILTER (WHERE kind = 'done'))[1]         AS done_out,
        (array_agg(input ->> 'ask') FILTER (WHERE kind = 'gate'))[1] AS ask,
        (array_agg(input -> 'content') FILTER (WHERE kind = 'gate'))[1] AS content,
        (array_agg(output ORDER BY seq DESC) FILTER (WHERE kind = 'check' AND label = 'answer check'))[1] AS last_check,
        count(*) FILTER (WHERE kind = 'check' AND label = 'doubt')::int AS doubt_rows,
        coalesce(sum(CASE WHEN jsonb_typeof(output -> 'filed') = 'number' THEN (output ->> 'filed')::numeric ELSE 0 END)
          FILTER (WHERE kind = 'report'), 0)                        AS filed,
        array_agg(output ->> 'offerId' ORDER BY seq)
          FILTER (WHERE kind = 'file' AND label = 'make_file' AND output ->> 'offerId' IS NOT NULL) AS offer_ids,
        (SELECT tier FROM moe_runs WHERE moe_runs.id = moe_run_steps.run_id) AS tier
      FROM moe_run_steps
      ${where.length ? sql`WHERE ${sql.join(where, sql` AND `)}` : sql``}
      GROUP BY run_id, round_id
      HAVING ${sql.join(having, sql` AND `)}
      ORDER BY min(started_at) DESC
      LIMIT ${o.limit}
    ) t
    LEFT JOIN workspaces w ON w.id = t.workspace_id
    ORDER BY t.started_at DESC
  `);
  const now = o.now ?? Date.now();
  const rows = rowsOf<{
    run_id: string;
    round_id: string;
    workspace_id: string;
    workspace_name: string | null;
    started_at: unknown;
    steps: number;
    usd: unknown;
    done_ms: unknown;
    has_done: boolean;
    ok: string | null;
    done_out: unknown;
    ask: string | null;
    content: unknown;
    last_check: unknown;
    doubt_rows: unknown;
    filed: unknown;
    offer_ids: unknown;
    tier: string | null;
  }>(res);
  const offersByTurn = rows.map((r) => stringsOf(r.offer_ids) ?? []);
  const files = await filesOfOffers(db, offersByTurn.flat());
  return rows.map((r, i) => {
    const startedAt = iso(r.started_at);
    const age = now - Date.parse(startedAt);
    const done = objOf(r.done_out);
    const check = objOf(r.last_check);
    const offers = offersByTurn[i]!;
    const outcome: BenchRunListItem["outcome"] = r.has_done
      ? r.ok === "true"
        ? "ok"
        : "error"
      : age > LOST_AFTER_MS
        ? "error"
        : "running";
    return {
      runId: r.run_id,
      roundId: r.round_id,
      workspaceId: r.workspace_id,
      ...(r.workspace_name !== null ? { workspaceName: r.workspace_name } : {}),
      ask: r.ask ?? "",
      startedAt,
      ms: r.has_done ? num(r.done_ms) : Math.max(0, age),
      usd: num(r.usd),
      outcome,
      steps: num(r.steps),
      tier: asTier(r.tier) ?? DEFAULT_TIER,
      result: {
        asked: done?.asked === true,
        doubts: num(check?.doubts) + num(r.doubt_rows),
        checkMisses: check && check.ok === false ? num(check.claims) : 0,
        filed: num(r.filed),
        offers,
        error: outcome === "error" ? (strOrNull(done?.stopReason) ?? strOrNull(done?.error)) : null,
        file: fileOfTurn(offers, files),
      },
      content: contentOf(r.content),
      keysRead: stringsOf(objOf(done?.content)?.read),
    };
  });
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Every file_jobs row of these offers: the offers themselves and the jobs started from them. One query. */
async function filesOfOffers(db: Database, offerIds: string[]): Promise<FileJobRow[]> {
  const ids = [...new Set(offerIds)].filter((id) => UUID_RE.test(id));
  if (!ids.length) return [];
  return db
    .select()
    .from(fileJobs)
    .where(or(inArray(fileJobs.id, ids), inArray(fileJobs.offerId, ids)))
    .orderBy(asc(fileJobs.createdAt));
}

/** The file a turn led to: the newest job started from one of its offers, else its newest offer; null for none. */
function fileOfTurn(offers: readonly string[], rows: readonly FileJobRow[]): BenchRunFile | null {
  if (!offers.length) return null;
  const mine = new Set(offers);
  const newest = [...rows].reverse();
  const job = newest.find((r) => r.kind !== "offer" && r.offerId !== null && mine.has(r.offerId));
  const row = job ?? newest.find((r) => r.kind === "offer" && mine.has(r.id));
  if (!row) return null;
  const detail = objOf(row.detail);
  const units = strOrNull(detail?.units);
  const made = objOf(detail?.outcome)?.made;
  const slides = /^(\d+) slides?$/.exec(units ?? "");
  return {
    kind: job ? "job" : "offer",
    id: row.id,
    format: row.format,
    status: row.status,
    made: !job ? null : typeof made === "number" ? made : slides ? Number(slides[1]) : null,
    note: job ? strOrNull(detail?.endedNote) : null,
  };
}

/** The turns of a run (its records with no header), oldest first. */
export async function turnRounds(db: Database, runId: string): Promise<string[]> {
  const res = await db.execute(sql`
    SELECT round_id FROM moe_run_steps WHERE run_id = ${runId} AND seq > 0
    GROUP BY round_id
    HAVING NOT ${IS_RECORD}
    ORDER BY min(started_at), min(created_at)
  `);
  return rowsOf<{ round_id: string }>(res).map((r) => r.round_id);
}

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** A header as stored, read defensively (the row is jsonb). */
function headerOf(v: unknown): TraceRecordHeader | null {
  if (!v || typeof v !== "object") return null;
  const h = v as Record<string, unknown>;
  if (!(TRACE_RECORD_SCOPES as readonly unknown[]).includes(h.scope) || h.scope === "turn")
    return null;
  return {
    scope: h.scope as Exclude<TraceRecordScope, "turn">,
    jobId: str(h.jobId),
    parentJobId: str(h.parentJobId),
    ...(h.parentInferred === true ? { parentInferred: true } : {}),
    forRoundId: str(h.forRoundId),
    messageId: str(h.messageId),
    instance: str(h.instance),
    ...(typeof h.format === "string" ? { format: h.format } : {}),
  };
}

/** Every record of a run written outside a turn, oldest first, by its header. */
export async function recordRefs(db: Database, runId: string): Promise<BenchRecordRef[]> {
  const res = await db.execute(sql`
    SELECT
      round_id,
      (array_agg(input -> 'record') FILTER (WHERE seq = 1 AND kind = 'note' AND label = ${TRACE_RECORD_HEADER_LABEL}))[1] AS record,
      min(started_at)                                             AS started_at,
      count(*)::int                                               AS steps,
      coalesce(sum(usd) FILTER (WHERE kind IN ('model', 'spend')), 0) AS usd
    FROM moe_run_steps
    WHERE run_id = ${runId} AND seq > 0
    GROUP BY round_id
    HAVING ${IS_RECORD}
    ORDER BY min(started_at), min(created_at)
  `);
  return rowsOf<{
    round_id: string;
    record: unknown;
    started_at: unknown;
    steps: number;
    usd: unknown;
  }>(res).flatMap((r) => {
    const h = headerOf(typeof r.record === "string" ? safeJson(r.record) : r.record);
    if (!h) return [];
    return [
      {
        recordId: r.round_id,
        ...h,
        startedAt: iso(r.started_at),
        steps: num(r.steps),
        usd: num(r.usd),
      },
    ];
  });
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s) as unknown;
  } catch {
    return null;
  }
}

/** The records that follow one turn: those naming it, and those about an offer it made (the offer's jobs too). */
export function linkedTo(
  refs: readonly BenchRecordRef[],
  roundId: string,
  offerIds: ReadonlySet<string>
): BenchRecordRef[] {
  return refs.filter(
    (r) =>
      r.forRoundId === roundId ||
      (r.jobId !== null && offerIds.has(r.jobId)) ||
      (r.parentJobId !== null && offerIds.has(r.parentJobId))
  );
}

// ── The polled reads: no bodies, only the rows the client lacks ─────────────────────────────────────────────────

/** A row's input with the prompt left out, and its output with the reply and the tool result left out (SQL). */
const ELIDED_INPUT = sql<unknown>`CASE WHEN jsonb_typeof(${moeRunSteps.input}) = 'object' THEN ${moeRunSteps.input} - 'prompt' ELSE ${moeRunSteps.input} END`;
const ELIDED_OUTPUT = sql<unknown>`CASE WHEN jsonb_typeof(${moeRunSteps.output}) = 'object' THEN ${moeRunSteps.output} - 'reply' - 'toolResult' ELSE ${moeRunSteps.output} END`;
/** The bytes each left-out body holds (absent when the row has none). */
const BODY_SIZES = sql<Record<string, number> | null>`jsonb_strip_nulls(jsonb_build_object(
  'prompt', octet_length((${moeRunSteps.input} -> 'prompt')::text),
  'reply', octet_length((${moeRunSteps.output} -> 'reply')::text),
  'toolResult', octet_length((${moeRunSteps.output} -> 'toolResult')::text)))`;

/** One record as the polled reads serve it. */
export type PolledRecord = {
  steps: TraceStep[];
  /** Every row of the record, served or not. */
  total: number;
  done: boolean;
  scope: TraceStep["scope"];
  /** The offers the record's make_file rows made (a turn's link to its offers' records). */
  offerIds: Set<string>;
};

/**
 * A record's rows for a poll: the light columns of every row (each row's node depends on its parent and on the
 * correction round), and the rest only of rows past `after` (plus the header, for the record's scope). Prompts,
 * replies and tool results never leave the database here: each served row says their sizes (TraceStep.bodies), and
 * the one-row read serves them.
 */
export async function polledRecord(
  db: Database,
  runId: string,
  roundId: string,
  after?: number
): Promise<PolledRecord | null> {
  // The turn box (seq 0) is read by its own route, never served as a step.
  const where = and(
    eq(moeRunSteps.runId, runId),
    eq(moeRunSteps.roundId, roundId),
    gt(moeRunSteps.seq, 0)
  );
  const light = await db
    .select({
      seq: moeRunSteps.seq,
      parentSeq: moeRunSteps.parentSeq,
      kind: moeRunSteps.kind,
      label: moeRunSteps.label,
      // Read only for make_file rows, so no other row's output is opened.
      offerId: sql<
        string | null
      >`CASE WHEN ${moeRunSteps.kind} = 'file' THEN ${moeRunSteps.output} ->> 'offerId' END`,
    })
    .from(moeRunSteps)
    .where(where)
    .orderBy(asc(moeRunSteps.seq));
  if (!light.length) return null;
  const heavy = await db
    .select({
      id: moeRunSteps.id,
      runId: moeRunSteps.runId,
      roundId: moeRunSteps.roundId,
      workspaceId: moeRunSteps.workspaceId,
      seq: moeRunSteps.seq,
      parentSeq: moeRunSteps.parentSeq,
      kind: moeRunSteps.kind,
      label: moeRunSteps.label,
      startedAt: moeRunSteps.startedAt,
      endedAt: moeRunSteps.endedAt,
      ms: moeRunSteps.ms,
      model: moeRunSteps.model,
      host: moeRunSteps.host,
      tokens: moeRunSteps.tokens,
      usd: moeRunSteps.usd,
      input: ELIDED_INPUT,
      output: ELIDED_OUTPUT,
      createdAt: moeRunSteps.createdAt,
      bodies: BODY_SIZES,
    })
    .from(moeRunSteps)
    .where(
      after === undefined
        ? where
        : and(where, or(gt(moeRunSteps.seq, after), eq(moeRunSteps.seq, 1)))
    )
    .orderBy(asc(moeRunSteps.seq));
  const full = new Map(heavy.map((r) => [r.seq, r] as const));
  const rows: MoeRunStepRow[] = light.map(
    (l) =>
      full.get(l.seq) ??
      ({
        id: "",
        runId,
        roundId,
        workspaceId: "",
        seq: l.seq,
        parentSeq: l.parentSeq,
        kind: l.kind,
        label: l.label,
        startedAt: new Date(0),
        endedAt: null,
        ms: 0,
        model: null,
        host: null,
        tokens: null,
        usd: "0",
        input: null,
        output: null,
        createdAt: new Date(0),
      } as MoeRunStepRow)
  );
  const served = toServedSteps(rows);
  const steps = served
    .filter((s) => after === undefined || s.seq > after)
    .map((s) => {
      const b = full.get(s.seq)?.bodies;
      return b && Object.keys(b).length ? { ...s, bodies: b } : s;
    });
  return {
    steps,
    total: light.length,
    done: light.some((l) => l.kind === "done"),
    scope: served[0]?.scope ?? "turn",
    offerIds: new Set(
      light.flatMap((l) =>
        l.kind === "file" && l.label === "make_file" && l.offerId ? [l.offerId] : []
      )
    ),
  };
}

/** Each record's served steps for a poll, by record id (`after` per record: only the rows the client lacks). */
export async function stepsOfRecords(
  db: Database,
  runId: string,
  recordIds: readonly string[],
  after: ReadonlyMap<string, number> = new Map()
): Promise<Map<string, TraceStep[]>> {
  const out = new Map<string, TraceStep[]>();
  for (const id of recordIds) {
    const r = await polledRecord(db, runId, id, after.get(id));
    out.set(id, r?.steps ?? []);
  }
  return out;
}

/**
 * One row whole (the one-row read): its prompt with every referenced system text filled back in from the row of
 * the record that keeps it, its reply and its tool result. Null when there is no such row.
 */
export async function wholeStep(
  db: Database,
  runId: string,
  roundId: string,
  seq: number
): Promise<TraceStep | null> {
  const where = and(
    eq(moeRunSteps.runId, runId),
    eq(moeRunSteps.roundId, roundId),
    gt(moeRunSteps.seq, 0)
  );
  const light = await db
    .select({
      seq: moeRunSteps.seq,
      parentSeq: moeRunSteps.parentSeq,
      kind: moeRunSteps.kind,
      label: moeRunSteps.label,
    })
    .from(moeRunSteps)
    .where(where);
  const [row] = await db
    .select()
    .from(moeRunSteps)
    .where(and(where, eq(moeRunSteps.seq, seq)))
    .limit(1);
  if (!row) return null;
  const [header] =
    seq === 1
      ? []
      : await db
          .select()
          .from(moeRunSteps)
          .where(and(where, eq(moeRunSteps.seq, 1)))
          .limit(1);
  const rows = [
    ...light
      .filter((l) => l.seq !== seq && l.seq !== 1)
      .map((l) => ({ ...row, ...l, input: null, output: null }) as MoeRunStepRow),
    ...(header ? [header] : []),
    row,
  ].sort((a, b) => a.seq - b.seq);
  const step = toServedSteps(rows).find((s) => s.seq === seq)!;
  const refs = (step.prompt?.messages ?? []).filter((m) => m.ref && !m.content);
  for (const m of refs) {
    const [kept] = await db
      .select({ messages: sql<unknown>`${moeRunSteps.input} -> 'prompt' -> 'messages'` })
      .from(moeRunSteps)
      .where(
        and(
          where,
          sql`${moeRunSteps.input} -> 'prompt' -> 'messages' @> ${JSON.stringify([{ hash: m.ref }])}::jsonb`
        )
      )
      .limit(1);
    const text = (Array.isArray(kept?.messages) ? kept.messages : []).find(
      (x: { hash?: unknown }) => x?.hash === m.ref
    ) as { content?: string } | undefined;
    if (typeof text?.content === "string") m.content = text.content;
  }
  return step;
}

/** A file_jobs row as the bench serves it. */
function toBenchFileJob(r: FileJobRow): BenchFileJobRow {
  return {
    id: r.id,
    kind: r.kind === "offer" ? "offer" : "job",
    offerId: r.offerId,
    threadId: r.threadId,
    workspaceId: r.workspaceId,
    format: r.format,
    status: r.status,
    tier: r.tier,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    heartbeatAt: r.heartbeatAt ? r.heartbeatAt.toISOString() : null,
    finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null,
    spentUsd: num(r.spentUsd),
    chargedUsd: num(r.chargedUsd),
    detail: r.detail ?? null,
  };
}

/** A chat's offers and jobs, oldest first. */
export async function jobsOfChat(db: Database, chatId: string): Promise<BenchFileJobRow[]> {
  const rows = await db
    .select()
    .from(fileJobs)
    .where(eq(fileJobs.threadId, chatId))
    .orderBy(asc(fileJobs.createdAt));
  return rows.map(toBenchFileJob);
}

/** An offer and the jobs started from it, oldest first. */
export async function offerLineage(db: Database, offerId: string): Promise<BenchFileJobRow[]> {
  const rows = await db
    .select()
    .from(fileJobs)
    .where(or(eq(fileJobs.id, offerId), eq(fileJobs.offerId, offerId)))
    .orderBy(asc(fileJobs.createdAt));
  return rows.map(toBenchFileJob);
}

/** One file_jobs row by id (an offer or a job), or null. */
export async function fileJobById(db: Database, id: string): Promise<BenchFileJobRow | null> {
  const [row] = await db.select().from(fileJobs).where(eq(fileJobs.id, id)).limit(1);
  return row ? toBenchFileJob(row) : null;
}

/**
 * The parts rows (shared bench-docs.ts FILING_PARTS_LABEL) of a chat's filing records, by record id: the parts each
 * filing touched and their snapshot. A record with no such row (nothing written, or filed before the row existed), or
 * one the store had to cut, is left out.
 */
export async function filingPartsOf(
  db: Database,
  runId: string,
  recordIds: readonly string[]
): Promise<Map<string, { parts: FilingParts; snapshot: FilingSnapshot }>> {
  const out = new Map<string, { parts: FilingParts; snapshot: FilingSnapshot }>();
  if (!recordIds.length) return out;
  const rows = await db
    .select({ roundId: moeRunSteps.roundId, output: moeRunSteps.output })
    .from(moeRunSteps)
    .where(
      and(
        eq(moeRunSteps.runId, runId),
        inArray(moeRunSteps.roundId, [...recordIds]),
        eq(moeRunSteps.kind, "report"),
        eq(moeRunSteps.label, FILING_PARTS_LABEL)
      )
    );
  for (const r of rows) {
    const o = r.output as { parts?: FilingParts; toolResult?: FilingSnapshot } | null;
    if (!o?.parts || !Array.isArray(o.toolResult?.parts)) continue;
    out.set(r.roundId, { parts: o.parts, snapshot: o.toolResult });
  }
  return out;
}
