// P2/P3: probe-0's own small Exa client (PROBE-0-BRIEF-2026-09-24.md §7, §12 step 4).
//
// Deliberately not `lib/search-providers/exa.ts` (§4 "Deliberately not reused"): that module
// bakes in 60s/45s timeouts, 2 retries inside post() (:80-99), a highlight query that is always
// the search query (:138), and single-URL reads capped at 10,000 characters that always buy
// highlights ($0.002, :189-190). Probe-0 needs its own timeouts (P2: 15s/1 retry; P3: 20s/1
// retry), a caller-supplied highlight query, batched /contents at 30,000 characters, and no
// highlights on reads. EXCLUDED_DOMAINS and PROXY_URL are copied from that file (lines 13-28,
// 29) so probe-0 matches production's source-quality bar without importing its other defaults.
import { providerKey } from "../moe-next/keys.js";
import { clock } from "./clock.js";

const BASE = "https://api.exa.ai";

// Copied from lib/search-providers/exa.ts:13-28.
const EXCLUDED_DOMAINS = [
  "linkedin.com",
  "facebook.com",
  "instagram.com",
  "x.com",
  "twitter.com",
  "tiktok.com",
  "youtube.com",
  "reddit.com",
  "quora.com",
  "medium.com",
  "pinterest.com",
  "openpr.com",
  "einpresswire.com",
  "issuewire.com",
];
// Copied from lib/search-providers/exa.ts:30 (library proxies and Exa's own library pages).
const PROXY_URL = /\b(libproxy|ezproxy|proxy\.lib)\b|^https?:\/\/(?:www\.)?exa\.ai\/library\//i;

type ExaSearchResultJSON = {
  url: string;
  title?: string;
  publishedDate?: string;
  highlights?: string[];
};
type ExaContentsResultJSON = {
  url?: string;
  title?: string;
  publishedDate?: string;
  text?: string;
};
type ExaStatusJSON = {
  id?: string;
  status?: string;
  error?: { tag?: string; httpStatusCode?: number };
};
type ExaJSON = {
  results?: (ExaSearchResultJSON & ExaContentsResultJSON)[];
  statuses?: ExaStatusJSON[];
  costDollars?: { total?: number };
};

export type FunnelSearchEntry = { query: string; results: { url: string; rank: number }[] };
export type SearchResult = {
  url: string;
  title: string;
  publishedDate?: string;
  highlight: string;
  rank: number;
};
export type SearchResponse = {
  results: SearchResult[];
  costUsd: number;
  ms: number;
  funnel: FunnelSearchEntry;
};

export type ReadResult =
  | { url: string; ok: true; text: string; title?: string; publishedDate?: string }
  | { url: string; ok: false; error: string };
export type ReadBatchResponse = { results: ReadResult[]; costUsd: number; ms: number };

const RETRY_BACKOFF_MS = 1000; // waited on clock.ts's clock: real in a live run, virtual in dry/replay

/** POST with `retries` extra attempts (so `retries: 1` means "try once, retry once more") on a
 *  429, a 5xx, or the request timing out -- exactly the three conditions §7 P2/P3 name. */
