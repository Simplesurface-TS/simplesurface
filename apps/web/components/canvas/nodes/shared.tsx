"use client";

import { Lock } from "lucide-react";
import type { BlockTag } from "@simplesurface/shared";

const TAG_COLORS: Record<string, string> = {
  draft: "var(--color-ink-light)",
  verified: "var(--color-semantic-success)",
  "needs-review": "var(--color-semantic-warning)",
  "client-ready": "var(--color-semantic-info)",
  stale: "var(--color-semantic-error)",
};

export function TagPills({ tags }: { tags: BlockTag[] }) {
  if (tags.length === 0) return null;
  return (
    <div style={{ display: "flex", gap: 4, marginBottom: 8, flexWrap: "wrap" }}>
      {tags.map((tag) => (
        <span
          key={tag}
          style={{
            height: 20,
            padding: "2px 8px",
            borderRadius: 9999,
            fontSize: 11,
            fontFamily: '"Inter", sans-serif',
            fontWeight: 500,
            color: "var(--color-block-bg-alt)",
            background: TAG_COLORS[tag] || "var(--color-ink-light)",
            display: "inline-flex",
            alignItems: "center",
          }}
        >
          {tag}
        </span>
      ))}
    </div>
  );
}

export function LockIndicator() {
  // Previously an emoji (🔒). Switched to a Lucide icon so it scales
  // with the design-system icon tokens, inherits theme color in dark
  // mode, and announces correctly to screen readers.
  return (
    <div
      role="img"
      aria-label="Locked"
      style={{
        position: "absolute",
        top: 4,
        right: 6,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        color: "var(--color-ink-light)",
      }}
    >
      <Lock size={12} />
    </div>
  );
}
