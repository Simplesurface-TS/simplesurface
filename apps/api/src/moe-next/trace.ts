// The turn record: one row per step of a Moe turn, written off the answer path (the Moe bench's source of truth).
//
// A turn (a "round", identified by the orchestrator's roundId) makes a TurnRecord. Call sites add steps as they
// happen: `step()` for work that has a start and an end, `done()` for a step already measured (a model call, a
// search). Rows buffer in memory with a synchronous seq (call order), and a 250 ms unref'd timer flushes them
// through one serial promise chain, so a slow or dead database never delays the turn. Nothing awaits the record on
// the answer path: the orchestrator calls `void rec.finish(...)` and moves on.
//
// Off by default: without MOE_TRACE=1 `startTurnRecord` returns one frozen no-op record. It allocates nothing,
// arms no timers and never touches the database; call sites that build an input object guard with `rec.enabled`.
// With MOE_TRACE=1 the record is written on every service but the live-named one, and on that one only for a bench
// workspace (name starts with "bench "): Joshua's decision of 19 Oct 2026, "Preview on; live bench-only; 90 days"
// (moeTraceEnabledFor, below). Rows are kept 90 days (lib/moe-trace-reap.ts).
//
// Rules the writer keeps (docs: the Moe bench plan, "The turn record"):
//   - input/output are capped at 64 KB each ({cut:true, preview});
//   - at most 400 rows per round: the 401st becomes one `note` "trace truncated" and later rows are dropped (the
//     final `done` row is always written);
//   - one failed insert logs `moe.trace.write_failed` once and marks the record dead: later rows drop;
//   - `finish()` closes still-open steps with {abandoned:true} and writes `done` last.
//
// Bench workspaces' records are also sent, row by row, as OpenTelemetry spans to the trace viewer (Langfuse) when it is
// configured: lib/telemetry/moe-spans.ts, docs/observability.md. That copy is off the answer path too.
//
// This module never imports from routes/.
import os from "node:os";
import { createHash } from "node:crypto";
import {
  TRACE_RECORD_HEADER_LABEL,
  type LedgerEntry,
  type TraceDecision,
  type TracePrompt,
  type TraceRecordHeader,
  type TraceReply,
  type TraceStepKind,
} from "@simplesurface/shared";
import type { Database } from "../db/index.js";
import { moeRunSteps } from "../db/schema.js";
import { pgErrorCode } from "../db/pg-error.js";
import { BENCH_WORKSPACE_PREFIX, LIVE_SERVICE_NAME } from "../evals/bench/flag.js";
import { sanitizeForJsonb, sanitizeStringForJsonb } from "../lib/sanitize-jsonb.js";
import { captureOf } from "./call-capture.js";
import { keysReadHere } from "../moe-content/store.js";
import {
  isBenchWorkspaceName,
  moeSpanTracer,
  startRecordSpans,
  type RecordSpans,
} from "../lib/telemetry/moe-spans.js";
import type { Tracer } from "@opentelemetry/api";

/**
 * Whether MOE_TRACE is switched on for this service at all (the flag, nothing else). On the live service this does not
 * mean every turn is recorded: `moeTraceEnabledFor` decides per workspace. The bench's own reads use this to say
 * whether a bench turn here writes rows.
 */
export function moeTraceEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.MOE_TRACE === "1";
}

/**
 * Whether one turn's record is written (startTurnRecord). Joshua's decision of 19 Oct 2026 for the Moe bench
 * ("Preview on; live bench-only; 90 days"): with MOE_TRACE=1 the record is written on every service except the
 * live-named one, and on that one only for a workspace whose name starts with "bench ". Without a name on the live
 * service it is off (the safe default).
 */
export function moeTraceEnabledFor(
  workspaceName: string | null | undefined,
  env: Record<string, string | undefined> = process.env
): boolean {
  if (env.MOE_TRACE !== "1") return false;
  if (env.K_SERVICE !== LIVE_SERVICE_NAME) return true;
  return typeof workspaceName === "string" && workspaceName.startsWith(BENCH_WORKSPACE_PREFIX);
}

/**
 * True when `moeTraceEnabledFor` needs the workspace's name to decide: the flag is on and this is the live-named
 * service. Everywhere else the answer is known without it. Even there the turn handler reads the name only for a turn
 * whose request says `bench: true` (the Moe bench's own turns), so a real user's live turn does no read and records
 * nothing.
 */
