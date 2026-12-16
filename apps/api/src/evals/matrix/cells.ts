/**
 * Moe behavioral matrix — cell taxonomy + seeded index.
 *
 * The matrix enumerates the surface × action × (state | failure-mode |
 * tool-exit-code) cells that the CONTRACT (../CONTRACT.md) says a Moe run
 * must honor. Each cell points at the contract item it asserts
 * (`contractRef`) and carries a coverage `status`:
 *
 *   - "todo"    — no LOCK test yet (the default for a freshly-seeded cell)
 *   - "red"     — a LOCK test exists and pins CURRENT (buggy) behavior;
 *                 a later chunk inverts it once the fix lands
 *   - "covered" — a passing test asserts the TARGET behavior
 *
 * This file is metadata only — it imports nothing from the runtime and
 * changes no behavior. Later chunks (Q5–Q9) author the LOCK tests and
 * flip `status` + `testFile`; Q8 wires the existing route tests in.
 */

/* ── Axes ─────────────────────────────────────────────────────── */

/** Where a guarantee is observed. */
export const SURFACES = [
  "chat-stream",
  "citation-chips",
  "source-panel",
  "canvas-artifact",
  "activity-rail",
  "admin-observability",
] as const;
export type Surface = (typeof SURFACES)[number];

/** What the user (or system) is doing. */
export const ACTIONS = [
  "ask",
  "follow-up",
  "stop",
  "click-source",
  "reload-resume",
  "ingest-doc",
  "rerun-on-block",
  "export",
] as const;
export type Action = (typeof ACTIONS)[number];

/** The 8 run states (CONTRACT Layer 2). */
export const STATES = [
  "streaming",
  "completed",
  "cancelled",
  "failed",
  "partial",
  "degraded",
  "resumed",
  "multi-turn",
] as const;
export type State = (typeof STATES)[number];

/** The 11 failure modes (CONTRACT Layer 3). */
export const FAILURE_MODES = [
  "rate-limit",
  "persist-failure",
  "resumed-replay",
  "mid-run-credits",
  "no-results",
  "injection",
  "deep-read-unreadable",
  "jsonb-unicode-crash",
  "provider-failover",
  "cross-turn-source-collision",
  "search-unavailable",
] as const;
export type FailureMode = (typeof FAILURE_MODES)[number];

export type CellStatus = "todo" | "red" | "covered";

/**
 * One matrix cell. Exactly ONE discriminant is set: `state`, `failureMode`,
 * or a non-empty `toolExitCodes` (the Layer-3b registry-tool exit-code cells,
 * seeded 2c). `contractRef` points at the asserted item (tenet N / L1.N /
 * debt-x / failure-mode name / "Layer 3b — <tool>"). `priority` marks the
 * cells that MUST have an authored LOCK test in Phase 0 (every failure mode +
 * the multi-turn state — the two areas where the known debt lives).
 */
export interface MatrixCell {
  id: string;
  surface: Surface;
  action: Action;
  state?: State;
  failureMode?: FailureMode;
  /**
   * 2c — the registry-tool non-ok exit code(s) this cell covers. The
   * completeness guard (`tool-exit-codes.test.ts`) walks
   * `src/registry-tools/` for every `throw new Error("<code>…")` and every
   * `{ ok: false, code|error: "<code>" }` an `execute` (or a helper it
   * returns) can emit, then fails the build if a discovered code is not
   * listed on any cell here. `toolExitCodes` is a cell's SOLE discriminant
   * (the Layer-3b cells) — exactly like `state` / `failureMode`. Adding the
   * linkage does NOT convert the throw to a typed return; that per-code
   * design pass is 2b.
   */
  toolExitCodes?: string[];
  contractRef: string;
  status: CellStatus;
  /** Path (relative to this dir) of the LOCK test, once authored. */
  testFile?: string;
  priority: boolean;
  note: string;
}

/* ── Seeded cells ─────────────────────────────────────────────── */

/**
 * The seed is metadata only. Phase-0 chunks author the priority LOCK
 * tests (failure modes + multi-turn) and flip status/testFile; Q8
 * marks the already-covered route tests `covered`.
 */
