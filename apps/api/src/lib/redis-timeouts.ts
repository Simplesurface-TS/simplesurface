import type { Redis } from "ioredis";

/**
 * Per-command time limits for the API's Redis client (launch audit blocker 6, C-02).
 *
 * ioredis has no command timeout by default: a Redis that is slow (not down) holds every caller for as long as it
 * takes. The rate limiter runs on every request, so a slow Upstash would slow the whole API. With a limit, a command
 * that takes longer is rejected, and every caller already treats a rejected Redis call as "carry on without it" (the
 * limiter's skipOnError, cost caps fail open, run-grace and the SSE store are fail-soft, the simple.data cache reads
 * the provider). Upstash sits in the same metro as the API, so a healthy command takes milliseconds.
 */
export const REDIS_COMMAND_TIMEOUT_MS = 1_000;

/**
 * The limit for the SSE tail's own connection: its XREAD BLOCK waits up to `blockMs` by design, so the shared limit
 * would cut every tail. It gets the block window plus a margin, so a hung socket still clears.
 */
export const tailCommandTimeoutMs = (blockMs: number): number => blockMs + 5_000;

/**
 * The editor's Redis (the Hocuspocus extension in lib/simpledoc/hocuspocus.ts) gets NO command limit. Its Redlock lock
 * runs before the database save; a lock call that errors makes the extension skip the save hooks, and the document is
 * then unloaded when the last editor has left, so a Redis that is merely slow (over the shared 1 s) would lose that
 * document's edits since the last save. Without a limit a slow Redis delays the save instead, as it did before the
 * shared limit existed. Same connection count: the extension makes these two clients (pub, sub) either way.
 */
export function withoutCommandTimeout(redis: Redis): Redis {
  return redis.duplicate({ commandTimeout: undefined });
}
