/**
 * Issue #30 — structural, presentation-only cleanup for scraped web source
 * markdown.
 *
 * A source-reader debris finding traced to three distinct causes:
 *   - literal "Trace Id: ..." text from the SOURCE PAGE ITSELF (Microsoft
 *     support/error pages commonly render a correlation-id banner) —
 *     genuinely the page's own content, never touched here.
 *   - duplicated content blocks, most likely Firecrawl's own extraction
 *     re-rendering a nav/print-view section verbatim.
 *   - runs of repeated "[image omitted]" placeholder lines on chrome-heavy
 *     pages (many inline icon/data-URI images), each one individually
 *     correct but never collapsed.
 *
 * CPO fidelity guardrail (2026-07-16): this cleaner is STRUCTURAL ONLY —
 * dedupe repeated blocks, collapse repeated placeholder lines, normalize
 * whitespace. It never filters content by pattern-matching "junk"; the
 * stored body_text may feed citation verification, so anything removed
 * here must be PROVABLY presentational (byte-identical repetition of
 * something already kept), never a judgment call about what looks like
 * noise. Deleting things we merely judge to be debris is how a citation-
 * evidence store starts lying.
 *
 * Used at TWO points, both idempotent w.r.t. each other:
 *   - at-storage, for new Firecrawl snapshots (workspace-sources.ts,
 *     scrapeAndPersistSnapshot) — the stored body_text is clean going
 *     forward, no separate raw copy is retained.
 *   - at-render, for the SourcePane display projection
 *     (web-source-cleanup.ts) — covers legacy rows stored before this
 *     fix existed, with no backfill/migration needed; running this on
 *     already-clean content is a no-op.
 */

/**
 * Blocks shorter than this are never deduped — a short duplicated
 * fragment ("TBD", a repeated nav label) is far less provably a scraper
 * artifact than a full duplicated paragraph, and the fidelity guardrail
 * biases toward keeping content when the call is ambiguous.
 */
const MIN_DEDUPE_BLOCK_LENGTH = 40;

export function cleanScrapedSourceMarkdown(input: string): string {
  if (!input) return input;

  let out = input.replace(/\r\n?/g, "\n");

  // Firecrawl/Tavily occasionally hand us literal or encoded HTML breaks.
  out = out
    .replace(/&lt;\s*br\s*\/?\s*&gt;/gi, "\n")
    .replace(/<\s*br\s*\/?\s*>/gi, "\n")
    .replace(/%3C\s*br\s*(?:%2F)?\s*%3E/gi, "\n");

  // Image markdown is noisy in a text reader, especially huge data: SVG
  // URIs. Keep an inert alt-text placeholder where one exists.
  out = out.replace(/!\[([^\]]*)\]\s*\(\s*data:image\/[^)\s]+[^)]*\)/gi, (_m, alt: string) => {
    const label = alt.trim();
    return label ? `[image omitted: ${label}]` : "[image omitted]";
  });

  // Backstop for malformed image extraction where the data URI got
  // detached from markdown syntax or spans an unusually long token.
  out = out.replace(/data:image\/[^\s)]+/gi, "[image omitted]");

  // Undo common markdown escapes produced by extractors while preserving
  // real markdown structure. These are visual clutter in reader mode.
  out = out.replace(/\\(\.|\[|\]|\|)/g, "$1");

  // Collapse an immediate run of 2+ identical "[image omitted]" /
  // "[image omitted: X]" lines to one — a chrome-heavy page's many inline
  // icons otherwise produce dozens of consecutive placeholder lines that
  // add nothing. Never touches a lone placeholder line.
  out = out.replace(/(^\[image omitted(?::[^\]]*)?\]$)(\n\1)+/gm, "$1");

  // Dedupe whole repeated blocks (paragraphs/sections separated by a blank
  // line) — some pages' extraction duplicates a nav/print-view rendering
  // of the same content elsewhere in the document, not necessarily
  // adjacent to the original. A block is removed ONLY when it is
  // byte-identical (after trim) to an earlier block already kept, and
  // only above the length floor — nothing is rewritten, summarized, or
  // judged by content.
  const blocks = out.split(/\n{2,}/);
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const block of blocks) {
    const key = block.trim();
    if (key.length >= MIN_DEDUPE_BLOCK_LENGTH) {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    deduped.push(block);
  }
  out = deduped.join("\n\n");

  // Normalize whitespace after artifact removal.
  out = out
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{4,}/g, "\n\n\n")
    .trim();

  return out;
}