export function moeTraceNeedsWorkspaceName(
  env: Record<string, string | undefined> = process.env
): boolean {
  return env.MOE_TRACE === "1" && env.K_SERVICE === LIVE_SERVICE_NAME;
}

export const FLUSH_INTERVAL_MS = 250;
/** Each of a row's input and output is cut past this many bytes of JSON. */
export const MAX_FIELD_BYTES = 64 * 1024;
/**
 * A row that carries the full record (a model call's prompt and reply, a tool's exact arguments and result, a decision:
 * the reserved keys below) may hold this much per field. The texts in it are cut to size before the row is written
 * (call-capture.ts fitCall: prompt and reply together within MAX_CALL_BYTES; clipText for a tool's), each with a
 * marker, so this cap is a backstop that is not reached in practice.
 */
export const MAX_RICH_FIELD_BYTES = 208 * 1024;
/** The keys of a row's input/output that hold the full record; the steps route lifts them into TraceStep's fields. */
const RICH_KEYS = ["prompt", "reply", "toolArgs", "toolResult", "decision", "record"] as const;
/** Rows kept per round before the rest are dropped (the truncation note and the final `done` are extra). */
export const MAX_ROWS = 400;
const PREVIEW_CHARS = 2_000;
const MAX_MS = 2_000_000_000;
const MAX_USD = 9_999;

export type TraceTokens = { input?: number; cachedInput?: number; output?: number };

/** One row as the store takes it (the shape of `moe_run_steps`, with real dates). */
export type TraceRow = {
  runId: string;
  roundId: string;
  workspaceId: string;
  seq: number;
  parentSeq: number | null;
  kind: TraceStepKind;
  label: string;
  startedAt: Date;
  endedAt: Date | null;
  ms: number;
  model: string | null;
  host: string | null;
  tokens: TraceTokens | null;
  usd: number;
  input: unknown;
  output: unknown;
};

/** Where rows go. Tests use `memoryTraceStore()`; production `dbTraceStore(adminDb)`. */
export type TraceStore = { insert(rows: TraceRow[]): Promise<void> };

export type StepMeta = {
  model?: string | null;
  host?: string | null;
  tokens?: TraceTokens | null;
  usd?: number;
};

export type StepHandle = {
  readonly seq: number;
  /** Ends the step with what came out of it. A second end/fail is ignored. */
  end(output?: unknown, meta?: StepMeta): void;
  /** Ends the step as failed: output is {error}. */
  fail(err: unknown): void;
};

/** A step already measured. `startedAt` is epoch ms or an ISO string; absent it is `now - ms`. */
export type DoneStep = StepMeta & {
  input?: unknown;
  output?: unknown;
  startedAt?: number | string | Date;
  ms?: number;
  parentSeq?: number | null;
};

/**
 * How the turn ended: the output of the final `done` row. The row also says which content keys the record's request
 * read (`content.read`, from its content scope: moe-content/store.ts keysReadHere), unless the record has no scope.
 */
export type TurnOutcome = {
  ok: boolean;
  stopReason?: string | null;
  error?: string;
  /** The answer only asked the analyst questions (moe-next asksTheAnalyst): the Bench's "Asked first". */
  asked?: boolean;
};

export interface TurnRecord {
  readonly enabled: boolean;
  /**
   * Whether this record's rows are also sent as spans to the trace viewer (lib/telemetry/moe-spans.ts): a bench
   * workspace's record with Langfuse configured. A record started inside it (a filing, a job) inherits it.
   */
  readonly spans: boolean;
  step(
    kind: TraceStepKind,
    label: string,
    input?: unknown,
    opts?: { parentSeq?: number | null }
  ): StepHandle;
  /** Adds an already-measured step. Returns its seq (-1 when dropped or off). */
  done(kind: TraceStepKind, label: string, d?: DoneStep): number;
  /** Closes open steps, writes the final `done` row and flushes. Resolves when the store has the rows. Never awaited on the answer path. */
  finish(outcome?: TurnOutcome): Promise<void>;
}

export type TraceLog = { warn(obj: Record<string, unknown>, msg: string): void };

