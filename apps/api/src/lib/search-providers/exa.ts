// Exa: web search that returns query-relevant passages, and page reads. Exa reports each call's cost; we record it.
import { createHash } from "node:crypto";

import { providerKey } from "../../moe-next/keys.js";
import { opsLog } from "../ops-log.js";
import { alertFounder } from "../founder-alerts.js";
import { defineNumber } from "../../moe-content/store.js";
import { defineRegexRule, defineWordsRule } from "../../moe-content/rules.js";
import type { SearchProvider, SearchOutcome, DeepReadOutcome } from "./types.js";

const BASE = "https://api.exa.ai";

// Sources an analyst would not accept, excluded at search time: social media and user posts, press-release mills.
// (A search that names its own `sites` is left alone.) Links the reader cannot check are dropped from results:
// library-proxy links (a university's paywall mirror of another page) and Exa's own library pages (exa.ai/library/…,
// returned for the "publication" and "company" categories: a title and topics, no text and no link to the original).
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
const PROXY_URL = /\b(libproxy|ezproxy|proxy\.lib)\b|^https?:\/\/(?:www\.)?exa\.ai\/library\//i;

// content/quickwins: the search's and the read's settings and rules (tool.search, tool.read). Each is read once a call.
const excludedDomains = defineWordsRule("rule:search.EXCLUDED_DOMAINS", EXCLUDED_DOMAINS);
/** The excluded-domains rule as it stands: gather reads it as a label (low quality), not a filter. */
export const searchExcludedDomains = excludedDomains;
const proxyUrl = defineRegexRule("rule:search.PROXY_URL", PROXY_URL);
const searchResults = defineNumber("setting:search.results", 6);
/** The longest passage a search result gives: Exa's highlight and the search tool's clip (tools.ts) alike. */
export const searchHighlightChars = defineNumber("setting:search.highlight_chars", 900);
const searchHighlightMinChars = defineNumber("setting:search.highlight_min_chars", 40);
const retries = defineNumber("setting:exa.retries", 2);
const retryBackoffMs = defineNumber("setting:exa.retry_backoff_ms", 1500);
const postTimeoutMs = defineNumber("setting:exa.timeout_ms", 60_000);
const readHighlightChars = defineNumber("setting:exa.read_highlight_chars", 2_400);
const livecrawlTimeoutMs = defineNumber("setting:exa.livecrawl_timeout_ms", 15_000);
const readTimeoutMs = defineNumber("setting:exa.read_timeout_ms", 45_000);
const fullReadTimeoutMs = defineNumber("setting:exa.full_read_timeout_ms", 60_000);
// deep-research (L3): Exa's /search is paced per process, as the research loop's Pacer did (services/research-loop
// loop.py EXA_SEARCHES_PER_SECOND). Exa allows 10 a second per key; several instances share it, so this is a share.
const searchesPerSecond = defineNumber("setting:exa.searches_per_second", 4);
const searchStarts: number[] = [];
/** Waits until a /search may start: at most `searchesPerSecond` starts in any one-second window, in this process. */
export async function paceSearch(now: () => number = Date.now): Promise<void> {
  for (;;) {
    const t = now();
    while (searchStarts.length && t - searchStarts[0]! >= 1000) searchStarts.shift();
    if (searchStarts.length < Math.max(1, searchesPerSecond())) {
      searchStarts.push(t);
      return;
    }
    await new Promise((r) => setTimeout(r, 1000 - (t - searchStarts[0]!) + 1));
  }
}

type ExaResult = {
  url: string;
  title?: string;
  publishedDate?: string;
  highlights?: string[];
  text?: string;
};
type ExaJSON = {
  results?: ExaResult[];
  statuses?: { status?: string; error?: { tag?: string } }[];
  costDollars?: { total?: number };
};

interface ExaTestWire {
  search?(
    query: string,
    opts: { maxResults: number }
  ): Promise<{
    results?: Array<ExaResult & { content?: string }>;
    costUsd?: number;
  }>;
  extract?(
    urls: string[],
    opts: { query: string }
  ): Promise<{
    results?: Array<{ title?: string; rawContent?: string; text?: string; publishedDate?: string }>;
    failedResults?: Array<{ error?: string }>;
    costUsd?: number;
  }>;
}

