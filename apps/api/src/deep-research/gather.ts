// The gather tool: a search that reads every page it finds (engine-launch-scope.md §2.2, §7). GPT-Researcher read
// about 20 pages a section without a read decision (about 4 queries × 5 results, each result's text from Exa); a
// helper that searched and then chose what to `read` would see far fewer. So one gather call:
//   1. searches once, asking Exa for each result's page text and its highlights in the same call;
//   2. has the search writer (queries.ts: a skill and a model, both bench content) write further searches from what
//      the first one found, and runs them at once;
//   3. keeps every new page whole in the evidence store (the number check re-reads it later; never a prompt), skips
//      pages it already holds (by URL, across every helper of the run) and pages that are walls or empty;
//   4. shows the model a few passages per page, picked by Exa's highlights (default), by shared words, or by
//      embeddings (one setting), each with a citable id;
//   5. leaves no site out (Joshua, 22 Oct): a market-research firm's page or a low-quality site (social posts, content
//      farms) is labelled by the domain registry's tier and listed after the others. The section writer's skill says
//      when to use them (social sentiment, or when data is scarce). Labels and order only: never a filter.
// Every number above is a bench setting; Exa's /search is paced per process (exa.ts paceSearch).
import { exaSearch, searchExcludedDomains, type SearchHit } from "../lib/search-providers/exa.js";
import { defineNumber, defineTable, defineText, fill } from "../moe-content/store.js";
import { addPassage, webSource, type Source } from "../moe-next/evidence.js";
import { providerKey } from "../moe-next/keys.js";
import { judgePage } from "../moe-next/page-check.js";
import { highlightParagraphs, pickByWords, toParagraphs } from "../moe-next/passages.js";
import type { ToolSpec } from "../moe-next/llm.js";
import type { ToolCtx } from "../moe-next/tools.js";
import { writeSubQueries, type QueryWriter } from "./queries.js";

// ---------------------------------------------------------------- settings (bench)

/** Results each search returns (Exa's cap is 10). Pages a gather reads ≈ results × searches. */
export const gatherResults = defineNumber("setting:gather.results", 5);
/** Searches one gather runs: the first, plus this many minus one written by the search writer. */
export const gatherSearches = defineNumber("setting:gather.searches", 4);
/** Characters of each page's text kept (as the research loop asked Exa: EXA_TEXT_CHARS). */
export const gatherPageChars = defineNumber("setting:gather.page_chars", 20_000);
/** Passages shown to the model per page. */
export const gatherPassagesPerPage = defineNumber("setting:gather.passages_per_page", 3);
/** The longest passage shown. */
export const gatherPassageChars = defineNumber("setting:gather.passage_chars", 1_400);
/** The longest highlight Exa returns for a page. */
export const gatherHighlightChars = defineNumber("setting:gather.highlight_chars", 1_200);
/** How passages are picked: 0 Exa's highlights (then shared words), 1 shared words only, 2 embeddings. */
export const gatherPickMode = defineNumber("setting:gather.pick_mode", 0);
/** What the passages are picked for: Exa's highlight query, the shared-words focus and the embedding query alike. */
export const PICK_QUERY = defineText("prompt:gather.PICK_QUERY", "{{focus}}");
/** The embedding model (pick mode 2), as OpenRouter names it. */
export const EMBEDDING_MODEL = defineText("prompt:gather.EMBEDDING_MODEL", "baai/bge-m3");
/** 1: leave out the excluded-domains rule's sites at search time, as the search tool does. 0 (default): keep them, ranked lower. */
export const gatherLeaveOutListed = defineNumber("setting:gather.leave_out_listed", 0);
/** What the helper is told beside a page of a lower tier. */
const TIER_NOTES = defineTable("prompt:gather.TIER_NOTES", {
  soft_deny:
    "a market-research firm's page: use it to reason and cross-check; cite it only when no other source gives the figure, and say whose estimate it is",
  low_quality:
    "a low-quality site (social posts, a content farm): use it only when the research calls for it, such as what people say, or when nothing better has the fact",
});

