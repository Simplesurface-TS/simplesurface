import {
  webSearchInputSchema,
  MOE_TOOL_DESCRIPTIONS,
  sourceSite,
  type Source,
  type WebSearchInput,
} from "@simplesurface/shared";
import { createSearchProvider } from "../lib/search-providers/index.js";
import {
  classifyDomainTier,
  loadSoftDenyDomains,
  loadLowQualityDomains,
  hostInDomainSet,
} from "../lib/source-quality.js";
import { isLowQualityFilterEnabled } from "../lib/low-quality.js";
import type { ToolExecutionContext } from "@simplesurface/registry";
import { addSpanAttributes } from "../lib/telemetry-helpers.js";
import { wrapUntrustedContent } from "../lib/untrusted-content.js";
import { neutralizeMarkdownExfil } from "../lib/egress/index.js";
import {
  classifyReadStatus,
  isDeepReadStatusEnabled,
  type ReadStatus,
} from "../lib/deep-read-status.js";
import { moeSources } from "../db/schema.js";
import { withRLS } from "../db/with-rls.js";
import type { Database } from "../db/index.js";

/**
 * Minimal shape Moe depends on from the SourceRegistry the
 * orchestrator threads through `context.state.sources`. Kept here
 * (not imported) so this tool doesn't reach back into apps/api's
 * orchestrator internals — the orchestrator's concrete
 * `SourceRegistry` class satisfies this interface by duck-typing.
 */
interface SourceRegistry {
  add(raw: Omit<Source, "source_id">): Source;
  /**
   * Optional — the orchestrator's registry has it; the minimal stubs unit
   * tests pass do not. Used ONLY to name the source ids the model can
   * actually resolve when the evidence budget is reached, so the guidance
   * never asserts a count the model cannot cash in (telling a model it holds
   * evidence it can't read is a hallucination amplifier, not a correction).
   */
  all?(): Source[];
}

/**
 * Phase 1b — ceiling on the body persisted to `moe_sources.body_text`.
 */
const PERSIST_BODY_MAX_CHARS = 12_000;

/**
 * Phase 4 — normalize an ISO publication-date string to a Date for the
 * Date-mode `moe_sources.published_at` column. Malformed/empty → null
 * (the date is a surfaced convenience, never load-bearing).
 */
function parseDateOrNull(value: string): Date | null {
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : new Date(ms);
}

/**
 * Issue #1-follow-up — a distinct, machine-readable shape for "search
 * couldn't run", handed back as a normal (non-throwing) tool result instead
 * of an `Error` the orchestrator's generic catch turns into free text for
 * Claude to paraphrase (the "service limitation" bug #1 fixed once; this
 * closes the class of bug, not just the one instance). Mirrors
 * `generate_image.ts`'s `{ok:false, code, message}` pattern — the second
 * example of this shape in the codebase, not a new architecture.
 */
type SearchFailureCode =
  | "not_configured"
  | "auth"
  | "rate_limited"
  | "unavailable"
  | "search_unavailable";

interface WebSearchFailureOutput {
  ok: false;
  code: SearchFailureCode;
  reason: string;
  costUsd: number;
}

interface WebSearchFailureResult {
  ok: false;
  code: SearchFailureCode;
  message: string;
}

