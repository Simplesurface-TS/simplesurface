// Sprint 32 (rebrand) — Blitz → Simplesurface wordmark + mark lockup.
//
// The lockup is the canonical product signature. It pairs the
// SimplesurfaceMark with the lowercase "simplesurface" wordmark,
// rendered as text (no font import — Inter / system grotesque
// is the body face and reads cleanly here at 14-22px). The
// wordmark is two-tone: "simple" in `text-ink-dark` (foreground)
// and "surface" in `text-ink-medium` (accent). This split is
// load-bearing — it's the visual rhyme that makes the wordmark
// read as two related concepts rather than one neologism.
//
// Layout: the mark sits to the LEFT of the wordmark with a
// tight gap (the `ss namelogo.png` source places it to the
// right; in the in-app shell we put it on the left so the
// click target reads "icon → name" in left-to-right reading
// order, which is the affordance pattern users expect for a
// "home" link). For a right-side mark layout (mirroring the
// hero / marketing brand sheet), pass `markPosition="right"`.

import type { ReactNode } from "react";
import { SimplesurfaceMark } from "./SimplesurfaceMark";

export interface SimplesurfaceLockupProps {
  /**
   * Mark side length in CSS pixels. The wordmark's optical size
   * is set independently via Tailwind `text-*` classes so the
   * caller can tune the mark/wordmark visual ratio per surface.
   * Defaults to 18 (matches the in-app header lockup at
   * `text-lg` / 18px).
   */
  markSize?: number;
  /** Tailwind class string applied to the outer wrapper. */
  className?: string;
  /** Tailwind class string applied to BOTH wordmark spans. */
  wordmarkClassName?: string;
  /**
   * Where the mark sits relative to the wordmark. Defaults to
   * "left" (the in-app shell convention); use "right" for the
   * marketing / brand-sheet variant matching the source lockup.
   */
  markPosition?: "left" | "right";
  /**
   * Replaces the wordmark text entirely with arbitrary children
   * (e.g. a workspace name). Rare; mostly here so the same
   * primitive can be reused without a second component.
   */
  children?: ReactNode;
}

export function SimplesurfaceLockup({
  markSize = 18,
  className,
  wordmarkClassName,
  markPosition = "left",
  children,
}: SimplesurfaceLockupProps) {
  // The lockup is one accessible name — "Simplesurface" —
  // exposed by the parent <a> / <Link> wrapper. The mark
  // itself is decorative inside the lockup so screen readers
  // don't double-read.
  const mark = <SimplesurfaceMark size={markSize} ariaLabel="" />;

  const wordmark = children ?? (
    <span
      className={`font-display leading-none ${wordmarkClassName ?? "text-lg"}`}
      // Anti-fragmentation: wrap so the two-tone spans don't
      // line-break apart at narrow widths.
      style={{ whiteSpace: "nowrap" }}
    >
      <span className="text-ink-dark">simple</span>
      <span className="text-ink-medium">surface</span>
    </span>
  );

  return (
    <span className={`inline-flex items-center gap-1.5 ${className ?? ""}`}>
      {markPosition === "left" ? (
        <>
          {mark}
          {wordmark}
        </>
      ) : (
        <>
          {wordmark}
          {mark}
        </>
      )}
    </span>
  );
}
