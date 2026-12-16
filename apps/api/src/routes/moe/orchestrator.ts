/* ──────────────────────────────────────────────────────────────
   Moe orchestrator — the chat shell around one research turn.

   Keep `registerOrchestratorRoute` in this file. Extract helpers
   beside it; do not rename this module.

   The shell owns authorization, credits, the run and message rows,
   the SSE stream (with the Redis tee for resume), cancel, metering
   and settlement. The research itself is one call into the lab
   harness (`moe-next/run.ts`, MO-3); `harness-turn.ts` translates
   its evidence, citations, verdicts and cost trace into session
   sources (s1, s2…), message segments, trust labels and metered
   usage events. Map: docs/product/sprints/MO-3-SEAM-MAP.md.
   ────────────────────────────────────────────────────────────── */

import { sheetToolFor } from "./sheet-tool.js";
import { simplesheetsOn } from "../../sheets/switch.js";
import { z } from "zod";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import {
  MOE_ACTIVITY_EVENT,
  MOE_ACTIVITY_PHRASED_EVENT,
  MOE_RUN_SUMMARY_EVENT,
  MOE_RUN_ESTIMATE_EVENT,
  RUN_SUMMARY_MAX_STEPS,
  CITATIONS_LABELED_EVENT,
  CREDIT_WARNING_EVENT,
  SPEND_SETTLED_EVENT,
  asksTheAnalyst,
  ContentModeSchema,
  moeQuotesSchema,
  analystOwnWords,
  moeWorkspaceFactsSchema,
  sourceSite,
  blockTitle,
  hasActed,
} from "@simplesurface/shared";
import type {
  Filing,
  Source,
  MoeActivitySseEvent,
  MoeActivityAction,
  MoeActivityPhrasedSseEvent,
  MoeRunSummary,
  MoeRunSummarySseEvent,
  MoeStepKind,
  RunEstimate,
  CitationsLabeledSseEvent,
  MoeCitationLabelEntry,
  SpendSettledSseEvent,
  TraceDecision,
  TurnContentRecord,
  LedgerEntry,
  LedgerPass,
} from "@simplesurface/shared";
import type { ToolExecutionContext } from "@simplesurface/registry";
import { getMaxSourceOrdinal } from "../../db/moe-sources.js";
import { readBalanceUsd } from "../../lib/credits/balance-usd.js";
import { documents, moeSources, simpleDocs, workspaces } from "../../db/schema.js";
import type { SimpleDocJSON } from "@simplesurface/simpledoc";
import { moeWrote } from "../../moe-next/filing/authorship.js";
import {
  hasCurrentFigures,
  ledgerFromBodyAsync,
  loadFigures,
  saveFigures,
} from "../../db/moe-source-figures.js";
import { upsertMoeSources } from "../../db/moe-sources.js";
import { stateOfSource } from "../../moe-next/update/material.js";
import type { SourceFigures } from "@simplesurface/shared/figures";
import { addSpanAttributes } from "../../lib/telemetry-helpers.js";
import { noteTurnTime, recentTurnTimes, turnEstimate, turnTimes } from "../../lib/turn-timing.js";
import { moeSpansConfigured } from "../../lib/telemetry/moe-spans.js";
import { sseCorsHeaders } from "../../lib/sse-cors.js";
import { createSseWriter } from "../../lib/sse-writer.js";
import { createSseEventStore } from "../../lib/sse-event-store.js";
import { createRunGrace } from "../../lib/run-grace.js";
import { trackLiveWork } from "../../lib/live-work.js";
import { turnDeadlineMs } from "../../lib/stale-run-reaper.js";
import { requireWorkspaceAccess } from "../../lib/authz.js";
import { isPlatformAdmin } from "../../lib/admin/require-platform-admin.js";
import { shouldBlockForTrialExpiry, isUnmeteredUser } from "../../lib/credits/enforcement.js";
import { getAccountGateState, type BillingAccount } from "../../lib/credits/ledger.js";
import { companyBalanceRefusal, companyRefusalContext } from "../../lib/credits/org-billing.js";
import {
  ownPayer,
  payerRefusal,
  resolvePayer,
  settleOnPayer,
  type Payer,
} from "../../lib/credits/payer.js";
import {
  countRunningRuns,
  decideConcurrencyCap,
  getConcurrentRunCap,
} from "../../lib/credits/concurrency-cap.js";
import {
  chargeStatus,
  donePriceUsd,
  getBillingPolicy,
  recordUsageEvent,
  settleTurnUsage,
  settleUsageForRun,
  turnUsageTotals,
} from "../../lib/credits/metered-usage.js";
import { withMeteringRetry } from "../../lib/credits/metering-write-guard.js";
import { turnAsk } from "../../lib/credits/asks.js";
import { withRLS } from "../../db/with-rls.js";
import { chargeThenSay } from "./charge-then-say.js";
import { endedTurnSummary } from "../../lib/ended-turn.js";
import { deriveTitle } from "./derive-title.js";
import { concurrentRunsMessage, refusalReason, RUN_LIMITS } from "./refusals.js";
import { makeMoeUsageIdempotencyKey } from "./metered-usage-key.js";
import {
  appendMessage,
  upsertAssistantTurnMessage,
  finalizeRun,
  readRunState,
  touchRunActivity,
  loadRunMessages,
  peekRunContext,
  startOrContinueRun,
  unansweredQuestion,
  chargeOfEndedLine,
  dropEndedLine,
  type MessageSegment,
  OFFER_POINTER_FRAME,
  type MessageSegmentImage,
  type MessageSegmentOfferPointer,
  type RunPersistContext,
  type StoredMessageSegment,
} from "./persistence.js";
import { makeFileTool } from "../../document-agents/make-file.js";
import { offerArgs } from "../../moe-next/asks.js";
import { canMakeThisTurn, tidyChips } from "../../moe-next/chips.js";
import { madeFormats } from "../../document-agents/index.js";
import { isMoeMade, moeMadeDocuments } from "../../file-maker/moe-made.js";
import { citedSentences } from "../../moe-next/sourced-figures.js";
import { attachCalls, clipValue } from "../../moe-next/call-capture.js";
import { dbTurnCards, makeFileOffer, type TurnCards } from "./files.js";
import { droppedOfferIds, keepLatestCard, type TurnCard } from "./one-card.js";
import { reportSpentUsd } from "./report-spend.js";
import { resolveProseCitationTokens } from "./resolve-prose-citations.js";
import {
  answerToSegments,
  passageTextFrom,
  carryCites,
  citedSourceIds,
  earlierFirst,
  earlierSourceIds,
  analystTextOf,
  answerLabels,
  historyFromMessages,
  proseKeptWhenTurnEnds,
  questionWithQuotes,
  type QuotedPassage,
  meteredSteps,
  mintEvidenceSources,
  summaryCalcRecords,
  summaryCalcs,
  summarySteps,
  type RunStep,
  cachedInputTokensOf,
  newVoiceTally,
  tallyVoice,
  voiceSummary,
} from "./harness-turn.js";
import { boardRefs, createCanvasTools, readCanvasBlocks } from "./canvas-placement.js";
import { selectedBlockImages } from "./canvas-block-images.js";
import { reportImageReader } from "../../lib/report-images.js";
import { getFile } from "../../lib/file-store.js";
import { createImageDrawer, imagesDrawnToday } from "./image-placement.js";
import { IMAGE_TOOL, imageEnabled } from "../../moe-next/image.js";
import { drawsOntoCanvas } from "../../moe-next/canvas.js";
import { evalArmOf } from "../../moe-content/evals.js";
import { createFiler, type FileRouteOptions } from "./file.js";
import {
  fileForcedAnswer,
  forcedInto,
  putInReportTurn,
  stillOpenDoc,
  thisResult,
  type PutInReportTurn,
} from "./put-in-report.js";
import { editFileTool } from "../../moe-next/edit-file.js";
import { RENAME_CALL, renameFileTool } from "../../moe-next/rename-file.js";
import { renameInWorkspace } from "../../lib/documents/rename.js";
import { appendEditSent, dropUnsentCopy, keepCopyBeforeEdit } from "./edit-outcome.js";
import { documentUrl, type EvidenceStore } from "../../moe-next/evidence.js";
import type { Claim } from "../../moe-next/cite.js";
import { editSimpledocTurn, simpledocSelection } from "./edit-simpledoc.js";
import {
  runAgentTurn,
  type RoundStart,
  type TurnResult,
  type TurnStep,
} from "../../moe-next/run.js";
import { citedPlaces } from "../../moe-next/cited-places.js";
import { planTurn as planTurnImpl } from "../../moe-next/plan.js";
import { type Activity } from "../../moe-next/tools.js";
import { newTurnLedger } from "../../moe-next/ledger.js";
import { buildReceipt, receiptCallRecord, stoppedReceipt } from "../../moe-next/receipt.js";
import {
  ANSWER_ORIGINAL_CALL,
  earlierHistory,
  ledgerCallRecord,
  turnLedgerOf,
  type AnswerOriginal,
  type TurnEnd,
} from "../../moe-next/history-did.js";
import {
  situationBuilder,
  type MoeSituation,
  type SituationBuilder,
} from "../../moe-next/situation.js";
import {
  mirrorTurnStep,
  moeTraceNeedsWorkspaceName,
  redactErrorText,
  startTurnRecord,
  withLineId,
  type TraceStore,
  type TurnOutcome,
} from "../../moe-next/trace.js";
import { MOE, moeReach } from "../../moe-next/agent.js";
import {
  buildTurnBox,
  knewOf,
  turnBoxRow,
  turnBoxWanted,
  writeTurnBox,
} from "../../moe-next/turn-box.js";
import type { TurnBox } from "@simplesurface/shared";
import { HostError, promptCacheKey } from "../../moe-next/llm.js";
import {
  chatVoice,
  needsReflow,
  logVoiceDrop,
  plainAck,
  plainSofar,
  sofarFact,
  sofarEveryMs,
  sofarMinRounds,
  voiceOn,
  type ChatVoice,
  type VoiceDrop,
} from "../../moe-next/voice.js";
import { plainText } from "../../moe-next/check-claims.js";
import type { BriefingInput } from "../../moe-next/briefing.js";
import type { CanvasBlock } from "@simplesurface/shared";
import type { CallResult } from "../../moe-next/llm.js";
import {
  briefingSummary,
  formatBriefing,
  firstOutlineNote,
  openFirstOutline,
  openWaitingCard,
  waitingCardNote,
} from "../../moe-next/briefing.js";
import { askWriteOf, isOutlineSignOff } from "@simplesurface/shared";
import {
  MODELS,
  budgetFor,
  modelFor,
  resolveTier,
  type ModelKey,
  type Tier,
} from "../../moe-next/models.js";
import { providerKey } from "../../moe-next/keys.js";
import { fallbackLine, openAiFallback } from "../../moe-next/fallback.js";
import { toPassages } from "../../moe-next/readers/index.js";
import { loadFiles, type AttachedFile } from "./load-files.js";
import { dbFileSource } from "./file-source-db.js";
import { workspaceReader } from "./workspace-read.js";
import { citedPagesOf, keepCitedPages, savedSourceReader } from "./saved-sources.js";
import { flushOpenFileFor } from "./deck-edit-services.js";
import { artefactReader, dbArtefact } from "./artefact-read.js";
import { gatherBriefing } from "./briefing.js";
import {
  saveAnswerChips,
  saveState,
  stateOf,
  type FoundState,
  type StoredFacts,
} from "./file-store.js";
import { loadThreadMessages } from "./update-store.js";
import { inContentScope, inWorkspaceLooksOf, workspaceOfRoute } from "./content-scope.js";
import { evalTurnGateFor } from "../../moe-content/scope.js";
// feat/workflows: Moe calls a published workflow as a tool.
import { turnWorkflowTools } from "./workflow-jobs.js";
// H4: one guard before every side effect, and the page's word on Moe's canvas actions.
import { createTurnGuard, isTurnStopped } from "../../moe-next/turn-guard.js";
// K7: a simpledoc or Office file Moe writes is checked out for the asker for the turn, or left alone.
import { bindTurnLeases, createTurnLeases } from "../../lib/collab/leases.js";
import { createCanvasConfirm } from "./canvas-outcome.js";
import {
  currentScope,
  defineNumber,
  defineTable,
  defineText,
  fill,
  liveScope,
} from "../../moe-content/store.js";
import { alertFounder, errorKind } from "../../lib/founder-alerts.js";

export interface OrchestratorRouteOptions {
  /**
   * When set, skips the model-key check at the top of the route. The test harness passes `true`; production leaves
   * it unset so a missing key short-circuits to 503.
   */
  skipApiKeyCheck?: boolean;
  /**
   * SSE keepalive interval in ms. Production uses the 15s default: a `: ping` comment frame keeps an idle proxy from
   * culling a long run. The route-test harness passes a tiny value.
   */
  keepaliveIntervalMs?: number;
  /** Test seam: the research turn. Production runs the lab harness. */
  runTurn?: typeof runAgentTurn;
  /**
   * Test seam: saving what the open editor holds of a file before the turn reads it (deck-edit-services.ts
   * flushOpenFileFor). Production asks the Document Server.
   */
  flushOpenFile?: (
    workspaceId: string,
    documentId: string
  ) => Promise<"none" | "saved" | "pending">;
  /** Test seam: the sizing step that picks the depth. Production runs the planner. */
  planTurn?: typeof planTurnImpl;
  /**
   * Test seam: the chat voice's moments (moe-next/voice.ts): the ack, the round lines, the "so far" line, the
   * answer's re-flow. Production makes one small model call per moment.
   */
  voice?: Partial<Pick<ChatVoice, "start" | "round" | "sofar" | "answer">>;
  /** Test seam: how often the "so far" line may come (voice.ts sofarEveryMs, read per turn). */
  sofarEveryMs?: number;
  /** Test seam: the filing steps Moe's put_in_report tool runs (the model call, the simple.doc bridge). */
  filing?: FileRouteOptions;
  /**
   * Test seam: the turn's deck cards read as Start reads them once its answer is stored (files.ts dbTurnCards).
   * Production reads them on Postgres under the turn's own view.
   */
  turnCards?: (ctx: RunPersistContext) => TurnCards;
  /**
   * Where the Moe bench's turn record goes (moe-next/trace.ts; on only with MOE_TRACE=1). Production writes
   * `moe_run_steps` through the `moeTraceStore` decoration (plugins/db.ts); tests pass `memoryTraceStore()`.
   */
  traceStore?: TraceStore;
}

/** Rows a turn's record keeps (trace.ts MAX_ROWS is 400): a deep turn writes a tool row and an activity row per call. */
const TURN_MAX_ROWS = 800;

/** The chat's step kinds → the coarse activity actions older clients read. */
const ACTIVITY_ACTION: Record<MoeStepKind, MoeActivityAction> = {
  round: "reflect",
  search: "search",
  read: "read",
  calc: "synthesize",
  check: "verify",
  image: "read",
  file: "read",
  canvas: "synthesize",
  note: "reflect",
};

/** How much of the conversation's earlier reading a follow-up turn is handed. */
const EARLIER_SOURCES_MAX = 30;
const EARLIER_PASSAGES_PER_SOURCE = 3;
const EARLIER_PASSAGE_CHARS = 900;
/** How much of a stored page a follow-up turn reads back (the rest stays in the database). */
const EARLIER_BODY_CHARS = 4_000;
/** The most stored figure bytes a follow-up turn loads; sources beyond it come back without figures. */
const EARLIER_FIGURE_BYTES = 3_000_000;
/** The most earlier sources whose ledger is rebuilt from their body in one turn. */
const EARLIER_REBUILD_MAX = 6;
// content/quickwins: the history's sizes are settings (the figure-byte guard stays code: memory).
const earlierSourcesMax = defineNumber("setting:history.earlier_sources_max", EARLIER_SOURCES_MAX);
const earlierPassagesPerSource = defineNumber(
  "setting:history.earlier_passages_per_source",
  EARLIER_PASSAGES_PER_SOURCE
);
const earlierPassageChars = defineNumber(
  "setting:history.earlier_passage_chars",
  EARLIER_PASSAGE_CHARS
);
const earlierBodyChars = defineNumber("setting:history.earlier_body_chars", EARLIER_BODY_CHARS);
const earlierRebuildMax = defineNumber("setting:history.earlier_rebuild_max", EARLIER_REBUILD_MAX);