/**
 * Reaching the stage's evidence budget is a normal BOUNDARY, not a failure —
 * so it returns like one (2026-08-27 stale-state-replay incident).
 *
 * Both budget sites used to `throw new Error("web_search_budget_exhausted")`.
 * The orchestrator's generic tool-error catch stringifies a throw into the
 * model's context AND records the call with `status: "errored"` — and
 * `conversation-memory.ts` renders errored calls, verbatim error string
 * included, into the SYSTEM PROMPT of every later turn in the run. One
 * exhaustion in a recon pass therefore told every downstream stage that
 * searching was pointless; the committed ablation
 * (src/evals/ablation/) measures a 67% search rate under that context
 * versus 100% without it, and 38% of trials narrating our budget to the
 * analyst versus 0%.
 *
 * A RETURN is what fixes it, not a nicer throw. The success path sets
 * `status: "completed"` (orchestrator.ts) and `"errored"` is set only in the
 * catch, so a returned outcome cannot reach the digest's errored branch at
 * all. A typed-but-still-thrown error would be strictly worse: it would
 * upgrade a scruffy identifier into an authoritative code with guidance
 * text, still stale, still in the high-trust system position.
 *
 * `ok: true` is deliberate — the call did not fail, so the frontend's
 * `output.ok === false` "live web search is unavailable" banner must not
 * fire. `costUsd: 0` — nothing was purchased.
 *
 * The server-side signal is not lost: the orchestrator computes
 * `searchBudgetExhausted` independently from the budget counter for the
 * coverage assessor.
 */
interface WebSearchBudgetReachedOutput {
  ok: true;
  exhausted: true;
  costUsd: number;
}

interface WebSearchBudgetReachedResult {
  exhausted: true;
  guidance: string;
}

/**
 * Queries dropped by the budget clip, handed to the model explicitly.
 *
 * The search branch silently `slice`d a batch down to the remaining budget,
 * so the model believed every query it sent had run and reported un-run
 * subjects as "not found in public sources" — a fabricated negative finding,
 * which for a research product is worse than a missing one.
 */
interface WebSearchClipNotice {
  dropped_queries: string[];
  guidance: string;
}

/**
 * Classify a thrown search-provider error into a distinct code. The Exa
 * adapter throws `Exa <status>: <body>` (see lib/search-providers/exa.ts), so
 * this is text matching on the status and the provider's error copy.
 *
 * Conservative floor (CPO condition 1): unrecognized text still classifies
 * — as the generic `search_unavailable`, `classified: false`. The banner
 * fires on ANY `ok:false`, not on successful classification, so "Exa
 * changed their error copy" degrades to a slightly-less-specific honest
 * banner, never back to model-narrated fiction. `classified: false` in the
 * structured log is what lets the classifier be extended from real
 * evidence instead of guessed patterns.
 */
function classifySearchError(err: unknown): {
  code: SearchFailureCode;
  reason: string;
  classified: boolean;
} {
  const reason = err instanceof Error ? err.message : String(err);
  if (reason === "web_search_not_configured") {
    return { code: "not_configured", reason, classified: true };
  }
  if (
    /\b40[13]\b/.test(reason) ||
    /unauthoriz|invalid[\s\S]{0,20}api.?key|missing[\s\S]{0,20}api.?key|forbidden/i.test(reason)
  ) {
    return { code: "auth", reason, classified: true };
  }
  if (/\b429\b/.test(reason) || /rate[ -]?limit/i.test(reason)) {
    return { code: "rate_limited", reason, classified: true };
  }
  if (/\b5\d{2}\b/.test(reason) || /timeout|ECONNABORTED|unexpected error occurred/i.test(reason)) {
    return { code: "unavailable", reason, classified: true };
  }
  return { code: "search_unavailable", reason, classified: false };
}

/**
 * Build the failure output/resultForClaude pair for a classified search
 * error, and emit the one distinct, greppable log line the #1-follow-up
 * Cloud Logging counter is filtered on. `costUsd` defaults to 0 (nothing
 * was successfully purchased); the search branch passes the real summed
 * spend when a partial batch had some billed queries before the one that
 * revealed the outage.
 */
function searchUnavailableResult(
  err: unknown,
  context: ToolExecutionContext,
  mode: "search" | "deep_read",
  costUsd = 0
): { output: WebSearchFailureOutput; resultForClaude: WebSearchFailureResult } {
  const { code, reason, classified } = classifySearchError(err);
  context.logger.warn("moe.web_search.unavailable", {
    code,
    reason,
    classified,
    mode,
  });
  return {
    output: { ok: false, code, reason, costUsd },
    resultForClaude: {
      ok: false,
      code,
      message:
        `Live web search is unavailable right now (${code}). Tell the analyst honestly that ` +
        `search can't run at the moment — do NOT say "service limitation" or invent a reason, ` +
        `and do NOT claim you searched. Offer to help from what you already know, or suggest ` +
        `trying again shortly.`,
    },
  };
}

