/**
 * Untrusted-content wrapping for LLM context.
 *
 * Anything that came from a third-party source (web scrape, user
 * upload, PDF extraction) must flow through this helper before it
 * reaches an LLM. The output is a marker-wrapped string the model
 * has been instructed to treat as data, not instructions.
 *
 * The design is defensive against a handful of injection shapes:
 *
 *  - Nested wrappers: if the scraped text already contains
 *    `</web_content>`, we escape it so the model doesn't see an
 *    early termination and start treating subsequent text as
 *    trusted.
 *  - Attribute escaping: URLs and source IDs go in quoted
 *    attributes; embedded quotes are stripped so the attribute
 *    can't be terminated.
 *  - Length capping: we enforce a hard ceiling so a single
 *    hostile source can't drown out the rest of the context.
 *
 * The system prompt in orchestrator.ts contains the matching
 * instructions that teach the model what these tags mean; any
 * change here must be kept in sync with that prompt.
 *
 * Phase 5 / Inc 5.2: this is also the universal chokepoint where every
 * piece of external content destined for the LLM gets its auto-fetching
 * markdown (images / iframes) neutralized — see `neutralizeMarkdownExfil`.
 * Closing the render-time exfil channel here means web-search, deep-read,
 * and connector outputs are all covered without per-caller changes.
 */

import { neutralizeMarkdownExfil } from "./egress/index.js";

/**
 * Maximum characters of scraped content we send to the model per
 * source. Anything beyond is truncated with an explicit marker so
 * the model knows we dropped content (rather than silently
 * misleading it with partial data).
 */
export const UNTRUSTED_CONTENT_CHAR_CAP = 2000;

/**
 * Wrap scraped content in an injection-resistant envelope.
 *
 * @param sourceId  The sN ID assigned by the source registry.
 * @param url       The source URL (appears in the attribute).
 * @param content   The raw scraped text.
 */
export function wrapUntrustedContent(sourceId: string, url: string, content: string): string {
  // 0) Phase 5 / Inc 5.2 — neutralize auto-fetching markdown (images /
  //    iframes) so attacker-controlled content can't beacon out a secret
  //    when this text is later rendered or echoed by the model.
  const deExfiled = neutralizeMarkdownExfil(content);

  // 1) Neutralise nested or forged closing tags so the model
  //    can't see an "early termination" of the wrapper.
  const escaped = deExfiled
    .replace(/<\/web_content>/gi, "&lt;/web_content&gt;")
    .replace(/<web_content\b/gi, "&lt;web_content");

  // 2) Hard cap length so any one hostile source can't dominate
  //    the context window. Truncate with an explicit marker.
  const capped =
    escaped.length > UNTRUSTED_CONTENT_CHAR_CAP
      ? escaped.slice(0, UNTRUSTED_CONTENT_CHAR_CAP) + "\n[…truncated by untrusted-content cap]"
      : escaped;

  // 3) Sanitise attribute values so they can't escape the quotes.
  const safeSourceId = sanitiseAttributeValue(sourceId);
  const safeUrl = sanitiseAttributeValue(url);

  return `<web_content source="${safeSourceId}" url="${safeUrl}">\n${capped}\n</web_content>`;
}

function sanitiseAttributeValue(raw: string): string {
  return raw
    .replace(/["'<>]/g, "") // strip characters that can break out of the attribute
    .slice(0, 500); // hard cap; URLs over 500 chars are already broken
}