const NOOP_HANDLE: StepHandle = Object.freeze({
  seq: -1,
  end() {},
  fail() {},
});
const RESOLVED: Promise<void> = Promise.resolve();

/** The record of a turn with tracing off. One shared frozen object. */
export const NOOP_TURN_RECORD: TurnRecord = Object.freeze({
  enabled: false,
  spans: false,
  step: () => NOOP_HANDLE,
  done: () => -1,
  finish: () => RESOLVED,
});

const MAX_ERROR_CHARS = 300;

/**
 * An error's message as the record may keep it: the message only (never the stack or the error object), with links
 * and anything that looks like a key or token taken out, cut to 300 characters.
 */
export function redactErrorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "unknown error";
  return sanitizeStringForJsonb(raw)
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[link]")
    .replace(/\bBearer\s+\S+/gi, "Bearer [redacted]")
    .replace(
      /\b(api[_-]?key|token|secret|password|authorization)\b\s*[:=]\s*\S+/gi,
      "$1=[redacted]"
    )
    .replace(/\b[A-Za-z0-9_-]{24,}\b/g, "[redacted]")
    .slice(0, MAX_ERROR_CHARS);
}

/** True when a field carries one of the reserved keys of the full record (it may then hold MAX_RICH_FIELD_BYTES). */
const isRich = (v: unknown): boolean =>
  !!v && typeof v === "object" && !Array.isArray(v) && RICH_KEYS.some((k) => k in (v as object));

/** A value as stored: strings made safe for jsonb, and anything over the cap replaced by a preview. */
export function capField(
  value: unknown,
  maxBytes = isRich(value) ? MAX_RICH_FIELD_BYTES : MAX_FIELD_BYTES
): unknown {
  if (value === undefined) return null;
  let json: string | undefined;
  try {
    json = JSON.stringify(value);
  } catch {
    return { cut: true, preview: "[not serialisable]" };
  }
  if (json === undefined) return null;
  const bytes = Buffer.byteLength(json);
  if (bytes > maxBytes) {
    // A field with the full record keeps as much of its JSON as fits, its head and its tail (the end of a prompt is
    // often what the model read last); any other field keeps a short preview as before.
    if (maxBytes > MAX_FIELD_BYTES) {
      const keep = Math.floor((maxBytes / 2) * (json.length / bytes));
      const head = Math.floor(keep * 0.7);
      return {
        cut: true,
        bytes,
        preview: sanitizeStringForJsonb(
          `${json.slice(0, head)}…[${json.length - keep} characters cut]…${json.slice(json.length - (keep - head))}`
        ),
      };
    }
    return { cut: true, preview: sanitizeStringForJsonb(json.slice(0, PREVIEW_CHARS)) };
  }
  return sanitizeForJsonb(value);
}

/** Per record, the system prompts already stored (by hash): each is kept once, on the first row that sends it. */
const storedSystem = new WeakMap<TurnRecord, Set<string>>();
/** A system prompt shorter than this is kept on every row (a reference would save nothing). */
const DEDUPE_CHARS = 1_000;

/**
 * The prompt as one record keeps it: each distinct system text whole on the first row that sends it (with its
 * `hash`), and on every later row of the record as `ref` with an empty content. The one-row read fills it back in.
 */
export function dedupePrompt(rec: TurnRecord, prompt: TracePrompt): TracePrompt {
  let seen = storedSystem.get(rec);
  if (!seen) storedSystem.set(rec, (seen = new Set()));
  const s = seen;
  return {
    ...prompt,
    messages: prompt.messages.map((m) => {
      if (m.role !== "system" || m.content.length < DEDUPE_CHARS) return m;
      const hash = createHash("sha256").update(m.content).digest("hex").slice(0, 16);
      if (s.has(hash)) return { ...m, content: "", ref: hash };
      s.add(hash);
      return { ...m, hash };
    }),
  };
}

const clampMs = (n: number | undefined): number =>
  Number.isFinite(n) ? Math.min(MAX_MS, Math.max(0, Math.round(n as number))) : 0;
const clampUsd = (n: number | undefined): number =>
  Number.isFinite(n) ? Math.min(MAX_USD, Math.max(0, n as number)) : 0;