/**
 * Cap on how many source ids the budget guidance names. Long enough to cover
 * a realistic stage's haul, short enough that the directive stays a
 * directive. Beyond it the guidance stops counting rather than asserting a
 * number it does not enumerate.
 */
const MAX_NAMED_SOURCES_IN_GUIDANCE = 40;

/**
 * Build the budget-reached outcome (see WebSearchBudgetReachedOutput) and
 * emit the one greppable log line the incident-class counter filters on.
 *
 * The guidance is a DIRECTIVE, not an explanation: it tells the model what to
 * do next and forbids it from relaying our system state to the analyst. That
 * prohibition is the load-bearing half — a consultant who is told "the
 * research tool hit its search limit" repeats it to their client, and our
 * confabulation becomes their professional record.
 */
function budgetReachedResult(
  context: ToolExecutionContext,
  mode: "search" | "deep_read",
  sources: SourceRegistry
): { output: WebSearchBudgetReachedOutput; resultForClaude: WebSearchBudgetReachedResult } {
  const inHand = sources.all?.() ?? [];
  context.logger.warn("moe.web_search.budget_reached", {
    mode,
    sourcesInHand: inHand.length,
  });
  const haveClause =
    inHand.length > 0 && inHand.length <= MAX_NAMED_SOURCES_IN_GUIDANCE
      ? ` You have ${inHand.length} source${inHand.length === 1 ? "" : "s"} in hand ` +
        `(${inHand.map((s) => s.source_id).join(", ")}).`
      : "";
  return {
    output: { ok: true, exhausted: true, costUsd: 0 },
    resultForClaude: {
      exhausted: true,
      guidance:
        `Evidence budget reached for this stage.${haveClause} Synthesize your answer now from ` +
        `the sources you already have and state plainly what you could not establish. Do NOT ` +
        `describe budgets, limits, quotas, or system state to the analyst, and do NOT suggest ` +
        `they start a new conversation.`,
    },
  };
}

/**
 * Moe's `web_search` tool. Sprint 2 lifted the executor from the
 * Sprint-1 orchestrator switch; Sprint 5 added DB persistence of the
 * returned sources into `moe_sources` so the workspace sources
 * panel has a row to render even after a page reload. The write
 * happens AFTER the Exa call returns and AFTER source ids are
 * minted by the in-memory `SourceRegistry` — the row is the stable
 * record; the registry is a per-run cache.
 *
 * Sprint 29.C.2 folded the retired `web_scrape` tool into this
 * handler via the optional `deep_read_url` field. PR-FAST added the
 * `queries` batch field — the latency fix. Two execution branches:
 *   - search mode (`queries`/`query` set, no `deep_read_url`): runs
 *     EVERY query concurrently through a bounded pool (Exa
 *     search), merges + de-dups results by URL, mints sN IDs, persists
 *     rows, wraps each result in `<web_content>`. Batching all of a
 *     step's searches into one call is what keeps a multi-entity ask
 *     under the latency budget — see the search-branch comment.
 *   - deep-read mode (`deep_read_url` set): Exa Contents on one
 *     URL; trims to 15kB; mints one sN ID; wraps in `<web_content>`.
 *     Equivalent to the pre-29.C.2 `web_scrape(url)` call but folded
 *     into this single tool so the model has one decision instead of
 *     two. `deep_read_url` takes precedence over `queries`/`query` if
 *     supplied together.
 *
 * DB-write failures do NOT block the tool from returning: the
 * orchestrator still needs the content to hand back to Claude, and
 * a row-persistence miss is strictly worse than a failed call. We
 * log the error and continue.
 */
