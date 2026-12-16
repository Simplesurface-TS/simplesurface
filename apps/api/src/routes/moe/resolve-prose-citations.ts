/**
 * Sprint M2 / PR M2-A leg 2 — resolve bare citation tokens leaked into chat
 * prose at the point the assistant's text segments are finalized (persist).
 *
 * WHY. A model that writes a bare `[s3]` inline instead of a marker the turn
 * understands leaves literal `[s3]` text with no chip.
 *
 * WHAT. Given a finalized `MessageSegment[]` and a predicate that answers "was
 * this sN retrieved this run?" (the run's in-memory SourceRegistry), this walks
 * each text segment and, for every explicit `[sN]` token (registry-id syntax,
 * never legitimate prose):
 *   - source exists  -> split the text and SYNTHESIZE a `{type:"cite"}` segment
 *     so it renders as a proper chip;
 *   - source missing -> STRIP the token (a fabricated / dropped id).
 *
 * A bare `[N]` is never touched (wave 1.2 C). Every answer saved goes through
 * `answerToSegments` (harness-turn.ts) first, which has already turned each of
 * the model's markers ([S3.1], [F1], [C2]) into a chip. A `[N]` still in the
 * text is a chat display number (a table's Source column: "[1]" is the first
 * chip shown, not session source s1) or prose ("[2024]"). Reading it as `sN`
 * pointed table rows at the wrong sources and split the table mid-row.
 *
 * Pure + synchronous (the SourceRegistry check is in-memory) so it drops into
 * the persist choke point with no new I/O, and is unit-tested in isolation.
 */

import type { MessageSegment } from "./persistence.js";

/** `[s3]`: an explicit session source id, capturing its digits. A bare `[3]` is a display number, never matched. */
const BARE_TOKEN_RE = /\[s(\d{1,4})\]/gi;

export interface ResolveProseCitationsResult {
  segments: MessageSegment[];
  /** `[sN]` tokens turned into a synthesized cite marker. */
  synthesized: number;
  /** Bare `[sN]` tokens stripped (no matching retrieved source). */
  stripped: number;
}

/**
 * Resolve explicit `[sN]` prose tokens in `segments` against `hasSource`; a bare `[N]` is left as written.
 * `toolUseIdPrefix` seeds the synthesized cite segments' stable, collision-free
 * ids (they never went through the cite tool, so they carry no grounding label
 * — they render as a plain, clickable marker).
 */
export function resolveProseCitationTokens(
  segments: MessageSegment[],
  hasSource: (sourceId: string) => boolean,
  toolUseIdPrefix = "prose-cite"
): ResolveProseCitationsResult {
  let synthesized = 0;
  let stripped = 0;
  const out: MessageSegment[] = [];

  const pushText = (text: string): void => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last && last.type === "text") {
      out[out.length - 1] = { type: "text", text: last.text + text };
    } else {
      out.push({ type: "text", text });
    }
  };

  segments.forEach((seg, segIndex) => {
    if (seg.type !== "text" || !seg.text) {
      out.push(seg);
      return;
    }

    const text = seg.text;
    // Fast path — no bracketed token at all, keep the segment object identity.
    BARE_TOKEN_RE.lastIndex = 0;
    if (!BARE_TOKEN_RE.test(text)) {
      out.push(seg);
      return;
    }

    BARE_TOKEN_RE.lastIndex = 0;
    let cursor = 0;
    let match: RegExpExecArray | null;
    let matchOrdinal = 0;
    while ((match = BARE_TOKEN_RE.exec(text)) !== null) {
      const [token, digits] = match;
      const sourceId = `s${digits}`;
      const start = match.index;
      const end = start + token.length;

      const resolves = hasSource(sourceId);
      if (resolves) {
        // Emit preceding text, then a synthesized cite marker for this token.
        pushText(text.slice(cursor, start));
        out.push({
          type: "cite",
          toolUseId: `${toolUseIdPrefix}:${segIndex}:${(matchOrdinal += 1)}:${sourceId}`,
          sourceIds: [sourceId],
        });
        synthesized += 1;
        cursor = end;
      } else {
        // `[sN]` that didn't resolve — strip the token and heal the spacing so
        // the prose reads cleanly:
        //   "foo [s9] bar"  -> "foo bar"  (between two spaces: keep one)
        //   "foo C [s9]."   -> "foo C."   (before punctuation/end: drop the
        //                                  now-dangling leading space)
        const before = text.slice(cursor, start);
        const endsWithSpace = /\s$/.test(before);
        const nextChar = text[end];
        if (endsWithSpace && nextChar === " ") {
          pushText(before);
          cursor = end + 1; // collapse the pair of spaces to one
        } else if (endsWithSpace && (nextChar === undefined || /[.,;:!?)\]]/.test(nextChar))) {
          pushText(before.replace(/\s+$/, "")); // drop dangling space before punctuation
          cursor = end;
        } else {
          pushText(before);
          cursor = end;
        }
        stripped += 1;
      }
    }
    // Flush the tail.
    pushText(text.slice(cursor));
  });

  return { segments: out, synthesized, stripped };
}
