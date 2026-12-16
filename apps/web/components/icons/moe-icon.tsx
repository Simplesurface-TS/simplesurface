"use client";

interface MoeIconProps {
  size?: number;
  className?: string;
  style?: React.CSSProperties;
  /** Kept for call-site compatibility; the filled silhouette ignores it. */
  strokeWidth?: number;
  /**
   * "expert" overlays simple spectacles on Moe's two eyes — used where the
   * context is specifically about Experts. Defaults to the bare octopus.
   */
  variant?: "default" | "expert";
}

/**
 * Moe — the friendly research octopus.
 *
 * An original glyph drawn for this repository: a domed head with two
 * cut-out eyes and six round-capped arms. Everything is painted with
 * `currentColor`, so tint flows from the parent text color — hover states,
 * dark mode, and disabled states all just work. Legible at 10-32px.
 *
 * The "expert" variant rings Moe's two eyes with stroked spectacles. The eyes
 * are centered at (268,174) and (202,184) in 512-space.
 */
export function MoeIcon({ size = 16, className, style, variant = "default" }: MoeIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 512 512"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      style={style}
      aria-label="Moe"
      role="img"
    >
      {/* Head: a dome with the two eyes cut out (even-odd). */}
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M236 40c-88 0-150 62-150 142 0 52 22 92 54 118h200c32-26 54-66 54-118 0-80-66-142-158-142zM268 152a22 22 0 1 0 0 44 22 22 0 0 0 0-44zM202 162a22 22 0 1 0 0 44 22 22 0 0 0 0-44z"
      />
      {/* Arms: six round-capped strokes curling outwards. */}
      <g fill="none" stroke="currentColor" strokeWidth={40} strokeLinecap="round">
        <path d="M150 290c-10 60-50 70-88 58" />
        <path d="M188 296c0 70-30 120-84 132" />
        <path d="M226 300c2 70-8 120-40 168" />
        <path d="M264 300c0 70 14 118 52 160" />
        <path d="M302 296c4 66 40 110 96 116" />
        <path d="M336 290c14 52 56 66 98 46" />
      </g>
      {variant === "expert" && (
        <g fill="none" stroke="currentColor" strokeWidth={16} strokeLinecap="round">
          <circle cx={268} cy={174} r={34} />
          <circle cx={202} cy={184} r={34} />
          {/* Bridge arching over the nose between the two near-touching rings. */}
          <path d="M232 165 q3 -8 6 0" />
        </g>
      )}
    </svg>
  );
}
