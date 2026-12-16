/**
 * run-status-format — the run's time and stop copy in the chat (LEAD-CONTRACT §8.1). The working strip's done line
 * reads `Worked 37s` / `Worked 1m 4s`. While the turn runs there is no clock (F1 rule): the strip never counts up.
 */

/** How long a finished run worked, for the done line: 37000 ms → "37s", 64000 ms → "1m 4s". */
export function formatWorked(ms: number): string {
  const total = Number.isFinite(ms) && ms > 0 ? Math.round(ms / 1000) : 0;
  if (total < 60) return `${total}s`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  return s ? `${m}m ${s}s` : `${m}m`;
}

/**
 * Footer phrasing when the analyst stops a streaming run from the client. Stop POSTs …/moe/run/:runId/cancel, so
 * the run stops; the copy says what happened and whose doing it was.
 */
export const STOPPED_RUN_COPY = "Stopped by you.";
