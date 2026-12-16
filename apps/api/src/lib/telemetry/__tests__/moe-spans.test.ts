/**
 * The Moe bench's turns as spans (Langfuse trace viewing, phase 1): built from the turn record as it is written, only
 * for a bench workspace with a viewer configured, and never able to touch the turn.
 */
import { afterEach, describe, expect, it } from "vitest";
import { ExportResultCode, type ExportResult } from "@opentelemetry/core";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  type ReadableSpan,
  type SpanExporter,
} from "@opentelemetry/sdk-trace-base";
import { traceIdForRecord } from "@simplesurface/shared";

import { MAX_FIELD_BYTES, memoryTraceStore, startTurnRecord } from "../../../moe-next/trace.js";
import {
  _resetMoeSpansForTests,
  moeSpanTracer,
  moeSpansConfigured,
  moeTracerProvider,
  spanIdFor,
} from "../moe-spans.js";

const ids = {
  runId: "11111111-1111-4111-8111-111111111111",
  roundId: "22222222-2222-4222-8222-222222222222",
  workspaceId: "33333333-3333-4333-8333-333333333333",
};
const ON = { MOE_TRACE: "1" };
const LANGFUSE = {
  LANGFUSE_HOST: "https://cloud.langfuse.com",
  LANGFUSE_PUBLIC_KEY: "pk-lf-test",
  LANGFUSE_SECRET_KEY: "sk-lf-test",
};

function memoryTracer() {
  const exporter = new InMemorySpanExporter();
  const provider = moeTracerProvider([new SimpleSpanProcessor(exporter)]);
  return { exporter, tracer: provider.getTracer("test") };
}

/** One turn as the orchestrator writes it: a gate, a step with a model call inside it, a failed tool, the end. */
async function recordTurn(extra: Partial<Parameters<typeof startTurnRecord>[0]> = {}) {
  const store = memoryTraceStore();
  let t = 1_000_000;
  const rec = startTurnRecord({
    ...ids,
    store,
    env: ON,
    workspaceName: "bench smoke",
    now: () => t,
    ...extra,
  });
  rec.done("gate", "gate", { input: { ask: "What is GDP?" }, output: { model: "m" } });
  t += 10;
  const plan = rec.step("plan", "plan", { q: "GDP" });
  rec.done("model", "plan model", {
    parentSeq: plan.seq,
    startedAt: t,
    ms: 40,
    model: "openai/gpt-5",
    host: "openrouter",
    tokens: { input: 1200, cachedInput: 200, output: 300 },
    usd: 0.0123,
    input: { big: "x".repeat(MAX_FIELD_BYTES + 10) },
    output: { text: "plan" },
  });
  t += 50;
  plan.end({ steps: 2 });
  const tool = rec.step("search", "search web", { q: "GDP" });
  t += 5;
  tool.fail(new Error("timed out"));
  t += 5;
  await rec.finish({ ok: true, stopReason: "end" });
  return { rec, store };
}

const byName = (spans: ReadableSpan[], name: string): ReadableSpan => {
  const s = spans.find((x) => x.name === name);
  if (!s) throw new Error(`no span ${name}`);
  return s;
};

afterEach(() => _resetMoeSpansForTests());

describe("spans from a recorded turn", () => {
  it("one root per round (session = the run), one child per row, parents from parentSeq", async () => {
    const { exporter, tracer } = memoryTracer();
    const { rec, store } = await recordTurn({ tracer });
    expect(rec.spans).toBe(true);
    const spans = exporter.getFinishedSpans();
    // gate, plan, plan model, search web + the root (the `done` row closes the root, it is not a child).
    expect(spans).toHaveLength(store.rows.length);

    const traceId = traceIdForRecord(ids.roundId);
    expect(spans.every((s) => s.spanContext().traceId === traceId)).toBe(true);

    const root = byName(spans, "Moe turn");
    expect(root.parentSpanId).toBeUndefined();
    expect(root.spanContext().spanId).toBe(spanIdFor(ids.roundId, 0));
    expect(root.attributes["session.id"]).toBe(ids.runId);
    expect(root.attributes["langfuse.observation.input"]).toBe(
      JSON.stringify({ ask: "What is GDP?" })
    );
    expect(JSON.parse(String(root.attributes["langfuse.observation.output"]))).toMatchObject({
      ok: true,
      stopReason: "end",
    });

    const plan = byName(spans, "plan");
    const model = byName(spans, "plan model");
    expect(plan.parentSpanId).toBe(root.spanContext().spanId);
    expect(model.parentSpanId).toBe(plan.spanContext().spanId);
    expect(byName(spans, "gate").parentSpanId).toBe(root.spanContext().spanId);
  });

  it("a model row carries model, tokens, cost, kind and timing; its input keeps the record's cap", async () => {
    const { exporter, tracer } = memoryTracer();
    const { store } = await recordTurn({ tracer });
    const model = byName(exporter.getFinishedSpans(), "plan model");
    expect(model.attributes).toMatchObject({
      "langfuse.observation.type": "generation",
      "gen_ai.request.model": "openai/gpt-5",
      "gen_ai.usage.input_tokens": 1200,
      "gen_ai.usage.output_tokens": 300,
      "gen_ai.usage.cost": 0.0123,
      "moe.step.kind": "model",
      "moe.step.ms": 40,
    });
    // The span's input is the row's stored (capped) input, not the original.
    const row = store.rows.find((r) => r.label === "plan model")!;
    expect(row.input).toMatchObject({ cut: true });
    expect(model.attributes["langfuse.observation.input"]).toBe(JSON.stringify(row.input));
    expect(JSON.stringify(row.input).length).toBeLessThan(MAX_FIELD_BYTES);
    // Times are the row's own.
    expect(model.startTime).toEqual([1000, 10_000_000]);
    expect(model.duration).toEqual([0, 40_000_000]);
  });

  it("a failed step is an error span", async () => {
    const { exporter, tracer } = memoryTracer();
    await recordTurn({ tracer });
    const tool = byName(exporter.getFinishedSpans(), "search web");
    expect(tool.status.code).toBe(2);
    expect(tool.attributes["langfuse.observation.type"]).toBe("span");
  });
});

