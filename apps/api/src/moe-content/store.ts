/**
 * The Moe content store's runtime read side. Pure: no I/O. A site wraps today's constant once and calls the getter:
 *
 *   const moeRole = defineText("prompt:agent.MOE_ROLE", MOE_ROLE);
 *   … moeRole() …
 *
 * With no override the getter returns the constant itself, byte for byte.
 *
 * Resolution order (design §3):
 *   1. MOE_CONTENT_STORE=0 gives the default.
 *   2. A key in the scope's drafts gives the draft (null means the default).
 *   3. A key in the scope's snapshot, or the instance's snapshot when there is no scope, gives the override.
 *   4. Anything else gives the default.
 *
 * Values are validated when saved (contract.ts), never on read. This module imports no site module, so sites can
 * import it without a cycle.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { contentKeyMeta } from "@simplesurface/shared";
import { contentHash } from "./hash.js";

/** One published version, as the runtime reads it. `values` holds only the overrides. */
export type Snapshot = {
  version: number;
  values: ReadonlyMap<string, unknown>;
  hashes: ReadonlyMap<string, string>;
};

/**
 * The content scope of one request: the snapshot it is pinned to, and (bench draft requests only) the calling admin's
 * drafts. AsyncLocalStorage carries it through every awaited or post-turn promise the handler starts.
 */
export type ContentScope = {
  snap: Snapshot;
  /** The admin's drafts (a null value = reset to the default), or null outside a draft bench request. */
  drafts: ReadonlyMap<string, unknown> | null;
  /** The admin whose drafts these are. */
  draftOf: string | null;
  /**
   * The derivations that fell back to the defaults in this request because an override or a draft broke them. The
   * entry point records it on the turn's trace (the gate step's content field), so the bench shows why.
   */
  fallbacks?: string[];
  /**
   * The keys this request actually read (B4, 28 Oct 2026): filled by every getter, in memory only, and written with the
   * record's existing `done` row (trace.ts finish), so the Bench can say which keys shaped a run. No I/O. Absent on a
   * scope made for one derivation's fallback, which records nothing.
   */
  read?: Set<string>;
};

export const EMPTY_SNAPSHOT: Snapshot = Object.freeze({
  version: 0,
  values: new Map<string, unknown>(),
  hashes: new Map<string, string>(),
});

const als = new AsyncLocalStorage<ContentScope>();

/** Run `fn` with `scope` as the content scope of everything it awaits or starts. */
export function withContentScope<T>(scope: ContentScope, fn: () => T): T {
  return als.run(scope, fn);
}

/** The scope of the running request, or undefined outside one. */
export function currentScope(): ContentScope | undefined {
  return als.getStore();
}

type Log = { error: (obj: object, msg: string) => void; warn: (obj: object, msg: string) => void };
let log: Log = {
  error: (obj, msg) => console.error(msg, obj),
  warn: (obj, msg) => console.warn(msg, obj),
};
/** The cache wires the server's logger here at boot. */
export function setContentLog(l: Log): void {
  log = l;
}

/** The kill switch: MOE_CONTENT_STORE=0 makes every read the default. Read per call so tests and ops can flip it. */
export function contentStoreOn(): boolean {
  return process.env.MOE_CONTENT_STORE !== "0";
}

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

const defaults = new Map<string, unknown>();

function register(key: string, def: unknown): void {
  if (defaults.has(key)) throw new Error(`moe-content: key defined twice: ${key}`);
  defaults.set(key, def);
}

/** Every default registered so far (every site module loads before listen). */
export function registeredDefaults(): ReadonlyMap<string, unknown> {
  return defaults;
}

/** Test hook: forget one registered default (a test that defines throwaway keys cleans up after itself). */
export function __unregisterForTests(key: string): void {
  defaults.delete(key);
}

// ---------------------------------------------------------------------------
// The instance snapshot (set by cache.ts)
// ---------------------------------------------------------------------------

let instanceSnap: Snapshot = EMPTY_SNAPSHOT;

/** The published snapshot this instance serves. */
export function currentSnapshot(): Snapshot {
  return instanceSnap;
}

/** Swap in a whole snapshot (never single keys). Only the cache, and tests, call this. */
export function setSnapshot(snap: Snapshot): void {
  instanceSnap = snap;
}

/** A scope for a request with no `content` field: pinned to the current snapshot, no drafts. No I/O. */
export function liveScope(): ContentScope {
  return { snap: instanceSnap, drafts: null, draftOf: null, fallbacks: [], read: new Set() };
}

/** Notes `key` as read in the running request's scope (one Set add; nothing outside a scope). */
function noteRead(key: string): void {
  currentScope()?.read?.add(key);
}

