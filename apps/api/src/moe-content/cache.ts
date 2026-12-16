/**
 * One published snapshot per instance (design §3 cache.ts).
 *
 * - Boot: `bootContent(db, redis, log)` runs in server.ts before listen. One row read with a 3 s timeout; on failure it
 *   serves the defaults, logs moe_content.boot_failed and retries every 5 s.
 * - Invalidation: a dedicated subscriber (`redis.duplicate()`) on channel `moe:content` carries the new version number.
 *   It reloads (one row) when the number is newer, and on every (re)connect, since messages may have been missed.
 *   Pub/sub drops a message with no error (a subscriber that is silently gone, a publish that failed), so an unref'd
 *   poll of max(version) (one index read) always runs beside it, every 30 s: no instance stays on an old version for
 *   longer than that (review of PR #915, finding 4). With no Redis (local and tests) the poll runs every 10 s.
 * - A real user's turn reads none of this: it reads the in-memory snapshot (store.ts).
 * - MOE_CONTENT_STORE=0: no boot, no subscriber, no poll.
 */

import { desc, sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import type { Database } from "../db/index.js";
import { moeContentVersions } from "../db/schema.js";
import { contentHash } from "./hash.js";
import {
  contentStoreOn,
  currentSnapshot,
  setContentLog,
  setPinWait,
  setReadyWait,
  setSnapshot,
  type Snapshot,
} from "./store.js";

export const CONTENT_CHANNEL = "moe:content";
const BOOT_TIMEOUT_MS = 3_000;
/**
 * The most one reload read may take (review of PR #915, finding 3). A read that hangs would otherwise stay "in flight"
 * for good: every later publish message joins it instead of reading again, and every request waits its 1 s pin.
 */
export const RELOAD_TIMEOUT_MS = 3_000;
const BOOT_RETRY_MS = 5_000;
/** The max(version) poll with no subscriber (no Redis, or it could not subscribe). */
const POLL_MS = 10_000;
/** The same poll beside a working subscriber: the backstop for a lost message. */
export const POLL_BESIDE_SUBSCRIBER_MS = 30_000;
const READY_WAIT_MS = 1_000;

type Log = {
  info: (obj: object, msg: string) => void;
  warn: (obj: object, msg: string) => void;
  error: (obj: object, msg: string) => void;
};

/** A version row's overrides: { key: { v, base } }. */
export type Overrides = Record<string, { v: unknown; base: string | null }>;

/** The runtime snapshot of one version's overrides. */
export function snapshotOf(version: number, overrides: Overrides): Snapshot {
  const values = new Map<string, unknown>();
  const hashes = new Map<string, string>();
  for (const [k, o] of Object.entries(overrides ?? {})) {
    values.set(k, o.v);
    hashes.set(k, contentHash(o.v));
  }
  return { version, values, hashes };
}

type State = {
  db: Database;
  log: Log;
  sub: Redis | null;
  timers: NodeJS.Timeout[];
  inFlight: Promise<void> | null;
  /** The newest version a message or an announce named, and a counter bumped each time it rises. */
  wanted: number;
  wantSeq: number;
  stopped: boolean;
};
let state: State | null = null;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: NodeJS.Timeout;
  return Promise.race([
    p,
    new Promise<T>((_, reject) => {
      t = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
      t.unref?.();
    }),
  ]).finally(() => clearTimeout(t));
}

/** Read the newest version (one row) and swap it in whole. */
export async function loadLatest(db: Database): Promise<Snapshot> {
  const rows = await db
    .select({ version: moeContentVersions.version, overrides: moeContentVersions.overrides })
    .from(moeContentVersions)
    .orderBy(desc(moeContentVersions.version))
    .limit(1);
  const snap = rows[0]
    ? snapshotOf(rows[0].version, rows[0].overrides as Overrides)
    : snapshotOf(0, {});
  // Versions only grow (a rollback is a new version), so an older read finishing late never wins.
  if (snap.version >= currentSnapshot().version) setSnapshot(snap);
  return snap;
}

/**
 * Reload now, deduplicated while one is in flight. `minVersion` is a version a message or an announce named: when the
 * read in flight started before that version was named (so it may have missed its commit), one more read follows it.
 * A read that starts after the version was named sees its commit, so this never loops.
 */
export function reloadContent(minVersion = 0): Promise<void> {
  const s = state;
  if (!s || s.stopped) return Promise.resolve();
  if (minVersion > s.wanted) {
    s.wanted = minVersion;
    s.wantSeq++;
  }
  if (!s.inFlight) startLoad(s);
  return settledWithin(s, Number.POSITIVE_INFINITY).then(() => undefined);
}

function startLoad(s: State): void {
  const seqAtStart = s.wantSeq;
  const p: Promise<void> = withTimeout(loadLatest(s.db), RELOAD_TIMEOUT_MS)
    .then((snap) => s.log.info({ version: snap.version }, "moe_content.reloaded"))
    .catch((err) => s.log.error({ err }, "moe_content.reload_failed"))
    .finally(() => {
      if (s.inFlight !== p) return;
      s.inFlight = null;
      // A publish was named while this read was in flight: read once more, so its message is not lost.
      if (!s.stopped && currentSnapshot().version < s.wanted && s.wantSeq !== seqAtStart)
        startLoad(s);
    });
  s.inFlight = p;
}

