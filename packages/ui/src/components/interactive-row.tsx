"use client";

import { forwardRef, type KeyboardEvent, type HTMLAttributes, type Ref } from "react";
import { cn } from "../lib/utils";

/**
 * InteractiveRow — an accessible replacement for `<div onClick>`.
 *
 * Use this anywhere you'd otherwise put a click handler on a non-interactive
 * element (menu row, list row, card body, etc.). It renders as a `<div>` but:
 *  - exposes `role="button"` (or a caller-supplied role like "menuitem")
 *  - is reachable via Tab (`tabIndex=0` by default)
 *  - fires `onClick` on Enter and Space
 *  - can be disabled via `aria-disabled` / `disabled`
 *
 * This unblocks `jsx-a11y/no-static-element-interactions` and
 * `jsx-a11y/click-events-have-key-events` everywhere we previously used
 * raw clickable divs. Consolidating here means future a11y fixes (focus
 * ring, reduced-motion, etc.) land in one place.
 */
export interface InteractiveRowProps extends HTMLAttributes<HTMLDivElement> {
  /** ARIA role for this row. Default `"button"`. Use `"menuitem"`, `"option"`, etc. as needed. */
  role?: "button" | "menuitem" | "menuitemcheckbox" | "menuitemradio" | "option" | "tab" | "row";
  /** Tab order. Default 0. Pass -1 for rows inside roving-tabindex menus. */
  tabIndex?: number;
  /** Disable interaction (skips click, greys keyboard activation). */
  disabled?: boolean;
}

function InteractiveRowImpl(
  {
    role = "button",
    tabIndex = 0,
    disabled,
    onClick,
    onKeyDown,
    className,
    ...rest
  }: InteractiveRowProps,
  ref: Ref<HTMLDivElement>
) {
  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(e);
    if (disabled || e.defaultPrevented) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      // Synthesize a click — this keeps the onClick callback as the single source of behaviour.
      onClick?.(e as unknown as React.MouseEvent<HTMLDivElement>);
    }
  };

  return (
    <div
      ref={ref}
      role={role}
      tabIndex={disabled ? -1 : tabIndex}
      aria-disabled={disabled || undefined}
      onClick={disabled ? undefined : onClick}
      onKeyDown={handleKeyDown}
      className={cn(disabled && "pointer-events-none opacity-60", className)}
      {...rest}
    />
  );
}

export const InteractiveRow = forwardRef<HTMLDivElement, InteractiveRowProps>(InteractiveRowImpl);
InteractiveRow.displayName = "InteractiveRow";
