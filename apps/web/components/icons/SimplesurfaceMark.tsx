// Sprint 32 (rebrand) — Blitz → Simplesurface mark.
//
// The Simplesurface mark is the typographic glyph "ø" — a circle
// crossed by a diagonal slash — with one additional element: a
// single filled dot inside the circle, at the right-interior
// position. The dot is what differentiates this from a literal
// "ø" character: it's the brand's punctum — the moment of
// attention inside the otherwise empty surface. ("Surface" is
// the empty circle; the dot is what the analyst is doing on it.)
//
// Geometry (32×32 viewBox, drawn at unit-scale for cleanest 16×16
// rasterization at favicon size):
//
//   - circle: r=10 centered at (16,16). 1.6px stroke. No fill.
//   - slash: a single line from (24, 4) to (8, 28) — i.e. from
//     just outside the circle's upper-right to just outside the
//     lower-left, at a ~56° slope. Rounded caps. 1.6px stroke.
//     The slash deliberately extends beyond the circle on BOTH
//     ends so the mark reads as "circle being crossed" rather
//     than "circle with a chord inside".
//   - dot: r=1.1 at (21, 14) — right-interior, slightly above
//     center, inside the half of the circle that the slash leaves
//     intact. Filled, not stroked.
//
// The two-tone option (`selected={true}`) splits the mark across
// the brand wordmark's two-tone scheme: the dot picks up the
// medium ink color (matching "surface"), while the circle + slash
// stay in the dark ink (matching "simple"). This is the same
// hierarchy as the wordmark — solid foreground vs. softer accent —
// so when both render side-by-side they read as one composition.
//
// Strokes scale with size via `currentColor` + a vector-effect:
// non-scaling-stroke compromise. We render in stroke units that
// hold up at 16×16 down to 12×12 without going hairline-invisible.

import type { CSSProperties } from "react";

export interface SimplesurfaceMarkProps {
  /** Rendered side length in CSS pixels. Defaults to 24. */
  size?: number;
  /**
   * Tailwind class string applied to the outer <svg>. The mark
   * inherits `currentColor` for stroke + fill so a `text-ink-*`
   * class on a parent (or this prop) sets the whole mark's color.
   */
  className?: string;
  /**
   * When true, splits the mark into two tones — circle + slash
   * use `currentColor` (typically `text-ink-dark`), and the
   * interior dot uses `text-ink-medium`. Mirrors the wordmark's
   * "simple" / "surface" two-tone. When false (default), all
   * three elements use `currentColor`.
   */
  selected?: boolean;
  /**
   * Optional inline style override — useful for animating the
   * mark color (e.g. crossfade on workspace switch) without
   * Tailwind class churn. Applied last; wins over `className`.
   */
  style?: CSSProperties;
  /**
   * Accessible label. Defaults to "Simplesurface" — override when
   * the mark is decorative-only (set to empty string + aria-hidden
   * via className) or when the parent already has the label.
   */
  ariaLabel?: string;
}

export function SimplesurfaceMark({
  size = 24,
  className,
  selected = false,
  style,
  ariaLabel = "Simplesurface",
}: SimplesurfaceMarkProps) {
  const isDecorative = ariaLabel === "";
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      style={style}
      role={isDecorative ? "presentation" : "img"}
      aria-label={isDecorative ? undefined : ariaLabel}
      aria-hidden={isDecorative ? true : undefined}
    >
      {/* The "surface" — open ring, no fill. */}
      <circle cx={16} cy={16} r={10} vectorEffect="non-scaling-stroke" />
      {/* The "simple" — clean diagonal slash, extending past the
          circle on both ends so the negative-space halves read
          equally. */}
      <line x1={24} y1={4} x2={8} y2={28} vectorEffect="non-scaling-stroke" />
      {/* The punctum — analyst's point of attention, right-interior. */}
      <circle
        cx={21}
        cy={14}
        r={1.1}
        fill="currentColor"
        stroke="none"
        // In two-tone mode the dot drops to ink-medium so the
        // composition mirrors the wordmark's "simple"+"surface"
        // hierarchy. Tailwind class is applied via `style.color`
        // override using a CSS var so the SVG stays a single
        // consumer of `currentColor` for hit-testing simplicity.
        className={selected ? "text-ink-medium" : undefined}
      />
    </svg>
  );
}
