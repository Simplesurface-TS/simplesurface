// Sprint 32 (rebrand) — Simplesurface apple-touch-icon.
//
// iOS / iPadOS picks up `apple-icon.tsx` via Next.js App Router
// metadata files. We render at 180×180 (Apple's recommended
// home-screen size) on a paper-cream background — the same
// background tone the in-app shell uses, so the home-screen
// icon visually matches what the user sees on first paint.
//
// The mark is centered with generous padding so it reads as
// "icon" rather than "edge-to-edge logo". Apple's icon mask
// (squircle on iOS 18+) would clip a flush mark at the corners.
//
// Returned as PNG via Next's <ImageResponse>; no Sharp/canvas
// dependency at runtime. The mark geometry exactly mirrors
// app/icon.svg so the system favicon and home-screen icon
// read as the same glyph.

import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        background: "#fff8f0", // paper-white
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {/* Inline SVG: ImageResponse rasterizes SVG via Resvg, so
            the mark is geometrically identical to the favicon
            and the in-app component. Stroke widths scale with
            the 4x viewBox so the rendered raster has visually
            correct stroke at 180px. */}
      <svg
        width="120"
        height="120"
        viewBox="0 0 32 32"
        fill="none"
        stroke="#1a1a1a"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <circle cx="16" cy="16" r="10" />
        <line x1="24" y1="4" x2="8" y2="28" />
        <circle cx="21" cy="14" r="1.3" fill="#1a1a1a" stroke="none" />
      </svg>
    </div>,
    { ...size }
  );
}
