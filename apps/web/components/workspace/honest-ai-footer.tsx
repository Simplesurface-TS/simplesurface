/**
 * Wave 1 (U1.2) — HonestAIFooter.
 *
 * Quiet caption sitting under any AI input ("AI can make mistakes.
 * Check important information.").
 *
 * # Why an inline caption (not a banner)
 *
 * Inspired by Chartr.ai's persistent in-context honesty caption: the
 * disclaimer stays present without occupying chrome real estate. A
 * dismissible banner gets dismissed once and forgotten; this caption
 * is small enough to ignore but always visible at the moment of AI
 * interaction — which is the moment the user needs the reminder.
 *
 * # Scope
 *
 * UI-only, drop-in. Mounted under the Moe composer (`moe-prompt.tsx`,
 * directly beneath the input card) by the trust-spine / Moe-UX-audit PR —
 * the AI-fallibility reminder now renders at the moment of AI interaction,
 * where the analyst needs it. Kept a standalone component so other AI input
 * surfaces can drop it in the same way.
 *
 * # Accessibility
 *
 * `role="note"` flags this as a contextual aside (not a heading or
 * landmark). `aria-live="polite"` ensures that if the surface re-renders
 * and a screen reader picks up the text, it doesn't interrupt the user
 * mid-action — the caption is supportive, not urgent.
 *
 * # Theming
 *
 * Uses the `ink-light` semantic token for muted text colour. The token
 * is defined in `packages/ui/src/broadsheet.css` and adapts via CSS
 * variables in dark mode — no extra classes required at the component
 * boundary.
 */

import type { JSX } from "react";
import { cn } from "@simplesurface/ui";

export interface HonestAIFooterProps {
  /**
   * Optional surface-specific overrides. Merged with the default class
   * list via `cn` so consumers can tweak spacing or alignment without
   * fighting the defaults.
   */
  className?: string;
}

export function HonestAIFooter({ className }: HonestAIFooterProps): JSX.Element {
  return (
    <p
      role="note"
      aria-live="polite"
      className={cn("text-[11px] text-ink-light text-center mt-1 px-2", className)}
    >
      AI can make mistakes. Check important information.
    </p>
  );
}
