/**
 * Server-side sanitized HTML renderer for marketing content bodies.
 *
 * This is the public-render half of the content trust boundary. The
 * API stores `bodyHtml` verbatim (authored by platform admins through a
 * constrained Tiptap editor); we sanitize here, on the server, before
 * injecting — so even a malformed or hand-crafted body can never carry
 * script, event handlers, or unknown schemes onto a public page.
 *
 * Server Component (no "use client"): `sanitize-html` runs at render
 * time in Node, the blog/docs pages are server-rendered for SEO, and
 * nothing interactive is needed.
 */

import sanitizeHtml from "sanitize-html";
import { MARKETING_PROSE_CLASS } from "./marketing-prose";

/**
 * Allowlist matched to the Tiptap StarterKit output set (headings,
 * emphasis, lists, blockquote, code, links, rules). No img/iframe/
 * script/style. Links are forced to safe schemes + rel.
 */
const SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    "p",
    "h1",
    "h2",
    "h3",
    "h4",
    "strong",
    "em",
    "s",
    "code",
    "pre",
    "blockquote",
    "ul",
    "ol",
    "li",
    "a",
    "hr",
    "br",
    "span",
  ],
  allowedAttributes: {
    a: ["href", "target", "rel"],
  },
  allowedSchemes: ["http", "https", "mailto"],
  transformTags: {
    // Every link opens safely and is rel-protected.
    a: sanitizeHtml.simpleTransform("a", { rel: "noopener noreferrer nofollow" }),
  },
};

export { MARKETING_PROSE_CLASS };

export function SafeHtml({ html, className }: { html: string; className?: string }) {
  const clean = sanitizeHtml(html, SANITIZE_OPTIONS);
  return (
    <div
      className={className ?? MARKETING_PROSE_CLASS}
      dangerouslySetInnerHTML={{ __html: clean }}
    />
  );
}
