/**
 * Sprint M2 / PR M2-A leg 1 — deterministic HTML -> Markdown conversion for
 * Moe chat text segments.
 *
 * WHY. Moe chat prose renders through ReactMarkdown WITHOUT `rehype-raw`, so a
 * text segment that carries raw HTML markup (a model occasionally emits
 * `<ul><li><p><strong>...` instead of markdown) renders as LITERAL escaped tags
 * in the chat bubble -- the "raw HTML in chat" bug (roadmap 2.42), live-confirmed
 * in production in long sessions. The message-segments sanitizer boundary
 * previously only *flagged* structurally-valid text segments carrying chip-shaped
 * HTML (telemetry) and never mutated them, so the intended formatting still
 * rendered as noise.
 *
 * WHAT. This converts the common formatting tags a model actually leaks
 * (lists, paragraphs, headings, bold/italic, links, line breaks, blockquotes,
 * code) into their Markdown equivalents so the *intended* formatting survives,
 * then strips any residual/unknown tags and decodes HTML entities so nothing can
 * ever reach the renderer as a literal `<...>` tag.
 *
 * DESIGN CHOICES (justified -- see SPRINT-M2-REPORT.md):
 *  - Convert, don't strip. The brief prefers HTML->markdown so formatting
 *    survives; a plain-text strip would flatten lists/bold into a run of text.
 *  - No new dependency. A hand-rolled, focused converter (over pulling in
 *    turndown) keeps this isomorphic -- `coerceMessageSegments` runs client-side
 *    at hydration + SSE build, and turndown needs a DOM (SSR-hazard) plus a
 *    lockfile change. The leaked HTML from a model is shallow + well-formed
 *    (lists, paragraphs, inline emphasis), which regex conversion handles
 *    deterministically; anything it can't model is stripped, never rendered raw.
 *  - Byte-identical passthrough for pure markdown/plain text. If a segment
 *    carries NO HTML element tag, it is returned unchanged -- legitimate markdown
 *    (headings, lists, bold, tables, links) is never touched. This is the
 *    "preserve legitimate markdown untouched" contract.
 *  - Code is protected. Fenced (```) and inline (`) code spans are stashed
 *    before conversion and restored after, so an HTML *example inside code*
 *    (e.g. a segment explaining `<strong>`) is never rewritten.
 */

import { stripLeadingBlockDirective } from "@simplesurface/shared";

/**
 * Matches a real HTML *element* tag (open or close) for one of the tags a model
 * actually leaks. Deliberately anchored on a known tag NAME right after `<` /
 * `</` so ordinary prose comparisons ("5 < 10", "a > b"), autolinks
 * (`<https://...>`), and generics never trip it -- those have no tag name.
 */
const HTML_TAG_RE =
  /<\/?(?:ul|ol|li|p|br|hr|h[1-6]|strong|b|em|i|u|s|a|blockquote|pre|code|table|thead|tbody|tfoot|tr|td|th|div|span|sup|sub)\b[^>]*>/i;

/** True iff the string carries at least one convertible HTML element tag. */
export function containsHtmlMarkup(text: string): boolean {
  return HTML_TAG_RE.test(text);
}

// NUL is never present in model text; used to fence stashed code placeholders.
const SENTINEL = String.fromCharCode(0);

/** Decode the small set of HTML entities a leaked fragment carries. Done LAST so
 *  a decoded `<` can never re-form a tag that then renders raw. */
function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&#x0*27;|&apos;/gi, "'");
}

/** Strip any residual tag so nothing reaches the renderer as a literal `<...>`. */
function stripResidualTags(s: string): string {
  return s.replace(/<\/?[a-z][^>]*>/gi, "");
}

/** Collapse 3+ newlines to a paragraph break; leave edge whitespace intact so a
 *  converted segment still concatenates cleanly with an adjacent cite marker. */
function normalizeBlankLines(s: string): string {
  return s.replace(/\n{3,}/g, "\n\n");
}

/**
 * Convert a string that MAY carry raw HTML into Markdown. Returns the input
 * byte-identical when it carries no HTML element tag (the common case: markdown
 * or plain text), so legitimate markdown is never mutated.
 */