type Tier = "standard" | "soft_deny" | "low_quality";
const TIER_ORDER: Record<Tier, number> = { standard: 0, soft_deny: 1, low_quality: 2 };

/** With no registry lookup, the excluded-domains rule's sites read as low quality (a host or a subdomain of one). */
function listedAsLow(url: string): Tier {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "standard";
  }
  return searchExcludedDomains().some((d) => host === d || host.endsWith(`.${d}`))
    ? "low_quality"
    : "standard";
}

// ---------------------------------------------------------------- words

const WORDS = {
  description:
    "Search the web and read every page found. One call runs several searches on the query (the first as you " +
    "write it, the rest written to cover what it missed), reads each new page, and gives back the passages most " +
    "relevant to `focus`, each with a citable id like [S3.1]. Use one call per part of what you need; send " +
    "several at once.",
  query: "What to look for, phrased the way a good source would state it.",
  focus:
    'What you need from the pages, e.g. "annual unit sales FY2021-FY2025 and market shares". Passages are picked for it.',
};

/** The tool's description and its parameters' words, as one table (as the other tools' specs are). */
const SPEC_TEXTS = defineTable("prompt:gather.SPEC", WORDS);

/** gather's spec as the request's content scope words it. */
export function gatherSpec(): ToolSpec {
  const t = SPEC_TEXTS();
  return {
    type: "function",
    function: {
      name: "gather",
      description: t.description,
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: t.query },
          focus: { type: "string", description: t.focus },
          country: { type: "string", description: "Two-letter country code, e.g. IN." },
          since: {
            type: "string",
            description: "Only material published on or after this date (YYYY-MM-DD).",
          },
        },
        required: ["query"],
      },
    },
  };
}

/** What the model and the chat read. */
const RESULTS = defineTable("prompt:gather.RESULTS", {
  empty: "The query was empty.",
  budget: "The search budget for this question is used up. Write the answer from what you have.",
  none: 'No results for "{{query}}". Try other words, a broader query, or fewer filters.',
  head: 'Read {{pages}} new pages for "{{query}}" (searches: {{searches}}). Quote and cite them with these ids:',
  seen: "Already read for this question: {{ids}}. Cite the passages you were shown for them.",
  skipped: "{{count}} pages came back empty or behind a wall and were left out.",
});
const LINES = defineTable("copy:gather.LINES", {
  read: "Searched the web · {{pages}} pages read",
  none: "Searched the web · no results",
  nothing_new: "Searched the web · nothing new",
});

// ---------------------------------------------------------------- the call

type Args = Record<string, unknown>;

export type GatherDeps = {
  /** Writes the further searches (default: the model, queries.ts). */
  writeQueries?: QueryWriter;
  /** Embeds texts (pick mode 2). Default: OpenRouter. */
  embed?: Embedder;
};

const header = (s: Source) =>
  `[${s.id}] ${s.title}${s.site ? ` — ${s.site}` : ""}${s.published ? ` — ${s.published}` : ""}`;

