// Records written outside a chat turn (the Moe bench, Move 2a): an offer's life after its turn, a file job, something
// another request or instance did to a job, a filing, a request after the turn (next questions, reply chips).
//
// Each writer is its own record: (runId = the chat's moe_runs id, roundId = the job's id for the job's own run, else a
// fresh id), so two writers never share a round (a record numbers its rows from 1, and the store keeps the first row
// of a seq). Its first row is the header (trace.ts writeRecordHeader) naming the scope and what it is about; the
// bench's job and chat reads find a job's records by it.
//
// The gate (Joshua's decision of 20 Oct: zero extra reads for real users on the live service), decided before any
// read, the links included:
//   - MOE_TRACE off: nothing, anywhere.
//   - Every service but the live-named one: every chat is recorded, like the turn, with no read for the gate.
//   - The live-named one: only work that carries the bench marker. Inside a traced turn (a bench turn: its filing,
//     anything it spawns) the turn's own record context is the marker. A request after the turn carries it as
//     `bench: true`, which the web sends only from a bench workspace; then, and only then, the workspace is read once
//     to confirm it: its name carries the bench prefix AND its owner, or the caller, is a platform admin (as the turn
//     and planEval require: a name alone is anyone's to choose, so a user could name a workspace "bench ..." and have
//     their file jobs recorded; review of PR #915, finding 9). No marker: no read and no write. A job inherits its
//     Start request's.
//
// The trace viewer (lib/telemetry/moe-spans.ts): a record is also sent as spans only for a bench workspace. Inside a
// traced turn it follows the turn's own record; a bench-marked request outside one is confirmed by the same read as
// above, on every service, and only where the viewer is configured. A failed read there sends nothing and records on.
import { randomUUID } from "node:crypto";
import type { Tracer } from "@opentelemetry/api";
import { eq } from "drizzle-orm";
import type { TraceRecordHeader } from "@simplesurface/shared";
import type { Database } from "../db/index.js";
import { users, workspaces } from "../db/schema.js";
import { BENCH_WORKSPACE_PREFIX } from "../evals/bench/flag.js";
import { moeSpansConfigured } from "../lib/telemetry/moe-spans.js";
import { currentCallRecord } from "./call-capture.js";
import {
  NOOP_TURN_RECORD,
  dbTraceStore,
  moeTraceEnabled,
  moeTraceNeedsWorkspaceName,
  startTurnRecord,
  writeRecordHeader,
  type TraceLog,
  type TraceStore,
  type TurnRecord,
} from "./trace.js";

/** Rows a job's own record may keep (a big deck makes many model calls); every other record keeps the turn's 400. */
const MAX_JOB_ROWS = 1_500;

/** The links a header names that need a read to find (the answer's turn, a retried job): read only once the gate passed. */
type HeaderLinks = Partial<
  Pick<TraceRecordHeader, "forRoundId" | "parentJobId" | "parentInferred">
>;

export type ScopedRecordInput = Omit<TraceRecordHeader, "instance"> & {
  /** The chat (moe_runs.id) the record belongs to. */
  runId: string;
  workspaceId: string;
  /** The record's roundId: the job's id for a job's own run; absent, a fresh one. */
  recordId?: string;
  /** Header fields worked out by a read; called only when the record is on, and its answer wins. */
  links?: () => Promise<HeaderLinks>;
};

/**
 * What the request says about itself: `bench: true` only from a bench workspace (the web's marker), and who sent it
 * (a platform admin's bench request records in a bench workspace owned by someone else, as the turn does).
 */
export type RecordGate = { bench?: boolean; userId?: string | null };

/**
 * Starts records outside a turn. `on(gate)` answers without any read: false means `start` gives the off record and
 * reads nothing, so callers check it before any read of their own.
 */
export type RecordStarter = {
  on(gate?: RecordGate): boolean;
  start(h: ScopedRecordInput, gate?: RecordGate): Promise<TurnRecord>;
};

/** A starter that never records (tests, and a caller with no database handle). */
export const NO_RECORDS: RecordStarter = {
  on: () => false,
  start: async () => NOOP_TURN_RECORD,
};

/** The starter as one request sees it: its own gate applied to every record it starts. */
export function gated(starter: RecordStarter | undefined, gate: RecordGate): RecordStarter {
  if (!starter) return NO_RECORDS;
  return { on: () => starter.on(gate), start: (h) => starter.start(h, gate) };
}

