/**
 * The pictures a link preview shows (1200 × 630, drawn by next/og): a deck's first page letterboxed on the house cream,
 * or a clean title card. Used by a share link's preview (app/r/[token]/preview-image) and a Library publication's
 * (app/(marketing)/library/[slug]/preview-image). Moved here unchanged from the share route.
 */

export const PREVIEW_SIZE = { width: 1200, height: 630 } as const;
/** The deck's page on the card: 16:9, centred, with the card's cream around it. */
const PAGE = { width: 1056, height: 594 } as const;

function Mark({ size }: { size: number }) {
  return (
    <svg
      width={size}
      height={size}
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
  );
}

export function TitleCard({ title, kind }: { title: string; kind: string | null }) {
  const fontSize = title.length > 90 ? 52 : title.length > 50 ? 64 : 80;
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        background: "#f5edde",
        padding: "72px 88px",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        fontFamily: "ui-sans-serif, system-ui, sans-serif",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
        <Mark size={56} />
        <div style={{ display: "flex", fontSize: 34, letterSpacing: "-0.02em" }}>
          <span style={{ color: "#1a1a1a" }}>simple</span>
          <span style={{ color: "#6b6b6b" }}>surface</span>
        </div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
        {kind && <div style={{ display: "flex", fontSize: 28, color: "#6b6b6b" }}>{kind}</div>}
        <div
          style={{
            display: "flex",
            fontSize,
            lineHeight: 1.1,
            letterSpacing: "-0.02em",
            color: "#1a1a1a",
            maxHeight: fontSize * 1.1 * 3,
            overflow: "hidden",
          }}
        >
          {title}
        </div>
      </div>
    </div>
  );
}

export function DeckCard({ src }: { src: string }) {
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        background: "#f5edde",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- next/og draws plain <img>, not next/image */}
      <img
        src={src}
        width={PAGE.width}
        height={PAGE.height}
        alt=""
        style={{ border: "1px solid #e5dccb", boxShadow: "0 8px 24px rgba(26,26,26,0.12)" }}
      />
    </div>
  );
}
