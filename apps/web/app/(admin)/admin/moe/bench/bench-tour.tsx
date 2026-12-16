"use client";

/**
 * The bench's help on screen: the "what you can do here" line at the top of every tab and panel, and the short guided
 * tour ("How to use the bench" in the header). The tour is a small card, not a modal: it never blocks the page or
 * takes focus by itself, so the admin can follow a step ("Show me") while it stays open. It opens by itself once, on
 * the first visit (bench-help.ts tourSeen); Done or Close remembers that.
 */

import { useState } from "react";

import { HERE_COPY, TOUR_COPY, TOUR_STEPS, type HereId, type TourStep } from "./bench-help";
import { Icon, btnClass } from "./bench-ui";

/** One muted line: what you can do on this screen. */
export function HereLine({ id, className = "" }: { id: HereId; className?: string }) {
  return (
    <p
      data-testid={`here-${id}`}
      className={`m-0 text-xs leading-[18px] text-[var(--bench-ink-3)] ${className}`}
    >
      {HERE_COPY[id]}
    </p>
  );
}

export function BenchTour({
  onShow,
  onClose,
}: {
  /** "Show me": switch the bench to the step's mode and tab. */
  onShow: (show: NonNullable<TourStep["show"]>) => void;
  /** Done or Close: the caller remembers the tour was seen. */
  onClose: () => void;
}) {
  const [i, setI] = useState(0);
  const step = TOUR_STEPS[i]!;
  const last = i === TOUR_STEPS.length - 1;
  return (
    <section
      aria-label={TOUR_COPY.title}
      data-testid="bench-tour"
      className="fixed bottom-6 right-6 z-40 box-border flex w-[360px] max-w-[calc(100vw-2rem)] flex-col gap-2 rounded-xl border border-[var(--bench-line)] bg-white p-4 text-[13px] leading-5 text-[var(--bench-ink)] shadow-[0_16px_40px_rgba(20,26,35,0.18)]"
    >
      <div className="flex items-center gap-2">
        <span className="text-xs font-semibold uppercase tracking-[0.05em] text-[var(--bench-ink-3)]">
          {TOUR_COPY.title}
        </span>
        <span className="flex-1" />
        <span data-testid="tour-step" className="text-xs text-[var(--bench-ink-3)]">
          {TOUR_COPY.step(i, TOUR_STEPS.length)}
        </span>
        <button
          type="button"
          aria-label={TOUR_COPY.close}
          onClick={onClose}
          className="inline-flex h-[26px] w-[26px] flex-none items-center justify-center rounded-md border border-[var(--bench-tile-line)] bg-white text-[var(--bench-ink-2)] hover:bg-[var(--bench-ground)]"
        >
          <Icon name="x" size={12} />
        </button>
      </div>
      <h2 data-testid="tour-title" className="m-0 text-[15px] font-semibold leading-6">
        {step.title}
      </h2>
      <p className="m-0 text-[var(--bench-ink-2)]">{step.body}</p>
      <div className="flex items-center gap-2">
        {step.show ? (
          <button
            type="button"
            data-testid="tour-show"
            onClick={() => onShow(step.show!)}
            className={btnClass("secondary", true)}
          >
            {TOUR_COPY.showMe}
          </button>
        ) : null}
        <span className="flex-1" />
        <button
          type="button"
          disabled={i === 0}
          onClick={() => setI((n) => Math.max(0, n - 1))}
          className={btnClass("secondary", true)}
        >
          {TOUR_COPY.back}
        </button>
        <button
          type="button"
          onClick={() => (last ? onClose() : setI((n) => n + 1))}
          className={btnClass("primary", true)}
        >
          {last ? TOUR_COPY.done : TOUR_COPY.next}
        </button>
      </div>
    </section>
  );
}
