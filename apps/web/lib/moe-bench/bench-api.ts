/**
 * The bench's calls to the API. Admin routes under /admin/moe/bench,
 * plus the one existing route the bench needs that has no helper
 * (workspace create, run cancel) and the file download helper.
 *
 * Types come from the shared contract (packages/shared/src/moe/bench.ts).
 */

import {
  MOE_EDGES,
  MOE_LANES,
  MOE_NODE_TYPES,
  MOE_NODES,
  MOE_STAGES,
  type BenchBatchSummary,
  type BenchBoxTurnsResponse,
  type BenchChatResponse,
  type BenchEvalDraftResponse,
  type BenchGradeRequest,
  type BenchGradeResponse,
  type BenchJobResponse,
  type BenchRegistryModel,
  type BenchRegistryResponse,
  type BenchRegistryRole,
  type BenchResultRow,
  type BenchRunListItem,
  type BenchRunsResponse,
  type BenchSet,
  type BenchStepResponse,
  type BenchStepsResponse,
  type BenchTurnBoxResponse,
  type TraceStep,
  type Workspace,
  type MoeEdge,
  type MoeNode,
  type MoeNodeType,
} from "@simplesurface/shared";

import {
  API_URL,
  ApiUnreachableError,
  apiDownloadDocument,
  apiFetch,
  getActiveClerkToken,
} from "@/lib/api";
import { fetchSessions } from "@/lib/sessions-api";

/** A set as the list route returns it: a summary; `cases` and `turns` are counts. */
export type BenchSetSummary = Pick<BenchSet, "id" | "version" | "title"> & {
  cases: number;
  turns: number;
  /** The content key that holds the set, when it is edited on the bench (Edit set, draft → publish). */
  contentKey?: string;
};

/** The whole-conversation evals run before every bench publish and release. */
export const GOLDEN_SET_ID = "golden-conversations";

/** The server asked the bench to slow down (429). */
export const RATE_LIMITED =
  "The server asked the bench to slow down for a moment. Try again in a few seconds.";

/** A 429 from the API. */
export const isRateLimited = (err: unknown): boolean =>
  (err as { status?: number } | null)?.status === 429;

/** How long a 429 asks to wait (ms), else `fallback`: the Retry-After header or the limiter's own words. */
export function retryAfter(err: unknown, fallback = 30_000): number {
  const ms = (err as { retryAfterMs?: unknown } | null)?.retryAfterMs;
  return typeof ms === "number" && Number.isFinite(ms) && ms >= 0 ? Math.max(ms, 500) : fallback;
}

/** What `error` + `status` of a failed call say, in a plain line. Never swallowed, never retried. */
export function errorLine(err: unknown, fallback = "Something went wrong."): string {
  if (err instanceof ApiUnreachableError) return err.message;
  const e = err as { status?: number; message?: string; body?: unknown } | null;
  const message = err instanceof Error ? err.message : "";
  if (e?.status === 429) return RATE_LIMITED;
  if (e?.status === 403 || message === "admin_required") return "This page is for platform admins.";
  if (message === "active_org_required") {
    return "Your sign-in has no active organization, so a bench workspace cannot be created. Pick an organization in the org switcher, reload this page, and send again.";
  }
  if (message === "trace_off") {
    return "The turn record is switched off on this server (MOE_TRACE is not set), so nothing can be graded.";
  }
  // The API's catch-all code ("error", or "HTTP 500" when there is no body) says nothing: the server's own words, or
  // the caller's line with the status.
  if (!message || message === "error" || /^HTTP \d+$/.test(message)) {
    const said = (e?.body as { message?: unknown } | null | undefined)?.message;
    if (typeof said === "string" && said.trim()) return said.trim();
    return e?.status ? `${fallback} (HTTP ${e.status})` : fallback;
  }
  return message;
}

/** The size of one page of the runs list (first load, and each "Show older"). */
export const RUNS_PAGE = 50;

/**
 * GET /admin/moe/bench/runs, newest first. `before` (an ISO time: the oldest `startedAt` already shown) reads the page
 * behind it, so evidence older than the first page stays reachable. The page includes the turn at `before` itself;
 * `mergeRuns` drops the repeat.
 */
