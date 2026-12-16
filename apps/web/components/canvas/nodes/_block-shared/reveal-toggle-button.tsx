"use client";

/**
 * RevealToggleButton — the keyboard/screen-reader-accessible equivalent of
 * the "double-click the title bar to reveal" mouse shortcut (see
 * table-block-node / note-block-node's `handleToggleReveal`, and
 * AIProvenanceShell's `onTitleBarDoubleClick`).
 *
 * A double-click gesture has no natural keyboard equivalent, and the title
 * bar it lives on already contains a real interactive child (the rename
 * button, or the "Find in chat" button) — wrapping the whole row in its own
 * button role would both create a click-vs-dblclick handler conflict
 * (a genuine double-click fires click, click, THEN dblclick — synthesizing
 * the same toggle from both would flicker the state) and nested-interactive
 * ambiguity for assistive tech. A small, separate, real `<button>` avoids
 * both: it's natively focusable and Enter/Space-activatable with zero
 * extra wiring, and it never competes with the row's own click handlers.
 */
export interface RevealToggleButtonProps {
  revealed: boolean;
  onToggle: () => void;
}

export function RevealToggleButton({ revealed, onToggle }: RevealToggleButtonProps) {
  const label = revealed ? "Collapse to fixed size" : "Reveal all content";
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={label}
      title={label}
      data-testid="reveal-toggle-button"
      className="nodrag nopan"
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: 20,
        height: 20,
        border: "none",
        background: "transparent",
        borderRadius: 3,
        color: "var(--color-ink-light)",
        cursor: "pointer",
        flexShrink: 0,
        padding: 0,
      }}
    >
      {/* Inline SVG (not a lucide-react import) — a plain expand/collapse
          chevron-corners glyph; keeps this shared primitive dependency-free
          for callers (ai-provenance-shell.tsx) that don't otherwise use
          lucide-react. */}
      {revealed ? (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M4 14v6h6M20 10V4h-6M4 20l7-7M14 4l6 6"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      ) : (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M9 4H4v5M15 4h5v5M4 15v5h5M20 15v5h-5"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}
    </button>
  );
}
