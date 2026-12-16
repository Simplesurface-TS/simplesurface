import type { CSSProperties, ReactNode } from "react";

/* Faint "analyst's desk" ghost layer for the front-door (v3, spec-driven).
 *
 * Design system (see the workflow spec): every vignette is authored 1:1 with
 * its render px (viewBox unit = 1 CSS px, SVG width 210) so 1.4px strokes are
 * NEVER upscaled — the direct fix for the earlier "blurred" look. Line-only
 * (fill:none) except ONE 0.10 currentColor accent per piece. Color is the
 * paper-parchment token via currentColor (auto-flips in dark), layer opacity
 * 0.9. Shapes only, no text. Family signature: 4u ticks, r=2.5 open dots,
 * rx=3 corners, rounded caps/joins.
 *
 * Edge-bleed: each piece is 210px wide = 170px on-screen + 40px cropped off
 * the anchored screen edge. LEFT pieces use viewBox "-40 0 210 H" positioned
 * left:-40; RIGHT pieces use "0 0 210 H" positioned right:-40. The layer's
 * overflow-hidden clips the off-edge band. Left-anchored: 2x2 matrix
 * and trend/forecast.
 * Right-anchored: waterfall and box-and-whisker (value axis on
 * the left stays on-screen; the right edge bleeds). Desktop-only. */

type VignetteId = "quadrant" | "trendLine" | "waterfall" | "boxWhisker";

const VIGNETTES: Record<
  VignetteId,
  {
    side: "left" | "right";
    style: CSSProperties;
  }
> = {
  quadrant: {
    side: "left",
    style: {
      left: 128,
      top: 124,
      transform: "scale(0.92)",
      transformOrigin: "top left",
    },
  },
  trendLine: {
    side: "left",
    style: {
      left: 143,
      top: 370,
      transform: "scale(0.86) scaleX(1.15)",
      transformOrigin: "top left",
    },
  },
  waterfall: {
    side: "right",
    style: {
      right: 118,
      top: 104,
      transform: "scale(0.88)",
      transformOrigin: "top right",
    },
  },
  boxWhisker: {
    side: "right",
    style: {
      right: 168,
      top: 360,
      transform: "scale(0.82)",
      transformOrigin: "top right",
    },
  },
};

function Vignette({
  id,
  height,
  children,
}: {
  id: VignetteId;
  height: number;
  children: ReactNode;
}) {
  const vignette = VIGNETTES[id];
  const viewBox = vignette.side === "left" ? `-40 0 210 ${height}` : `0 0 210 ${height}`;
  return (
    <div className="absolute" style={vignette.style}>
      <svg
        width={210}
        height={height}
        viewBox={viewBox}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.4}
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      >
        {children}
      </svg>
    </div>
  );
}

const ACCENT = { fill: "currentColor", fillOpacity: 0.1, stroke: "none" } as const;

