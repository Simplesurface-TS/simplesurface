/* ──────────────────────────────────────────────────────────────
   Moe tool contract.

   This file is the single source of truth for the tools Claude can
   call inside Blitz — a chat-only surface: `web_search`, the
   `read_*` context tools (`read_block`, `read_document`, `read_pdf`),
   and `cite`. Every call is a structured tool_use, never prose the
   frontend has to parse.

   Three places consume these schemas:

   1. Claude API:     passed as `tools` with strict:true so the
                      model is guaranteed to emit valid shapes.
   2. Fastify route:  validates every tool_use block on receipt
                      before executing it or re-streaming it to the
                      frontend.
   3. React UI:       renders each tool_use as a card (web_search
                      result list, citation superscript, etc.).

   Design rules:

   - `web_search` results carry stable `s1/s2/s3…` source IDs;
     `cite` references those IDs via its `source_ids` field. This
     is what makes provenance automatic — the frontend draws the
     edges without guessing.
   - Tool result content is structured JSON, never prose.
     Claude's chat replies are the only place prose lives.

   ────────────────────────────────────────────────────────────── */

import { z } from "zod";

/* ── Source IDs & provenance ───────────────────────────────── */

/**
 * Sources returned by `web_search` are numbered s1, s2, s3 …
 * within a session. Later tool calls reference these IDs in
 * their `source_ids` field; the frontend uses them to render
 * inline `[1]` superscripts and to draw dashed provenance edges
 * from source cards to result blocks.
 */
export const sourceIdSchema = z.string().regex(/^s\d+$/, {
  message: "source_ids must look like s1, s2, s3…",
});

export const sourceSchema = z.object({
  source_id: sourceIdSchema,
  title: z.string(),
  url: z.string().url(),
  /** ISO-8601, or null if the source didn't publish one. */
  published_at: z.string().nullable(),
  /** A short extract used to let the analyst quickly verify. */
  excerpt: z.string(),
  /**
   * The publisher's host ("statista.com"), for the citation chip's card. Null for a workspace file or an attached
   * image (no publisher). Kept when the source is minted; older stored rows derive it from `url` (`sourceSite`).
   */
  site: z.string().nullable(),
});
export type Source = z.infer<typeof sourceSchema>;

/* ── Tool: web_search ──────────────────────────────────────── */

/**
 * Sprint 29.C.2: folded the retired `web_scrape` tool into this
 * schema as the optional `deep_read_url` field. Pre-29.C.2 the
 * model called `web_search(query)` to get a result list and then
 * `web_scrape(url)` to deepen one result; post-29.C.2 it issues
 * one tool call — `web_search(query)` for the search list, or
 * `web_search(deep_read_url)` to fetch + extract the full page
 * content from a known URL. At least one of the two fields must
 * be present (validated in the handler — the schema doesn't list
 * either as `required` so the model can choose).
 *
 * The 12.5g union-stripping precedent in `toolCallEventSchema`
 * applies: persisted `moe_messages.tool_calls` rows carrying the
 * old `name: "web_scrape"` shape are transformed to the new
 * `web_search` shape at read time (see `normalizeToolCallRecord`
 * below) so historical chat traces continue to render.
 */
export const webSearchInputSchema = z.object({
  /**
   * BATCH search — the primary, latency-critical input. Pass EVERY
   * search you need for the current step as one array and they all
   * run concurrently on the server in a single tool call. This is
   * what makes a multi-entity ask (a "top N" list, a comparison, a
   * table) fast: instead of trickling one search per agentic round
   * (each round re-pays model-inference latency), you issue them all
   * at once and get one merged result set back. Strongly prefer this
   * over `query`. Capped at 12 queries per call.
   */
  queries: z.array(z.string().min(1).max(500)).min(1).max(12).optional(),
  /**
   * Single-search convenience / back-compat. Equivalent to
   * `queries: [query]`. Prefer `queries` whenever you have more than
   * one search to run so they execute in parallel.
   */
  query: z.string().min(1).max(500).optional(),
  /**
   * Optional deep-read mode. When set, the tool fetches and
   * extracts the full page content from this URL instead of
   * running a search. Use for known sources you want to read in
   * full (e.g. a result URL from a previous search where the
   * snippet wasn't enough). Takes precedence over `query`/`queries`.
   */
  deep_read_url: z.string().url().optional(),
  /** How fresh results should be. Maps to the search provider's filter. */
  freshness: z.enum(["day", "week", "month", "year", "any"]).optional(),
  /** Domains to include — if set, other domains are filtered out. */
  domain_filter: z.array(z.string()).optional(),
  /** What to focus extraction on when deep_read_url is set. Passed as a query hint to the extractor. Ignored in search mode. */
  focus: z.string().max(500).optional(),
  /** How many results to return. Clamped to a sensible max. Ignored when deep_read_url is set. */
  max_results: z.number().int().min(1).max(20).default(8),
});
export type WebSearchInput = z.infer<typeof webSearchInputSchema>;

