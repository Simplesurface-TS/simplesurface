/**
 * The content store's admin side: keys, drafts, tests, publish (compare-and-swap), versions, diff and rollback. Every
 * function takes `adminDb` (the tables are admin-only, migration 0126); the routes (routes/admin/moe-content.ts) are
 * thin wrappers that map the typed outcomes to status codes.
 */

import { and, desc, eq, inArray, lt, lte, sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import {
  MOE_CONTENT_KEYS,
  MOE_NODES,
  contentKeyMeta,
  type ContentChange,
  type ContentDraft,
  type ContentKeyRow,
  type ContentKeysResponse,
  type ContentSlotRef,
  type ContentTestResult,
  type DiffResponse,
  type DraftRow,
  type EvalSummary,
  type PublishBody,
  type RollbackBody,
  type SaveDraftBody,
  type TestsResponse,
  type VersionRow,
  type VersionsResponse,
} from "@simplesurface/shared";
import type { Database } from "../db/index.js";
import { isUniqueViolation } from "../db/pg-error.js";
import {
  moeContentDrafts,
  moeContentEvals,
  moeContentVersions,
  users,
  type MoeContentDraftRow,
} from "../db/schema.js";
import { announceVersion, type Overrides } from "./cache.js";
import {
  DRAFTS_PER_ADMIN,
  VERSION_MAX_BYTES,
  failed,
  hardFailure,
  modelChoices,
  runContract,
} from "./contract.js";
import { canonicalJSON, contentHash } from "./hash.js";
import { contentStoreOn, dynamicDefaultsMap, registeredDefaults } from "./store.js";
// The slides catalogue's save checks (slides_schema, slides_refs, slides_example, slides_kit) register themselves on
// import. Only the test-only all-sites.ts imported them, so on the server a slides: draft saved and published
// unchecked. Every save, retest and publish runs through this module, so they register here.
import "../simpleslides/bench/checks.js";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Db = Database | Tx;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Which registry slots use each key (keys are many-to-one with slots). */
let slotIndex: Map<string, ContentSlotRef[]> | null = null;
function slotsOf(key: string): ContentSlotRef[] {
  if (!slotIndex) {
    slotIndex = new Map();
    for (const n of MOE_NODES)
      for (const s of n.slots) {
        if (!s.content) continue;
        for (const k of new Set([s.content.key, ...(s.content.keys ?? [])])) {
          const ref: ContentSlotRef = { nodeId: n.id, slotId: s.id };
          if (s.content.section && k === s.content.key) ref.section = s.content.section;
          const list = slotIndex.get(k);
          if (list) list.push(ref);
          else slotIndex.set(k, [ref]);
        }
      }
  }
  return slotIndex.get(key) ?? [];
}

const META_BY_LISTED = new Set(MOE_CONTENT_KEYS.map((m) => m.key));
const defaultOf = (key: string): unknown =>
  registeredDefaults().get(key) ?? dynamicDefaultsMap().get(key);
const defaultHash = (key: string): string | null => {
  const d = defaultOf(key);
  return d === undefined ? null : contentHash(d);
};
/** The hash a key's live value has: null when the default is live. */
const liveHashOf = (overrides: Overrides, key: string): string | null =>
  key in overrides ? contentHash(overrides[key]!.v) : null;
const bytesOf = (overrides: Overrides): number =>
  Buffer.byteLength(JSON.stringify(overrides), "utf8");

async function latestVersion(db: Db): Promise<{ version: number; overrides: Overrides }> {
  const rows = await db
    .select({ version: moeContentVersions.version, overrides: moeContentVersions.overrides })
    .from(moeContentVersions)
    .orderBy(desc(moeContentVersions.version))
    .limit(1);
  return rows[0]
    ? { version: rows[0].version, overrides: (rows[0].overrides ?? {}) as Overrides }
    : { version: 0, overrides: {} };
}

/** The live version number (one row). */
export async function latestVersionNumber(db: Db): Promise<number> {
  return (await latestVersion(db)).version;
}

async function versionOverrides(db: Db, version: number): Promise<Overrides | null> {
  const rows = await db
    .select({ overrides: moeContentVersions.overrides })
    .from(moeContentVersions)
    .where(eq(moeContentVersions.version, version))
    .limit(1);
  return rows[0] ? ((rows[0].overrides ?? {}) as Overrides) : null;
}

/** One admin's draft writes in turn (saveDraft, publish): a transaction-scoped advisory lock on the admin's id. */
async function lockAdminDrafts(tx: Tx, userId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`moe_content_drafts:${userId}`}))`);
}

async function draftsOf(db: Db, userId: string): Promise<MoeContentDraftRow[]> {
  return db.select().from(moeContentDrafts).where(eq(moeContentDrafts.userId, userId));
}

type StoredTests = { valueHash?: string; results?: ContentTestResult[] };

function draftView(row: MoeContentDraftRow, overrides: Overrides): ContentDraft {
  const tests = (row.tests ?? {}) as StoredTests;
  return {
    value: row.value ?? null,
    baseVersion: row.baseVersion,
    baseHash: row.baseHash ?? null,
    changedLive: (row.baseHash ?? null) !== liveHashOf(overrides, row.key),
    tests: tests.results ?? [],
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The draft-set hash an eval is pinned to: the caller's drafts as they stand. */
export function draftSetHash(rows: readonly { key: string; value: unknown }[]): string {
  return contentHash(
    [...rows].sort((a, b) => (a.key < b.key ? -1 : 1)).map((r) => [r.key, r.value ?? null])
  );
}

/** The contract tests of every draft in a set, each against the set (the check-lab warning reads the research pick). */
function testSet(
  rows: readonly { key: string; value: unknown }[],
  overrides: Overrides,
  /** Other drafts of the same admin that the rows are read against (a save tests one key against the rest). */
  others: readonly { key: string; value: unknown }[] = []
): { key: string; tests: ContentTestResult[] }[] {
  const draft = new Map([...others, ...rows].map((r) => [r.key, r.value ?? null]));
  const resolve = (k: string): unknown => {
    if (draft.has(k)) return draft.get(k) ?? defaultOf(k);
    return k in overrides ? overrides[k]!.v : defaultOf(k);
  };
  // G2: the keys of a prefix in this draft set (a seed, live or a draft), less the ones a draft removes.
  const keys = (prefix: string): string[] =>
    [
      ...new Set([...dynamicDefaultsMap().keys(), ...Object.keys(overrides), ...draft.keys()]),
    ].filter((k) => k.startsWith(prefix) && resolve(k) != null);
  return rows.map((r) => ({
    key: r.key,
    tests: runContract(r.key, r.value ?? null, {
      def: defaultOf(r.key),
      resolve,
      keys,
      overridden: r.key in overrides,
    }),
  }));
}

// ---------------------------------------------------------------------------
// GET /keys
// ---------------------------------------------------------------------------

export async function listKeys(db: Database, userId: string): Promise<ContentKeysResponse> {
  const [live, drafts, mayPublish] = await Promise.all([
    latestVersion(db),
    draftsOf(db, userId),
    canPublishMoeContent(db, userId),
  ]);
  const byKey = new Map(drafts.map((d) => [d.key, d]));
  // feat/workflows: the dynamic keys (workflow:, library:) that exist anywhere: a repo seed, live, or this admin's draft.
  const dynamic = [
    ...new Set([
      ...dynamicDefaultsMap().keys(),
      ...Object.keys(live.overrides),
      ...drafts.map((d) => d.key),
    ]),
  ]
    .filter((k) => !META_BY_LISTED.has(k))
    .map((k) => contentKeyMeta(k))
    .filter((m): m is NonNullable<typeof m> => !!m)
    .sort((a, b) => (a.key < b.key ? -1 : 1));
  const keys: ContentKeyRow[] = [...MOE_CONTENT_KEYS, ...dynamic].map((meta) => {
    const o = live.overrides[meta.key];
    const d = byKey.get(meta.key);
    const dh = defaultHash(meta.key);
    return {
      ...meta,
      slots: slotsOf(meta.key),
      default: defaultOf(meta.key) ?? null,
      live: o ? o.v : null,
      liveHash: o ? contentHash(o.v) : (dh ?? ""),
      liveVersion: live.version,
      ...(d ? { draft: draftView(d, live.overrides) } : {}),
      defaultDrift: !!o && o.base !== null && dh !== null && o.base !== dh,
      // A model key carries the picks its checks pass here: the Bench's list is the contract's, never a guess.
      ...(meta.kind === "model" ? { models: modelChoices(meta.key) } : {}),
    };
  });
  return { liveVersion: live.version, storeOn: contentStoreOn(), canPublish: mayPublish, keys };
}

// ---------------------------------------------------------------------------
// Drafts
// ---------------------------------------------------------------------------

export type SaveOutcome =
  | { ok: true; row: DraftRow }
  | { ok: false; status: 404 | 422; error: string; tests?: ContentTestResult[] };

export async function saveDraft(
  db: Database,
  userId: string,
  key: string,
  body: SaveDraftBody
): Promise<SaveOutcome> {
  const meta = contentKeyMeta(key);
  if (!meta) return { ok: false, status: 404, error: "unknown_key" };
  // A read-only key (the slide layout menu, R7) follows code: no draft of it is kept.
  if (meta.readOnly) return { ok: false, status: 422, error: "read_only" };
  const value = "reset" in body ? null : body.value;
  const [live, others] = await Promise.all([latestVersion(db), draftsOf(db, userId)]);
  // Against the admin's other drafts too, so a cross-key rule (the budgets' order) reads the set it will publish with.
  const tests = testSet([{ key, value }], live.overrides, others)[0]!.tests;
  const hard = hardFailure(tests);
  if (hard) return { ok: false, status: 422, error: hard.id, tests };
  const set = {
    value,
    // Saving again moves the base to what is live now ("changed live since your draft · review it" clears).
    baseVersion: live.version,
    baseHash: liveHashOf(live.overrides, key),
    tests: { valueHash: contentHash(value), results: tests },
    // The database's clock, as publish's cleanup compares against (never two app clocks).
    updatedAt: sql`now()`,
  };
  const row = await db.transaction(async (tx) => {
    // One admin's saves in turn, so the count and the insert can't race past the limit.
    await lockAdminDrafts(tx, userId);
    const existing = await tx
      .select({ key: moeContentDrafts.key })
      .from(moeContentDrafts)
      .where(eq(moeContentDrafts.userId, userId));
    if (existing.length >= DRAFTS_PER_ADMIN && !existing.some((r) => r.key === key)) return null;
    const [r] = await tx
      .insert(moeContentDrafts)
      .values({ userId, key, ...set })
      .onConflictDoUpdate({ target: [moeContentDrafts.userId, moeContentDrafts.key], set })
      .returning();
    return r!;
  });
  if (!row) return { ok: false, status: 422, error: "too_many_drafts" };
  return { ok: true, row: { key, ...draftView(row, live.overrides) } };
}

export async function discardDraft(db: Database, userId: string, key?: string): Promise<number> {
  const rows = await db
    .delete(moeContentDrafts)
    .where(
      key
        ? and(eq(moeContentDrafts.userId, userId), eq(moeContentDrafts.key, key))
        : eq(moeContentDrafts.userId, userId)
    )
    .returning({ key: moeContentDrafts.key });
  return rows.length;
}

/** POST /tests: re-run every draft's tests, store them, return them. */
export async function retest(db: Database, userId: string): Promise<TestsResponse> {
  const [live, drafts] = await Promise.all([latestVersion(db), draftsOf(db, userId)]);
  const keys = testSet(drafts, live.overrides);
  for (const k of keys) {
    const d = drafts.find((x) => x.key === k.key)!;
    await db
      .update(moeContentDrafts)
      .set({ tests: { valueHash: contentHash(d.value ?? null), results: k.tests } })
      .where(and(eq(moeContentDrafts.userId, userId), eq(moeContentDrafts.key, k.key)));
  }
  return { passed: !keys.some((k) => failed(k.tests)), keys };
}

// ---------------------------------------------------------------------------
// Publish and rollback
// ---------------------------------------------------------------------------

export type PublishOutcome =
  | { ok: true; version: number; defaultDrift?: string[] }
  | {
      ok: false;
      status: 409;
      body: { error: "version_moved"; liveVersion: number; conflicts: string[] };
    }
  | { ok: false; status: 409; body: { error: "store_off" } }
  | { ok: false; status: 422; body: { error: string; keys?: TestsResponse["keys"] } }
  | { ok: false; status: 404; body: { error: string } }
  | { ok: false; status: 403; body: { error: "publish_permission_required"; message: string } };

/** The refusal every publish path returns to a person without the publish permission (A3, 28 Oct). */
const NO_PUBLISH_PERMISSION = {
  ok: false,
  status: 403,
  body: {
    error: "publish_permission_required",
    message: "Publishing needs the publish permission.",
  },
} as const satisfies PublishOutcome;

/** True when this person may publish Moe content or roll it back (users.can_publish_moe_content, migration 0129). */
async function canPublishMoeContent(db: Db, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ ok: users.canPublishMoeContent })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row?.ok === true;
}

/**
 * The one publish-permission check (A3, 28 Oct). Null when this person may publish a content version; otherwise the
 * 403 outcome to send back. Every path that makes a new live version calls it first: publish, rollback, and the
 * one-click switches (A4). Bench access alone still drafts, tests and runs evals.
 *
 * @public — exported for the one-click switches (A4).
 */
export async function assertCanPublishMoeContent(
  db: Db,
  userId: string
): Promise<typeof NO_PUBLISH_PERMISSION | null> {
  return (await canPublishMoeContent(db, userId)) ? null : NO_PUBLISH_PERMISSION;
}

class Abort extends Error {
  constructor(readonly outcome: Exclude<PublishOutcome, { ok: true }>) {
    super("abort");
  }
}

/** Keys whose live value moved between `from` and `to`, among `keys`. */
function moved(from: Overrides, to: Overrides, keys: Iterable<string>): string[] {
  return [...keys].filter((k) => liveHashOf(from, k) !== liveHashOf(to, k));
}

/** Lock the newest version row and check it is `expected`. */
async function lockLatest(tx: Tx, expected: number, keys: Iterable<string>) {
  const rows = await tx
    .select({ version: moeContentVersions.version, overrides: moeContentVersions.overrides })
    .from(moeContentVersions)
    .orderBy(desc(moeContentVersions.version))
    .limit(1)
    .for("update");
  const live = {
    version: rows[0]?.version ?? 0,
    overrides: (rows[0]?.overrides ?? {}) as Overrides,
  };
  if (live.version !== expected) {
    const base = (await versionOverrides(tx, expected)) ?? {};
    throw new Abort({
      ok: false,
      status: 409,
      body: {
        error: "version_moved",
        liveVersion: live.version,
        conflicts: moved(base, live.overrides, keys),
      },
    });
  }
  return live;
}

async function insertVersion(
  tx: Tx,
  row: typeof moeContentVersions.$inferInsert,
  keys: Iterable<string>
): Promise<void> {
  try {
    // A savepoint, so a lost race leaves the transaction usable for the conflict read.
    await tx.transaction(async (sp) => {
      await sp.insert(moeContentVersions).values(row);
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    // The primary key is the compare-and-swap's backstop: another publish took this version.
    const live = await latestVersion(tx);
    const base = (await versionOverrides(tx, row.version - 1)) ?? {};
    throw new Abort({
      ok: false,
      status: 409,
      body: {
        error: "version_moved",
        liveVersion: live.version,
        conflicts: moved(base, live.overrides, keys),
      },
    });
  }
}

/** The newest finished eval of this draft set by this admin (or the one named), for the version row. */
async function evalFor(
  tx: Tx,
  userId: string,
  hash: string,
  evalId?: string
): Promise<{ id: string; summary: EvalSummary | null } | null> {
  const rows = await tx
    .select({ id: moeContentEvals.id, summary: moeContentEvals.summary })
    .from(moeContentEvals)
    .where(
      and(
        eq(moeContentEvals.createdBy, userId),
        eq(moeContentEvals.draftHash, hash),
        inArray(moeContentEvals.status, ["done", "capped", "stopped"]),
        ...(evalId ? [eq(moeContentEvals.id, evalId)] : [])
      )
    )
    .orderBy(desc(moeContentEvals.createdAt))
    .limit(1);
  return rows[0] ? { id: rows[0].id, summary: (rows[0].summary as EvalSummary) ?? null } : null;
}

/**
 * Publish the caller's drafts (all, or `body.keys`) as the next version. With `direct`, publish those values instead:
 * no draft is read or removed and no test runs (a one-click switch, A4: Joshua's decision). Either way it is the same
 * version row, compare-and-swap and announcement, so it shows in Versions and rolls back like any publish. A direct
 * publish that changes nothing writes no version and returns the live one.
 */
export async function publish(
  db: Database,
  redis: Redis | null,
  userId: string,
  body: PublishBody,
  direct?: readonly { key: string; value: unknown }[]
): Promise<PublishOutcome> {
  const refused = await assertCanPublishMoeContent(db, userId);
  if (refused) return refused;
  if (!contentStoreOn()) return { ok: false, status: 409, body: { error: "store_off" } };
  let version = 0;
  let unchanged = false;
  try {
    await db.transaction(async (tx) => {
      // The same per-admin lock as saveDraft (review of PR #915, finding 7): a save that lands while this publish runs
      // waits for it, so publish never reads (and tests, and publishes) a draft set that a save is changing under it.
      await lockAdminDrafts(tx, userId);
      const all = direct ? [] : await draftsOf(tx, userId);
      const rows = direct ?? (body.keys ? all.filter((d) => body.keys!.includes(d.key)) : all);
      const keys = rows.map((r) => r.key);
      const live = await lockLatest(tx, body.expectedVersion, keys);
      if (!rows.length)
        throw new Abort({ ok: false, status: 422, body: { error: "nothing_to_publish" } });
      // A read-only key never goes live from the Bench (R7), from a draft saved before it was read-only or directly.
      if (rows.some((r) => contentKeyMeta(r.key)?.readOnly))
        throw new Abort({ ok: false, status: 422, body: { error: "read_only" } });
      const tested = direct ? [] : testSet(rows, live.overrides);
      if (tested.some((t) => failed(t.tests)))
        throw new Abort({
          ok: false,
          status: 422,
          body: { error: "tests_failed", keys: tested.filter((t) => failed(t.tests)) },
        });
      const next: Overrides = { ...live.overrides };
      const changes: ContentChange[] = [];
      for (const r of rows) {
        const before = liveHashOf(live.overrides, r.key);
        if (r.value === null || r.value === undefined) delete next[r.key];
        else next[r.key] = { v: r.value, base: defaultHash(r.key) };
        const after = liveHashOf(next, r.key);
        if (before !== after) changes.push({ key: r.key, before, after });
      }
      if (direct && !changes.length) {
        version = live.version;
        unchanged = true;
        return;
      }
      const bytes = bytesOf(next);
      if (bytes > VERSION_MAX_BYTES)
        throw new Abort({ ok: false, status: 422, body: { error: "too_large" } });
      const ev = direct ? null : await evalFor(tx, userId, draftSetHash(all), body.evalId);
      version = live.version + 1;
      await insertVersion(
        tx,
        {
          version,
          prevVersion: live.version,
          overrides: next,
          changes,
          note: body.note ?? "",
          evalId: ev?.id ?? null,
          evalSummary: ev?.summary ?? null,
          bytes,
          createdBy: userId,
        },
        keys
      );
      // Only the drafts it published, and only as they stood when publish started.
      if (!direct && keys.length)
        await tx.delete(moeContentDrafts).where(
          and(
            eq(moeContentDrafts.userId, userId),
            inArray(moeContentDrafts.key, keys),
            // now() is the transaction's start on the database's clock: a draft saved after publish began stays.
            lte(moeContentDrafts.updatedAt, sql`now()`)
          )
        );
    });
  } catch (err) {
    if (err instanceof Abort) return err.outcome;
    throw err;
  }
  if (!unchanged) await announceVersion(db, redis, version);
  return { ok: true, version };
}

// ---------------------------------------------------------------------------
// Switches (A4): one click turns a part of Moe on or off for everyone
// ---------------------------------------------------------------------------

/** The switches, each one content key that reads 1 (on) or 0 (off). Not a general flag system: add one here only. */
export const SWITCHES = {
  images: { key: "setting:image.enabled", label: "Image drawing" },
  // 23 Nov: pictures on slides (Moe draws a deck's pictures; the analyst adds them by hand). Off on live, on in staging.
  slidePictures: { key: "setting:slides.pictures.enabled", label: "Pictures on slides" },
  // 27 Nov (deck latency, option A): a deck opens when its slides are written; its polish follows. On in staging only.
  deckEarlyOpen: { key: "setting:slides.early_open", label: "Open decks while they polish" },
  collab: { key: "setting:collab.enabled", label: "Collaboration" },
  // H6: each live turn's box (what Moe knew and did) for Check a run.
  turnBox: { key: "setting:trace.turn_box_live", label: "Live turn box" },
} as const;
export type SwitchId = keyof typeof SWITCHES;

export type SwitchesResponse = {
  liveVersion: number;
  storeOn: boolean;
  switches: { id: SwitchId; label: string; key: string; on: boolean }[];
};

/** Each switch's state as live content has it (an override, else the code default). */
export async function listSwitches(db: Database): Promise<SwitchesResponse> {
  const live = await latestVersion(db);
  return {
    liveVersion: live.version,
    storeOn: contentStoreOn(),
    switches: (Object.keys(SWITCHES) as SwitchId[]).map((id) => {
      const { key, label } = SWITCHES[id];
      const v = key in live.overrides ? live.overrides[key]!.v : defaultOf(key);
      return { id, label, key, on: v === 1 };
    }),
  };
}

/**
 * Flip one switch: a new published version that changes only its key, to an explicit 1 or 0 (never the default, so
 * the switch never depends on what code's default is). Through publish, so it is versioned and can be rolled back.
 */
export function setSwitch(
  db: Database,
  redis: Redis | null,
  userId: string,
  body: { id: SwitchId; on: boolean; expectedVersion: number }
): Promise<PublishOutcome> {
  const { key, label } = SWITCHES[body.id];
  return publish(
    db,
    redis,
    userId,
    { expectedVersion: body.expectedVersion, note: `${label} ${body.on ? "on" : "off"}` },
    [{ key, value: body.on ? 1 : 0 }]
  );
}

export async function rollback(
  db: Database,
  redis: Redis | null,
  userId: string,
  target: number,
  body: RollbackBody
): Promise<PublishOutcome> {
  const refused = await assertCanPublishMoeContent(db, userId);
  if (refused) return refused;
  if (!contentStoreOn()) return { ok: false, status: 409, body: { error: "store_off" } };
  let version = 0;
  let drift: string[] = [];
  try {
    await db.transaction(async (tx) => {
      const copy = await versionOverrides(tx, target);
      if (!copy) throw new Abort({ ok: false, status: 404, body: { error: "no_such_version" } });
      const live = await lockLatest(tx, body.expectedVersion, Object.keys(copy));
      const keys = new Set([...Object.keys(copy), ...Object.keys(live.overrides)]);
      const changes: ContentChange[] = [...keys]
        .map((key) => ({
          key,
          before: liveHashOf(live.overrides, key),
          after: liveHashOf(copy, key),
        }))
        .filter((c) => c.before !== c.after);
      // The restored values pass the contract's hard tests (type, size, no secrets) like any publish (review of PR
      // #915, finding 6): a version stored before a key's type changed, or written by hand, must not go live and crash
      // the code that reads it. The soft tests do not block a rollback; it is the way back from a bad publish. A key
      // the registry no longer has is not tested: nothing reads it.
      const tested = testSet(
        Object.entries(copy)
          .filter(([key]) => contentKeyMeta(key))
          .map(([key, o]) => ({ key, value: o.v })),
        copy
      );
      const hard = tested.filter((t) => hardFailure(t.tests));
      if (hard.length)
        throw new Abort({ ok: false, status: 422, body: { error: "tests_failed", keys: hard } });
      // Say which restored overrides sit on a repo default that changed since they were published.
      drift = Object.entries(copy)
        .filter(([k, o]) => {
          const dh = defaultHash(k);
          return o.base !== null && dh !== null && o.base !== dh;
        })
        .map(([k]) => k);
      version = live.version + 1;
      await insertVersion(
        tx,
        {
          version,
          prevVersion: live.version,
          overrides: copy,
          changes,
          rolledBackFrom: target,
          note: body.note ?? "",
          bytes: bytesOf(copy),
          createdBy: userId,
        },
        keys
      );
    });
  } catch (err) {
    if (err instanceof Abort) return err.outcome;
    throw err;
  }
  await announceVersion(db, redis, version);
  return { ok: true, version, defaultDrift: drift };
}

// ---------------------------------------------------------------------------
// Versions and diff
// ---------------------------------------------------------------------------

export async function listVersions(
  db: Database,
  opts: { before?: number; limit?: number }
): Promise<VersionsResponse> {
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);
  const rows = await db
    .select({
      version: moeContentVersions.version,
      prevVersion: moeContentVersions.prevVersion,
      changes: moeContentVersions.changes,
      rolledBackFrom: moeContentVersions.rolledBackFrom,
      note: moeContentVersions.note,
      evalId: moeContentVersions.evalId,
      evalSummary: moeContentVersions.evalSummary,
      createdBy: moeContentVersions.createdBy,
      createdAt: moeContentVersions.createdAt,
      email: users.email,
      name: users.name,
    })
    .from(moeContentVersions)
    .leftJoin(users, eq(users.id, moeContentVersions.createdBy))
    .where(opts.before !== undefined ? lt(moeContentVersions.version, opts.before) : undefined)
    .orderBy(desc(moeContentVersions.version))
    .limit(limit);
  const live = await latestVersion(db);
  const versions: VersionRow[] = rows.map((r) => ({
    version: r.version,
    prevVersion: r.prevVersion ?? null,
    who: r.createdBy
      ? { id: r.createdBy, email: r.email ?? null, name: r.name?.trim() || null }
      : null,
    at: r.createdAt.toISOString(),
    note: r.note,
    changes: (r.changes ?? []) as ContentChange[],
    evalId: r.evalId ?? null,
    evalSummary: (r.evalSummary as EvalSummary | null) ?? null,
    rolledBackFrom: r.rolledBackFrom ?? null,
  }));
  return { liveVersion: live.version, versions };
}

/** Every key resolved in `a` and in `b`, defaults filled in; only the keys that differ. */
export function diffOverrides(a: Overrides, b: Overrides): DiffResponse["keys"] {
  const keys = new Set([
    ...MOE_CONTENT_KEYS.map((m) => m.key),
    ...Object.keys(a),
    ...Object.keys(b),
  ]);
  const out: DiffResponse["keys"] = [];
  for (const key of keys) {
    const va = key in a ? a[key]!.v : (defaultOf(key) ?? null);
    const vb = key in b ? b[key]!.v : (defaultOf(key) ?? null);
    if (canonicalJSON(va) !== canonicalJSON(vb)) out.push({ key, a: va, b: vb });
  }
  return out;
}

export async function diffVersions(
  db: Database,
  a: number,
  b: number
): Promise<DiffResponse | null> {
  const [oa, ob] = await Promise.all([versionOverrides(db, a), versionOverrides(db, b)]);
  if (!oa || !ob) return null;
  return { a, b, keys: diffOverrides(oa, ob) };
}