export function htmlToMarkdown(raw: string): string {
  if (!raw || !containsHtmlMarkup(raw)) return raw;

  // 1. Stash fenced + inline code so HTML examples inside code aren't converted.
  const stash: string[] = [];
  const keep = (m: string): string => `${SENTINEL}${stash.push(m) - 1}${SENTINEL}`;
  let s = raw.replace(/```[\s\S]*?```/g, keep).replace(/`[^`\n]*`/g, keep);

  // 2. Block-level code: <pre>...</pre> (optionally wrapping <code>) -> fence.
  s = s.replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_m, inner: string) => {
    const body = decodeEntities(stripResidualTags(inner)).replace(/^\n+|\n+$/g, "");
    return `\n\n\`\`\`\n${body}\n\`\`\`\n\n`;
  });

  // 3. Inline emphasis + links (before block tags so inner content survives).
  s = s
    .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t, inner: string) => `**${inner}**`)
    .replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t, inner: string) => `*${inner}*`)
    .replace(
      /<a\b[^>]*href=["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi,
      (_m, href: string, inner: string) => `[${inner.trim()}](${href})`
    );

  // 4. Headings + rules + line breaks.
  s = s
    .replace(
      /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi,
      (_m, level: string, inner: string) => `\n\n${"#".repeat(Number(level))} ${inner.trim()}\n\n`
    )
    .replace(/<hr\s*\/?>/gi, "\n\n---\n\n")
    .replace(/<br\s*\/?>/gi, "\n");

  // 5. Lists -- ordered numbered, unordered bulleted. Handle the wrapped forms
  //    first so items get the right marker; any stray <li> falls back to a
  //    bullet.
  s = s
    .replace(/<ol[^>]*>([\s\S]*?)<\/ol>/gi, (_m, inner: string) => {
      let n = 0;
      const items = inner.replace(
        /<li[^>]*>([\s\S]*?)<\/li>/gi,
        (_i, li: string) => `\n${(n += 1)}. ${li.trim()}`
      );
      return `\n${items}\n`;
    })
    .replace(/<ul[^>]*>([\s\S]*?)<\/ul>/gi, (_m, inner: string) => {
      const items = inner.replace(
        /<li[^>]*>([\s\S]*?)<\/li>/gi,
        (_i, li: string) => `\n- ${li.trim()}`
      );
      return `\n${items}\n`;
    })
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_m, li: string) => `\n- ${li.trim()}`);

  // 6. Blockquotes -> `> ` prefixed lines.
  s = s.replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, inner: string) => {
    const body = stripResidualTags(inner).trim();
    const quoted = body
      .split(/\n/)
      .map((line) => `> ${line}`.trimEnd())
      .join("\n");
    return `\n\n${quoted}\n\n`;
  });

  // 7. Paragraphs + generic blocks -> paragraph breaks.
  s = s
    .replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, (_m, inner: string) => `\n\n${inner.trim()}\n\n`)
    .replace(/<\/(?:div|section|article|tr)>/gi, "\n")
    .replace(/<(?:div|section|article)[^>]*>/gi, "\n");

  // 8. Strip anything left (tables we don't model, spans, unknown tags), decode
  //    entities, normalize whitespace.
  s = normalizeBlankLines(decodeEntities(stripResidualTags(s)));

  // 9. Restore stashed code verbatim.
  s = s.replace(
    new RegExp(`${SENTINEL}(\\d+)${SENTINEL}`, "g"),
    (_m, i: string) => stash[Number(i)] ?? ""
  );

  return s;
}

/**
 * PR M2-A — the single display-sanitizer every Moe chat text render path runs a
 * text string through before ReactMarkdown, so no raw HTML (leg 1) or leaked
 * `table:`-style directive lead-in (leg 3) can ever paint in the chat bubble.
 * Applied in the renderer (not only the hydration coerce boundary) so it covers
 * BOTH the live SSE-built stream and reloaded/persisted messages uniformly.
 *
 * `isMessageHead` gates the leg-3 lead-in strip to the FIRST text of a message
 * (the only place the leak appears) — pass true for a whole-message body or the
 * first text segment, false for later segments. Pure markdown / plain text is
 * returned byte-identical.
 */
export function sanitizeChatMarkdown(text: string, opts: { isMessageHead?: boolean } = {}): string {
  if (!text) return text;
  const deprefixed = opts.isMessageHead ? stripLeadingBlockDirective(text) : text;
  return htmlToMarkdown(deprefixed);
}
