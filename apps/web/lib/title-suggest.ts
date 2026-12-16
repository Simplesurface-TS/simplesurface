/**
 * Sprint 38B — Moe-suggested title heuristic.
 *
 * The locked spec (Q5) requires a sub-second + FREE title suggestion for
 * V2 text and table blocks. "Free" means no credit-unit cost per title,
 * which excludes a per-title LLM call.
 *
 * Critic watch-for: "if it costs a credit unit per title, free
 * affordance becomes metered." So this module is intentionally pure
 * client-side heuristic — no network, no LLM, runs in <1ms.
 *
 * # Heuristic
 *
 * Title source = "first sentence-ish chunk" of the block's content,
 * trimmed and capped at 60 chars on a word boundary so it reads as a
 * short noun phrase, not a sentence fragment.
 *
 *   1. Strip HTML tags (Tiptap stores HTML; markdown sources strip
 *      to no-op — pass through unchanged).
 *   2. Collapse whitespace runs to single spaces.
 *   3. First line / first sentence (split on `\n`, then `. `).
 *   4. Cap at 60 chars at a word boundary; trailing ellipsis when
 *      truncated.
 *   5. Empty / single-word ⇒ no suggestion (return null). The
 *      placeholder stays empty rather than echo the same single word
 *      the user is in the middle of typing.
 *
 * Returns `null` when the content is empty, sub-threshold, or all
 * markup. The V2 BlockHeader treats null as "no placeholder" → falls
 * through to the static `titlePlaceholder` text.
 *
 * # Why a heuristic, not a Moe LLM
 *
 * The brief budgeted "non-LLM heuristic OR cached LLM with very low
 * max_tokens; verify cost path." A heuristic is the strict-no-cost
 * choice and serves the analyst's actual workflow: when they're typing
 * a paragraph, they want the first sentence as a working title; if it
 * doesn't fit, they Tab-accept and edit. An LLM call adds latency,
 * cost, and a network failure mode for a feature that has to be
 * "instant" to feel free.
 *
 * If a future sprint wants smarter titling (rephrase as noun phrase,
 * extract subject, etc.), the call site can be swapped to a server
 * endpoint without changing the consumer signature — but until then,
 * pure-client is the right default.
 */

const MAX_TITLE_LEN = 60;

/**
 * Derive a short title from a block's content. Returns null when no
 * sensible suggestion is available.
 */
export function suggestTitleFromContent(content: string | undefined | null): string | null {
  if (!content) return null;

  // Strip HTML tags. Tiptap content is HTML; markdown content has no
  // HTML so this is a no-op for the note path. Don't decode entities
  // — they round-trip safely as-is for the title surface.
  const stripped = content.replace(/<[^>]*>/g, " ");

  // First line. Split BEFORE collapsing whitespace so paragraph breaks
  // (\n, \n\n, \r\n) survive the collapse step. Within the chosen
  // line we then collapse runs of horizontal whitespace.
  const firstLineRaw = stripped.split(/\r?\n/).find((line) => line.trim().length > 0) ?? "";
  const firstLine = firstLineRaw.replace(/\s+/g, " ").trim();
  if (!firstLine) return null;

  // First sentence within the line. Split by `. ` (period+space)
  // rather than `.` alone so decimals + abbreviations don't produce
  // mid-word splits.
  const firstSentence = firstLine.split(/(?<=\.)\s+/)[0]!.trim();

  // Reject single-word "titles" — when the user is mid-type the suggestion
  // shouldn't echo the partial word back at them.
  if (firstSentence.length === 0) return null;
  if (!/\s/.test(firstSentence) && firstSentence.length < 8) return null;

  // Cap to MAX_TITLE_LEN at a word boundary.
  if (firstSentence.length <= MAX_TITLE_LEN) {
    // Drop trailing punctuation so "Foo bar." becomes "Foo bar".
    return firstSentence.replace(/[.,;:!?]+$/, "");
  }

  // Walk back to the previous space within the cap.
  const sliced = firstSentence.slice(0, MAX_TITLE_LEN);
  const lastSpace = sliced.lastIndexOf(" ");
  const cut = lastSpace > 20 ? sliced.slice(0, lastSpace) : sliced;
  return `${cut.replace(/[.,;:!?]+$/, "")}…`;
}
