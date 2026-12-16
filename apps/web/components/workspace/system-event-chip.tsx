"use client";

/**
 * Wave 1 (Club U1.3) — quiet inline log row for chat-thread system events.
 *
 * Renders alongside human + assistant message bubbles in the Moe
 * thread, but visually distinct: smaller, neutral paper-cream
 * background, icon-led, no chat-bubble shape. The intent is that
 * deltas to workspace state ("Renamed workspace to X", "Switched
 * model to Smart", "Ran skill: research", "Opened doc: pricing.docx")
 * should ride inline with the conversation rather than fire a toast
 * or live in some separate activity panel — that way the analyst
 * sees cause + effect ("I asked Moe to rename → here's the rename
 * receipt") in one continuous scroll.
 *
 * Inspired by Chartr.ai's auto-rename log row that appears in-thread
 * when a new prompt triggers a board rename.
 *
 * # Scope (UI-only)
 *
 * Wave 1 ships the component as a drop-in primitive — it is NOT yet
 * mounted in MoePrompt's message renderer. Wave 2 will wire it into
 * the workspace-rename flow + the skill-run lifecycle events; the
 * shape is locked here so the wiring sprint doesn't need to bikeshed
 * the visual contract.
 *
 * # Visual contract
 *
 * One row, three slots:
 *   - icon (lucide-react, size 12, color matches text)
 *   - label (event description — caller-formatted)
 *   - timestamp (optional — italic, separated by middle-dot)
 *
 * Background paper-cream/40 + paper-parchment border keeps it quiet
 * against the chat thread's white surface; smaller text size +
 * lighter ink moves it visually behind the message bubbles so the
 * analyst's primary focus stays on the conversation itself.
 */

import type { JSX } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@simplesurface/ui";

interface SystemEventChipProps {
  icon: LucideIcon;
  label: string;
  timestamp?: string;
  className?: string;
}

export function SystemEventChip({
  icon: Icon,
  label,
  timestamp,
  className,
}: SystemEventChipProps): JSX.Element {
  return (
    <div
      role="status"
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md border border-paper-parchment bg-paper-cream/40 px-2.5 py-1 text-[11px] text-ink-medium",
        className
      )}
    >
      <Icon size={12} />
      <span>{label}</span>
      {timestamp && (
        <>
          <span className="font-italic" aria-hidden="true">
            ·
          </span>
          <time className="font-italic italic">{timestamp}</time>
        </>
      )}
    </div>
  );
}
