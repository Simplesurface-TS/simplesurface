/**
 * Deep-read honesty (Phase 2, flag MOE_DEEP_READ_STATUS).
 *
 * `web_search` deep-read mode runs an extractor on one URL. A lot of pages
 * don't return their real content — cookie/consent walls, paywalls, "enable
 * JavaScript" stubs, near-empty pages. Today the extractor's thin boilerplate
 * is surfaced to the model identically to a full, clean read, so Moe
 * over-claims ("I read this") on a citation grounded in nothing. This
 * classifier lets the deep-read carry an honest `read_status` so synthesis
 * can label affected claims "inferred" instead of presenting them as solidly
 * grounded.
 *
 * IMPORTANT — this is a LABEL, never a gate. A `degraded`/`failed` read is
 * still used and the run still answers; the status only changes how honestly
 * the result is presented. (See the never-refuse principle.)
 *
 * The heuristic is deliberately CONSERVATIVE to avoid over-tagging: we'd
 * rather miss a borderline wall than slap "inferred" on a legitimately short
 * page and make Moe look timid. The thresholds below are the calibration
 * knob — tune here, not in the call site.
 */

export type ReadStatus = "ok" | "degraded" | "failed";

/** Below this many chars, a body is too thin to ground a claim on its own. */
export const THIN_BODY_CHARS = 500;
/**
 * A wall pattern only forces `degraded` when the WHOLE body is short enough to
 * plausibly BE the wall. A long article that merely mentions "cookies" in a
 * footer must not be flagged — so the pattern check is gated on this length.
 */
export const WALL_MAX_CHARS = 1500;

/**
 * Phrases that strongly indicate a consent/cookie wall, paywall, or
 * JS-required stub rather than article content. Matched case-insensitively
 * against the body. Kept tight — each phrase is something a real article
 * body essentially never leads with.
 */
const WALL_PATTERNS: RegExp[] = [
  /accept (all )?cookies/i,
  /we use cookies/i,
  /enable javascript/i,
  /please enable js/i,
  /turn on javascript/i,
  /subscribe to (continue|read|view)/i,
  /sign in to (continue|read|view)/i,
  /create an? (free )?account to (continue|read)/i,
  /this (content|article) is (for|available to) subscribers/i,
  /verify you are (a )?human/i,
  /checking your browser/i,
];

/**
 * Classify a deep-read body's trustworthiness as a ground for citations.
 *
 *   - "failed"   — effectively no content came back.
 *   - "degraded" — too thin to ground a claim, OR a short body that reads as
 *                  a consent/paywall/JS stub.
 *   - "ok"       — substantive content.
 *
 * Pure + deterministic — the unit tests pin every branch.
 */
export function classifyReadStatus(body: string): ReadStatus {
  const trimmed = (body ?? "").trim();
  if (trimmed.length === 0) return "failed";
  if (trimmed.length < THIN_BODY_CHARS) return "degraded";
  if (trimmed.length < WALL_MAX_CHARS && WALL_PATTERNS.some((re) => re.test(trimmed))) {
    return "degraded";
  }
  return "ok";
}

/**
 * Flag gate. Default OFF → the deep-read result carries no `read_status` and
 * behavior is byte-for-byte today's. Flip live only after the provenance eval
 * confirms the never-refuse rate held (over-tagging would show as a drop in
 * relevance/recall, not as refusals).
 */
export function isDeepReadStatusEnabled(): boolean {
  return process.env.MOE_DEEP_READ_STATUS === "1";
}
