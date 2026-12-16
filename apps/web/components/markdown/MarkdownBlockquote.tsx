"use client";

/**
 * Sprint 29.C.4 — markdown blockquote renderer.
 *
 * Same root-cause family as MarkdownTable (Sprint 29.C.3), MarkdownCode,
 * and MarkdownList (this sprint): Tailwind v4's Preflight reset removes
 * the default UA `border-inline-start` and italic-margin treatment on
 * `<blockquote>`, so `> Quoted text` markdown landed in chat as plain
 * un-bordered un-italic text — indistinguishable from a normal paragraph.
 * The prose-class string in `moe-prompt.tsx` didn't add a blockquote
 * rule, so the editorial-aside register was missing entirely.
 *
 * Restores the editorial voice: a 3px left rule, padding-left to
 * separate the rule from the text, italic-serif font (Newsreader via
 * --font-italic) for the asides-and-pull-quotes register, and muted ink
 * tone so the quote reads as secondary commentary rather than primary
 * claim.
 *
 * No copy affordance: blockquotes are read inline (a single line or
 * short paragraph mid-message); bulk extraction has no obvious target
 * format. Users select-and-copy if they need the text.
 */

import type { ReactNode } from "react";

interface MarkdownBlockquoteProps {
  children?: ReactNode;
}

export function MarkdownBlockquote({ children }: MarkdownBlockquoteProps) {
  return (
    <blockquote
      data-testid="markdown-blockquote"
      className={
        // 3px left rule in block-border (sand-toned paper accent) +
        // 16px padding-left (4 Tailwind units) so the rule sits clear
        // of the text. my-2 (8px vertical) — same rhythm as
        // MarkdownTable / MarkdownCode for inter-block consistency.
        "my-2 border-l-[3px] border-block-border pl-4 " +
        // Newsreader Italic — the editorial-aside register documented
        // in broadsheet.css. `italic` keeps the rendered glyph italic
        // since Newsreader is loaded italic-only via next/font.
        "font-italic italic text-ink-medium " +
        // Inline children: paragraphs inside a blockquote should stay
        // tight (no extra top/bottom margin) so a multi-line quote
        // reads as one block, not three stacked paragraphs.
        "[&_p]:my-1 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0"
      }
    >
      {children}
    </blockquote>
  );
}