declare global {
  var __SIMPLESURFACE_EXA_TEST_WIRE__: ExaTestWire | undefined;
}

function exaTestWire(): ExaTestWire | undefined {
  return process.env.NODE_ENV === "test" ? globalThis.__SIMPLESURFACE_EXA_TEST_WIRE__ : undefined;
}

export const EXA_CATEGORIES = [
  "company",
  "financial report",
  "news",
  "publication",
  "people",
  "personal site",
] as const;
export type ExaCategory = (typeof EXA_CATEGORIES)[number];

/**
 * G3: why an Exa call failed, in the three kinds its callers act on. Code proves each from the HTTP status alone:
 *   - refused: Exa did not accept the request as sent (400, 404, 422, any other 4xx not below): a filter it does not
 *     take, a domain it rejects. Exa's own `error` and `tag` are kept on the error. Never an outage.
 *   - account: our side of the account (401, 402, 403, or no key configured): a revoked key, an unpaid bill.
 *   - down: Exa did not answer (429, 408, 5xx, a timeout, no connection), after the retries. The only outage.
 */
type ExaFailKind = "refused" | "account" | "down";

/** A failed Exa call, sorted (G3). `message` keeps its old shape ("Exa 400: {…}", or the network error's own words). */
export class ExaError extends Error {
  readonly kind: ExaFailKind;
  readonly status?: number;
  /** Exa's machine-readable tag (its error envelope's `tag`), when the reply had one. */
  readonly tag?: string;
  /** Exa's own human-readable message (its envelope's `error`). Carried, never logged: it can echo the request. */
  readonly exaMessage?: string;
  constructor(
    message: string,
    kind: ExaFailKind,
    more: { status?: number; tag?: string; exaMessage?: string; cause?: unknown } = {}
  ) {
    super(message, more.cause === undefined ? undefined : { cause: more.cause });
    this.name = "ExaError";
    this.kind = kind;
    if (more.status !== undefined) this.status = more.status;
    if (more.tag) this.tag = more.tag;
    if (more.exaMessage) this.exaMessage = more.exaMessage;
  }
}

/** The kind an HTTP status proves (G3). */
export function exaFailKind(status: number): ExaFailKind {
  if (status === 401 || status === 402 || status === 403) return "account";
  if (status === 408 || status === 429 || status >= 500) return "down";
  return "refused";
}

/**
 * Each kind is logged under its own message (G3), so each alert counts only its own: `moe.web_search.unavailable`, the
 * line the "Search unavailable burst" alert has always counted, is now written for real outages only; our account's
 * failures page on `moe.web_search.account`; refusals are logged, not paged (a request Exa won't take is ours to fix,
 * not an outage).
 */
const FAILURE_LOG: Record<ExaFailKind, string> = {
  down: "moe.web_search.unavailable",
  account: "moe.web_search.account",
  refused: "moe.web_search.refused",
};

/**
 * Which filters a request set, by name, with the category and how many sites (what a refusal is most likely about).
 * Never the query or the sites themselves (ops-log: ids, codes and counts only).
 */
function filtersSet(body: object): Record<string, unknown> {
  const b = body as Record<string, unknown>;
  const names = [
    "category",
    "includeDomains",
    "excludeDomains",
    "userLocation",
    "startPublishedDate",
  ].filter((k) => b[k] !== undefined);
  return {
    filters: names,
    ...(typeof b.category === "string" ? { category: b.category } : {}),
    ...(Array.isArray(b.includeDomains) ? { sites: b.includeDomains.length } : {}),
  };
}

/**
 * What the Exa client logs when a call fails for good (after its retries). The kind, a code, the status and Exa's tag:
 * the provider's message and the query are not logged.
 */
function logFailure(
  path: string,
  kind: ExaFailKind,
  code: string,
  more: { status?: number; tag?: string; body?: object } = {}
): void {
  opsLog(kind === "account" ? "error" : "warn", FAILURE_LOG[kind], {
    kind,
    code,
    reason: more.status ? `Exa ${more.status}` : code,
    ...(more.tag ? { tag: more.tag } : {}),
    ...(kind === "refused" && more.body ? filtersSet(more.body) : {}),
    mode: path === "/search" ? "search" : "deep_read",
    engine: "moe-next",
  });
}

