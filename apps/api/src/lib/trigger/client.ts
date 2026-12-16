/**
 * Trigger.dev v4 — W3C trace-context bridge for skill → task fan-out.
 *
 * Sprint 16 Phase 1.5 §3.6 (R3). The load-bearing piece for the
 * Langfuse log-view north star: when an `apps/api` skill dispatches a
 * Trigger.dev task (Phase 5+ durable skills), the OTel context must
 * cross the SDK boundary so the receiving task's spans hang off the
 * parent's trace tree. Without this, `tasks.batchTrigger()` of N
 * children produces N orphan trees in Langfuse — the analyst loses
 * the ability to walk `skill.run` → `trigger.parent` → `trigger.child[1..N]`
 * → `llm_call` within each child.
 *
 * Mechanism: W3C Trace Context (`traceparent` + `tracestate`).
 *
 *   Outgoing (api → trigger):
 *     - `captureTraceContext()` snapshots the active OTel context into
 *       a serializable carrier
 *     - `withTraceContextInjection(invoker)` wraps a `runs.trigger`-shaped
 *       function so it stashes the carrier under `metadata._otel`
 *
 *   Incoming (trigger task):
 *     - `readTraceContextFromMetadata(ctx.run.metadata)` extracts the
 *       carrier
 *     - `withTraceContext(carrier, fn)` runs the handler inside a
 *       restored context — every span the handler creates becomes a
 *       descendant of the parent run's span
 *
 * The helpers are intentionally SDK-agnostic. We don't import
 * `@trigger.dev/sdk` here; the caller injects a `runs.trigger`-shaped
 * function into `withTraceContextInjection`. That keeps this module
 * unit-testable without backing infra and decoupled from the SDK
 * version-pin churn.
 *
 * Discipline rule #12 (NEW Phase 1.5) — trace-propagation-verifiable:
 * any cross-process boundary that emits OTel spans MUST be paired
 * with an integration test that reads back the trace and asserts
 * continuity. Configuration alone is not enough — unit tests can
 * pass while production traces remain orphan. The §3.7 fan-out smoke
 * is the integration-test side of this contract.
 */

import { context, propagation } from "@opentelemetry/api";

/**
 * Structurally compatible with `@trigger.dev/core`'s `JsonValue`
 * (the recursive JSON type the SDK's `metadata` field demands), without
 * reaching into the SDK's internal exports — that path isn't part of
 * its public surface and would tie us to its internal layout.
 *
 * Our carrier (`{ traceparent: string, tracestate?: string }`) is plain
 * JSON with string values, so it satisfies this type at every leaf.
 */
type JsonValue = string | number | boolean | null | { [key: string]: JsonValue } | JsonValue[];

/**
 * Metadata key under which the carrier is stashed on the Trigger run.
 *
 * Underscore prefix makes it visually distinct from skill-payload
 * metadata so a future analyst skim of `metadata.*` columns in the
 * Trigger dashboard sees the OTel hop unambiguously.
 */
export const TRACE_CONTEXT_METADATA_KEY = "_otel" as const;

/**
 * The serialized W3C Trace Context fields. `traceparent` carries the
 * trace ID + parent span ID + sampled flag (16-byte trace ID + 8-byte
 * span ID encoded). `tracestate` is vendor-specific and may be empty
 * in our setup but we forward it verbatim if present.
 */
export interface TraceContextCarrier {
  traceparent: string;
  tracestate?: string;
}

/**
 * `runs.trigger`-shaped function. Defined here as a structural type so
 * we don't take a hard dependency on the Trigger SDK version-pin from
 * this helper module. Phase 5 will compose:
 *
 *     import { runs } from "@trigger.dev/sdk";
 *     export const trigger = withTraceContextInjection(runs.trigger);
 *
 * This indirection also makes `withTraceContextInjection` trivially
 * unit-testable — pass a mock invoker and assert the metadata hop
 * happened, without spinning up a Trigger backend.
 */
export type TriggerInvoker<TPayload = unknown, THandle = unknown> = (
  taskId: string,
  payload: TPayload,
  options?: { metadata?: Record<string, unknown> } & Record<string, unknown>
) => Promise<THandle>;

/**
 * Snapshot the currently-active OTel context into a carrier suitable
 * for stashing in Trigger run metadata.
 *
 * Returns `undefined` when no active context exists (no global
 * propagator registered, or `propagation.inject` produced no
 * `traceparent`). The caller should treat this as "skip the metadata
 * hop entirely" rather than stashing an empty object — receivers gate
 * on `traceparent` presence to decide whether to restore.
 */
export function captureTraceContext(): TraceContextCarrier | undefined {
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  const traceparent = carrier.traceparent;
  if (!traceparent) return undefined;
  const tracestate = carrier.tracestate;
  return tracestate ? { traceparent, tracestate } : { traceparent };
}

