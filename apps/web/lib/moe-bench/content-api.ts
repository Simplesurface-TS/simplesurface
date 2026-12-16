/**
 * The bench's calls to the Moe content store (design §6, prefix /admin/moe/bench/content), and the pure helpers the
 * Edit → Publish screens share: which key fills a registry slot, how a draft's change reads in a line, how many
 * contract tests pass. Types come from the shared contract (packages/shared/src/moe/content.ts).
 *
 * Every route is platform-admin only. A 404 means the routes are not on this server yet: the bench still works,
 * read-only, and says so once.
 */

import {
  MOE_NODES,
  contentKeyMeta,
  contentKindOf,
  type ContentKeyRow,
  type ContentKeysResponse,
  type ContentTestResult,
  type ContentValue,
  type DiffResponse,
  type DraftRow,
  type EvalCostDiff,
  type EvalResponse,
  type EvalTurnBody,
  type EvalTurnResponse,
  type MoeSlot,
  type PublishBody,
  type PublishResponse,
  type RollbackBody,
  type StartEvalBody,
  type StartEvalResponse,
  type TestsResponse,
  type TurnContentRecord,
  type VersionsResponse,
} from "@simplesurface/shared";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

import { apiFetch } from "@/lib/api";

import { errorLine } from "./bench-api";

const BASE = "/admin/moe/bench/content";

// ---------------------------------------------------------------------------
// The money effect of a draft set (evals' cost, draft against live)
// ---------------------------------------------------------------------------

const plainUsd = (n: number): string => {
  const a = Math.abs(n);
  return a === 0 ? "$0" : `$${a < 0.01 ? a.toFixed(4) : a.toFixed(3)}`;
};

/** A cost difference with its sign: "+$0.012", "−$0.004", "±$0". */
export function signedUsd(n: number): string {
  if (!Number.isFinite(n) || n === 0) return "±$0";
  return `${n > 0 ? "+" : "−"}${plainUsd(n)}`;
}

/** One turn's cost line: "$0.010 → $0.014 (+$0.004)", or "—" when an arm has not run it. */
export function turnCostWords(live: number | null, draft: number | null): string {
  if (draft === null) return "—";
  if (live === null) return plainUsd(draft);
  return `${plainUsd(live)} → ${plainUsd(draft)} (${signedUsd(draft - live)})`;
}

/**
 * The eval's money line, over the turns both sides ran: "Cost live $0.020 → draft $0.031 over 2 turns (+$0.011,
 * +55%)". Null when no turn has both sides yet.
 */
export function costWords(cost: EvalCostDiff | null | undefined): string | null {
  if (!cost || cost.paired === 0) return null;
  const pct = cost.liveUsd > 0 ? Math.round((cost.deltaUsd / cost.liveUsd) * 100) : null;
  const base = cost.against === "live" ? "live" : "recorded";
  return `Cost ${base} ${plainUsd(cost.liveUsd)} → draft ${plainUsd(cost.draftUsd)} over ${cost.paired} ${
    cost.paired === 1 ? "turn" : "turns"
  } (${signedUsd(cost.deltaUsd)}${pct !== null ? `, ${pct > 0 ? "+" : pct < 0 ? "−" : "±"}${Math.abs(pct)}%` : ""})`;
}
const enc = encodeURIComponent;

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export function getContentKeys(): Promise<ContentKeysResponse> {
  return apiFetch<ContentKeysResponse>(`${BASE}/keys`);
}