const codeOf = (status: number): string =>
  status === 401 || status === 403
    ? "auth"
    : status === 402
      ? "payment"
      : status === 429
        ? "rate_limited"
        : status === 408
          ? "timeout"
          : status >= 500
            ? "unavailable"
            : "refused";

async function post(path: string, body: object, timeoutMs = postTimeoutMs()): Promise<ExaJSON> {
  const key = providerKey("exa");
  const tries = retries();
  const backoffMs = retryBackoffMs();
  if (!key) {
    logFailure(path, "account", "not_configured");
    throw new ExaError("The Exa key is not configured (EXA_API_KEY).", "account");
  }
  for (let attempt = 0; ; attempt++) {
    if (path === "/search") await paceSearch();
    let res: Response;
    try {
      res = await fetch(BASE + path, {
        method: "POST",
        headers: { "x-api-key": key, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      // No answer at all (down, unreachable, or slower than the time limit).
      const timedOut = err instanceof Error && err.name === "TimeoutError";
      logFailure(path, "down", timedOut ? "timeout" : "unavailable");
      throw new ExaError(err instanceof Error ? err.message : String(err), "down", { cause: err });
    }
    if ((res.status === 429 || res.status >= 500) && attempt < tries) {
      await res.text().catch(() => "");
      await new Promise((r) => setTimeout(r, backoffMs * (attempt + 1)));
      continue;
    }
    const j = (await res.json().catch(() => ({}))) as ExaJSON & { error?: unknown; tag?: unknown };
    if (!res.ok) {
      const kind = exaFailKind(res.status);
      // Founder alerts: out of credit (402) or our key refused (401, 403). Exa is Moe's only search host.
      if (kind === "account")
        alertFounder("host_down", {
          host: "exa",
          status: res.status,
          model: "web search",
          fallback: null,
        });
      const tag = typeof j.tag === "string" ? j.tag : undefined;
      const exaMessage = typeof j.error === "string" ? j.error : undefined;
      logFailure(path, kind, codeOf(res.status), { status: res.status, tag, body });
      throw new ExaError(`Exa ${res.status}: ${JSON.stringify(j).slice(0, 300)}`, kind, {
        status: res.status,
        tag,
        exaMessage,
      });
    }
    // Founder alerts: Exa answers again after it was out of credit or refused our key (a no-op otherwise).
    alertFounder("host_ok", { host: "exa" });
    return j;
  }
}

export type SearchHit = {
  url: string;
  title: string;
  published?: string;
  highlights: string[];
  /** The page's text, when the search asked for it (`text`): the gather tool reads every result this way. */
  text?: string;
};

/** Exa's list prices, for a reply that leaves out its cost (the test wire's defaults are the same). */
const SEARCH_LIST_USD = 0.008;
const READ_LIST_USD = 0.0032;

/**
 * What a call cost: Exa's own figure, or its list price when the reply leaves it out (B-4, A3-L2: a missing cost was
 * metered at $0), with the gap logged.
 */
function costOf(j: { costDollars?: { total?: number } }, listUsd: number, what: string): number {
  const total = j.costDollars?.total;
  if (typeof total === "number" && Number.isFinite(total) && total >= 0) return total;
  opsLog("warn", "moe.cost.missing", { provider: "exa", what });
  return listUsd;
}

/**
 * G3: the filter combinations Exa's search docs forbid (docs.exa.ai/reference/search, read 18 Nov 2026): "company and
 * people do not support startPublishedDate or endPublishedDate, and people also does not support excludeDomains".
 * Exa answers 400 to them, so they are left out before the call, never sent.
 */
const NO_DATE_FILTER: ReadonlySet<ExaCategory> = new Set(["company", "people"]);
const NO_EXCLUDED_DOMAINS: ReadonlySet<ExaCategory> = new Set(["people"]);

/** The caller's filters a search left out because its category does not take them (G3): today only `since`. */
type DroppedFilter = "since";

export async function exaSearch(q: {
  query: string;
  category?: ExaCategory;
  sites?: string[];
  country?: string;
  since?: string;
  num?: number;
  /** Also return each result's page text, up to this many characters (one call, as the research loop asked Exa). */
  text?: number;
  /** The words Exa picks highlights by; the query when absent. */
  highlightQuery?: string;
  /** Longest highlight; the search setting when absent. */
  highlightChars?: number;
  /** false: leave no domain out (gather ranks such pages lower instead). Default: the excluded-domains rule applies. */
  exclude?: boolean;
}): Promise<{
  hits: SearchHit[];
  usd: number;
  /** The caller's filters left out because the category does not take them; absent or empty: none. */
  dropped?: DroppedFilter[];
}> {
  const testWire = exaTestWire();
  const num = Math.min(Math.max(q.num ?? searchResults(), 1), 10);
  const noDates = !!q.category && NO_DATE_FILTER.has(q.category);
  const dropped: DroppedFilter[] = q.since && noDates ? ["since"] : [];
  if (testWire?.search) {
    const response = await testWire.search(q.query, {
      maxResults: num,
    });
    return {
      hits: (response.results ?? []).map((result) => ({
        url: result.url,
        title: result.title ?? "",
        published: result.publishedDate,
        highlights:
          result.highlights ??
          (result.content && result.content.trim().length > 0 ? [result.content] : []),
        ...(q.text && result.text ? { text: result.text.slice(0, q.text) } : {}),
      })),
      usd: response.costUsd ?? SEARCH_LIST_USD,
      dropped,
    };
  }
  // Our own leave-out list is not the caller's filter: dropped silently where the category does not take it.
  const exclude = q.exclude !== false && !(q.category && NO_EXCLUDED_DOMAINS.has(q.category));
  const j = await post("/search", {
    query: q.query,
    type: "auto",
    numResults: num,
    ...(q.category ? { category: q.category } : {}),
    ...(q.sites?.length
      ? { includeDomains: q.sites.slice(0, 50) }
      : exclude
        ? { excludeDomains: excludedDomains() }
        : {}),
    ...(q.country ? { userLocation: q.country.toUpperCase() } : {}),
    ...(q.since && !noDates ? { startPublishedDate: new Date(q.since).toISOString() } : {}),
    contents: {
      highlights: {
        query: q.highlightQuery || q.query,
        maxCharacters: q.highlightChars ?? searchHighlightChars(),
      },
      ...(q.text ? { text: { maxCharacters: q.text } } : {}),
    },
  });
  const proxy = proxyUrl();
  const floor = searchHighlightMinChars();
  const hits: SearchHit[] = (j.results || [])
    .filter((r) => !proxy.test(r.url))
    .map((r) => ({
      url: r.url,
      title: r.title || "",
      published: r.publishedDate || undefined,
      highlights: (r.highlights || []).filter((h: string) => h && h.trim().length > floor),
      ...(q.text && r.text ? { text: r.text } : {}),
    }));
  return { hits, usd: costOf(j, SEARCH_LIST_USD, "search"), dropped };
}

export type PageRead = {
  ok: boolean;
  text: string;
  highlights: string[];
  title?: string;
  published?: string;
  error?: string;
  usd: number;
};

/** The most of a page exaRead asks for by default: the whole record, not the prompt (wave 1 batch 1). */
export const EXA_READ_CAP = 200_000;

/**
 * Reads one page: its text (up to `cap`, 200,000 characters unless given) plus passages relevant to `focus`. One
 * call, one price: Exa bills the page, not the characters. Callers that hash or show the text pass the cap they
 * always had (10,000).
 */
export async function exaRead(
  url: string,
  focus: string,
  opts: { cap?: number } = {}
): Promise<PageRead> {
  const testWire = exaTestWire();
  if (testWire?.extract) {
    const response = await testWire.extract([url], { query: focus });
    const result = response.results?.[0];
    if (!result) {
      return {
        ok: false,
        text: "",
        highlights: [],
        error: response.failedResults?.[0]?.error ?? "NOT_READ",
        usd: response.costUsd ?? READ_LIST_USD,
      };
    }
    return {
      ok: true,
      text: result.rawContent ?? result.text ?? "",
      highlights: [],
      title: result.title,
      published: result.publishedDate,
      usd: response.costUsd ?? READ_LIST_USD,
    };
  }
  const j = await post(
    "/contents",
    {
      urls: [url],
      text: { maxCharacters: opts.cap ?? EXA_READ_CAP },
      highlights: { query: focus, maxCharacters: readHighlightChars() },
      livecrawlTimeout: livecrawlTimeoutMs(),
    },
    readTimeoutMs()
  );
  const st = (j.statuses || [])[0];
  const r = (j.results || [])[0];
  if (!r || (st && st.status === "error")) {
    return {
      ok: false,
      text: "",
      highlights: [],
      error: st?.error?.tag || "NOT_READ",
      usd: costOf(j, READ_LIST_USD, "read"),
    };
  }
  return {
    ok: true,
    text: r.text || "",
    highlights: (r.highlights || []).filter((h: string) => h?.trim()),
    title: r.title,
    published: r.publishedDate,
    usd: costOf(j, READ_LIST_USD, "read"),
  };
}

/**
 * One page's whole text, up to `maxCharacters` (the file maker reads a cited source in full; exaRead stops at 10,000).
 * No highlights. Never throws on a page that can't be read: `ok: false` with Exa's reason.
 */
export async function exaReadFull(
  url: string,
  maxCharacters: number,
  timeoutMs = fullReadTimeoutMs()
): Promise<{ ok: boolean; text: string; error?: string; usd: number }> {
  const j = await post(
    "/contents",
    { urls: [url], text: { maxCharacters }, livecrawlTimeout: livecrawlTimeoutMs() },
    timeoutMs
  );
  const st = (j.statuses || [])[0];
  const r = (j.results || [])[0];
  if (!r || (st && st.status === "error"))
    return {
      ok: false,
      text: "",
      error: st?.error?.tag || "NOT_READ",
      usd: costOf(j, READ_LIST_USD, "read"),
    };
  return { ok: true, text: r.text || "", usd: costOf(j, READ_LIST_USD, "read") };
}

/** Exa adapter for the shared chat-search seam. */
export function createExaProvider(): SearchProvider {
  return {
    name: "exa",
    async searchOne(query, opts): Promise<SearchOutcome> {
      const { hits, usd } = await exaSearch({ query, num: opts.maxResults });
      return {
        results: hits.map((hit) => ({
          title: hit.title,
          url: hit.url,
          content: hit.highlights.join("\n\n"),
          publishedDate: hit.published,
        })),
        costUsd: usd,
      };
    },
    async deepRead(url, focus): Promise<DeepReadOutcome> {
      const page = await exaRead(url, focus ?? url, { cap: 10_000 });
      if (!page.ok || page.text.trim().length === 0) {
        throw new Error("exa_contents_failed:" + (page.error ?? "empty_body"));
      }
      return {
        title: page.title ?? null,
        rawContent: page.text,
        costUsd: page.usd,
      };
    },
  };
}

export interface ExaSnapshotSource {
  url: string;
  title: string;
  markdown: string;
  retrievedAt: string;
  contentHash: string;
  publishedAt?: string;
}

export interface ExaSnapshotResult {
  source: ExaSnapshotSource;
  costUsd: number;
}

/**
 * Fetch one exact URL through Exa Contents for the in-app source reader.
 */
export async function readPageSnapshot(
  url: string,
  opts?: { focus?: string }
): Promise<ExaSnapshotResult> {
  if (!url || !/^https?:\/\//i.test(url)) {
    throw new Error("exa_contents_invalid_url");
  }
  // The text is hashed and kept as the snapshot: it stays the 10,000 characters it always was, so a hash is stable.
  const page = await exaRead(url, opts?.focus ?? url, { cap: 10_000 });
  if (!page.ok || page.text.trim().length === 0) {
    throw new Error("exa_contents_failed:" + (page.error ?? "empty_body"));
  }
  const retrievedAt = new Date().toISOString();
  return {
    source: {
      url,
      title: page.title || url,
      markdown: page.text,
      retrievedAt,
      contentHash: createHash("sha256").update(page.text).digest("hex"),
      ...(page.published ? { publishedAt: page.published } : {}),
    },
    costUsd: page.usd,
  };
}