export function listBenchRuns(limit = RUNS_PAGE, before?: string): Promise<BenchRunsResponse> {
  const qs = new URLSearchParams({ limit: String(limit) });
  if (before) qs.set("before", before);
  return apiFetch<BenchRunsResponse>(`/admin/moe/bench/runs?${qs.toString()}`);
}

/** The runs a list holds plus a page read later: one row per turn (the newer read wins), newest first. */
export function mergeRuns(fresh: BenchRunListItem[], kept: BenchRunListItem[]): BenchRunListItem[] {
  const seen = new Set<string>();
  const out: BenchRunListItem[] = [];
  for (const run of [...fresh, ...kept]) {
    const key = `${run.runId}:${run.roundId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(run);
  }
  return out.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
}

/**
 * GET /admin/moe/bench/runs, filtered (the new Bench's Check a run, B4): `bench` keeps bench workspaces only (eval arms
 * out), `since` a window, `key` the turns that read a content key, `round` one turn.
 */
export function findBenchRuns(q: {
  limit?: number;
  bench?: boolean;
  since?: Date;
  key?: string;
  round?: string;
}): Promise<BenchRunsResponse> {
  const qs = new URLSearchParams({ limit: String(q.limit ?? 50) });
  if (q.bench) qs.set("bench", "1");
  if (q.since) qs.set("since", q.since.toISOString());
  if (q.key) qs.set("key", q.key);
  if (q.round) qs.set("round", q.round);
  return apiFetch<BenchRunsResponse>(`/admin/moe/bench/runs?${qs.toString()}`);
}

/**
 * GET /admin/moe/bench/runs/:runId/steps/:seq?roundId= — one row whole (its prompt, reply and tool result, which the
 * polled reads leave out). The row's record: `runId` is the chat (moe_runs id), `roundId` the record's round.
 */
export async function getBenchStep(
  runId: string,
  roundId: string,
  seq: number
): Promise<TraceStep> {
  const res = await apiFetch<BenchStepResponse>(
    `/admin/moe/bench/runs/${encodeURIComponent(runId)}/steps/${seq}?roundId=${encodeURIComponent(roundId)}`
  );
  return res.step;
}

/** Why a bench read found nothing, in plain words: a 404 on live is also what a chat outside a bench workspace gives. */
export const NOT_A_BENCH_CHAT =
  "Nothing recorded for that here. On the live service the bench opens bench chats only (a workspace named “bench …”).";

export function getBenchSteps(
  runId: string,
  opts: { roundId?: string | null; after?: number } = {}
): Promise<BenchStepsResponse> {
  const qs = new URLSearchParams();
  if (opts.roundId) qs.set("roundId", opts.roundId);
  if (opts.after !== undefined) qs.set("after", String(opts.after));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return apiFetch<BenchStepsResponse>(
    `/admin/moe/bench/runs/${encodeURIComponent(runId)}/steps${suffix}`
  );
}

/**
 * GET /admin/moe/bench/jobs/:jobId — a file job's, an offer's or a filing's (`fil-…`) whole record: its file_jobs rows,
 * every record about it with their steps, and its lineage. 404 when nothing of that id was recorded.
 */
export function getBenchJob(
  jobId: string,
  opts: { after?: ReadonlyMap<string, number> } = {}
): Promise<BenchJobResponse> {
  // `after=<recordId>:<seq>,…`: per record, only the rows past the ones the client has.
  const after = opts.after ? [...opts.after].map(([id, seq]) => `${id}:${seq}`).join(",") : "";
  const qs = after ? `?after=${encodeURIComponent(after)}` : "";
  return apiFetch<BenchJobResponse>(`/admin/moe/bench/jobs/${encodeURIComponent(jobId)}${qs}`);
}

/** What the chat read can carry besides the chat: the bench's one poll (see BenchChatResponse.steps / .job). */
/** H6: one turn's box: what Moe knew, what it did, the claim mismatches (any chat, a live one included). */
export function getTurnBox(runId: string, roundId: string): Promise<BenchTurnBoxResponse> {
  return apiFetch<BenchTurnBoxResponse>(
    `/admin/moe/bench/runs/${encodeURIComponent(runId)}/turns/${encodeURIComponent(roundId)}/box`
  );
}

/** H6: a chat's turns that kept a box, oldest first (Check a run's turn picker). */
export function getBoxTurns(chatId: string): Promise<BenchBoxTurnsResponse> {
  return apiFetch<BenchBoxTurnsResponse>(
    `/admin/moe/bench/chats/${encodeURIComponent(chatId)}/boxes`
  );
}

/** H6: "Make an eval from this turn": the turn as a new case in your draft of the golden conversations. */
export function makeEvalDraft(runId: string, roundId: string): Promise<BenchEvalDraftResponse> {
  return apiFetch<BenchEvalDraftResponse>(
    `/admin/moe/bench/runs/${encodeURIComponent(runId)}/turns/${encodeURIComponent(roundId)}/eval-draft`,
    { method: "POST", body: JSON.stringify({}) }
  );
}

export type ChatExtras = {
  steps?: { roundId: string; after?: number };
  job?: { jobId: string; after?: ReadonlyMap<string, number> };
};

/**
 * GET /admin/moe/bench/chats/:chatId (the moe_runs id) — the chat's traced turns, its other records and its jobs; with
 * `extras`, also a round's steps and a job's read, so the bench polls with one request.
 */
export function getBenchChat(chatId: string, extras: ChatExtras = {}): Promise<BenchChatResponse> {
  const qs = new URLSearchParams();
  if (extras.steps) {
    qs.set("steps", extras.steps.roundId);
    if (extras.steps.after !== undefined) qs.set("after", String(extras.steps.after));
  }
  if (extras.job) {
    qs.set("job", extras.job.jobId);
    const after = extras.job.after
      ? [...extras.job.after].map(([id, seq]) => `${id}:${seq}`).join(",")
      : "";
    if (after) qs.set("jobAfter", after);
  }
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return apiFetch<BenchChatResponse>(
    `/admin/moe/bench/chats/${encodeURIComponent(chatId)}${suffix}`
  );
}

/**
 * The registry the map draws: `BenchRegistryResponse` (the shared contract for GET /admin/moe/bench/registry), except
 * that the environment is `null` when the API did not supply it (the inspector then says "environment unknown"), and
 * it says where the table came from.
 */
export type BenchRegistry = Omit<BenchRegistryResponse, "environment"> & {
  environment: BenchRegistryResponse["environment"] | null;
  /** "api" when the route answered; "static" when this page's own copy of the same table stands in. */
  source: "api" | "static";
};

/** The page's own copy of the table (`packages/shared/src/moe/nodes.ts`): the fallback, and the same data the API serves. */
export function staticRegistry(): BenchRegistry {
  return {
    stages: MOE_STAGES,
    lanes: MOE_LANES,
    nodes: MOE_NODES,
    edges: MOE_EDGES,
    environment: null,
    source: "static",
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";

function namedRows(v: unknown): { id: string | number; name: string }[] | null {
  if (!Array.isArray(v) || v.length === 0) return null;
  const out: { id: string | number; name: string }[] = [];
  for (const r of v) {
    if (!isRecord(r) || !isStr(r.name) || !(isStr(r.id) || typeof r.id === "number")) return null;
    out.push({ id: r.id, name: r.name });
  }
  return out;
}

/**
 * The environment, or null when it is not one. A role's pick is model, label and host: host is null when none is
 * live, and a server that predates label is read with the model key as its name.
 */
function parseEnvironment(raw: unknown): BenchRegistryResponse["environment"] | null {
  if (!isRecord(raw) || !isRecord(raw.tools) || !isRecord(raw.flags) || !isRecord(raw.tiers)) {
    return null;
  }
  const tiers = {} as BenchRegistryResponse["environment"]["tiers"];
  for (const tier of ["casual", "serious"] as const) {
    const roles = raw.tiers[tier];
    if (!isRecord(roles)) return null;
    const resolved: Record<string, BenchRegistryModel> = {};
    for (const [role, m] of Object.entries(roles)) {
      if (!isRecord(m) || !isStr(m.model)) return null;
      if (m.host !== null && m.host !== undefined && !isStr(m.host)) return null;
      if (m.label !== undefined && !isStr(m.label)) return null;
      resolved[role] = {
        model: m.model,
        label: isStr(m.label) ? m.label : m.model,
        host: isStr(m.host) ? m.host : null,
      };
    }
    tiers[tier] = resolved as Record<BenchRegistryRole, BenchRegistryModel>;
  }
  return {
    tools: { xlsx: raw.tools.xlsx === true },
    flags: { trace: raw.flags.trace === true, bench: raw.flags.bench === true },
    tiers,
  };
}

/** A served node's slots, keeping only those with a string id, kind and path (and dropping a malformed line range). */
function servedSlots(raw: unknown[]): MoeNode["slots"] {
  const out: MoeNode["slots"][number][] = [];
  for (const s of raw) {
    if (!isRecord(s) || !isStr(s.id) || !isStr(s.kind) || !isStr(s.path)) continue;
    const lines =
      Array.isArray(s.lines) &&
      s.lines.length === 2 &&
      s.lines.every((n) => typeof n === "number" && Number.isFinite(n))
        ? (s.lines as unknown as readonly [number, number])
        : undefined;
    const { lines: _drop, ...rest } = s;
    out.push({ ...(rest as unknown as MoeNode["slots"][number]), ...(lines ? { lines } : {}) });
  }
  return out;
}

/** The route's body as a registry, or null when it is not one (the page then draws its own table). */
function parseRegistry(raw: unknown): BenchRegistry | null {
  if (!isRecord(raw)) return null;
  const stages = namedRows(raw.stages);
  const lanes = namedRows(raw.lanes);
  if (!stages || !lanes || !Array.isArray(raw.nodes) || !Array.isArray(raw.edges)) return null;
  if (raw.nodes.length === 0) return null;
  const types = new Set<string>(MOE_NODE_TYPES.map((t) => t.id));
  const staticById = new Map(MOE_NODES.map((n) => [n.id, n]));
  const nodes: MoeNode[] = [];
  for (const n of raw.nodes) {
    if (
      !isRecord(n) ||
      !isStr(n.id) ||
      typeof n.stage !== "number" ||
      !isStr(n.lane) ||
      !isStr(n.label) ||
      !isStr(n.path) ||
      !isStr(n.what) ||
      typeof n.records !== "boolean"
    ) {
      return null;
    }
    // A server older than this page serves no type and no slots: this page's own table fills them in by id.
    const own = staticById.get(n.id);
    const type: MoeNodeType = types.has(n.type as string)
      ? (n.type as MoeNodeType)
      : (own?.type ?? "other");
    const slots = Array.isArray(n.slots) ? servedSlots(n.slots) : (own?.slots ?? []);
    nodes.push({ ...(n as unknown as MoeNode), type, slots });
  }
  for (const e of raw.edges) {
    if (
      !isRecord(e) ||
      !isStr(e.from) ||
      !isStr(e.to) ||
      (e.kind !== "flow" && e.kind !== "loop")
    ) {
      return null;
    }
  }
  return {
    stages: stages as unknown as BenchRegistryResponse["stages"],
    lanes: lanes as unknown as BenchRegistryResponse["lanes"],
    nodes,
    edges: raw.edges as MoeEdge[],
    environment: parseEnvironment(raw.environment),
    source: "api",
  };
}

/**
 * GET /admin/moe/bench/registry. Until that route is live (a 404) and whenever it cannot be read, the page's own copy
 * of the same table stands in, with no environment ("environment unknown" in the inspector). Never throws: the map
 * must draw with the API down.
 */
export async function getBenchRegistry(): Promise<BenchRegistry> {
  try {
    const raw = await apiFetch<unknown>("/admin/moe/bench/registry");
    return parseRegistry(raw) ?? staticRegistry();
  } catch {
    return staticRegistry();
  }
}

export async function listBenchSets(): Promise<BenchSetSummary[]> {
  const res = await apiFetch<{ sets: BenchSetSummary[] }>("/admin/moe/bench/sets");
  return res.sets;
}

/** One set with its expectations; `content: "draft"` reads a stored set (golden-conversations) as your draft has it. */
export function getBenchSet(setId: string, content?: "draft"): Promise<BenchSet> {
  return apiFetch<BenchSet>(
    `/admin/moe/bench/sets/${encodeURIComponent(setId)}${content ? `?content=${content}` : ""}`
  );
}

/** A fixture's bytes (GET /admin/moe/bench/fixtures/:id), as a File to upload into a case workspace. */
export async function fetchBenchFixture(id: string): Promise<File> {
  const url = `${API_URL}/admin/moe/bench/fixtures/${encodeURIComponent(id)}`;
  const get = (bearer: string | null) =>
    fetch(url, { headers: bearer ? { Authorization: `Bearer ${bearer}` } : {} });
  const first = (await getActiveClerkToken()) ?? "";
  let res = await get(first);
  if (res.status === 401 && first) {
    // The token expired mid-set: one retry with a new one.
    const renewed = await getActiveClerkToken({ fresh: true });
    if (renewed && renewed !== first) res = await get(renewed);
  }
  if (!res.ok) throw new Error(`The fixture ${id} could not be read (HTTP ${res.status}).`);
  const blob = await res.blob();
  return new File([blob], id, { type: res.headers.get("content-type") ?? blob.type });
}

export function gradeBenchTurn(body: BenchGradeRequest): Promise<BenchGradeResponse> {
  return apiFetch<BenchGradeResponse>("/admin/moe/bench/grade", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function listBenchBatches(setId: string): Promise<BenchBatchSummary[]> {
  const res = await apiFetch<{ batches: BenchBatchSummary[] }>(
    `/admin/moe/bench/batches?setId=${encodeURIComponent(setId)}`
  );
  return res.batches;
}

export async function listBenchResults(batchId: string): Promise<BenchResultRow[]> {
  const res = await apiFetch<{ results: BenchResultRow[] }>(
    `/admin/moe/bench/results?batchId=${encodeURIComponent(batchId)}`
  );
  return res.results;
}

/** POST /workspaces. The admin becomes its owner; 400 `active_org_required` when the session has no active org. */
export function createBenchWorkspace(name: string): Promise<{ id: string }> {
  return apiFetch<{ id: string }>("/workspaces", {
    method: "POST",
    body: JSON.stringify({ name }),
  });
}

/** Every bench workspace's name starts with this; the dock lists and renames only such workspaces. */
export const BENCH_PREFIX = "bench ";

/** `bench 2026-10-21 14:32`, local time: the name of a fresh bench workspace. */
export function freshBenchName(now: Date = new Date()): string {
  const p = (v: number) => String(v).padStart(2, "0");
  return `${BENCH_PREFIX}${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}:${p(now.getMinutes())}`;
}

/** A typed name with the "bench " prefix enforced; null when nothing is left of it. */
export function withBenchPrefix(typed: string): string | null {
  const rest = typed
    .trim()
    .replace(/^bench\s*/i, "")
    .trim();
  return rest ? `${BENCH_PREFIX}${rest}` : null;
}

/** GET /workspaces (the list the dashboard uses), kept to the bench ones, newest first. */
export async function listBenchWorkspaces(): Promise<Workspace[]> {
  const all = await apiFetch<Workspace[]>("/workspaces");
  return all
    .filter((w) => w.name.startsWith(BENCH_PREFIX) && w.status !== "archived")
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
}

/** PATCH /workspaces/:id. */
export function renameBenchWorkspace(id: string, name: string): Promise<unknown> {
  return apiFetch<unknown>(`/workspaces/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ name }),
  });
}

