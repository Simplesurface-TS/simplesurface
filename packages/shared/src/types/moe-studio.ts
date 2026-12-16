/**
 * Moe Studio — shared types + Zod schemas.
 *
 * Single validation contract shared by the API route layer
 * (apps/api/src/routes) and the web client (apps/web). Schemas are
 * grouped by surface:
 *
 *   Connector tool-id helpers
 *     `connector:<uuid>` id ↔ `connector_<uuid>` chat-tool-name shims
 *
 *   BYOK surface
 *     providerEnum (6 LLM providers)
 *     POST /api/user/api-keys body schema (union of apiKey string
 *     and serviceAccount JSON for Gemini)
 *     UserApiKeyStatus response type (NEVER includes decrypted bytes)
 *
 *   Run-execution signals (missing-key)
 *     MISSING_KEY_ERROR + the JSON/SSE shapes that carry it
 *
 *   BYO-API connector definitions (CRUD surface)
 *     create/update/test schemas + redacted ConnectorSummary
 *
 *   Agents — user-authored conversational personas (CRUD surface)
 *
 * Reference: docs/MOE_STUDIO_SPEC.md §4, §5
 */

import { z } from "zod";

// ────────────────────────────────────────────────────────────────
// Connector tool-id helpers
// ────────────────────────────────────────────────────────────────

/**
 * `connector:<uuid>` tool-id pattern. A connector's `toolId` is the
 * literal prefix `connector:` followed by the connector's UUID, so the
 * dispatcher can route first-party tools (code) vs user connectors (DB)
 * off the same column.
 */
const CONNECTOR_TOOL_ID_RE =
  /^connector:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** Type-guard: is this tool id a `connector:<uuid>` reference? */
export function isConnectorToolId(
  toolId: string | null | undefined
): toolId is `connector:${string}` {
  return typeof toolId === "string" && CONNECTOR_TOOL_ID_RE.test(toolId);
}

/** Extract the bare UUID from a `connector:<uuid>` tool id (null if not one). */
export function connectorIdFromToolId(toolId: string | null | undefined): string | null {
  return isConnectorToolId(toolId) ? toolId.slice("connector:".length) : null;
}

/** Build a `connector:<uuid>` tool id from a bare connector UUID. */
export function toolIdFromConnectorId(connectorId: string): `connector:${string}` {
  return `connector:${connectorId}`;
}

export const connectorToolIdSchema = z.string().regex(CONNECTOR_TOOL_ID_RE, {
  message: "Connector tool id must be `connector:<uuid>`",
});

/**
 * Anthropic tool names must match `^[a-zA-Z0-9_-]{1,64}$` — a colon is
 * illegal — so a connector's CHAT-facing tool name (the name the model
 * sees in the tool spec and emits in a `tool_use` block) uses an
 * underscore: `connector_<uuid>`. The canonical STORED id keeps the colon
 * form (`connector:<uuid>`, see {@link toolIdFromConnectorId}); this is
 * only the on-the-wire alias. A uuid is 36 chars of `[0-9a-f-]`, so
 * `connector_<uuid>` is 46 chars and well within the 64-char limit.
 */
