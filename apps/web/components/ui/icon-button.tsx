"use client";

import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { cn } from "@simplesurface/ui";
import { ICON_SIZE, type IconSize } from "@/lib/tokens";

/**
 * Unified primitive for icon-only buttons across Blitz.
 *
 * Solves the drift that the audit surfaced: ad-hoc buttons across
 * the sidebar, Moe panel, block frames, and palette each painting
 * their own hover/focus/disabled classes, with different icon
 * sizes. Route every icon-only button through this component and
 * the styling is one source of truth.
 *
 * Variants:
 *   - "default" — quiet button; paper-sand hover. For dense toolbars
 *     where we want minimal visual noise at rest.
 *   - "muted" — stronger resting ink tint; used for less-frequent
 *     actions that should still read as interactive.
 *   - "danger" — red-tinted hover for delete/remove actions.
 *   - "accent" — amber tint at rest; used for Moe-related actions
 *     that deserve emphasis.
 *
 * Sizes map to the ICON_SIZE token (sm=12, md=14, lg=16, xl=20).
 * The button's width/height auto-derives from the icon size: sm=24,
 * md=28, lg=32, xl=36 — all thumb-friendly and consistent.
 *
 * A11y: `aria-label` is required. If you don't pass one, TypeScript
 * won't complain (HTML prop) but the lint rule should.
 */

type Variant = "default" | "muted" | "danger" | "accent";

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Required for screen readers; also used as the tooltip title. */
  "aria-label": string;
  /** Icon element (usually a Lucide component). */
  children: ReactNode;
  /** Icon + hitbox size. Default: md. */
  size?: IconSize;
  /** Visual weight / semantic tint. Default: default. */
  variant?: Variant;
  /** When true, render a subtle tooltip beside the button on hover. */
  showTooltip?: boolean;
  /** Optional tooltip text override (defaults to `aria-label`). */
  tooltip?: string;
}

const SIZE_TO_HITBOX: Record<IconSize, string> = {
  sm: "w-6 h-6",
  md: "w-7 h-7",
  lg: "w-8 h-8",
  xl: "w-9 h-9",
};

const VARIANT_CLASSES: Record<Variant, string> = {
  default:
    "text-ink-medium hover:text-ink-dark hover:bg-paper-sand focus-visible:ring-accent-amber",
  muted: "text-ink-light hover:text-ink-dark hover:bg-paper-sand focus-visible:ring-accent-amber",
  danger: "text-semantic-error hover:bg-delete-hover focus-visible:ring-semantic-error",
  accent:
    "text-accent-amber-dark hover:text-accent-amber-dark hover:bg-paper-sand focus-visible:ring-accent-amber",
};

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  {
    "aria-label": ariaLabel,
    children,
    size = "md",
    variant = "default",
    className,
    showTooltip = false,
    tooltip,
    ...rest
  },
  ref
) {
  const label = tooltip ?? ariaLabel;
  return (
    <button
      ref={ref}
      type="button"
      aria-label={ariaLabel}
      title={label}
      className={cn(
        "group relative flex items-center justify-center rounded-md cursor-pointer",
        "transition-all duration-[120ms]",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:ring-offset-paper-white",
        "disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-inherit",
        SIZE_TO_HITBOX[size],
        VARIANT_CLASSES[variant],
        className
      )}
      {...rest}
    >
      {children}
      {showTooltip && (
        <span className="absolute left-[calc(100%+6px)] top-1/2 -translate-y-1/2 bg-ink-black text-paper-white text-[11px] px-2 py-0.5 rounded-md whitespace-nowrap opacity-0 pointer-events-none group-hover:opacity-100 transition-opacity duration-[120ms] shadow-elevation-1 z-50">
          {label}
        </span>
      )}
    </button>
  );
});

/** Convenience helper — resolves size token → number for passing to Lucide. */
export function iconPx(size: IconSize = "md"): number {
  return ICON_SIZE[size];
}