/** Runs one gather. Spends against the helper's search budget: one unit per search Exa runs. */
export async function gather(args: Args, ctx: ToolCtx, deps: GatherDeps = {}): Promise<string> {
  const words = RESULTS();
  const query = String(args.query || "").trim();
  if (!query) return words.empty;
  if (ctx.used.searches >= ctx.budget.searches) return words.budget;
  const focus = String(args.focus || "").trim();
  const pickFor = fill(PICK_QUERY(), { focus: focus || query, query }).trim() || query;
  const country =
    typeof args.country === "string" && /^[a-z]{2}$/i.test(args.country) ? args.country : undefined;
  const since =
    typeof args.since === "string" && !isNaN(Date.parse(args.since)) ? args.since : undefined;
  const pageChars = gatherPageChars();
  const t0 = Date.now();
  let usd = 0;

  /** One Exa search, or null when the helper's search budget is used up (several gathers may run at once: each search
   *  is counted against the budget as it starts, so together they never pass it). */
  const searchOnce = async (q: string): Promise<SearchHit[] | null> => {
    if (ctx.used.searches >= ctx.budget.searches) return null;
    ctx.used.searches++;
    const { hits, usd: u } = await exaSearch({
      query: q,
      num: gatherResults(),
      text: pageChars,
      highlightQuery: pickFor,
      highlightChars: gatherHighlightChars(),
      exclude: gatherLeaveOutListed() === 1,
      ...(country ? { country } : {}),
      ...(since ? { since } : {}),
    });
    usd += u;
    return hits;
  };

  const first = await searchOnce(query);
  if (!first) return words.budget;
  const searches = [query];
  const hits: SearchHit[] = [...first];
  const more = Math.min(gatherSearches() - 1, ctx.budget.searches - ctx.used.searches);
  if (more > 0) {
    const written = await (deps.writeQueries ?? writeSubQueries)({
      query,
      focus,
      found: first.map((h) => h.title).filter(Boolean),
      count: more,
      tier: ctx.tier ?? "casual",
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });
    usd += written.usd;
    const runs = await Promise.allSettled(written.queries.map((q) => searchOnce(q)));
    runs.forEach((r, i) => {
      if (r.status !== "fulfilled" || !r.value) return;
      searches.push(written.queries[i]!);
      hits.push(...r.value);
    });
  }

  // Every page once: a URL already held (this call, or another helper's earlier one) is not stored or shown again.
  const fresh: { src: Source; hit: SearchHit; paras: string[]; tier: Tier }[] = [];
  const tierOf = ctx.sourceTier ?? listedAsLow;
  const seen: string[] = [];
  let skipped = 0;
  for (const h of hits) {
    const src = webSource(ctx.ev, h);
    if (ctx.ev.pages[src.id] || fresh.some((f) => f.src.id === src.id)) {
      if (!seen.includes(src.id) && !fresh.some((f) => f.src.id === src.id)) seen.push(src.id);
      continue;
    }
    const text = (h.text ?? "").slice(0, pageChars);
    if (!text.trim() || !judgePage(text).ok) {
      skipped++;
      continue;
    }
    ctx.ev.setPage(src.id, text, {
      state: text.length >= pageChars ? "cut" : "full",
      how: "search",
    });
    src.depth = "page";
    fresh.push({ src, hit: h, paras: toParagraphs(text), tier: tierOf(h.url) });
  }
  // Lower tiers last (a stable sort: search order holds within a tier).
  fresh.sort((a, b) => TIER_ORDER[a.tier] - TIER_ORDER[b.tier]);

  // Passages per page, by the pick mode; embeddings fall back to highlights when they cannot be had.
  const per = Math.max(1, gatherPassagesPerPage());
  const chars = gatherPassageChars();
  const clip = (s: string) => (s.length > chars ? s.slice(0, chars - 1).trimEnd() + "…" : s);
  const byHighlights = (f: (typeof fresh)[number]) => {
    const got = highlightParagraphs(f.paras, f.hit.highlights, { max: per, chars });
    return got.length ? got : pickByWords(f.paras, pickFor, per).map(clip);
  };
  let picked: string[][];
  const mode = gatherPickMode();
  if (mode === 2 && fresh.length) {
    const emb = await pickByEmbedding(fresh, pickFor, per, deps.embed ?? openRouterEmbed).catch(
      () => null
    );
    if (emb) usd += emb.usd;
    picked = emb ? emb.picked.map((ps) => ps.map(clip)) : fresh.map(byHighlights);
  } else if (mode === 1) {
    picked = fresh.map((f) => pickByWords(f.paras, pickFor, per).map(clip));
  } else {
    picked = fresh.map(byHighlights);
  }

  const notes = TIER_NOTES();
  const blocks = fresh.map((f, i) => {
    const ps = picked[i]!.map((t) => addPassage(ctx.ev, f.src, t, { how: "search" }));
    const label = f.tier === "standard" ? "" : ` (${notes[f.tier]})`;
    return [header(f.src) + label, ...ps.map((p) => `  [${p.id}] ${p.text}`)].join("\n");
  });

  const ms = Date.now() - t0;
  ctx.spend(usd, "search", { ms, input: { query, searches } });
  const lines = LINES();
  ctx.activity({
    kind: "search",
    text: fresh.length
      ? fill(lines.read!, { pages: String(fresh.length) })
      : seen.length
        ? lines.nothing_new!
        : lines.none!,
    detail: searches.join("; ").slice(0, 500),
    ids: fresh.map((f) => f.src.id),
    count: fresh.length,
    line: "gather.read",
    trace: {
      ms,
      input: { query, ...(focus ? { focus } : {}), searches },
      output: {
        pages: fresh.length,
        seen: seen.length,
        skipped,
        lower: fresh.filter((f) => f.tier !== "standard").length,
        ids: fresh.map((f) => f.src.id),
      },
    },
  });
  if (!fresh.length && !seen.length) return fill(words.none!, { query });
  return [
    fill(words.head!, {
      pages: String(fresh.length),
      query,
      searches: searches.join("; "),
    }),
    "",
    blocks.join("\n\n"),
    seen.length ? `\n${fill(words.seen!, { ids: seen.join(", ") })}` : "",
    skipped ? `\n${fill(words.skipped!, { count: String(skipped) })}` : "",
  ]
    .filter((x) => x !== "")
    .join("\n");
}

