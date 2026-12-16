/**
 * Per-visitor budgets for the web server's own public routes (share link previews), counted by the visitor's address.
 *
 * The address: the last entry of `x-forwarded-for`, the one Google's front end adds for the peer it saw. That is the
 * same single trusted hop the API runs with (FASTIFY_TRUST_PROXY=1, apps/api/src/server.ts parseTrustProxy): entries
 * before it are whatever the client sent, and are never trusted.
 *
 * Counted in this process only (a fixed one-minute window per visitor), so a visitor spread over N web instances gets
 * N times the budget; the API's own limits on the routes these call are set above that (routes/public/shares.ts).
 */

/** The visitor's address as the front end saw it, or "unknown" (local dev with no proxy). */
export function visitorAddress(h: Pick<Headers, "get">): string {
  const xff = h.get("x-forwarded-for");
  const last = xff?.split(",").at(-1)?.trim();
  return last || h.get("x-real-ip")?.trim() || "unknown";
}

type Window = { start: number; n: number };

/** At most this many visitors are tracked per budget; past it the oldest window is forgotten first. */
const MAX_TRACKED = 10_000;

export class VisitorLimit {
  private readonly seen = new Map<string, Window>();
  constructor(
    readonly max: number,
    readonly windowMs: number = 60_000
  ) {}

  /** Counts one request for `visitor`; false when it is over its budget for this window. */
  take(visitor: string, now: number = Date.now()): boolean {
    const w = this.seen.get(visitor);
    if (!w || now - w.start >= this.windowMs) {
      this.seen.delete(visitor);
      this.seen.set(visitor, { start: now, n: 1 });
      if (this.seen.size > MAX_TRACKED) this.seen.delete(this.seen.keys().next().value!);
      return true;
    }
    w.n += 1;
    return w.n <= this.max;
  }

  /** Seconds until `visitor`'s window ends. */
  retryAfterSec(visitor: string, now: number = Date.now()): number {
    const w = this.seen.get(visitor);
    return w ? Math.max(1, Math.ceil((w.start + this.windowMs - now) / 1000)) : 1;
  }

  /** Tests. */
  reset(): void {
    this.seen.clear();
  }
}

/**
 * The share page's preview read (title and format, for its tags and its 404): every page render and every picture asks
 * it once. Over budget, the page renders with the general tags and finds out on its own.
 */
export const sharePreviewLimit = new VisitorLimit(60);
/** The share link's preview picture: a link unfurls it a few times; over budget it is a 429. */
export const sharePictureLimit = new VisitorLimit(20);