/** The keys the running request has read so far, sorted; null outside a scope that records them. */
export function keysReadHere(): string[] | null {
  const read = currentScope()?.read;
  return read ? [...read].sort() : null;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** Resolve `key` against the scope (or the instance), falling back to `def`, and note it as read. */
function resolve<T>(key: string, def: T): T {
  noteRead(key);
  return resolveQuietly(key, def);
}

/** Resolve without noting a read: listing which dynamic keys exist is not reading them. */
function resolveQuietly<T>(key: string, def: T): T {
  if (!contentStoreOn()) return def;
  const scope = currentScope();
  if (scope?.drafts?.has(key)) {
    const d = scope.drafts.get(key);
    return d === null || d === undefined ? def : (d as T);
  }
  const snap = scope ? scope.snap : instanceSnap;
  return snap.values.has(key) ? (snap.values.get(key) as T) : def;
}

/** The value of a registered key in the current scope. Throws for a key no site defined. */
function get<T = unknown>(key: string): T {
  if (!defaults.has(key)) throw new Error(`moe-content: unknown key ${key}`);
  return resolve(key, defaults.get(key) as T);
}

const DEFAULT_SIG = "d";
const draftHashes = new WeakMap<ReadonlyMap<string, unknown>, Map<string, string>>();

/** A short signature of the value `key` resolves to in the current scope, without hashing on the live path. */
function sigOf(key: string): string {
  if (!contentStoreOn()) return DEFAULT_SIG;
  const scope = currentScope();
  if (scope?.drafts?.has(key)) {
    const d = scope.drafts.get(key);
    if (d === null || d === undefined) return DEFAULT_SIG;
    let m = draftHashes.get(scope.drafts);
    if (!m) draftHashes.set(scope.drafts, (m = new Map()));
    let h = m.get(key);
    if (!h) m.set(key, (h = `x${contentHash(d)}`));
    return h;
  }
  const snap = scope ? scope.snap : instanceSnap;
  const h = snap.hashes.get(key);
  return h ? `o${h}` : DEFAULT_SIG;
}

export function defineText(key: string, def: string): () => string {
  register(key, def);
  return () => resolve(key, def);
}

export function defineList(key: string, def: readonly string[]): () => readonly string[] {
  register(key, def);
  return () => resolve(key, def);
}

/**
 * A table of texts. A stored table resolves to `{ ...default, ...stored }` (review of PR #915, finding 6): a table
 * published or drafted without a row the code reads (a row added to the default since, say) gives that row's default
 * instead of `undefined`, which crashed the site that fills it. Only string rows override; a stored value that is not
 * a table at all gives the default. Merged once per stored object.
 */
export function defineTable<T extends Record<string, string>>(key: string, def: T): () => T {
  register(key, def);
  const merged = new WeakMap<object, T>();
  return () => {
    const v = resolve<unknown>(key, def);
    if (v === def) return def;
    if (typeof v !== "object" || v === null || Array.isArray(v)) return def;
    let out = merged.get(v);
    if (!out) {
      const rows = Object.entries(v).filter(([, text]) => typeof text === "string");
      out = { ...def, ...Object.fromEntries(rows) } as T;
      merged.set(v, out);
    }
    return out;
  };
}

/** A model pick. `M` is the site's model-key type (moe-next/models.ts ModelKey); the store holds names only. */
export function defineModel<M extends string>(key: string, def: M): () => M {
  register(key, def);
  return () => resolve(key, def);
}

/**
 * A number setting, clamped to its range at read time, here and only here (review of quickwins, finding 2): a draft or
 * a rolled-back value outside the key's `min`–`max` (shared content.ts metadata) never runs, in a real turn, the dock,
 * an eval arm or a draft file job. A value that is not a finite number gives the default; a fraction is rounded to a
 * whole number (settings are whole numbers). The default itself is returned as it is.
 */
export function defineNumber(key: string, def: number): () => number {
  register(key, def);
  const meta = contentKeyMeta(key);
  const min = meta?.min ?? -Infinity;
  const max = meta?.max ?? Infinity;
  return () => {
    const v = resolve<unknown>(key, def);
    if (v === def) return def;
    if (typeof v !== "number" || !Number.isFinite(v)) return def;
    return Math.min(max, Math.max(min, Math.round(v)));
  };
}

/** The same as defineNumber: the settings' name for it. */
export const defineSetting = defineNumber;

// ---------------------------------------------------------------------------
// Dynamic keys (feat/workflows): `workflow:<id>` and `library:<name>`, created on the bench by name
// ---------------------------------------------------------------------------

/**
 * The repo's seed values of dynamic keys (a workflow or a library skill shipped as a file). Kept apart from
 * `registeredDefaults`, which is exactly the listed keys (reach.test.ts): a dynamic key need not have a default at all.
 */
const dynamicDefaults = new Map<string, unknown>();

/** Seeds a dynamic key with a repo default (the site module is imported by all-sites.ts). */
export function defineDynamic(key: string, def: unknown): void {
  if (dynamicDefaults.has(key) || defaults.has(key))
    throw new Error(`moe-content: key defined twice: ${key}`);
  dynamicDefaults.set(key, def);
}

/** Every dynamic key's repo default. */
export function dynamicDefaultsMap(): ReadonlyMap<string, unknown> {
  return dynamicDefaults;
}

/** Test hook: forget a dynamic default. */
export function __unregisterDynamicForTests(key: string): void {
  dynamicDefaults.delete(key);
}

/**
 * The value of a dynamic key in the current scope (draft, then the pinned snapshot, then the repo default), or null when
 * none has it (never created, or removed: a published null over no default).
 */
export function dynamicValue(key: string): unknown | null {
  const v = resolve<unknown>(key, dynamicDefaults.get(key) ?? null);
  return v === undefined ? null : v;
}

/** Every key of a dynamic kind that has a value in the current scope (`workflow:`, `library:`), sorted. */
export function dynamicKeys(prefix: string): string[] {
  const out = new Set<string>();
  for (const k of dynamicDefaults.keys()) if (k.startsWith(prefix)) out.add(k);
  if (contentStoreOn()) {
    const scope = currentScope();
    const snap = scope ? scope.snap : instanceSnap;
    for (const k of snap.values.keys()) if (k.startsWith(prefix)) out.add(k);
    for (const k of scope?.drafts?.keys() ?? []) if (k.startsWith(prefix)) out.add(k);
  }
  // Listing is not reading: a workflow Moe never opens did not shape the turn.
  return [...out]
    .filter((k) => resolveQuietly<unknown>(k, dynamicDefaults.get(k) ?? null) != null)
    .sort();
}

/** A content hash of what a dynamic key resolves to here ("" when it has no value): a resume's "same definition?". */
export function dynamicSig(key: string): string {
  const v = dynamicValue(key);
  return v === null ? "" : contentHash(v);
}

/** A JSON value (the `rule` kind; v1 has none). */
export function defineJson<T>(key: string, def: T): () => T {
  register(key, def);
  return () => resolve(key, def);
}

/** "{{name}}" substitution only. An unknown name is left as written. */
export function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{([A-Za-z0-9_]+)\}\}/g, (m, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? vars[name] : m
  );
}