/** The SQLSTATE (or other code) an error carries, on it or on its cause: a string, or nothing. */
const errorCode = (err: unknown): string | null => {
  try {
    return (
      pgErrorCode(err) ??
      (typeof (err as { code?: unknown })?.code === "string"
        ? (err as { code: string }).code
        : null)
    );
  } catch {
    return null;
  }
};
const text = (s: string | null | undefined): string | null =>
  typeof s === "string" ? sanitizeStringForJsonb(s) : null;

export function startTurnRecord(opts: {
  runId: string;
  roundId: string;
  workspaceId: string;
  /**
   * The workspace's name, read only where the gate needs it (the live-named service: moeTraceNeedsWorkspaceName) and
   * only for a bench turn (the orchestrator reads it when the request says `bench: true`). Absent there, the record
   * stays off; off the live service it is not looked at.
   */
  workspaceName?: string | null;
  store?: TraceStore;
  now?: () => number;
  env?: Record<string, string | undefined>;
  log?: TraceLog;
  /**
   * The caller has already decided this record is wanted (scoped-record.ts: a record written after a traced turn, on
   * the live-named service only for a chat that has one). MOE_TRACE=1 is still required.
   */
  decided?: boolean;
  /** Rows kept before the rest are dropped (default MAX_ROWS; a file job's record keeps more). */
  maxRows?: number;
  /**
   * Whether the rows also go to the trace viewer as spans. Absent, it is decided by `workspaceName` (a bench
   * workspace's, which the turn handler reads only for a platform admin's bench turn). Either way only when Langfuse is
   * configured (or a `tracer` is given). A caller that decided otherwise (scoped-record.ts) passes it.
   */
  spans?: boolean;
  /** The root span's name in the viewer (default "Moe turn"). */
  spanName?: string;
  /** The tracer spans go to (tests); absent, the shared one, or none when Langfuse is not configured. */
  tracer?: Tracer | null;
}): TurnRecord {
  const env = opts.env ?? process.env;
  const on = opts.decided ? moeTraceEnabled(env) : moeTraceEnabledFor(opts.workspaceName, env);
  if (!on || !opts.store) return NOOP_TURN_RECORD;
  const store = opts.store;
  const now = opts.now ?? Date.now;
  const { runId, roundId, workspaceId } = opts;
  const maxRows = opts.maxRows ?? MAX_ROWS;

  const startedAtMs = now();
  const sink = recordSpans(opts, env, startedAtMs);
  let seq = 0;
  let kept = 0;
  let truncated = false;
  let dead = false;
  let closed = false;
  let finished: Promise<void> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let chain: Promise<void> = Promise.resolve();
  const buffer: TraceRow[] = [];
  const open = new Map<number, OpenStep>();

  type OpenStep = {
    seq: number;
    parentSeq: number | null;
    kind: TraceStepKind;
    label: string;
    startedAt: number;
    input: unknown;
  };

  /** The record stops for good: one warning (the message and code only, never the error object), later rows drop. */
  const kill = (err: unknown): void => {
    if (dead) return;
    dead = true;
    buffer.length = 0;
    if (timer) clearTimeout(timer);
    timer = undefined;
    try {
      opts.log?.warn(
        { message: redactErrorText(err), code: errorCode(err), runId, roundId },
        "moe.trace.write_failed"
      );
    } catch {
      // A broken logger must not break the turn either.
    }
  };
  /** Runs a public method's body so that nothing it does can throw into the turn. */
  const safely = <T>(fallback: T, body: () => T): T => {
    try {
      return body();
    } catch (err) {
      kill(err);
      return fallback;
    }
  };

  const flush = (): void => {
    timer = undefined;
    if (!buffer.length) return;
    const batch = buffer.splice(0);
    chain = chain.then(() => (dead ? undefined : store.insert(batch))).catch(kill);
  };
  const schedule = (): void => {
    if (timer || dead) return;
    timer = setTimeout(flush, FLUSH_INTERVAL_MS);
    timer.unref?.();
  };
  const enqueue = (row: TraceRow): void => {
    // The viewer gets the row even once the store has failed (so the final `done` still closes the trace).
    if (sink) {
      try {
        sink.row(row);
      } catch {
        // The viewer's copy is a convenience: a failure there never touches the record or the turn.
      }
    }
    if (dead) return;
    buffer.push(row);
    schedule();
  };
  const row = (
    r: Pick<TraceRow, "seq" | "parentSeq" | "kind" | "label"> & {
      startedAt: number;
      endedAt: number | null;
      ms: number;
      input?: unknown;
      output?: unknown;
    } & StepMeta
  ): TraceRow => ({
    runId,
    roundId,
    workspaceId,
    seq: r.seq,
    parentSeq: r.parentSeq,
    kind: r.kind,
    label: sanitizeStringForJsonb(r.label).slice(0, 500),
    startedAt: new Date(r.startedAt),
    endedAt: r.endedAt === null ? null : new Date(r.endedAt),
    ms: clampMs(r.ms),
    model: text(r.model),
    host: text(r.host),
    tokens: r.tokens ?? null,
    usd: clampUsd(r.usd),
    input: capField(r.input),
    output: capField(r.output),
  });

  /** Takes a place in the round's quota. False once it is full (the first refusal writes the truncation note). */
  const reserve = (): boolean => {
    if (closed || dead) return false;
    if (kept < maxRows) {
      kept++;
      return true;
    }
    if (!truncated) {
      truncated = true;
      const at = now();
      enqueue(
        row({
          seq: ++seq,
          parentSeq: null,
          kind: "note",
          label: "trace truncated",
          startedAt: at,
          endedAt: at,
          ms: 0,
          output: { max: maxRows },
        })
      );
    }
    return false;
  };

  const endStep = (s: OpenStep, output: unknown, meta?: StepMeta): void => {
    if (!open.delete(s.seq)) return;
    const at = now();
    enqueue(
      row({
        seq: s.seq,
        parentSeq: s.parentSeq,
        kind: s.kind,
        label: s.label,
        startedAt: s.startedAt,
        endedAt: at,
        ms: at - s.startedAt,
        input: s.input,
        output,
        ...meta,
      })
    );
  };

  const record: TurnRecord = {
    enabled: true,
    spans: sink !== null,
    step: (kind, label, input, o) =>
      safely<StepHandle>(NOOP_HANDLE, () => {
        if (!reserve()) return NOOP_HANDLE;
        const s: OpenStep = {
          seq: ++seq,
          parentSeq: o?.parentSeq ?? null,
          kind,
          label,
          startedAt: now(),
          input,
        };
        open.set(s.seq, s);
        return {
          seq: s.seq,
          end: (output, meta) => safely(undefined, () => endStep(s, output, meta)),
          fail: (err) =>
            safely(undefined, () => endStep(s, { error: redactErrorText(err) }, undefined)),
        };
      }),
    done: (kind, label, d = {}) =>
      safely(-1, () => {
        if (!reserve()) return -1;
        const ms = clampMs(d.ms);
        const at = now();
        const started =
          d.startedAt === undefined
            ? at - ms
            : typeof d.startedAt === "number"
              ? d.startedAt
              : new Date(d.startedAt).getTime();
        const begun = Number.isFinite(started) ? started : at - ms;
        const s = ++seq;
        enqueue(
          row({
            seq: s,
            parentSeq: d.parentSeq ?? null,
            kind,
            label,
            startedAt: begun,
            endedAt: begun + ms,
            ms,
            input: d.input,
            output: d.output,
            model: d.model,
            host: d.host,
            tokens: d.tokens,
            usd: d.usd,
          })
        );
        return s;
      }),
    finish(outcome = { ok: true }) {
      if (finished) return finished;
      safely(undefined, () => {
        for (const s of [...open.values()]) endStep(s, { abandoned: true });
        closed = true;
        const at = now();
        const read = keysReadHere();
        enqueue(
          row({
            seq: ++seq,
            parentSeq: null,
            kind: "done",
            label: outcome.ok ? "Done" : "Stopped",
            startedAt: startedAtMs,
            endedAt: at,
            ms: at - startedAtMs,
            output: {
              ok: outcome.ok,
              ...(outcome.stopReason ? { stopReason: outcome.stopReason } : {}),
              ...(outcome.error ? { error: redactErrorText(outcome.error) } : {}),
              ...(outcome.asked ? { asked: true } : {}),
              // The keys this request read, from memory: no I/O, one more field on the row already written.
              ...(read ? { content: { read } } : {}),
            },
          })
        );
      });
      closed = true;
      if (timer) clearTimeout(timer);
      safely(undefined, flush);
      finished = chain;
      return finished;
    },
  };
  return record;
}

