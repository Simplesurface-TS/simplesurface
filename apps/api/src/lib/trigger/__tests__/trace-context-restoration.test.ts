/**
 * §3.6 — incoming trace-context restoration on the task side.
 *
 * What this test pins:
 *   - `readTraceContextFromMetadata()` recovers the carrier the
 *     dispatcher stashed under `metadata._otel`, and rejects shapes
 *     missing `traceparent` (so a malformed metadata blob doesn't
 *     trip a child task into a partial-restore state).
 *   - `withTraceContext(carrier, fn)` runs `fn` inside an OTel context
 *     whose active SpanContext.traceId equals the carrier's traceId.
 *     Spans created INSIDE `fn` therefore inherit the parent trace ID
 *     — that's the connectivity we need for Langfuse to render one
 *     unified tree across the SDK boundary.
 *   - When the carrier is missing or malformed, `withTraceContext`
 *     still runs `fn` (no-throw) so unconditionally-wrapped task code
 *     stays correct on first invocation before the dispatcher wires.
 *
 * Test ContextManager: AsyncHooksContextManager. Same setup as the
 * injection test — production wires this implicitly via NodeSDK.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { context, propagation, trace, type SpanContext } from "@opentelemetry/api";
import { AsyncHooksContextManager } from "@opentelemetry/context-async-hooks";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { BasicTracerProvider } from "@opentelemetry/sdk-trace-base";

import {
  captureTraceContext,
  readTraceContextFromMetadata,
  TRACE_CONTEXT_METADATA_KEY,
  withTraceContext,
  type TraceContextCarrier,
} from "../client.js";

const tracer = trace.getTracer("trace-context-restoration-test");

let contextManager: AsyncHooksContextManager;

beforeAll(() => {
  contextManager = new AsyncHooksContextManager().enable();
  context.setGlobalContextManager(contextManager);
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  // Direct setter (not `provider.register()`) — `register()` overrides
  // our context manager + propagator with environment defaults, which
  // collapses `context.with()` into a no-op on a generic platform.
  const provider = new BasicTracerProvider();
  trace.setGlobalTracerProvider(provider);
});

afterAll(() => {
  contextManager.disable();
});

// ────────────────────────────────────────────────────────────────────
// readTraceContextFromMetadata(metadata)
// ────────────────────────────────────────────────────────────────────

describe("readTraceContextFromMetadata", () => {
  const validParent = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";

  it("returns undefined for null / undefined metadata", () => {
    expect(readTraceContextFromMetadata(null)).toBeUndefined();
    expect(readTraceContextFromMetadata(undefined)).toBeUndefined();
  });

  it("returns undefined when _otel key missing", () => {
    expect(readTraceContextFromMetadata({ skill_run_id: "sr-1" })).toBeUndefined();
  });

  it("returns undefined when _otel value is not an object", () => {
    expect(
      readTraceContextFromMetadata({ [TRACE_CONTEXT_METADATA_KEY]: "not-an-object" })
    ).toBeUndefined();
    expect(readTraceContextFromMetadata({ [TRACE_CONTEXT_METADATA_KEY]: 42 })).toBeUndefined();
  });

  it("returns undefined when traceparent missing or empty", () => {
    expect(readTraceContextFromMetadata({ [TRACE_CONTEXT_METADATA_KEY]: {} })).toBeUndefined();
    expect(
      readTraceContextFromMetadata({ [TRACE_CONTEXT_METADATA_KEY]: { traceparent: "" } })
    ).toBeUndefined();
    expect(
      readTraceContextFromMetadata({ [TRACE_CONTEXT_METADATA_KEY]: { traceparent: 42 } })
    ).toBeUndefined();
  });

  it("returns the carrier when traceparent present (no tracestate)", () => {
    const got = readTraceContextFromMetadata({
      [TRACE_CONTEXT_METADATA_KEY]: { traceparent: validParent },
    });
    expect(got).toEqual({ traceparent: validParent });
  });

  it("preserves tracestate when present and string-typed", () => {
    const got = readTraceContextFromMetadata({
      [TRACE_CONTEXT_METADATA_KEY]: {
        traceparent: validParent,
        tracestate: "vendor=value",
      },
    });
    expect(got).toEqual({ traceparent: validParent, tracestate: "vendor=value" });
  });

  it("ignores non-string tracestate without rejecting the carrier", () => {
    const got = readTraceContextFromMetadata({
      [TRACE_CONTEXT_METADATA_KEY]: {
        traceparent: validParent,
        tracestate: { wrong: "shape" },
      },
    });
    expect(got).toEqual({ traceparent: validParent });
  });
});

// ────────────────────────────────────────────────────────────────────
// withTraceContext(carrier, fn)
// ────────────────────────────────────────────────────────────────────

describe("withTraceContext", () => {
  it("runs fn unchanged when carrier is undefined", async () => {
    const result = await withTraceContext(undefined, async () => "ran");
    expect(result).toBe("ran");
  });

  it("runs fn unchanged when carrier has empty traceparent", async () => {
    const result = await withTraceContext({ traceparent: "" }, async () => "ran");
    expect(result).toBe("ran");
  });

  it("activates a context whose trace ID matches the carrier's", async () => {
    const explicitTraceId = "0af7651916cd43dd8448eb211c80319c";
    const explicitSpanId = "b7ad6b7169203331";
    const carrier: TraceContextCarrier = {
      traceparent: `00-${explicitTraceId}-${explicitSpanId}-01`,
    };

    let observed: SpanContext | undefined;
    await withTraceContext(carrier, async () => {
      // Inside the restored context, the active span context should
      // be the one encoded in the traceparent. Use the API surface a
      // task handler would use.
      observed = trace.getSpanContext(context.active());
    });

    expect(observed).toBeDefined();
    expect(observed!.traceId).toBe(explicitTraceId);
    expect(observed!.spanId).toBe(explicitSpanId);
    // traceFlags=01 → sampled
    expect(observed!.traceFlags).toBe(1);
  });

  it("creates child spans that share the carrier's trace ID", async () => {
    const explicitTraceId = "0af7651916cd43dd8448eb211c80319c";
    const explicitParentSpanId = "b7ad6b7169203331";
    const carrier: TraceContextCarrier = {
      traceparent: `00-${explicitTraceId}-${explicitParentSpanId}-01`,
    };

    let childSpanContext: SpanContext | undefined;
    await withTraceContext(carrier, async () => {
      await tracer.startActiveSpan("child", async (span) => {
        childSpanContext = span.spanContext();
        span.end();
      });
    });

    expect(childSpanContext).toBeDefined();
    // Load-bearing assertion: the new span shares the captured trace
    // ID. If this fails, parent and child render as disconnected
    // trees in Langfuse.
    expect(childSpanContext!.traceId).toBe(explicitTraceId);
    // The child's spanId is freshly generated; it must NOT equal the
    // parent's spanId.
    expect(childSpanContext!.spanId).not.toBe(explicitParentSpanId);
    expect(childSpanContext!.spanId).toMatch(/^[0-9a-f]{16}$/);
  });

  it("end-to-end round-trip: capture in parent, restore in handler, child shares trace ID", async () => {
    let parentTraceId: string | undefined;
    let captured: TraceContextCarrier | undefined;
    let childTraceId: string | undefined;

    await tracer.startActiveSpan("parent-on-dispatcher", async (parent) => {
      parentTraceId = parent.spanContext().traceId;
      captured = captureTraceContext();
      parent.end();
    });

    expect(captured).toBeDefined();

    // Simulate the SDK boundary: the carrier travels through metadata,
    // is read back on the handler side, and applied via withTraceContext.
    const transported = readTraceContextFromMetadata({
      [TRACE_CONTEXT_METADATA_KEY]: captured,
    });
    expect(transported).toBeDefined();

    await withTraceContext(transported, async () => {
      await tracer.startActiveSpan("child-on-handler", async (child) => {
        childTraceId = child.spanContext().traceId;
        child.end();
      });
    });

    expect(parentTraceId).toBeDefined();
    expect(childTraceId).toBe(parentTraceId);
  });
});
