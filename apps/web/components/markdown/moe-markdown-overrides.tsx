"use client";

/**
 * Sprint 29.C.4 — shared component-overrides map for Moe ReactMarkdown
 * call sites.
 *
 * Pre-29.C.4 the `moe-prompt.tsx` file defined two `<ReactMarkdown
 * components={{ table: MarkdownTable }} />` call sites inline (segment
 * renderer at line ~268, bulk message renderer at line ~1687). When
 * Sprint 29.C.4 expanded the override surface from one element (table)
 * to five (table + pre + ul + ol + blockquote), keeping the override
 * map inline at both sites would mean editing the same five-element
 * object in two places every time we add a new override — exactly the
 * drift hazard that produced the original prose-class-vs-table mismatch.
 *
 * This module is the single source of truth. Both Moe call sites import
 * `moeMarkdownComponents` and spread it into their `components` prop.
 * The segment renderer additionally inlines a `p` override (top-level
 * paragraphs become inline spans for cite-marker flow) — that's
 * segment-renderer-specific and stays at the call site, merged via
 * spread:
 *
 *   <ReactMarkdown components={{
 *     ...moeMarkdownComponents,
 *     p: ({ children }) => <span className="md-inline">{children}</span>,
 *   }} />
 *
 * Adding a new override (e.g. `<hr>` or `<h1>`) means: build the
 * component, import here, add one entry to the map below. Both call
 * sites pick it up automatically.
 */

import type { Components } from "react-markdown";
import { MarkdownTable } from "./MarkdownTable";
import { MarkdownCode } from "./MarkdownCode";
import { MarkdownList } from "./MarkdownList";
import { MarkdownBlockquote } from "./MarkdownBlockquote";
import { openSourceInPane } from "@/components/citation/open-source";

const HTTP_URL_RE = /^https?:\/\//i;

/**
 * Sprint 3 (Work Item A) + Hyperlinks sprint — every http(s) link rendered
 * through the shared `a` override routes through `openSourceInPane`
 * (components/citation/open-source.ts), applied at the single shared `a`
 * override so every call site that spreads `moeMarkdownComponents` gets it
 * automatically.
 *
 * `openSourceInPane` is already the in-app SourcePane's single choke
 * point — every citation-chip click routes through it, and it already
 * intercepts `.pdf` links internally (routing to the workspace PdfViewer)
 * before falling through to the normal resolve-or-mint-then-open-pane
 * flow. So this handler needs no PDF-specific branch of its own; keeping
 * one here would just be a second PDF path to drift out of sync with
 * `openSourceInPane`'s.
 *
 * Kept as a plain onClick handler (not a factory taking workspaceId) so
 * `moeMarkdownComponents` stays the simple stateless object every call
 * site already spreads — `openSourceInPane` reads the ambient active
 * workspace itself.
 *
 * Only a plain left-click (button 0, no modifier key) is intercepted —
 * a modified click (middle-click, Cmd/Ctrl-click, Shift-click) is the
 * browser's own "open in new tab" affordance and must fall through
 * untouched to the rendered anchor's `target="_blank"`, which stays the
 * explicit no-JS / new-tab fallback. Non-http(s) schemes (`mailto:`,
 * in-page anchors, relative links) are left completely untouched —
 * checked against the RAW href string so a relative link is never
 * mistaken for http(s) via a resolved base URL.
 */
function handleLinkClick(event: React.MouseEvent<HTMLAnchorElement>, href?: string): void {
  if (!href || !HTTP_URL_RE.test(href)) return;
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return;
  }
  event.preventDefault();
  void openSourceInPane(href);
}

export const moeMarkdownComponents: Components = {
  // LAUNCH-CRITICAL — every markdown-rendered link MUST open in a new tab.
  // react-markdown's default `<a>` renders a plain same-tab anchor; a user
  // clicking a source link in a Moe message (or web-source body) would then
  // navigate the whole SPA away from the workspace, tearing down the run and
  // all unsaved canvas state. This single override is the source of truth for
  // every call site that spreads `moeMarkdownComponents` (segment renderer +
  // bulk message renderer in moe-prompt.tsx, WebUrlSourceRenderer body). Any
  // site that builds its own `components` map must pull `a` from here too.
  // `rel="noopener noreferrer"` severs `window.opener` and referrer leakage.
  // `target="_blank"` is the fallback for the modified-click / no-JS case —
  // the primary left-click path never actually navigates: `handleLinkClick`
  // intercepts it and opens the in-app SourcePane instead (see doc above).
  a: ({ href, children, ...rest }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => handleLinkClick(e, href)}
      {...rest}
    >
      {children}
    </a>
  ),
  table: ({ children }) => <MarkdownTable>{children}</MarkdownTable>,
  pre: ({ children }) => <MarkdownCode>{children}</MarkdownCode>,
  ul: ({ children }) => <MarkdownList ordered={false}>{children}</MarkdownList>,
  ol: ({ children, start }) => (
    <MarkdownList ordered={true} start={start}>
      {children}
    </MarkdownList>
  ),
  blockquote: ({ children }) => <MarkdownBlockquote>{children}</MarkdownBlockquote>,
  // Phase 5 / Inc 5.2 — defense-in-depth against markdown-image exfil.
  // The server-side egress gateway (neutralizeMarkdownExfil) already strips
  // auto-fetching images from external content before it reaches here, but
  // ANY `![](url)` that still flows into a Moe message (e.g. model-authored)
  // would otherwise render an <img> and auto-fetch the URL on load. We render
  // an inert placeholder instead — never an <img> tag — so nothing beacons out.
  img: ({ alt }) => {
    const label = typeof alt === "string" && alt.trim().length > 0 ? alt.trim() : "image omitted";
    return (
      <span className="text-muted-foreground text-xs italic" title={label}>
        🖼 {label}
      </span>
    );
  },
};
