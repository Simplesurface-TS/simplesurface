/**
 * §3.6 — outgoing trace-context capture + invoker injection.
 *
 * What this test pins:
 *   - `captureTraceContext()` produces a `traceparent` whose 32-char
 *     trace-ID segment matches the active span's trace ID. Without
 *     this, the receiving task's spans land on a fresh trace tree
 *     and Langfuse loses parent→child connectivity.
 *   - `withTraceContextInjection()` wraps a `runs.trigger`-shaped
 *     invoker so it stashes the carrier under `metadata._otel`,
 *     preserving any pre-existing metadata keys.
 *   - When no active context exists, the wrapper passes through
 *     untouched (no fabricated metadata).
 *
 * The integration-test side of this contract — that the captured
 * context actually re-roots the child task's spans on the parent
 * trace — lives in §3.7's fan-out smoke (queries Langfuse Cloud and
 * walks the trace tree). Per discipline rule #12, both sides are
 * required: unit test alone can pass while production is orphan.
 *
 * Test ContextManager: AsyncHooksContextManager. Production wires
 * this implicitly via NodeSDK in `lib/telemetry.ts`; tests register
 * it manually so `context.with()` propagates the active span across
 * the await point inside `tracer.startActiveSpan`.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { context, propagation, trace } from "@opentelemetry/api";
import { AsyncHooksContextManager } from "@opentelemetry/context-async-hooks";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { BasicTracerProvider } from "@opentelemetry/sdk-trace-base";

import {
  captureTraceContext,
  TRACE_CONTEXT_METADATA_KEY,
  withTraceContextInjection,
  type TraceContextCarrier,
  type TriggerInvoker,
} from "../client.js";

const tracer = trace.getTracer("trace-context-injection-test");

let contextManager: AsyncHooksContextManager;

beforeAll(() => {
  // Register a real context manager so `context.with()` (used inside
  // `tracer.startActiveSpan`) propagates the active span across awaits.
  contextManager = new AsyncHooksContextManager().enable();
  context.setGlobalContextManager(contextManager);

  // Register the W3C propagator so `propagation.inject` writes the
  // canonical traceparent string. The capture helper depends on this.
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());

  // Real tracer provider so spans get actual trace/span IDs. Use the
  // direct setter rather than `provider.register()` — the latter
  // overrides our context manager + propagator with environment
  // defaults (NoopContextManager on a generic platform), which would
  // collapse `tracer.startActiveSpan` into a non-recording no-op.
  const provider = new BasicTracerProvider();
  trace.setGlobalTracerProvider(provider);
});

afterAll(() => {
  contextManager.disable();
});

// ────────────────────────────────────────────────────────────────────
// captureTraceContext()
// ────────────────────────────────────────────────────────────────────

describe("captureTraceContext", () => {
  it("returns undefined when no active span exists", () => {
    // Outside any startActiveSpan call, the propagator has no SpanContext to
    // inject — capture yields undefined so the caller skips the metadata hop.
    expect(captureTraceContext()).toBeUndefined();
  });

  it("captures a traceparent that encodes the active span's trace ID", async () => {
    let captured: TraceContextCarrier | undefined;
    let activeTraceId: string | undefined;

    await tracer.startActiveSpan("parent", async (span) => {
      activeTraceId = span.spanContext().traceId;
      captured = captureTraceContext();
      span.end();
    });

    expect(captured).toBeDefined();
    expect(activeTraceId).toBeDefined();
    expect(activeTraceId).toMatch(/^[0-9a-f]{32}$/);

    // W3C traceparent shape: `00-{traceId(32)}-{spanId(16)}-{flags(2)}`
    expect(captured!.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/);
    // The traceId segment must equal the active span's trace ID — this is
    // the load-bearing assertion (rule #12). If it diverges, child trees
    // orphan in Langfuse.
    expect(captured!.traceparent.slice(3, 35)).toBe(activeTraceId);
  });
});

// ────────────────────────────────────────────────────────────────────
// withTraceContextInjection(invoker)
// ────────────────────────────────────────────────────────────────────

describe("withTraceContextInjection", () => {
  /** Capture-shape mock: records every invocation for assertions. */
  function makeMockInvoker(): {
    invoker: TriggerInvoker<{ probe: string }, { handleId: string }>;
    calls: Array<{
      taskId: string;
      payload: { probe: string };
      options: Record<string, unknown> | undefined;
    }>;
  } {
    const calls: Array<{
      taskId: string;
      payload: { probe: string };
      options: Record<string, unknown> | undefined;
    }> = [];
    const invoker: TriggerInvoker<{ probe: string }, { handleId: string }> = async (
      taskId,
      payload,
      options
    ) => {
      calls.push({ taskId, payload, options });
      return { handleId: "h-test-1" };
    };
    return { invoker, calls };
  }

  it("injects metadata._otel with the captured carrier when a span is active", async () => {
    const { invoker, calls } = makeMockInvoker();
    const wrapped = withTraceContextInjection(invoker);

    let activeTraceId: string | undefined;
    await tracer.startActiveSpan("parent", async (span) => {
      activeTraceId = span.spanContext().traceId;
      await wrapped("task.fanout-parent", { probe: "p1" });
      span.end();
    });

    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call.taskId).toBe("task.fanout-parent");
    expect(call.payload).toEqual({ probe: "p1" });
    expect(call.options).toBeDefined();
    expect(call.options!.metadata).toBeDefined();

    const meta = call.options!.metadata as Record<string, unknown>;
    const otel = meta[TRACE_CONTEXT_METADATA_KEY] as TraceContextCarrier;
    expect(otel).toBeDefined();
    expect(otel.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/);
    expect(otel.traceparent.slice(3, 35)).toBe(activeTraceId);
  });

  it("preserves caller-provided metadata keys; only adds _otel", async () => {
    const { invoker, calls } = makeMockInvoker();
    const wrapped = withTraceContextInjection(invoker);

    await tracer.startActiveSpan("parent", async (span) => {
      await wrapped(
        "task.with-meta",
        { probe: "p2" },
        { metadata: { skill_run_id: "sr-42", attempt: 1 } }
      );
      span.end();
    });

    const meta = calls[0].options!.metadata as Record<string, unknown>;
    expect(meta.skill_run_id).toBe("sr-42");
    expect(meta.attempt).toBe(1);
    expect(meta[TRACE_CONTEXT_METADATA_KEY]).toBeDefined();
  });

  it("preserves caller-provided non-metadata options keys", async () => {
    const { invoker, calls } = makeMockInvoker();
    const wrapped = withTraceContextInjection(invoker);

    await tracer.startActiveSpan("parent", async (span) => {
      await wrapped(
        "task.with-options",
        { probe: "p3" },
        // The TriggerInvoker options type is structural — additional
        // SDK fields (queue, maxAttempts, …) flow through verbatim.
        { metadata: {}, queue: "high-priority", maxAttempts: 3 }
      );
      span.end();
    });

    const opts = calls[0].options as Record<string, unknown>;
    expect(opts.queue).toBe("high-priority");
    expect(opts.maxAttempts).toBe(3);
  });

  it("passes through untouched when no active context exists", async () => {
    const { invoker, calls } = makeMockInvoker();
    const wrapped = withTraceContextInjection(invoker);

    // Call OUTSIDE any startActiveSpan — captureTraceContext returns
    // undefined, so the wrapper must not fabricate metadata.
    await wrapped("task.no-context", { probe: "p4" });

    expect(calls).toHaveLength(1);
    // options is whatever the caller passed (here: undefined). We
    // explicitly do NOT want a synthesized `{ metadata: {} }`.
    expect(calls[0].options).toBeUndefined();
  });

  it("returns the underlying invoker's promise resolution unchanged", async () => {
    const invoker: TriggerInvoker<{ x: number }, { id: string; n: number }> = async (
      _taskId,
      payload
    ) => ({ id: "h-7", n: payload.x * 2 });
    const wrapped = withTraceContextInjection(invoker);

    let result: { id: string; n: number } | undefined;
    await tracer.startActiveSpan("parent", async (span) => {
      result = await wrapped("task.echo", { x: 21 });
      span.end();
    });

    expect(result).toEqual({ id: "h-7", n: 42 });
  });

  it("propagates errors from the underlying invoker", async () => {
    const invoker: TriggerInvoker<{ x: number }, never> = async () => {
      throw new Error("trigger_unreachable");
    };
    const wrapped = withTraceContextInjection(invoker);

    await tracer.startActiveSpan("parent", async (span) => {
      await expect(wrapped("task.fails", { x: 1 })).rejects.toThrow("trigger_unreachable");
      span.end();
    });
  });
});
