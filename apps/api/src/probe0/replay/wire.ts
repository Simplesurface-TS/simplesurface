// The replay wire (`run --replay <savedRunDir> --live|--dry`, 2026-09-24 reply-room fix, batch
// 3). Mirrors dry/wire.ts's own installDryWire(): replaces globalThis.fetch with a fake that
// NEVER lets an api.exa.ai request reach the network -- every search/read is served from a
// PREVIOUS run's own saved output (funnel.json's searches[] plus pages/index.json + pages/*.txt)
// instead. The two model hosts (fireworks/together) either pass straight through to the real
// fetch (--live: this is a real, real-money re-run of the model steps only) or to dry/wire.ts's
// own scripted model handler (--dry: a no-spend smoke test of the replay plumbing itself). Any
// other host is refused, same as dry mode.
//
// Why: the first paid run (probe0-runs/2026-09-24T18-02-54-901Z-live) filled 0 of 45 values
// because DeepSeek's own reasoning starved every reply of its maxTokens budget (pointer.ts's
// header has the full story) -- the fix bumped maxTokens, but re-verifying it against a REAL
// model needs the exact same pages the failed run already paid Exa for, not a fresh (and newly
// billed) search. Replay re-runs only the model-facing stages (lap-1 pointer, re-pick, lap-2a
// pointer) against those saved pages; the chase is skipped entirely (its searches are model-
// written, so a saved run never has them -- run.ts's own replay branch stops after lap 2a).
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { Source } from "../types.js";
import type { Funnel } from "../outputs.js";
import { dryModelHandler } from "../dry/wire.js";
import { installClock, restoreRealClock, virtualClock } from "../clock.js";

const REPLAY_DUMMY_KEY = "replay-not-a-key";
const ALLOWED_HOSTS = ["api.exa.ai", "api.fireworks.ai", "api.together.xyz"] as const;
type AllowedHost = (typeof ALLOWED_HOSTS)[number];

export type ReplayMode = "dry" | "live";

let installed = false;
let realFetch: typeof fetch | null = null;
let priorKeys: { fireworks?: string; together?: string; exa?: string } = {};
let installedMode: ReplayMode = "dry";

let savedSearchesByQuery = new Map<string, { url: string; rank: number }[]>();
let savedSourcesByUrl = new Map<string, Source>();
let savedRunPagesDir = "";
const pageTextCache = new Map<string, string>();

function loadSavedRun(savedRunDir: string): void {
  const funnelPath = join(savedRunDir, "funnel.json");
  const pagesIndexPath = join(savedRunDir, "pages", "index.json");
  if (!existsSync(funnelPath)) throw new Error(`replay: no funnel.json in ${savedRunDir}`);
  if (!existsSync(pagesIndexPath)) throw new Error(`replay: no pages/index.json in ${savedRunDir}`);
  const funnel = JSON.parse(readFileSync(funnelPath, "utf8")) as Funnel;
  const sources = JSON.parse(readFileSync(pagesIndexPath, "utf8")) as Source[];

  savedSearchesByQuery = new Map();
  for (const s of funnel.searches) {
    // "an identical query string" (§ replay wire): first entry for a given query wins -- in
    // practice every target's own template query is distinct, so this never actually collides.
    if (!savedSearchesByQuery.has(s.query)) savedSearchesByQuery.set(s.query, s.results);
  }
  savedSourcesByUrl = new Map(sources.map((s) => [s.url, s]));
  savedRunPagesDir = join(savedRunDir, "pages");
  pageTextCache.clear();
}

function pageText(sourceId: string): string {
  const cached = pageTextCache.get(sourceId);
  if (cached !== undefined) return cached;
  const path = join(savedRunPagesDir, `${sourceId}.txt`);
  const text = existsSync(path) ? readFileSync(path, "utf8") : "";
  pageTextCache.set(sourceId, text);
  return text;
}

