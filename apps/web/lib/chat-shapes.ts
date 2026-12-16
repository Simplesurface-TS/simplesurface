/**
 * The chat window's wire shapes (LEAD-CONTRACT §8.3): the shared types, plus the parsers that read them off the wire.
 */
import type {
  MoeActivityAction,
  MoeActivityPhrasedSseEvent,
  MoeActivitySseEvent,
  MoeRunSummary,
  MoeRunSummarySseEvent,
  MoeStepKind,
} from "@simplesurface/shared";

import {
  MOE_ACTIVITY_PHRASED_EVENT,
  MOE_RUN_SUMMARY_EVENT,
  RUN_SUMMARY_MAX_STEPS,
  sourceSite,
} from "@simplesurface/shared";

export { MOE_ACTIVITY_PHRASED_EVENT, MOE_RUN_SUMMARY_EVENT, RUN_SUMMARY_MAX_STEPS, sourceSite };
export type {
  MoeActivityPhrasedSseEvent,
  MoeActivitySseEvent,
  MoeRunSummary,
  MoeRunSummarySseEvent,
  MoeStepKind,
};

const STEP_KINDS: readonly MoeStepKind[] = [
  "round",
  "search",
  "read",
  "calc",
  "check",
  "image",
  "file",
  "canvas",
  "note",
];

export function isStepKind(v: unknown): v is MoeStepKind {
  return typeof v === "string" && (STEP_KINDS as readonly string[]).includes(v);
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);

/**
 * Reads an `activity` frame. A frame without a well-formed `stepId` gets "" (the strip numbers it), one without a
 * kind is a `note`.
 */
export function parseActivityFrame(event: Record<string, unknown>): MoeActivitySseEvent {
  const frame: MoeActivitySseEvent = {
    type: "activity",
    phase: typeof event.phase === "string" ? event.phase : "run",
    round: Number(event.round) || 0,
    action: (event.action as MoeActivityAction) ?? "reflect",
    label: String(event.label ?? ""),
    elapsedMs: num(event.elapsedMs),
    sourcesSoFar: num(event.sourcesSoFar),
    stepId: typeof event.stepId === "string" ? event.stepId : "",
    kind: isStepKind(event.kind) ? event.kind : "note",
  };
  if (typeof event.count === "number" && Number.isFinite(event.count) && event.count >= 0) {
    frame.count = event.count;
  }
  if (typeof event.fact === "boolean") frame.fact = event.fact;
  return frame;
}

/** Reads an `activity:phrased` frame; null when it has no step or no words. */
export function parseActivityPhrased(
  event: Record<string, unknown>
): MoeActivityPhrasedSseEvent | null {
  const stepId = typeof event.stepId === "string" ? event.stepId : "";
  const text = typeof event.text === "string" ? event.text.trim() : "";
  if (!stepId || !text) return null;
  return { type: MOE_ACTIVITY_PHRASED_EVENT, runId: String(event.runId ?? ""), stepId, text };
}

/** Reads a run summary from the SSE frame or a history message. Null when it is not one. */
export function parseRunSummary(raw: unknown): MoeRunSummary | null {
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.elapsedMs !== "number" || !Number.isFinite(o.elapsedMs)) return null;
  const steps = Array.isArray(o.steps)
    ? o.steps
        .map((s) => s as { kind?: unknown; text?: unknown; fact?: unknown })
        .filter(
          (s): s is { kind: MoeStepKind; text: string; fact?: unknown } =>
            isStepKind(s.kind) && typeof s.text === "string" && s.text.trim().length > 0
        )
        .slice(0, RUN_SUMMARY_MAX_STEPS)
        .map((s) => ({
          kind: s.kind,
          text: s.text.trim(),
          ...(typeof s.fact === "boolean" ? { fact: s.fact } : {}),
        }))
    : [];
  return {
    elapsedMs: num(o.elapsedMs),
    searches: Math.floor(num(o.searches)),
    reads: Math.floor(num(o.reads)),
    sources: Math.floor(num(o.sources)),
    claims: Math.floor(num(o.claims)),
    priceUsd: num(o.priceUsd),
    charged: o.charged !== false,
    steps,
    ...(o.stopped === true ? { stopped: true as const } : {}),
  };
}

/** The summary a history message carries (`messages[].summary` from GET /moe/runs/:runId; null when none). */
export function summaryFromMessage(message: object): MoeRunSummary | null {
  return parseRunSummary((message as { summary?: unknown }).summary);
}

/** The publisher a source names: its `site`, else derived from its address (older stored rows). */
export function siteOf(source: { url: string }): string | null {
  const s = (source as { site?: unknown }).site;
  return typeof s === "string" && s.trim() ? s.trim() : sourceSite(source.url);
}