/** The record's span sink, when its rows go to the trace viewer; null otherwise (and on any failure to start one). */
function recordSpans(
  opts: Parameters<typeof startTurnRecord>[0],
  env: Record<string, string | undefined>,
  startedAt: number
): RecordSpans | null {
  try {
    if (!(opts.spans ?? isBenchWorkspaceName(opts.workspaceName))) return null;
    const tracer = opts.tracer !== undefined ? opts.tracer : moeSpanTracer(env);
    if (!tracer) return null;
    return startRecordSpans(tracer, {
      runId: opts.runId,
      roundId: opts.roundId,
      workspaceId: opts.workspaceId,
      name: opts.spanName ?? "Moe turn",
      startedAt,
    });
  } catch {
    return null;
  }
}

/** The production store: one batch INSERT per flush, `ON CONFLICT DO NOTHING` so a retried flush adds nothing twice. */
export function dbTraceStore(db: Database): TraceStore {
  return {
    async insert(rows) {
      if (!rows.length) return;
      await db
        .insert(moeRunSteps)
        .values(rows.map((r) => ({ ...r, usd: r.usd.toFixed(6) })))
        .onConflictDoNothing();
    },
  };
}

/** A store in memory, for tests. Same (runId, roundId, seq) twice is kept once, as the table does. */
export function memoryTraceStore(): TraceStore & { rows: TraceRow[] } {
  const rows: TraceRow[] = [];
  return {
    rows,
    async insert(batch) {
      for (const r of batch) {
        if (rows.some((x) => x.runId === r.runId && x.roundId === r.roundId && x.seq === r.seq))
          continue;
        rows.push(r);
      }
    },
  };
}