const jsonResponse = (body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

/** Exa /search, replayed: the saved run's own results[] for this exact query (funnel.json), with
 *  title/publishedDate filled in from pages/index.json for whichever of those URLs were also
 *  read -- exa.ts's exaSearch() only reads url/title/publishedDate/highlights off each result. A
 *  query never run in the saved run returns zero results, never an error (this stage never
 *  searches in real life, so "not found" is not a per-URL failure the way an unread /contents URL
 *  is). costDollars.total is always 0 -- a replayed search is never actually billed. */
function handleReplaySearch(body: { query?: string }): Response {
  const query = body.query ?? "";
  const saved = savedSearchesByQuery.get(query) ?? [];
  const results = saved.map(({ url }) => {
    const source = savedSourcesByUrl.get(url);
    const text = source ? pageText(source.id) : "";
    return {
      url,
      title: source?.title ?? "",
      publishedDate: source?.exaPublished ?? undefined,
      // The saved run never kept Exa's own highlight fragment (only the full page text, once
      // read) -- a prefix of the saved page text stands in for it, same fallback dry/wire.ts's
      // own handleSearch() already uses. A result that was never read in the saved run (found by
      // search, but outside the top-2 lap1SearchAndRead chose) has no saved text and gets "".
      highlights: text ? [text.slice(0, 900)] : [],
    };
  });
  return jsonResponse({ results, costDollars: { total: 0 } });
}

/** Exa /contents, replayed: the saved page text/metadata for each requested URL that the saved
 *  run actually read (pages/index.json + pages/<id>.txt); a URL not in that index gets exa.ts's
 *  own "per-URL error" shape (a NOT_FOUND status), exactly as a real Exa response would for a URL
 *  it could not read -- never a thrown error, so one miss in a batch does not fail the rest. */
function handleReplayContents(body: {
  urls?: string[];
  text?: { maxCharacters?: number };
}): Response {
  const urls = body.urls ?? [];
  const maxChars = body.text?.maxCharacters ?? 30_000;
  const results: { url: string; title: string; publishedDate?: string; text: string }[] = [];
  const statuses: { status: string; error?: { tag: string } }[] = [];
  for (const url of urls) {
    const source = savedSourcesByUrl.get(url);
    if (!source) {
      statuses.push({ status: "error", error: { tag: "NOT_FOUND" } });
      continue;
    }
    statuses.push({ status: "success" });
    results.push({
      url: source.url,
      title: source.title,
      publishedDate: source.exaPublished ?? undefined,
      text: pageText(source.id).slice(0, maxChars),
    });
  }
  return jsonResponse({ results, statuses, costDollars: { total: 0 } });
}

async function replayExaHandler(url: string, init: RequestInit | undefined): Promise<Response> {
  const path = new URL(url).pathname;
  const body = init?.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : {};
  if (path === "/search") return handleReplaySearch(body);
  if (path === "/contents") return handleReplayContents(body);
  throw new Error(`replay Exa: unhandled path ${path}`);
}

/** Installs the replay wire for one saved run. `opts.mode` decides what the TWO MODEL HOSTS do
 *  (api.exa.ai's behaviour never depends on it -- always replayed, always free): "live" passes a
 *  model request straight through to the real fetch (captured before this override goes in, so
 *  it can never itself be re-intercepted), spending real money against the caller's own
 *  FIREWORKS_API_KEY/TOGETHER_API_KEY; "dry" routes it to dry/wire.ts's own scripted model
 *  handler instead, a no-spend smoke test of this same plumbing. EXA_API_KEY is never required by
 *  the CLI's own refusal checks (replayed Exa calls need no real key), but exa.ts's own
 *  postJSON() still checks providerKey("exa") before this wire's fetch override ever runs, so a
 *  dummy value is set here regardless of mode -- the same pattern installDryWire() uses. */
export function installReplayWire(savedRunDir: string, opts: { mode: ReplayMode }): void {
  if (installed) return;
  installed = true;
  installedMode = opts.mode;
  // F4: Exa is served from the saved run, so there is nothing to pace -- probe0's own waits run on
  // a virtual clock (clock.ts), in either replay mode.
  installClock(virtualClock());
  realFetch = globalThis.fetch;
  loadSavedRun(savedRunDir);

  priorKeys = {
    fireworks: process.env.FIREWORKS_API_KEY,
    together: process.env.TOGETHER_API_KEY,
    exa: process.env.EXA_API_KEY,
  };
  process.env.EXA_API_KEY = REPLAY_DUMMY_KEY;
  if (opts.mode === "dry") {
    process.env.FIREWORKS_API_KEY = REPLAY_DUMMY_KEY;
    process.env.TOGETHER_API_KEY = REPLAY_DUMMY_KEY;
  }
  // mode === "live": FIREWORKS_API_KEY/TOGETHER_API_KEY are left exactly as the caller set them
  // (runLiveRefusalChecks() already required both to be present before this function is called).

  const capturedRealFetch = realFetch;
  const replayFetch: typeof fetch = async (input, init) => {
    const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const host = new URL(u).hostname;
    if (!(ALLOWED_HOSTS as readonly string[]).includes(host)) {
      throw new Error(`network disabled in replay mode: ${host}`);
    }
    // Hard guard: api.exa.ai is ALWAYS handled here, on every path through this function --
    // structurally, nothing below this branch can ever reach capturedRealFetch for that host.
    if ((host as AllowedHost) === "api.exa.ai") {
      return replayExaHandler(u, init as RequestInit | undefined);
    }
    if (installedMode === "live") {
      return capturedRealFetch(input, init);
    }
    return dryModelHandler(u, init as RequestInit | undefined);
  };
  globalThis.fetch = replayFetch as typeof fetch;
}

/** Test-only: undo installReplayWire() so later tests (or a later real --live refusal check) see
 *  the real fetch and real (absent) keys again. */
export function uninstallReplayWire(): void {
  if (!installed) return;
  installed = false;
  restoreRealClock();
  if (realFetch) globalThis.fetch = realFetch;
  const restore = (name: string, value: string | undefined) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  restore("FIREWORKS_API_KEY", priorKeys.fireworks);
  restore("TOGETHER_API_KEY", priorKeys.together);
  restore("EXA_API_KEY", priorKeys.exa);
  savedSearchesByQuery = new Map();
  savedSourcesByUrl = new Map();
  savedRunPagesDir = "";
  pageTextCache.clear();
}

export function isReplayWireInstalled(): boolean {
  return installed;
}

export { ALLOWED_HOSTS, REPLAY_DUMMY_KEY };