/** Resolves true once no reload is in flight (follow-up reads included), or false after `ms`. */
async function settledWithin(s: State, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (s.inFlight) {
    const left = deadline - Date.now();
    if (left <= 0) return false;
    let t: NodeJS.Timeout | undefined;
    const timer = Number.isFinite(left)
      ? new Promise<boolean>((r) => {
          t = setTimeout(() => r(true), left);
          t.unref?.();
        })
      : new Promise<boolean>(() => {});
    const timedOut = await Promise.race([s.inFlight.then(() => false), timer]);
    if (t) clearTimeout(t);
    if (timedOut) return false;
  }
  return true;
}

/** content.ready(): wait up to 1 s for a reload in flight. */
async function readyWait(): Promise<void> {
  if (state) await settledWithin(state, READY_WAIT_MS);
}

/**
 * Before a request pins its snapshot: null when no reload is in flight (the zero-cost path stays synchronous), else a
 * wait of at most 1 s that says whether the reload landed in time.
 */
function pinWait(): Promise<boolean> | null {
  const s = state;
  if (!s?.inFlight) return null;
  return settledWithin(s, READY_WAIT_MS);
}

/** Handle one message on the channel: reload when it names a newer version. */
export function onContentMessage(message: string): Promise<void> {
  const v = Number(message);
  if (!Number.isInteger(v) || v <= currentSnapshot().version) return Promise.resolve();
  return reloadContent(v);
}

function startPoll(s: State, everyMs: number): void {
  const t = setInterval(() => {
    void withTimeout(
      s.db
        .select({ v: sql<number>`max(${moeContentVersions.version})` })
        .from(moeContentVersions)
        .then((rows) => rows),
      RELOAD_TIMEOUT_MS
    )
      .then((rows) => {
        const v = Number(rows[0]?.v ?? 0);
        if (v > currentSnapshot().version) void reloadContent();
      })
      .catch((err) => s.log.warn({ err }, "moe_content.poll_failed"));
  }, everyMs);
  t.unref();
  s.timers.push(t);
}

async function startSubscriber(s: State, redis: Redis): Promise<void> {
  // duplicate() inherits the shared client's enableOfflineQueue:false (server.ts), so a SUBSCRIBE sent before the copy
  // is connected is rejected outright. Open it lazily and await the connection first (as lib/sse-event-store.ts does).
  const sub = redis.duplicate({ lazyConnect: true });
  s.sub = sub;
  sub.on("message", (channel: string, message: string) => {
    if (channel === CONTENT_CHANNEL) void onContentMessage(message);
  });
  sub.on("error", (err: Error) => s.log.warn({ err }, "moe_content.subscriber_error"));
  await sub.connect();
  await sub.subscribe(CONTENT_CHANNEL);
  // Every reconnect (ioredis re-subscribes by itself): messages may have been missed while down.
  sub.on("ready", () => void reloadContent());
  s.log.info({ channel: CONTENT_CHANNEL }, "moe_content.subscribed");
}

/**
 * Boot the instance's content: load the newest version, then listen for publishes. Never throws: a failed first read
 * serves the defaults and retries every 5 s.
 */
export async function bootContent(db: Database, redis: Redis | null, log: Log): Promise<void> {
  if (!contentStoreOn()) {
    log.info({}, "moe_content.off");
    return;
  }
  await stopContent();
  const s: State = {
    db,
    log,
    sub: null,
    timers: [],
    inFlight: null,
    wanted: 0,
    wantSeq: 0,
    stopped: false,
  };
  state = s;
  setContentLog(log);
  setReadyWait(readyWait);
  setPinWait(pinWait);
  try {
    await withTimeout(loadLatest(db), BOOT_TIMEOUT_MS);
    log.info({ version: currentSnapshot().version }, "moe_content.booted");
  } catch (err) {
    log.error({ err }, "moe_content.boot_failed");
    const retry = setInterval(() => {
      void loadLatest(db)
        .then(() => {
          clearInterval(retry);
          log.info({ version: currentSnapshot().version }, "moe_content.booted");
        })
        .catch(() => {});
    }, BOOT_RETRY_MS);
    retry.unref();
    s.timers.push(retry);
  }
  if (redis) {
    try {
      await startSubscriber(s, redis);
      startPoll(s, POLL_BESIDE_SUBSCRIBER_MS);
    } catch (err) {
      // Loud: publishes now reach this instance only by the 10 s poll, not in about 1 s.
      log.error({ err }, "moe_content.subscribe_failed_polling");
      if (s.sub) {
        try {
          s.sub.disconnect();
        } catch {
          /* already closed */
        }
        s.sub = null;
      }
      startPoll(s, POLL_MS);
    }
  } else {
    log.info({}, "moe_content.no_redis_polling");
    startPoll(s, POLL_MS);
  }
}

/** Stop the subscriber and timers (server close, tests). */
export async function stopContent(): Promise<void> {
  const s = state;
  if (!s) return;
  s.stopped = true;
  for (const t of s.timers) clearInterval(t);
  state = null;
  setPinWait(() => null);
  if (s.sub) {
    try {
      s.sub.disconnect();
    } catch {
      /* already closed */
    }
  }
}

/** After a publish commits: tell every instance, then reload here. */
export async function announceVersion(
  db: Database,
  redis: Redis | null,
  version: number
): Promise<void> {
  if (redis) {
    try {
      await redis.publish(CONTENT_CHANNEL, String(version));
    } catch (err) {
      state?.log.warn({ err }, "moe_content.publish_message_failed");
    }
  }
  // The publishing instance serves the new version before publish returns.
  if (state) await reloadContent(version);
  else if (contentStoreOn()) await loadLatest(db);
}
