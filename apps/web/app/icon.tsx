// Wave 3.0 — Simplesurface favicon.
//
// Background
//   Pre-3.0 this slot was a static `app/icon.svg` that Next.js App
//   Router referenced via the auto-emitted `<link rel="icon">` meta
//   tag. In prod the meta tag pointed to `/icon`, but the static SVG
//   wasn't actually served at that path — `GET /icon` returned 404
//   and browsers fell back to the default page icon (the empty-doc
//   glyph). The dynamic-route variants (`apple-icon.tsx`,
//   `opengraph-image.tsx`, `twitter-image.tsx`) all returned 200; the
//   static-file metadata route was the lone broken one.
//
//   Wave 3.0 replaces the static file with a dynamic `icon.tsx` using
//   the same `ImageResponse` pattern apple-icon.tsx already uses. The
//   route now serves a real PNG at `/icon`, the favicon shows up in
//   the browser tab strip, and the geometry is identical to the
//   apple-touch-icon so the system favicon and home-screen icon read
//   as the same glyph.
//
// Sizing
//   32×32 is the canonical favicon size — browsers downscale to 16×16
//   for the tab strip, and the OS icon caches at 32×32 for shortcuts
//   / pinned tabs. The inner SVG is sized 24×24 (centered) so there's
//   padding inside the 32×32 frame; that padding survives the 16×16
//   downscale so the mark doesn't touch the edges of the tiny tab-
//   strip render.
//
// Color
//   Background `#fff8f0` (paper-white) matches apple-icon.tsx and the
//   in-app shell tone. A transparent or pure-white background would
//   read as a black square in dark browser chrome on Windows / macOS
//   dark mode (the mark is dark-stroke); paper-white reads as a soft
//   warm chip on both light and dark chromes.
//
// Mark geometry mirrors apple-icon.tsx exactly:
//   - `viewBox="0 0 32 32"`, stroke `#1a1a1a`, strokeWidth 1.8
//   - circle r=10 at (16, 16)        — the round
//   - line (24, 4) → (8, 28)         — the stroke through it
//   - filled dot r=1.3 at (21, 14)   — the accent
// Same three shapes, same viewBox, just rendered into a smaller
// raster surface (32×32 vs 180×180 for apple-icon).

import { ImageResponse } from "next/og";

export const size = { width: 32, height: 32 };
export const contentType = "image/png";

export default function Icon() {
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        background: "#fff8f0", // paper-white — matches apple-icon.tsx
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {/* Inline SVG — Resvg rasterizes this inside ImageResponse,
            so the rendered favicon is geometrically identical to the
            apple-touch-icon and the in-app SimplesurfaceMark
            component. 24×24 inner size leaves a 4px frame on all
            sides at the 32×32 outer size; that frame survives the
            browser's downscale to 16×16 for the tab strip. */}
      <svg
        width="24"
        height="24"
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