function TrendLineDrawing() {
  return (
    <>
      <path d="M130,74 L150,54 L170,46 L210,26 L210,74 Z" {...ACCENT} />
      <line x1="22.5" y1="26" x2="22.5" y2="150.5" />
      <line x1="22.5" y1="150.5" x2="210" y2="150.5" />
      <line x1="18.5" y1="30.5" x2="22.5" y2="30.5" />
      <line x1="18.5" y1="50.5" x2="22.5" y2="50.5" />
      <line x1="18.5" y1="70.5" x2="22.5" y2="70.5" />
      <line x1="18.5" y1="90.5" x2="22.5" y2="90.5" />
      <line x1="18.5" y1="110.5" x2="22.5" y2="110.5" />
      <line x1="18.5" y1="130.5" x2="22.5" y2="130.5" />
      <line x1="42.5" y1="150.5" x2="42.5" y2="154.5" />
      <line x1="62.5" y1="150.5" x2="62.5" y2="154.5" />
      <line x1="82.5" y1="150.5" x2="82.5" y2="154.5" />
      <line x1="102.5" y1="150.5" x2="102.5" y2="154.5" />
      <line x1="122.5" y1="150.5" x2="122.5" y2="154.5" />
      <polyline points="26,132 42,118 58,124 74,102 90,108 106,84 122,90 130,74" />
      <circle cx="26" cy="132" r="2.5" />
      <circle cx="42" cy="118" r="2.5" />
      <circle cx="58" cy="124" r="2.5" />
      <circle cx="74" cy="102" r="2.5" />
      <circle cx="90" cy="108" r="2.5" />
      <circle cx="106" cy="84" r="2.5" />
      <circle cx="122" cy="90" r="2.5" />
      <circle cx="130" cy="74" r="2.5" />
      <line x1="130.5" y1="46" x2="130.5" y2="150.5" strokeDasharray="2 4" />
      <polyline points="130,74 150,62 170,58 210,44" strokeDasharray="7 5" />
      <polyline points="130,74 150,54 170,46 210,26" strokeDasharray="2 4" />
      <polyline points="130,74 150,72 170,74 210,74" strokeDasharray="2 4" />
      <circle cx="150" cy="62" r="2.5" />
      <circle cx="150" cy="62" r="5" />
    </>
  );
}

