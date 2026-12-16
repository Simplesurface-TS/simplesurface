// Sprint 32 (rebrand) — default OpenGraph image for Simplesurface.
//
// Renders a 1200×630 social card whenever a page is shared on
// LinkedIn / Slack / X / etc. Composition: the brand mark in
// the upper-right (matching the source `ss namelogo.png`
// arrangement, with the mark slightly elevated above the
// wordmark baseline as if the slash is a flag), the lockup
// "simplesurface" wordmark large on the left, and the tagline
// "Built for humans, with LLMs-in-the-loop" beneath.
//
// Background: paper-cream (#f5edde) — the canvas background.
// Text: ink-dark for "simple", ink-medium for "surface" — the
// canonical two-tone. Tagline in ink-medium so it reads as
// secondary copy.
//
// No external font is fetched — `next/og` uses its bundled
// system sans which renders consistently across Cloud Run +
// local dev. (A custom Inter weight could be loaded via
// fetch() if Joshua wants a closer match to in-app, but
// system sans is faster and closer to the source PNG's
// grotesque face than the Geist display we use in-app —
// the marketing voice is supposed to be calmer than the
// product UI.)

import { ImageResponse } from "next/og";

export const runtime = "edge";
export const alt =
  "Simplesurface · Collaborative AI workspace for Market Researchers and Consultants";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpenGraphImage() {
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        background: "#f5edde", // paper-cream
        padding: "80px 96px",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        fontFamily: "ui-sans-serif, system-ui, sans-serif",
      }}
    >
      {/* Top row: mark in upper-right, intentional negative
            space on the left — the analyst's eye lands first on
            the empty surface (matches the brand idea: a clean
            workspace where the work goes). */}
      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <svg
          width="148"
          height="148"
          viewBox="0 0 32 32"
          fill="none"
          stroke="#1a1a1a"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="16" cy="16" r="10" />
          <line x1="24" y1="4" x2="8" y2="28" />
          <circle cx="21" cy="14" r="1.1" fill="#1a1a1a" stroke="none" />
        </svg>
      </div>

      {/* Bottom block: wordmark + tagline. Left-aligned so
            the social-feed crop on mobile (which centers the
            image and trims the right edge) keeps the wordmark
            on screen. */}
      <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
        <div
          style={{
            fontSize: 132,
            fontWeight: 400,
            letterSpacing: "-0.02em",
            lineHeight: 1,
            display: "flex",
          }}
        >
          <span style={{ color: "#1a1a1a" }}>simple</span>
          <span style={{ color: "#6b6b6b" }}>surface</span>
        </div>
        <div
          style={{
            fontSize: 36,
            color: "#3d3d3d",
            fontWeight: 400,
            letterSpacing: "-0.005em",
          }}
        >
          Built for humans, with LLMs-in-the-loop.
        </div>
      </div>
    </div>,
    { ...size }
  );
}