/**
 * The output payload for `web_search`. In search mode the tool
 * returns `sources` (the result list). In deep-read mode the
 * tool returns `deep_read` (one extracted page). Exactly one of
 * the two fields will be present per call.
 */
export const webSearchOutputSchema = z.object({
  sources: z.array(sourceSchema).optional(),
  deep_read: z
    .object({
      source_id: sourceIdSchema,
      url: z.string(),
      title: z.string().nullable(),
      content: z.string(),
    })
    .optional(),
});
export type WebSearchOutput = z.infer<typeof webSearchOutputSchema>;

/* ── Tool: read_block ──────────────────────────────────────── */

/**
 * Moe uses this to pull existing canvas context into its prompt.
 * The backend resolves block_id against the workspace and returns
 * a serialized form (the same `content` field `buildNodeContext`
 * produces).
 */
export const readBlockInputSchema = z.object({
  block_id: z.string().uuid(),
});
export type ReadBlockInput = z.infer<typeof readBlockInputSchema>;

export const readBlockOutputSchema = z.object({
  block_id: z.string().uuid(),
  block_type: z.string(),
  content: z.string(),
  tags: z.array(z.string()),
});
export type ReadBlockOutput = z.infer<typeof readBlockOutputSchema>;

/* ── Tool: read_document ──────────────────────────────────── */

/**
 * Moe uses this to pull the analyst's document content into context.
 * The backend resolves the workspace's active document and returns
 * the serialized markdown of its Plate content.
 *
 * For Pass 1 (single doc per workspace), document_id is optional and
 * ignored — the backend always returns the workspace's one document.
 * When Pass 3 introduces multi-doc, the frontend will start passing
 * a specific document_id; the schema is forward-compatible.
 */
export const readDocumentInputSchema = z.object({
  /**
   * Optional explicit document id. If omitted, the backend returns
   * the workspace's active document (the single doc in Pass 1; the
   * analyst's current doc after Pass 3).
   */
  document_id: z.string().uuid().optional(),
});
export type ReadDocumentInput = z.infer<typeof readDocumentInputSchema>;

export const readDocumentOutputSchema = z.object({
  document_id: z.string().uuid(),
  title: z.string(),
  /** Document content serialized as markdown for LLM consumption. */
  content: z.string(),
  /** Character length of the serialized content, for observability. */
  content_length: z.number().int(),
});
export type ReadDocumentOutput = z.infer<typeof readDocumentOutputSchema>;

/* ── Tool: read_pdf ───────────────────────────────────────── */

/**
 * Server-side tool: extracts text from a PDF file stored in the
 * workspace. Moe uses this to read uploaded PDFs — for example,
 * to find data tables, pull facts, or understand document content.
 *
 * The extracted text is returned page-by-page so Moe can reference
 * specific pages.
 */
export const readPdfInputSchema = z.object({
  /** The ID of the file to read (must be a PDF in the workspace). */
  file_id: z.string().uuid(),
  /** Optional page range to extract. Defaults to all pages. */
  start_page: z.number().int().min(1).optional(),
  end_page: z.number().int().min(1).optional(),
});
export type ReadPdfInput = z.infer<typeof readPdfInputSchema>;

export const readPdfOutputSchema = z.object({
  file_id: z.string().uuid(),
  file_name: z.string(),
  total_pages: z.number().int(),
  pages: z.array(
    z.object({
      page_number: z.number().int(),
      text: z.string(),
    })
  ),
});
export type ReadPdfOutput = z.infer<typeof readPdfOutputSchema>;

/* ── Tool: cite ────────────────────────────────────────────── */

/**
 * Emitted mid-synthesis so the frontend can render inline `[1]`
 * superscripts alongside claims. The `claim` string is a short
 * quote or paraphrase — used for the tooltip when the analyst
 * hovers the superscript.
 */
export const citeInputSchema = z.object({
  claim: z.string().min(1).max(500),
  source_ids: z.array(sourceIdSchema).min(1),
});
export type CiteInput = z.infer<typeof citeInputSchema>;

/* ── Anthropic tool definitions (ready to pass to API) ─────── */

/**
 * JSON Schema shapes for each tool, in the form Anthropic's
 * Messages API expects. We derive them from the Zod schemas at
 * runtime rather than hand-writing twice.
 *
 * The surface is chat-only: `web_search`, the `read_*` context
 * tools, and `cite`. The block-mutation tools (`create_block` /
 * `write_to_*`) were retired in 12.5g and their payload schemas
 * removed in the AI-layer rebuild.
 */