export function CanvasArtifacts() {
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0 z-0 hidden text-paper-parchment opacity-90 lg:block"
    >
      {/* ═══ LEFT edge ═══ */}

      {/* 2×2 positioning matrix (magic quadrant) */}
      <Vignette id="quadrant" height={190}>
        {/* accent: upper-right "leaders" quadrant (drawn first, behind) */}
        <rect x="75.5" y="20.5" width="75" height="75" rx="3" {...ACCENT} />
        {/* frame (left edge bleeds off): true center 55.5 / 95.5 → equal quadrants */}
        <rect x="0.5" y="20.5" width="150" height="150" rx="3" />
        {/* axes crossing dead-center */}
        <line x1="75.5" y1="14" x2="75.5" y2="176" />
        <polyline points="71.5,20 75.5,14 79.5,20" />
        <line x1="-6" y1="95.5" x2="162" y2="95.5" />
        <polyline points="156,91.5 162,95.5 156,99.5" />
        {/* ticks */}
        <line x1="73.5" y1="40.5" x2="77.5" y2="40.5" />
        <line x1="73.5" y1="60.5" x2="77.5" y2="60.5" />
        <line x1="73.5" y1="130.5" x2="77.5" y2="130.5" />
        <line x1="73.5" y1="150.5" x2="77.5" y2="150.5" />
        <line x1="25.5" y1="93.5" x2="25.5" y2="97.5" />
        <line x1="45.5" y1="93.5" x2="45.5" y2="97.5" />
        <line x1="95.5" y1="93.5" x2="95.5" y2="97.5" />
        <line x1="115.5" y1="93.5" x2="115.5" y2="97.5" />
        {/* competitor dots (asymmetric scatter) */}
        <circle cx="128" cy="44" r="2.5" />
        <circle cx="100" cy="66" r="2.5" />
        <circle cx="110" cy="76" r="2.5" />
        <circle cx="38" cy="138" r="2.5" />
        <circle cx="122" cy="128" r="2.5" />
      </Vignette>

      {/* Trend line + dashed forecast + confidence cone */}
      <Vignette id="trendLine" height={190}>
        <TrendLineDrawing />
      </Vignette>

      {/* ═══ RIGHT edge ═══ */}

      {/* Waterfall / bridge chart (end total bleeds off right) */}
      <Vignette id="waterfall" height={190}>
        {/* start total = the single accent (filled + stroked) */}
        <rect x="20" y="120" width="20" height="40" rx="3" fill="currentColor" fillOpacity={0.1} />
        {/* value axis + ticks */}
        <line x1="8.5" y1="40" x2="8.5" y2="160.5" />
        <line x1="4.5" y1="40.5" x2="8.5" y2="40.5" />
        <line x1="4.5" y1="60.5" x2="8.5" y2="60.5" />
        <line x1="4.5" y1="80.5" x2="8.5" y2="80.5" />
        <line x1="4.5" y1="100.5" x2="8.5" y2="100.5" />
        <line x1="4.5" y1="120.5" x2="8.5" y2="120.5" />
        <line x1="4.5" y1="140.5" x2="8.5" y2="140.5" />
        {/* baseline (runs off right) */}
        <line x1="8.5" y1="160.5" x2="210" y2="160.5" />
        {/* floating stepped bars + dashed connectors */}
        <line x1="40" y1="120" x2="48" y2="120" strokeDasharray="3 3" />
        <rect x="48" y="94" width="20" height="26" rx="3" />
        <line x1="68" y1="94" x2="76" y2="94" strokeDasharray="3 3" />
        <rect x="76" y="76" width="20" height="18" rx="3" />
        <line x1="96" y1="76" x2="104" y2="76" strokeDasharray="3 3" />
        <rect x="104" y="60" width="20" height="16" rx="3" />
        <line x1="124" y1="60" x2="132" y2="60" strokeDasharray="3 3" />
        <rect x="132" y="60" width="20" height="24" rx="3" />
        <line x1="152" y1="84" x2="160" y2="84" strokeDasharray="3 3" />
        {/* end total, toned down for the static canvas composition */}
        <rect x="160" y="104" width="28" height="56" rx="3" />
        {/* running-total dots */}
        <circle cx="30" cy="120" r="2.5" />
        <circle cx="58" cy="94" r="2.5" />
        <circle cx="86" cy="76" r="2.5" />
        <circle cx="114" cy="60" r="2.5" />
        <circle cx="142" cy="84" r="2.5" />
        <circle cx="174" cy="104" r="2.5" />
      </Vignette>

      {/* Box-and-whisker plot */}
      <Vignette id="boxWhisker" height={132}>
        <rect x="34" y="58" width="20" height="34" {...ACCENT} />
        <line x1="20.5" y1="16" x2="20.5" y2="118.5" />
        <line x1="16.5" y1="24.5" x2="20.5" y2="24.5" />
        <line x1="16.5" y1="48.5" x2="20.5" y2="48.5" />
        <line x1="16.5" y1="72.5" x2="20.5" y2="72.5" />
        <line x1="16.5" y1="96.5" x2="20.5" y2="96.5" />
        <line x1="20.5" y1="118.5" x2="210" y2="118.5" />
        <line x1="44" y1="40" x2="44" y2="104" />
        <line x1="38" y1="40" x2="50" y2="40" />
        <line x1="38" y1="104" x2="50" y2="104" />
        <rect x="34" y="58" width="20" height="34" />
        <line x1="34" y1="74" x2="54" y2="74" />
        <line x1="84" y1="32" x2="84" y2="96" />
        <line x1="78" y1="32" x2="90" y2="32" />
        <line x1="78" y1="96" x2="90" y2="96" />
        <rect x="74" y="50" width="20" height="30" />
        <line x1="74" y1="62" x2="94" y2="62" />
        <circle cx="124" cy="22" r="2.5" />
        <line x1="124" y1="34" x2="124" y2="90" />
        <line x1="118" y1="34" x2="130" y2="34" />
        <line x1="118" y1="90" x2="130" y2="90" />
        <rect x="114" y="44" width="20" height="30" />
        <line x1="114" y1="56" x2="134" y2="56" />
        <line x1="164" y1="36" x2="164" y2="100" />
        <line x1="158" y1="36" x2="170" y2="36" />
        <line x1="158" y1="100" x2="170" y2="100" />
        <rect x="154" y="52" width="20" height="32" />
        <line x1="154" y1="66" x2="174" y2="66" />
      </Vignette>
    </div>
  );
}