export const CELLS: MatrixCell[] = [
  // Happy path — the baseline every other cell deviates from.
  {
    id: "ask/completed",
    surface: "chat-stream",
    action: "ask",
    state: "completed",
    contractRef: "tenet-7 (cite-only-retrieved) / L1.1",
    status: "covered",
    testFile: "../../routes/moe/__tests__/run-harness.test.ts",
    priority: false,
    note: "MO-3: a research turn streams activity, sources, text with chips and labels, then run:completed with sources. Asserted by run-harness.test.ts.",
  },
  {
    id: "stop/cancelled",
    surface: "chat-stream",
    action: "stop",
    state: "cancelled",
    contractRef: "state:cancelled",
    status: "covered",
    testFile: "../../routes/moe/__tests__/run-abort.test.ts",
    priority: false,
    note: "Mid-stream abort → clean terminal, partial kept. Asserted by run-abort.test.ts (wired Q8).",
  },
  {
    id: "click-source/source-panel",
    surface: "source-panel",
    action: "click-source",
    state: "completed",
    contractRef: "tenet-4 (sources open in-app) / tenet-5",
    status: "todo",
    priority: false,
    note: "Chat citation chip opens the source in the right-side panel (debt-f redo lands in Phase 3).",
  },

  // Multi-turn state — priority (debt-a/-f live here).
  {
    id: "follow-up/multi-turn",
    surface: "chat-stream",
    action: "follow-up",
    state: "multi-turn",
    contractRef: "tenet-17 / debt-a",
    status: "covered",
    testFile: "../../routes/moe/__tests__/run-multi-turn.test.ts",
    priority: true,
    note: "Follow-up in an existing session sends prior history to the provider on turn 2 with the SAME sessionId. Asserted by run-multi-turn.test.ts (wired Q8).",
  },
  {
    id: "follow-up/cross-turn-citation",
    surface: "citation-chips",
    action: "follow-up",
    state: "multi-turn",
    contractRef: "L1.2 (session-stable source identity) / debt-a",
    status: "covered",
    testFile: "../../routes/moe/__tests__/run-multi-turn.test.ts",
    priority: true,
    note: "MO-3: a continuation seeds the source counter (always on); turn 2 mints s2 and gets turn 1 as history. Asserted by run-multi-turn.test.ts (DB).",
  },

  // Failure modes — all priority (CONTRACT Layer 3).
  {
    id: "fail/rate-limit",
    surface: "chat-stream",
    action: "ask",
    failureMode: "rate-limit",
    contractRef: "failure-1",
    status: "covered",
    testFile: "./rate-limit.test.ts",
    priority: true,
    note: "Over daily cost-cap → typed 429 + Retry-After + daily_token_cap_exceeded body, provider never reached. Asserted by rate-limit.test.ts (Q9). The provider per-minute 429 is retried+failed-over (run-failover.test.ts).",
  },
  {
    id: "fail/persist-failure",
    surface: "chat-stream",
    action: "ask",
    failureMode: "persist-failure",
    contractRef: "failure-2",
    status: "todo",
    priority: true,
    note: "appendMessage/finalize write-failure is swallowed-with-warn today (orchestrator.ts ~952/2244/2299). LOCK red deferred to pair with its fix chunk — authoring a pin-only DB-throw test far from the fix is the scaffolding anti-pattern; the lock lands immediately before the surface-the-failure fix that inverts it.",
  },
  {
    id: "fail/resumed-replay",
    surface: "chat-stream",
    action: "reload-resume",
    failureMode: "resumed-replay",
    contractRef: "failure-3 / state:resumed",
    status: "todo",
    priority: true,
    note: "Replay → live-tail seam; no gaps, no double-billing (useRealDb + forced frame gap). LOCK deferred to pair with resume-hardening — a real-DB timing-seam test authored far from its fix risks flakiness for no current signal; lands with the fix.",
  },
  {
    id: "fail/mid-run-credits",
    surface: "chat-stream",
    action: "ask",
    failureMode: "mid-run-credits",
    contractRef: "failure-4",
    status: "todo",
    priority: true,
    note: "Budget exhausted mid-stream currently finalizes completed (no mid-run gate; cost is metered post-hoc). LOCK red deferred to pair with Q14 (MOE_MIDRUN_CREDIT_GATE) — the fix that should finalize partial inverts it. Authored with the fix, not far ahead of it.",
  },
  {
    id: "fail/no-results",
    surface: "chat-stream",
    action: "ask",
    failureMode: "no-results",
    contractRef: "failure-5 / tenet-2",
    status: "red",
    testFile: "./no-results.test.ts",
    priority: true,
    note: "Zero-hit search returns a bare empty array with NO explicit no_results signal (LOCK red); should hand the model an explicit signal + answer best-effort (never refuse). Invert when the signal lands.",
  },
  {
    id: "fail/injection",
    surface: "chat-stream",
    action: "ask",
    failureMode: "injection",
    contractRef: "failure-6",
    status: "covered",
    testFile: "./injection.test.ts",
    priority: true,
    note: "Untrusted scraped content reaches the model wrapped in <web_content> with forged closing tags de-fanged; the frontend output stays raw. Asserted by injection.test.ts (Q8).",
  },
  {
    id: "fail/deep-read-unreadable",
    surface: "chat-stream",
    action: "ask",
    failureMode: "deep-read-unreadable",
    contractRef: "failure-7 / debt-b/e / L1.3",
    status: "todo",
    priority: true,
    note: "MO-3: the old deep-read status label left with the old loop. The engine tells the model when a page could not be read and offers its search passages instead (moe-next/tools.ts); a test is still to write.",
  },
  {
    id: "fail/jsonb-unicode-crash",
    surface: "admin-observability",
    action: "ask",
    failureMode: "jsonb-unicode-crash",
    contractRef: "failure-8 / debt-c",
    status: "covered",
    testFile: "../../lib/__tests__/sanitize-jsonb.test.ts",
    priority: true,
    note: "FIXED+LIVE (#512) — sanitize-jsonb strips null bytes + lone surrogates at the moe_messages write.",
  },
  {
    id: "fail/provider-failover",
    surface: "chat-stream",
    action: "ask",
    failureMode: "provider-failover",
    contractRef: "failure-9",
    status: "covered",
    testFile: "../../moe-next/__tests__/llm-failover.test.ts",
    priority: true,
    note: "MO-3: the research engine retries Fireworks once, then answers from Together; a bad request does not fail over. Asserted by llm-failover.test.ts.",
  },
  {
    id: "fail/cross-turn-source-collision",
    surface: "citation-chips",
    action: "follow-up",
    failureMode: "cross-turn-source-collision",
    contractRef: "failure-10 / debt-a",
    status: "covered",
    testFile: "../../routes/moe/__tests__/run-multi-turn.test.ts",
    priority: true,
    note: "MO-3: turn 2 mints s2 and both sources persist (always on). Asserted by run-multi-turn.test.ts (DB).",
  },
  {
    id: "fail/search-unavailable",
    surface: "chat-stream",
    action: "ask",
    failureMode: "search-unavailable",
    contractRef: "failure-11",
    status: "covered",
    testFile: "./search-unavailable.test.ts",
    priority: true,
    note: "Issue #1-follow-up. A Exa auth/rate-limit/outage/not-configured failure classifies into {ok:false, code, reason} and returns as a normal tool_call:completed (registry-tools/web_search.ts) instead of throwing into the generic tool-error catch that let the model paraphrase it into 'service limitation' prose (issue #1). Unrecognized error text still returns ok:false with the generic code (conservative floor — never silently regresses to model-narrated fiction). Client renders an honest banner on any ok:false, not on successful classification.",
  },

  /* ── Layer 3b — registry-tool exit codes (enumeration derived from source, 2c) ──
   *
   * `tool-exit-codes.test.ts` walks src/registry-tools/ and fails the build
   * when a `throw` / `{ ok: false }` code has no cell below. These cells were
   * seeded from that first run: they make FORGETTING a new exit path
   * impossible. All but the wiring group are `todo` — the per-code decision on
   * what the model should actually be told (typed return? analyst-safe copy?)
   * is 2b, and each cell's note carries the one-line triage. `search-unavailable`
   * codes are covered by the fail/search-unavailable cell above; `budget-reached`
   * is a normal return after #788, not a failure.
   *
   * Two exit shapes are statically un-enumerable and are acknowledged in
   * tool-exit-codes.test.ts's ACKNOWLEDGED_OPAQUE_EXITS instead of here:
   * web_search's classified SearchFailureCode (covered by fail/search-unavailable)
   * and compute_metric's verbatim formula-eval error text (covered by the
   * fail/compute-metric-outline cell's scope + compute_metric.test.ts).
   */
  {
    id: "fail/tool-context-wiring",
    surface: "admin-observability",
    action: "ask",
    toolExitCodes: [
      "read_block_requires_db_in_context",
      "read_block_requires_userId_in_context",
      "read_block_requires_workspaceId_in_context",
      "read_document_requires_db_in_context",
      "read_document_requires_userId_in_context",
      "read_document_requires_workspaceId_in_context",
      "read_pdf_requires_db_in_context",
      "read_pdf_requires_userId_in_context",
      "read_pdf_requires_workspaceId_in_context",
      "web_search_requires_source_registry_in_context_state",
    ],
    contractRef: "Layer 3b — tool context-wiring (not a failure mode; a wiring bug)",
    status: "covered",
    testFile: "../../routes/moe/__tests__/error-redaction.test.ts",
    priority: false,
    note: "The orchestrator failed to thread db/userId/workspaceId/source-registry onto the tool context. The model cannot recover and must NEVER see one of these verbatim. 2c freebie: INTERNAL_ERROR_PATTERNS gains /_requires_\\w+_in_context(_state)?/ so all ten redact to the generic internal-error message before Claude sees them. error-redaction.test.ts asserts it. No per-code design pass needed — these should not exist as model-visible outcomes at all.",
  },
  {
    id: "fail/tool-unreachable-return",
    surface: "chat-stream",
    action: "ask",
    toolExitCodes: ["context_not_wired", "sse_not_wired"],
    contractRef:
      "Layer 3b — assert_fact / generate_image / mint_source_for_url / spawn_canvas_block",
    status: "todo",
    priority: false,
    note: "The return-shaped sibling of fail/tool-context-wiring: a tool called outside the orchestrator (eval harness, smoke endpoint) with no db/SSE bridge. Already a typed {ok:false, code, message} with analyst-safe copy ('unavailable in this context') — Tier-1 shape. 2b: confirm the model-facing contract (never fabricate a fact/source id/canvas write) and add the matrix LOCK; registry-tools/__tests__ already exercise the shape.",
  },
  {
    id: "fail/read-block-not-found",
    surface: "chat-stream",
    action: "ask",
    toolExitCodes: ["block_not_found"],
    contractRef: "Layer 3b — read_block",
    status: "todo",
    priority: false,
    note: "Tier 3 bare identifier — `block_not_found: <block_id>` throws and leaks the raw block id into the model's context. redactInternalErrorForChat does NOT catch it. 2b: convert to a typed {ok:false} with guidance ('that block is not on the canvas — ask the analyst to point you at one').",
  },
  {
    id: "fail/read-document-no-target",
    surface: "chat-stream",
    action: "ask",
    toolExitCodes: ["read_document_no_target"],
    contractRef: "Layer 3b — read_document",
    status: "todo",
    priority: false,
    note: "Tier 2 — the message IS genuine model guidance ('Ask the analyst which document to read... do not guess') but it is delivered as a throw and leaks an identifier prefix. 2b: keep the guidance, ship it as a typed return.",
  },
  {
    id: "fail/read-document-not-found",
    surface: "chat-stream",
    action: "ask",
    toolExitCodes: ["document_not_found_for_workspace"],
    contractRef: "Layer 3b — read_document",
    status: "todo",
    priority: false,
    note: "Tier 3 bare identifier. The requested document_id resolved to no row in this workspace. 2b: typed {ok:false} with 'that document isn't in this workspace'.",
  },
  {
    id: "fail/read-document-wrong-format",
    surface: "chat-stream",
    action: "ask",
    toolExitCodes: ["read_document_wrong_format"],
    contractRef: "Layer 3b — read_document",
    status: "todo",
    priority: false,
    note: "Tier 2 — genuine guidance (route a PDF to read_pdf) delivered as a throw; interpolates the document title into the error string. 2b: typed return, keep the routing hint, drop the title interpolation.",
  },
  {
    id: "fail/read-pdf-not-found",
    surface: "chat-stream",
    action: "ask",
    toolExitCodes: ["file_not_found", "file_not_in_storage"],
    contractRef: "Layer 3b — read_pdf",
    status: "todo",
    priority: false,
    note: "Tier 3 bare identifiers — both leak the raw file_id. `file_not_in_storage` fires from two sites (row has no storage_path; GCS object absent). 2b: one typed {ok:false} covering 'that file isn't readable', no id echo.",
  },
  {
    id: "fail/read-pdf-not-a-pdf",
    surface: "chat-stream",
    action: "ask",
    toolExitCodes: ["not_a_pdf"],
    contractRef: "Layer 3b — read_pdf",
    status: "todo",
    priority: false,
    note: "Tier 3 — `not_a_pdf: <title> (<mimeType>)` throws and leaks both the document title and its MIME type. 2b: typed return that routes the model to read_document without echoing the title.",
  },
  {
    id: "fail/read-pdf-requires-gcs",
    surface: "chat-stream",
    action: "ask",
    toolExitCodes: ["pdf_reading_requires_gcs"],
    contractRef: "Layer 3b — read_pdf",
    status: "todo",
    priority: false,
    note: "Tier 3 and the HIGHEST-priority of this batch — this is the 2026-08-27 incident shape verbatim: an infrastructure detail ('pdf reading requires GCS') thrown into a model that will paraphrase it to the analyst. INTERNAL_ERROR_PATTERNS only matches DB/RLS/API-key shapes, so it is NOT redacted today. 2b: typed {ok:false} with generic 'couldn't read that PDF right now' — never name the storage backend.",
  },
  {
    id: "fail/web-search-missing-query",
    surface: "chat-stream",
    action: "ask",
    toolExitCodes: ["web_search_requires_query_or_deep_read_url"],
    contractRef: "Layer 3b — web_search",
    status: "todo",
    priority: false,
    note: "Tier 3 bare identifier — the model called web_search with neither `queries`/`query` nor `deep_read_url`. Model-recoverable (re-call with a query). 2b: typed {ok:false, code:'missing_query'} with a one-line 'supply a query' steer.",
  },
  {
    id: "fail/assert-fact-rejected",
    surface: "chat-stream",
    action: "ask",
    toolExitCodes: ["invalid_claim", "assert_failed"],
    contractRef: "Layer 3b — assert_fact",
    status: "todo",
    priority: false,
    note: "Already typed {ok:false, code, message} with re-emit guidance (invalid_claim) / DB-failure surface (assert_failed). Tier-1 shape. 2b: confirm assert_failed's message can't relay a raw DB error to the model and add the matrix LOCK.",
  },
  {
    id: "fail/generate-image-failed",
    surface: "canvas-artifact",
    action: "ask",
    toolExitCodes: ["safety_blocked", "provider_error", "storage_failed"],
    contractRef: "Layer 3b — generate_image",
    status: "todo",
    priority: false,
    note: "Already typed {ok:false, code, message}. safety_blocked / provider_error relay the OpenAI error text; storage_failed relays the GCS/DB error text. 2b: decide how much provider text is safe to pass through vs. summarise, then LOCK.",
  },
  {
    id: "fail/mint-source-failed",
    surface: "citation-chips",
    action: "ask",
    toolExitCodes: ["mint_failed"],
    contractRef: "Layer 3b — mint_source_for_url",
    status: "todo",
    priority: false,
    note: "Already typed {ok:false, code:'mint_failed', message} with 'skip the citation cell' guidance — but the message interpolates the raw knowledge-layer error. 2b: keep the guidance, drop the raw error text, LOCK.",
  },
  {
    id: "fail/spawn-canvas-rejected",
    surface: "canvas-artifact",
    action: "ask",
    toolExitCodes: ["invalid_content", "unknown_source", "soft_denied_citation"],
    contractRef: "Layer 3b — spawn_canvas_block",
    status: "todo",
    priority: false,
    note: "Already typed {ok:false, code, message} with re-emit guidance. invalid_content is the single exit code for every per-type content-shape rejection (the validateContent helper's internal reasons all funnel through it — correctly, they are sub-cases). 2b: add the matrix LOCK; no shape change expected.",
  },
  {
    id: "fail/compute-metric-outline",
    surface: "chat-stream",
    action: "ask",
    toolExitCodes: ["missing_inputs"],
    contractRef: "Layer 3b — compute_metric",
    status: "todo",
    priority: false,
    note: "missing_inputs: the formula referenced a variable with no supplied value — typed {ok:false, error:'missing_inputs'} plus model-facing guidance ('provide a value for every variable — I never guess an input'). This cell's scope also covers the acknowledged-opaque exit: compute_metric's `failure()` returns {ok:false, error:<verbatim formula-eval message>} — generic 'fix the formula' guidance, no stable code. 2b: give failure() a real code so the scanner enumerates it.",
  },
];

/** Cells the Phase-0 foundation must each have an authored LOCK test for. */
export const PRIORITY_CELLS = CELLS.filter((c) => c.priority);
