// Sprint 32 (rebrand) — Simplesurface Twitter card image.
//
// X (Twitter) summary-large-image cards are 1200×600 (vs OG's
// 1200×630). The composition is the same as the OG image but
// with vertical padding tightened to the smaller canvas. We
// keep the file separate (rather than re-exporting OG) so X
// previews never mis-crop a 1200×630 image.

import { ImageResponse } from "next/og";

export const runtime = "edge";
export const alt =
  "Simplesurface · Collaborative AI workspace for Market Researchers and Consultants";
export const size = { width: 1200, height: 600 };
export const contentType = "image/png";

export default function TwitterImage() {
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        background: "#f5edde", // paper-cream
        padding: "64px 96px",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        fontFamily: "ui-sans-serif, system-ui, sans-serif",
      }}
    >
      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <svg
          width="140"
          height="140"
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

      <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
        <div
          style={{
            fontSize: 124,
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
            fontSize: 34,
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
