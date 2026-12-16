/**
 * Search provider seam (redesign PR-7). A thin interface over "run one web
 * search" + "extract one page", so the concrete backend (Exa) is swappable
 * without the
 * web_search tool knowing which one it's talking to. The markdown-exfil
 * neutralization and the source-registry / DB persistence stay ABOVE this
 * seam in web_search.ts — a provider only fetches.
 */

/** One raw web result, before the tool wraps/persists it. */
export interface RawSearchResult {
  title?: string;
  url?: string;
  /** Snippet / description text. */
  content?: string;
  /** ISO-ish publication date when the provider surfaces one. */
  publishedDate?: string;
}

/** The outcome of a single-query search: its results + the provider's spend. */
export interface SearchOutcome {
  results: RawSearchResult[];
  /** Real upstream cost for this ONE query, in USD (metered by the tool). */
  costUsd: number;
}

/** The outcome of a single-page extract (deep read). */
export interface DeepReadOutcome {
  title: string | null;
  /** The full extracted page body (the tool trims + neutralizes it). */
  rawContent: string;
  /** Real upstream cost for this extract, in USD. */
  costUsd: number;
}

/** A swappable web-search backend. Stateless per call; constructed per run. */
export interface SearchProvider {
  /** Attribution name for metering ("exa"). */
  readonly name: string;
  /** Run ONE query. The tool fans a batch out through a bounded pool. */
  searchOne(query: string, opts: { maxResults: number }): Promise<SearchOutcome>;
  /** Extract ONE page's content. Throws on a total extract failure. */
  deepRead(url: string, focus?: string): Promise<DeepReadOutcome>;
}