/** A paid step as the turn's cost trace holds it (moe-next/run.ts TurnStep), structurally. */
export type TurnStepLike = {
  step: string;
  model?: string;
  host?: string;
  ms: number;
  usd: number;
  tokens?: { in: number; cached: number; out: number };
  startedAt?: number;
  input?: unknown;
  output?: unknown;
  /**
   * The model call this step paid for (moe-next/llm.ts CallResult): when the turn's calls are captured
   * (call-capture.ts attachCalls), its prompt and reply go on the row beside the summary.
   */
  call?: object;
};

/** A summary as an object the full record can sit beside (a non-object summary is kept under `summary`). */
const withRich = (summary: unknown, rich: Record<string, unknown>): Record<string, unknown> =>
  summary && typeof summary === "object" && !Array.isArray(summary)
    ? { ...(summary as Record<string, unknown>), ...rich }
    : summary === undefined || summary === null
      ? rich
      : { summary, ...rich };

/**
 * Mirrors one paid step into the record: a model call becomes a `model` row, a search or page read's provider cost a
 * `spend` row. The cost trace (for metering) and the record share this one source, so nothing is measured twice. A
 * model step whose call was captured carries the call's prompt (`input.prompt`) and reply (`output.reply`).
 */
export function mirrorTurnStep(rec: TurnRecord, s: TurnStepLike): void {
  if (!rec.enabled) return;
  const isModel = !!(s.model || s.host);
  // R1: the hosts the call gave up on before this one answered, each its own row under the same step, first.
  if (isModel && s.call)
    recordHostAttempts(rec, s.step, {
      model: s.model ?? null,
      attempts: (s.call as { attempts?: HostAttemptLike[] }).attempts,
    });
  const captured = isModel && s.call ? captureOf(s.call) : undefined;
  const input = captured
    ? withRich(s.input, { prompt: dedupePrompt(rec, captured.prompt) })
    : s.input;
  const output = captured ? withRich(s.output, { reply: captured.reply }) : s.output;
  rec.done(isModel ? "model" : "spend", isModel ? s.step : `${s.step} cost`, {
    input,
    output,
    startedAt: s.startedAt,
    ms: s.ms,
    model: s.model ?? null,
    host: s.host ?? null,
    tokens: s.tokens
      ? { input: s.tokens.in, cachedInput: s.tokens.cached, output: s.tokens.out }
      : null,
    usd: s.usd,
  });
}