/** What a bench workspace holds that Moe will see: its documents (files and reports) and its chats/runs. */
export async function getBenchWorkspaceCounts(
  workspaceId: string
): Promise<{ files: number; chats: number }> {
  const [docs, sessions] = await Promise.all([
    apiFetch<unknown[]>(`/workspaces/${encodeURIComponent(workspaceId)}/documents`),
    fetchSessions(workspaceId, { limit: 200 }),
  ]);
  return { files: docs.length, chats: sessions.runs.length };
}

/** POST /workspaces/:ws/moe/run/:runId/cancel. */
export async function cancelBenchRun(workspaceId: string, runId: string): Promise<void> {
  await apiFetch<unknown>(
    `/workspaces/${encodeURIComponent(workspaceId)}/moe/run/${encodeURIComponent(runId)}/cancel`,
    { method: "POST" }
  ).catch((err: unknown) => {
    // An empty 2xx body fails the JSON read inside apiFetch; that is a successful cancel.
    if (err instanceof SyntaxError) return;
    throw err;
  });
}

/** Download a workspace document: bytes → blob → object URL → <a download>. */
export async function downloadBenchDocument(
  workspaceId: string,
  documentId: string,
  fileName: string
): Promise<void> {
  const bytes = await apiDownloadDocument(workspaceId, documentId);
  const url = URL.createObjectURL(new Blob([bytes]));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function formatUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd === 0) return "$0";
  return `$${usd < 0.01 ? usd.toFixed(4) : usd.toFixed(3)}`;
}

export function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0 ms";
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
}
