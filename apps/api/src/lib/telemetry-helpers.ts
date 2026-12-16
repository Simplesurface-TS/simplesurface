/**
 * Manual tracing helpers for business-logic spans.
 *
 * Auto-instrumentation gives us HTTP + DB + framework spans for
 * free. This file adds the application-specific spans that tell
 * the story of a Moe run: which tool was called, how long it
 * took, what inputs it received.
 *
 * Usage:
 *
 *     await withSpan("moe.tool_call", { name: "web_search" }, async () => {
 *       const result = await executeWebSearch(input);
 *       return result;
 *     });
 *
 * When tracing is disabled (no OTLP endpoint), these helpers
 * become no-ops — the callback runs but no span is recorded.
 */

import { SpanStatusCode, trace } from "@opentelemetry/api";

const TRACER_NAME = "blitz-api";

/**
 * Our named tracer. Keep one instance rather than calling
 * `trace.getTracer(...)` on the hot path.
 */
export const tracer = trace.getTracer(TRACER_NAME);

/**
 * Run `fn` inside a new span with the given name and attributes.
 * On exception, records the error on the span and rethrows so
 * the caller still sees the original failure.
 *
 * Uses `startActiveSpan` so the span is installed in the current
 * OTEL context for the duration of `fn` — that lets inner callers
 * use `addSpanAttributes(...)` / `trace.getActiveSpan()` to decorate
 * the span with attributes that only become known partway through
 * the operation (e.g. `file.bytes_out` after a download completes).
 */
export async function withSpan<T>(
  name: string,
  attributes: Record<string, string | number | boolean | undefined>,
  fn: () => Promise<T>
): Promise<T> {
  return tracer.startActiveSpan(
    name,
    { attributes: filterAttributes(attributes) },
    async (span) => {
      try {
        const result = await fn();
        span.setStatus({ code: SpanStatusCode.OK });
        return result;
      } catch (err) {
        span.recordException(err as Error);
        span.setStatus({
          code: SpanStatusCode.ERROR,
          message: err instanceof Error ? err.message : String(err),
        });
        throw err;
      } finally {
        span.end();
      }
    }
  );
}

/**
 * Attach attributes to the currently-active span (if any).
 * Useful for tagging with info that only becomes known
 * partway through the operation — e.g. the model Claude
 * actually selected or the number of sources returned.
 */
export function addSpanAttributes(
  attributes: Record<string, string | number | boolean | undefined>
) {
  const active = trace.getActiveSpan();
  if (!active) return;
  for (const [k, v] of Object.entries(filterAttributes(attributes))) {
    active.setAttribute(k, v);
  }
}

function filterAttributes(
  input: Record<string, string | number | boolean | undefined>
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(input)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}
