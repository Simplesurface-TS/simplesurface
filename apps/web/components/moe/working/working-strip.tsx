"use client";

/**
 * The working strip (LEAD-CONTRACT §8.1): one quiet block above the answer slot. While Moe works it is ONE live line
 * (the stage: what Moe is doing, in plain words; the chat voice's "so far" line may take two) and one muted counter
 * (`12 sources · 3 pages read · about 2 min left`). The time is there only when the analyst's recent turns give one; it
 * never counts up, and past the usual time the line says "Taking longer than usual · <stage>" (F1 rule). When the answer
 * arrives it folds into one muted done line (`Worked 37s · 10 searches, 4 pages · 13¢`), keeping its height so the
 * answer does not jump. Clicking either opens the steps: chronological facts, one muted line each.
 *
 * Nothing here is part of the answer: Copy, Add to simpledoc and Put on canvas read the answer's segments, never this.
 */

import { useEffect, useId, useState } from "react";
import {
  Calculator,
  ChevronRight,
  FileText,
  Image as ImageIcon,
  LayoutGrid,
  ListChecks,
  Repeat,
  Search,
  StickyNote,
  File as FileIcon,
  type LucideIcon,
} from "lucide-react";
import type { MoeStepKind } from "@/lib/chat-shapes";
import { counterLine, doneLine, listSteps, liveIsSofar, liveLine, type WorkState } from "./state";

const ICON: Record<MoeStepKind, LucideIcon> = {
  round: Repeat,
  search: Search,
  read: FileText,
  calc: Calculator,
  check: ListChecks,
  image: ImageIcon,
  file: FileIcon,
  canvas: LayoutGrid,
  note: StickyNote,
};

/**
 * Ticks while the run is live and has a time left to show (every 5 s: the words change by the minute), so the time
 * left goes down and the line can say when the turn is past its usual time. Without an estimate nothing ticks: there
 * is no time on the strip.
 */
const TICK_MS = 5_000;
function useNow(ticking: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(id);
  }, [ticking]);
  return now;
}

export function WorkingStrip({ work, ack }: { work: WorkState; ack?: string }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const live = !work.folded;
  const now = useNow(live && !!work.estimate);
  const done = live ? "" : doneLine(work);
  // A turn that never started has no duration. Don't leave an empty "Worked" strip above the error.
  if (!live && !done) return null;
  const steps = listSteps(work);
  const line = live ? liveLine(work, ack, now) : "";
  const counter = live ? counterLine(work, now) : "";
  // A finished turn with nothing to list (one that ran no search) opens nothing: it never says "No steps yet."
  const expandable = live || steps.length > 0;

  return (
    <div
      data-testid="moe-working-strip"
      data-state={live ? "live" : "done"}
      className="mb-1.5 min-w-0 text-ink-medium"
    >
      <button
        type="button"
        data-testid="moe-working-toggle"
        aria-expanded={expandable && open}
        aria-controls={listId}
        onClick={() => expandable && setOpen((v) => !v)}
        className={`group/strip flex w-full min-w-0 items-start gap-1 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30 ${
          !live && work.heldHeight ? "min-h-[34px]" : ""
        }`}
      >
        {expandable ? (
          <ChevronRight
            size={11}
            aria-hidden
            className={`mt-[4px] flex-shrink-0 text-ink-light transition-transform duration-150 motion-reduce:transition-none ${
              open ? "rotate-90" : ""
            }`}
          />
        ) : (
          <span aria-hidden className="w-[11px] flex-shrink-0" />
        )}
        {live ? (
          <span className="grid min-w-0">
            {line ? (
              <span
                data-testid="moe-working-line"
                role="status"
                aria-live="polite"
                className={`${
                  liveIsSofar(work, ack) ? "line-clamp-2" : "truncate"
                } text-[12.5px] leading-[18px] text-ink-medium`}
              >
                {line}
              </span>
            ) : null}
            {counter ? (
              <span
                data-testid="moe-working-counter"
                className="text-[11px] leading-[16px] tabular-nums text-ink-light"
              >
                {counter}
              </span>
            ) : null}
          </span>
        ) : (
          <span
            data-testid="moe-working-done"
            className="min-w-0 text-[11.5px] leading-[18px] tabular-nums text-ink-light group-hover/strip:text-ink-medium"
          >
            {done}
          </span>
        )}
      </button>
      {expandable && open ? (
        <ol
          id={listId}
          data-testid="moe-working-steps"
          aria-label="Steps"
          className="mt-1 ml-[15px] grid gap-0.5 border-l border-paper-parchment pl-2.5"
        >
          {steps.length === 0 ? (
            <li className="text-[11.5px] leading-[17px] text-ink-light">No steps yet.</li>
          ) : (
            steps.map((s, i) => {
              const Icon = ICON[s.kind];
              return (
                <li
                  key={`${i}-${s.text}`}
                  data-testid="moe-working-step"
                  className="flex min-w-0 items-start gap-1.5 text-[11.5px] leading-[17px] text-ink-light"
                >
                  <Icon size={10} aria-hidden className="mt-[3.5px] flex-shrink-0" />
                  <span className="min-w-0 break-words">{s.text}</span>
                </li>
              );
            })
          )}
        </ol>
      ) : null}
    </div>
  );
}