/**
 * Restore an OTel context from a previously-captured carrier and run
 * `fn` inside `context.with(...)`. Spans created during `fn` will be
 * children of the captured parent context (by trace ID).
 *
 * Safe to call with `undefined` or a malformed carrier — runs `fn` in
 * the current (probably empty) context and lets the handler proceed.
 * That keeps task code that uses `withTraceContext` unconditionally
 * correct even on the first invocation before the dispatcher is
 * wired (Phase 5+).
 */
export async function withTraceContext<T>(
  carrier: TraceContextCarrier | undefined,
  fn: () => Promise<T>
): Promise<T> {
  if (!carrier?.traceparent) return fn();
  // `propagation.extract` reads from arbitrary string-keyed records
  // (TextMap getter API). The carrier shape is exactly that.
  const restored = propagation.extract(context.active(), {
    traceparent: carrier.traceparent,
    ...(carrier.tracestate ? { tracestate: carrier.tracestate } : {}),
  });
  return context.with(restored, fn);
}

/**
 * Wrap a `runs.trigger`-shaped function so it injects the active OTel
 * context into `options.metadata._otel` automatically.
 *
 * The wrapped function preserves the original signature (taskId,
 * payload, options) so callers don't need to know whether they're
 * holding the wrapped or raw form. Existing metadata is preserved;
 * only the `_otel` key is added (or overwritten — caller shouldn't be
 * using that key for anything else).
 *
 * If no active OTel context exists, the wrapper passes the call
 * through untouched — no metadata hop. That's correct: a skill
 * running outside an HTTP request (e.g. a cron-fired backfill) may
 * not have a context, and we shouldn't fabricate one.
 */
export function withTraceContextInjection<TPayload, THandle>(
  invoker: TriggerInvoker<TPayload, THandle>
): TriggerInvoker<TPayload, THandle> {
  return async (taskId, payload, options) => {
    const carrier = captureTraceContext();
    if (!carrier) return invoker(taskId, payload, options);
    const merged = {
      ...(options ?? {}),
      metadata: {
        ...(options?.metadata ?? {}),
        [TRACE_CONTEXT_METADATA_KEY]: carrier,
      },
    };
    return invoker(taskId, payload, merged);
  };
}

/**
 * Produce a metadata object stamped with the active OTel carrier
 * under the `_otel` key. Use this at typed-task call sites where
 * `withTraceContextInjection`'s "wrap an invoker" shape is awkward:
 *
 *     await fanoutParent.trigger(
 *       { smokeId, count: 5 },
 *       {
 *         tags: [`smoke-${smokeId}`],
 *         metadata: stampedMetadata({ skill_run_id: "sr-1" }),
 *       }
 *     );
 *
 * Returns the input metadata (or `{}`) verbatim when no active OTel
 * context exists — no fabricated `_otel` blob.
 *
 * Why a separate helper from `withTraceContextInjection`:
 *   The Trigger SDK's typed-task methods (`task.trigger(payload,
 *   options)`, `task.batchTriggerAndWait(items)`) take their options
 *   inline rather than as a wrapped invoker. Threading the wrapper
 *   pattern through those call sites would force generic gymnastics
 *   — taking `Record<string, JsonValue>` instead lets the
 *   helper integrate cleanly with the SDK's metadata field type.
 */
export function stampedMetadata(base?: Record<string, JsonValue>): Record<string, JsonValue> {
  const carrier = captureTraceContext();
  if (!carrier) return base ?? {};
  return {
    ...(base ?? {}),
    // The carrier object is plain JSON with string fields only —
    // structurally a JsonValue. The cast bypasses TS's
    // inability to widen our narrow `TraceContextCarrier` to the
    // recursive JsonValue union.
    [TRACE_CONTEXT_METADATA_KEY]: carrier as unknown as JsonValue,
  };
}

/**
 * Read the carrier from a Trigger task's `ctx.run.metadata` (the shape
 * the Trigger SDK exposes to task handlers). Returns `undefined` if
 * the metadata is missing, malformed, or doesn't carry a `traceparent`.
 *
 * Receivers compose this with `withTraceContext`:
 *
 *     export const myTask = task({
 *       id: "my-task",
 *       run: async (payload, { ctx }) => {
 *         const carrier = readTraceContextFromMetadata(ctx.run.metadata);
 *         return withTraceContext(carrier, async () => {
 *           // …handler logic; spans here belong to the parent trace tree
 *         });
 *       },
 *     });
 */
export function readTraceContextFromMetadata(
  metadata: Record<string, unknown> | undefined | null
): TraceContextCarrier | undefined {
  if (!metadata || typeof metadata !== "object") return undefined;
  const raw = (metadata as Record<string, unknown>)[TRACE_CONTEXT_METADATA_KEY];
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const traceparent = obj.traceparent;
  if (typeof traceparent !== "string" || traceparent.length === 0) return undefined;
  const tracestate = obj.tracestate;
  return typeof tracestate === "string" ? { traceparent, tracestate } : { traceparent };
}