export const MOE_TOOL_NAMES = {
  WEB_SEARCH: "web_search",
  READ_BLOCK: "read_block",
  READ_DOCUMENT: "read_document",
  READ_PDF: "read_pdf",
  CITE: "cite",
} as const;

export type MoeToolName = (typeof MOE_TOOL_NAMES)[keyof typeof MOE_TOOL_NAMES];

export const MOE_TOOL_DESCRIPTIONS: Record<MoeToolName, string> = {
  web_search:
    "Search the public web for facts. For ANY ask that needs more than one search — a 'top N' list, a comparison across several companies, a table, or a market-sizing breakdown — pass ALL of the searches at once in the `queries` array; they run concurrently and come back as one merged source list, which is dramatically faster than searching one thing at a time. Use the singular `query` only for a genuinely single lookup. Either way you get sources with stable s1/s2/s3 IDs to reference via cite(). Pass `deep_read_url` instead to fetch and extract the full page content from a known URL when a search snippet isn't enough.",
  read_block:
    "Read the full serialized content of an existing block on the analyst's canvas (e.g. to expand a block whose preview is truncated in the workspace summary). Pass the `block_id` shown as `(id: <uuid>)` beside a block in the workspace summary, or the id from a [trigger_block_id: ...] hint. Only call this with an id you were actually given — never invent or guess a block id. Invoke WITHOUT being asked whenever the user's message includes a [trigger_block_id: ...] hint. Very large blocks are truncated to fit the context window (a marker indicates this) — work from what's returned.",
  read_document:
    "Read the full content of a DOCX document in the analyst's document editor. It reads DOCX files only. Use this whenever the user asks about 'this document', 'the doc', 'what I wrote', or when their message includes a [scope: document] hint. Always call this before answering document-scoped questions; never ask the user to paste their document. If the target document isn't a DOCX, the response carries a `warning` field explaining why content is empty — read it and tell the analyst, don't answer as if you'd read the document. Long documents are truncated to fit the context window (a marker indicates this) — if you need more, ask the analyst to point you at a specific section.",
  read_pdf:
    "Extract text from a PDF file uploaded to the workspace. Use this when the analyst asks you to read, extract, or analyze content from a PDF. Returns page-by-page text. You can specify start_page/end_page to read specific pages. Long PDFs are truncated to fit the context window (a marker indicates this); narrow the start_page/end_page range to read more of a large document.",
  cite: "Emit a citation tied to a specific claim. The frontend renders cite calls as inline [1], [2] markers in your prose. Every factual claim in your chat reply should have at least one cite call. Cite ONE source per call: pass a single source_id. If a claim genuinely rests on several sources, make a separate cite call for each — one claim, one source, one marker (never bundle multiple source_ids into a single cite).",
};

/* ── Tool-call envelope (for streaming to frontend) ────────── */

/**
 * The Moe SSE stream re-emits each tool_use block as one of these
 * envelopes. Frontend code switches on `name` to render the right
 * card (web_search → source list, cite → inline marker, etc.).
 *
 * Sprint 12.5g: pruned to the chat-only Moe surface. The retired
 * tool literals (`create_block`, `write_to_block`, `write_to_document`,
 * `write_to_sheet`, `write_to_slide`) are gone from the
 * discriminated union — those events can no longer fire.
 *
 * This is internal to Blitz — not sent to Claude.
 */
export const toolCallEventSchema = z.discriminatedUnion("name", [
  z.object({
    name: z.literal("web_search"),
    tool_use_id: z.string(),
    input: webSearchInputSchema,
    output: webSearchOutputSchema.nullable(),
    status: z.enum(["running", "completed", "errored"]),
    error: z.string().optional(),
    latency_ms: z.number().optional(),
  }),
  z.object({
    name: z.literal("read_block"),
    tool_use_id: z.string(),
    input: readBlockInputSchema,
    output: readBlockOutputSchema.nullable(),
    status: z.enum(["running", "completed", "errored"]),
    error: z.string().optional(),
    latency_ms: z.number().optional(),
  }),
  z.object({
    name: z.literal("read_document"),
    tool_use_id: z.string(),
    input: readDocumentInputSchema,
    output: readDocumentOutputSchema.nullable(),
    status: z.enum(["running", "completed", "errored"]),
    error: z.string().optional(),
    latency_ms: z.number().optional(),
  }),
  z.object({
    name: z.literal("read_pdf"),
    tool_use_id: z.string(),
    input: readPdfInputSchema,
    output: readPdfOutputSchema.nullable(),
    status: z.enum(["running", "completed", "errored"]),
    error: z.string().optional(),
    latency_ms: z.number().optional(),
  }),
  z.object({
    name: z.literal("cite"),
    tool_use_id: z.string(),
    input: citeInputSchema,
    // Phase 1 (trust substrate) — cite now returns the VALIDATED set of cited
    // source ids (`{ cited_source_ids }`). `.nullable()` keeps back-compat with
    // pre-Phase-1 persisted tool_calls that recorded `output: null`.
    output: z.object({ cited_source_ids: z.array(z.string()) }).nullable(),
    status: z.literal("completed"),
  }),
]);
export type ToolCallEvent = z.infer<typeof toolCallEventSchema>;

