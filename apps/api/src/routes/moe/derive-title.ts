/**
 * Derive a short title for a Moe run from the first user prompt
 * (Sprint 8). Intentionally dumb — no LLM call. The sessions panel
 * needs a stable label that's good enough to identify a conversation
 * in a list; anything fancier (LLM-summarised titles, topic
 * clustering) is a Sprint 9+ concern.
 *
 * Rules:
 *   - Strip leading/trailing whitespace.
 *   - Collapse internal newlines + runs of whitespace to a single space
 *     (a multi-line prompt shouldn't produce a multi-line chip).
 *   - Truncate to a max of 60 code units. Prefer to break at the
 *     LAST whitespace before char 60; if no such break exists (a
 *     60-char run of non-whitespace) hard-cut at 60.
 *   - Append "…" when truncation happened (single ellipsis char, not
 *     three dots — cheaper width-wise in constrained list rows).
 *   - Empty-after-strip → "New conversation" so the row is still
 *     distinguishable.
 */
const MAX_LEN = 60;
const EMPTY_FALLBACK = "New conversation";
const ELLIPSIS = "…";

export function deriveTitle(prompt: string): string {
  const collapsed = prompt.replace(/\s+/g, " ").trim();
  if (collapsed.length === 0) return EMPTY_FALLBACK;
  if (collapsed.length <= MAX_LEN) return collapsed;

  // Find the last space at or before MAX_LEN. If there is one AND
  // it's not right at position 0 (entire first word > MAX_LEN), cut
  // at the space. Otherwise hard-cut.
  const window = collapsed.slice(0, MAX_LEN);
  const lastSpace = window.lastIndexOf(" ");
  const cut = lastSpace > 0 ? lastSpace : MAX_LEN;
  return collapsed.slice(0, cut) + ELLIPSIS;
}
