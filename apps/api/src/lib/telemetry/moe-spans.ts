/**
 * The Moe bench's turns as OpenTelemetry spans, for a trace viewer (Langfuse by default; docs/observability.md).
 *
 * Built from the turn record (moe-next/trace.ts) as it is written: one root span per record (a round), one child span
 * per row, sent by its own tracer provider (never the process-wide one in telemetry.ts, so no other span of the
 * process goes with them). Off the answer path like the record's own flush: spans are made in memory and a batch
 * processor posts them later; nothing here awaits the network, and nothing here can throw into the turn.
 *
 * Who is sent: only a bench workspace's records (name starts with "bench ", the same check the live service's record
 * makes), on every service, and only when Langfuse is fully configured. A real user's text never leaves the database.
 *
 * Ids are worked out, not stored: the trace id is the record's roundId as hex (shared traceIdForRecord, which the
 * bench's "Open trace" link uses too), the root's span id is hash(roundId, 0) and a row's is hash(roundId, seq). So a
 * row can name its parent (parentSeq) before the parent's own span exists (a step ends after its children).
 */

import { createHash, randomBytes } from "node:crypto";
import {
  ROOT_CONTEXT,
  SpanStatusCode,
  TraceFlags,
  trace,
  type Attributes,
  type Context,
  type Span,
  type Tracer,
} from "@opentelemetry/api";
import {
  BasicTracerProvider,
  BatchSpanProcessor,
  type IdGenerator,
  type SpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { traceIdForRecord } from "@simplesurface/shared";
import { BENCH_WORKSPACE_PREFIX } from "../../evals/bench/flag.js";
import type { TraceRow } from "../../moe-next/trace.js";
import { buildLangfuseExporter, langfuseConfig } from "./langfuse.js";

type Env = Record<string, string | undefined>;

/** Whether a workspace's records may be sent: a bench workspace by its name, nothing else. */
export const isBenchWorkspaceName = (name: string | null | undefined): boolean =>
  typeof name === "string" && name.startsWith(BENCH_WORKSPACE_PREFIX);

/**
 * Whether spans can be sent at all here: the turn record is on (MOE_TRACE=1, the spans are built from it) and Langfuse
 * is fully configured. The turn handler reads a bench turn's workspace name when this is true (to decide per turn).
 */
export function moeSpansConfigured(env: Env = process.env): boolean {
  return env.MOE_TRACE === "1" && langfuseConfig(env) !== null;
}

/** A span id from a record's round and a row's seq (0 = the record's root span): 16 hex characters, never all zero. */
export function spanIdFor(roundId: string, seq: number): string {
  const id = createHash("sha256").update(`${roundId}:${seq}`).digest("hex").slice(0, 16);
  return /^0+$/.test(id) ? "0000000000000001" : id;
}

/**
 * The ids the next started span takes. The SDK asks its id generator for a new span's ids inside `startSpan`, which
 * runs synchronously, so `withIds` sets them just before and clears them just after.
 */
let pending: { traceId: string; spanId: string } | null = null;
const ids: IdGenerator = {
  generateTraceId: () => pending?.traceId ?? randomBytes(16).toString("hex"),
  generateSpanId: () => pending?.spanId ?? randomBytes(8).toString("hex"),
};
function withIds<T>(traceId: string, spanId: string, start: () => T): T {
  pending = { traceId, spanId };
  try {
    return start();
  } finally {
    pending = null;
  }
}

/** A tracer provider for Moe's spans with worked-out ids, on the given processors. Not registered globally. */
export function moeTracerProvider(processors: SpanProcessor[]): BasicTracerProvider {
  return new BasicTracerProvider({ idGenerator: ids, spanProcessors: processors });
}

/**
 * Spans per export request. Langfuse Cloud takes at most 5 MB a request; a row's input and output are capped at 208 KB
 * each, so four of the largest rows stay well under it.
 */
const MAX_EXPORT_BATCH = 4;

let shared: { provider: BasicTracerProvider; tracer: Tracer } | null = null;
let sharedOff = false;

/** The tracer Moe's spans are sent with, made on first use; null when Langfuse is not configured. */
export function moeSpanTracer(env: Env = process.env): Tracer | null {
  if (shared) return shared.tracer;
  if (sharedOff) return null;
  const exporter = buildLangfuseExporter(env);
  if (!exporter) {
    sharedOff = true;
    return null;
  }
  const provider = moeTracerProvider([
    new BatchSpanProcessor(exporter, {
      maxExportBatchSize: MAX_EXPORT_BATCH,
      maxQueueSize: 1_024,
      scheduledDelayMillis: 1_000,
    }),
  ]);
  shared = { provider, tracer: provider.getTracer("simplesurface.moe") };
  return shared.tracer;
}

/** Sends what is still queued and stops (server shutdown, after the requests have drained). */
export async function shutdownMoeSpans(): Promise<void> {
  const s = shared;
  shared = null;
  if (s) await s.provider.shutdown();
}

/** The turn record's sink: each written row becomes a span; the final `done` row closes the root. */
export type RecordSpans = {
  row(r: TraceRow): void;
};

const json = (v: unknown): string | undefined => {
  if (v === null || v === undefined) return undefined;
  try {
    return typeof v === "string" ? v : JSON.stringify(v);
  } catch {
    return undefined;
  }
};

/** A row's error text, when its output says it failed (`{error}`). */
const errorOf = (output: unknown): string | null =>
  output && typeof output === "object" && typeof (output as { error?: unknown }).error === "string"
    ? (output as { error: string }).error
    : null;

/** A row's attributes: its model, tokens, cost, input and output (already capped by the record), kind and timing. */
export function rowAttributes(r: TraceRow): Attributes {
  const a: Attributes = {
    "langfuse.observation.type": r.kind === "model" ? "generation" : "span",
    "moe.step.kind": r.kind,
    "moe.step.seq": r.seq,
    "moe.step.ms": r.ms,
  };
  if (r.model) a["gen_ai.request.model"] = r.model;
  if (r.host) a["moe.host"] = r.host;
  if (r.tokens?.input !== undefined) a["gen_ai.usage.input_tokens"] = r.tokens.input;
  if (r.tokens?.output !== undefined) a["gen_ai.usage.output_tokens"] = r.tokens.output;
  if (r.tokens?.cachedInput !== undefined) a["moe.tokens.cached_input"] = r.tokens.cachedInput;
  if (r.usd > 0) a["gen_ai.usage.cost"] = r.usd;
  const input = json(r.input);
  const output = json(r.output);
  if (input !== undefined) a["langfuse.observation.input"] = input;
  if (output !== undefined) a["langfuse.observation.output"] = output;
  return a;
}

/**
 * Starts the spans of one record: its root span now (named `name`, `session.id` = the run), its rows as they come.
 * Null when the roundId is not a UUID (no trace id to work out) or the tracer fails; the record then sends nothing.
 */
export function startRecordSpans(
  tracer: Tracer,
  rec: { runId: string; roundId: string; workspaceId: string; name: string; startedAt: number }
): RecordSpans | null {
  const traceId = traceIdForRecord(rec.roundId);
  if (!traceId) return null;
  const rootId = spanIdFor(rec.roundId, 0);
  const parentCtx = (spanId: string): Context =>
    trace.setSpanContext(ROOT_CONTEXT, {
      traceId,
      spanId,
      traceFlags: TraceFlags.SAMPLED,
      isRemote: false,
    });
  let root: Span | null = withIds(traceId, rootId, () =>
    tracer.startSpan(
      rec.name,
      {
        startTime: rec.startedAt,
        attributes: {
          "session.id": rec.runId,
          "langfuse.session.id": rec.runId,
          "langfuse.trace.name": rec.name,
          "langfuse.trace.metadata.workspaceId": rec.workspaceId,
          "langfuse.trace.metadata.roundId": rec.roundId,
        },
      },
      ROOT_CONTEXT
    )
  );
  return {
    row(r) {
      if (!root) return;
      // The turn's opening row says what was asked: it is the trace's input too.
      if (r.kind === "gate" && r.input !== null) {
        const input = json(r.input);
        if (input !== undefined) root.setAttribute("langfuse.observation.input", input);
      }
      // The final row is the root's own end: how the turn ended is the trace's output.
      if (r.kind === "done" && r.parentSeq === null) {
        const output = json(r.output);
        if (output !== undefined) root.setAttribute("langfuse.observation.output", output);
        root.setAttribute("moe.step.ms", r.ms);
        const ok = (r.output as { ok?: unknown } | null)?.ok !== false;
        if (!ok) root.setStatus({ code: SpanStatusCode.ERROR, message: errorOf(r.output) ?? "" });
        root.end(r.endedAt ?? r.startedAt);
        root = null;
        return;
      }
      const parent = r.parentSeq === null ? rootId : spanIdFor(rec.roundId, r.parentSeq);
      const span = withIds(traceId, spanIdFor(rec.roundId, r.seq), () =>
        tracer.startSpan(
          r.label,
          { startTime: r.startedAt, attributes: rowAttributes(r) },
          parentCtx(parent)
        )
      );
      const err = errorOf(r.output);
      if (err !== null) span.setStatus({ code: SpanStatusCode.ERROR, message: err });
      span.end(r.endedAt ?? r.startedAt);
    },
  };
}

/** Test-only: forgets the shared provider so a test can configure Langfuse again. */
export function _resetMoeSpansForTests(): void {
  shared = null;
  sharedOff = false;
}