// ---------------------------------------------------------------------------
// derive: memo on the keys' resolved values
// ---------------------------------------------------------------------------

const MEMO_PER_NAME = 8;
const memo = new Map<string, Map<string, { out: unknown; fellBack: boolean }>>();
const DEFAULTS_ONLY: ContentScope = {
  snap: EMPTY_SNAPSHOT,
  drafts: null,
  draftOf: null,
};

/**
 * `fn()`, memoised on the value hashes of `keys` in the current scope: a parse of the chat kit runs once per published
 * version (and once per draft set), not once per turn. If `fn` throws on overridden content, the derivation falls back
 * to its defaults and logs moe_content.derive_failed.
 */
export function derive<T>(name: string, keys: readonly string[], fn: () => T): T {
  // A memo hit never runs `fn`, so its getters never note their keys: the derivation's keys are read either way.
  for (const k of keys) noteRead(k);
  const sig = keys.map(sigOf).join("|");
  let m = memo.get(name);
  if (!m) memo.set(name, (m = new Map()));
  const noteFallback = () => {
    const fb = currentScope()?.fallbacks;
    if (fb && !fb.includes(name)) fb.push(name);
  };
  const hit = m.get(sig);
  if (hit) {
    if (hit.fellBack) noteFallback();
    return hit.out as T;
  }
  let out: T;
  let fellBack = false;
  try {
    out = fn();
  } catch (err) {
    if (keys.every((k) => sigOf(k) === DEFAULT_SIG)) throw err;
    log.error({ err, name, keys }, "moe_content.derive_failed");
    fellBack = true;
    noteFallback();
    out = withContentScope(DEFAULTS_ONLY, fn);
  }
  if (m.size >= MEMO_PER_NAME) m.delete(m.keys().next().value as string);
  m.set(sig, { out, fellBack });
  return out;
}

/** Test hook: clear derive's memo. */
export function __clearDeriveMemoForTests(): void {
  memo.clear();
}

// ---------------------------------------------------------------------------
// The `content` facade
// ---------------------------------------------------------------------------

let readyWait: () => Promise<void> = async () => {};
let pinWaitFn: () => Promise<boolean> | null = () => null;
/** The cache wires its "wait for a reload in flight before pinning" here. */
export function setPinWait(fn: () => Promise<boolean> | null): void {
  pinWaitFn = fn;
}
/**
 * Before a request pins its snapshot (scope.ts): null when no reload is in flight, so a real user's request stays
 * synchronous and free; else a wait of at most 1 s, true when the reload landed in time.
 */
export function pendingPin(): Promise<boolean> | null {
  return pinWaitFn();
}
/** The cache wires its "reload in flight" wait here. */
export function setReadyWait(fn: () => Promise<void>): void {
  readyWait = fn;
}

export const content = {
  /** The value of a registered key in the current scope. */
  get,
  /** The published version this request is pinned to (the instance's outside a scope). */
  version(): number {
    return (currentScope()?.snap ?? instanceSnap).version;
  },
  /**
   * Waits up to 1 s for a reload in flight. The orchestrator calls it once per turn, before the first prompt is built,
   * so an instance whose CPU was throttled has already handled a publish message.
   */
  ready(): Promise<void> {
    return readyWait();
  },
};
