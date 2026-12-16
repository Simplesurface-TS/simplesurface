/**
 * Sliding-window rate limiter.
 *
 * The World Bank client caps CONCURRENCY with a semaphore and nothing else,
 * which is fine against WB's ~1000 req/min ceiling: eight in-flight requests
 * can never approach it. FRED publishes a hard 120 requests/minute per API
 * key, and eight concurrent workers on fast cached responses clear that in
 * well under a minute. Concurrency capping alone therefore does not protect
 * a FRED key — the limit is on RATE, so pacing has to be modelled directly.
 *
 * A sliding window (rather than a fixed one) matters because FRED's ceiling
 * is enforced continuously. A fixed 60s bucket permits 120 requests at
 * 00:59 and another 120 at 01:00 — 240 inside two seconds, which trips the
 * limit even though no single bucket overflowed.
 *
 * `now` and `sleep` are injectable so the pacing behaviour can be tested
 * deterministically instead of by waiting on a real clock.
 */
export interface RateLimiterOptions {
  /** Maximum requests permitted inside any `windowMs` interval. */
  capacity: number;
  windowMs: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class RateLimiter {
  private readonly hits: number[] = [];
  private readonly capacity: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(opts: RateLimiterOptions) {
    if (opts.capacity < 1) throw new Error("RateLimiter capacity must be >= 1");
    if (opts.windowMs < 1) throw new Error("RateLimiter windowMs must be >= 1");
    this.capacity = opts.capacity;
    this.windowMs = opts.windowMs;
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? defaultSleep;
  }

  /**
   * Resolves once a slot is available, reserving it. Callers that abandon the
   * request after acquiring still consume the slot — deliberately, since a
   * request that was sent and then abandoned still counted against the
   * upstream limit.
   */
  async acquire(): Promise<void> {
    for (;;) {
      const now = this.now();
      this.evictExpired(now);
      if (this.hits.length < this.capacity) {
        this.hits.push(now);
        return;
      }
      // The oldest reservation leaves the window at `oldest + windowMs`. Wait
      // exactly that long (plus 1ms so the eviction comparison is strictly
      // past it) rather than polling on a fixed interval.
      const oldest = this.hits[0]!;
      await this.sleep(oldest + this.windowMs - now + 1);
    }
  }

  /** Reservations currently inside the window. Exposed for tests and metrics. */
  get inFlightWindowCount(): number {
    this.evictExpired(this.now());
    return this.hits.length;
  }

  private evictExpired(now: number): void {
    const cutoff = now - this.windowMs;
    let drop = 0;
    while (drop < this.hits.length && this.hits[drop]! <= cutoff) drop++;
    if (drop > 0) this.hits.splice(0, drop);
  }
}
