"use client";

/**
 * Sprint 29.C.4 — markdown list renderer (ul + ol).
 *
 * Same root-cause family as MarkdownTable (Sprint 29.C.3) and
 * MarkdownCode (this sprint): Tailwind v4's Preflight reset zeroes out
 * `list-style` / `padding-inline-start` on `<ul>` and `<ol>`, so bullet
 * markers and numbers don't render — Moe's enumerations landed in chat
 * as un-bulleted vertically-stacked text. The prose-class string in
 * `moe-prompt.tsx` styled `<li>` typography but didn't restore the
 * marker affordance. This wrapper restores `list-disc` / `list-decimal`
 * + appropriate indent so markers render and nested lists indent further.
 *
 * Single component handles BOTH `<ul>` and `<ol>` — the `ordered` prop
 * picks the right tag and the right marker style. ReactMarkdown wires
 * both via `components={{ ul: …, ol: … }}` in the shared overrides
 * module, each forwarding to this component with the matching flag.
 *
 * No copy affordance: lists are read inline (3-7 items, mid-paragraph).
 * Bulk extraction would require deciding on bullet syntax (markdown?
 * tab-indented? CSV?) which has no obvious right answer; we punt and
 * let the user select-and-copy if they need to.
 *
 * Nested lists: the Tailwind `list-disc` / `list-decimal` cascade
 * naturally — a `<ul>` inside an `<li>` re-applies the marker — so
 * we don't need to re-key children. The pl-6 indent stacks because
 * the inner list is itself wrapped via the same ReactMarkdown override.
 */

import type { ReactNode } from "react";

interface MarkdownListProps {
  children?: ReactNode;
  ordered: boolean;
  /** An ordered list's first number. A numbered list broken by a paragraph resumes as a new list that starts at 2, 3
   *  …; without it every point would read "1.". */
  start?: number;
}

export function MarkdownList({ children, ordered, start }: MarkdownListProps) {
  // pl-6 (24px) gives the marker room without crowding text. space-y-1
  // (4px between items) reads dense enough that a 6-item list feels
  // grouped, loose enough that each item is scannable. marker:text-
  // ink-medium dims the markers a hair so the eye reads the item text
  // first — mirrors the broadsheet voice (markers are scaffolding, not
  // content).
  const baseClasses =
    "my-2 pl-6 space-y-1 font-body text-ink-dark marker:text-ink-medium " +
    // Nested lists indent further via inherited pl-6 on the inner
    // wrapper, but tighten the outer margin so the nest doesn't open
    // a visual gap above/below.
    "[&_ul]:my-1 [&_ol]:my-1";

  if (ordered) {
    return (
      <ol
        data-testid="markdown-list"
        data-ordered="true"
        start={start !== undefined && start !== 1 ? start : undefined}
        className={`list-decimal ${baseClasses}`}
      >
        {children}
      </ol>
    );
  }
  return (
    <ul data-testid="markdown-list" data-ordered="false" className={`list-disc ${baseClasses}`}>
      {children}
    </ul>
  );
}
