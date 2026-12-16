"use client";

/**
 * Sprint 38A — shared `<BlockCard>` wrapper.
 *
 * The standard cross-block frame: 1px parchment border, 4px radius
 * (`--radius-md`), `--color-block-bg`, NO shadow. Brief reference:
 * `sprint-38-block-redesign-brief.md` "Border + radius" section.
 *
 * Intent:
 *   - One source of truth for the resting frame so 38B can opt blocks
 *     in without each block re-deriving `border / borderRadius / bg`.
 *   - Drops the `shadow-elevation-1` that the image block currently
 *     wears — none of the other blocks float, the shadow disambiguated
 *     image-as-artifact from text/table/note-as-content-surface.
 *     38B aligns image to the rest via this wrapper.
 *   - `selected` prop applies the 38A `block-selected` utility class
 *     for the cross-block 2px-amber outline at -1px offset (no layout
 *     shift). Block components keep ownership of their own selected
 *     state because that's wired via React Flow's NodeProps.
 *
 * 38A is pure-additive — no block consumes this yet. 38B opts in.
 */

import { forwardRef, type CSSProperties, type HTMLAttributes, type ReactNode } from "react";

export interface BlockCardProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  children: ReactNode;
  /** Apply the `block-selected` utility (cross-block 2px amber outline). */
  selected?: boolean;
  /** Render with a 1px dashed border instead of solid — matches the locked-block visual. */
  locked?: boolean;
  /** Horizontal width in pixels. Inlined as a style; React Flow nodes drive this from data. */
  width?: number | string;
  /** Inline height override. Most blocks let content drive height; pass for fixed-height cards. */
  height?: number | string;
  /** Optional inline-style pass-through for one-off overrides. Merged with the standard frame. */
  style?: CSSProperties;
  /** Optional className extension. Merged after `block-card` so consumers can add layout helpers. */
  className?: string;
}

export const BlockCard = forwardRef<HTMLDivElement, BlockCardProps>(function BlockCard(
  { children, selected = false, locked = false, width, height, style, className, ...rest },
  ref
) {
  const borderStyle = locked ? "dashed" : "solid";

  const combinedClassName = ["block-card", selected ? "block-selected" : "", className ?? ""]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      ref={ref}
      data-testid="block-card"
      data-locked={locked || undefined}
      data-selected={selected || undefined}
      className={combinedClassName}
      style={{
        // The standard frame. Border colour is parchment regardless of
        // selected state — the `block-selected` utility paints the
        // amber outline OVER the border so layout doesn't shift.
        background: "var(--color-block-bg)",
        border: `1px ${borderStyle} var(--color-block-border)`,
        borderRadius: "var(--radius-md)",
        // Explicitly NO box-shadow — this is the spec break from the
        // image block's current `shadow-elevation-1`. Comment is here
        // so a future "let's add depth" PR thinks twice.
        boxShadow: "none",
        ...(width !== undefined ? { width } : {}),
        ...(height !== undefined ? { height } : {}),
        ...style,
      }}
      {...rest}
    >
      {children}
    </div>
  );
});
