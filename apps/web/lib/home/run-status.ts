/**
 * Home v3 switcher status mark: a pulse on a recent workspace while Moe is
 * working there. Read from the workspace's latest Moe run, which
 * GET /workspaces returns on each row (`latestRun`).
 *
 * A run row can stay "running" after a crash until the server's stale-run
 * reaper flips it, so "running" alone is not trusted: the run must also have
 * had activity within the reaper's own window (15 minutes since
 * last_message_at, apps/api/src/lib/stale-run-reaper.ts). Past that the
 * server itself treats the run as dead, so no pulse shows.
 */

export const LIVE_RUN_WINDOW_MS = 15 * 60 * 1000;

export function isRunLive(
  run: { status: string; lastMessageAt: string } | undefined,
  now: number
): boolean {
  if (!run || run.status !== "running") return false;
  const last = Date.parse(run.lastMessageAt);
  return Number.isFinite(last) && now - last < LIVE_RUN_WINDOW_MS;
}