async function postJSON(
  path: string,
  body: object,
  timeoutMs: number,
  retries: number
): Promise<ExaJSON> {
  const key = providerKey("exa");
  if (!key) throw new Error("The Exa key is not configured (EXA_API_KEY).");
  for (let attempt = 0; ; attempt++) {
    const isLastAttempt = attempt >= retries;
    let res: Response;
    try {
      res = await fetch(BASE + path, {
        method: "POST",
        headers: { "x-api-key": key, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      // A timeout (AbortSignal) or network failure.
      if (isLastAttempt) throw e instanceof Error ? e : new Error(String(e));
      await clock.sleep(RETRY_BACKOFF_MS);
      continue;
    }
    if ((res.status === 429 || res.status >= 500) && !isLastAttempt) {
      await res.text().catch(() => "");
      await clock.sleep(RETRY_BACKOFF_MS);
      continue;
    }
    const j = (await res.json().catch(() => ({}))) as ExaJSON;
    if (!res.ok) throw new Error(`Exa ${res.status}: ${JSON.stringify(j).slice(0, 300)}`);
    return j;
  }
}

/** A 5-a-second in-process limiter shared by every probe-0 search in this run (§7 P2). Spaces
 *  calls at fixed 1000/perSecond ms intervals rather than a bursty token bucket -- simple and
 *  deterministic to test. Waits on clock.ts's installed clock unless given its own. */
export class RateLimiter {
  private nextSlotMs: number;
  constructor(
    private readonly perSecond: number,
    private readonly now: () => number = clock.now,
    private readonly sleep: (ms: number) => Promise<void> = clock.sleep
  ) {
    this.nextSlotMs = now();
  }
  async acquire(): Promise<void> {
    const intervalMs = 1000 / this.perSecond;
    const nowMs = this.now();
    const slot = Math.max(nowMs, this.nextSlotMs);
    this.nextSlotMs = slot + intervalMs;
    const wait = slot - nowMs;
    if (wait > 0) await this.sleep(wait);
  }
}

const defaultSearchLimiter = new RateLimiter(5);

/** P2: one Exa /search call. `highlightQuery` is the target's field words (§5), deliberately
 *  separate from `query` (the template string) -- see the file header for why. */
export async function exaSearch(
  q: { query: string; highlightQuery: string },
  opts: { limiter?: RateLimiter; timeoutMs?: number; retries?: number } = {}
): Promise<SearchResponse> {
  const limiter = opts.limiter ?? defaultSearchLimiter;
  await limiter.acquire();
  const t0 = Date.now();
  const j = await postJSON(
    "/search",
    {
      query: q.query,
      type: "auto",
      numResults: 10,
      excludeDomains: EXCLUDED_DOMAINS,
      contents: { highlights: { query: q.highlightQuery, maxCharacters: 900 } },
    },
    opts.timeoutMs ?? 15_000,
    opts.retries ?? 1
  );
  const raw = (j.results ?? []).filter((r) => !PROXY_URL.test(r.url));
  const results: SearchResult[] = raw.map((r, i) => ({
    url: r.url,
    title: r.title ?? "",
    publishedDate: r.publishedDate,
    highlight: (r.highlights ?? []).join(" "),
    rank: i + 1,
  }));
  return {
    results,
    costUsd: j.costDollars?.total ?? 0,
    ms: Date.now() - t0,
    funnel: { query: q.query, results: results.map((r) => ({ url: r.url, rank: r.rank })) },
  };
}

/** P3: one batched Exa /contents call, text-only, no highlights (§7). A per-URL `statuses` error
 *  is recorded as a failed read, never thrown -- one bad URL in a batch of ten must not lose the
 *  other nine. */
export async function exaReadBatch(
  urls: string[],
  opts: { timeoutMs?: number; retries?: number } = {}
): Promise<ReadBatchResponse> {
  const t0 = Date.now();
  const j = await postJSON(
    "/contents",
    { urls, text: { maxCharacters: 30_000 }, livecrawlTimeout: 10_000 },
    opts.timeoutMs ?? 20_000,
    opts.retries ?? 1
  );
  // Exa's `statuses` is index-aligned with the request's `urls`; `results` may omit failed ones.
  const byUrl = new Map((j.results ?? []).map((r) => [r.url, r]));
  const results: ReadResult[] = urls.map((url, i) => {
    const status = (j.statuses ?? [])[i];
    const r = byUrl.get(url);
    if (status?.status === "error" || !r) {
      return { url, ok: false, error: status?.error?.tag ?? "NOT_READ" };
    }
    return { url, ok: true, text: r.text ?? "", title: r.title, publishedDate: r.publishedDate };
  });
  return { results, costUsd: j.costDollars?.total ?? 0, ms: Date.now() - t0 };
}

export { EXCLUDED_DOMAINS, PROXY_URL };