/** One host a model call gave up on (moe-next/llm.ts HostAttempt), structurally. */
export type HostAttemptLike = {
  host: string;
  startedAt: number;
  ms: number;
  why: number | string | null;
  error: string;
  /** The call's kind (its lane), when the call named it. */
  kind?: string;
};

/**
 * R1: each host a model call gave up on, as a `model` row labelled like the call's own (so it sits on the same node):
 * the host, how long the call waited on it and why it was left, at no cost. The row of the host that answered follows.
 */
export function recordHostAttempts(
  rec: TurnRecord,
  label: string,
  d: { model: string | null; attempts?: readonly HostAttemptLike[]; parentSeq?: number | null }
): void {
  if (!rec.enabled || !d.attempts?.length) return;
  for (const a of d.attempts) {
    const error = redactErrorText(a.error);
    rec.done("model", label, {
      parentSeq: d.parentSeq ?? null,
      startedAt: a.startedAt,
      ms: a.ms,
      model: d.model,
      host: a.host,
      tokens: null,
      usd: 0,
      input: { hostAttempt: { host: a.host } },
      output: {
        finish: "error",
        hostFailed: { why: a.why, waitedMs: a.ms, ...(a.kind ? { kind: a.kind } : {}) },
        reply: { text: null, finish: "error", error },
      },
    });
  }
}

// ── Records written outside a turn, and the full record's rows (Move 2a) ──────────────────────────────────────────

/** The instance writing a row: the Cloud Run revision, else the host name. */
export const instanceName = (): string => process.env.K_REVISION || os.hostname();

/**
 * A non-turn record's first row (seq 1): who wrote it and what it is about. The runs list leaves such records out, and
 * the bench's job and chat reads find them by it.
 */
export function writeRecordHeader(
  rec: TurnRecord,
  header: Omit<TraceRecordHeader, "instance">
): void {
  if (!rec.enabled) return;
  rec.done("note", TRACE_RECORD_HEADER_LABEL, {
    input: { record: { ...header, instance: instanceName() } },
  });
}

/** A model call written by the capture itself (a record outside the turn: a job, a filing, a post-turn request). */
export function recordModelCall(
  rec: TurnRecord,
  label: string,
  d: StepMeta & {
    startedAt: number;
    ms: number;
    prompt: TracePrompt;
    reply: TraceReply;
    parentSeq?: number | null;
  }
): void {
  if (!rec.enabled) return;
  rec.done("model", label, {
    parentSeq: d.parentSeq ?? null,
    startedAt: d.startedAt,
    ms: d.ms,
    model: d.model ?? null,
    host: d.host ?? null,
    tokens: d.tokens ?? null,
    usd: d.usd ?? 0,
    input: { prompt: dedupePrompt(rec, d.prompt) },
    output: { finish: d.reply.finish, reply: d.reply },
  });
}

/**
 * One tool call of the research loop (tools.ts runTool): the arguments exactly as the model sent them and the exact
 * text handed back, beside the tool's own rows. `decision` when a check decided the result.
 */
export function recordToolCall(
  rec: TurnRecord,
  name: string,
  d: {
    args: unknown;
    result: unknown;
    startedAt: number;
    ms: number;
    decision?: TraceDecision | null;
  }
): void {
  if (!rec.enabled) return;
  rec.done("note", `tool ${name}`, {
    startedAt: d.startedAt,
    ms: d.ms,
    input: { toolArgs: d.args },
    output: { toolResult: d.result, ...(d.decision ? { decision: d.decision } : {}) },
  });
}

/**
 * One entry of the turn ledger (H1, moe-next/ledger.ts), as it was appended: the typed outcome of an acting call, for
 * the Bench's "What Moe did". Beside the call's own `tool <name>` row.
 */
export function recordLedgerEntry(rec: TurnRecord, entry: LedgerEntry): void {
  if (!rec.enabled) return;
  rec.done("note", `ledger ${entry.tool}`, { output: { ledger: entry } });
}

/**
 * A row's input with the activity line's stable id added (`input.line`, read back by shared nodes.ts `lineOf`): an
 * object input keeps its fields, anything else is kept under `value`. content/quickwins.
 */
export function withLineId(input: unknown, line: string): Record<string, unknown> {
  if (input === undefined || input === null) return { line };
  if (typeof input === "object" && !Array.isArray(input))
    return { ...(input as Record<string, unknown>), line };
  return { value: input, line };
}