describe("who is sent", () => {
  it("nothing for a workspace that is not a bench one", async () => {
    const { exporter, tracer } = memoryTracer();
    const { rec, store } = await recordTurn({ tracer, workspaceName: "Quarterly numbers" });
    expect(rec.spans).toBe(false);
    expect(store.rows.length).toBeGreaterThan(0); // the record itself is written as before
    expect(exporter.getFinishedSpans()).toHaveLength(0);
  });

  it("nothing when the workspace name was not read (a real user's turn)", async () => {
    const { exporter, tracer } = memoryTracer();
    const { rec } = await recordTurn({ tracer, workspaceName: undefined });
    expect(rec.spans).toBe(false);
    expect(exporter.getFinishedSpans()).toHaveLength(0);
  });

  it("nothing when Langfuse is not configured, even for a bench workspace", async () => {
    // No tracer given: the shared one, which does not exist without the three settings.
    const { rec } = await recordTurn({ env: ON });
    expect(rec.spans).toBe(false);
    expect(moeSpanTracer(ON)).toBeNull();
  });

  it("nothing when the turn record is off", () => {
    const { tracer } = memoryTracer();
    const rec = startTurnRecord({
      ...ids,
      store: memoryTraceStore(),
      env: {},
      workspaceName: "bench x",
      tracer,
    });
    expect(rec.enabled).toBe(false);
    expect(rec.spans).toBe(false);
  });

  it("is configured only with the record on and all three Langfuse settings", () => {
    expect(moeSpansConfigured({ ...ON, ...LANGFUSE })).toBe(true);
    expect(moeSpansConfigured({ ...LANGFUSE })).toBe(false);
    expect(moeSpansConfigured({ ...ON, LANGFUSE_HOST: LANGFUSE.LANGFUSE_HOST })).toBe(false);
  });

  it("a caller's own decision (a job inside a bench turn) wins over the name", async () => {
    const { exporter, tracer } = memoryTracer();
    const { rec } = await recordTurn({
      tracer,
      workspaceName: null,
      spans: true,
      spanName: "Moe job",
    });
    expect(rec.spans).toBe(true);
    expect(byName(exporter.getFinishedSpans(), "Moe job")).toBeDefined();
  });
});

describe("never affects the turn", () => {
  it("a failing exporter: the record is written whole and finish resolves", async () => {
    const failing: SpanExporter = {
      export: (_spans, done: (r: ExportResult) => void) =>
        done({ code: ExportResultCode.FAILED, error: new Error("network down") }),
      shutdown: async () => {},
    };
    const tracer = moeTracerProvider([new SimpleSpanProcessor(failing)]).getTracer("t");
    const { rec, store } = await recordTurn({ tracer });
    expect(rec.spans).toBe(true);
    expect(store.rows.map((r) => r.kind)).toEqual(["gate", "model", "plan", "search", "done"]);
  });

  it("an exporter that throws, and a tracer that throws: still the whole record", async () => {
    const throwing: SpanExporter = {
      export: () => {
        throw new Error("boom");
      },
      shutdown: async () => {},
    };
    const t1 = moeTracerProvider([new SimpleSpanProcessor(throwing)]).getTracer("t");
    const a = await recordTurn({ tracer: t1 });
    expect(a.store.rows).toHaveLength(5);

    const broken = {
      startSpan: () => {
        throw new Error("tracer down");
      },
      startActiveSpan: () => {
        throw new Error("tracer down");
      },
    } as unknown as Parameters<typeof startTurnRecord>[0]["tracer"];
    const b = await recordTurn({ tracer: broken });
    expect(b.rec.spans).toBe(false);
    expect(b.store.rows).toHaveLength(5);
  });
});