/* ── Read-time transforms for retired tool names ──────────── */

/**
 * Sprint 29.C.2 — read-time transform for the `web_scrape` →
 * `web_search` fold. Persisted `moe_messages.tool_calls` JSONB
 * rows from before 29.C.2 carry `name: "web_scrape"` with an
 * `input.url` field (and optional `input.focus`); post-29.C.2
 * the model emits one tool name (`web_search`) and the deepen
 * URL lives in `input.deep_read_url`. Mirrors the 12.5g
 * union-stripping pattern (see comment block ~150 lines above):
 * we keep the persisted data immutable and translate at the
 * read boundary.
 *
 * The transform is shape-only — no DB migration is run. Old
 * rows continue to deserialize; new rows already match the new
 * shape and pass through unchanged.
 *
 * Two read sites consume this:
 *   - server: `loadRunMessages` (apps/api/src/routes/moe/persistence.ts)
 *     and the `GET /workspaces/:wsid/moe/runs/:runId` route map
 *     each persisted `tool_calls[i]` through this transform
 *     before returning to the client.
 *   - client: live SSE consumers do NOT need it (post-29.C.2
 *     the orchestrator never emits `web_scrape` events again);
 *     it's purely a historical-data shim.
 */
export interface NormalizedToolCallRecord {
  tool_use_id: string;
  name: string;
  status: "completed" | "errored";
  input?: unknown;
  output?: unknown;
  error?: string;
  latency_ms?: number;
}

export function normalizeToolCallRecord(record: unknown): NormalizedToolCallRecord | null {
  if (!record || typeof record !== "object") return null;
  const r = record as Record<string, unknown>;
  const name = typeof r.name === "string" ? r.name : "";
  const tool_use_id = typeof r.tool_use_id === "string" ? r.tool_use_id : "";
  const status = r.status === "errored" ? "errored" : "completed";

  if (name === "web_scrape") {
    // Old shape: { name: "web_scrape", input: { url, focus? }, output: { url, title, content } }.
    // New shape: { name: "web_search", input: { deep_read_url, focus? }, output: { deep_read: {...} } }.
    const oldInput = (r.input as Record<string, unknown> | undefined) ?? {};
    const url = typeof oldInput.url === "string" ? oldInput.url : undefined;
    const focus = typeof oldInput.focus === "string" ? oldInput.focus : undefined;
    const newInput: Record<string, unknown> = {};
    if (url !== undefined) newInput.deep_read_url = url;
    if (focus !== undefined) newInput.focus = focus;

    let newOutput: unknown = r.output ?? null;
    const oldOutput = r.output as Record<string, unknown> | null | undefined;
    if (oldOutput && typeof oldOutput === "object" && "content" in oldOutput) {
      newOutput = {
        deep_read: {
          source_id: typeof oldOutput.source_id === "string" ? oldOutput.source_id : "s0",
          url: typeof oldOutput.url === "string" ? oldOutput.url : (url ?? ""),
          title: typeof oldOutput.title === "string" ? oldOutput.title : null,
          content: typeof oldOutput.content === "string" ? oldOutput.content : "",
        },
      };
    }

    return {
      tool_use_id,
      name: "web_search",
      status,
      input: newInput,
      output: newOutput,
      error: typeof r.error === "string" ? r.error : undefined,
      latency_ms: typeof r.latency_ms === "number" ? r.latency_ms : undefined,
    };
  }

  // Pass-through for everything else (already in the new shape).
  return {
    tool_use_id,
    name,
    status,
    input: r.input,
    output: r.output,
    error: typeof r.error === "string" ? r.error : undefined,
    latency_ms: typeof r.latency_ms === "number" ? r.latency_ms : undefined,
  };
}

/**
 * Map an array of persisted tool-call records through
 * `normalizeToolCallRecord`, dropping any that fail to
 * normalize. Returns a new array; does not mutate the input.
 */
export function normalizeToolCallRecords(records: unknown): NormalizedToolCallRecord[] {
  if (!Array.isArray(records)) return [];
  const out: NormalizedToolCallRecord[] = [];
  for (const r of records) {
    const n = normalizeToolCallRecord(r);
    if (n !== null) out.push(n);
  }
  return out;
}