// ---------------------------------------------------------------- embeddings (pick mode 2)

/** Vectors for texts, in order, and what they cost. */
export type Embedder = (texts: string[]) => Promise<{ vectors: number[][]; usd: number }>;

const cosine = (a: number[], b: number[]) => {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * (b[i] ?? 0);
    na += a[i]! * a[i]!;
    nb += (b[i] ?? 0) * (b[i] ?? 0);
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
};

/** The `per` paragraphs of each page closest to the query, in reading order. One embedding call for the gather. */
export async function pickByEmbedding(
  pages: { paras: string[] }[],
  query: string,
  per: number,
  embed: Embedder
): Promise<{ picked: string[][]; usd: number }> {
  const all = pages.flatMap((p) => p.paras);
  const { vectors, usd } = await embed([query, ...all]);
  if (vectors.length !== all.length + 1) throw new Error("embeddings came back short");
  const q = vectors[0]!;
  let at = 1;
  const picked = pages.map((p) => {
    const scored = p.paras.map((t, i) => ({ i, t, s: cosine(q, vectors[at + i]!) }));
    at += p.paras.length;
    return scored
      .sort((a, b) => b.s - a.s)
      .slice(0, per)
      .sort((a, b) => a.i - b.i)
      .map((x) => x.t);
  });
  return { picked, usd };
}

/** OpenRouter's embeddings endpoint (OpenRouter is already a listed processor). */
export const openRouterEmbed: Embedder = async (texts) => {
  const key = providerKey("openrouter");
  if (!key) throw new Error("The OpenRouter key is not configured.");
  const res = await fetch("https://openrouter.ai/api/v1/embeddings", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: EMBEDDING_MODEL().trim(),
      input: texts,
      provider: { data_collection: "deny" },
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`embeddings: HTTP ${res.status}`);
  const j = (await res.json()) as {
    data?: { embedding: number[]; index: number }[];
    usage?: { cost?: number };
  };
  const vectors = [...(j.data ?? [])].sort((a, b) => a.index - b.index).map((d) => d.embedding);
  return { vectors, usd: j.usage?.cost ?? 0 };
};
