"use client";

/**
 * The bench's page-wide states (the spec's States board), in the order they win: a route error, tracing off, still
 * being recorded. "No run loaded" belongs to each area and is said there (the map's replay row, the Steps tab, the
 * inspector). The words are the copy to ship. Also the follow banner: which chat the bench is following.
 */

import { Banner, btnClass } from "./bench-ui";

/** The states' words (admin-facing; the States board's copy). */
export const BENCH_STATE_COPY = {
  routeErrorLead: "Couldn't load the runs.",
  routeErrorTail: "The map still shows all of Moe's parts, unlit.",
  traceOffLead: "This service doesn't record turns.",
  traceOffBody:
    "Recording is off on this server (MOE_TRACE is not set). The map still lights up live while a turn runs, but nothing is kept: past runs stay empty and evals cannot be graded.",
  followTail: "switches to each new turn and job",
  followWhere: "live updates · this browser",
  stopFollowing: "Stop following",
  tryAgain: "Try again",
} as const;

export function RouteErrorBanner({ error, onRetry }: { error: string; onRetry?: () => void }) {
  return (
    <Banner tone="red" testId="route-error" className="flex flex-wrap items-center gap-2.5">
      <span className="flex-1">
        <b>{BENCH_STATE_COPY.routeErrorLead}</b> <span>{error}</span>{" "}
        {BENCH_STATE_COPY.routeErrorTail}
      </span>
      {onRetry ? (
        <button type="button" onClick={onRetry} className={btnClass("secondary", true)}>
          {BENCH_STATE_COPY.tryAgain}
        </button>
      ) : null}
    </Banner>
  );
}

export function TraceOffBanner() {
  return (
    <Banner tone="amber" testId="trace-off-hint">
      <b>{BENCH_STATE_COPY.traceOffLead}</b> {BENCH_STATE_COPY.traceOffBody}
    </Banner>
  );
}

/** "Following: <chat>": the bench switches to each new turn and job of that chat as it runs. */
export function FollowBanner({ title, onStop }: { title: string; onStop?: () => void }) {
  return (
    <div
      role="status"
      data-testid="follow-banner"
      className="flex flex-wrap items-center gap-2.5 rounded-lg border-[1.5px] border-[var(--bench-accent)] bg-[var(--bench-accent-tint)] px-3 py-2 text-[var(--bench-accent-ink)]"
    >
      <b className="font-semibold">{`Following: ${title}`}</b>
      <span className="text-xs">{BENCH_STATE_COPY.followTail}</span>
      <span className="flex-1" />
      <span className="text-xs">{BENCH_STATE_COPY.followWhere}</span>
      {onStop ? (
        <button type="button" onClick={onStop} className={btnClass("secondary", true)}>
          {BENCH_STATE_COPY.stopFollowing}
        </button>
      ) : null}
    </div>
  );
}