function parseDateOrNull(value: string): Date | null {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/* ── Session-scoped source registry ────────────────────────── */

/**
 * Each /moe/run call gets one of these. Tracks how many sources
 * have been returned so far so we can number them s1, s2, … and
 * later resolve `s1` → full Source record when the frontend needs
 * to render a citation or a provenance edge.
 */
class SourceRegistry {
  private byId = new Map<string, Source>();

  /**
   * Q13 / debt-a — `counter` may be SEEDED from the prior turns' max source
   * ordinal on a continuation (always on; the old flag `MOE_SESSION_STABLE_IDS` is gone), so a follow-up
   * turn mints s{N+1}… instead of colliding on s1. Default 0 = today's
   * per-turn fresh numbering.
   */
  constructor(private counter = 0) {}

  /** Starts numbering after `ordinal` (a continuation's highest earlier id), never going back. */
  seed(ordinal: number): void {
    this.counter = Math.max(this.counter, ordinal);
  }

  add(raw: Omit<Source, "source_id">): Source {
    this.counter += 1;
    const source_id = `s${this.counter}`;
    const src: Source = { source_id, ...raw };
    this.byId.set(source_id, src);
    return src;
  }

  /** Registers a source minted in an earlier turn under its existing id, without advancing the counter. */
  remember(src: Source): void {
    this.byId.set(src.source_id, src);
  }

  all(): Source[] {
    return Array.from(this.byId.values());
  }

  /**
   * Phase 1 — was `source_id` minted (i.e. actually retrieved) THIS run?
   * The cite-only-retrieved enforcement checks this first: web_search adds
   * every retrieved source here synchronously before returning, so a
   * this-run source is present even if its moe_sources persist later failed
   * — making the registry check persist-failure-proof (no false-drops).
   */
  has(sourceId: string): boolean {
    return this.byId.has(sourceId);
  }
}

/* ── Internal error redaction (Sprint 16.10-B''') ───────────── */

/**
 * Patterns that indicate an internal infrastructure error whose verbatim
 * message MUST NOT be surfaced into the chat (Claude renders these
 * errors back to the user, leaking DB internals + auth model details).
 *
 * Each pattern is matched case-insensitively against the error message.
 * The full error still flows to fastify.log + the SSE
 * `tool_call:errored` event for ops/observability — only the surface
 * exposed to Claude (and downstream the analyst) is redacted.
 *
 * Curated from real production failures observed during Sprint 16.10:
 *   - "row-level security policy violation on skill_runs" (the QA
 *     finding from 2026-05-04 that triggered this redaction)
 *   - Postgres SQLSTATEs that imply DB-internal failure
 *   - Anthropic / OpenAI keys / endpoints that occasionally appear in
 *     wrapped errors
 *   - 2c: the registry-tool context-wiring throws
 *     (`<tool>_requires_<db|userId|workspaceId>_in_context`,
 *     `web_search_requires_source_registry_in_context_state`). These fire
 *     ONLY when the orchestrator failed to thread the tool context — the
 *     model can't recover from any of them and must never paraphrase one to
 *     an analyst. They are not a product failure mode; see the
 *     fail/tool-context-wiring matrix cell and tool-exit-codes.test.ts.
 */
const INTERNAL_ERROR_PATTERNS: readonly RegExp[] = [
  /row[\s-]?level[\s-]?security/i,
  /policy violation/i,
  /\bworkspace_members\b/i,
  /\bworkspace_(?:facts|entities|sources|assumptions)\b/i,
  /permission denied for table/i,
  /sqlstate\s*\d{5}/i,
  /pg_(?:hba|catalog)/i,
  /\bsk-[a-z0-9-_]+/i, // anthropic/openai api key fragments
  /api\.anthropic\.com|api\.openai\.com/i,
  /database connection|postgres|drizzle/i,
  /_requires_\w+_in_context(?:_state)?\b/i, // 2c — tool context-wiring throws
];

/** The line said in place of an internal error (content/quickwins); the patterns above stay code (security). */
const internalErrorLine = defineText(
  "copy:error.INTERNAL",
  "Moe hit an internal error — we've been notified. Please try again shortly."
);

/**
 * Replace internal infrastructure error messages with a generic safe
 * message before they reach Claude (and consequently the chat surface).
 *
 * Conservative — only redacts when an INTERNAL_ERROR_PATTERN matches.
 * For application errors (skill input validation, missing fields,
 * ambiguous prompts), the original message passes through so Claude
 * can give the analyst meaningful guidance.
 */
export function redactInternalErrorForChat(message: string): string {
  for (const pattern of INTERNAL_ERROR_PATTERNS) {
    if (pattern.test(message)) {
      return internalErrorLine();
    }
  }
  return message;
}

/* ── Request body schema ───────────────────────────────────── */

/* ── Multimodal limits (Sprint 36C, Phase 1 MVP) ─────────────
 *
 * Mirrors the locked design call (Q5 from sprint-36-locked-spec.md).
 * The web client enforces these too — duplication is intentional so
 * a mis-configured / older client can't bypass the server cap.
 *
 *   MAX_IMAGES        — 5 images per prompt (hard cap).
 *   MAX_PER_IMAGE_B64 — 8 MB raw, ~11.2 MB base64 inflation.
 *   request body      — 12 MB in all (8 MB of images raw, plus the question): B-5, A3-S7. Three 30 MB bodies at once
 *                       could run a 512 MiB instance out of memory.
 *
 * Base64 inflates raw bytes by 4/3, so the encoded string we accept
 * over the wire is bounded by raw-MB × 1.34 + small overhead. The
 * `1.4×` factor is a conservative upper bound: we'd rather reject a
 * legitimate-but-borderline payload than DoS the orchestrator.
 *
 * `data` is validated as a non-empty string — strict base64 decode
 * happens implicitly when Anthropic's SDK serializes the request; a
 * malformed payload surfaces as a 400 from the model API and lands
 * in `run:errored` with a redacted message.
 */
const MAX_IMAGES_PER_PROMPT = RUN_LIMITS.imagesPerPrompt;
/** Workspace files (attached or @-mentioned) per prompt, besides the scoped document. */
const MAX_FILES_PER_PROMPT = RUN_LIMITS.filesPerPrompt;
const MAX_PER_IMAGE_BASE64_BYTES = Math.floor(8 * 1024 * 1024 * 1.4);
/** The most one run request may carry (B-5): 8 MB of images in all (base64), plus the question. */
const RUN_BODY_LIMIT_BYTES = 12 * 1024 * 1024;
const ALLOWED_IMAGE_MEDIA_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

// The rescue-ladder directives (the old FORCE_ANSWER_DIRECTIVE /
// DIRECTIONAL_ANSWER_DIRECTIVE) now live in `./ensure-answer.ts`, appended to
// the last `user` message rather than to the system prompt.

const attachmentSchema = z.object({
  /** MIME type — restricted set per Anthropic vision support. */
  mediaType: z.string().refine((v) => ALLOWED_IMAGE_MEDIA_TYPES.has(v), {
    message: "unsupported_media_type",
  }),
  /** Raw base64 string (no `data:` prefix). Empty rejected. */
  dataBase64: z.string().min(1).max(MAX_PER_IMAGE_BASE64_BYTES),
});

/** A block's place in board reading order (B3 → 3), or null when it is not on the canvas. */
const boardOrder = (refs: ReadonlyMap<string, string>, id: string): number | null => {
  const ref = refs.get(id);
  return ref ? Number(ref.slice(1)) : null;
};

const runRequestBody = z.object({
  /**
   * What the analyst typed. Empty only when the message carries passages they replied to (cards only, their comments
   * on the cards being what they said), or on a retry of such a message.
   */
  prompt: z.string().max(RUN_LIMITS.promptChars),
  /** If the run was triggered from a canvas block (e.g. a Research Prompt), the frontend passes the block id so Moe can read_block upstream context. */
  triggerBlockId: z.string().uuid().optional(),
  /** The document the analyst EXPLICITLY scoped this turn ("Ask Moe about this doc"). Read like `documentIds`;
   *  kept for older clients. */
  triggerDocumentId: z.string().uuid().optional(),
  /** Wave 1 — the workspace files the analyst attached or @-mentioned. Each is read and becomes a citable source
   *  (F1, F2…). Merged with triggerDocumentId (deduped, in order). */
  documentIds: z.array(z.string().uuid()).max(MAX_FILES_PER_PROMPT).optional(),
  /** The analyst's currently-open document tab — a silent fallback so read_document never guesses the wrong doc. The
   *  briefing names it (ATTENTION). */
  activeDocumentId: z.string().uuid().optional(),
  /** Release #73 — what only the web knows about the workspace (open tabs, document panel, canvas), for the briefing.
   *  Optional for older clients: the briefing then says the app did not say. */
  workspace: moeWorkspaceFactsSchema.optional(),
  /** C2 — the canvas blocks the analyst had selected when they sent this message (and the block they asked Moe
   *  about). Moe may change the analyst's own blocks only when the message selects or names them. */
  canvasSelection: z.array(z.string().min(1).max(200)).max(200).optional(),
  /**
   * C3 — the analyst asked from the canvas ("Ask Moe" beside the selected blocks): the blocks it is about. Moe reads
   * each, answers beside them as a draft, and the question is saved in the chat with the blocks it was about and who
   * asked.
   */
  canvasAsk: z.object({ blockIds: z.array(z.string().min(1).max(200)).min(1).max(200) }).optional(),
  /**
   * H4 — the page applies Moe's canvas frames and reports what it did (POST /moe/canvas/outcome): the turn waits for
   * that word, and a placement or change is done only once the page says so. A client that does not report (the
   * bench's own runner, an older page) leaves it unset: a placement counts as done once its server row is written.
   */
  canvasConfirm: z.boolean().optional(),
  // Phase 6 / Inc 6.2 — the client-trusted `workspaceContext` field was
  // removed. The workspace is now described by the server-built briefing
  // (routes/moe/briefing.ts); the web sends only ids and three facts.
  /**
   * Existing session id if this is a continuation. Must be a UUID —
   * session ids also serve as foreign keys into `moe_sources` /
   * `moe_citations` (Sprint 5), which are `uuid` columns.
   */
  sessionId: z.string().uuid().optional(),
  /**
   * The tier this turn (and the chat from now on) runs on: "casual" | "serious" (moe-next/models.ts TIERS). Any
   * signed-in user may pick it (the chat's tier switch). Absent: the chat's own tier, else MOE_TIER, else casual.
   */
  tier: z.enum(["casual", "serious"]).optional(),
  /**
   * The Moe bench's own turns: on the live-named service the turn record is written only when this is set, the caller
   * is a platform admin AND the workspace's name carries the bench prefix ("bench "). Anywhere else it changes nothing
   * (a preview service records every turn with MOE_TRACE=1). A client cannot turn tracing on by sending it: from a
   * non-admin it is ignored, whatever the workspace is called.
   */
  bench: z.boolean().optional(),
  /**
   * With `bench`, from a platform admin: the turn runs on that admin's content-store drafts (moe-content/scope.ts,
   * read by routes/moe/content-scope.ts before the handler). Ignored otherwise.
   */
  content: ContentModeSchema,
  /**
   * PR-A — the agent this conversation runs as. A uuid loads that agent's
   * instructions + tool allow-list in place of the default Moe; null/absent
   * = default Moe. Used only on a fresh start (a continuation keeps the run
   * row's persisted agent). RLS-scoped + null-resolved server-side, so an
   * invalid/foreign/deleted id safely degrades to Moe rather than erroring.
   */
  agentId: z.string().uuid().nullable().optional(),
  /**
   * Sprint 36C — multimodal Moe input (Phase 1 MVP).
   *
   * Optional list of image attachments the analyst paperclip- or
   * paste-attached on the chat input. Each entry is base64-inlined
   * (no GCS round-trip; the bytes are not stored). The image reader
   * (moe-next/vision.ts) writes out what each shows, and that text is
   * a citable source for the turn.
   *
   * Limits per Q5 of the locked spec:
   *   - max 5 attachments per prompt;
   *   - max 8 MB per image (base64 size up to ~11 MB);
   *   - max 8 MB total (the request body is capped at 12 MB, B-5).
   */
  attachments: z.array(attachmentSchema).max(MAX_IMAGES_PER_PROMPT).optional(),
  /**
   * Phase 5 / Inc 5.4 — connector consent approval. Set when the analyst
   * clicks "Allow for this chat" on a connector consent card (the
   * `connector:consent` event / `consent_pending` tool output). The
   * orchestrator records the grant for this conversation, then synthesizes
   * the round-1 assistant turn as the approved `connector_<uuid>` call —
   * deterministic re-issue, mirroring the skill approval round-trip rather
   * than relying on the model to re-call. `input` is the exact payload the
   * card showed; `connectorId` is validated downstream (an unknown / since-
   * disabled connector degrades to a graceful tool error, never a crash).
   */
  connectorConsent: z
    .object({
      connectorId: z.string().uuid(),
      input: z.record(z.string(), z.unknown()).default({}),
    })
    .optional(),
  /**
   * Redesign PR-5 — scoping plan decision. Set when the analyst acts on a
   * scoping card / stage checkpoint: `approve` (or `trim` a subset of stages)
   * runs the next approved stage; `steer` abandons the plan and re-scopes with
   * the note; `stop` ends the plan (keeping what ran). Arrives on a fresh
   * `/moe/run` POST with the recon run's `sessionId` — the same finalize-then-
   * new-POST round-trip as connector consent, never a suspended stream. The
   * plan is loaded + validated server-side (an unknown / foreign / terminal
   * plan degrades to a normal turn, never a crash). Consumed only when
   * MOE_SCOPING_LANE is on.
   */
  planDecision: z
    .object({
      planId: z.string().uuid(),
      action: z.enum(["approve", "trim", "steer", "stop"]),
      /** For `trim`: the stage indexes the analyst kept (others are skipped). */
      approvedStageIndexes: z.array(z.number().int().min(0)).max(20).optional(),
      /** For `steer`: the analyst's redirect note (re-scoped against it). */
      steerNote: z.string().max(2000).optional(),
    })
    .optional(),
  /** Retry of a failed turn: the question is already stored as the run's last message, so it is re-run, not
   *  stored again. */
  retry: z.boolean().optional(),
  /**
   * The passages of earlier answers the analyst selected and pressed Reply on. Beside the prompt, never inside it:
   * the prompt alone drives the title and the simpledoc-ask check. Stored on the analyst's message and given to
   * Moe numbered and marked as the passages they are referring to (harness-turn.ts questionWithQuotes). Any number,
   * from any answers; each passage is cut at MOE_QUOTE_MAX_CHARS with a marker, never refused.
   */
  quotes: moeQuotesSchema.optional(),
});

/** A message needs words typed, or passages replied to (cards only), or to be a retry. */
const runRequestSchema = runRequestBody.superRefine((body, ctx) => {
  if (!body.prompt.trim() && !body.quotes?.length && !body.retry)
    ctx.addIssue({
      code: z.ZodIssueCode.too_small,
      minimum: 1,
      type: "string",
      inclusive: true,
      path: ["prompt"],
    });
});

/* ── Route ─────────────────────────────────────────────────── */

/**
 * The lines the gate answers with when it turns a question away (content/quickwins): an eval that stopped, custom
 * agents paused, a second Retry while the first is still running, and a new
 * question while the chat is still answering.
 */
export const GATE_LINES = {
  eval_closed: "This evaluation has stopped, so this chat takes no more questions.",
  agents_paused:
    "Custom agents are paused while Moe moves to its new research engine. Start a new chat with Moe.",
  retry_running:
    "Moe is already trying this question again. The answer will appear here when it's ready.",
  run_running: "Moe is still answering in this chat.",
  billing_unavailable:
    "Moe couldn't set up billing for your account, so it didn't start on your question. Please try again in a few minutes.",
};
const gateLines = defineTable("copy:gate.LINES", GATE_LINES);
/** One gate line, from the content store (a published table from before a line was added falls back to code's). */
export const gateLine = (name: keyof typeof GATE_LINES): string =>
  gateLines()[name] ?? GATE_LINES[name];

/**
 * What make_file's result adds when the offer carries Moe's own assumptions (asks.ts offerArgs `moes`), joined into
 * `{{list}}`; one entry for one assumption, one for several (content/quickwins).
 */
const assumptionsText = defineTable("prompt:make-file.ASSUMPTIONS_NOTE", {
  one: "The offer shows this assumption as yours, Moe: {{list}}. Tell the analyst plainly that it is yours to be checked, not theirs.",
  many: "The offer shows these assumptions as yours, Moe: {{list}}. Tell the analyst plainly that they are yours to be checked, not theirs.",
});
export const assumptionsNote = (moes: readonly string[]): string => {
  const t = assumptionsText();
  return fill(moes.length === 1 ? t.one : t.many, { list: moes.join("; ") });
};

export async function registerOrchestratorRoute(
  fastify: FastifyInstance,
  opts: OrchestratorRouteOptions = {}
) {
  const keepaliveIntervalMs = opts.keepaliveIntervalMs ?? 15_000;
  const runTurn = opts.runTurn ?? runAgentTurn;
  const flushOpenFile = opts.flushOpenFile ?? flushOpenFileFor(fastify);
  const planTurn = opts.planTurn ?? planTurnImpl;
  const voice = { ...chatVoice, ...opts.voice };

  const filer = createFiler(fastify, opts.filing);
  const traceStore = opts.traceStore ?? fastify.moeTraceStore;

  fastify.post<{
    Params: { workspaceId: string };
    Body: z.infer<typeof runRequestSchema>;
  }>(
    "/workspaces/:workspaceId/moe/run",
    {
      onRequest: [fastify.authenticate],
      // Route-level body limit aligned with the request schema's caps (Fastify's 1 MB default fires before
      // validation).
      bodyLimit: RUN_BODY_LIMIT_BYTES,
      config: {
        rateLimit: { max: 20, timeWindow: "1 minute" },
      },
    },
    inContentScope(
      fastify,
      workspaceOfRoute,
      inWorkspaceLooksOf(fastify, workspaceOfRoute, async (request, reply) => {
        const parse = runRequestSchema.safeParse(request.body);
        if (!parse.success) {
          // `reason` names the limit that was broken, so the chat can say which (refusals.ts).
          return reply.status(400).send({
            error: "invalid_request",
            reason: refusalReason(parse.error.issues as never),
            issues: parse.error.issues,
          });
        }
        const {
          prompt: typed,
          triggerBlockId,
          triggerDocumentId,
          activeDocumentId,
          sessionId,
          agentId,
          attachments,
          documentIds,
          workspace,
          retry,
          tier: requestedTier,
          bench,
          content: askedContent,
          quotes,
          canvasSelection,
          canvasAsk,
          canvasConfirm: pageReports,
        } = parse.data;
        // The analyst's own words, which every code check reads (the title, the file ask, the go-ahead): what they typed,
        // else their comments on the passages they replied to (a retry takes the stored passages' comments, below).
        // Never the quoted words, which are Moe's. `typed` alone is stored as the message's text.
        let prompt = analystOwnWords(typed, quotes ?? []);
        // The canvas blocks this message points at: the selection, the blocks an ask from the canvas is about, and the
        // block the analyst asked Moe about. Moe reads each one (C3: every one, not the first).
        const selectedBlockIds = [
          ...new Set([
            ...(canvasSelection ?? []),
            ...(canvasAsk?.blockIds ?? []),
            ...(triggerBlockId ? [triggerBlockId] : []),
          ]),
        ];
        // The files this turn reads: the scoped document first, then the attached / @-mentioned ones, once each.
        const fileIds = [
          ...new Set([...(triggerDocumentId ? [triggerDocumentId] : []), ...(documentIds ?? [])]),
        ];

        // Attached images are read by the image reader (moe-next/vision.ts) at the start of the turn.

        if (!opts.skipApiKeyCheck && !providerKey("fireworks") && !providerKey("together")) {
          return reply.status(503).send({ error: "llm_not_configured" });
        }

        const userId = request.authUser?.id;
        if (!userId) {
          return reply.status(401).send({ error: "unauthorized" });
        }
        const orgId = request.authUser?.activeOrgId ?? null;
        // The canvas is read as this user (the board Moe sees, the blocks a message points at).
        const canvasWho = { userId, orgId };
        /** The blocks an ask from the canvas is about, for the saved question: id, board id and title, in board order. */
        const askedBlocks = async (ids: readonly string[]) => {
          const onCanvas =
            (await readCanvasBlocks(fastify.db, canvasWho, request.params.workspaceId)) ?? [];
          const refs = boardRefs(onCanvas);
          return [...ids]
            .sort((a, b) => (boardOrder(refs, a) ?? Infinity) - (boardOrder(refs, b) ?? Infinity))
            .map((id) => {
              const block = onCanvas.find((b) => b.id === id);
              return {
                id,
                ...(refs.get(id) ? { ref: refs.get(id)! } : {}),
                title: block ? blockTitle(block) : "",
              };
            });
        };

        const access = await withRLS(fastify.db, { userId, orgId }, (tx) =>
          requireWorkspaceAccess(tx, reply, request.params.workspaceId, userId, {
            minRole: "editor",
          })
        );
        if (!access) return;

        // A bench turn in an eval arm's workspace runs only while its eval is running and under its cap (moe-content
        // evals.ts). One read, and only for a bench request; a real user's turn reads nothing here.
        if (bench === true) {
          const gate = await evalTurnGateFor(fastify, request.params.workspaceId);
          if (!gate.ok)
            return reply.status(409).send({
              error: "eval_closed",
              reason: gate.why,
              message: gateLine("eval_closed"),
            });
        }

        // MO-9: user-authored agents are paused while Moe moves to its new engine (LT-8 brings them back).
        if (agentId) {
          return reply.status(409).send({
            error: "agents_paused",
            message: gateLine("agents_paused"),
          });
        }

        // Cost-cap check. Rejects with 429 + Retry-After if the user
        // has already burned through their daily token budget. Runs
        // AFTER authz so budget isn't consumed by rejected requests.
        // Platform admins / internal accounts are unmetered — they skip the
        // daily token cap (the cost-meter is bypassed for them on the skill
        // path too) so the team can dogfood + run paid evals without throttling.
        const unmetered = await isUnmeteredUser(fastify.db, userId);
        let billingAccount: BillingAccount | null = null;
        // The balance at the start, for the gate below and the low-balance nudge. There is no in-run credit stop
        // (billing rule, 22 Oct 2026): a running answer finishes even past zero; the next run is refused at a balance
        // of 0 or below; a negative balance comes off the next top-up.
        let startingCreditBalance: number | null = null;
        const billingPolicy = await getBillingPolicy(fastify.db);
        // K6 — who pays (lib/credits/payer.ts): the workspace's funding for a member on the pay switch, else the
        // caller's own account as before. Every read and debit of the paying account below runs on `payer.run`.
        let payer: Payer = unmetered
          ? await ownPayer(fastify.db, { userId, orgId })
          : await resolvePayer(fastify, { userId, orgId }, request.params.workspaceId);
        /** In a workspace with more than one person: the empty-balance line (ws_empty / me_empty), else nothing. */
        const teamLine = payerRefusal(payer) ?? {};
        if (!unmetered) {
          billingAccount = payer.account;
          // The workspace's funding has no account (a company with none set up): refused before any model call, with
          // the workspace's line. Never the member's own balance instead.
          if (!billingAccount && payer.kind === "workspace") {
            return reply.status(402).send({
              error: "out_of_budget",
              decision: "block",
              reason: "out_of_budget",
              balance: null,
              mode: billingPolicy.enforcementMode,
              ...teamLine,
            });
          }

          // No-account free-ride fix (CEO-questions 2026-07-09). A user with no
          // billing account used to run Moe entirely unmetered — the gate did
          // nothing on a null account and settlement had nothing to debit.
          // Provision the personal account lazily HERE (mirrors the lazy
          // provision in routes/user-usage) so every run is metered from turn 1.
          // Decision: provision, do NOT 402 on a null account. The decorator
          // owns the BYPASSRLS write; we re-resolve under RLS afterwards.
          if (!billingAccount) {
            // Launch A-N5: in a company whose shared balance isn't set up, say who sets it up (an admin is sent to
            // Billing, a member is told which admin to ask) instead of quietly billing a personal balance. Enforced
            // billing only, like every other block here.
            const orgRefusal =
              billingPolicy.enforcementMode === "enforce"
                ? await companyBalanceRefusal(
                    fastify,
                    { userId, orgId },
                    request.authUser?.activeOrgRole
                  )
                : null;
            if (orgRefusal) {
              return reply
                .status(402)
                .send({ ...orgRefusal, balance: null, mode: billingPolicy.enforcementMode });
            }
            await fastify.ensureUserBillingAccount(userId);
            payer = await ownPayer(fastify.db, { userId, orgId }, payer.team);
            billingAccount = payer.account;
            // No account after provisioning: the turn would run free (every event "no_account"). Refused instead (B-4).
            if (!billingAccount) {
              fastify.log.error({ userId }, "moe: billing account could not be created");
              return reply
                .status(503)
                .send({ error: "billing_unavailable", message: gateLine("billing_unavailable") });
            }
          }

          if (billingAccount) {
            const gate = await payer.run((tx) =>
              getAccountGateState(tx, billingAccount!.accountId)
            );
            const creditBalance = gate?.balanceCredits ?? null;
            startingCreditBalance = creditBalance;
            if (billingPolicy.enforcementMode === "enforce" && gate) {
              // Trial TIME-expiry hard-stop. A trial past its 14-day window
              // must stop even with credits left — the chip promised "Nd
              // trial". Checked BEFORE the balance gate so an expired trial
              // still blocks. BUT a purchaser is not a trial user: an expired
              // trial that BOUGHT credits (top-up moves balances, never flips
              // plan/trialEndsAt) is exempt from this TIME gate — otherwise we
              // take their money and 402-block them forever (M1-A paid-but-
              // blocked trap). They are still stopped by the balance≤0 gate
              // below when the purchased credits run out. `trial_expired`
              // marker → humanizeMoeError shows "Top up your balance to keep
              // running research."
              if (
                shouldBlockForTrialExpiry({
                  plan: gate.plan,
                  trialEndsAt: gate.trialEndsAt,
                  hasPurchased: gate.hasPurchased,
                })
              ) {
                return reply.status(402).send({
                  error: "trial_expired",
                  decision: "block",
                  reason: "trial_expired",
                  balance: creditBalance,
                  mode: billingPolicy.enforcementMode,
                  ...teamLine,
                });
              }
              if (creditBalance !== null && creditBalance <= 0) {
                // Founder alerts: a user who never paid can no longer start a run (checked and sent once, later).
                if (payer.kind === "own" && !gate.hasPurchased)
                  alertFounder("balance_used", { userId });
                return reply.status(402).send({
                  // `out_of_budget` (was `out_of_credits`) so the client's
                  // humanizeMoeError marker matches → "Your balance has run
                  // out. Top up to keep going." No consumer
                  // switches on the old string (grep-verified).
                  error: "out_of_budget",
                  decision: "block",
                  reason: "out_of_budget",
                  balance: creditBalance,
                  mode: billingPolicy.enforcementMode,
                  // A company pool: a member can't add funds, so the chat names the admin to ask (launch A-N5).
                  ...(payer.kind === "own"
                    ? await companyRefusalContext(
                        fastify,
                        billingAccount.ownerType,
                        orgId,
                        request.authUser?.activeOrgRole
                      )
                    : {}),
                  // K6 — a workspace with more than one person: whose balance is empty, in the Bench's words.
                  ...teamLine,
                });
              }
              // Concurrent-run cap (#16, mitigation C). The balance read above
              // is a snapshot — settlement only debits at each run's own
              // finalize — so nothing stops many runs starting against the
              // SAME account before any of them settle, each overrunning the
              // identical stale balance. This caps the account's in-flight
              // run count directly rather than trying to serialize the
              // balance read itself (that's #16-A, a real reservation at the
              // gate — bigger change, tracked separately). Scoped to the
              // BILLING ACCOUNT (every org member sharing one pool counts
              // together), not the user — see concurrency-cap.ts.
              const runningCount = await withRLS(fastify.db, { userId, orgId }, (tx) =>
                countRunningRuns(tx, {
                  ownerType: billingAccount!.ownerType,
                  userId,
                  orgId,
                })
              );
              const cap = getConcurrentRunCap(billingAccount!.ownerType);
              const concurrency = decideConcurrencyCap({ runningCount, cap });
              if (concurrency.blocked) {
                return reply.status(429).send({
                  error: "too_many_concurrent_runs",
                  decision: "block",
                  reason: "too_many_concurrent_runs",
                  message: concurrentRunsMessage(concurrency.runningCount),
                  runningCount: concurrency.runningCount,
                  cap: concurrency.cap,
                  mode: billingPolicy.enforcementMode,
                });
              }
            }
            if (creditBalance !== null && creditBalance <= 10) {
              fastify.log.info(
                { userId, orgId, balance: creditBalance, mode: billingPolicy.enforcementMode },
                "moe credit-balance gate warning"
              );
            }
          }
        }
        // Whether this turn is charged (money M1): the one rule every cost row is recorded by (chargeStatus:
        // admins, the free domains and no account are never charged). The done line reads it; the gate above and the
        // payer keep `unmetered`. A free-domain account then reads "13¢ · not charged" like an admin.
        const { charged } = await chargeStatus(fastify.db, {
          userId,
          accountId: billingAccount?.accountId ?? null,
          policy: billingPolicy,
        });
        const capResult = unmetered ? { allowed: true } : await fastify.costCap.check(userId);
        if (!capResult.allowed) {
          return reply
            .status(429)
            .header("Retry-After", String(capResult.retryAfterSec ?? 3600))
            .send({
              error: "daily_token_cap_exceeded",
              usedTokens: capResult.usedTokens,
              capTokens: capResult.capTokens,
              retryAfterSec: capResult.retryAfterSec,
            });
        }

        // The content this turn runs on: pinned when the request entered its scope (content-scope.ts; the store waits
        // there for a publish this instance is still loading). Everything below, the post-turn work and any file it
        // starts read this one version.
        const turnContent = currentScope() ?? liveScope();
        const turnContentRecord: TurnContentRecord = {
          version: turnContent.snap.version,
          draft: !!turnContent.drafts,
          ...(turnContent.drafts ? { keys: [...turnContent.drafts.keys()] } : {}),
          // Sent as a draft turn but run on live content (scope.ts says why in the log): the Bench says so plainly.
          ...(askedContent === "draft" && !turnContent.drafts ? { askedDraft: true } : {}),
        };
        // The "so far" settings, read once for the turn (never at route registration).
        const sofarEvery = opts.sofarEveryMs ?? sofarEveryMs();
        const sofarMin = sofarMinRounds();

        /* ── Read the chat's tier BEFORE any status write (run-lifecycle hardening, PR-2) ──
         *
         * `startOrContinueRun` flips a continued run → 'running' as a side effect, so a gate that ran after it and
         * returned early would strand the row 'running' forever. The chat is peeked read-only here instead.
         */
        const persistCtx = { userId, orgId };
        const continuation = await peekRunContext(fastify.db, persistCtx, {
          workspaceId: request.params.workspaceId,
          sessionId,
        });
        // The tier, resolved once for the whole turn (models.ts resolveTier): the request's own (any signed-in user),
        // else the chat's, else MOE_TIER, else casual. Every step of the turn reads this one value.
        const tier = resolveTier({ explicit: requestedTier, stored: continuation?.tier });

        // Moe's research model has one owner, the Bench (A4, 28 Oct): the content key `model:research.<tier>`, else
        // code's default (models.ts modelFor). Never client-chosen, never an admin default, never pinned to the chat: a
        // chat moves to the Bench's model on its next turn.
        const harnessModel: ModelKey = modelFor(tier, "research");

        /* ── Persist the run row ─────────────────────────────── */

        // Issue #3 — this round's identity, minted once and tagged onto EVERY
        // frame the round emits (see `send` below). Persisted onto this round's
        // moe_messages row (see appendMessage's roundId param below) so a
        // cold-resuming client can compare "is the stream I just reattached to
        // the SAME round as my hydrated tail" by explicit id instead of a
        // positional guess. See Roadmap/execution-plan/ISSUE-3-RESUME-IDENTITY-DESIGN.md.
        // It is also the turn's claim on the run row (moe_runs.round_id, written by the flip): Stop, the cancel poll and
        // every finalize act only while the row is this turn's, so a stopped turn never touches the turn sent after it.
        const roundId = randomUUID();
        const startResult = await startOrContinueRun(fastify.db, persistCtx, {
          workspaceId: request.params.workspaceId,
          sessionId,
          title: deriveTitle(prompt),
          agentId: null,
          // No longer a pin (the model is the Bench's on every turn): new chats store none.
          modelId: null,
          tier,
          roundId,
        });
        // The chat is still answering (a second Retry, or a question sent while the last one runs): no second run, a
        // plain word instead.
        if (startResult.busy) {
          // "Already trying this question again" only when this question is the one being retried; a Resend of a
          // question that was refused (run_running, never stored) is still answered with run_running.
          const retrying =
            retry &&
            (await unansweredQuestion(fastify.db, persistCtx, {
              runId: startResult.runId,
              prompt: typed,
            }).catch(() => null));
          const busy = retrying ? "retry_running" : "run_running";
          return reply.status(409).send({ error: busy, message: gateLine(busy) });
        }
        const runId = startResult.runId;

        // Append the user's new prompt to the history table BEFORE
        // opening the SSE stream — if the insert fails (quota, DB
        // outage) we want a 500 to surface upstream, not a
        // half-streamed response with missing history. A throw here would
        // otherwise strand the just-flipped run 'running'; finalize it
        // errored best-effort before rethrowing (the reaper is the backstop
        // for a crash that skips even this).
        let userMessage: { id: string; sequenceNum: number };
        // A retry of the turn that failed re-runs the question already stored, not a second copy of it.
        // The failed attempt's charge is added to this attempt's done line. Its own done line stays until
        // that new line is written, so a cut-off retry still shows the recorded charge.
        let carriedChargeUsd = 0;
        /**
         * What the failed attempt did (its done line's ledger, H2): this attempt saves it with its own, since that line
         * goes when this one's is written, and this attempt's history shows it, so a block placed is not placed again.
         */
        let carriedEntries: LedgerEntry[] = [];
        let pendingEndedLineId: string | undefined;
        let retried: Awaited<ReturnType<typeof unansweredQuestion>> = null;
        try {
          if (retry && startResult.isContinuation) {
            retried = await unansweredQuestion(fastify.db, persistCtx, { runId, prompt: typed });
            // A retried message of cards only: the analyst's words are their comments on the stored passages.
            if (retried) prompt = analystOwnWords(typed, retried.quotes);
            // A retry with nothing typed must find its stored passages: an empty message is never run.
            if (!retried && !typed.trim() && !quotes?.length)
              throw new Error("empty retry: no stored question");
            if (retried?.endedLineId) {
              pendingEndedLineId = retried.endedLineId;
              carriedChargeUsd = await chargeOfEndedLine(fastify.db, persistCtx, {
                runId,
                messageId: retried.endedLineId,
              });
              carriedEntries =
                (
                  await turnLedgerOf(fastify.db, persistCtx, {
                    runId,
                    messageId: retried.endedLineId,
                  }).catch(() => null)
                )?.entries ?? [];
            }
          }
          userMessage =
            retried ??
            (await appendMessage(fastify.db, persistCtx, {
              runId,
              role: "user",
              // The passages the analyst replied to go before their words, each its own segment (never in the text).
              segments: [
                ...(quotes ?? []).map((q) => ({
                  type: "quote" as const,
                  text: q.text,
                  ...(q.messageId ? { messageId: q.messageId } : {}),
                  ...(q.place ? { place: q.place } : {}),
                  ...(q.comment ? { comment: q.comment } : {}),
                })),
                // C3 — an ask from the canvas: which blocks it was about, and who asked (for a shared board).
                ...(canvasAsk
                  ? [
                      {
                        type: "canvas_ask" as const,
                        blocks: await askedBlocks(canvasAsk.blockIds),
                        askedBy: userId,
                      },
                    ]
                  : []),
                { type: "text", text: typed },
              ],
            }));
        } catch (err) {
          await finalizeRun(fastify.db, persistCtx, {
            runId,
            roundId,
            status: "errored",
            stopReason: "persist_failed",
            errorMessage: "Failed to persist the prompt before streaming.",
            fallbackUsed: false,
            addInputTokens: 0,
            addOutputTokens: 0,
            addCacheCreationTokens: 0,
            addCreditsBilled: 0,
          }).catch(() => {
            // Best-effort — if this also fails, the stale-run reaper (15 min)
            // is the backstop. Don't mask the original error.
          });
          throw err;
        }
        // The passages the analyst replied to (a retry keeps the ones stored with the question). Moe reads the question
        // with them; every code check below reads `prompt`, the analyst's own words. Each passage names the answer it
        // came from once the earlier messages are read (priorReady below).
        const turnQuotes: QuotedPassage[] = retried ? (retried.quotes ?? []) : (quotes ?? []);
        let questionText = questionWithQuotes(typed, turnQuotes);

        /* ── SSE setup with CORS-aware origin echo ────────────── */
        // hijack() bypasses Fastify's CORS hook → CORS headers must be set
        // by hand or the cross-origin browser blocks the stream. Shared
        // helper so every SSE route stays in lockstep (see lib/sse-cors.ts).
        reply.raw.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
          ...sseCorsHeaders(request),
        });
        // Sprint 12.5c: signal Fastify that this route owns the
        // socket. Without `reply.hijack()`, when the handler's async
        // function resolves Fastify still walks its reply lifecycle
        // and calls `reply.send()` — which then tries to writeHead on
        // an already-flushed SSE stream and surfaces as
        // ERR_HTTP_HEADERS_SENT in unhandled-rejection territory.
        // Latent since Sprint 8 (Fastify v5 enforces this stricter);
        // only became visible in 12.5c when the API tests first ran
        // through Cloud Build's quality-gates step.
        reply.hijack();

        // Sprint 36 hardening — once the client hangs up, the raw socket
        // emits 'error' (EPIPE / ECONNRESET). With no listener that's an
        // unhandled 'error' event on an EventEmitter, which crashes the
        // process. Swallow the expected disconnect codes; log anything
        // else at warn so a genuine socket fault stays visible.
        reply.raw.on("error", (err: NodeJS.ErrnoException) => {
          if (err.code === "EPIPE" || err.code === "ECONNRESET") return;
          fastify.log.warn({ err, runId }, "moe.run SSE socket error");
        });

        // Inc 8.6a — drain-aware SSE writer. Wraps the hijacked socket so:
        //   - every frame still no-ops once the socket is closed (a tool /
        //     finalize resolving after the client left can't throw
        //     ERR_STREAM_WRITE_AFTER_END out of an uncatchable async path);
        //   - `write()` backpressure arms a drain gate the token-delta sink
        //     awaits (sse.flushBackpressure), so a slow client pauses the
        //     upstream LLM pull instead of growing Node's write buffer
        //     unbounded → OOM;
        //   - every frame carries a monotonic `id:` (the Inc 8.7
        //     Last-Event-ID resume seam; the current client ignores it).
        // The run's abort signal lets a drain await resolve promptly on
        // cancel rather than blocking on a stalled socket.
        // Inc 8.7b: a SERVER-OWNED abort controller so generation can OUTLIVE
        // the socket (grace keep-alive). When grace is OFF (no Redis / flag
        // unset) we bridge request.signal → runAbort, so a socket close still
        // aborts immediately — byte-for-byte today's behavior (run-abort.test
        // unchanged; no test sets MOE_SSE_RESUME). When grace is ON, ONLY the
        // grace timer or an explicit cancel fires runAbort; a socket drop
        // instead opens the grace window (wired after the keepalive setup).
        const grace = createRunGrace(fastify.redis, { logger: fastify.log });
        const runAbort = new AbortController();
        if (!grace.enabled) {
          if (request.signal.aborted) runAbort.abort();
          else request.signal.addEventListener("abort", () => runAbort.abort(), { once: true });
        }
        const runAbortSignal = runAbort.signal;
        // Why the run ended, for the abort path's stop reason. An analyst
        // pressing Stop and a dropped connection both land on `aborted`;
        // only the cancel signal tells them apart, and the chat says
        // "you navigated away" to whoever it cannot.
        let cancelObserved = false;
        const abortForCancel = (): void => {
          cancelObserved = true;
          runAbort.abort();
        };
        // The cancel key is this turn's own (runId + roundId), so a Stop of an earlier turn of the chat is never seen
        // here and nothing has to be cleared. (Clearing a runId-wide key let the turn sent right after a Stop wipe the
        // stopped turn's cancel before it was seen: review of PR #915.)
        // Inc 8.7: tee every emitted frame to the Redis event store so a
        // reconnecting client can replay this turn. The store keeps one stream per turn (runId + roundId): this
        // writer numbers its frames from 1, so a chat-wide stream would hold an older turn under the same ids.
        // Inert when REDIS_URL is unset or MOE_SSE_RESUME is off; fire-and-forget (never awaited,
        // never affects the socket write or its backpressure).
        const eventStore = createSseEventStore(fastify.redis, { logger: fastify.log });
        const sse = createSseWriter(reply.raw, runAbortSignal, (seq, dataJson) =>
          eventStore.append(runId, roundId, seq, dataJson)
        );
        // Issue #3 — the round id (minted above) rides on every frame through this single choke point (every send() call
        // site in this handler funnels through here — no per-call-site change needed).
        const send = (event: Record<string, unknown>) => sse.send({ ...event, roundId });

        // The Moe bench's record of this turn (moe-next/trace.ts): one row per step, written off the answer path and
        // only with MOE_TRACE=1. Never awaited here; `finish` in the handler's `finally` writes its `done` row last.
        // On the live-named service the record is written only for a bench turn (the request says `bench: true`) in a
        // workspace whose name carries the bench prefix (19 Oct 2026 decision), sent by a platform admin: the flag from
        // anyone else is ignored, so a user cannot have their own chats recorded by naming a workspace "bench ...". The
        // admin check and the name are read only for such a request, on that service and nowhere else, so a real user's
        // live turn without the flag does no read and records nothing; a failed read leaves the record off.
        // Where the trace viewer is configured (docs/observability.md) the same read decides, on every service, whether
        // the record is also sent there as spans: only a bench workspace's (moe-next/trace.ts).
        const benchTurn =
          (moeTraceNeedsWorkspaceName() || moeSpansConfigured()) &&
          bench === true &&
          (await isPlatformAdmin(fastify, userId).catch(() => false));
        const traceWorkspaceName = benchTurn
          ? await withRLS(fastify.db, persistCtx, (tx) =>
              tx
                .select({ name: workspaces.name })
                .from(workspaces)
                .where(eq(workspaces.id, request.params.workspaceId))
                .limit(1)
            )
              .then((rows) => rows[0]?.name ?? null)
              .catch(() => null)
          : null;
        const rec = startTurnRecord({
          runId,
          roundId,
          workspaceId: request.params.workspaceId,
          workspaceName: traceWorkspaceName,
          store: traceStore,
          log: fastify.log,
          // Every research tool call now has its own row beside its activity row (Move 2a): room for a deep turn.
          maxRows: TURN_MAX_ROWS,
        });
        // Every model call of this turn is captured for its row (moe-next/call-capture.ts); nothing when the record is off.
        attachCalls(rec, roundId);
        /** How the turn ended, for the record's final row. */
        let traceOutcome: TurnOutcome = { ok: true };
        // H6: the turn box (moe-next/turn-box.ts): what the turn read, kept when its research starts, and how it ended.
        const boxOn = turnBoxWanted() && !!traceStore;
        let boxKnew: TurnBox["knew"] = null;
        let boxEnded: TurnEnd | null = null;
        if (rec.enabled) {
          rec.done("gate", "gate", {
            input: {
              ask: prompt.slice(0, 300),
              continuation: startResult.isContinuation,
              retry: !!retry,
              files: fileIds.length,
              images: attachments?.length ?? 0,
              // What content the turn runs on (the eval server reads draftApplied / contentVersion from it).
              content: turnContentRecord,
            },
            output: { modelKey: harnessModel },
          });
        }

        // One whole-turn deadline (S8): a turn that is still going past the most its tier's budgets allow (a deep
        // research run twice over, for the OpenAI fallback, and a margin) is stopped here,
        // so its finalize writes the row and the spinner ends, instead of the row sitting 'running' until the reaper.
        let deadlineHit = false;
        const turnDeadline = setTimeout(() => {
          deadlineHit = true;
          runAbort.abort();
        }, turnDeadlineMs(tier));
        turnDeadline.unref?.();
        // A deploy or scale-in (SIGTERM): server.ts stops this turn with a restart reason, and the catch below closes
        // it, charges what it metered (the one billing rule) and tells the analyst (B-2, A3-S6).
        let restarting = false;
        /** The answer is saved and sent: what follows (the voice's re-flow) is not stopped by the deadline or a restart. */
        let answered = false;
        const releaseLive = trackLiveWork(() => {
          if (answered) return;
          restarting = true;
          runAbort.abort();
        });
        // The row's last_message_at moves with each research round, so the stale-run reaper only frees a turn that is
        // really gone (S8). Off the answer path; a failed write is only logged.
        const touchRun = (): void => {
          void touchRunActivity(fastify.db, persistCtx, runId, roundId).catch((err: unknown) =>
            fastify.log.warn({ err, runId }, "moe: could not mark the run active")
          );
        };

        // Phase 0b — wall-clock baseline for the `activity` event's
        // `elapsedMs` + the run's total-elapsed span attribute. One
        // Date.now() captured at run start; every activity frame reports
        // its offset from here.
        const runStartedAt = Date.now();
        send({ type: "run:started", runId, at: new Date().toISOString() });

        // Credit low-balance nudge (run-lifecycle hardening, PR-2). Replaces
        // the former log-only branch: when the run starts with a low but
        // still-usable balance, tell the client so the credit chip can tint
        // amber and offer a top-up. Advisory only — the run proceeds. Only for
        // metered users with a known balance; inert for unmetered/no-account.
        // Threshold mirrors the pre-run info log (≤ 10 credits ≈ one more
        // scoped session).
        if (!unmetered && startingCreditBalance !== null && startingCreditBalance <= 10) {
          send({
            type: CREDIT_WARNING_EVENT,
            runId,
            balanceCredits: startingCreditBalance,
            reason: "low_balance",
          });
        }

        // Sprint 36 hardening — keepalive. Long research / skill runs go
        // minutes between text deltas while a skill executes; an LB or
        // proxy idle timeout would cull the connection mid-run. A `: ping`
        // SSE *comment* frame keeps the socket warm without reaching any
        // app handler — the browser's EventSource (and our test SSE
        // parser) only dispatch `data:` lines, so a comment is invisible
        // to event semantics. `sse.comment` skips the ping while the socket
        // is backpressured so the heartbeat never piles onto a saturated
        // buffer. Declared in handler scope so the `finally` that ends the
        // stream can clear it.
        const keepalive = setInterval(() => {
          sse.comment("ping");
        }, keepaliveIntervalMs);
        // Don't let the heartbeat keep the event loop (and the process /
        // test runner) alive on its own.
        keepalive.unref?.();

        // Inc 8.7b — grace-period keep-alive. When grace is ON and the client
        // socket drops, do NOT abort: keep generating into the Redis stream for
        // a grace window so a reconnect can resume the FULL answer. A reconnect
        // (a reader's watch key — possibly set on another instance) or an
        // explicit cancel ends the window early; otherwise the deadline aborts.
        // Inert when grace is OFF (the request.signal→runAbort bridge above
        // already aborts on socket close). Timers are unref'd so they never hold
        // the process/test-runner open (mirrors the keepalive above).
        //
        // SCOPE (8.7b-1): the reader-presence half — markReader on reconnect +
        // the blocking tail-follow — is wired in 8.7b-2. Until then
        // grace.isReaderPresent is ALWAYS false in production (no caller sets the
        // watch key), so grace here behaves as a FIXED-window keep-alive: it runs
        // the full GRACE_MS then aborts, widening the buffered-replay window but
        // not (yet) ending early on reconnect or live-tailing. The
        // reconnect-standdown + check-on-fire logic below is forward-wiring that
        // 8.7b-2 activates. The MOE_SSE_RESUME flag stays OFF until that chain
        // (8.7b-2 + the web client) ships — otherwise grace would only ADD cost
        // (a 60s tail on every dropped run) with no reconnect benefit.
        const GRACE_MS = Number(process.env.MOE_SSE_GRACE_MS) || 60_000;
        const GRACE_POLL_MS = 2_000;
        let graceTimer: ReturnType<typeof setTimeout> | null = null;
        let gracePoll: ReturnType<typeof setInterval> | null = null;
        // Set in the finally; the (once) socket-abort listener checks it so a
        // socket close that arrives AFTER the run already ended can't spawn a
        // zombie poll/timer on a finished run.
        let runEnded = false;
        const clearGrace = (): void => {
          if (graceTimer) {
            clearTimeout(graceTimer);
            graceTimer = null;
          }
          if (gracePoll) {
            clearInterval(gracePoll);
            gracePoll = null;
          }
        };
        if (grace.enabled) {
          // (Re)arm the abort deadline. Armed whenever NO reader is watching;
          // cleared when a reader is present. Because the poll runs continuously
          // once the socket drops, a reader that reconnects then leaves again
          // re-arms the deadline (the run never finishes unwatched / unbilled-
          // forever). check-on-fire re-checks the watch key just before aborting
          // to stand down on a reconnect in the final sub-poll gap.
          const armDeadline = (): void => {
            if (graceTimer) return;
            graceTimer = setTimeout(() => {
              void (async () => {
                graceTimer = null;
                if (await grace.isReaderPresent(runId)) return; // reconnected at the wire
                clearGrace();
                runAbort.abort(); // abandoned past the deadline → abort + stop billing
              })();
            }, GRACE_MS);
            graceTimer.unref?.();
          };
          request.signal.addEventListener(
            "abort",
            () => {
              // Socket dropped. Don't abort generation — open the grace window:
              // poll cancel/reader every ~2s, (re)arming the abort deadline while
              // no reader is watching. No-op if the run already ended (a late
              // socket close must not spawn timers on a finished run).
              if (runEnded || runAbort.signal.aborted || gracePoll) return;
              armDeadline();
              gracePoll = setInterval(() => {
                void (async () => {
                  if (await grace.isCancelled(runId, roundId)) {
                    clearGrace();
                    abortForCancel(); // explicit cancel during grace → stop now
                    return;
                  }
                  if (await grace.isReaderPresent(runId)) {
                    // reader (re)connected — cancel the pending deadline, keep polling
                    if (graceTimer) {
                      clearTimeout(graceTimer);
                      graceTimer = null;
                    }
                  } else {
                    armDeadline(); // no reader — (re)arm the deadline
                  }
                })();
              }, GRACE_POLL_MS);
              gracePoll.unref?.();
            },
            { once: true }
          );
        }

        // An explicit cancel (the chat's stop button → POST …/cancel) must stop the research turn even while the
        // reader is still connected. The cancel route sets this turn's cross-instance key and flips the run to aborted;
        // this aborts the turn so its finalize agrees. The row is read too: with Redis down the key never arrives, and
        // the turn used to run on, be charged and be marked completed after the chat said "stopped" (S5). A row that
        // another turn has taken (another round id: the analyst sent again after Stop, or a dead turn's row was taken
        // over) also stops this one, even before the cancel route's flip is seen.
        const cancelPoll = grace.enabled
          ? setInterval(() => {
              void (async () => {
                if (runAbort.signal.aborted) return;
                if (await grace.isCancelled(runId, roundId)) return abortForCancel();
                const row = await readRunState(fastify.db, persistCtx, runId).catch(() => null);
                // A row with no round id is from before migration 0127: only its status counts.
                const taken = row?.roundId != null && row.roundId !== roundId;
                if (row && (taken || row.status === "aborted")) abortForCancel();
              })();
            }, GRACE_POLL_MS)
          : null;
        cancelPoll?.unref?.();

        // H4: one guard before every side effect. Every acting tool asks it before it runs, and the shells ask it again
        // at the moment they write (a block placed, a change sent, the simpledoc written, a filing stored, a picture
        // drawn, a file edit sent): once the analyst pressed Stop (this turn's cancel key, or the row flipped to
        // aborted) or another turn owns the chat, nothing more lands. The write-time owner checks (appendTurnMessage's
        // `owner`) stay as the backstop for a Stop that lands between this read and the write.
        const turnGuard = createTurnGuard({
          signal: runAbortSignal,
          owns: async () => {
            if (await grace.isCancelled(runId, roundId)) return false;
            const row = await readRunState(fastify.db, persistCtx, runId).catch((err: unknown) => {
              fastify.log.warn(
                { err, runId },
                "moe: could not tell whether this turn still owns the chat"
              );
              return null;
            });
            if (!row) return null;
            // A row with no round id is from before migration 0127: only its status counts.
            if (row.roundId != null && row.roundId !== roundId) return false;
            return row.status !== "aborted";
          },
        });
        // K7 — check-out. Before Moe writes a simpledoc (the in-process document port asks, by this request) or sends an
        // edit of an Office file: held by the asker, it writes into their session; free, it is checked out for them for
        // the turn and checked in at its end with their name and the ask; held by someone else, Moe is told who and
        // nothing is written (a refused entry on the receipt).
        const turnLeases = createTurnLeases(fastify, { userId, ask: prompt });
        bindTurnLeases(request, turnLeases);
        /**
         * H4: whether a page listens to this turn now: the tab that asked (its socket still open), or a reader that
         * resumed the turn (the watch key resume.ts sets). One notion for a canvas change and a placement.
         */
        const pageListening = async (): Promise<boolean> =>
          (!reply.raw.writableEnded && !reply.raw.destroyed) ||
          (grace.enabled && (await grace.isReaderPresent(runId)));
        /** H4: the page's word on Moe's canvas actions (applied, skipped, held), for this turn. */
        const pageWords = createCanvasConfirm(fastify.redis, {
          runId,
          roundId,
          signal: runAbortSignal,
        });

        // A continuation seeds the source counter from the session's highest id (first thing in the turn's try below,
        // so a failed read ends the turn through its errored path instead of leaving the spinner and a 'running' row,
        // E34), and this turn's sources (s8, s9…) never collide with earlier turns'.
        const sources = new SourceRegistry();

        let meteredEventSeq = 0;
        // Raw provider $ this run accrued, for the run-summary telemetry.
        let runAccruedProviderCostUsd = 0;
        const currentTurnUsageKeys: string[] = [];
        const pendingMeteredWrites: Promise<void>[] = [];
        const recordMetered = async (args: {
          provider: string;
          model?: string | null;
          tool?: string | null;
          operation: string;
          providerCostUsd: number;
          units?: Record<string, unknown>;
          metadata?: Record<string, unknown>;
        }): Promise<void> => {
          if (!Number.isFinite(args.providerCostUsd) || args.providerCostUsd <= 0) return;
          meteredEventSeq += 1;
          runAccruedProviderCostUsd += args.providerCostUsd;
          const idempotencyKey = makeMoeUsageIdempotencyKey({
            runId,
            turnSequenceNum: userMessage.sequenceNum,
            eventSequence: meteredEventSeq,
            operation: args.operation,
            // A retry re-runs the same stored question; its usage is its own, not deduped against the failed try.
            ...(retried ? { attempt: roundId } : {}),
          });
          currentTurnUsageKeys.push(idempotencyKey);
          await withMeteringRetry(
            () =>
              withRLS(fastify.db, { userId, orgId }, (tx) =>
                recordUsageEvent(tx, {
                  idempotencyKey,
                  userId,
                  orgId,
                  workspaceId: request.params.workspaceId,
                  accountId: billingAccount?.accountId ?? null,
                  moeRunId: runId,
                  provider: args.provider,
                  model: args.model ?? null,
                  tool: args.tool ?? null,
                  operation: args.operation,
                  providerCostUsd: args.providerCostUsd,
                  units: args.units,
                  billable: !unmetered,
                  freeReason: unmetered ? "internal" : null,
                  // Every cost row says which tier the turn ran on (models.ts TIERS), and the question it belongs to
                  // (money M2): the answer, the voice's re-flow and the correction round are one ask.
                  metadata: {
                    ...args.metadata,
                    tier,
                    ask: turnAsk(runId, userMessage.sequenceNum),
                  },
                })
              ),
            {
              site: "orchestrator.recordMetered",
              operation: args.operation,
              providerCostUsd: args.providerCostUsd,
              idempotencyKey,
              runId,
              workspaceId: request.params.workspaceId,
            },
            fastify.log
          );
        };

        // The working strip's steps (LEAD-CONTRACT.md §8.1). Each frame is one step with its own id; the facts among
        // them (not the round lines, not the start and done markers) are kept for the run's summary.
        const runSteps: RunStep[] = [];
        /** Where each fact step sits in runSteps, by its id: a step sent again with its id replaces its text there. */
        const runStepAt = new Map<string, number>();
        let stepSeq = 0;
        /** The claim check's one step: "Checking 12 claims…", then "Checked 12 claims…" in its place (run.ts). */
        let checkStepId: string | undefined;
        /** The canvas receipt's step: every canvas line of the answer rewrites it (C6). */
        let canvasStepId: string | undefined;
        const emitStep = (step: {
          kind: MoeStepKind;
          label: string;
          round: number;
          /** A round's id is r<n> (activity:phrased points at it); other steps are numbered a1, a2…. */
          stepId?: string;
          count?: number;
          /** Sources the answer can cite so far, when the turn says. */
          sources?: number;
          action?: MoeActivityAction;
          /** False for narration, not a fact: the opening note, a so-far line, the done marker. */
          fact?: boolean;
          /** What the step worked on (a search's queries): beside the label, never in it. */
          detail?: string;
          /** The line's stable id (shared ACTIVITY_LINE_NODE), when its words are content. */
          line?: string;
        }): void => {
          const stepId = step.stepId ?? `a${++stepSeq}`;
          const activity: MoeActivitySseEvent = {
            type: MOE_ACTIVITY_EVENT,
            phase: "run",
            round: step.round,
            action: step.action ?? ACTIVITY_ACTION[step.kind],
            label: step.label,
            elapsedMs: Date.now() - runStartedAt,
            sourcesSoFar: step.sources ?? sources.all().length,
            stepId,
            kind: step.kind,
            ...(step.count !== undefined ? { count: step.count } : {}),
            ...(step.detail ? { detail: step.detail } : {}),
            // Narration (the opening note, a so-far line, the done marker) says so; the web shows facts by this flag.
            ...(step.fact === false ? { fact: false } : {}),
            ...(step.line ? { line: step.line } : {}),
          };
          if (step.fact !== false && step.kind !== "round") {
            const entry: RunStep = {
              kind: step.kind,
              text: step.label.slice(0, 300),
              ...(step.kind === "search" && step.count !== undefined ? { count: step.count } : {}),
            };
            const at = runStepAt.get(stepId);
            if (at !== undefined) runSteps[at] = entry;
            else runStepAt.set(stepId, runSteps.push(entry) - 1);
          }
          send(activity as unknown as Record<string, unknown>);
        };

        let assistantTurnRow: { id: string; sequenceNum: number } | null = null;
        /**
         * The card Moe offered this turn (make_file, or a workflow's Start card): it rides the answer's segments, so the
         * offer is back after a reload. One card per answer, the latest (one-card.ts): an offer a later card puts away is
         * marked replaced before the new card's frame goes out, so the chat's re-read of its open cards drops it at once.
         */
        const offeredFiles: TurnCard[] = [];
        /**
         * 28 Nov (live walk C4): the chat's open first outline as the turn began (its offer id), read from the turn's first
         * briefing; null when none was open. The turn that researches it brings the card back (briefing SIGNED_OFF).
         */
        let firstOutlineAtStart: string | null | undefined;
        /** A card other than that first outline offered this turn: the researched card came back. */
        const cardBackThisTurn = () =>
          offeredFiles.some((s) => s.type === "file_offer" && s.offerId !== firstOutlineAtStart);
        /** What Moe hears about that first outline while its card is still to offer again (`rounds_left`, `no_card`). */
        const firstOutlineLine = (which: "rounds_left" | "no_card"): string | null =>
          firstOutlineAtStart && !cardBackThisTurn()
            ? firstOutlineNote(which, firstOutlineAtStart)
            : null;
        /**
         * Walk 5 Dec (N-B1, run 3b944110): the message is "Ask Moe to write it" on a card row with nothing to draw on.
         * The chat's open card with a waiting slide as the turn began (its offer id), from the turn's first briefing;
         * null when none was open. The turn that writes the slide's material brings that card back (WAITING_CARD).
         */
        const askedToWrite = askWriteOf(typed);
        const askWrite = askedToWrite !== null;
        let waitingCardAtStart: string | null | undefined;
        /**
         * Each deck card this turn's make_file stored (a new card, never an open one given back), by its offer id, with
         * the slides it flagged as it was offered: those rows name an earlier answer, which this turn does not change, so
         * they are still flagged when it ends. A row naming this turn's own answer is read once that is stored.
         */
        const deckCardsMade = new Map<string, { titles: string[]; flagged: number[] }>();
        /** Why each make_file this turn made no card, as Moe heard it (a throw's error, or the refusal). */
        const noCardWhy: string[] = [];
        /** A deck card other than that waiting one offered this turn: the card came back (the same card is no card back). */
        const waitingCardBack = () =>
          offeredFiles.some(
            (s) =>
              s.type === "file_offer" &&
              s.offerId !== waitingCardAtStart &&
              deckCardsMade.has(s.offerId)
          );
        /** What Moe hears, on a turn the button started, while that card is still to offer again. */
        const waitingCardLine = (which: "rounds_left" | "no_card"): string | null =>
          askWrite && waitingCardAtStart && !waitingCardBack()
            ? waitingCardNote(which, waitingCardAtStart)
            : null;
        /** The card frames sent this turn, so each live frame has its own id even when a card replaces another. */
        let cardFrames = 0;
        const keepCard = async (segment: TurnCard): Promise<void> => {
          const dropped = droppedOfferIds(keepLatestCard(offeredFiles, segment));
          if (!dropped.length) return;
          const byId = segment.type === "file_offer" ? segment.offerId : segment.jobId;
          await (opts.turnCards ?? ((ctx) => dbTurnCards(fastify, ctx)))(persistCtx)
            .replace?.(dropped, byId)
            .catch((err: unknown) =>
              fastify.log.warn({ err, runId }, "moe: an earlier card of the turn was not put away")
            );
        };
        /** Open cards of earlier answers that make_file found again (`same`): this answer points to each. */
        const offerPointers: MessageSegmentOfferPointer[] = [];
        /** Pictures Moe drew this turn (generate_image): they ride the answer's segments too. */
        const drawnImages: MessageSegmentImage[] = [];
        /** The answer as last saved (a failure after it keeps it when the done line is added). */
        let savedAnswer: { segments: MessageSegment[]; original?: AnswerOriginal } | null = null;
        /**
         * H5: the turn's receipt, as the chat sees it: sent whenever the ledger changes (the canvas line under the answer
         * follows the blocks as they land) and once more with how the turn ended, when it is saved with the answer.
         */
        const sendReceipt = (ended: TurnEnd) =>
          send({
            type: "tool_call:completed",
            runId,
            ...receiptCallRecord(
              roundId,
              buildReceipt([...carriedEntries, ...turnLedger.entries], ended)
            ),
          });
        /**
         * The turn's ledger (H1): every action of the first run, a fallback and the correction, with its outcome. The
         * answer check's facts, the correction's done list, the fallback's guard and the canvas receipt read it; it is
         * saved with the answer, or with the done line of a turn that never answered (H2), for the turns after.
         */
        const turnLedger = newTurnLedger({ onChange: () => sendReceipt("answered") });
        /**
         * H4: a canvas action still pending whose page word came after its wait: settled before the ledger is saved, so
         * the record and the next turn's "[Moe did: …]" say what the page did. A word that never comes leaves it pending.
         */
        const settlePageWords = async (): Promise<void> => {
          for (const e of turnLedger.entries) {
            if (e.outcome !== "pending" || !e.ids.confirm) continue;
            if (e.tool !== "place_on_canvas" && e.tool !== "change_on_canvas") continue;
            const word = await pageWords.peek(e.ids.confirm).catch(() => null);
            if (!word || word.outcome === "held") continue;
            turnLedger.settle(
              e.seq,
              word.outcome === "applied"
                ? { outcome: "done", landed: true }
                : { outcome: "skipped", landed: false, reason: word.reason ?? "refused" }
            );
          }
        };
        /**
         * Saves the answer (and, once the run is settled, its summary: the done line survives a reload). When the chat
         * voice re-flowed the answer, Moe's own markdown and its segments are kept on the message too (`original`); the
         * history reads them. The turn's ledger rides along, with how the turn ended (`ended`). Returns the answer's
         * segments as saved.
         */
        const persistAssistantTurn = async (
          rawSegments: MessageSegment[],
          summary?: MoeRunSummary,
          original?: AnswerOriginal,
          ended: TurnEnd = "answered"
        ): Promise<MessageSegment[]> => {
          // Only an explicit "[sN]" becomes a chip here; a bare "[N]" left after answerToSegments is a display number
          // (a table's Source column), never session source sN.
          const answer = resolveProseCitationTokens(
            rawSegments,
            (id) => sources.has(id),
            `prose-cite:${runId}`
          ).segments;
          const segments: StoredMessageSegment[] = [
            ...answer,
            ...drawnImages,
            ...offeredFiles,
            ...offerPointers,
            ...(summary ? [{ type: "run_summary" as const, summary }] : []),
          ];
          if (segments.length === 0) return answer;
          boxEnded = ended;
          savedAnswer = { segments: rawSegments, ...(original !== undefined ? { original } : {}) };
          await settlePageWords();
          const entries = [...carriedEntries, ...turnLedger.entries];
          // Null once another turn owns the chat (this one was stopped and the analyst sent again): nothing is stored
          // under the next turn's question.
          assistantTurnRow = await upsertAssistantTurnMessage(fastify.db, persistCtx, {
            runId,
            existing: assistantTurnRow,
            segments,
            toolCalls: [
              ...(original !== undefined
                ? [
                    {
                      tool_use_id: `answer-original-${roundId}`,
                      name: ANSWER_ORIGINAL_CALL,
                      status: "completed" as const,
                      output: {
                        text: original.text,
                        segments: resolveProseCitationTokens(
                          original.segments,
                          (id) => sources.has(id),
                          `prose-cite:${runId}`
                        ).segments,
                      },
                    },
                  ]
                : []),
              // What the turn did and how it ended, for the turns after (moe-next/history-did.ts), and what the analyst
              // reads under the answer (H5, moe-next/receipt.ts).
              ...(entries.length || ended !== "answered"
                ? [
                    ledgerCallRecord(roundId, { ended, entries }),
                    receiptCallRecord(roundId, buildReceipt(entries, ended)),
                  ]
                : []),
            ],
            lastPersistedFrameId: sse.lastEventId(),
            roundId,
          });
          // The final save (with its summary) says how the turn ended: the chat's receipt takes it now, not on reload.
          if (summary && (entries.length || ended !== "answered")) sendReceipt(ended);
          // The failed attempt's done line stays until this retry writes its own (the summary). A persist
          // of the streaming answer without a summary is not that line.
          if (summary && pendingEndedLineId) {
            const dropping = pendingEndedLineId;
            pendingEndedLineId = undefined;
            await dropEndedLine(fastify.db, persistCtx, { runId, messageId: dropping }).catch(
              (err) => {
                fastify.log.warn(
                  { err, runId },
                  "moe: could not drop the failed attempt's done line"
                );
              }
            );
          }
          return answer;
        };

        const persistSources = async (
          rows: Source[],
          bodies: Map<string, string>,
          readStatus: Map<string, string>
        ): Promise<void> => {
          if (rows.length === 0) return;
          try {
            await upsertMoeSources(
              fastify.db,
              { userId, orgId },
              rows.map((s) => ({
                workspaceId: request.params.workspaceId,
                sessionId: runId,
                sourceId: s.source_id,
                url: s.url,
                title: s.title,
                publishedAt: s.published_at ? parseDateOrNull(s.published_at) : null,
                excerpt: s.excerpt,
                bodyText: bodies.get(s.source_id) ?? null,
                readStatus: readStatus.get(s.source_id) ?? null,
              }))
            );
          } catch (err) {
            // The chips still render from the stream; the sources panel misses the rows not saved (the others are in:
            // a row Postgres refuses loses only itself) until the next turn.
            fastify.log.warn({ err, runId, count: rows.length }, "moe_sources persistence failed");
          }
        };

        // The figure ledgers of this turn's sources, saved beside the sources and off the answer path: a source from an
        // earlier turn is saved again only when this turn read its page.
        const persistLedgers = async (
          minted: { idMap: Map<string, string>; ledgers: Map<string, SourceFigures> },
          evidence: { pages: Record<string, unknown>; sources: { id: string; url?: string }[] },
          known: ReadonlyMap<string, unknown>
        ): Promise<void> => {
          const rows: SourceFigures[] = [];
          for (const s of evidence.sources) {
            const sid = minted.idMap.get(s.id);
            const ledger = sid ? minted.ledgers.get(sid) : undefined;
            if (!ledger) continue;
            // A source from an earlier turn is saved again only when this turn read its page.
            if (s.url && known.has(s.url) && !evidence.pages[s.id]) continue;
            rows.push(ledger);
          }
          if (!rows.length) return;
          try {
            await saveFigures(
              fastify.db,
              { userId, orgId },
              request.params.workspaceId,
              runId,
              rows
            );
          } catch (err) {
            // The figures are rebuilt from the body when missing; the turn goes on.
            fastify.log.warn(
              { err, runId, count: rows.length },
              "moe_source_figures persistence failed"
            );
          }
        };

        /** A bench turn in an eval arm's workspace (moe-content/evals.ts): its pictures are a free placeholder. */
        const inEvalArm = async (): Promise<boolean> => {
          const rows = await withRLS(fastify.db, persistCtx, (tx) =>
            tx
              .select({ name: workspaces.name })
              .from(workspaces)
              .where(eq(workspaces.id, request.params.workspaceId))
              .limit(1)
          ).catch(() => [] as { name: string }[]);
          return !!evalArmOf(rows[0]?.name ?? "");
        };

        // The turn's context for the registry tools it borrows: reading the document or block it was pointed at, and
        // writing to the canvas. The assistant message is persisted after the user's, so a block can point back at it.
        const toolContext: ToolExecutionContext = {
          logger: {
            info: (msg, meta) => fastify.log.info(meta ?? {}, msg),
            warn: (msg, meta) => fastify.log.warn(meta ?? {}, msg),
            error: (msg, meta) => fastify.log.error(meta ?? {}, msg),
          },
          db: fastify.db,
          userId,
          orgId: orgId ?? undefined,
          workspaceId: request.params.workspaceId,
          triggerDocumentId,
          activeDocumentId,
          sessionId: runId,
          requestId: request.id,
          abortSignal: runAbortSignal,
          state: {},
          services: {
            costCap: fastify.costCap,
            send,
            getAssistantSequenceNum: () => userMessage.sequenceNum + 1,
          },
        };

        // The files the analyst attached or pointed Moe at, and the canvas block it was asked about, each become a
        // citable source (F1, F2…) for the turn. A file that can't be read comes back with a plain reason.
        const loadTurnFiles = async (): Promise<AttachedFile[]> => {
          const [files, blocks] = await Promise.all([
            loadFiles(
              fileIds,
              request.params.workspaceId,
              dbFileSource(fastify.db, { userId, orgId }, request.params.workspaceId),
              (err, documentId) =>
                fastify.log.warn({ err, runId, documentId }, "moe: could not read an attached file")
            ),
            loadBlocks(),
          ]);
          return [...files, ...blocks];
        };
        // Every canvas block the message points at, each its own source, named by its id on the board (B3) and its
        // title so Moe can tell them apart. In board order.
        const loadBlocks = async (): Promise<AttachedFile[]> => {
          if (!selectedBlockIds.length) return [];
          const [tool] = fastify.registry.listAllowedTools(["read_block"]);
          if (!tool) return [];
          // The turn's one canvas read (moe-next/situation.ts), once it has started.
          const onCanvas =
            (await (situationB?.canvas() ??
              readCanvasBlocks(fastify.db, canvasWho, request.params.workspaceId))) ?? [];
          const refs = boardRefs(onCanvas);
          const ordered = [...selectedBlockIds].sort(
            (a, b) => (boardOrder(refs, a) ?? Infinity) - (boardOrder(refs, b) ?? Infinity)
          );
          const read = await Promise.all(
            ordered.map(async (blockId): Promise<AttachedFile | null> => {
              try {
                const parsed = tool.schema.safeParse({ block_id: blockId });
                if (!parsed.success) return null;
                const result = (await tool.execute(parsed.data, toolContext)) as {
                  output?: { content?: unknown };
                };
                const content = result.output?.content;
                if (typeof content !== "string" || !content.trim()) return null;
                const block = onCanvas.find((b) => b.id === blockId);
                const title = block ? blockTitle(block) : "";
                const ref = refs.get(blockId);
                return {
                  name: `The canvas block${ref ? ` ${ref}` : ""}${title ? ` "${title}"` : ""}`,
                  reading: { ok: true, passages: toPassages(content) },
                };
              } catch (err) {
                fastify.log.warn(
                  { err, runId },
                  "moe: could not load a canvas block for this turn"
                );
                return null;
              }
            })
          );
          return read.filter((f): f is AttachedFile => f !== null);
        };

        /**
         * Live, 17 Nov — the picture of every selected image block goes to the image reader, whichever way the question
         * came (the block's Ask Moe, the canvas's "Ask Moe about 1 block", the chat with blocks selected): the same
         * reading as an attached image, within the same limits (images per message, bytes per image) and charged the
         * same. Read under the asker's own access (canvas-block-images.ts). A picture left out is logged and named to
         * Moe by its block's text, so it says what it could not see.
         */
        const loadBlockImages = async () => {
          const room = MAX_IMAGES_PER_PROMPT - (attachments?.length ?? 0);
          if (!selectedBlockIds.length) return [];
          const onCanvas =
            (await (situationB?.canvas() ??
              readCanvasBlocks(fastify.db, canvasWho, request.params.workspaceId))) ?? [];
          const refs = boardRefs(onCanvas);
          const ordered = [...selectedBlockIds].sort(
            (a, b) => (boardOrder(refs, a) ?? Infinity) - (boardOrder(refs, b) ?? Infinity)
          );
          const readImage = reportImageReader(fastify.db, canvasWho);
          const { images, skipped } = await selectedBlockImages({
            blocks: onCanvas,
            selectedIds: ordered,
            workspaceId: request.params.workspaceId,
            room: Math.max(0, room),
            maxBase64Chars: MAX_PER_IMAGE_BASE64_BYTES,
            allowedMediaTypes: ALLOWED_IMAGE_MEDIA_TYPES,
            readById: async (imageId) => readImage(`/api/images/${imageId}`),
            readPath: async (path) => {
              const bytes = await getFile(path);
              return bytes ? new Uint8Array(bytes) : null;
            },
          });
          if (skipped.length)
            fastify.log.warn({ runId, skipped }, "moe: canvas image blocks not read as images");
          return images.map((img) => {
            const ref = refs.get(img.blockId);
            return {
              mediaType: img.mediaType,
              dataBase64: img.dataBase64,
              block: `the canvas block${ref ? ` ${ref}` : ""}`,
            };
          });
        };

        // The pages read earlier in this conversation, with the passages Moe saw: those the earlier answers cite first,
        // then the newest.
        const loadEarlierSources = async (
          cited: ReadonlySet<string> = new Set()
        ): Promise<
          {
            source: Source;
            passages: string[];
            figures?: SourceFigures;
            draft?: { moeWrote: string[] };
          }[]
        > => {
          // The history's sizes, read once for this load (content/quickwins).
          const lim = {
            sources: earlierSourcesMax(),
            passages: earlierPassagesPerSource(),
            passageChars: earlierPassageChars(),
            bodyChars: earlierBodyChars(),
            rebuild: earlierRebuildMax(),
          };
          try {
            const rows = await withRLS(fastify.db, { userId, orgId }, (tx) =>
              tx
                .select({
                  sourceId: moeSources.sourceId,
                  url: moeSources.url,
                  title: moeSources.title,
                  publishedAt: moeSources.publishedAt,
                  excerpt: moeSources.excerpt,
                  readStatus: moeSources.readStatus,
                  // The first part of the page is all the preamble can use; the whole page stays in the database.
                  bodyText: sql<string | null>`left(${moeSources.bodyText}, ${lim.bodyChars})`,
                })
                .from(moeSources)
                .where(eq(moeSources.sessionId, runId))
            );
            const picked = earlierFirst(rows, cited, lim.sources);
            const ctx = { userId, orgId };
            const ids = picked.map((r) => r.sourceId);
            // Their ledgers: the heads of all (the passages Moe was shown, kept there, whatever the extractor's version),
            // the figures within a byte budget, in the order the sources are handed over.
            const ledgers = await loadFigures(
              fastify.db,
              ctx,
              request.params.workspaceId,
              runId,
              ids,
              { heads: true, maxFigureBytes: EARLIER_FIGURE_BYTES }
            ).catch(() => new Map<string, SourceFigures>());
            // A source with no current ledger (a fork, a row from before the table, an older extractor) is read again from
            // its whole body, a few at a time, and saved so the next turn finds it.
            const stale = picked
              .filter(
                (r) =>
                  !hasCurrentFigures(ledgers.get(r.sourceId)) && !ledgers.get(r.sourceId)?.truncated
              )
              .filter((r) => (r.bodyText ?? "").trim())
              .slice(0, lim.rebuild);
            if (stale.length) {
              const bodies = await withRLS(fastify.db, { userId, orgId }, (tx) =>
                tx
                  .select({ sourceId: moeSources.sourceId, bodyText: moeSources.bodyText })
                  .from(moeSources)
                  .where(
                    and(
                      eq(moeSources.sessionId, runId),
                      inArray(
                        moeSources.sourceId,
                        stale.map((r) => r.sourceId)
                      )
                    )
                  )
              );
              const rebuilt: SourceFigures[] = [];
              for (const b of bodies) {
                const row = stale.find((r) => r.sourceId === b.sourceId)!;
                const ledger = await ledgerFromBodyAsync({
                  sourceId: b.sourceId,
                  bodyText: b.bodyText,
                  state: stateOfSource({ bodyText: b.bodyText, readStatus: row.readStatus }),
                  title: row.title,
                  shown: ledgers.get(b.sourceId)?.head.shown,
                });
                if (ledger) {
                  ledgers.set(b.sourceId, ledger);
                  rebuilt.push(ledger);
                }
              }
              if (rebuilt.length)
                await saveFigures(
                  fastify.db,
                  ctx,
                  request.params.workspaceId,
                  runId,
                  rebuilt
                ).catch((err) =>
                  fastify.log.warn({ err, runId }, "moe_source_figures rebuild not saved")
                );
            }
            // The simpledocs among them (a document:// source of format simpledoc): their passages are cited by what they
            // rest on, never as the simpledoc (moe-next/tools.ts draftPassages).
            const docIds = picked.flatMap((r) =>
              r.url.startsWith("document://") ? [r.url.slice("document://".length)] : []
            );
            // Each with the text of the blocks Moe wrote in it (filing/authorship.ts): its other uncited text is the
            // analyst's.
            const drafts = new Map(
              docIds.length
                ? (
                    await withRLS(fastify.db, { userId, orgId }, (tx) =>
                      tx
                        .select({
                          id: documents.id,
                          json: simpleDocs.contentJson,
                          hashes: simpleDocs.moeSectionHashes,
                        })
                        .from(documents)
                        .leftJoin(simpleDocs, eq(simpleDocs.documentId, documents.id))
                        .where(
                          and(inArray(documents.id, docIds), eq(documents.format, "simpledoc"))
                        )
                    )
                  ).map((d) => [
                    `document://${d.id}`,
                    d.json
                      ? moeWrote(d.json as SimpleDocJSON, d.hashes as Record<string, string> | null)
                      : [],
                  ])
                : []
            );
            return picked
              .map((r) => {
                const ledger = ledgers.get(r.sourceId);
                return {
                  ...(drafts.has(r.url) ? { draft: { moeWrote: drafts.get(r.url)! } } : {}),
                  source: {
                    source_id: r.sourceId,
                    url: r.url,
                    title: r.title,
                    published_at: r.publishedAt ? r.publishedAt.toISOString().slice(0, 10) : null,
                    excerpt: r.excerpt,
                    site: sourceSite(r.url),
                  },
                  passages: (ledger?.head.shown?.length
                    ? ledger.head.shown
                    : (r.bodyText || r.excerpt).split(/\n\s*\n/)
                  )
                    .map((p) => p.trim())
                    .filter(Boolean)
                    .slice(0, lim.passages)
                    .map((p) => p.slice(0, lim.passageChars)),
                  ...(hasCurrentFigures(ledger) ? { figures: ledger } : {}),
                };
              })
              .filter((e) => e.passages.length > 0);
          } catch (err) {
            fastify.log.warn(
              { err, runId },
              "moe: could not load this conversation's earlier sources"
            );
            return [];
          }
        };

        // The briefing (LEAD-CONTRACT.md §1): what the workspace tells Moe this turn. Never fails the turn: without it
        // Moe still answers, it just knows less.
        const turnFacts: StoredFacts | null = workspace
          ? {
              ...workspace,
              activeDocumentId: activeDocumentId ?? null,
              at: new Date().toISOString(),
            }
          : null;
        /**
         * R10 (18 Nov): the simpledoc this chat had open beside it on its previous turn, still the active document though
         * the doc panel is now hidden (a canvas block Moe placed takes its place on screen). "The simpledoc" in the
         * analyst's words is still that one. Read from the thread's stored facts before this turn's overwrite them; a
         * document the chat never saw open never counts.
         */
        const hiddenOpenDoc: Promise<string | null> =
          workspace?.docPanelOpen || !activeDocumentId
            ? Promise.resolve(null)
            : loadThreadMessages(fastify.db, persistCtx, runId)
                .then((m) =>
                  stillOpenDoc(stateOf(m).state.facts, { docPanelOpen: false, activeDocumentId })
                )
                .catch(() => null);
        /**
         * The turn's situational record (H3): the one place the turn reads the canvas, the briefing's inputs and the tool
         * list. Started with the turn; built once the tools exist; refreshed before the fallback and the correction.
         */
        let situationB: SituationBuilder<
          NonNullable<Awaited<ReturnType<typeof gatherTurnBriefing>>>
        > | null = null;
        /** The workspace's file titles, once the briefing has them: a voice line naming one the ask does not is dropped. */
        let workspaceFiles: string[] = [];
        const gatherTurnBriefing = async (
          canvasBlocks?: Promise<readonly CanvasBlock[] | null>
        ): Promise<{
          /** What the briefing was built from (moe-next/situation.ts reads its inventory from it). */
          input: BriefingInput;
          text: string;
          summary: string;
          found: FoundState;
        } | null> => {
          const brief = rec.step("brief", "briefing");
          try {
            const messages = await loadThreadMessages(fastify.db, persistCtx, runId);
            const found = stateOf(messages);
            const input = await gatherBriefing(fastify, request, {
              workspaceId: request.params.workspaceId,
              threadId: runId,
              messages,
              facts: turnFacts,
              previousFacts: found.state.facts,
              ...(canvasBlocks ? { canvasBlocks } : {}),
              // K8: the people and the check-outs, in a workspace of two or more.
              room: true,
              // f-sr6: the workspace's saved sources, each with its saved:// address for the read tool.
              savedSources: true,
            });
            // The first outline open as the turn began: a later briefing (the fallback, the correction) may no longer
            // show it once the researched card replaced it.
            if (firstOutlineAtStart === undefined)
              firstOutlineAtStart = openFirstOutline(input.openOffers);
            if (waitingCardAtStart === undefined)
              waitingCardAtStart = openWaitingCard(input.openOffers, askedToWrite?.title);
            const names = new Map(input.files.map((f) => [f.documentId, f.name]));
            workspaceFiles = input.files.map((f) => f.name);
            const attached = fileIds.flatMap((id) => (names.has(id) ? [names.get(id)!] : []));
            const text = formatBriefing(input);
            // The counts, and the briefing's text exactly as the prompt gets it (its OPEN FILE OFFER block included).
            if (rec.enabled)
              brief.end({
                files: input.files.length,
                attached: attached.length,
                report: input.report ? { parts: input.report.parts.length } : null,
                filesMade: input.filesMade?.length ?? 0,
                openOffers: input.openOffers?.length ?? 0,
                text,
              });
            return {
              input,
              text,
              summary: briefingSummary(input, attached, prompt),
              found,
            };
          } catch (err) {
            brief.fail(err);
            fastify.log.warn(
              { err, runId },
              "moe: could not build the briefing; answering without it"
            );
            return null;
          }
        };
        // The facts go on the thread so the filing that follows reads the same workspace (and the next turn can say
        // what was opened since). Best effort.
        const saveTurnFacts = async (found: FoundState | undefined): Promise<void> => {
          if (!turnFacts || !found) return;
          try {
            // With no state message when the turn began, read it again: put_in_report may have written one since, and a
            // second one from the old copy would undo it.
            const fresh = found.messageId
              ? found
              : stateOf(await loadThreadMessages(fastify.db, persistCtx, runId));
            await saveState(fastify.db, persistCtx, runId, fresh, {
              ...fresh.state,
              facts: turnFacts,
            });
          } catch (err) {
            fastify.log.warn({ err, runId }, "moe: could not save the workspace facts");
          }
        };
        /** A voice line not shown: why, and the start of what the host wrote (voice.ts VoiceDrop). */
        const logDrop = (d: VoiceDrop | undefined) => logVoiceDrop(fastify.log, d, { runId });
        // The chat voice (moe-next/voice.ts) writes the lines around the answer; each moment's cost goes on the run like
        // every other step, and each is dropped once the answer has started.
        const voiceStep = (step: string, call: CallResult, into: TurnStep[] = turnTrace) => {
          const paid: TurnStep = {
            step,
            model: MODELS[call.model].label,
            modelKey: call.model,
            host: call.host,
            tier,
            ms: call.ms,
            usd: call.usd,
            tokens: { in: call.inTok, cached: call.cachedTok, out: call.outTok },
          };
          into.push(paid);
          if (rec.enabled) mirrorTurnStep(rec, { ...paid, startedAt: Date.now() - call.ms, call });
        };
        /** The voice's lines this run, newest last: the round moment is told them so it does not repeat itself. */
        const voiceLines: string[] = [];
        /** The run's steps as code recorded them, one fact each (voice.ts sofarFact), for the "so far" moment. */
        const runFacts: string[] = [];
        /** Sources the answer can cite so far, as the run last said. */
        let sourcesSoFar = 0;

        // The ack (start): one sentence on what Moe is about to do, in parallel with the run. Shown only if it comes
        // within its time limit and before the answer, else code's plain ack (voice.ts PLAIN_ACK) is: never a research
        // label on a turn that may run no search.
        let answerStarted = false;
        const sendAck = async (summary: string): Promise<void> => {
          try {
            const askedAt = Date.now();
            const { ack, voiced, call, dropped } = await voice.start({
              question: questionText,
              summary,
              files: workspaceFiles,
              signal: runAbortSignal,
            });
            // One line per turn, so a missing ack can be told apart: too slow, unusable, or after the answer.
            fastify.log.info(
              {
                runId,
                sinceRunStartMs: askedAt - runStartedAt,
                ms: Date.now() - askedAt,
                hostAnswered: !!call,
                voiced,
                answerStarted,
              },
              "moe: ack"
            );
            logDrop(dropped);
            if (call) voiceStep("voice.start", call);
            if (rec.enabled)
              rec.done("ack", "ack", {
                startedAt: askedAt,
                ms: Date.now() - askedAt,
                output: {
                  text: ack?.text ?? null,
                  voiced,
                  shown: !!ack && !answerStarted && !runAbortSignal.aborted,
                },
              });
            const ackShown = !!ack && !answerStarted && !runAbortSignal.aborted;
            // A plain ack (code's own, voiced false) is a voice line dropped, though the analyst still sees a line.
            if (voiceOn()) tallyVoice(voiceTally, "start", ackShown && voiced);
            if (ackShown) {
              latency.ackMs ??= Date.now() - runStartedAt;
              voiceLines.push(ack.text);
              send({ type: "run:ack", runId, text: ack.text });
            }
          } catch (err) {
            if (voiceOn()) tallyVoice(voiceTally, "start", false);
            fastify.log.warn({ err, runId }, "moe: the ack failed");
            // A line that cannot be written is never a missing line: code's own plain ack shows.
            if (!answerStarted && !runAbortSignal.aborted) {
              latency.ackMs ??= Date.now() - runStartedAt;
              const plain = plainAck().text;
              voiceLines.push(plain);
              send({ type: "run:ack", runId, text: plain });
            }
          }
        };

        // When the analyst first sees something happen, the ack, and the answer (LEAD-CONTRACT.md §8.5), logged with the
        // run's summary line.
        const latency: { firstActivityMs?: number; ackMs?: number; firstTextMs?: number } = {};

        // The voice's calls still running; the run waits for them before it meters its spend.
        const voiceCalls: Promise<void>[] = [];
        /** The voice lines shown and dropped this run, by moment: on the run summary line. */
        const voiceTally = newVoiceTally();

        // The round line (LEAD-CONTRACT.md §8.4): one phrased line per round, fired as the round's calls are issued and
        // never awaited by the loop. The round's raw fact line stands until it comes, and for good when it does not.
        const phraseRound = async (r: RoundStart): Promise<void> => {
          try {
            const { line, call, dropped } = await voice.round({
              question: questionText,
              calls: r.calls,
              titles: r.titles,
              recent: voiceLines.slice(-3),
              files: workspaceFiles,
              signal: runAbortSignal,
            });
            if (call) voiceStep("voice.round", call);
            fastify.log.info(
              {
                runId,
                round: r.n,
                hostAnswered: !!call,
                usable: !!line,
              },
              "moe: round line"
            );
            logDrop(dropped);
            const roundShown = !!line && !answerStarted && !runAbortSignal.aborted;
            if (voiceOn()) tallyVoice(voiceTally, "round", roundShown);
            if (roundShown) {
              voiceLines.push(line);
              send({
                type: MOE_ACTIVITY_PHRASED_EVENT,
                runId,
                stepId: `r${r.n}`,
                text: line,
              } satisfies MoeActivityPhrasedSseEvent as unknown as Record<string, unknown>);
            }
          } catch (err) {
            if (voiceOn()) tallyVoice(voiceTally, "round", false);
            fastify.log.warn({ err, runId }, "moe: the round line failed");
          }
        };

        // The "so far" line: on a timer inside the run, at most every 20 s, once the run has two rounds, while it is
        // still going. It shows as the strip's live line (a note step) until the next round's line replaces it.
        /** The round the run is on (onRound); the "so far" moment waits for SOFAR_MIN_ROUNDS. */
        let latestRound = 0;
        let sofarBusy = false;
        let sofarCount = 0;
        /** The last so-far line sent: a tick with the same words sends nothing. */
        let lastSofar = "";
        const sofarTick = (): void => {
          if (sofarBusy || answerStarted || runAbortSignal.aborted) return;
          if (latestRound < sofarMin) return;
          sofarBusy = true;
          voiceCalls.push(
            (async () => {
              try {
                const { line, voiced, call, dropped } = await voice.sofar({
                  question: questionText,
                  facts: [...runFacts],
                  sources: sourcesSoFar,
                  signal: runAbortSignal,
                });
                if (call) voiceStep("voice.sofar", call);
                fastify.log.info(
                  { runId, round: latestRound, hostAnswered: !!call, voiced },
                  "moe: so-far line"
                );
                logDrop(dropped);
                // The voice's line when code found it true to the facts, else code's own count; never the same line
                // twice in a row.
                const repeat = !!line && plainText(line) === plainText(lastSofar);
                if (repeat)
                  fastify.log.info({ runId, line }, "moe: so-far line repeated, not sent");
                // A repeat the voice wrote is not a drop: nothing new was there to say.
                if (!repeat && voiceOn())
                  tallyVoice(
                    voiceTally,
                    "sofar",
                    voiced && !!line && !answerStarted && !runAbortSignal.aborted
                  );
                if (line && !repeat && !answerStarted && !runAbortSignal.aborted) {
                  lastSofar = line;
                  voiceLines.push(line);
                  if (rec.enabled)
                    rec.done("note", "so far", { output: { line, round: latestRound } });
                  emitStep({
                    kind: "note",
                    stepId: `so${++sofarCount}`,
                    label: line,
                    round: latestRound,
                    fact: false,
                  });
                }
              } catch (err) {
                if (voiceOn()) tallyVoice(voiceTally, "sofar", false);
                fastify.log.warn({ err, runId }, "moe: the so-far line failed");
                // Code's own count stands in for a line that could not be written.
                if (!answerStarted && !runAbortSignal.aborted) {
                  const plain = plainSofar({
                    searches: runFacts.filter((f) => f.startsWith("search:")).length,
                    reads: runFacts.filter((f) => f.startsWith("read:")).length,
                  });
                  if (plain && plain !== lastSofar) {
                    lastSofar = plain;
                    emitStep({
                      kind: "note",
                      stepId: `so${++sofarCount}`,
                      label: plain,
                      round: latestRound,
                      fact: false,
                    });
                  }
                }
              } finally {
                sofarBusy = false;
              }
            })()
          );
        };
        let sofarTimer: ReturnType<typeof setInterval> | undefined;
        const stopSofar = () => {
          if (sofarTimer) clearInterval(sofarTimer);
          sofarTimer = undefined;
        };

        let totalInputTokens = 0;
        let totalOutputTokens = 0;
        let stopReason: string | null = null;
        // The research turn's paid steps, filled as they happen. Metered once: when the turn ends, or from what it
        // recorded so far when it is stopped or fails part-way, so that spend is on the record too.
        const turnTrace: TurnStep[] = [];
        let turnMetered = false;
        const meterTurn = (steps: TurnStep[]) => {
          if (turnMetered) return;
          turnMetered = true;
          for (const step of meteredSteps(steps)) {
            totalInputTokens += Number(step.units.inputTokens ?? 0);
            totalOutputTokens += Number(step.units.outputTokens ?? 0);
            pendingMeteredWrites.push(
              recordMetered({
                provider: step.provider,
                model: step.model,
                tool:
                  step.provider === "exa"
                    ? "research"
                    : step.operation === "image.generate"
                      ? IMAGE_TOOL
                      : null,
                operation: step.operation,
                providerCostUsd: step.providerCostUsd,
                units: step.units,
              })
            );
          }
        };

        /**
         * The paying account's balance in dollars now, net of what the ledger carries (balance-usd.ts), when it is the
         * one the page's balance chip shows: the caller's own. Null for a workspace's funding (a member on the pay switch
         * still sees their own balance) and on any failed read: the page then reads the balance itself.
         */
        const ownBalanceUsd = async (): Promise<number | null> => {
          const account = payer.account;
          if (payer.kind !== "own" || !account) return null;
          try {
            const read = await payer.run((tx) =>
              readBalanceUsd(tx, account.accountId, billingPolicy.creditValueUsd)
            );
            return read?.balanceUsd ?? null;
          } catch {
            return null;
          }
        };
        /**
         * A charge of this turn settled: the page's balance moves with it, in this frame (walk 11 Nov: the chip lagged a
         * whole answer while its re-read waited 14 to 19 s behind a starting server). The page still reads the balance
         * after, so a missing amount only means the read decides.
         */
        const sendSpendSettled = async (settled: {
          creditsCharged: number;
          balanceAfter: number | null;
        }): Promise<void> => {
          // Founder alerts: the turn took the balance to zero (the alert checks it is a user who never paid).
          if (settled.balanceAfter !== null && settled.balanceAfter <= 0 && payer.kind === "own")
            alertFounder("balance_used", { userId });
          send({
            type: SPEND_SETTLED_EVENT,
            runId,
            spentCredits: settled.creditsCharged,
            balanceAfter: settled.balanceAfter,
            balanceUsd: await ownBalanceUsd(),
          } satisfies SpendSettledSseEvent as unknown as Record<string, unknown>);
        };

        let briefing: Awaited<ReturnType<typeof gatherTurnBriefing>> = null;
        let ackDone: Promise<void> = Promise.resolve();
        try {
          if (startResult.isContinuation)
            sources.seed(
              await getMaxSourceOrdinal(fastify.db, {
                userId,
                orgId,
                workspaceId: request.params.workspaceId,
                sessionId: runId,
              })
            );
          // No placeholder line before the ack: the strip's clock shows the turn is live (M-4, CEO 22 Oct).
          sofarTimer = setInterval(sofarTick, sofarEvery);
          sofarTimer.unref?.();
          // Walk 5 Nov, Check A: the file open in the editor is saved first, so everything this turn reads of it (the read
          // tool, the scoped document, the change card) is the deck as the analyst sees it, a slide they added included.
          if (workspace?.docPanelOpen && activeDocumentId)
            await flushOpenFile(request.params.workspaceId, activeDocumentId).catch(
              (err: unknown) => {
                fastify.log.warn(
                  { err, runId },
                  "moe: the open file's unsaved edits were not saved"
                );
                return "none" as const;
              }
            );
          situationB = situationBuilder({
            workspaceId: request.params.workspaceId,
            facts: turnFacts,
            selection: { canvasBlocks: selectedBlockIds, passages: turnQuotes.length },
            ask: prompt,
            readCanvas: () => readCanvasBlocks(fastify.db, canvasWho, request.params.workspaceId),
            readBriefing: (canvas) => gatherTurnBriefing(canvas),
          });
          const situationReady = situationB;
          const briefingReady = situationReady.briefing();
          // The earlier messages, the files (and canvas block), the earlier sources and the briefing load side by side,
          // and the sizing step starts as soon as its inputs are in (LEAD-CONTRACT.md §8.5): the earlier questions, and
          // the files' names only when the turn has files.
          const priorReady = (
            startResult.isContinuation
              ? loadRunMessages(fastify.db, persistCtx, runId)
              : Promise.resolve([])
          ).then((prior) => {
            // A retry in place also reads its failed attempt (the question and its done line, after it), when that attempt
            // acted: its history says what it did, so it is not done again.
            const endedLineId = carriedEntries.length ? retried?.endedLineId : undefined;
            const before = prior.filter(
              (m) =>
                m.sequenceNum < userMessage.sequenceNum ||
                (endedLineId !== undefined &&
                  (m.sequenceNum === userMessage.sequenceNum || m.id === endedLineId))
            );
            // Each passage the analyst replied to names the answer it came from.
            if (turnQuotes.length)
              questionText = questionWithQuotes(typed, turnQuotes, answerLabels(before));
            return before;
          });
          // The ack waits for the earlier messages only when it must name the answers the analyst quoted.
          ackDone = Promise.all([
            briefingReady,
            turnQuotes.length ? priorReady.catch(() => []) : null,
          ]).then(([b]) => sendAck(b?.summary ?? ""));
          // The planner's earlier questions: before this one only (a retry in place keeps its own question out).
          const historyReady = priorReady.then((prior) =>
            historyFromMessages(prior.filter((m) => m.sequenceNum < userMessage.sequenceNum))
          );
          const filesReady = loadTurnFiles();
          const blockImagesReady = loadBlockImages().catch((err: unknown) => {
            fastify.log.warn({ err, runId }, "moe: could not read the selected image blocks");
            return [];
          });
          // The sources the earlier answers cite come first, so the history can keep its citations.
          const earlierReady = startResult.isContinuation
            ? priorReady.then((prior) => loadEarlierSources(citedSourceIds(prior)))
            : Promise.resolve([]);
          const hasFiles = fileIds.length > 0 || selectedBlockIds.length > 0;
          // How deep to go is sized from the question itself, so a one-fact question does not pay for a deep run and a
          // market sizing is not cut short. A sizing step that fails falls back to standard depth.
          const planReady = Promise.all([historyReady, hasFiles ? filesReady : null]).then(
            async ([history, files]) => {
              const planStep = rec.step(
                "plan",
                "plan",
                rec.enabled ? { ask: prompt.slice(0, 300) } : undefined
              );
              const plan = await planTurn({
                question: questionText,
                priorQuestions: history.filter((m) => m.role === "user").map((m) => m.text),
                contextName:
                  [
                    ...(files ?? []).map((f) => f.name),
                    ...(attachments?.length ? [`${attachments.length} attached image(s)`] : []),
                  ].join(", ") || undefined,
                signal: runAbortSignal,
                tier,
                trace: turnTrace,
                turnRecord: rec,
              }).catch((err: unknown) => {
                planStep.fail(err);
                throw err;
              });
              if (rec.enabled)
                planStep.end({
                  depth: plan.depth,
                  why: plan.why,
                  angles: plan.angles,
                  tier,
                  // Serious tier: what the planner asked for against what code allowed (the tier's budget for the depth).
                  ...(plan.budget
                    ? {
                        asked: plan.asked,
                        allowed: plan.budget,
                        tierBudget: budgetFor(tier, plan.depth),
                      }
                    : {}),
                });
              return plan;
            }
          );
          const [prior, files, earlier, plan, blockImages] = await Promise.all([
            priorReady,
            filesReady,
            earlierReady,
            planReady,
            blockImagesReady,
          ]);
          // The strip's time (F1 rule): once the turn is sized, the usual time of the analyst's recent turns of this
          // depth. None with too few to go on: the strip then shows no time at all. Never holds the turn up.
          void turnTimes(userId, plan.depth, () =>
            withRLS(fastify.db, { userId, orgId }, (tx) => recentTurnTimes(tx, userId, plan.depth))
          )
            .then((times) => {
              const estimate = turnEstimate(times, Date.now() - runStartedAt, new Date());
              if (estimate && !answerStarted && !runAbortSignal.aborted)
                send({
                  type: MOE_RUN_ESTIMATE_EVENT,
                  runId,
                  ...estimate,
                } satisfies RunEstimate & { type: string; runId: string });
            })
            .catch((err: unknown) =>
              fastify.log.warn({ err, runId }, "moe: the turn estimate failed")
            );
          // Each earlier answer with its citations, as the ids this turn gives its earlier sources.
          // Each earlier turn says what it did (H2), and an answer reads as Moe wrote it, not as the voice re-flowed it.
          const history = earlierHistory(prior, earlierSourceIds(earlier));
          for (const e of earlier) sources.remember(e.source);
          const earlierByUrl = new Map(earlier.map((e) => [e.source.url, e.source]));
          briefing = await briefingReady;

          let round = 0;
          let putCount = 0;
          /** The record's row for the research round now running: its activities point at it (parent_seq). */
          let roundSeq: number | null = null;
          const traceActivity = (a: Activity): void => {
            const kind =
              a.kind === "search" || a.kind === "read" || a.kind === "calc" || a.kind === "check"
                ? a.kind
                : "note";
            const ms = a.trace?.ms ?? 0;
            const input = a.trace?.input ?? (a.detail ? { detail: a.detail } : undefined);
            rec.done(kind, a.text, {
              parentSeq: roundSeq,
              startedAt: Date.parse(a.at) - ms,
              ms,
              // content/quickwins: the line's stable id rides in the input, so the bench maps the row by it.
              input: a.line ? withLineId(input, a.line) : input,
              output:
                a.trace?.output ??
                (a.count !== undefined
                  ? { count: a.count }
                  : a.ids?.length
                    ? { ids: a.ids }
                    : undefined),
            });
          };
          const filedThisTurn: Filing[] = [];
          /** An earlier answer of the chat went into the simpledoc this turn (put_in_report "previous" or "2 back"). */
          let earlierAnswerFiled = false;
          /** The check that decided each put_in_report call, as put-in-report.ts tells it, by the call's own args. */
          const putDecisions = new WeakMap<object, TraceDecision>();
          /** The record's `report` rows: the put_in_report call, and the filing of "this" answer after it is saved. */
          const tracePut = (turn: PutInReportTurn): PutInReportTurn => {
            if (!rec.enabled) return turn;
            return {
              thisAsked: () => turn.thisAsked(),
              release: (held) => turn.release(held),
              tool: async (args, ev) => {
                const before = filedThisTurn.length;
                const h = rec.step("report", "put_in_report", {
                  answer: args.answer ?? null,
                  part: args.part ?? null,
                  title: args.title ?? null,
                  content: typeof args.content === "string" ? args.content.slice(0, 300) : null,
                  toolArgs: clipValue(args),
                });
                try {
                  const res = await turn.tool(args, ev);
                  // The check that decided, as put-in-report.ts told it (the record's, never the model's).
                  const decision = putDecisions.get(args);
                  h.end({
                    filed: filedThisTurn.length - before,
                    line: res.text.slice(0, 300),
                    step: res.step ?? null,
                    toolResult: res.text,
                    ...(decision ? { decision } : {}),
                  });
                  // The figure check of each part written: what it found, the records that backed the figures, and
                  // the ratio words its figures do not bear out (a doubt, logged and never shown).
                  for (const c of res.checks ?? []) {
                    rec.done("check", "figure check", {
                      parentSeq: h.seq,
                      output: {
                        part: c.part,
                        flagged: c.flagged,
                        restored: c.restored,
                        noSource: c.noSource,
                        backedBy: c.backedBy,
                      },
                    });
                    for (const r of c.ratio)
                      rec.done("check", "doubt", {
                        parentSeq: h.seq,
                        output: { kind: "ratio_word", claim: r.claim, why: r.why },
                      });
                  }
                  return res;
                } catch (err) {
                  h.fail(err);
                  throw err;
                }
              },
              // The answer's calculations go through with it (staging 12 Nov: with the record on, this wrapper dropped
              // them, and a "this" filing read none of the turn's calculations).
              finish: async (answer, calcs) => {
                const before = filedThisTurn.length;
                const startedAt = Date.now();
                await turn.finish(answer, calcs);
                const filed = filedThisTurn.length - before;
                if (filed > 0)
                  rec.done("report", "filed this answer", {
                    startedAt,
                    ms: Date.now() - startedAt,
                    output: { filed },
                  });
              },
            };
          };
          // What the analyst has said in this chat, and Moe's last message (a short yes answers it): the checks that keep
          // put_in_report and make_file to the analyst's ask read them (moe-next/asks.ts).
          // The analyst's own words only: a passage they replied to is Moe's, never their ask (analystTextOf).
          const priorAsks = prior.flatMap((m) =>
            m.role === "user" && analystTextOf(m.segments) ? [analystTextOf(m.segments)] : []
          );
          const saidEach = [...priorAsks, prompt];
          const said = saidEach.join("\n");
          const lastMoe = history.filter((h) => h.role === "assistant").at(-1)?.text;
          // put_in_report does what the Add to report button does; its line shows under the answer it filed. Code checks
          // the analyst's message asks for it; every filing is logged with the analyst's message.
          const newPutTurn = () =>
            tracePut(
              putInReportTurn(fastify, filer, request, {
                threadId: runId,
                questionSeq: userMessage.sequenceNum,
                roundId,
                message: prompt,
                before: lastMoe,
                openDocumentId: workspace?.docPanelOpen ? (activeDocumentId ?? null) : null,
                // R10: a canvas block Moe placed hides the doc panel; "the simpledoc" is still the one that was open.
                hiddenDocumentId: hiddenOpenDoc,
                emit: (out) => {
                  filedThisTurn.push(out.filing);
                  if (!out.current && out.filing.entries.length) earlierAnswerFiled = true;
                  send({
                    type: "tool_call:completed",
                    runId,
                    tool_use_id: `put-in-report-${roundId}-${++putCount}`,
                    name: "put_in_report",
                    output: out,
                  });
                },
                step: (text) => emitStep({ kind: "file", label: text, round, line: "report.step" }),
                guard: turnGuard,
                ...(rec.enabled ? { decided: (args, d) => putDecisions.set(args, d) } : {}),
                // One ask, one filing across the turn's rounds: a turn that put an earlier answer in never files its own.
                filedEarlierAnswer: () => earlierAnswerFiled,
              })
            );
          const putTurn = newPutTurn();
          // edit_simpledoc changes what the simpledoc holds, live; its line shows under this turn's answer with Undo.
          const editTurn = editSimpledocTurn(fastify, filer, request, {
            threadId: runId,
            roundId,
            message: prompt,
            openDocumentId: workspace?.docPanelOpen ? (activeDocumentId ?? null) : null,
            // "Ask Moe" on text in a simpledoc, or the words selected in the open simpledoc when the message was sent:
            // the quote's place names its blocks.
            selection: simpledocSelection(turnQuotes),
            guard: turnGuard,
            emit: (out) => {
              filedThisTurn.push(out.filing);
              send({
                type: "tool_call:completed",
                runId,
                tool_use_id: `edit-simpledoc-${roundId}-${++putCount}`,
                name: "edit_simpledoc",
                output: out,
              });
            },
          });
          // The analyst's selection reaches Moe in the question, its blocks with their codes.
          const selectionNote = await editTurn.selectionText();
          if (selectionNote) questionText = [questionText, selectionNote].join("\n\n");
          // make_file shows an offer under the answer and runs nothing; the analyst starts the file.
          const makeFile = async (
            given: unknown,
            _written?: readonly string[],
            ev?: EvidenceStore
          ) => {
            const asked = (given ?? {}) as Record<string, unknown>;
            // The record's row opens first: the arguments as Moe sent them,
            // the exact text handed back and the decision.
            const fileStep = rec.step(
              "file",
              "make_file",
              rec.enabled
                ? {
                    format: asked.format ?? null,
                    slides: asked.slides ?? null,
                    edit: !!asked.edit,
                    toolArgs: clipValue(asked),
                  }
                : undefined
            );
            // Whether to offer is Moe's (the character's reasons, C12 first); code reads no word pattern (C4b). An
            // identical card is not made twice (lib/file-jobs.ts placeOffer).
            const decision: TraceDecision = {
              guard: "make_file",
              verdict: "pass",
              matched: null,
              why: "no word-pattern gate: whether to offer is Moe's; an identical card is never made twice",
            };
            // The slide count and the reader go on as Moe gave them (the analyst's number, else the agreed storyline's).
            // A figure the turn's sources hold goes on with its source; an assumption the analyst did not give, marked
            // as Moe's.
            // A source read on an earlier turn has only a few passages in this turn's store: its stored text is read, so
            // a figure Moe read then (figures first, the offer a turn later) is still found with its page.
            const passesFigures =
              typeof asked.assumptions === "string" || typeof asked.figures === "string";
            const stored = passesFigures
              ? await withRLS(fastify.db, { userId, orgId }, (tx) =>
                  tx
                    .select({
                      title: moeSources.title,
                      url: moeSources.url,
                      text: moeSources.bodyText,
                      sourceId: moeSources.sourceId,
                    })
                    .from(moeSources)
                    .where(eq(moeSources.sessionId, runId))
                ).catch((err: unknown) => {
                  fastify.log.warn(
                    { err, runId },
                    "moe: make_file could not read the chat's sources"
                  );
                  return [];
                })
              : [];
            // A file Moe made earlier is never a source: a figure only it holds goes on as Moe's, carried over (walk
            // 18 Nov: an earlier workbook's price came back "sourced").
            const made = passesFigures
              ? await moeMadeDocuments(fastify.db, { userId, orgId }, request.params.workspaceId, [
                  ...stored.map((s) => s.url),
                  ...(ev?.sources ?? []).map((s) => s.url),
                ]).catch(() => new Set<string>())
              : new Set<string>();
            // A figure an earlier answer cited, its source holding it, goes on as a source figure (walk 18 Nov).
            const theirs = offerArgs(
              asked,
              said,
              ev,
              stored,
              passesFigures ? citedSentences(prior) : [],
              (url) => isMoeMade(made, url)
            );
            const raw = theirs.args;
            const args = raw;
            let res: Awaited<ReturnType<ReturnType<typeof makeFileTool>>>;
            try {
              res = await makeFileTool({
                offer: async (format, request, hints) => {
                  const placed = await makeFileOffer(
                    fastify,
                    persistCtx,
                    runId,
                    format,
                    request,
                    hints,
                    workspace?.docPanelOpen ? (activeDocumentId ?? null) : null,
                    // Until the turn stores its answer, a deck may name it by its number-to-be (write, then offer).
                    assistantTurnRow === null,
                    // The files this turn read, attached or with the read tool: a deck row may name them (read, then offer).
                    [
                      ...files.flatMap((f) =>
                        f.documentId && f.reading.ok && f.reading.passages.length
                          ? [f.documentId]
                          : []
                      ),
                      ...readOkThisTurn,
                    ],
                    // The documents attached to this message: an attached simpledoc is the one a DOCX is made from.
                    fileIds,
                    // The analyst's own words: "use my template" offers a new deck in their template's look.
                    prompt
                  );
                  // A new deck card, recorded as soon as placeOffer returns it, so a throw after this point leaves the
                  // retry its card (walk 5 Dec, N-B1). A throw inside placeOffer is the recorded limit.
                  if ("offerId" in placed && placed.format === "pptx" && !placed.same)
                    deckCardsMade.set(placed.offerId, {
                      titles: (placed.outline ?? []).map((r) => r.title.trim()),
                      flagged: (placed.outline ?? []).flatMap((r, i) => (r.flag ? [i + 2] : [])),
                    });
                  return placed;
                },
                // The card a call that threw had already stored, given back to the call that asked again: this turn's
                // card, shown and worded as one, never as a pointer to the card above (walk 5 Dec, N-B1).
                takeBack: (offerId) =>
                  deckCardsMade.has(offerId) &&
                  !offeredFiles.some((s) => s.type === "file_offer" && s.offerId === offerId),
              })(args);
            } catch (err) {
              fileStep.fail(err);
              // Walk 5 Dec (N-B1): a make_file that threw was in no log (Moe heard it; nothing at warn).
              fastify.log.warn(
                { err, runId, format: asked.format ?? null, askWrite },
                "make_file.failed"
              );
              noCardWhy.push(String((err as Error)?.message ?? err).slice(0, 300));
              throw err;
            }
            // No card and no pointer to an open one: refused (no outline, a name the chat does not have, no report…). Moe
            // hears why in the result and may put it right in the same turn: logged here at info, and at warn when the
            // turn ends with no card (walk 5 Dec, N-B1).
            if (!res.segment && !res.pointer) {
              noCardWhy.push(res.text.slice(0, 300));
              fastify.log.info(
                { runId, format: asked.format ?? null, askWrite, reason: res.text.slice(0, 300) },
                "make_file.refused"
              );
            }
            if (theirs.moes.length)
              res = {
                ...res,
                text: `${res.text} ${assumptionsNote(theirs.moes)}`,
              };
            if (rec.enabled)
              fileStep.end({
                offered: !!res.segment,
                offerId: (res.segment as { offerId?: string } | null | undefined)?.offerId ?? null,
                line: res.text.slice(0, 300),
                sentArgs: clipValue(args),
                toolResult: res.text,
                decision,
              });
            if (res.segment) {
              await keepCard(res.segment);
              send({
                type: "tool_call:completed",
                runId,
                tool_use_id: `make-file-${roundId}-${++cardFrames}`,
                name: "make_file",
                output: { offerId: res.segment.offerId },
              });
            }
            // The same card as the chat's open one: this answer points to it, once, unless this answer holds it already
            // (a correction round asking again). Its own segment and frame name, never make_file's `offerId`: a pointer
            // is no second copy, so Roll back on this answer never declines the card (rewind-run.ts fileRefsOf).
            const pointer = res.pointer;
            if (
              pointer &&
              !offeredFiles.some((s) => s.type === "file_offer" && s.offerId === pointer.offerId) &&
              !offerPointers.some((s) => s.offerId === pointer.offerId)
            ) {
              offerPointers.push(pointer);
              send({
                type: "tool_call:completed",
                runId,
                tool_use_id: `offer-pointer-${roundId}-${offerPointers.length}`,
                name: OFFER_POINTER_FRAME,
                output: { openOfferId: pointer.offerId },
              });
            }
            return res;
          };
          // Any workspace file, on any turn, through the read tool (its document:// address from the briefing).
          const readThisTurn = new Set<string>();
          // The ones whose text came back: stored as the chat's sources when the turn ends (a deck row may name one now).
          const readOkThisTurn = new Set<string>();
          const readDocument = workspaceReader(
            {
              files: dbFileSource(fastify.db, { userId, orgId }, request.params.workspaceId),
              list: () =>
                withRLS(fastify.db, { userId, orgId }, (tx) =>
                  tx
                    .select({
                      id: documents.id,
                      title: documents.title,
                      updatedAt: documents.updatedAt,
                    })
                    .from(documents)
                    .where(
                      and(
                        eq(documents.workspaceId, request.params.workspaceId),
                        isNull(documents.deletedAt)
                      )
                    )
                ),
            },
            request.params.workspaceId,
            (err, documentId) =>
              fastify.log.warn({ err, runId, documentId }, "moe: could not read a workspace file"),
            (documentId, read) => {
              readThisTurn.add(documentId);
              if (read) readOkThisTurn.add(documentId);
            }
          );
          // f-sr6: the workspace's saved sources, read from the copy kept (by saved:// address or by the page's address).
          const readSaved = savedSourceReader(
            fastify.db,
            { userId, orgId },
            request.params.workspaceId,
            (err) => fastify.log.warn({ err, runId }, "moe: could not read a saved source")
          );
          // C2: a card or a file job of this chat, by the offer:// or job:// address the briefing gives it.
          const readArtefact = artefactReader(
            dbArtefact(
              fastify.db,
              { userId, orgId },
              { workspaceId: request.params.workspaceId, threadId: runId }
            ),
            (err, ref) => fastify.log.warn({ err, runId, ref }, "moe: could not read a card or job")
          );
          // A file of this workspace by its document:// address, id or exact name (edit_file and rename_file).
          const findWorkspaceFile = async (ref: string) => {
            const raw = ref.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, "");
            const id = raw.toLowerCase().startsWith(documentUrl(""))
              ? (raw.slice(documentUrl("").length).split(/[/?#\s]/)[0] ?? "")
              : raw;
            const byId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
            const rows = await withRLS(fastify.db, { userId, orgId }, (tx) =>
              tx
                .select({ id: documents.id, title: documents.title, format: documents.format })
                .from(documents)
                .where(
                  and(
                    eq(documents.workspaceId, request.params.workspaceId),
                    isNull(documents.deletedAt),
                    byId
                      ? eq(documents.id, id)
                      : sql`lower(trim(${documents.title})) = ${raw.toLowerCase()}`
                  )
                )
                .limit(1)
            );
            const row = rows[0];
            return row ? { documentId: row.id, name: row.title, format: row.format } : null;
          };
          // 3.5.11 rename_file: a file renamed now, in the analyst's words, as the files list renames it; the page hears
          // the name as saved (this call's frame), so the list and the tab show it at once.
          let renameCount = 0;
          const renameFile = renameFileTool({
            find: findWorkspaceFile,
            rename: (documentId, name) =>
              renameInWorkspace(
                fastify,
                { userId, orgId },
                { workspaceId: request.params.workspaceId, documentId, title: name },
                fastify.log
              ),
            renamed: (r) =>
              send({
                type: "tool_call:completed",
                runId,
                tool_use_id: `rename-file-${roundId}-${++renameCount}`,
                name: RENAME_CALL,
                output: r,
              }),
          });
          // edit_file: Moe's paragraph edits of a DOCX go to the page as this call's frame; the page applies them in the
          // editor (opening the file first) and a code line under the answer says what changed. The turn never waits.
          let editCount = 0;
          const editFile = editFileTool({
            find: findWorkspaceFile,
            // Paragraphs the editor marked (a picture, a link, a footnote mark…) in the passages selected this turn.
            rich: turnQuotes.flatMap((q) =>
              q.place
                ? q.place.paragraphs.flatMap((p) =>
                    p.rich?.length
                      ? [{ documentId: q.place!.documentId, text: p.text, rich: p.rich }]
                      : []
                  )
                : []
            ),
            // A stopped turn sends nothing and keeps no copy: the turn's one guard (H4; the tool round asks it first, so
            // this is its second look). The owner check runs again in appendEditSent; a copy created for an edit that
            // check then refuses is removed.
            canSend: () =>
              turnGuard().then(
                () => true,
                (err: unknown) => {
                  if (isTurnStopped(err)) return false;
                  throw err;
                }
              ),
            // K7 — someone else has the file checked out: nothing is copied or sent.
            lease: (id) => turnLeases.take(id),
            // Only a DOCX the analyst quoted or Moe read this turn. One "(before Moe's edit)" sibling per file.
            allowed: (id) =>
              readThisTurn.has(id) || turnQuotes.some((q) => q.place?.documentId === id),
            keepCopy: (target) =>
              keepCopyBeforeEdit(
                fastify.db,
                { userId, orgId },
                { workspaceId: request.params.workspaceId, documentId: target.documentId }
              ).catch((err: unknown) => {
                fastify.log.warn({ err, runId }, "moe: could not keep a copy before an edit_file");
                return null;
              }),
            dropCopy: (copy) =>
              dropUnsentCopy(
                fastify.db,
                { userId, orgId },
                { workspaceId: request.params.workspaceId, documentId: copy.documentId }
              ).catch((err: unknown) => {
                fastify.log.warn(
                  { err, runId, documentId: copy.documentId },
                  "moe: could not remove a copy kept for an edit that was not sent"
                );
              }),
            send: async (sent, { copyCreated }) => {
              // H4: a Stop since the copy was kept: nothing is sent, and the copy goes.
              const mayAct = await turnGuard().then(
                () => true,
                () => false
              );
              if (!mayAct) return false;
              const toolUseId = `edit-file-${roundId}-${++editCount}`;
              // Saved before the page hears of it: the page reports what the editor did (POST /moe/edit/outcome), and that
              // fills in this call, so a reload shows the line and Moe's next turn knows whether the file changed. Once
              // another turn owns the chat (Stop, then send), nothing is saved and nothing is sent: the file stays as it
              // is, and no row lands under the next question.
              try {
                if (
                  !(await appendEditSent(fastify.db, persistCtx, {
                    runId,
                    toolUseId,
                    sent,
                    roundId,
                    copyCreated,
                  }))
                )
                  return false;
              } catch (err) {
                fastify.log.warn(
                  { err, runId, toolUseId },
                  "moe: could not save an edit_file call"
                );
              }
              send({
                type: "tool_call:completed",
                runId,
                tool_use_id: toolUseId,
                name: "edit_file",
                output: sent,
              });
            },
          });
          // edit_simplesheet (simplesheets phase 1): offered only with setting:sheets.simplesheets on. A change is saved as a
          // version, and its line shows under this turn's answer with Undo, like an edit of the simpledoc.
          const editSimplesheet = simplesheetsOn()
            ? sheetToolFor(fastify, {
                userId,
                orgId,
                workspaceId: request.params.workspaceId,
                runId,
                roundId,
                lease: (id) => turnLeases.take(id),
                guard: turnGuard,
                openDocumentId: workspace?.docPanelOpen ? (activeDocumentId ?? null) : null,
                emit: (filing) => {
                  filedThisTurn.push(filing);
                  send({
                    type: "tool_call:completed",
                    runId,
                    tool_use_id: `edit-simplesheet-${roundId}-${++putCount}`,
                    name: "edit_simplesheet",
                    output: { filing, current: true },
                  });
                },
              })
            : undefined;
          // The canvas tools are offered whenever the workspace has a canvas, which every workspace does (C2): the
          // board Moe reads is the canvas as saved when the turn started (the web saves before it sends).
          const canvasNow = () =>
            readCanvasBlocks(fastify.db, canvasWho, request.params.workspaceId);
          const canvasTools = createCanvasTools(toolContext, {
            board: {
              // The turn's one read (the situation's); a change re-reads the saved canvas to check it first.
              blocks: (await situationReady.canvas()) ?? [],
              reread: canvasNow,
              selected: selectedBlockIds,
              ...(canvasAsk ? { ask: { blockIds: canvasAsk.blockIds, askedBy: userId } } : {}),
              message: prompt,
              lastAnswer: [...history].reverse().find((m) => m.role === "assistant")?.text ?? "",
              connected: pageListening,
              // K8: a colleague's name for the author mark on their shared blocks (the room's).
              authorName: (id) => briefing?.input.room?.names[id],
            },
            ...(pageReports === true ? { confirm: pageWords } : {}),
            guard: turnGuard,
          });
          const canvas = canvasTools.place;
          // Moe draws pictures while drawing is switched on (setting:image.enabled): into the chat always, onto the
          // canvas while it is open or the question names it. The bench's eval arms (and MOE_IMAGE_STUB=1) draw a free placeholder; the
          // bench's other turns draw at low quality. The balance is held as the gate above holds it: enforced billing
          // only, against the balance read at the start of the turn plus what this turn has spent so far.
          const image =
            imageEnabled() === 1
              ? createImageDrawer(toolContext, {
                  // A picture goes onto the canvas only while it is open, or when the question names it.
                  canvas: drawsOntoCanvas(workspace, prompt),
                  drawnToday: () => imagesDrawnToday(fastify.db, { userId, orgId }),
                  canAfford: (usd) => {
                    if (
                      unmetered ||
                      billingPolicy.enforcementMode !== "enforce" ||
                      startingCreditBalance === null
                    )
                      return true;
                    const spent = turnTrace.reduce((n, st) => n + st.usd, 0);
                    const billed = (spent + usd) * (1 + billingPolicy.marginPct / 100);
                    return billed <= startingCreditBalance * billingPolicy.creditValueUsd;
                  },
                  stub:
                    process.env.MOE_IMAGE_STUB === "1" || (bench === true && (await inEvalArm())),
                  lowOnly: bench === true,
                  guard: turnGuard,
                  onDrawn: (seg) => {
                    drawnImages.push(seg);
                    send({
                      type: "tool_call:completed",
                      runId,
                      tool_use_id: `generate-image-${roundId}-${drawnImages.length}`,
                      name: IMAGE_TOOL,
                      output: seg,
                    });
                  },
                })
              : undefined;
          // What this report has cost before this turn (earlier turns and its files): near $4 the research stops and the
          // answer says the report is at its budget. A failed read counts as nothing.
          const reportSpent = await reportSpentUsd(fastify, { userId, orgId }, runId).catch(
            (err) => {
              fastify.log.warn({ err, runId }, "moe: could not read what the report has cost");
              return 0;
            }
          );
          // The tier and model the research runs on. The $$ models are OpenAI's: when OpenAI does not answer, the turn
          // runs again on the $ models (decision 3, 19 Oct), with one plain line, and so does its correction round.
          let researchTier: Tier = tier;
          let researchModel: ModelKey = harnessModel;
          // The record every run of the turn reads its tools and the canvas from (H3). Drawing switched off and a closed
          // canvas are named in MOE_REACH's {{absent}} with their reason.
          let situation: MoeSituation = await situationReady.build(
            { agent: MOE.id, tier: researchTier, model: researchModel, depth: plan.depth },
            {
              tools: MOE.tools,
              has: (t) =>
                (t !== IMAGE_TOOL || !!image) && (t !== "edit_simplesheet" || !!editSimplesheet),
              imageOn: imageEnabled() === 1,
              ...(canvasTools.board ? { board: canvasTools.board } : {}),
              ledger: turnLedger,
            }
          );
          // H6: the situation and the texts as the research reads them, copied now (the record goes on changing).
          if (boxOn) {
            try {
              boxKnew = knewOf({
                situation,
                history,
                reachTemplate: moeReach(),
                briefing: briefing?.text,
              });
            } catch (err) {
              fastify.log.warn({ err, runId }, "moe.turn_box.snapshot_failed");
            }
          }
          /** A step of the turn: on the strip, the run's summary and the record (the first run, a fallback, the correction). */
          const onTurnActivity = (a: Activity) => {
            // A doubt is for the turn record alone: not a step the analyst sees, not a fact the voice phrases.
            if (a.quiet) {
              if (rec.enabled) traceActivity(a);
              return;
            }
            latency.firstActivityMs ??= Date.now() - runStartedAt;
            if (rec.enabled) traceActivity(a);
            runFacts.push(sofarFact(a));
            if (a.sources !== undefined) sourcesSoFar = a.sources;
            // The check's done line takes its first line's id: the web replaces a repeated id's text (state.ts).
            if (a.kind === "check") checkStepId ??= `a${++stepSeq}`;
            // So does the canvas receipt: one line, rewritten as each block lands (C6).
            if (a.kind === "canvas") canvasStepId ??= `a${++stepSeq}`;
            const sharedId =
              a.kind === "check" ? checkStepId : a.kind === "canvas" ? canvasStepId : undefined;
            emitStep({
              kind: a.kind,
              label: a.text,
              round,
              count: a.count,
              sources: a.sources,
              ...(sharedId ? { stepId: sharedId } : {}),
              ...(a.detail ? { detail: a.detail } : {}),
              ...(a.line ? { line: a.line } : {}),
            });
          };
          /** The answer as written, with its claims and the evidence they cite. */
          type Written = { answer: string; claims: Claim[]; evidence: EvidenceStore };
          type Reflowed = Awaited<ReturnType<typeof voice.answer>> | null;
          /**
           * The answer's segments: text with a chip after each cited claim; re-flowed for reading when code found its
           * layout broken (voice.ts sameFacts: the layout alone changed), with Moe's own markdown kept beside it. The
           * same words and chips before the check returns as after: a chip's label (the checker's verdict) is the only
           * part the check sets, and the chat gets it in its own frame (CITATIONS_LABELED_EVENT).
           */
          const answerSegments = (
            written: Written,
            minted: ReturnType<typeof mintEvidenceSources>,
            reflowed: Reflowed
          ): {
            segments: MessageSegment[];
            labels: MoeCitationLabelEntry[];
            original?: AnswerOriginal;
          } => {
            const citeId = `cite-${roundId}`;
            const own = answerToSegments(
              written.answer,
              written.claims,
              minted.idMap,
              citeId,
              minted.pages,
              passageTextFrom(written.evidence)
            );
            if (!reflowed?.text) return own;
            return {
              segments: carryCites(
                own.segments,
                answerToSegments(
                  reflowed.text,
                  written.claims,
                  minted.idMap,
                  `${citeId}-r`,
                  minted.pages,
                  passageTextFrom(written.evidence)
                ).segments
              ),
              labels: own.labels,
              original: { text: written.answer, segments: own.segments },
            };
          };
          /**
           * The answer on screen, once: its sources, then its text with its chips, as soon as it is written (run.ts
           * onAnswer: while the citation check runs) or, for an answer that gets no check, after the turn. Before 26 Nov
           * the answer waited on the whole turn, the check included (~10 s on average, up to 60 s). The check's labels
           * follow when it returns (below); what is saved is the same as before.
           */
          let shown: Promise<{
            written: Written;
            minted: ReturnType<typeof mintEvidenceSources>;
            ledgersSaved: ReturnType<typeof persistLedgers>;
            reflowed: Reflowed;
          }> | null = null;
          const showAnswer = (written: Written) =>
            (shown ??= (async () => {
              answerStarted = true;
              stopSofar();
              // The answer's re-flow starts now; it is applied before any of the answer shows.
              const reflowing = voice.answer({ markdown: written.answer, signal: runAbortSignal });
              await Promise.all([ackDone, ...voiceCalls]);
              // Sources: every page Moe read becomes a session source; the panel updates live.
              // A page read in an earlier turn keeps its id; only this turn's new pages are minted, and a page read
              // again is saved over the earlier one when it is fuller.
              await written.evidence.settled();
              const minted = mintEvidenceSources(
                written.evidence,
                (raw) => earlierByUrl.get(raw.url) ?? sources.add(raw)
              );
              await persistSources(minted.minted, minted.bodies, minted.readStatus);
              const ledgersSaved = persistLedgers(minted, written.evidence, earlierByUrl);
              // Awaited where the turn is saved; never left to reject unread meanwhile.
              ledgersSaved.catch(() => undefined);
              if (minted.minted.length > 0) {
                send({
                  type: "tool_call:completed",
                  runId,
                  tool_use_id: `research-${roundId}`,
                  name: "web_search",
                  output: { sources: minted.minted },
                });
              }
              // The answer shows once, as Moe wrote it (re-flowed when code finds its layout broken), and never changes
              // after (Joshua, 12 Nov). No model judges it done or not done once it is written: its citations and
              // figures are checked by code (run.ts).
              const reflowed = await reflowing.catch((err: unknown) => {
                fastify.log.warn(
                  { err, runId },
                  "moe: the answer's re-flow failed; the answer stands"
                );
                return null;
              });
              if (reflowed?.call) voiceStep("voice.answer", reflowed.call);
              if (reflowed) {
                fastify.log.info(
                  {
                    runId,
                    needed: needsReflow(written.answer),
                    hostAnswered: !!reflowed.call,
                    kept: !!reflowed.text,
                    ...(reflowed.text ? {} : { reason: reflowed.reason }),
                  },
                  "moe: answer re-flow"
                );
                logDrop(reflowed.dropped);
              }
              for (const seg of answerSegments(written, minted, reflowed).segments) {
                if (seg.type === "text") {
                  latency.firstTextMs ??= Date.now() - runStartedAt;
                  send({ type: "text", content: seg.text });
                } else {
                  send({
                    type: "tool_call:completed",
                    runId,
                    tool_use_id: seg.toolUseId,
                    name: "cite",
                    input: {
                      source_ids: seg.sourceIds,
                      claim: seg.claim,
                      ...(seg.page !== undefined ? { page: seg.page } : {}),
                      passages: seg.passages,
                    },
                    output: { cited_source_ids: seg.sourceIds },
                  });
                }
              }
              return { written, minted, ledgersSaved, reflowed };
            })());
          // Code files the answer written with no tools (fileForcedAnswer): the write's note says so, and so does a
          // put_in_report call made in that write (R1a, 5 Dec walk), so the answer never says it couldn't.
          const filesForcedWrite = () =>
            fileForcedAnswer({
              forcedWrite: true,
              filedThisTurn: filedThisTurn.length,
              thisAsked: putTurn.thisAsked(),
              message: prompt,
              before: lastMoe,
            });
          const researchTurn = (useTier: Tier, useModel: ModelKey, pass: LedgerPass) =>
            runTurn({
              // The answer shows as soon as it is written; the check's labels follow (showAnswer).
              onAnswer: async (written) => void (await showAnswer(written)),
              trace: turnTrace,
              turnRecord: rec,
              ledger: turnLedger,
              pass,
              guard: turnGuard,
              // H4: out of time with a full draft written: the draft is the answer, not thrown away.
              deadlineHit: () => deadlineHit,
              // Written with no tools and filed by code once saved (fileForcedAnswer): Moe is told, as put_in_report
              // "this" would tell it, so the answer and the filed line agree.
              // 28 Nov (live walk C4): with a first outline open and its card not offered again, the write (no tools) is
              // told no card came back, so the answer never says it did.
              forcedWriteNote: () =>
                [
                  filesForcedWrite() ? thisResult() : null,
                  firstOutlineLine("no_card"),
                  waitingCardLine("no_card"),
                ]
                  .filter(Boolean)
                  .join("\n\n") || null,
              // R1a (5 Dec walk): a put_in_report call in that write hears the same, not "Not run".
              forcedPutResult: () => (filesForcedWrite() ? thisResult() : null),
              // 28 Nov (live walk C4): the last tool rounds of a turn with that first outline's card still to offer.
              // Walk 5 Dec (N-B1): and of a turn "Ask Moe to write it" started, with the waiting card still to offer.
              roundsLeftNote: () =>
                [firstOutlineLine("rounds_left"), waitingCardLine("rounds_left")]
                  .filter(Boolean)
                  .join(" ") || null,
              agent: { ...MOE, model: useModel, briefing: briefing?.text },
              situation,
              tier: useTier,
              reportSpentUsd: reportSpent,
              ...(plan.budget ? { budget: plan.budget } : {}),
              question: questionText,
              // One cache key per conversation and tier (llm.ts promptCacheKey): the next turn's prefix is cached too.
              cacheKey: promptCacheKey(runId, useTier),
              depth: plan.depth,
              angles: plan.angles,
              // A claim the checker cannot support is labelled on its chip, never rewritten. The rewrite round replaced
              // table rows with sentences and made answers contradict themselves (2026-09-18); the label says the same
              // thing without touching the prose.
              rewrite: false,
              history,
              // The analyst's own words: a rate they gave is theirs, never missing from what Moe cites (cite.ts).
              said: saidEach,
              files,
              // Each image's citable address is unique to this message, so a follow-up turn's "image 1" is a new source.
              // Attached images first, then the selected image blocks' pictures, numbered on.
              images: [...(attachments ?? []), ...blockImages].map((a, i) => ({
                ...a,
                url: `attachment://${runId}/${userMessage.id}/${i + 1}`,
              })),
              earlierSources: earlier.map((e) => ({
                figures: e.figures,
                url: e.source.url,
                title: e.source.title,
                published: e.source.published_at ?? undefined,
                passages: e.passages,
                ...(e.draft ? { draft: e.draft } : {}),
              })),
              signal: runAbortSignal,
              canvas,
              canvasBoard: canvasTools.board,
              makeFile,
              putInReport: putTurn.tool,
              editFile,
              renameFile,
              editSimpledoc: editTurn.tool,
              ...(editSimplesheet ? { editSimplesheet } : {}),
              readDocument,
              readArtefact,
              readSaved,
              image,
              // feat/workflows: published workflows Moe may call as tools (none published: today's tool list). A job's
              // Start card, or a file offer a hand-off makes, rides the answer like make_file's offer.
              workflows: turnWorkflowTools(fastify, request, {
                tier: useTier,
                userId,
                orgId,
                workspaceId: request.params.workspaceId,
                threadId: runId,
                record: rec,
                canvas,
                onSegment: (segment) => {
                  const frame = `${segment.type}-${roundId}-${++cardFrames}`;
                  void keepCard(segment).then(() =>
                    send({
                      type: "tool_call:completed",
                      runId,
                      tool_use_id: frame,
                      name: segment.type === "file_offer" ? "make_file" : "workflow_job",
                      output:
                        segment.type === "file_offer"
                          ? { offerId: segment.offerId }
                          : { jobId: segment.jobId },
                    })
                  );
                },
              }),
              // The round's raw fact line goes out as its calls are issued; the voice's phrasing follows it.
              onRound: (r) => {
                touchRun();
                round = r.n;
                latestRound = r.n;
                latency.firstActivityMs ??= Date.now() - runStartedAt;
                if (rec.enabled)
                  roundSeq = rec.done("note", `round ${r.n}`, {
                    input: { calls: r.calls.map((c) => c.name) },
                    output: { line: r.line, detail: r.detail ?? null, sources: r.sources },
                  });
                emitStep({
                  kind: "round",
                  stepId: `r${r.n}`,
                  label: r.line,
                  round,
                  count: r.calls.length,
                  sources: r.sources,
                  ...(r.detail ? { detail: r.detail } : {}),
                });
                sourcesSoFar = r.sources;
                voiceCalls.push(phraseRound(r));
              },
              onActivity: onTurnActivity,
            });
          let turn: Awaited<ReturnType<typeof runTurn>>;
          try {
            turn = await researchTurn(researchTier, researchModel, "first");
          } catch (err) {
            const fallback = openAiFallback({
              err,
              tier: researchTier,
              model: researchModel,
              aborted: runAbortSignal.aborted,
              // A turn that already acted (placed, drew, filed, offered, changed or sent an edit, or may have, in a call
              // that threw) cannot be run again without doing it twice: the ledger says (H1). Nor can one whose
              // answer is already on screen (showAnswer).
              started: hasActed(turnLedger.entries) || shown !== null,
            });
            if (!fallback) throw err;
            fastify.log.warn(
              { err, runId, from: researchModel },
              "moe: OpenAI did not answer; running on the $ models"
            );
            emitStep({ kind: "note", label: fallbackLine(), round, fact: true });
            researchTier = fallback.tier;
            researchModel = fallback.model;
            // The fallback reads the workspace as it is now, on its own tier and model.
            situation = await situationReady.refresh(
              { tier: researchTier, model: researchModel },
              "fallback"
            );
            briefing = (await situationReady.briefing()) ?? briefing;
            turn = await researchTurn(researchTier, researchModel, "fallback");
          }
          // H4: a turn the deadline stopped after Moe wrote a full draft goes on with that draft as its answer.
          if (runAbortSignal.aborted && !turn.stats.outOfTime) {
            const stopped = new Error("The run was stopped.");
            stopped.name = "AbortError";
            throw stopped;
          }

          if (rec.enabled)
            rec.done("write", "answer", {
              output: {
                text: turn.answer.slice(0, 8192),
                chars: turn.answer.length,
                claims: turn.claims.length,
                rounds: turn.stats.rounds,
                forcedWrite: turn.stats.forcedWrite,
                // The parts a card waits on that Moe wrote beside a tool call, kept in the answer (run.ts).
                ...(turn.stats.keptParts ? { keptParts: turn.stats.keptParts } : {}),
                // The chips Moe wrote under the answer (moe-next/chips.ts), or why its block gave none.
                chips: turn.chips,
                ...(turn.chipsDropped ? { chipsDropped: turn.chipsDropped } : {}),
                // The passages the claims cite, with their pages: the bench's citation_pages reads them.
                cited: citedPlaces(turn.claims, turn.evidence),
              },
            });
          // Shown already when the turn had it written before its check (onAnswer); else now, as before.
          const onScreen = await showAnswer({
            answer: turn.answer,
            claims: turn.claims,
            evidence: turn.evidence,
          });
          // Never expected: the turn returns the answer it handed to onAnswer (run.ts). What showed is what is saved.
          if (onScreen.written.answer !== turn.answer)
            fastify.log.warn(
              { runId },
              "moe: the answer changed after it showed; the shown one is kept"
            );
          const { minted, ledgersSaved } = onScreen;
          if (rec.enabled)
            rec.done("source", "sources", {
              output: {
                n: minted.minted.length,
                urls: minted.minted.slice(0, 20).map((src) => src.url),
              },
            });

          // Asked for in the simpledoc but written with no tools (put-in-report.ts fileForcedAnswer): code asks for it
          // once the answer is stored.
          const forcedFiling = (answerTurn: TurnResult, put: PutInReportTurn) =>
            fileForcedAnswer({
              forcedWrite: answerTurn.stats.forcedWrite,
              filedThisTurn: filedThisTurn.length,
              thisAsked: put.thisAsked(),
              message: prompt,
              before: lastMoe,
            });

          meterTurn(turnTrace);
          if (!unmetered && totalInputTokens + totalOutputTokens > 0) {
            void fastify.costCap.credit(userId, totalInputTokens + totalOutputTokens);
          }

          // The answer as saved: the segments shown, now with each chip's label (the checker's verdict), which the chat
          // gets in its own frame.
          const answerTurn = turn;
          // The sources this turn read.
          const shownSources = new Set(minted.minted.map((src) => src.source_id)).size;
          const { segments, labels, original } = answerSegments(
            onScreen.written,
            minted,
            onScreen.reflowed
          );
          if (labels.length > 0) {
            send({
              type: CITATIONS_LABELED_EVENT,
              runId,
              labels,
            } satisfies CitationsLabeledSseEvent as unknown as Record<string, unknown>);
          }
          await persistAssistantTurn(segments, undefined, original);
          // f-sr6: the web pages the answer cited join the workspace's sources (the Sources panel), with the page Moe
          // read as their copy when it read it whole. Off the answer path; a failure loses only the panel's row.
          void keepCitedPages(
            fastify.db,
            { userId, orgId },
            request.params.workspaceId,
            citedPagesOf(segments, minted),
            (err, url) => fastify.log.warn({ err, runId, url }, "moe: could not keep a cited page")
          ).catch((err: unknown) =>
            fastify.log.warn({ err, runId }, "moe: could not keep the cited pages")
          );
          if (rec.enabled)
            rec.done("note", "persisted", {
              output: {
                assistantMessageId: (assistantTurnRow as { id: string } | null)?.id ?? null,
              },
            });
          // "this" answer goes into the report now, when the analyst asked for it: the answer shown, once.
          const answerRow = assistantTurnRow as { id: string; sequenceNum: number } | null;
          if (answerRow && forcedFiling(answerTurn, putTurn))
            await putTurn
              .tool({ answer: "this", which_simpledoc: forcedInto(prompt, lastMoe) })
              .catch((err: unknown) =>
                fastify.log.warn(
                  { err, runId },
                  "moe: could not ask to file the answer written at the budget"
                )
              );
          // The answer's calculations go with its filing: the run summary that keeps them is saved after it (staging 12
          // Nov: a table Moe had worked out with calculate was filed with every forecast row left out).
          const calcs = summaryCalcs(turn.evidence);
          const calcRecords = summaryCalcRecords(turn.evidence, userMessage.sequenceNum + 1);
          if (answerRow) {
            await putTurn.finish(answerRow, { calcs, calcRecords });
            await editTurn.finish(answerRow);
          }
          // N5: an answer an earlier turn held and this turn did not use is let go (a hold is for one turn).
          await putTurn.release(briefing ? (briefing.found.state.heldAnswer ?? null) : undefined);
          await saveTurnFacts(briefing?.found);
          // The chips Moe wrote go on the thread before run:completed: the chat reads them from there, live and on reload.
          // Code leaves out only what it can prove is no use (chips.ts tidyChips): a make step with no tool or format
          // behind it this turn (canMakeThisTurn), and a question that repeats what the analyst just asked or a heading.
          const tidied = tidyChips(turn.chips, {
            question: typed,
            answer: answerTurn.answer,
            can: canMakeThisTurn({
              offered: new Set(situation.reach.offered),
              formats: madeFormats(),
              claims: answerTurn.claims.length,
              asks: asksTheAnalyst(answerTurn.answer),
              cardsOffered: offeredFiles.length,
            }),
          });
          if (tidied.dropped)
            fastify.log.info({ runId, dropped: tidied.dropped }, "moe: chips left out");
          const chips = tidied.chips;
          if (answerRow)
            await saveAnswerChips(fastify.db, persistCtx, runId, answerRow.id, chips).catch((err) =>
              fastify.log.warn({ err, runId }, "moe: could not save the answer's chips")
            );
          stopReason = turn.stats.forcedWrite ? "budget_reached" : "end_turn";
          // 28 Nov (live walk C4): the analyst signed off a first outline and the turn ended with no card again. Logged,
          // never offered by code.
          if (firstOutlineAtStart && isOutlineSignOff(typed) && !cardBackThisTurn())
            fastify.log.warn(
              {
                runId,
                offerId: firstOutlineAtStart,
                forcedWrite: turn.stats.forcedWrite,
                rounds: turn.stats.rounds,
              },
              "make_file.signed_off_no_card"
            );
          // Walk 5 Dec (N-B1): "Ask Moe to write it" and the turn ended with no card again. Logged, never offered by code.
          if (askWrite && !waitingCardBack())
            fastify.log.warn(
              {
                runId,
                offerId: waitingCardAtStart ?? null,
                slide: askedToWrite.slide,
                forcedWrite: turn.stats.forcedWrite,
                rounds: turn.stats.rounds,
                why: noCardWhy,
              },
              "make_file.ask_write_no_card"
            );
          // Walk 5 Dec (N-B1): make_file was asked and made no card this turn (it threw, or was refused and not put right).
          else if (
            noCardWhy.length &&
            !offeredFiles.some((s) => s.type === "file_offer") &&
            !offerPointers.length
          )
            fastify.log.warn({ runId, askWrite, why: noCardWhy }, "make_file.no_card");
          emitStep({ kind: "note", action: "complete", label: "Done", round, fact: false });
          traceOutcome = { ok: true, stopReason, asked: asksTheAnalyst(answerTurn.answer) };

          fastify.log.info(
            {
              runId,
              outcome: "completed",
              model: turn.model,
              // What the planner chose, so we can see across runs whether it sizes questions well.
              depth: plan.depth,
              plannedWhy: plan.why,
              providerCostUsd: Number(turn.usd.toFixed(6)),
              rounds: turn.stats.rounds,
              searches: turn.stats.searches,
              reads: turn.stats.reads,
              forcedWrite: turn.stats.forcedWrite,
              claims: answerTurn.claims.length,
              // Claims the checker could not fully support stay in the answer, labelled; this is how many.
              claimsPartial: answerTurn.claims.filter((c) => c.verdict === "partial").length,
              claimsUnsupported: answerTurn.claims.filter((c) => c.verdict === "unsupported")
                .length,
              citeSegments: segments.filter((s) => s.type === "cite").length,
              sourcesCollected: shownSources,
              totalInputTokens,
              // The input tokens read from the hosts' prompt cache (llm.ts promptCacheKey): the cache's hit rate is this
              // over totalInputTokens.
              cachedInputTokens: cachedInputTokensOf(turnTrace),
              totalOutputTokens,
              elapsedMs: Date.now() - runStartedAt,
              // The chat voice's lines this run: shown or dropped, in all and by moment.
              ...voiceSummary(voiceTally),
              // Since the run started: the first research step, the ack, the answer (LEAD-CONTRACT.md §8.5).
              firstActivitySinceRunStartMs: latency.firstActivityMs ?? null,
              ackSinceRunStartMs: latency.ackMs ?? null,
              firstTextSinceRunStartMs: latency.firstTextMs ?? null,
            },
            "moe.run.summary"
          );
          addSpanAttributes({
            "moe.run.provider_cost_usd": Number(turn.usd.toFixed(6)),
            "moe.run.sources_collected": shownSources,
            "moe.run.total_elapsed_ms": Date.now() - runStartedAt,
          });

          let completedSummary: MoeRunSummary | null = null;
          try {
            if (!grace.enabled || (await grace.claimFinalize(runId, roundId))) {
              await finalizeRun(fastify.db, persistCtx, {
                runId,
                roundId,
                status: "completed",
                stopReason,
                fallbackUsed: false,
                addInputTokens: totalInputTokens,
                addOutputTokens: totalOutputTokens,
                addCacheCreationTokens: 0,
                addCreditsBilled: 0,
                lastPersistedFrameId: sse.lastEventId(),
              });
              await Promise.allSettled(pendingMeteredWrites);
              if (!unmetered) {
                const settled = await settleOnPayer(
                  payer,
                  (tx) =>
                    settleUsageForRun(tx, {
                      moeRunId: runId,
                      userId,
                      idempotencyKeys: currentTurnUsageKeys,
                      action: "moe_chat",
                      description: "Moe metered usage",
                    }),
                  fastify.log
                );
                // Any settlement moves the balance by its cents (money M2), a whole credit or not: the page takes it here.
                if (settled && !settled.alreadySettled) await sendSpendSettled(settled);
              }
            }
            // What the run cost at our prices (LEAD-CONTRACT.md §8.3), from the metered record of this turn
            // (metered_usage_events for the run, this turn's keys), never an estimate: the charged amount when metered;
            // for an unmetered account, the provider cost through the same pricing as file offers ("13¢ · not
            // charged"). The check, a correction round and the re-flow are in it: they ran before the answer showed, so
            // the line the analyst reads is the whole turn, once, and never changes after.
            await Promise.allSettled(pendingMeteredWrites);
            const spent = await withRLS(fastify.db, { userId, orgId }, (tx) =>
              turnUsageTotals(tx, { moeRunId: runId, idempotencyKeys: currentTurnUsageKeys })
            );
            const priceUsd =
              donePriceUsd(spent, { charged, policy: billingPolicy }) + carriedChargeUsd;
            // The done line, persisted on the answer first so it survives a reload, then sent. The calculations'
            // results ride on it, for the filing's figure check.
            // The ledgers are saved before the done line: a reload finds them with the answer.
            await ledgersSaved;
            const summary: MoeRunSummary = {
              elapsedMs: Date.now() - runStartedAt,
              depth: plan.depth,
              searches: turn.stats.searches,
              reads: turn.stats.reads,
              sources: shownSources,
              claims: answerTurn.claims.length,
              priceUsd,
              charged,
              steps: summarySteps(runSteps, RUN_SUMMARY_MAX_STEPS),
              ...(calcs ? { calcs } : {}),
              ...(calcRecords ? { calcRecords } : {}),
            };
            try {
              await persistAssistantTurn(segments, summary, original);
            } catch (err) {
              fastify.log.warn({ err, runId }, "moe: could not save the run summary");
            }
            // The calculation records are for the record and the checks: the live summary event leaves them out.
            const { calcRecords: _records, ...shownSummary } = summary;
            void _records;
            send({
              type: MOE_RUN_SUMMARY_EVENT,
              runId,
              ...shownSummary,
            } satisfies MoeRunSummarySseEvent as unknown as Record<string, unknown>);
            send({
              type: "run:completed",
              runId,
              stopReason,
              sources: sources.all(),
              fallback_used: false,
              // Filing (LEAD-CONTRACT.md Appendix F): the stored answer row, so "Add to report" can name it (forceMessageId).
              assistantMessageId:
                (assistantTurnRow as { id: string; sequenceNum: number } | null)?.id ?? null,
            });
            completedSummary = summary;
            // The next turn of this depth takes this one's time into its usual time, without another read.
            noteTurnTime(userId, plan.depth, summary.elapsedMs);
            // Answered: what follows (the deck cards' read) is not stopped by the deadline or a restart.
            answered = true;
            clearTimeout(turnDeadline);
          } catch (err) {
            fastify.log.error({ err, runId }, "moe.run finalize (completed) failed");
            send({
              type: "run:errored",
              runId,
              // A code the chat words plainly ("Moe finished, but couldn't save the answer"), not machine words.
              error: "run_not_saved",
            });
          }
          // The turn's deck cards as Start reads them, once its last answer is stored (5 Nov: decks d5 t2 an outline row,
          // d3 t3 a new slide, each naming this answer, which held nothing for it): a row or change that still has nothing
          // to draw on is flagged on its card (its button waits, as Start would), and one the answer now holds is not. A
          // card the correction made is read against the answer it left, too. Code only: no model round comes of it.
          const cardIds = offeredFiles.flatMap((s) => (s.type === "file_offer" ? [s.offerId] : []));
          if (cardIds.length && completedSummary)
            await (opts.turnCards ?? ((ctx) => dbTurnCards(fastify, ctx)))(persistCtx)
              .keep(cardIds)
              .then((left) => {
                if (left.length)
                  fastify.log.info(
                    { runId, rows: left.length, slides: left.map((r) => r.slide) },
                    "moe: card rows left flagged"
                  );
                // Walk 5 Dec (N-B1): "Ask Moe to write it", and the card came back with a slide still waiting: one naming
                // this answer (read now), or one naming an earlier answer (flagged as it was offered).
                const last = [...offeredFiles]
                  .reverse()
                  .find((s) => s.type === "file_offer" && deckCardsMade.has(s.offerId));
                const made =
                  last?.type === "file_offer" ? deckCardsMade.get(last.offerId) : undefined;
                const slides = [
                  ...new Set([...left.map((r) => r.slide), ...(made?.flagged ?? [])]),
                ].sort((a, z) => a - z);
                // The slide the button named, found on the card by its title (the card numbers its rows from 2; the
                // button's number counts section openers too), else by its number. Another slide that still waits is
                // the analyst's to ask for: not this warning.
                const at = made?.titles.indexOf(askedToWrite?.title.trim() ?? "") ?? -1;
                const asked = at >= 0 ? at + 2 : askedToWrite?.slide;
                if (
                  askedToWrite &&
                  waitingCardBack() &&
                  asked !== undefined &&
                  slides.includes(asked)
                )
                  fastify.log.warn(
                    { runId, slide: askedToWrite.slide, slides },
                    "make_file.ask_write_still_flagged"
                  );
              })
              .catch((err: unknown) =>
                fastify.log.warn(
                  { err, runId },
                  "moe: the turn's cards could not be stored as read"
                )
              );
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          // Stopped by us, not by the analyst or a dropped connection: the whole-turn deadline, or a restart.
          const stoppedByUs = deadlineHit || restarting;
          const isAbort =
            !stoppedByUs &&
            (runAbortSignal.aborted || (err instanceof Error && err.name === "AbortError"));
          if (deadlineHit) stopReason = "turn_deadline";
          if (restarting) stopReason = "restart";
          // The producer's own record of an analyst stop. The cancel route
          // already wrote 'cancelled' on the row, but this finalize is the
          // authoritative close and would otherwise overwrite it with the
          // null of a run that ended for no stated reason.
          if (isAbort && cancelObserved) stopReason = "cancelled";
          // A model host that refused or did not answer is not about the question: the chat says so, now and after
          // a reload (the stop reason is on the run row).
          const modelDown = !isAbort && err instanceof HostError;
          if (modelDown) stopReason = "model_unavailable";
          if (rec.enabled) {
            if (!isAbort)
              rec.done("error", "error", {
                output: {
                  message: redactErrorText(err),
                  name: err instanceof Error ? err.name : "unknown",
                  modelDown,
                },
              });
            traceOutcome = {
              ok: false,
              stopReason,
              error: isAbort ? (cancelObserved ? "cancelled" : "aborted") : redactErrorText(err),
            };
          }
          fastify.log.info(
            {
              runId,
              outcome: isAbort ? "aborted" : "errored",
              providerCostUsd: Number(runAccruedProviderCostUsd.toFixed(6)),
              cachedInputTokens: cachedInputTokensOf(turnTrace),
              elapsedMs: Date.now() - runStartedAt,
              ...voiceSummary(voiceTally),
              errorName: err instanceof Error ? err.name : "unknown",
            },
            "moe.run.summary"
          );
          if (!isAbort) fastify.log.error({ err, runId }, "moe.run failed");
          answerStarted = true;
          stopSofar();
          await Promise.all([ackDone, ...voiceCalls]);
          meterTurn(turnTrace);
          // The row is closed BEFORE the chat hears the run ended: the web sends a message queued during the run as
          // soon as it sees the end, and a row still 'running' would refuse it (409 run_running).
          /** The done line of a turn that stopped or failed: what it did and what it cost, from the metered record. */
          const sayEndedCost = async (): Promise<void> => {
            try {
              await Promise.allSettled(pendingMeteredWrites);
              const spent = await withRLS(fastify.db, { userId, orgId }, (tx) =>
                turnUsageTotals(tx, { moeRunId: runId, idempotencyKeys: currentTurnUsageKeys })
              );
              // An analyst stop before an answer keeps the done line only. The partial prose (a comparison
              // still being written) must not become the next turn's history. A failure after an answer keeps it.
              const analystStopped = stopReason === "cancelled";
              // H4: the stopped turn's receipt, from its ledger: what landed before the Stop, or that nothing did.
              if (analystStopped) {
                await settlePageWords();
                emitStep({
                  kind: "note",
                  label: stoppedReceipt([...carriedEntries, ...turnLedger.entries]),
                  round: latestRound,
                  line: "receipt.stopped",
                });
              }
              // The same summary a turn the reaper closes gets (lib/ended-turn.ts), with what this turn saw.
              const summary: MoeRunSummary = endedTurnSummary({
                elapsedMs: Date.now() - runStartedAt,
                searches: runSteps.filter((s) => s.kind === "search").length,
                reads: runSteps.filter((s) => s.kind === "read").length,
                sources: sources.all().length,
                priceUsd:
                  donePriceUsd(spent, { charged, policy: billingPolicy }) + carriedChargeUsd,
                charged,
                steps: summarySteps(runSteps, RUN_SUMMARY_MAX_STEPS),
                stopped: analystStopped,
              });
              send({
                type: MOE_RUN_SUMMARY_EVENT,
                runId,
                ...summary,
              } satisfies MoeRunSummarySseEvent as unknown as Record<string, unknown>);
              await persistAssistantTurn(
                proseKeptWhenTurnEnds({
                  analystStopped,
                  prose: savedAnswer?.segments ?? [],
                }),
                summary,
                analystStopped ? undefined : savedAnswer?.original,
                // How it ended, with its ledger: the next turn reads what it had done by then (H2).
                analystStopped ? "stopped" : "failed"
              );
            } catch (err) {
              fastify.log.warn({ err, runId }, "moe: could not save the ended turn's done line");
            }
          };
          let finalized = false;
          try {
            if (!grace.enabled || (await grace.claimFinalize(runId, roundId))) {
              await finalizeRun(fastify.db, persistCtx, {
                runId,
                roundId,
                status: isAbort ? "aborted" : "errored",
                stopReason,
                errorMessage: message.slice(0, 1000),
                fallbackUsed: false,
                addInputTokens: totalInputTokens,
                addOutputTokens: totalOutputTokens,
                addCacheCreationTokens: 0,
                addCreditsBilled: 0,
                lastPersistedFrameId: sse.lastEventId(),
              });
              finalized = true;
            }
          } catch (finalizeErr) {
            fastify.log.error({ err: finalizeErr, runId }, "moe.run finalize (errored) failed");
          }
          // Charge first, then the done line (the one billing rule): the line is written after the ledger
          // row, so a reload cannot show a done line whose charge was never recorded. Sent before
          // run:errored, so the chat folds the line onto this turn.
          if (finalized) {
            await chargeThenSay(
              async () => {
                await Promise.allSettled(pendingMeteredWrites);
                try {
                  const settled = await settleOnPayer(
                    payer,
                    (tx) =>
                      settleTurnUsage(tx, {
                        moeRunId: runId,
                        userId,
                        idempotencyKeys: currentTurnUsageKeys,
                        unmetered,
                        description: isAbort
                          ? "Moe metered usage (run stopped)"
                          : "Moe metered usage (run errored)",
                      }),
                    fastify.log
                  );
                  if (settled && !settled.alreadySettled) await sendSpendSettled(settled);
                } catch (settleErr) {
                  fastify.log.error({ err: settleErr, runId }, "moe.run settle (errored) failed");
                }
              },
              async () => {
                if (!answered) await sayEndedCost();
              }
            );
          }
          send({
            type: "run:errored",
            runId,
            error: restarting
              ? "run_interrupted"
              : deadlineHit
                ? "turn_deadline"
                : modelDown
                  ? "model_unavailable"
                  : redactInternalErrorForChat(message),
          });
          // Founder alerts: a turn that ended in an error the analyst saw (never their Stop or a dropped page).
          if (!isAbort)
            alertFounder("run_failed", {
              userId,
              what: restarting
                ? "Moe turn (cut off by a restart)"
                : deadlineHit
                  ? "Moe turn (ran out of time)"
                  : "Moe turn",
              errorKind: restarting ? "restart" : deadlineHit ? "deadline" : errorKind(err),
              runId,
              eventId: `${runId}@${runStartedAt}`,
            });
          addSpanAttributes({
            "moe.run.total_elapsed_ms": Date.now() - runStartedAt,
            "moe.run.outcome": isAbort ? "aborted" : "errored",
          });
        } finally {
          stopSofar();
          clearInterval(keepalive);
          if (cancelPoll) clearInterval(cancelPoll);
          clearTimeout(turnDeadline);
          releaseLive();
          // K7 — what Moe checked out for this turn is checked in (a version with the ask) and let go.
          void turnLeases.release();
          runEnded = true;
          clearGrace();
          // The record's last row, after everything above (the correction round and its metering included). Not awaited.
          void rec.finish(traceOutcome);
          if (boxOn) {
            try {
              const entries = [...carriedEntries, ...turnLedger.entries];
              const ended: TurnEnd = boxEnded ?? (traceOutcome.ok ? "answered" : "failed");
              const box = buildTurnBox({
                content: turnContentRecord,
                ask: prompt,
                knew: boxKnew,
                ended,
                entries,
                receipt: buildReceipt(entries, ended).lines,
              });
              void writeTurnBox(
                traceStore,
                turnBoxRow({
                  runId,
                  roundId,
                  workspaceId: request.params.workspaceId,
                  startedAt: runStartedAt,
                  endedAt: Date.now(),
                  box,
                }),
                fastify.log
              );
            } catch (err) {
              fastify.log.warn({ err, runId }, "moe.turn_box.write_failed");
            }
          }
          reply.raw.end();
        }
      })
    )
  );
}