const CONNECTOR_TOOL_NAME_RE =
  /^connector_[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** Build a connector's Anthropic-safe chat tool name (`connector_<uuid>`). */
export function connectorToolName(connectorId: string): string {
  return `connector_${connectorId}`;
}

/** Type-guard: is this an Anthropic-wire connector tool name (`connector_<uuid>`)? */
export function isConnectorToolName(
  name: string | null | undefined
): name is `connector_${string}` {
  return typeof name === "string" && CONNECTOR_TOOL_NAME_RE.test(name);
}

/** Extract the bare UUID from a `connector_<uuid>` chat tool name (null if not one). */
export function connectorIdFromToolName(name: string | null | undefined): string | null {
  return isConnectorToolName(name) ? name.slice("connector_".length) : null;
}

// ────────────────────────────────────────────────────────────────
// Phase B4 — BYOK surface
// ────────────────────────────────────────────────────────────────

/**
 * Canonical BYOK provider list. Mirrors the CHECK constraint baked
 * into `user_api_keys.provider` in B1's migration. Widen only by
 * adding the value in BOTH places.
 */
export const providerEnum = z.enum([
  "anthropic",
  "openai",
  "gemini",
  "groq",
  "fireworks",
  "perplexity",
]);
export type MoeStudioProvider = z.infer<typeof providerEnum>;

/**
 * String-key shape — used by Anthropic / OpenAI / Groq / Fireworks /
 * Perplexity. The 10–500 char range is wide enough to cover real
 * Anthropic / OpenAI key formats (sk-… plus org prefix can hit ~200
 * chars) without admitting empty/garbage payloads.
 */
export const apiKeyStringSchema = z.object({
  apiKey: z.string().min(10).max(500),
});

/**
 * Service-account shape — Gemini via Vertex AI. The full SA JSON
 * (project_id / private_key / client_email / …) is accepted as a
 * record; the route's validator does structural validation (B4 ships
 * structural-only; a full Vertex token-mint ping is deferred to
 * first-use, called out in the commit body).
 */
export const apiKeyServiceAccountSchema = z.object({
  serviceAccount: z.record(z.string(), z.unknown()),
});

/**
 * POST /api/user/api-keys body schema.
 *
 * `key` is a union of the string-key shape (Anthropic / OpenAI / Groq
 * / Fireworks / Perplexity) and the service-account shape (Gemini).
 * The route validates that the right shape matches the provider, but
 * the schema admits both at parse time so a single endpoint serves
 * every provider.
 */
export const postUserApiKeySchema = z.object({
  provider: providerEnum,
  key: z.union([apiKeyStringSchema, apiKeyServiceAccountSchema]),
});

export type PostUserApiKeyInput = z.infer<typeof postUserApiKeySchema>;

/**
 * Response shape for GET /api/user/api-keys — one row per provider
 * the user has stored a key for. NEVER includes decrypted bytes —
 * the API only returns metadata so the Settings page can render
 * "Anthropic: validated 2026-05-12" without ever round-tripping the
 * secret.
 */
export interface UserApiKeyStatus {
  provider: MoeStudioProvider;
  validatedAt: string | null;
  validationError: string | null;
  createdAt: string;
  updatedAt: string;
}

// ────────────────────────────────────────────────────────────────
// Run-execution signals (resume + missing-key)
//
// Shared between the API run paths (Expert runs + conversational Moe)
// and the web clients so the frontend can catch them precisely. Both
// signals are intentionally non-fatal: instead of ejecting the analyst
// with a generic error, the run surfaces a structured, catchable shape
// the UI can act on (collect a BYOK key, or offer "Resume").
// ────────────────────────────────────────────────────────────────

/**
 * Canonical error code for a run that cannot proceed because the user
 * lacks a usable provider credential (no BYOK key AND the demo path
 * can't serve them — demo allowance exhausted, or the demo provider
 * is not configured). Surfaced WITHOUT charging a demo Run or running
 * any step.
 *
 * Two transports carry it so every consumer sees the same shape:
 *   - Pre-stream (Expert runs): a 4xx JSON body
 *       `{ error: "missing_key", provider, providers }`.
 *   - In-stream (conversational Moe, where the SSE stream is already
 *     open by the time the credential resolves): an SSE event
 *       `{ type: "missing_key", provider, providers }`.
 *
 * `provider` is the first provider the run needs a key for (the one
 * the UI prompts for first); `providers` is the full set so a
 * multi-provider Expert can collect all needed keys in one pass.
 */
export const MISSING_KEY_ERROR = "missing_key" as const;

/**
 * Pre-stream JSON body for the missing-key signal (Expert runs). The
 * status code is a 4xx (402 Payment Required — "supply BYOK to
 * continue") so existing `!resp.ok` branches still treat it as a
 * non-success, but the `error` discriminator lets the client peel off
 * the structured retry path instead of showing a dead-end.
 */
export interface MissingKeyErrorBody {
  error: typeof MISSING_KEY_ERROR;
  /** First provider needing a key — the one the UI prompts for first. */
  provider: MoeStudioProvider;
  /** All providers this run needs a key for (deduped, run order). */
  providers: MoeStudioProvider[];
}

/**
 * In-stream SSE event shape for the missing-key signal (conversational
 * Moe). Mirrors {@link MissingKeyErrorBody} minus the `error` field —
 * the `type` discriminator is the SSE convention.
 */
export interface MissingKeySseEvent {
  type: typeof MISSING_KEY_ERROR;
  provider: MoeStudioProvider;
  providers: MoeStudioProvider[];
}

// ────────────────────────────────────────────────────────────────
// Phase 0b — Moe activity event (observability)
//
// A structured, human-readable narration of the orchestrator's
// progress, emitted ALONGSIDE the raw `tool_call:*` lifecycle (never
// in place of it). It carries the timing + source-accrual signal that
// (a) lets us baseline per-round / per-tool latency on prod today and
// (b) feeds the Phase-3 "Activity" tab — a tool-grounded activity trace,
// NOT raw chain-of-thought. Additive: an older client that doesn't
// handle `activity` silently ignores it (dispatch `default`), and the
// Redis event store tees it transparently for resume.
// ────────────────────────────────────────────────────────────────

export const MOE_ACTIVITY_EVENT = "activity" as const;

/**
 * What the engine is doing when an activity frame is emitted — drives
 * the activity-feed verb/icon. In today's single agentic loop the set
 * is derived from the tool being dispatched (search/read/verify/
 * synthesize) plus the per-round `reflect` marker and the terminal
 * `complete`. The Phase-2 research engine will populate these from real
 * plan→search→read→reflect→synthesize phases rather than from tool names.
 */
export type MoeActivityAction =
  | "reflect"
  | "search"
  | "read"
  | "synthesize"
  | "verify"
  | "complete";

/**
 * The chat window's step kinds (LEAD-CONTRACT.md §8.3): the icon of a line in the working strip's step list.
 * `round` is the raw fact line sent when one research round's actions are issued ("Searching German capsule sales
 * 2024; reading statista.com"); the others are what came back.
 */
export type MoeStepKind =
  | "round"
  | "search"
  | "read"
  | "calc"
  | "check"
  | "image"
  | "file"
  | "canvas"
  | "note";

export interface MoeActivitySseEvent {
  type: typeof MOE_ACTIVITY_EVENT;
  /**
   * Coarse phase label. The current single-loop engine always sends
   * `"run"`; the Phase-2 engine populates real phase names
   * (plan/search/read/reflect/synthesize) without changing this shape.
   */
  phase: string;
  /** 1-based research round this activity belongs to (0 before the first round). */
  round: number;
  /** What the engine is doing — see {@link MoeActivityAction}. */
  action: MoeActivityAction;
  /**
   * The step's line, complete as the analyst reads it ("Searched the web · 6 results"). Never a model or tool name,
   * never reasoning, never a raw search query (that is `detail`).
   */
  label: string;
  /** Wall-clock ms since run start when this frame was emitted. */
  elapsedMs: number;
  /** Distinct sources collected so far this run. */
  sourcesSoFar: number;
  /** Unique within the run. A `round` step is `r<n>`; `activity:phrased` points back at it. */
  stepId: string;
  kind: MoeStepKind;
  /** The number the label states, when it states one: results of a search, claims checked, actions in a round. */
  count?: number;
  /** What the step worked on, beside the label and never in it: a search's query, a round's queries. */
  detail?: string;
  /** False on a step that is narration, not a fact (the opening note, a so-far line). Absent means a fact. */
  fact?: boolean;
  /**
   * The line's stable id (moe/nodes.ts ACTIVITY_LINE_NODE), set where the label's words are content the bench edits:
   * the bench lights the step's node by this id, never by the words. Absent on the other lines.
   */
  line?: string;
}

/**
 * The chat voice's phrasing of a `round` step (moe-next/voice.ts): one present-tense line saying what Moe is doing
 * and why. May never arrive; the raw fact line then stands.
 */
export const MOE_ACTIVITY_PHRASED_EVENT = "activity:phrased" as const;

export interface MoeActivityPhrasedSseEvent {
  type: typeof MOE_ACTIVITY_PHRASED_EVENT;
  runId: string;
  /** The `round` step this phrases (`r<n>`). */
  stepId: string;
  text: string;
}

/** At most this many steps are kept on a run's summary. */
export const RUN_SUMMARY_MAX_STEPS = 40;
/** At most this many calculation results are kept on a run's summary. */
export const RUN_SUMMARY_MAX_CALCS = 60;

/**
 * What one answered run did and cost: the folded done line under the answer (`Worked 37s · 10 searches, 4 pages ·
 * 13¢`) and, on click, its steps. Sent as SSE `run:summary` before `run:completed`, and persisted on the assistant
 * message: GET /workspaces/:workspaceId/moe/runs/:runId returns it as `messages[].summary` (null when the message
 * has none), so the done line survives a reload.
 */
export const moeRunSummarySchema = z.object({
  elapsedMs: z.number().int().min(0),
  /**
   * How deep the turn was sized (quick, standard, deep, review), on answered turns: the next turns of the same depth
   * take their usual time from these (apps/api lib/turn-timing.ts). Absent on turns saved before it was kept.
   */
  depth: z.string().max(20).optional(),
  searches: z.number().int().min(0),
  /** Pages read. */
  reads: z.number().int().min(0),
  /** Sources the answer could cite (pages, files, images). */
  sources: z.number().int().min(0),
  /** Claims checked against their sources. */
  claims: z.number().int().min(0),
  /**
   * What the run cost at our prices, in US dollars: the charged amount when metered; else the provider cost through
   * the same pricing as file offers.
   */
  priceUsd: z.number().min(0),
  /** False for an unmetered account: the line says "not charged". */
  charged: z.boolean(),
  /** The steps, in order, facts only (no round lines, no phrasing). */
  steps: z
    .array(
      z.object({
        kind: z.enum([
          "round",
          "search",
          "read",
          "calc",
          "check",
          "image",
          "file",
          "canvas",
          "note",
        ]),
        text: z.string().max(300),
        /** False on a step that is narration, not a fact (the opening note, a so-far line). Absent means a fact. */
        fact: z.boolean().optional(),
      })
    )
    .max(RUN_SUMMARY_MAX_STEPS),
  /**
   * The results of the calculations the run did, as code stated them ("2,215.1 INR billion = 221,509.2 INR crore",
   * "0.4391 (43.91%)"). Never shown: filing reads them, so a figure in the report that is one of them is backed by it.
   */
  calcs: z.array(z.string().max(300)).max(RUN_SUMMARY_MAX_CALCS).optional(),
  /**
   * The same calculations as figure records (packages/shared/src/figures: result, converted and percent forms, each
   * with its expression and operands), ids `t<seq>.C2` once saved. Beside `calcs`, which old readers keep reading.
   * Never shown (the live summary event leaves them out; a reloaded message carries them, like `calcs`).
   */
  calcRecords: z
    .array(z.object({ id: z.string().max(80) }).passthrough())
    .max(RUN_SUMMARY_MAX_CALCS * 3)
    .optional(),
  /**
   * True when the analyst stopped this turn (Stop). Survives a reload on every stopped turn in the thread — not only
   * the run's latest `stop_reason`, which a follow-up turn overwrites. Hydrate stamps `cancelled` from this so the
   * empty done-line stays "Stopped by you." instead of "Couldn't complete".
   */
  stopped: z.boolean().optional(),
});
export type MoeRunSummary = z.infer<typeof moeRunSummarySchema>;

export const MOE_RUN_SUMMARY_EVENT = "run:summary" as const;

export interface MoeRunSummarySseEvent extends MoeRunSummary {
  type: typeof MOE_RUN_SUMMARY_EVENT;
  runId: string;
}

// ────────────────────────────────────────────────────────────────
// Sprint 1B — item G-5 — per-turn context-usage signal
//
// The orchestrator estimates the request's input tokens against the
// CONTEXT_TOKEN_BUDGET before each provider call (context-budget.ts). This
// frame surfaces that estimate to the client so a quiet chip can show how full
// the turn's context is, and — when the budget guard shortened old tool
// results to fit — flag that "earlier context was trimmed" (otherwise a silent
// truncation). Additive: an older client that doesn't handle it ignores it, and
// the Redis event store tees it transparently for resume.
// ────────────────────────────────────────────────────────────────

export const MOE_CONTEXT_USAGE_EVENT = "context:usage" as const;

export interface MoeContextUsageSseEvent {
  type: typeof MOE_CONTEXT_USAGE_EVENT;
  /** Estimated input tokens for this turn's provider call (post-trim). */
  usedTokens: number;
  /** The per-call input-token budget the estimate is measured against. */
  budgetTokens: number;
  /** True when the budget guard shortened one or more old tool results to fit. */
  trimmed: boolean;
}

// ────────────────────────────────────────────────────────────────
// Phase 1c — citation grounding labels (trust substrate)
//
// After the answer streams, a NON-BLOCKING pass judges each cited claim
// against its cited source's persisted body and tags it with a coarse,
// honest provenance label. Emitted as a single `citations:labeled` SSE
// event (keyed by the cite tool_use_id) AFTER the answer + cite pills are
// already visible, so it never blocks or gates the answer. Gated behind
// TRUST_LABELING. Additive: an older client ignores the event.
//   - grounded: the cited source clearly supports the claim.
//   - partial:  the source supports part of the claim, not all of it.
//   - inferred: the cited source doesn't support the claim (silence /
//               off-topic / contradicted) — an honest "not grounded by the
//               cite" signal, NEVER a refusal or a dropped citation.
// ────────────────────────────────────────────────────────────────

export const CITATIONS_LABELED_EVENT = "citations:labeled" as const;

export type MoeCitationLabel = "grounded" | "partial" | "inferred";

export interface MoeCitationLabelEntry {
  /** The cite tool_use_id — keys the label back to the rendered cite marker. */
  toolUseId: string;
  label: MoeCitationLabel;
}

export interface CitationsLabeledSseEvent {
  type: typeof CITATIONS_LABELED_EVENT;
  runId: string;
  labels: MoeCitationLabelEntry[];
}

// ────────────────────────────────────────────────────────────────
// Coverage / completeness assessment (reason-aware, flag-gated)
//
// One cheap Haiku pass classifies whether a research deliverable met the ask's
// explicit targets, and — when short — WHY. The client uses `reason` to decide
// whether to surface a "continue?" affordance:
//
//   met                — target met (or no explicit target). No offer.
//   budget_limited     — came up short because the search budget was spent.
//                        Offer a generic "keep digging?" continue.
//   retrieval_limited  — short for a reason budget didn't cause; `continueVector`
//                        names where the rest likely lives (e.g. "Korean-language
//                        trade directories"). Offer a targeted continue.
//   exhausted_correct  — the answer is complete/correct even if fewer than a
//                        number the user guessed (the CBAM "4 not 8" case). NO
//                        offer — a correct under-count is never a shortfall.
//
// Emitted after the answer + cite pills stream, before the terminal
// `complete` marker. Dark unless MOE_COVERAGE_CHECK is on. Advisory — never
// blocks or mutates the answer.
// ────────────────────────────────────────────────────────────────

export const COVERAGE_ASSESSED_EVENT = "coverage:assessed" as const;

export type MoeCoverageReason =
  | "met"
  | "budget_limited"
  | "retrieval_limited"
  | "exhausted_correct";

/** Reasons that warrant offering the analyst a "continue?" affordance. */
export const COVERAGE_CONTINUABLE_REASONS: readonly MoeCoverageReason[] = [
  "budget_limited",
  "retrieval_limited",
];

export interface CoverageAssessedSseEvent {
  type: typeof COVERAGE_ASSESSED_EVENT;
  runId: string;
  /** Did the deliverable meet the ask's explicit target (or was there none)? */
  metTarget: boolean;
  reason: MoeCoverageReason;
  /** One honest line on the shortfall (empty when metTarget). */
  shortfallNote?: string;
  /** Where the rest likely lives — only for retrieval_limited. */
  continueVector?: string;
}

// ────────────────────────────────────────────────────────────────
// Credit lifecycle events (run-lifecycle hardening, PR-2)
//
// The API already gates on credits (pre-run 402 out_of_credits + the C5
// in-loop ceiling), but those were previously log-only / a bare HTTP
// status with no in-stream signal. These two events let the chat UI show
// a live low-balance nudge and a graceful "you ran out mid-answer" card
// with a top-up CTA, instead of a run that silently wraps up.
//
//   credit:warning — emitted right after run:started when the starting
//     balance is low (still funded — the run proceeds). Advisory only.
//   credit:blocked — emitted when the in-loop credit ceiling trips: the
//     run finalizes gracefully with whatever it gathered, and the client
//     surfaces a top-up affordance. NOT the pre-run 402 (that never opens
//     a stream); this is the mid-run stop.
// ────────────────────────────────────────────────────────────────

export const CREDIT_WARNING_EVENT = "credit:warning" as const;

export interface CreditWarningSseEvent {
  type: typeof CREDIT_WARNING_EVENT;
  runId: string;
  /** The account's credit balance at run start. */
  balanceCredits: number;
  reason: "low_balance";
}

export const CREDIT_BLOCKED_EVENT = "credit:blocked" as const;

export interface CreditBlockedSseEvent {
  type: typeof CREDIT_BLOCKED_EVENT;
  runId: string;
  /** The account's credit balance at run start. */
  balanceCredits: number;
  /** Credits the run accrued before the ceiling stopped it. */
  accruedCredits: number;
}

// ────────────────────────────────────────────────────────────────
// Sprint 2 / Item E — post-finalize spend receipt. Emitted once, after
// per-turn settlement writes the actual debit to credit_ledger, so the
// client can show a quiet ACTUALS-only chip under the completed turn +
// a session-cumulative counter. This is the counterpart to the removed
// forecast surfaces (Item D): the ONLY money a user sees is what they
// actually spent, reported after the fact. Skipped when nothing billable
// settled (unmetered/free/zero-charge turn) — no chip for a $0 turn.
// ────────────────────────────────────────────────────────────────

export const SPEND_SETTLED_EVENT = "spend:settled" as const;

export interface SpendSettledSseEvent {
  type: typeof SPEND_SETTLED_EVENT;
  runId: string;
  /** Credits actually charged for THIS turn (the settled debit). */
  spentCredits: number;
  /** The account balance AFTER the debit, or null if unknown. */
  balanceAfter: number | null;
  /**
   * The balance in US dollars after it, net of what the ledger carries (money M2), as the balance chip shows it: sent
   * when the account that paid is the one the chip shows (the caller's own), so the chip moves with the charge without
   * a second read. Null or absent otherwise; the page then reads the balance itself.
   */
  balanceUsd?: number | null;
}

// ────────────────────────────────────────────────────────────────
// Scoping lane events (redesign PR-3 — contracts ship DARK; the
// orchestrator emits them in PR-4/PR-5 behind MOE_SCOPING_LANE).
//
// A heavy/constructed research ask is turned into a findable-first PLAN
// the analyst approves before the expensive work runs:
//
//   scoping:proposed — the recon pass finished: here are the preliminary
//     cited findings, the gap map, and the quoted stages. The run
//     finalizes on this event; approval arrives as a fresh /moe/run POST.
//   stage:started    — an approved stage began executing.
//   stage:completed  — a stage ended (naturally or at its budget); carries
//     what it found, spend vs quote, and the next stage's quote (or null
//     when the plan is done). `overran` = the stage hit its credit budget
//     and was wrapped up early with a re-quote for the remaining work.
//
// `findings`/`sourceIds` mirror the existing cite plumbing so the card can
// render preliminary findings with the same [n] citation markers.
// ────────────────────────────────────────────────────────────────

export const SCOPING_PROPOSED_EVENT = "scoping:proposed" as const;

/** A preliminary finding from the recon pass, cited to the sources it drew on. */
export interface ScopingFinding {
  text: string;
  /** moe_sources `sN` ids this finding cites (rendered as [n] markers). */
  sourceIds: string[];
}

/** A gap the recon pass identified: findable-but-not-yet-fetched, or must-be-constructed. */
export interface ScopingGap {
  text: string;
  kind: "findable" | "constructed";
}

/** A quoted stage in the proposed plan (the model outlines; the server prices). */
export interface ScopingStageQuote {
  stageIndex: number;
  title: string;
  objective: string;
  quoteCredits: number;
}

export interface ScopingProposalSseEvent {
  type: typeof SCOPING_PROPOSED_EVENT;
  runId: string;
  planId: string;
  findings: ScopingFinding[];
  gaps: ScopingGap[];
  stages: ScopingStageQuote[];
  /** What the recon pass itself cost (billable, shown on the card header). */
  reconCredits: number;
}

export const STAGE_STARTED_EVENT = "stage:started" as const;

export interface StageStartedSseEvent {
  type: typeof STAGE_STARTED_EVENT;
  runId: string;
  planId: string;
  stageIndex: number;
  title: string;
  quoteCredits: number;
}

export const STAGE_COMPLETED_EVENT = "stage:completed" as const;

export interface StageCompletedSseEvent {
  type: typeof STAGE_COMPLETED_EVENT;
  runId: string;
  planId: string;
  stageIndex: number;
  /** Credits this stage actually spent. */
  spentCredits: number;
  /** The quote this stage was approved against. */
  quoteCredits: number;
  /** 2–4 findings summarizing what the stage established (cited). */
  foundSummary: ScopingFinding[];
  /** The next stage's quote, or null when this was the last stage. */
  nextStage: ScopingStageQuote | null;
  /** True when the stage hit its credit budget and was wrapped up early. */
  overran: boolean;
}

// FIXES-AUDIT-2026-07-10 PR 4 (D4) — a plan decision the server refused
// (stale/terminal/foreign plan, or the lookup itself failed) used to leave
// the client with nothing: the turn silently degraded to a normal chat
// reply and the card the analyst had just acted on stayed decided-looking
// with no explanation. This is the distinguishable signal so the client can
// say so instead of pretending the decision landed.
export const PLAN_REFUSED_EVENT = "plan:refused" as const;

export interface PlanRefusedSseEvent {
  type: typeof PLAN_REFUSED_EVENT;
  runId: string;
  planId: string;
  /** Short, non-user-facing-verbatim reason (e.g. "plan is completed (terminal)"). */
  reason: string;
}

// ────────────────────────────────────────────────────────────────
// Phase 2 — BYO-API connector definitions (CRUD surface)
//
// A connector is a user-registered HTTP API callable as an agent tool
// in chat (`toolId = connector:<id>`). These schemas validate the
// management surface (POST/PATCH /api/connectors) and the Test
// endpoint. The redacted read shape (`ConnectorSummary`) NEVER carries
// the decrypted secret — GET returns a `hasSecret` boolean.
// ────────────────────────────────────────────────────────────────

export const connectorMethodEnum = z.enum(["GET", "POST"]);
export type ConnectorMethodType = z.infer<typeof connectorMethodEnum>;

export const connectorAuthTypeEnum = z.enum(["none", "bearer", "header_key", "query_key"]);
export type ConnectorAuthTypeValue = z.infer<typeof connectorAuthTypeEnum>;

/**
 * A declared connector input. `name` is referenced inside the
 * connector's URL / header / body templates as `{{name}}`; the step
 * editor renders one mapping field per declared input.
 */
export const connectorInputDeclSchema = z.object({
  name: z
    .string()
    .regex(/^[a-z][a-z0-9_]*$/, {
      message: "Input name must be snake_case ASCII (start with a letter)",
    })
    .min(1)
    .max(64),
  label: z.string().min(1).max(120),
  description: z.string().max(280).default(""),
  required: z.boolean().default(true),
});
export type ConnectorInputDecl = z.infer<typeof connectorInputDeclSchema>;

/**
 * How to turn the HTTP response into the step's text output.
 *   - `raw`        — the whole response body (JSON pretty-printed if
 *                    parseable, else the raw text), length-capped.
 *   - `json_field` — a dot-path into the parsed JSON (e.g.
 *                    `data.answer` or `results.0.title`); the extracted
 *                    value is stringified.
 */
export const connectorOutputMappingSchema = z
  .object({
    kind: z.enum(["raw", "json_field"]).default("raw"),
    jsonPath: z.string().max(200).optional(),
  })
  .refine((m) => m.kind !== "json_field" || (!!m.jsonPath && m.jsonPath.length > 0), {
    message: "json_field output mapping requires a jsonPath",
    path: ["jsonPath"],
  });
export type ConnectorOutputMapping = z.infer<typeof connectorOutputMappingSchema>;

/**
 * Where the secret is placed on the wire (for `header_key` / `query_key`).
 * `paramName` is the header name (e.g. `X-API-Key`) or the query-param
 * name (e.g. `api_key`). Unused for `none` / `bearer`.
 */
export const connectorAuthConfigSchema = z.object({
  paramName: z.string().min(1).max(120),
});
export type ConnectorAuthConfig = z.infer<typeof connectorAuthConfigSchema>;

/** Templated request headers — header name → templated value. */
export const connectorHeadersSchema = z.record(z.string(), z.string());

/**
 * Create-connector payload. `authSecret` is the PLAINTEXT key the user
 * types; the route encrypts it into `authSecretRef` (AES-256-GCM) and it
 * is NEVER stored or returned in the clear. Cross-field rules
 * (auth_type ↔ authConfig ↔ authSecret, method ↔ bodyTemplate) are
 * enforced in the route handler so the error surface stays single +
 * precise.
 */
export const createConnectorSchema = z.object({
  name: z.string().min(1).max(60),
  description: z.string().max(280).default(""),
  method: connectorMethodEnum,
  urlTemplate: z.string().min(1).max(2000),
  headersTemplate: connectorHeadersSchema.default({}),
  bodyTemplate: z.string().max(20_000).nullable().default(null),
  authType: connectorAuthTypeEnum.default("none"),
  authConfig: connectorAuthConfigSchema.nullable().default(null),
  /** Plaintext secret — encrypted server-side; never stored/returned raw. */
  authSecret: z.string().min(1).max(4000).nullable().default(null),
  inputSchema: z.array(connectorInputDeclSchema).max(20).default([]),
  outputMapping: connectorOutputMappingSchema.default({ kind: "raw" }),
  sendsDataExternallyAck: z.boolean().default(false),
  enabled: z.boolean().default(true),
});
export type CreateConnectorInput = z.infer<typeof createConnectorSchema>;

/**
 * PATCH payload — every field optional. A missing `authSecret` means
 * "keep the existing secret"; an explicit `null` clears it (e.g. when
 * switching to `authType='none'`).
 */
export const updateConnectorSchema = createConnectorSchema.partial();
export type UpdateConnectorInput = z.infer<typeof updateConnectorSchema>;

/** POST /api/connectors/:id/test body — sample input values to render with. */
export const testConnectorSchema = z.object({
  inputs: z.record(z.string(), z.string()).default({}),
});
export type TestConnectorInput = z.infer<typeof testConnectorSchema>;

/**
 * Redacted connector shape returned by the API. NEVER includes the
 * decrypted secret — only `hasSecret` so the UI can show "key stored"
 * without round-tripping the plaintext.
 */
export interface ConnectorSummary {
  id: string;
  name: string;
  description: string;
  method: ConnectorMethodType;
  urlTemplate: string;
  headersTemplate: Record<string, string>;
  bodyTemplate: string | null;
  authType: ConnectorAuthTypeValue;
  authConfig: ConnectorAuthConfig | null;
  /** True when an encrypted secret is stored; the secret itself is never returned. */
  hasSecret: boolean;
  inputSchema: ConnectorInputDecl[];
  outputMapping: ConnectorOutputMapping;
  sendsDataExternallyAck: boolean;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Response shape for POST /api/connectors/:id/test. */
export interface ConnectorTestResult {
  ok: boolean;
  /** HTTP status of the upstream call (when reached). */
  status?: number;
  /** Mapped text output (truncated for preview). */
  output?: string;
  /** Clean mapped text for display; `output` is untrusted-wrapped for an LLM. */
  mappedText?: string;
  /** The rendered request URL (secret redacted) for transparency. */
  renderedUrl?: string;
  /** Error code when the test failed (egress_blocked, timeout, …). */
  error?: string;
  /** Human-readable error detail. */
  message?: string;
}

// ────────────────────────────────────────────────────────────────
// Agents — user-authored conversational personas (CRUD surface)
//
// An Agent inhabits the Moe chat in place of the default Moe. It carries
// its own instructions (system prompt), a chosen subset of skills it may
// invoke implicitly, and a chosen set of tools it may call. The chat
// orchestrator loads the agent for a conversation and builds an ad-hoc
// persona from it. Moe itself is the file-based default — not a row.
// ────────────────────────────────────────────────────────────────

/**
 * First-party capability tools an Agent can be given (beyond its connectors
 * + skills). These are the USER-FACING tools surfaced as checkboxes in the
 * agent editor — NOT the always-on plumbing tools (read_block / cite /
 * spawn_canvas_block / …) that every agent gets unconditionally so it can
 * read context, write to the canvas, and cite.
 *
 * The catalog (id + display copy) lives here so the editor and the route
 * validator share one source of truth. Adding a capability tool = add a row
 * here, widen `agentCapabilityToolEnum`, and grant it in the orchestrator's
 * effective-allowlist composer.
 */
export const AGENT_CAPABILITY_TOOLS = [
  {
    id: "web_search",
    label: "Web Search",
    description: "Search the web and read pages for live information.",
  },
  {
    id: "generate_image",
    label: "Image Generation",
    description: "Generate images from a text prompt (uses your image-provider key).",
  },
] as const;

export type AgentCapabilityToolId = (typeof AGENT_CAPABILITY_TOOLS)[number]["id"];

/** Just the ids — for membership checks in the route validator + editor. */
export const AGENT_CAPABILITY_TOOL_IDS: readonly AgentCapabilityToolId[] =
  AGENT_CAPABILITY_TOOLS.map((t) => t.id);

/** Keep in sync with AGENT_CAPABILITY_TOOLS above (z.enum needs a literal tuple). */
export const agentCapabilityToolEnum = z.enum(["web_search", "generate_image"]);

/**
 * An agent tool id is either a first-party capability id (`web_search`) or a
 * `connector:<uuid>` reference to one of the owner's connectors. Connector
 * refs are stored from the start but only become callable in chat once PR-B
 * bridges connectors into the conversational tool path.
 */
export const agentToolIdSchema = z.union([agentCapabilityToolEnum, connectorToolIdSchema]);

/**
 * Agent publish state. 'published' = live + runnable by the chat orchestrator;
 * 'draft' = held back (e.g. blocked by the design-time publish-gate) and not
 * run. Server-controlled — never accepted in a create/update payload; surfaced
 * read-only on {@link AgentSummary}.
 */
export const agentStatusEnum = z.enum(["draft", "published"]);
export type AgentStatus = z.infer<typeof agentStatusEnum>;

/**
 * Create-Agent payload. `instructions` is the system-prompt body. `model` is
 * free-text at the schema layer and validated against MODEL_REGISTRY in the
 * route (same pattern as steps). `allowedSkills` is validated against the
 * live skill registry in the route, so the schema carries no drift-prone
 * hardcoded skill list.
 *
 * `status` + `version` are intentionally NOT accepted here: publish state is
 * set by the route (default 'published'; 'draft' when the publish-gate blocks)
 * and `version` is bumped server-side on each publish — the client cannot set
 * either.
 */
export const createAgentSchema = z.object({
  name: z.string().min(1).max(60),
  description: z.string().max(140).default(""),
  instructions: z.string().max(20_000).default(""),
  model: z.string().min(1).default("claude-sonnet-4-6"),
  allowedSkills: z.array(z.string().min(1).max(64)).max(20).default([]),
  allowedTools: z.array(agentToolIdSchema).max(50).default([]),
  enabled: z.boolean().default(true),
});
export type CreateAgentInput = z.infer<typeof createAgentSchema>;

/** PATCH payload — every field optional; a present array replaces the list. */
export const updateAgentSchema = createAgentSchema.partial();
export type UpdateAgentInput = z.infer<typeof updateAgentSchema>;

/**
 * A non-fatal validity warning about one of an agent's configured tools
 * (Inc 7.2e). Currently the only code is `stale_connector`: the agent
 * references `connector:<uuid>` that the owner no longer has (deleted /
 * never owned). Unlike an unknown model/skill — which are hard errors that
 * block the save — a stale connector is surfaced as a WARNING so a broken
 * reference never bricks the whole agent save; the editor shows it next to
 * the offending tool so the analyst can remove it. `message` is analyst-
 * facing and never echoes anything sensitive.
 */
export interface AgentToolWarning {
  /** The offending entry from `allowedTools` (e.g. `connector:<uuid>`). */
  tool: string;
  code: "stale_connector";
  message: string;
}

/**
 * Public Agent shape returned by the API. All fields are non-secret, so
 * (unlike connectors) there's nothing to redact.
 */
export interface AgentSummary {
  id: string;
  name: string;
  description: string;
  instructions: string;
  model: string;
  allowedSkills: string[];
  allowedTools: string[];
  enabled: boolean;
  /** Publish state — 'published' = runnable, 'draft' = held back. */
  status: AgentStatus;
  /** Monotonic config version, bumped on each publish (>= 1). */
  version: number;
  /**
   * Non-fatal per-tool validity warnings (Inc 7.2e) — e.g. a referenced
   * connector the owner no longer has. Empty when the API didn't compute
   * them (e.g. the list endpoint) or there are none. The single-agent GET
   * and every create/update/restore response populate it.
   */
  toolWarnings: AgentToolWarning[];
  createdAt: string;
  updatedAt: string;
}

/**
 * Why the design-time publish-gate held an agent back as a draft. Returned on
 * a create/update mutation (never persisted). `code` discriminates the reason;
 * `message` is the safe, analyst-facing explanation — it NEVER echoes the
 * offending confidential term (only its type), so the gate itself can't become
 * the leak it exists to prevent.
 */
export interface AgentPublishBlock {
  code: "private_term";
  message: string;
}

/**
 * The create/update response. It is an {@link AgentSummary} (with the resulting
 * `status`) plus, when the publish-gate blocked the config, a non-null
 * {@link AgentPublishBlock} explaining why the agent was saved as a draft
 * rather than published. A clean publish carries `publishBlocked: null`.
 */
export interface AgentMutationResult extends AgentSummary {
  publishBlocked: AgentPublishBlock | null;
}

/**
 * One entry in an agent's version history (Studio versioning + rollback, Inc
 * 7.2f). A snapshot of the config as it was at `version`, listed so the owner
 * can review and roll back. Carries display metadata only — the full
 * config is applied server-side by version number on restore.
 */
export interface AgentVersionSummary {
  version: number;
  name: string;
  description: string;
  status: AgentStatus;
  /** When this version was superseded (the snapshot timestamp). */
  createdAt: string;
}

/** GET /api/agents/:id/versions response — prior versions, newest first. */
export interface AgentVersionsResponse {
  versions: AgentVersionSummary[];
}

// ────────────────────────────────────────────────────────────────
// Agent readiness check (Studio, Inc 7.2g) — an on-demand "is this agent
// configured well + will it reach its skills?" check a non-technical owner
// can run from the editor. Static config checks + a cheap LLM-assisted
// skill-reachability review; scored as a traffic-light + diffed vs the prior
// run for regressions.
// ────────────────────────────────────────────────────────────────

export type AgentReadinessScore = "green" | "amber" | "red";

/** One static check on the agent's config. */
export interface AgentReadinessCheck {
  /** Stable id, e.g. 'config_valid' | 'published' | 'has_instructions' | 'has_capability'. */
  id: string;
  label: string;
  status: "pass" | "warn" | "fail";
  /** Safe, human-readable explanation — never echoes confidential content. */
  detail: string;
}

/** LLM-assisted assessment of whether the agent's instructions reach a skill. */
export interface AgentSkillAssessment {
  skillId: string;
  reachable: boolean;
  note: string;
}

/** Full readiness report (also the POST /api/agents/:id/readiness response). */
export interface AgentReadinessReport {
  score: AgentReadinessScore;
  summary: string;
  checks: AgentReadinessCheck[];
  skillAssessments: AgentSkillAssessment[];
  /** Human-readable items that regressed vs the prior run (empty on first run). */
  regressions: string[];
  /** LLM spend for this run (classify-only). */
  costUsd: number;
  ranAt: string;
}
