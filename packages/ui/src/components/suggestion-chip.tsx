"use client";

/**
 * Wave 1 / Club U1.1 — chip primitives inspired by Chartr.ai's
 * post-generation UX.
 *
 *  - SuggestionChip: mint-green pill that surfaces a follow-up action
 *    below an assistant message (e.g. "Want me to chart this out?").
 *  - ToneModifierChip: paper-tone pill with an optional emoji slot,
 *    used for playful reframes (e.g. "✨ Make it better", "🤓 Make it
 *    funny").
 *
 * Both are drop-in primitives. They are NOT mounted in any surface
 * yet — Wave 2 composes them into Moe's chat thread alongside the
 * assistant message renderer. Structure mirrors `button.tsx` exactly
 * (cva + cn + forwardRef) so future variants land in one place.
 */

import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../lib/utils";

const suggestionChipVariants = cva(
  // Shared shape: rounded-full pill, font-body, snappy hover, focus
  // ring matches the rest of the design system (accent-amber/30).
  "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1.5 font-body text-sm font-medium transition-colors duration-fast ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30 disabled:pointer-events-none disabled:opacity-50",
  {
    variants: {
      tone: {
        // Mint-green follow-up suggestion (Chartr.ai-style). Light +
        // dark-mode pairs handled inline so the chip is self-contained.
        suggestion:
          "bg-emerald-500/15 text-emerald-900 hover:bg-emerald-500/25 dark:bg-emerald-400/20 dark:text-emerald-100 dark:hover:bg-emerald-400/30",
        // Paper-tone reframe chip — softer, with a subtle border so it
        // reads as "modifier" rather than "primary action".
        modifier:
          "border border-paper-parchment bg-paper-sand text-ink-dark hover:bg-paper-parchment",
      },
    },
    defaultVariants: {
      tone: "suggestion",
    },
  }
);

export interface SuggestionChipProps
  extends
    React.ButtonHTMLAttributes<HTMLButtonElement>,
    Omit<VariantProps<typeof suggestionChipVariants>, "tone"> {
  label: string;
  /** Optional leading icon — typically a lucide-react glyph. */
  icon?: React.ReactNode;
}

const SuggestionChip = React.forwardRef<HTMLButtonElement, SuggestionChipProps>(
  ({ className, label, icon, type, ...props }, ref) => {
    return (
      <button
        // Default to type="button" so the chip never accidentally
        // submits a parent <form>.
        type={type ?? "button"}
        ref={ref}
        className={cn(suggestionChipVariants({ tone: "suggestion", className }))}
        {...props}
      >
        {icon != null ? (
          <span aria-hidden="true" className="inline-flex items-center">
            {icon}
          </span>
        ) : null}
        <span>{label}</span>
      </button>
    );
  }
);
SuggestionChip.displayName = "SuggestionChip";

export interface ToneModifierChipProps
  extends
    React.ButtonHTMLAttributes<HTMLButtonElement>,
    Omit<VariantProps<typeof suggestionChipVariants>, "tone"> {
  label: string;
  /** Optional leading emoji glyph (e.g. "✨", "🤓"). */
  emoji?: string;
}

const ToneModifierChip = React.forwardRef<HTMLButtonElement, ToneModifierChipProps>(
  ({ className, label, emoji, type, ...props }, ref) => {
    return (
      <button
        type={type ?? "button"}
        ref={ref}
        className={cn(suggestionChipVariants({ tone: "modifier", className }))}
        {...props}
      >
        {emoji ? (
          <span aria-hidden="true" className="inline-flex items-center">
            {emoji}
          </span>
        ) : null}
        <span>{label}</span>
      </button>
    );
  }
);
ToneModifierChip.displayName = "ToneModifierChip";

export { SuggestionChip, ToneModifierChip, suggestionChipVariants };