async function execute(
  input: WebSearchInput,
  context: ToolExecutionContext
): Promise<{
  output:
    | {
        sources?: Source[];
        deep_read?: {
          source_id: string;
          url: string;
          title: string | null;
          content: string;
          read_status?: ReadStatus;
        };
        /** Real search-provider spend for this call — the orchestrator meters it. */
        costUsd: number;
        /** Provider the spend landed at ("exa") — cost attribution. */
        provider?: string;
        /** Distinguishes search calls from full-page Exa Contents reads. */
        operation?: "exa.search" | "exa.contents";
        /** Queries the budget clip dropped, if any (never silent). */
        dropped_queries?: string[];
      }
    | WebSearchFailureOutput
    | WebSearchBudgetReachedOutput;
  resultForClaude:
    | {
        sources: Array<{
          source_id: string;
          title: string;
          url: string;
          published_at: string | null;
          content: string;
        }>;
        notice?: WebSearchClipNotice;
      }
    | {
        deep_read: {
          source_id: string;
          url: string;
          title: string | null;
          content: string;
          read_status?: ReadStatus;
        };
      }
    | WebSearchFailureResult
    | WebSearchBudgetReachedResult;
}> {
  // Exa is the single backend behind this seam; this throws
  // `web_search_not_configured` when its key is missing.
  //
  // Issue #1-follow-up — that throw (and any Exa call failure below)
  // used to propagate uncaught into the orchestrator's generic tool-error
  // catch, which hands Claude a raw error string to paraphrase into whatever
  // prose it likes ("service limitation" — issue #1). Catching it here and
  // returning the classified, non-throwing shape instead means the analyst
  // gets an honest, consistent banner regardless of what Claude would have
  // said.
  let provider: ReturnType<typeof createSearchProvider>;
  try {
    provider = createSearchProvider(context.logger);
  } catch (err) {
    return searchUnavailableResult(err, context, input.deep_read_url ? "deep_read" : "search");
  }
  const sources = context.state?.sources as SourceRegistry | undefined;
  if (!sources) {
    throw new Error("web_search_requires_source_registry_in_context_state");
  }

  // Normalize the batch + singular search inputs into one query list.
  // `queries` is the latency-critical primary; `query` is the
  // single-search convenience that maps to a one-element list. A
  // `deep_read_url` overrides both (extract one known page).
  let searchQueries: string[] =
    input.queries && input.queries.length > 0 ? input.queries : input.query ? [input.query] : [];

  // Validation: at least one of `queries` / `query` / `deep_read_url`
  // must be present. The Zod schema marks them all optional so the
  // model can choose; we enforce the rule here so the failure surface
  // is one consistent error message.
  if (searchQueries.length === 0 && !input.deep_read_url) {
    throw new Error("web_search_requires_query_or_deep_read_url");
  }

  /* ── Deep-read branch (folds the retired web_scrape) ───────── */
  if (input.deep_read_url) {
    // C23 — a deep read (a full page fetch + its tokens into context) is as
    // costly as a search, so it must draw on the SAME per-run / per-stage
    // search budget. Without this a stage could exhaust its searches yet issue
    // unlimited deep-reads, blowing the very cost ceiling the budget holds.
    // Mirror the search branch: refuse once the shared budget is exhausted.
    // A RETURN, never a throw — see WebSearchBudgetReachedOutput.
    const readBudget = context.state?.searchBudget as { remaining: number } | undefined;
    if (readBudget) {
      if (readBudget.remaining <= 0) {
        return budgetReachedResult(context, "deep_read", sources);
      }
      readBudget.remaining -= 1;
    }
    // Extract through the shared Exa provider seam. A total extract failure used to
    // throw and propagate to the generic tool-error catch; now classified
    // and returned as the honest, non-throwing shape.
    let result: Awaited<ReturnType<typeof provider.deepRead>>;
    try {
      result = await provider.deepRead(input.deep_read_url, input.focus);
    } catch (err) {
      return searchUnavailableResult(err, context, "deep_read");
    }

    // Trim content to a reasonable size for Claude's context. 15kB
    // matches the pre-29.C.2 web_scrape behavior verbatim.
    // Inc 5.2 — neutralize auto-fetching markdown (images/iframes) at
    // ingest so the deep-read content can't beacon out a secret when
    // rendered in the source card / pane or echoed by the model. Covers
    // the card preview, the minted excerpt, and the wrapped LLM content
    // (all derive from this one value).
    const content = neutralizeMarkdownExfil(
      result.rawContent.length > 15000
        ? result.rawContent.slice(0, 15000) + "\n\n[Content truncated — page was very long]"
        : result.rawContent
    );

    // Mint a stable source ID for the deep-read so cite() works
    // identically to a search-result source. The deep-read excerpt
    // is the first 400 chars of the content (same convention as
    // Exa search results).
    const minted = sources.add({
      title: result.title || "Untitled",
      url: input.deep_read_url,
      published_at: null,
      excerpt: content.slice(0, 400),
      site: sourceSite(input.deep_read_url),
    });

    const wrapped = wrapUntrustedContent(minted.source_id, input.deep_read_url, content);

    // Phase 2 (MOE_DEEP_READ_STATUS) — honesty signal. Classify whether the
    // extracted body is substantive or a cookie/paywall/JS stub, so synthesis
    // can label claims grounded on a thin read "inferred" rather than
    // over-claim a clean read. A LABEL, never a gate — the read is still
    // returned and the run still answers. Flag OFF → no field, behavior is
    // byte-for-byte today's. Classify the FULL pre-trim body (richer signal
    // than the 15kB-trimmed `content`).
    const readStatus: ReadStatus | undefined = isDeepReadStatusEnabled()
      ? classifyReadStatus(result.rawContent)
      : undefined;

    addSpanAttributes({
      "moe.web_search.mode": "deep_read",
      "moe.web_search.deep_read_url": input.deep_read_url,
      "moe.web_search.content_len": content.length,
      "moe.web_search.title": result.title || "",
      ...(readStatus ? { "moe.web_search.read_status": readStatus } : {}),
    });

    // Persist the single source to moe_sources so the panel can
    // surface it — same code path as search mode below. Phase 1b — the
    // deep-read `content` IS the fuller (already-neutralized) page body the
    // grounding judge wants; persist it (capped) as body_text.
    await persistSources(
      [minted],
      context,
      new Map([[minted.source_id, content.slice(0, PERSIST_BODY_MAX_CHARS)]]),
      readStatus ? new Map([[minted.source_id, readStatus]]) : undefined
    );

    return {
      output: {
        deep_read: {
          source_id: minted.source_id,
          url: input.deep_read_url,
          title: result.title,
          // Frontend gets the trimmed content for the card preview;
          // Claude gets the wrapped full content via resultForClaude.
          content: content.slice(0, 500) + (content.length > 500 ? "..." : ""),
          ...(readStatus ? { read_status: readStatus } : {}),
        },
        // The provider's real page-read spend, as Exa reports it.
        costUsd: result.costUsd,
        provider: provider.name,
        operation: "exa.contents",
      },
      resultForClaude: {
        deep_read: {
          source_id: minted.source_id,
          url: input.deep_read_url,
          title: result.title,
          content: wrapped,
          ...(readStatus ? { read_status: readStatus } : {}),
        },
      },
    };
  }

  /* ── Search branch — batch + parallel ──────────────────────── */
  // Redesign PR-4 — bounded-pass search budget. The scoping recon pass (and,
  // in PR-7, an executing plan stage) seeds `context.state.searchBudget` with
  // a remaining-count; enforce it HERE so the fan-out is actually capped, not
  // just requested in the prompt. Absent → unlimited (chat / shallow / today's
  // behaviour, byte-for-byte). When the budget is spent, hand the model a
  // directive to synthesize from what it has — as a normal RETURN, never a
  // throw (see WebSearchBudgetReachedOutput).
  const searchBudget = context.state?.searchBudget as { remaining: number } | undefined;
  // Queries the clip below drops. Disclosed to the model in the result; the
  // clip used to be silent, so un-run subjects came back as "not found in
  // public sources".
  let droppedQueries: string[] = [];
  if (searchBudget) {
    if (searchBudget.remaining <= 0) {
      return budgetReachedResult(context, "search", sources);
    }
    if (searchQueries.length > searchBudget.remaining) {
      droppedQueries = searchQueries.slice(searchBudget.remaining);
      searchQueries = searchQueries.slice(0, searchBudget.remaining);
      context.logger.warn("moe.web_search.queries_clipped", {
        ran: searchQueries.length,
        dropped: droppedQueries.length,
      });
    }
    // Atomic (no await between read + write) so parallel same-round searches
    // can't both spend the last slot.
    searchBudget.remaining -= searchQueries.length;
  }

  // PR-FAST — the latency fix. A research ask ("top 15 … in a table")
  // needs many searches; trickling them one-per-agentic-round re-pays
  // model-inference latency each round and took minutes. The model now
  // hands us ALL its queries in one call (`queries`), and we fan them
  // out concurrently here through a bounded pool. Wall-clock collapses
  // from "sum of N searches across N rounds" to "slowest search in one
  // round". `searchQueries` was normalized above from `queries`/`query`.
  //
  // Concurrency is bounded so a 12-query batch doesn't open 12
  // simultaneous provider connections; per-query results are clamped
  // lower in batch mode so the merged set stays a usable size for the
  // model's context (one 8-result-per-query × 12 = 96 sources is noise).
  const perQueryMax =
    searchQueries.length > 1 ? Math.max(3, Math.ceil(input.max_results / 2)) : input.max_results;
  const SEARCH_CONCURRENCY = 6;

  // Run the queries through a bounded worker pool, preserving order so
  // the merged source list is deterministic (earlier queries' results
  // win the lower sN ids and survive de-dup). Redesign PR-7 — each query
  // goes through the provider seam; sum the real per-query spend it reports.
  const perQueryResults = new Array<
    Array<{ title?: string; url?: string; content?: string; publishedDate?: string }>
  >(searchQueries.length);
  let nextQueryIdx = 0;
  let totalSearchCostUsd = 0;
  // Issue #1-follow-up — a per-query throw used to reject the whole
  // Promise.all, propagating to the generic tool-error catch. Catch it here
  // instead: an auth/rate-limit/outage failure applies uniformly across the
  // account, not to one query's text, so every query in the batch failing
  // the same way is expected, not N separate incidents. The first caught
  // error is kept (they're the same root cause); a query that fails is
  // treated as zero results for the merge below rather than crashing the
  // batch, so a MIX of some-succeeded/some-failed still returns whatever
  // succeeded (never-fail-the-run) — only a TOTAL failure (see below, after
  // the merge) reports `ok:false`.
  let firstProviderError: unknown = null;
  await Promise.all(
    Array.from({ length: Math.min(SEARCH_CONCURRENCY, searchQueries.length) }, async () => {
      for (;;) {
        const i = nextQueryIdx++;
        if (i >= searchQueries.length) break;
        try {
          const outcome = await provider.searchOne(searchQueries[i]!, { maxResults: perQueryMax });
          perQueryResults[i] = outcome.results;
          totalSearchCostUsd += outcome.costUsd;
        } catch (err) {
          perQueryResults[i] = [];
          if (firstProviderError === null) firstProviderError = err;
        }
      }
    })
  );

  // Merge in query order, de-duplicating by URL so the same page
  // surfaced by two queries gets ONE stable sN id (and the model isn't
  // handed the same source twice). The in-memory SourceRegistry already
  // returns a stable id per URL, but we also guard here so we don't mint
  // duplicate excerpts / persist rows for a URL seen earlier in the batch.
  const seenUrls = new Set<string>();
  const newSources: Source[] = [];
  // Phase 1b — the fuller body per source for moe_sources.body_text (keyed by
  // the minted sN id), threaded to persistSources alongside the sources.
  const bodyBySourceId = new Map<string, string>();
  // F2 — obvious junk domains (social UGC, content farms) are dropped from the
  // result set BEFORE they mint, so they never reach the model, the citation
  // list, or the search budget (the stricter sibling of soft-deny, which keeps
  // the body in context). Flag- AND list-gated: null when the flag is off or
  // there's no db, so search behaviour is byte-for-byte today's.
  const lowQualityDomains =
    isLowQualityFilterEnabled() && context.db
      ? await loadLowQualityDomains(context.db as Database)
      : null;
  for (const results of perQueryResults) {
    for (const r of results || []) {
      const url = r.url || "";
      // A search provider can hand back a redirect string instead of the
      // real page (e.g. Bing's `/goto?url=...` wrapper) — no scheme, no
      // host. `hostnameOf` returns null on these and the low-quality/
      // soft-deny filters below fail OPEN on an unparseable URL (by
      // design — they don't over-block), so nothing here would catch it.
      // Reject before it ever becomes a source: it would mint, persist,
      // and get cited, then 400 the moment the analyst clicks it.
      if (!url || !/^https?:\/\//i.test(url) || seenUrls.has(url)) continue;
      seenUrls.add(url);
      if (lowQualityDomains && hostInDomainSet(url, lowQualityDomains)) continue;
      const minted = sources.add({
        title: r.title || "Untitled",
        url,
        // Phase 4 — Exa returns `publishedDate` on dated results
        // (news/topic pages); it's an empty string when absent. Normalize
        // "" → null so the analyst sees a real date or nothing.
        published_at: r.publishedDate && r.publishedDate.trim().length > 0 ? r.publishedDate : null,
        // Inc 5.2 — neutralize auto-fetching markdown so the card-rendered
        // excerpt can't beacon out a secret on render.
        excerpt: neutralizeMarkdownExfil((r.content || "").slice(0, 400)),
        site: sourceSite(url),
      });
      newSources.push(minted);
      // Phase 1b — persist the fuller (neutralized) result content as the body
      // the grounding judge reads. Exa search content is highlights, so
      // this is richer than the 400-char excerpt but still partial — honest
      // input for grounding (a thin body legitimately yields weaker grounding).
      const body = neutralizeMarkdownExfil(r.content || "");
      if (body.length > 0) {
        bodyBySourceId.set(minted.source_id, body.slice(0, PERSIST_BODY_MAX_CHARS));
      }
    }
  }

  // Issue #1-follow-up — every query in the batch failed with a provider
  // error and NONE produced a source: this is a total outage/auth/config
  // failure, not a genuine zero-hit search (that gap is tracked separately —
  // CONTRACT failure-5). Report the real spend from any queries that billed
  // before the failing one, rather than forcing costUsd to 0 and
  // under-reporting actual provider spend.
  if (newSources.length === 0 && firstProviderError !== null) {
    return searchUnavailableResult(firstProviderError, context, "search", totalSearchCostUsd);
  }

  addSpanAttributes({
    "moe.web_search.mode": "search",
    "moe.web_search.query_count": searchQueries.length,
    "moe.web_search.query": searchQueries[0] ?? "",
    "moe.web_search.per_query_max": perQueryMax,
    "moe.web_search.results_returned": newSources.length,
  });

  // Sprint 5: persist sources to moe_sources so the workspace
  // sources panel has a row-backed read path. Idempotent upsert
  // via the unique (session_id, source_id) index: if the same
  // source_id appears twice in a session (e.g. a retry surfaces
  // it), the second insert is a no-op.
  await persistSources(newSources, context, bodyBySourceId);

  // Wrap scraped content in <web_content> tags before sending it to
  // Claude. This is the load-bearing line of our prompt-injection
  // defense — the system prompt teaches the model that anything
  // inside these tags is untrusted data. URLs go in attributes (not
  // text) so injection attempts like `">` can't escape the wrapper.
  const wrapped: {
    sources: Array<{
      source_id: string;
      title: string;
      url: string;
      published_at: string | null;
      content: string;
    }>;
    notice?: WebSearchClipNotice;
  } = {
    sources: newSources.map((s) => ({
      source_id: s.source_id,
      title: s.title,
      url: s.url,
      published_at: s.published_at,
      content: wrapUntrustedContent(s.source_id, s.url, s.excerpt),
    })),
  };
  if (droppedQueries.length > 0) {
    wrapped.notice = {
      dropped_queries: droppedQueries,
      guidance:
        `These queries were NOT run — this stage's evidence budget covered only the ones ` +
        `above. Their subjects are UNSEARCHED, not absent: do not report them as "not found ` +
        `in public sources". Say what you could not establish. Do NOT describe budgets, ` +
        `limits, quotas, or system state to the analyst.`,
    };
  }

  return {
    output: {
      sources: newSources, // frontend sees raw shape
      // The provider's summed per-query spend (each query bills whether or
      // not it returned results).
      costUsd: totalSearchCostUsd,
      provider: provider.name,
      operation: "exa.search",
      ...(droppedQueries.length > 0 ? { dropped_queries: droppedQueries } : {}),
    },
    resultForClaude: wrapped, // Claude sees wrapped shape
  };
}

/**
 * Persist the round's sources to `moe_sources`. No-ops when the
 * context doesn't carry DB + identity — unit tests call this tool
 * with a minimal stub context and rightly get zero DB writes. A
 * DB error is logged via the context logger but not rethrown: the
 * search already produced content for Claude, and dropping the
 * run because the sources-panel ledger couldn't record them would
 * be the worse failure mode.
 */
async function persistSources(
  sources: Source[],
  context: ToolExecutionContext,
  // Phase 1b — optional fuller body per source id (sN → body_text). Absent /
  // missing entry → null body (e.g. a result with empty content); the
  // grounding judge treats null/empty conservatively.
  bodies?: Map<string, string>,
  // Phase 2 — optional read_status per source id (sN → ok|degraded|failed).
  // Only deep_read supplies it; search-result rows stay null.
  readStatuses?: Map<string, ReadStatus>
): Promise<void> {
  const db = context.db as Database | undefined;
  const { userId, workspaceId, sessionId, orgId } = context;
  if (!db || !userId || !workspaceId || !sessionId || sources.length === 0) {
    return;
  }
  // Redesign PR-9 — stamp each source's quality tier at mint (cached registry
  // read; a market-research-firm domain → 'soft_deny'). Inert metadata until
  // MOE_SOFT_DENY flips; then cite drops soft-denied ids from citations.
  const softDenyDomains = await loadSoftDenyDomains(db);
  try {
    await withRLS(db, { userId, orgId: orgId ?? null }, async (tx) => {
      await tx
        .insert(moeSources)
        .values(
          sources.map((s) => ({
            workspaceId,
            sessionId,
            sourceId: s.source_id,
            url: s.url,
            title: s.title,
            // Phase 4 — persist the publication date into the existing
            // moe_sources.published_at column (previously always null).
            // Date-mode column, so parse the ISO string; bad/empty → null.
            publishedAt: s.published_at ? parseDateOrNull(s.published_at) : null,
            excerpt: s.excerpt,
            // Phase 1b — the fuller body for grounding (null when absent).
            bodyText: bodies?.get(s.source_id) ?? null,
            // Phase 2 — deep_read read outcome (null for search results).
            readStatus: readStatuses?.get(s.source_id) ?? null,
            // Redesign PR-9 — source quality tier (default 'standard').
            qualityTier: classifyDomainTier(s.url, softDenyDomains),
          }))
        )
        .onConflictDoNothing({
          target: [moeSources.sessionId, moeSources.sourceId],
        });
    });
  } catch (err) {
    context.logger.warn("moe_sources persistence failed", {
      sessionId,
      count: sources.length,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export default {
  name: "web_search",
  description: MOE_TOOL_DESCRIPTIONS.web_search,
  schema: webSearchInputSchema,
  execute,
  metadata: {
    requires_network: true,
    idempotent: true,
  },
};