/** PUT /drafts/:key: a value, or `reset` to go back to the repo default. A 422 stores nothing (size or a secret). */
export function saveDraft(
  key: string,
  body: { value: ContentValue } | { reset: true }
): Promise<DraftRow> {
  return apiFetch<DraftRow>(`${BASE}/drafts/${enc(key)}`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

async function noBody(p: Promise<unknown>): Promise<void> {
  await p.catch((err: unknown) => {
    // An empty 2xx body fails the JSON read inside apiFetch: that is a success.
    if (err instanceof SyntaxError) return;
    throw err;
  });
}

export function discardDraft(key: string): Promise<void> {
  return noBody(apiFetch<unknown>(`${BASE}/drafts/${enc(key)}`, { method: "DELETE" }));
}

export function discardAllDrafts(): Promise<void> {
  return noBody(apiFetch<unknown>(`${BASE}/drafts`, { method: "DELETE" }));
}

export function runContentTests(): Promise<TestsResponse> {
  return apiFetch<TestsResponse>(`${BASE}/tests`, { method: "POST" });
}

/** One arm of a workflow eval case: how it ended, the step that failed and why, what it spent, what it handed off. */
export type WorkflowEvalArm = {
  status: string;
  failedStep: string | null;
  error: string | null;
  usd: number;
  /** What it handed off (Moe's text, or what a writer would have made), clipped by the server. */
  result: string | null;
};

export type WorkflowEvalReport = {
  cases: { input: unknown; draft: WorkflowEvalArm; live: WorkflowEvalArm }[];
  cost: EvalCostDiff;
};

/**
 * POST /workflow-evals: the admin's draft of a workflow (and every draft it reads) against live, on 1 to 5 cases, each
 * arm of each case held to its share of `capUsd` ($0.05 to $20). Nothing is written anywhere; it spends real money.
 */
export function runWorkflowEval(body: {
  workflowId: string;
  cases: unknown[];
  capUsd: number;
}): Promise<WorkflowEvalReport> {
  return apiFetch<WorkflowEvalReport>(`${BASE}/workflow-evals`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function startContentEval(body: StartEvalBody): Promise<StartEvalResponse> {
  return apiFetch<StartEvalResponse>(`${BASE}/evals`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function getContentEval(id: string): Promise<EvalResponse> {
  return apiFetch<EvalResponse>(`${BASE}/evals/${enc(id)}`);
}

export function postEvalTurn(id: string, body: EvalTurnBody): Promise<EvalTurnResponse> {
  return apiFetch<EvalTurnResponse>(`${BASE}/evals/${enc(id)}/turns`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function stopContentEval(id: string): Promise<void> {
  return noBody(apiFetch<unknown>(`${BASE}/evals/${enc(id)}/stop`, { method: "POST" }));
}

export function publishContent(body: PublishBody): Promise<PublishResponse> {
  return apiFetch<PublishResponse>(`${BASE}/publish`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function listContentVersions(
  opts: { before?: number; limit?: number } = {}
): Promise<VersionsResponse> {
  const q = new URLSearchParams();
  if (opts.before !== undefined) q.set("before", String(opts.before));
  if (opts.limit !== undefined) q.set("limit", String(opts.limit));
  const qs = q.toString();
  return apiFetch<VersionsResponse>(`${BASE}/versions${qs ? `?${qs}` : ""}`);
}

export function diffContentVersions(a: number, b: number): Promise<DiffResponse> {
  return apiFetch<DiffResponse>(`${BASE}/versions/diff?a=${a}&b=${b}`);
}

export function rollbackContent(version: number, body: RollbackBody): Promise<PublishResponse> {
  return apiFetch<PublishResponse>(`${BASE}/versions/${version}/rollback`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** One-click switches (A4): each is one content key, 1 on and 0 off; flipping one publishes a version straight to live. */
export type ContentSwitch = { id: string; label: string; key: string; on: boolean };
export type SwitchesResponse = { liveVersion: number; storeOn: boolean; switches: ContentSwitch[] };

export function getSwitches(): Promise<SwitchesResponse> {
  return apiFetch<SwitchesResponse>(`${BASE}/switches`);
}

export function flipSwitch(body: {
  id: string;
  on: boolean;
  expectedVersion: number;
}): Promise<PublishResponse> {
  return apiFetch<PublishResponse>(`${BASE}/switches`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** What a refused publish or rollback came back as. */
export type PublishRefusal =
  | { kind: "moved"; liveVersion: number; conflicts: string[] }
  | { kind: "tests"; keys: { key: string; tests: ContentTestResult[] }[] }
  | { kind: "store_off" }
  | { kind: "other"; reason: string };

export function publishRefusal(err: unknown): PublishRefusal {
  const e = (err ?? {}) as { status?: number; body?: Record<string, unknown>; message?: string };
  const body = e.body ?? {};
  if (e.status === 409 && body.error === "store_off") return { kind: "store_off" };
  if (e.status === 409)
    return {
      kind: "moved",
      liveVersion: typeof body.liveVersion === "number" ? body.liveVersion : -1,
      conflicts: Array.isArray(body.conflicts) ? (body.conflicts as string[]) : [],
    };
  if (e.status === 422 && Array.isArray(body.keys))
    return { kind: "tests", keys: body.keys as { key: string; tests: ContentTestResult[] }[] };
  return { kind: "other", reason: e.message || "unknown error" };
}

/** True when the content routes are not on this server (404). */
export const routesMissing = (err: unknown): boolean =>
  (err as { status?: number } | null)?.status === 404;

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** "nodeId/slotId" → the key that fills it (and the skill section it shows), from the /keys rows. */
export type SlotKeyRef = { key: string; section?: string };
/** "nodeId/slotId" → every key that fills it (and the skill section it shows), from the /keys rows. */
export type SlotKeyMap = ReadonlyMap<string, readonly SlotKeyRef[]>;

export function slotKeyMap(rows: readonly ContentKeyRow[]): SlotKeyMap {
  const m = new Map<string, SlotKeyRef[]>();
  for (const r of rows)
    for (const s of r.slots) {
      const id = `${s.nodeId}/${s.slotId}`;
      const list = m.get(id) ?? [];
      if (!list.some((x) => x.key === r.key))
        list.push({ key: r.key, ...(s.section ? { section: s.section } : {}) });
      m.set(id, list);
    }
  return m;
}

type SlotWithContent = Pick<MoeSlot, "id"> & {
  content?: { key: string; keys?: readonly string[]; section?: string };
};

/**
 * Every key that fills a slot, main key first: the registry's own (`content.keys` when the slot reads several, such
 * as a model pick per tier or the slide prompt's leaves), else the /keys rows'. Empty for a key-less slot.
 */
export function keysOfSlot(nodeId: string, slot: SlotWithContent, map: SlotKeyMap): SlotKeyRef[] {
  const c = slot.content;
  if (c) {
    const section = c.section ? { section: c.section } : {};
    const all = [c.key, ...(c.keys ?? []).filter((k) => k !== c.key)];
    return all.map((key) => ({ key, ...(key === c.key ? section : {}) }));
  }
  return [...(map.get(`${nodeId}/${slot.id}`) ?? [])];
}

/** The slot's main key, or null for a key-less slot. */
export function keyOfSlot(
  nodeId: string,
  slot: SlotWithContent,
  map: SlotKeyMap
): SlotKeyRef | null {
  return keysOfSlot(nodeId, slot, map)[0] ?? null;
}

/** What a slot can do here: edited (a content slot with a key), read-only scaffold, or content without a key yet. */
export type SlotEditing = "editable" | "scaffold" | "not_yet";

export function slotEditing(
  nodeId: string,
  slot: SlotWithContent & Pick<MoeSlot, "fence">,
  map: SlotKeyMap
): SlotEditing {
  if (slot.fence !== "content") return "scaffold";
  return keyOfSlot(nodeId, slot, map) ? "editable" : "not_yet";
}

/**
 * Whether the server ran a turn on live content though it was sent as a draft turn: the gate row records
 * `content: { version, draft, keys }`. Null when the record says nothing either way (no gate row yet, an older server).
 */
export function draftsUsed(
  steps: readonly { kind: string; input?: unknown; output?: unknown }[] | null
): boolean | null {
  const gate = steps?.find((s) => s.kind === "gate");
  // A TurnContentRecord on the gate step's input (A2); an earlier recording put it on the output.
  type Rec = { content?: Partial<TurnContentRecord> } | null | undefined;
  const c = (gate?.input as Rec)?.content ?? (gate?.output as Rec)?.content;
  return typeof c?.draft === "boolean" ? c.draft : null;
}

/** A dock turn sent as a draft turn (`sentAs`, recorded when it started) that the server ran on live content. */
export function draftTurnRefused(
  sentAs: "draft" | "live" | undefined,
  steps: readonly { kind: string; output?: unknown }[] | null
): boolean {
  return sentAs === "draft" && draftsUsed(steps) === false;
}

/** The rows with a draft. */
export const draftRows = (rows: readonly ContentKeyRow[] | null | undefined): ContentKeyRow[] =>
  (rows ?? []).filter((r) => r.draft);

/** The value a key resolves to now: draft (null = default), else live, else default. */
export function currentValue(row: ContentKeyRow, withDraft = true): unknown {
  if (withDraft && row.draft) return row.draft.value === null ? row.default : row.draft.value;
  return row.live ?? row.default;
}

/** The kind chip word for a key: settings and model picks read as the board's Config. */
export function kindChipOf(key: string): string {
  const k = contentKindOf(key);
  if (k === "setting" || k === "model" || k === "rule") return "config";
  return k ?? "copy";
}

const NODE_LABEL = new Map(MOE_NODES.map((n) => [n.id, n.label]));
export const nodeLabel = (id: string): string => NODE_LABEL.get(id) ?? id;

export function keyLabel(key: string): string {
  return contentKeyMeta(key)?.label ?? key;
}

function asText(v: unknown): string {
  if (typeof v === "string") return v;
  if (v === null || v === undefined) return "";
  return JSON.stringify(v, null, 2);
}

/** Lines of `b` not in `a`, and lines of `a` not in `b` (a light line diff, order kept). */
export type DiffOp = { op: "same" | "add" | "del"; text: string };

/** Past this many items a side, a diff gives up the n × m table and shows the two sides whole. */
export const DIFF_MAX = 3000;

/**
 * A longest-common-subsequence diff of two token lists, in order: repeated and moved items come out right (a set
 * difference loses them). Two tokens match when their `key` is the same (words compare without their spacing); a kept
 * token is `b`'s.
 *
 * Speed (the Bench froze on long texts): each token's key is worked out once and numbered, so the n × m table compares
 * numbers, not strings (the old `same(x, y)` trimmed both strings in every cell: 9 million trims at DIFF_MAX). The
 * common head is matched before the table and left out of it; the walk would match it the same way, so the result is
 * the same diff.
 */
export function lcsDiff(
  A: readonly string[],
  B: readonly string[],
  key: (x: string) => string = (x) => x
): DiffOp[] {
  if (A.length > DIFF_MAX || B.length > DIFF_MAX)
    return [
      ...A.map((text) => ({ op: "del" as const, text })),
      ...B.map((text) => ({ op: "add" as const, text })),
    ];
  const ids = new Map<string, number>();
  const idsOf = (list: readonly string[]) => {
    const out = new Int32Array(list.length);
    list.forEach((t, k) => {
      const kk = key(t);
      let id = ids.get(kk);
      if (id === undefined) ids.set(kk, (id = ids.size));
      out[k] = id;
    });
    return out;
  };
  const a = idsOf(A);
  const b = idsOf(B);
  const out: DiffOp[] = [];
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) {
    out.push({ op: "same", text: B[head]! });
    head += 1;
  }
  const n = a.length - head;
  const m = b.length - head;
  // L[i][j]: the LCS length of A[head + i..] and B[head + j..].
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    const row = L[i]!;
    const below = L[i + 1]!;
    const ai = a[head + i]!;
    for (let j = m - 1; j >= 0; j -= 1)
      row[j] = ai === b[head + j]! ? below[j + 1]! + 1 : Math.max(below[j]!, row[j + 1]!);
  }
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[head + i] === b[head + j]) {
      out.push({ op: "same", text: B[head + j]! });
      i += 1;
      j += 1;
    } else if (L[i + 1]![j]! >= L[i]![j + 1]!) out.push({ op: "del", text: A[head + i++]! });
    else out.push({ op: "add", text: B[head + j++]! });
  }
  while (i < n) out.push({ op: "del", text: A[head + i++]! });
  while (j < m) out.push({ op: "add", text: B[head + j++]! });
  return out;
}

/** A line diff in order (LCS), with the removed and added lines that aren't blank. */
export function lineDiff(
  a: string,
  b: string
): { ops: DiffOp[]; removed: string[]; added: string[] } {
  const ops = lcsDiff(a.split("\n"), b.split("\n"));
  return {
    ops,
    removed: ops.filter((o) => o.op === "del" && o.text.trim()).map((o) => o.text),
    added: ops.filter((o) => o.op === "add" && o.text.trim()).map((o) => o.text),
  };
}

/** Past this many words a side, the diff shows the two replies whole rather than walk an n × m table. */
const WORD_DIFF_MAX = 1500;

/** A word diff in order (LCS): a run of changed words stays one part, and spacing never counts as a match. */
export function wordDiff(a: string, b: string): DiffOp[] {
  // Words with the space before them.
  const A = a.match(/\s*\S+/g) ?? [];
  const B = b.match(/\s*\S+/g) ?? [];
  if (A.length > WORD_DIFF_MAX || B.length > WORD_DIFF_MAX)
    return [
      { op: "del", text: a },
      { op: "add", text: b },
    ];
  const out: DiffOp[] = [];
  for (const o of lcsDiff(A, B, (x) => x.trim())) {
    const last = out[out.length - 1];
    if (last && last.op === o.op) last.text += o.text;
    else out.push({ ...o });
  }
  return out;
}

const CUT = 80;
const clip = (s: string) => (s.length > CUT ? `${s.slice(0, CUT - 1)}…` : s);

/** A number as its key's field shows it: a money key (stored in cents) in dollars, "$4.50"; anything else as is. */
function numberWords(n: unknown, key: string | undefined): string {
  if (n === null || n === undefined) return "default";
  if (typeof n === "number" && key && contentKeyMeta(key)?.unit === "cents")
    return `$${(n / 100).toFixed(2)}`;
  return String(n);
}

/**
 * A draft's change in one line, for the tray and the versions diff: what it adds, drops or sets. With the `key`, a
 * money number reads in dollars ("$4.00 → $4.50"), as its field shows it.
 */
export function changeLine(before: unknown, after: unknown, isReset = false, key?: string): string {
  if (isReset) return "back to the repo default";
  if (typeof before === "number" || typeof after === "number")
    return `${numberWords(before, key)} → ${numberWords(after, key)}`;
  if (
    typeof after === "string" &&
    typeof before === "string" &&
    !after.includes("\n") &&
    !before.includes("\n") &&
    after.length <= CUT &&
    before.length <= CUT
  )
    return `${before || "(empty)"} → ${after || "(empty)"}`;
  if (Array.isArray(after) || (after && typeof after === "object")) {
    const b = (before ?? {}) as Record<string, unknown>;
    const a = after as Record<string, unknown>;
    const changed = Object.keys(a).filter((k) => asText(a[k]) !== asText(b[k]));
    return changed.length === 0
      ? "no change"
      : `${changed.length} ${changed.length === 1 ? "entry" : "entries"} changed (${clip(changed.join(", "))})`;
  }
  const { removed, added } = lineDiff(asText(before), asText(after));
  const same = (x: string[], y: string[]) => [...x].sort().join("\n") === [...y].sort().join("\n");
  if (added.length && removed.length && same(added, removed))
    return `moves "${clip(added[0]!.trim())}"`;
  if (added.length && !removed.length) return `adds "${clip(added[0]!.trim())}"`;
  if (removed.length && !added.length) return `drops "${clip(removed[0]!.trim())}"`;
  if (added.length) return `changes "${clip(removed[0]!.trim())}" to "${clip(added[0]!.trim())}"`;
  return "no change";
}

/** Contract test tallies: failing tests turn Publish off; warnings don't. */
export function testTally(keys: readonly { tests: readonly ContentTestResult[] }[]) {
  let total = 0;
  let passed = 0;
  let failed = 0;
  let warned = 0;
  for (const k of keys)
    for (const t of k.tests) {
      total += 1;
      if (t.ok) passed += 1;
      else failed += 1;
      if (t.warn) warned += 1;
    }
  return { total, passed, failed, warned };
}

/** Where the drafts' own stored tests stand, as the tray's status column says it. */
export function draftStatus(row: ContentKeyRow): "not tested" | "tests pass" | string {
  const tests = row.draft?.tests ?? [];
  if (tests.length === 0) return "not tested";
  const failed = tests.filter((t) => !t.ok).length;
  return failed === 0 ? "tests pass" : `${failed} ${failed === 1 ? "test fails" : "tests fail"}`;
}

// ---------------------------------------------------------------------------
// The page's one view of the store: keys, drafts, the editor that is open
// ---------------------------------------------------------------------------

export type ContentStoreStatus = "loading" | "ready" | "missing" | "error";

/** The editor the bench has open: a key (and the skill section to scroll to), from the inspector or the tray. */
export type OpenEditor = { key: string; section?: string; nonce: number };

export function useContentStore(enabled: boolean) {
  const [status, setStatus] = useState<ContentStoreStatus>("loading");
  const [data, setData] = useState<ContentKeysResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Keys a refused publish named: someone else published them since the drafts were based. */
  const [conflicts, setConflicts] = useState<ReadonlySet<string>>(new Set());
  const [editor, setEditor] = useState<OpenEditor | null>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await getContentKeys();
      setData(res);
      setStatus("ready");
      setError(null);
    } catch (err) {
      if (routesMissing(err)) {
        setStatus("missing");
        setData(null);
      } else {
        setStatus("error");
        setError(errorLine(err, "Could not load the content keys."));
      }
    }
  }, []);

  useEffect(() => {
    if (enabled) void refresh();
  }, [enabled, refresh]);

  const save = useCallback(
    async (key: string, body: { value: ContentValue } | { reset: true }) => {
      const row = await saveDraft(key, body);
      setConflicts((c) => {
        if (!c.has(key)) return c;
        const n = new Set(c);
        n.delete(key);
        return n;
      });
      await refresh();
      return row;
    },
    [refresh]
  );

  // A discarded draft closes its open editor (wherever it was opened from): left open, it would still hold the
  // discarded text and offer to save it again.
  const discard = useCallback(
    async (key: string) => {
      await discardDraft(key);
      setEditor((e) => (e?.key === key ? null : e));
      await refresh();
    },
    [refresh]
  );

  const discardAll = useCallback(async () => {
    await discardAllDrafts();
    setEditor(null);
    await refresh();
  }, [refresh]);

  const openEditor = useCallback((key: string, section?: string) => {
    setEditor((e) => ({ key, ...(section ? { section } : {}), nonce: (e?.nonce ?? 0) + 1 }));
  }, []);
  const closeEditor = useCallback(() => setEditor(null), []);

  const rows = data?.keys ?? null;
  const drafts = useMemo(() => draftRows(rows), [rows]);
  const slotKeys = useMemo(() => slotKeyMap(rows ?? []), [rows]);
  const rowOf = useCallback((key: string) => rows?.find((r) => r.key === key) ?? null, [rows]);

  return {
    status,
    error,
    data,
    drafts,
    slotKeys,
    rowOf,
    conflicts,
    setConflicts,
    editor,
    openEditor,
    closeEditor,
    refresh,
    save,
    discard,
    discardAll,
  };
}

export type ContentStore = ReturnType<typeof useContentStore>;

/** The bench page's store, for the inspector deep in the map. Null off the bench page: everything stays read-only. */
export const ContentStoreContext = createContext<ContentStore | null>(null);
export const useContentStoreContext = (): ContentStore | null => useContext(ContentStoreContext);

/** Publish is on only when every draft has been tested and none fails (warnings don't count), with the store on. */
/**
 * Why Publish is off, or null when it is on. Off with the store off or no drafts; while a draft needs review (live
 * changed under it, or a refused publish named it: keeping it on the new live, or re-saving it, clears both); and
 * until every draft has been tested and none fails (warnings don't count).
 */
export function publishBlock(
  store: Pick<ContentStore, "data" | "drafts"> & { conflicts?: ReadonlySet<string> }
): "no_permission" | "store_off" | "no_drafts" | "review" | "tests" | null {
  // A3: only people with the publish permission publish; everyone with Bench access drafts, tests and runs evals.
  if (store.data?.canPublish === false) return "no_permission";
  if (!store.data?.storeOn) return "store_off";
  if (store.drafts.length === 0) return "no_drafts";
  const conflicts = store.conflicts ?? new Set<string>();
  if (store.drafts.some((r) => needsReview(r, conflicts))) return "review";
  const tested = store.drafts.every(
    (r) => (r.draft?.tests.length ?? 0) > 0 && r.draft!.tests.every((t) => t.ok)
  );
  return tested ? null : "tests";
}

export function canPublish(
  store: Pick<ContentStore, "data" | "drafts"> & { conflicts?: ReadonlySet<string> }
): boolean {
  return publishBlock(store) === null;
}

/** A draft that must be reviewed before Publish: live changed under it, or a refused publish named it. */
export function needsReview(row: ContentKeyRow, conflicts: ReadonlySet<string>): boolean {
  return !!row.draft && (row.draft.changedLive || conflicts.has(row.key));
}

/** The draft set a dialog showed, as the server must still have it: key and when it was saved. */
export const draftSignature = (rows: readonly ContentKeyRow[]): string =>
  rows
    .filter((r) => r.draft)
    .map((r) => `${r.key}@${r.draft!.updatedAt}`)
    .sort()
    .join("|");
