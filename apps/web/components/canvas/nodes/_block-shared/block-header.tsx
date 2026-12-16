"use client";

/**
 * Sprint 38A — shared `<BlockHeader>` factor.
 *
 * The cross-block title row that 38B will mount on text, table, chart,
 * and (in extracted form) note. Brief reference:
 * `sprint-38-block-redesign-brief.md` "Block header pattern" section.
 *
 * Layout (left → right):
 *   [eyebrow?] [title | placeholder] [metaSlot?] [collapse chevron?]
 *
 * Behaviour:
 *   - Title row uses `text-block-title` (Inter 15/600). When `title`
 *     is undefined and a `titlePlaceholder` is provided, render the
 *     placeholder in the editorial-aside register (`text-block-aside`,
 *     italic Newsreader). Click the title to enter inline edit.
 *   - Eyebrow renders left-of-title at `text-block-eyebrow`. Pass
 *     `eyebrowColor` to apply a semantic ink (info/success/warning/
 *     error) — default uses `--color-ink-light` which keeps the
 *     register quiet.
 *   - Optional collapse chevron at far right (Lucide ChevronUp/Down,
 *     14px). Click toggles via `onToggleCollapse`.
 *   - Optional metaSlot before the chevron — drop in a row count, a
 *     "last edited" line, a kind badge, etc.
 *
 * 38A is pure-additive — no block consumes this yet. 38B opts in.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronUp, ChevronDown } from "lucide-react";

export type BlockHeaderEyebrowColor = "default" | "info" | "success" | "warning" | "error";

export interface BlockHeaderProps {
  /** Title text. Pass undefined to render the placeholder (or no title row text at all if no placeholder). */
  title?: string;
  /** Called with the next title when inline edit commits (Enter or blur). Omit to make the title read-only. */
  onTitleChange?: (next: string) => void;
  /** Italic-Newsreader empty-state shown when `title` is undefined or empty. */
  titlePlaceholder?: string;
  /** Uppercase 10px label rendered left-of-title. */
  eyebrow?: string;
  /** Semantic ink for the eyebrow. Defaults to `--color-ink-light`. */
  eyebrowColor?: BlockHeaderEyebrowColor;
  /** Whether the parent block is collapsed; drives chevron icon. */
  collapsed?: boolean;
  /** Click handler for the collapse chevron. Omit to hide the chevron. */
  onToggleCollapse?: () => void;
  /** Optional inline element (row count, kind badge, last edited) rendered before the chevron. */
  metaSlot?: ReactNode;
  /**
   * When true, the title cannot be edited inline. Click still bubbles
   * to the parent (e.g. for click-to-edit-then-locked flows handled
   * upstream).
   */
  locked?: boolean;
  /** Optional aria-label override for the title button. */
  titleAriaLabel?: string;
}

const EYEBROW_COLOR_VAR: Record<BlockHeaderEyebrowColor, string> = {
  default: "var(--color-ink-light)",
  info: "var(--color-semantic-info)",
  success: "var(--color-semantic-success)",
  warning: "var(--color-semantic-warning)",
  error: "var(--color-semantic-error)",
};

export function BlockHeader({
  title,
  onTitleChange,
  titlePlaceholder,
  eyebrow,
  eyebrowColor = "default",
  collapsed,
  onToggleCollapse,
  metaSlot,
  locked = false,
  titleAriaLabel,
}: BlockHeaderProps) {
  const [editing, setEditing] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const editable = !locked && typeof onTitleChange === "function";
  const trimmedTitle = (title ?? "").trim();
  const showPlaceholder = trimmedTitle.length === 0 && Boolean(titlePlaceholder);

  useEffect(() => {
    if (editing && inputRef.current) {
      // requestAnimationFrame so the input is in the DOM before we
      // try to focus + select. Mirrors the pattern in note-block-node.
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
  }, [editing]);

  const commitEdit = (next: string) => {
    if (onTitleChange) {
      onTitleChange(next);
    }
    setEditing(false);
  };

  return (
    <div
      data-testid="block-header"
      className="nodrag nopan"
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        minWidth: 0,
      }}
    >
      {eyebrow && (
        <span
          data-testid="block-header-eyebrow"
          data-eyebrow-color={eyebrowColor}
          className="text-block-eyebrow"
          style={{
            color: EYEBROW_COLOR_VAR[eyebrowColor],
            flexShrink: 0,
          }}
        >
          {eyebrow}
        </span>
      )}

      {/* Title region — fills the available space between eyebrow and meta. */}
      {editing && editable ? (
        <input
          ref={inputRef}
          defaultValue={title ?? ""}
          aria-label={titleAriaLabel ?? "Block title"}
          onBlur={(e) => commitEdit(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commitEdit((e.target as HTMLInputElement).value);
            } else if (e.key === "Escape") {
              setEditing(false);
            }
          }}
          className="text-block-title nodrag nopan"
          style={{
            flex: 1,
            minWidth: 0,
            background: "transparent",
            border: "none",
            outline: "2px solid var(--color-accent-amber)",
            outlineOffset: 2,
            borderRadius: 2,
            color: "var(--color-ink-black)",
            padding: 0,
          }}
        />
      ) : (
        <button
          type="button"
          onClick={() => {
            if (editable) setEditing(true);
          }}
          disabled={!editable}
          aria-label={titleAriaLabel ?? "Block title"}
          className={
            // Empty-state placeholder borrows the editorial-aside
            // register so it visually reads as "missing", not "named".
            showPlaceholder ? "text-block-aside nodrag nopan" : "text-block-title nodrag nopan"
          }
          style={{
            flex: 1,
            minWidth: 0,
            textAlign: "left",
            background: "transparent",
            border: "none",
            padding: 0,
            color: showPlaceholder ? "var(--color-ink-light)" : "var(--color-ink-black)",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            cursor: editable ? "text" : "default",
          }}
          title={editable ? "Click to rename" : undefined}
        >
          {trimmedTitle.length > 0 ? title : (titlePlaceholder ?? "")}
        </button>
      )}

      {metaSlot && (
        <div
          data-testid="block-header-meta-slot"
          style={{ flexShrink: 0, display: "flex", alignItems: "center", gap: 6 }}
        >
          {metaSlot}
        </div>
      )}

      {onToggleCollapse && (
        <button
          type="button"
          onClick={onToggleCollapse}
          aria-label={collapsed ? "Expand block" : "Collapse block"}
          aria-expanded={!collapsed}
          data-testid="block-header-collapse"
          className="nodrag nopan"
          style={{
            flexShrink: 0,
            background: "none",
            border: "none",
            cursor: "pointer",
            padding: 0,
            color: "var(--color-ink-medium)",
            display: "flex",
            alignItems: "center",
          }}
        >
          {collapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
        </button>
      )}
    </div>
  );
}
