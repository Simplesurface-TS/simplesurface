"use client";

import { X } from "lucide-react";
import { IconButton, iconPx } from "./icon-button";
import type { ButtonHTMLAttributes } from "react";

/**
 * Standardized close button (×). Always the same size, same hover,
 * same a11y label. Replaces the drift the audit flagged:
 * Moe panel close was size=12, Topbar pencil was size=11, delete
 * was size=13 — every close looked a bit different.
 *
 * Use everywhere a dialog/panel/chip offers dismissal. If the site
 * needs a specialized label (e.g. "Dismiss notification") pass it
 * via `label`. Defaults to "Close".
 */
interface CloseButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label"> {
  label?: string;
}

export function CloseButton({ label = "Close", ...rest }: CloseButtonProps) {
  return (
    <IconButton aria-label={label} size="sm" variant="muted" {...rest}>
      <X size={iconPx("sm")} />
    </IconButton>
  );
}