const isAdminRow = (u: { role: string | null; isAdmin: boolean | null } | undefined): boolean =>
  !!u && (u.role === "admin" || u.isAdmin === true);

/** Whether `userId` is a platform admin (the same signal as isPlatformAdmin). */
async function callerIsAdmin(db: Database, userId: string): Promise<boolean> {
  const [u] = await db
    .select({ role: users.role, isAdmin: users.isAdmin })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return isAdminRow(u);
}

/**
 * Whether a bench-marked request is really a bench one: its workspace's name carries the bench prefix AND its owner,
 * or the caller, is a platform admin.
 */
async function benchConfirmed(
  db: Database,
  workspaceId: string,
  userId: string | null | undefined
): Promise<boolean> {
  const [ws] = await db
    .select({ name: workspaces.name, role: users.role, isAdmin: users.isAdmin })
    .from(workspaces)
    .innerJoin(users, eq(users.id, workspaces.ownerId))
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  if (!ws?.name.startsWith(BENCH_WORKSPACE_PREFIX)) return false;
  return isAdminRow(ws) || (!!userId && (await callerIsAdmin(db, userId)));
}

export function scopedRecords(
  db: Database,
  opts: {
    log?: TraceLog;
    store?: TraceStore;
    env?: Record<string, string | undefined>;
    /** Where spans go (tests); absent, the shared trace viewer's tracer. */
    tracer?: Tracer | null;
  } = {}
): RecordStarter {
  const env = opts.env ?? process.env;
  const store = opts.store ?? dbTraceStore(db);
  /** No read: off, or (on the live-named service) neither inside a traced turn or job nor marked bench. */
  const on = (gate?: RecordGate): boolean => {
    if (!moeTraceEnabled(env)) return false;
    if (!moeTraceNeedsWorkspaceName(env)) return true;
    return !!currentCallRecord() || gate?.bench === true;
  };
  return {
    on,
    async start(h, gate) {
      if (!on(gate)) return NOOP_TURN_RECORD;
      try {
        const parent = currentCallRecord();
        // Inside a traced turn the record goes to the viewer as the turn's does.
        let spans = !!parent?.rec.spans;
        // On the live-named service a request's marker is confirmed by the workspace (bench requests only): its name,
        // and a platform admin as its owner or as the caller.
        if (moeTraceNeedsWorkspaceName(env) && !parent) {
          if (!(await benchConfirmed(db, h.workspaceId, gate?.userId))) return NOOP_TURN_RECORD;
          spans = true;
        } else if (!parent && gate?.bench === true && moeSpansConfigured(env)) {
          // Elsewhere every chat is recorded without a read; the viewer still gets only a confirmed bench one's.
          spans = await benchConfirmed(db, h.workspaceId, gate.userId).catch(() => false);
        }
        const links = h.links ? await h.links().catch(() => ({}) as HeaderLinks) : {};
        const rec = startTurnRecord({
          runId: h.runId,
          roundId: h.recordId ?? randomUUID(),
          workspaceId: h.workspaceId,
          store,
          env,
          decided: true,
          spans,
          spanName: `Moe ${h.scope}`,
          ...(opts.tracer !== undefined ? { tracer: opts.tracer } : {}),
          ...(opts.log ? { log: opts.log } : {}),
          ...(h.scope === "job" ? { maxRows: MAX_JOB_ROWS } : {}),
        });
        const parentInferred = links.parentInferred ?? h.parentInferred;
        writeRecordHeader(rec, {
          scope: h.scope,
          jobId: h.jobId,
          parentJobId: links.parentJobId ?? h.parentJobId,
          ...(parentInferred ? { parentInferred: true } : {}),
          forRoundId: links.forRoundId ?? h.forRoundId,
          messageId: h.messageId,
          ...(h.format ? { format: h.format } : {}),
        });
        return rec;
      } catch {
        // A record that cannot start is no record: the work goes on unrecorded.
        return NOOP_TURN_RECORD;
      }
    },
  };
}

/** A record started without letting its failure reach the work (the starter is optional where it is injected). */
export async function openRecord(
  starter: RecordStarter | undefined,
  h: ScopedRecordInput
): Promise<TurnRecord> {
  if (!starter?.on()) return NOOP_TURN_RECORD;
  return starter.start(h).catch(() => NOOP_TURN_RECORD);
}
