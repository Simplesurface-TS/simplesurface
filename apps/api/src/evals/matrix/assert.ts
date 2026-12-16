/**
 * Pure assertion helpers over the SSE frames a Moe run emits.
 *
 * LOCK tests build `SseEvent[]` arrays (hand-built, or collected from
 * the inject-sse harness) and run these helpers. They throw a plain
 * `Error` with a descriptive message on violation so they work in any
 * runner (vitest `expect(() => ...).toThrow()` or a bare assert).
 *
 * These helpers encode the TARGET behavior from CONTRACT.md. A cell
 * that currently violates the contract is LOCKed by asserting the
 * helper *throws today*; the fixing chunk inverts that.
 *
 * No runtime imports — works on the structural shape only.
 */

/** A parsed SSE frame: always an object with a `type` discriminator. */
export interface SseEvent {
  type: string;
  [key: string]: unknown;
}

const TERMINAL_TYPES = new Set(["run:completed", "run:errored"]);

/* ── small structural getters ─────────────────────────────────── */

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

function sourceIdsOf(v: unknown): string[] {
  const arr = Array.isArray(v) ? v : [];
  const out: string[] = [];
  for (const item of arr) {
    if (typeof item === "string") out.push(item);
    else {
      const rec = asRecord(item);
      const id = rec?.source_id ?? rec?.sourceId;
      if (typeof id === "string") out.push(id);
    }
  }
  return out;
}

/** source_id → url pairs found anywhere a `sources` array appears. */
function sourcePairs(events: SseEvent[]): Array<{ id: string; url: string }> {
  const pairs: Array<{ id: string; url: string }> = [];
  for (const e of events) {
    const buckets: unknown[] = [e.sources, asRecord(e.output)?.sources];
    for (const bucket of buckets) {
      if (!Array.isArray(bucket)) continue;
      for (const item of bucket) {
        const rec = asRecord(item);
        const id = rec?.source_id ?? rec?.sourceId;
        const url = rec?.url;
        if (typeof id === "string" && typeof url === "string") pairs.push({ id, url });
      }
    }
  }
  return pairs;
}

/* ── public helpers ───────────────────────────────────────────── */

/**
 * Returns the run's terminal event. Throws if there is none (an
 * unterminated stream is itself a contract violation).
 */
export function assertTerminal(events: SseEvent[]): SseEvent {
  const terminals = events.filter((e) => TERMINAL_TYPES.has(e.type));
  if (terminals.length === 0) {
    throw new Error(`no terminal event (expected one of ${[...TERMINAL_TYPES].join(", ")})`);
  }
  return terminals[terminals.length - 1];
}

/**
 * The tool-grounded activity trace (tenet 6): tool_call:* frames plus
 * any explicit activity/progress frames, in stream order. Never raw
 * chain-of-thought.
 */
export function getActivityTrace(events: SseEvent[]): SseEvent[] {
  return events.filter(
    (e) =>
      e.type.startsWith("tool_call") ||
      e.type === "activity" ||
      e.type === "progress" ||
      e.type === "run:retry"
  );
}

/**
 * Tenet 8 — NO fabricated numeric confidence score. Throws if any
 * frame carries a numeric `confidence` field at any depth.
 */
export function assertNoConfidenceScore(events: SseEvent[]): void {
  const seen = new WeakSet<object>();
  const walk = (v: unknown, path: string): void => {
    const rec = asRecord(v);
    if (rec) {
      if (seen.has(rec)) return;
      seen.add(rec);
      for (const [k, val] of Object.entries(rec)) {
        if (k === "confidence" && typeof val === "number") {
          throw new Error(`fabricated numeric confidence score at ${path}.${k} = ${val}`);
        }
        walk(val, `${path}.${k}`);
      }
    } else if (Array.isArray(v)) {
      v.forEach((item, i) => walk(item, `${path}[${i}]`));
    }
  };
  events.forEach((e, i) => walk(e, `events[${i}]`));
}

/**
 * Tenet 7 / L1.1 — every cited source_id must resolve to a source the
 * run actually retrieved this turn. Throws on a citation that points at
 * a source not present in any retrieval/sources frame.
 */
export function assertCiteOnlyRetrieved(events: SseEvent[]): void {
  const retrieved = new Set<string>();
  for (const e of events) {
    if (e.type === "tool_call:completed" && e.name === "web_search") {
      for (const id of sourceIdsOf(asRecord(e.output)?.sources)) retrieved.add(id);
    }
    // run:completed carries the consolidated source list too.
    for (const id of sourceIdsOf(e.sources)) retrieved.add(id);
  }
  for (const e of events) {
    const isCite =
      e.name === "cite" && (e.type === "tool_call:started" || e.type === "tool_call:completed");
    if (!isCite) continue;
    const cited = [
      ...sourceIdsOf(asRecord(e.input)?.source_ids),
      ...sourceIdsOf(asRecord(e.output)?.cited_source_ids),
    ];
    for (const id of cited) {
      if (!retrieved.has(id)) {
        throw new Error(
          `cited source_id "${id}" was never retrieved this run (retrieved: ${[...retrieved].join(", ") || "none"})`
        );
      }
    }
  }
}

/**
 * L1.2 / debt-a — source identity must be stable across turns. Given
 * one `SseEvent[]` per turn (in order), throws if the same source_id
 * resolves to two different URLs (the cross-turn collision bug). The
 * Phase-0 LOCK test asserts this helper THROWS today; the Q13 fix makes
 * it pass.
 */
export function assertSourcesStableAcrossTurns(turns: SseEvent[][]): void {
  const idToUrl = new Map<string, string>();
  turns.forEach((events, turnIdx) => {
    for (const { id, url } of sourcePairs(events)) {
      const prior = idToUrl.get(id);
      if (prior === undefined) {
        idToUrl.set(id, url);
      } else if (prior !== url) {
        throw new Error(
          `source_id "${id}" collided across turns: "${prior}" then "${url}" (turn ${turnIdx})`
        );
      }
    }
  });
}
