/**
 * The 30-day idle-expiry rule for document shares, in ONE place.
 *
 * Before 2026-09-02 this rule lived only in the sweep
 * (`lib/document-shares/sweep.ts`). The public read path
 * (`routes/public/shares.ts`) treated a share as expired *only* when
 * `expired_at` was already set, and `expired_at` is written exclusively
 * by the `blitz-v3-sweep-expired-shares` Cloud Scheduler job.
 *
 * Measured 2026-09-02: that job IS applied and healthy (ENABLED, ran
 * 03:30Z that morning, empty status). So this was never the outage the
 * `deploy/cloud-scheduler.yaml` "NOT YET APPLIED" comment implied — in
 * practice a link went dead within ~24h of crossing 30 days.
 *
 * It is still fixed here as defence in depth: expiry of a PUBLIC link
 * is an access-control property, and it should not silently stop the
 * day someone pauses, deletes, or mis-migrates an unmonitored cron. The
 * read path now enforces the rule itself; the sweep still materialises
 * `expired_at` so the state is visible in the DB and the owner UI.
 *
 * Both callers derive from the constant below, so the window cannot
 * drift between them.
 */

/** Days a share may go unviewed before it expires. */
export const SHARE_IDLE_EXPIRY_DAYS = 30;

const SHARE_IDLE_EXPIRY_MS = SHARE_IDLE_EXPIRY_DAYS * 24 * 60 * 60 * 1000;

/**
 * Read-time twin of the sweep's WHERE clause:
 *
 *   coalesce(last_viewed_at, created_at) < now() - interval '30 days'
 *
 * The clock is `last_viewed_at`, falling back to `created_at` for a
 * link nobody ever opened — never `created_at` alone, so an
 * actively-viewed link does not expire mid-use.
 *
 * Evaluated in JS against the timestamps already selected on the row.
 * Sub-second skew between the API and DB clocks is irrelevant against a
 * 30-day window; the drift that would actually bite is the *rule*
 * diverging, which sharing the constant prevents.
 */
export function isShareIdleExpired(
  share: { lastViewedAt: Date | null; createdAt: Date },
  now: Date = new Date()
): boolean {
  const clock = share.lastViewedAt ?? share.createdAt;
  // `created_at` is NOT NULL with a default, so a share with no usable
  // clock is unreachable in production. Guard anyway and fail OPEN:
  // this runs on the UNAUTHENTICATED public reader path, where a throw
  // is a 500 on every request for that link. Failing closed on a data
  // anomaly would silently kill live shares; failing open preserves
  // the pre-existing behaviour and leaves the sweep to catch the row.
  if (!(clock instanceof Date) || Number.isNaN(clock.getTime())) return false;
  return clock.getTime() < now.getTime() - SHARE_IDLE_EXPIRY_MS;
}
