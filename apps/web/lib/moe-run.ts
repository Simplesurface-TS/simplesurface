"use client";

/**
 * Client-side driver for the new Moe orchestrator.
 *
 * The backend at POST /workspaces/:id/moe/run streams SSE events
 * as JSON lines. This helper owns the fetch + parser so block
 * components don't repeat that plumbing. Callers pass event
 * handlers keyed by event type; the helper calls them as lines
 * arrive.
 *
 * Usage:
 *
 *   const stop = runMoe({
 *     workspaceId,
 *     token,
 *     prompt,
 *     triggerBlockId,
 *     onText: (chunk) => ...,
 *     onToolCall: (event) => ...,
 *     onRunCompleted: (summary) => ...,
 *     onError: (err) => ...,
 *   });
 *   // Call stop() to abort the run.
 */

import type {
  CitationsLabeledSseEvent,
  CreditWarningSseEvent,
  SpendSettledSseEvent,
  Source,
  BlockVerification,
  BlockConfidenceTier,
  MoeQuotePlace,
  MoeWorkspaceFacts,
  RunAck,
  RunEstimate,
} from "@simplesurface/shared";
import { contentModeOf, isBenchDockWorkspace } from "./moe-bench-dock";
import {
  MOE_ACTIVITY_EVENT,
  CITATIONS_LABELED_EVENT,
  CREDIT_WARNING_EVENT,
  SPEND_SETTLED_EVENT,
  MOE_RUN_ESTIMATE_EVENT,
  runEstimateSchema,
} from "@simplesurface/shared";
import {
  MOE_ACTIVITY_PHRASED_EVENT,
  MOE_RUN_SUMMARY_EVENT,
  parseActivityFrame,
  parseActivityPhrased,
  parseRunSummary,
  type MoeActivityPhrasedSseEvent,
  type MoeActivitySseEvent,
  type MoeRunSummary,
} from "./chat-shapes";
import {
  parseRateLimitResponse,
  MoeRateLimitError,
  formatRateLimitMessage,
} from "./moe-rate-limit";

import { getActiveClerkToken } from "./api";
import { MOE_SIGNED_OUT } from "./moe-error-messages";
import { orgRefusalLine, payRefusalLine } from "./org-billing-copy";

export { MoeRateLimitError } from "./moe-rate-limit";

/**
 * Phase 8 / Inc 8.7-web — the run's SSE stream ended ABNORMALLY: it dropped
 * mid-run (no terminal frame) and resume couldn't recover it (disabled, run
 * gone, or attempts exhausted). Distinct from a user abort (silent) and from a
 * server error (`run:errored` → onError). Surfaced so the caller ALWAYS leaves
 * its streaming state — restoring the pre-resume guarantee that an abnormal
 * drop ends the spinner (the network-drop read used to reject and fire
 * onError; the resume driver now swallows that drop to attempt recovery, so it
 * must re-surface the failure when recovery doesn't happen).
 */
export class MoeStreamInterruptedError extends Error {
  /**
   * Issue #11 — "resume_exhausted" marks the exact give-up path where
   * `resumeLoop` reconnected successfully but delivered zero new frames and
   * never saw a terminal frame (cause 2 — no id to compare against, so this
   * is an ABSENCE of information, not a detected gap). Undefined for every
   * other interruption (hard network failure, resume disabled, run not
   * found, exhausted-but-made-progress retries) — those keep today's
   * generic interrupted/resend framing via `onInterrupted`.
   *
   * "run_ended" — the same zero-frame give-up, but the run itself was asked
   * and is no longer running (completed / errored / aborted on the server):
   * its saved thread is the answer, so the caller re-reads it.
   */
  readonly reason?: "resume_exhausted" | "run_ended";
  constructor(reason?: "resume_exhausted" | "run_ended") {
    super("The connection was interrupted before Moe finished responding.");
    this.name = "MoeStreamInterruptedError";
    this.reason = reason;
  }
}

/**
 * Phase 8 / Inc 8.1 — defensively narrow the raw SSE `verification`
 * object into a typed BlockVerification. The field is server-emitted,
 * but parsed conservatively: an older server, a malformed frame, or an
 * unknown confidence value yields `undefined` → the badge is simply
 * suppressed, never crashed and never a fabricated tier.
 */
export function parseBlockVerification(raw: unknown): BlockVerification | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const o = raw as Record<string, unknown>;
  const tiers: BlockConfidenceTier[] = ["high", "med", "low", "unknown"];
  if (typeof o.confidence !== "string" || !tiers.includes(o.confidence as BlockConfidenceTier)) {
    return undefined;
  }
  const num = (v: unknown): number =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
  const itemsTotal = num(o.itemsTotal);
  // Defensive invariant: grounded items can never exceed the total. The
  // server's rollup always emits consistent values, but clamping here
  // hardens the badge density ("X/Y") against a future server regression
  // that could otherwise render a nonsensical "5/2".
  const itemsGrounded = Math.min(num(o.itemsGrounded), itemsTotal);
  return {
    confidence: o.confidence as BlockConfidenceTier,
    verifiedSourceCount: num(o.verifiedSourceCount),
    itemsGrounded,
    itemsTotal,
  };
}
export type { RateLimitFlavor, RateLimitDetails } from "./moe-rate-limit";

export interface MoeRunEvents {
  /**
   * Issue #3 — fired for EVERY dispatched frame, before its type-specific
   * handler, with the raw parsed event (so `event.roundId`, tagged by the
   * server on every frame a round emits, reaches the caller regardless of
   * that frame's type). Exists so a cold-resume caller can learn the
   * resumed stream's round identity at the earliest possible moment — the
   * first frame — without every individual typed handler needing to carry
   * it. Purely observational: never throw here, a bad implementation must
   * not break dispatch of the frame itself (moe-run.ts already isolates
   * `dispatch` in a try/catch, but keep this handler itself simple).
   */
  onFrame?: (event: Record<string, unknown>) => void;

  /** Moe's chat commentary, streamed in chunks. */
  onText?: (chunk: string) => void;

  /** A finished tool call (the server sends `tool_call:completed` only): sources, cites, a file offer. */
  onToolCall?: (event: ToolCallEvent) => void;

  /** Fired once when the run starts; gives the caller a run id. */
  onRunStarted?: (runId: string) => void;

  /**
   * Release #73 — the Ack (SSE `run:ack`): one sentence, within about a second, saying what Moe is about to do.
   * Shown as the working strip's line until the first round; never saved as an answer.
   */
  onAck?: (ack: RunAck) => void;

  /**
   * F1 rule (SSE `run:estimate`): how long the turn has left, from the analyst's recent turns of the same depth. Sent
   * only when there are enough to go on; the strip then shows a calm time left, never a count up.
   */
  onEstimate?: (estimate: RunEstimate) => void;

  /** Fired on clean completion with the full source list. */
  onRunCompleted?: (summary: {
    runId: string;
    stopReason: string | null;
    sources: Source[];
    /**
     * Sprint 12.6 (D2.4): true when the orchestrator served this
     * run via the failover model (primary unavailable or
     * health-check failed). Drives the small "via fallback" badge
     * the Moe header shows so the analyst knows the answer came
     * from the backup model.
     */
    fallbackUsed: boolean;
    /** The saved answer's id, when the API names it (filing: "Add to report" files exactly this answer). */
    assistantMessageId?: string;
  }) => void;

  /** Fatal error — stream is done. */
  onError?: (message: string) => void;

  /**
   * Sprint 17.6.3b — fired when the run was rejected with HTTP 429
   * (daily token cap exhausted, or the per-minute rate-limit). The
   * caller may use `details.flavor` to render a richer affordance
   * (e.g. countdown chip, "view usage" link). Optional: when omitted,
   * `onError` still fires with the formatted string from
   * `formatRateLimitMessage`, so existing callers don't need updating.
   */
  onRateLimit?: (err: import("./moe-rate-limit").MoeRateLimitError) => void;

  /**
   * A step of the run (`activity`): the working strip's live line, counter and step list. With the §8.3 fields a
   * `round` step carries the raw fact line of a round's tool calls; the other kinds are tool results.
   */
  onActivity?: (event: MoeActivitySseEvent) => void;
  /** The narrator's line for a `round` step (`activity:phrased`); it replaces that step's raw line. */
  onActivityPhrased?: (event: MoeActivityPhrasedSseEvent) => void;
  /** The run's summary (`run:summary`, before `run:completed`): the done line and its steps. */
  onRunSummary?: (summary: MoeRunSummary) => void;

  /**
   * Phase 1c — fired with the grounded/inferred labels for the run's cites,
   * emitted NON-BLOCKING after the answer + pills already rendered. Keyed by
   * cite tool_use_id. Optional — the badge render (1c.1b) wires this; until
   * then callers ignore it with no effect. The citations themselves render
   * regardless; this only annotates them.
   */
  onCitationsLabeled?: (event: CitationsLabeledSseEvent) => void;

  /**
   * Credit lifecycle (run-lifecycle hardening, PR-2): fires just after the run starts when the balance is low
   * (advisory — the run proceeds). Optional — callers that don't wire it ignore the frame.
   */
  onCreditWarning?: (event: CreditWarningSseEvent) => void;
  /**
   * Sprint 2 / Item E — post-finalize spend receipt (actuals only). Fires once
   * after per-turn settlement, before run:completed, when the turn actually
   * charged. Ignored by callers that don't wire it.
   */
  onSpendSettled?: (event: SpendSettledSseEvent) => void;

  // ── Canvas write-back from Moe chat (2026-05-14) ──────────────
  // The `spawn_canvas_block` tool emits this event so the web client
  // can add the new block to the canvas store in real time. Closes
  // the UX bug where Moe promised "I'll put X on your canvas" with
  // nothing actually landing on the canvas. The payload carries the
  // pre-minted block id (server-side UUID) + block-type-specific
  // content shape; the web handler builds a CanvasBlock and calls
  // `useCanvasStore.getState().addBlock(...)`.
  onCanvasBlockSpawned?: (event: CanvasBlockSpawnedPayload) => void;
  /** C2 — Moe changed a block already on the canvas (change_on_canvas). */
  onCanvasBlockChanged?: (event: CanvasBlockChangedPayload) => void;

  // ── Phase 8 / Inc 8.7-web — SSE resume ────────────────────────
  /**
   * Fired when the run's SSE stream drops mid-run (no terminal event seen)
   * and the driver reconnects to the read-only resume route to continue.
   * `attempt` is 1-based. Purely advisory — lets the chat surface show a
   * subtle "reconnecting…" hint. The dispatched events keep flowing through
   * the same handlers either way. No-op when resume is unavailable (server
   * flag off → the reconnect 503s and the driver gives up silently, exactly
   * as the pre-resume client did).
   */
  onReconnecting?: (attempt: number) => void;

  /**
   * Fired ONCE if the resumed stream skips event ids (a jump in the monotonic
   * `id:` seam) — i.e. frames were evicted by the Redis stream's MAXLEN trim
   * before this client read them, so the streamed view is INCOMPLETE. The
   * authoritative complete answer is still persisted server-side; the chat
   * surface should mark the message and point the user at the saved version
   * rather than silently render a truncated reconstruction. (Review finding
   * 2b — detected client-side off the id seam, which the server already
   * emits monotonically.)
   */
  onStreamGap?: (info: { fromId: number; toId: number }) => void;

  /**
   * Fired when the run's SSE stream ended ABNORMALLY and resume could not
   * recover it (resume disabled / run gone / attempts exhausted) — i.e. no
   * terminal event was ever seen and the user didn't cancel. The caller MUST
   * leave its streaming state here (clear the spinner, re-enable input, offer
   * a resend) — otherwise a dropped stream wedges the UI. If unwired, `runMoe`
   * falls back to `onError` so every caller still reaches a terminal state.
   */
  onInterrupted?: () => void;

  /**
   * Issue #11 (cause 2) — fired instead of `onInterrupted` for the SPECIFIC
   * give-up path where a resume reconnect succeeded (2xx, a real stream
   * opened) but delivered ZERO new frames before giving up, and no terminal
   * frame was ever seen. Unlike a detected id-jump (`onStreamGap`), there is
   * no id to compare against here — the client cannot tell "the run already
   * finished and there's nothing left to tail" from "everything past our
   * cursor was unrecoverably lost". Both are common; a hard network failure
   * or resume-unavailable (503/404) is NOT this case and still routes to
   * `onInterrupted`.
   *
   * The caller MUST NOT treat this as `onInterrupted` treats a genuine drop
   * (offering a resend) — a resend re-asks and re-bills a question that may
   * already have a complete, persisted answer. The honest response mirrors
   * `onStreamGap`: point at the saved conversation, don't invite a resend.
   * If unwired, `runMoe` falls back to `onInterrupted` so no caller regresses.
   */
  onResumeUncertain?: () => void;

  /**
   * The stream was lost and could not be followed to its end, but the run
   * has ended on the server (its status is no longer "running"): whatever it
   * answered is saved. The caller re-reads the thread instead of showing the
   * partial stream as final or flagging it as incomplete. Never offer a
   * resend here. If unwired, `runMoe` falls back to `onResumeUncertain`, then
   * `onInterrupted`, then `onError`.
   */
  onRunEnded?: () => void;

  /**
   * The run was stopped before its request went out: no run exists on the server and nothing was asked. The
   * caller leaves its streaming state and offers to send again. If unwired, the stop stays silent.
   */
  onNotStarted?: () => void;
}

/**
 * Wire payload for the `canvas:block-spawned` SSE event the server
 * emits from `spawn_canvas_block`. The `content` shape varies by
 * `blockType` — the web handler narrows on the discriminator and
 * maps each case into the appropriate CanvasBlock.data variant.
 */
export interface CanvasBlockSpawnedPayload {
  blockId: string;
  /**
   * 2026-05-21 — `"image"` added so the `generate_image` Moe tool
   * can spawn DALL·E output onto the canvas through the same SSE
   * pipe as text / table / note. Image content shape:
   *   `{ imageId, gcsPath, widthPx, heightPx, mimeType, alt, source }`
   * (matches the `ImageBlockData` shape the FE renderer consumes).
   * The other three blockTypes flow through `spawn_canvas_block`.
   */
  blockType: "text" | "table" | "note" | "image" | "code" | "chart";
  title?: string;
  /** Per-blockType content; see spawn_canvas_block / generate_image tool descriptions for shapes. */
  content: Record<string, unknown>;
  geometry: { x: number; y: number; width: number; height: number };
  createdAt: string;
  /** Optional Moe-run provenance for canvas → chat navigation. */
  sessionId?: string;
  sourceMessageSequenceNum?: number;
  /** C2 — the block this one relates to: it lands beside that block, on top of nothing. */
  nearBlockId?: string;
  /** C3 — the block answers an ask from the canvas: it lands as a draft, and records who asked. */
  ask?: { askedBy: string };
  /** H4 — the turn that placed it (the frame's round id): the page tells that turn whether it applied the block. */
  roundId?: string;
}

/**
 * C2 — wire payload for `canvas:block-changed`: Moe edited, moved or removed a block already on the canvas
 * (change_on_canvas). The web applies it only if the block still has `expectHash` (null: a block Moe placed this
 * turn, with no saved copy to check), into the analyst's undo.
 */
export interface CanvasBlockChangedPayload {
  blockId: string;
  action: "edit" | "move" | "remove";
  blockType: string;
  expectHash: string | null;
  /** edit: the new title and body, in the spawn event's content shape. */
  title?: string;
  content?: Record<string, unknown>;
  /** move: the block to put it beside. */
  nearBlockId?: string;
  sessionId?: string;
  sourceMessageSequenceNum?: number;
  /** H4 — the turn that sent it and the id the page reports it by (routes/moe/canvas-outcome.ts). */
  roundId?: string;
  confirmId?: string;
}

export interface ToolCallEvent {
  name: string;
  tool_use_id: string;
  input?: unknown;
  output?: unknown;
  latency_ms?: number;
}

/**
 * Sprint 36C — multimodal Moe input (Phase 1 MVP).
 *
 * One image attachment as it travels from the chat input through
 * the SSE driver to the API. Base64-inline transport — no GCS
 * round-trip on the chat path. The orchestrator decodes the
 * payload into an Anthropic `image` content block on the user
 * turn alongside the text prompt.
 *
 * The wire shape mirrors the API's request schema in
 * `apps/api/src/routes/moe/orchestrator.ts`. Field names use
 * camelCase to match the rest of the JSON request body, NOT
 * Anthropic's snake_case `media_type` (the orchestrator
 * translates at its boundary).
 */
export interface MoeAttachmentPayload {
  /** "image/png" | "image/jpeg" | "image/webp" | "image/gif". */
  mediaType: string;
  /** Raw base64-encoded bytes (no `data:` URL prefix). */
  dataBase64: string;
}

export interface RunMoeOptions extends MoeRunEvents {
  workspaceId: string;
  /**
   * Optional explicit Bearer token. When omitted, `runMoe` resolves
   * it live through `getActiveClerkToken` (lib/api.ts), as `apiFetch`
   * does. Sprint 9 audit: pre-9 callers threaded the
   * Sprint-7 auth-store compat shim's `token` (always null) which
   * short-circuited the fetch with a spurious 401 header; omit the
   * token and let this resolver run.
   */
  token?: string;
  prompt: string;
  triggerBlockId?: string;
  /** C2 — the canvas blocks selected when the message was sent: Moe may change the analyst's blocks only then. */
  canvasSelection?: string[];
  /** C3 — an ask made from the canvas ("Ask Moe" beside the selection): the blocks it is about. */
  canvasAsk?: { blockIds: string[] };
  /**
   * Document id the analyst is currently viewing. Passed to the
   * backend so `read_document` defaults to this doc when scope is
   * document-level but Moe didn't specify a document_id explicitly.
   */
  triggerDocumentId?: string;
  /**
   * PR D — the analyst's currently-open document tab, sent every turn as a
   * SILENT fallback so `read_document` never guesses the wrong (first-by-
   * position) doc. Unlike `triggerDocumentId` it does not steer the model.
   */
  activeDocumentId?: string;
  sessionId?: string;
  /**
   * Inc 8.7-web-2 / PR3b — cold-resume. Set ONLY when re-attaching to a
   * still-generating run after a full page reload. When present, runMoe
   * SKIPS the POST /moe/run (no new run, no new prompt) and opens the
   * read-only /resume route directly with this value as Last-Event-ID
   * (the run's `last_persisted_frame_id` seam from PR3a). The existing
   * id<=cursor dedup skips the frames of already-hydrated completed
   * rounds; only the in-flight round streams. `sessionId` MUST be the
   * runId to resume. Omitted for every normal send.
   */
  resumeFromFrameId?: number;
  /**
   * PR-A2 — the Agent this conversation runs as (null/undefined = default
   * Moe). Threaded into the run-request body; the orchestrator loads the
   * agent's instructions + tool allow-list in its place. Only meaningful on
   * a fresh conversation — a continuation keeps the run row's persisted
   * agent server-side.
   */
  agentId?: string | null;
  /** Override the API base URL. Defaults to NEXT_PUBLIC_API_URL. */
  apiBase?: string;
  /**
   * Sprint 36C — image attachments for multimodal Moe (Phase 1).
   * Up to 5 images per prompt; each ≤ 10 MB; total ≤ 25 MB. The
   * orchestrator decodes these into Anthropic `image` content
   * blocks on the user turn. Caller is responsible for the limit
   * checks — they're enforced server-side too as defense-in-depth.
   */
  attachments?: MoeAttachmentPayload[];
  /**
   * Wave 1 — workspace files the analyst attached (paperclip upload) or @-mentioned. Moe reads each one and cites
   * it as its own source. Up to 5; only sent when non-empty.
   */
  documentIds?: string[];
  /**
   * Release #73 — what only the web knows about the workspace (open tabs, whether the document panel and the
   * canvas are open), for the server's briefing. Sent with every new turn.
   */
  workspace?: MoeWorkspaceFacts;

  /** Retry of the failed last turn: the server re-runs the question it already stored instead of storing it again. */
  retry?: boolean;
  /**
   * The passages of Moe's answers the analyst pressed Reply on, any number, from any answers. Sent beside the prompt,
   * never inside it (the prompt alone is the analyst's ask). Only sent when there are some. `comment` is what the
   * analyst wrote about the passage; the prompt may be empty when the message is cards only.
   */
  quotes?: { text: string; messageId?: string; place?: MoeQuotePlace; comment?: string }[];

  /**
   * The tier ("casual" | "serious") this turn, and the chat from now on, runs at: the composer's $ / $$ switch and the
   * bench. Sent only when set; a server that does not know the field ignores it.
   */
  tier?: "casual" | "serious";

  /**
   * The Moe bench's own turn. On the live service the turn record is written only for a request that says so (and in
   * a workspace whose name carries the bench prefix). Sent only when true; a server that does not know the field
   * ignores it.
   */
  bench?: boolean;
}

/** Thrown when the run is stopped before its request is sent: there is no run to stop, so the caller is told. */
class MoeNotStartedError extends Error {
  constructor() {
    super("It was stopped before it started.");
    this.name = "MoeNotStartedError";
  }
}

/**
 * How long a Stop pressed before the run id arrived holds the request open for it (launch B-2): long enough for the
 * server's first frame, short enough that a request that never answers is still closed.
 */
const STOP_HOLD_MS = 10_000;
/**
 * A turn refused because the chat is still answering (409 run_running) is sent again on this schedule before the chat
 * shows the line: a Stop, or a message queued during the run, can reach the server a moment before the run's row is
 * closed (the cancel POST, or the producer's finalize after the socket closed).
 */
const RUN_RUNNING_RETRY_MS = [250, 500, 750, 750];

/** What runMoe knows about its own request, shared with the stop function. */
interface RunHold {
  /** The run request went out (the server may have started a run). */
  sent: boolean;
  /** The run id, once run:started named it. */
  runId?: string;
  /** Stop was pressed before the run id arrived: every event is dropped while the run is cancelled. */
  stopping: boolean;
}

/** The analyst's Stop, for a run whose id arrived after it: the same cancel route moe-prompt's Stop posts. */
async function cancelOnServer(options: RunMoeOptions, runId: string): Promise<void> {
  const base = options.apiBase || process.env.NEXT_PUBLIC_API_URL || "";
  const bearer = options.token ?? (await getActiveClerkToken()) ?? "";
  try {
    await fetch(`${base}/workspaces/${options.workspaceId}/moe/run/${runId}/cancel`, {
      method: "POST",
      credentials: "include",
      headers: bearer ? { Authorization: `Bearer ${bearer}` } : {},
    });
  } catch {
    // Non-fatal, like the chat's own cancel POST: the request is closed below either way.
  }
}

export function runMoe(input: RunMoeOptions): () => void {
  const controller = new AbortController();
  const hold: RunHold = { sent: false, stopping: false };
  // Every callback goes quiet once a Stop is held (the chat has already shown the stop), except run:started, which
  // names the run so it can be cancelled.
  const quiet = Object.fromEntries(
    Object.entries(input).map(([k, v]) => [
      k,
      typeof v === "function" && /^on[A-Z]/.test(k)
        ? (...args: unknown[]) => {
            if (!hold.stopping) (v as (...a: unknown[]) => unknown)(...args);
          }
        : v,
    ])
  ) as RunMoeOptions;
  quiet.onRunStarted = (runId: string) => {
    hold.runId = runId;
    if (hold.stopping) {
      void cancelOnServer(input, runId);
      controller.abort();
      return;
    }
    input.onRunStarted?.(runId);
  };
  const options = quiet;

  void runMoeImpl(options, controller.signal, hold).catch((err: unknown) => {
    if (err instanceof MoeNotStartedError) {
      options.onNotStarted?.();
      return;
    }
    // AbortError after the request went out is the expected way the caller stops a run, not a failure.
    if (err instanceof DOMException && err.name === "AbortError") return;

    // Inc 8.7-web — abnormal stream end that resume couldn't recover. Route to
    // the dedicated handler when wired (clears the spinner + offers resend);
    // otherwise fall back to onError so EVERY caller still leaves the streaming
    // state (no-regression vs the pre-resume network-drop → onError behavior).
    if (err instanceof MoeStreamInterruptedError) {
      // Issue #11 (cause 2) — route the zero-frames-delivered give-up to the
      // dedicated handler (no resend framing) when wired; fall back to
      // onInterrupted, then onError, so no caller regresses.
      if (err.reason === "run_ended" && options.onRunEnded) {
        options.onRunEnded();
      } else if (err.reason !== undefined && options.onResumeUncertain) {
        options.onResumeUncertain();
      } else if (options.onInterrupted) {
        options.onInterrupted();
      } else {
        options.onError?.(err.message);
      }
      return;
    }

    // Sprint 17.6.3b — typed rate-limit path. Notify the optional
    // structured callback first (caller can render a countdown chip
    // or similar), then fall through to onError with the humane
    // formatted string so callers without onRateLimit still see the
    // friendly copy in their chat surface.
    if (err instanceof MoeRateLimitError) {
      options.onRateLimit?.(err);
      options.onError?.(formatRateLimitMessage(err));
      return;
    }

    const message = err instanceof Error ? err.message : String(err);
    options.onError?.(message);
  });

  return () => {
    // Stopped after the request went out but before the server named the run (launch B-2): closing the request now
    // would leave the run going (and billing) with no id to cancel it by. Hold the request until run:started names
    // it, cancel that run, then close; never longer than STOP_HOLD_MS.
    if (hold.sent && !hold.runId && options.resumeFromFrameId === undefined && !hold.stopping) {
      hold.stopping = true;
      const t = setTimeout(() => controller.abort(), STOP_HOLD_MS);
      (t as { unref?: () => void }).unref?.();
      return;
    }
    controller.abort();
  };
}

async function runMoeImpl(
  options: RunMoeOptions,
  signal: AbortSignal,
  hold: RunHold = { sent: false, stopping: false }
): Promise<void> {
  // Inc 8.7-web-2 / PR3b — cold-resume: re-attach to a still-generating run
  // after a page reload. Skip the POST entirely (no new run, no prompt) and
  // open the read-only /resume route from the persisted seam cursor.
  if (options.resumeFromFrameId !== undefined) {
    await resumeOnlyImpl(options, signal, options.resumeFromFrameId);
    return;
  }

  const base = options.apiBase || process.env.NEXT_PUBLIC_API_URL || "";
  // Sprint 12.6 (D2.4) — dev-only FORCE_FALLBACK passthrough.
  // The Playwright matrix navigates to
  //   /workspace/<id>?FORCE_FALLBACK=1
  // to exercise the failover-badge code path. We forward the
  // query param onto the SSE request URL so the orchestrator can
  // reject in the primary provider and confirm the fallback flag
  // surfaces in run:completed. The backend gates this on
  // NODE_ENV !== 'production' so the param is a no-op on prod
  // even if an attacker hits the URL.
  const forceFallback =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("FORCE_FALLBACK") === "1";
  const url = `${base}/workspaces/${options.workspaceId}/moe/run${
    forceFallback ? "?FORCE_FALLBACK=1" : ""
  }`;

  const bearer = options.token ?? (await getActiveClerkToken()) ?? "";
  let headers: Record<string, string> = { "Content-Type": "application/json" };
  if (bearer) headers.Authorization = `Bearer ${bearer}`;

  // Stopped while the token was read: the request never goes out.
  if (signal.aborted) throw new MoeNotStartedError();

  const send = () => {
    hold.sent = true;
    return fetch(url, { method: "POST", signal, headers, body });
  };
  const body = JSON.stringify({
    prompt: options.prompt,
    triggerBlockId: options.triggerBlockId,
    ...(options.canvasSelection?.length ? { canvasSelection: options.canvasSelection } : {}),
    ...(options.canvasAsk?.blockIds.length ? { canvasAsk: options.canvasAsk } : {}),
    // H4 — this page applies Moe's canvas blocks and tells the turn what it did with each.
    ...(options.onCanvasBlockSpawned ? { canvasConfirm: true } : {}),
    triggerDocumentId: options.triggerDocumentId,
    // PR D — silent active-tab fallback for read_document (only sent when set).
    ...(options.activeDocumentId ? { activeDocumentId: options.activeDocumentId } : {}),
    // Phase 6 / Inc 6.2 — the workspace summary is built server-side from
    // canvas_states now; the client no longer computes/sends it.
    sessionId: options.sessionId,
    // PR-A2 — only include `agentId` when set, so default-Moe prompts
    // produce the same wire shape they always did.
    ...(options.agentId ? { agentId: options.agentId } : {}),
    // Model governance (2026-08-13 CEO ruling) — Moe's model is admin-set,
    // never client-chosen. There is no `modelId` field to send anymore;
    // the orchestrator ignores fresh-run model selection entirely.
    // Sprint 36C — only include `attachments` when non-empty so
    // text-only prompts produce the same wire shape they always
    // did (keeps server-side schemas + observability clean).
    ...(options.attachments && options.attachments.length > 0
      ? { attachments: options.attachments }
      : {}),
    // Wave 1 — attached / @-mentioned files, only when there are some.
    ...(options.documentIds && options.documentIds.length > 0
      ? { documentIds: options.documentIds }
      : {}),
    // Release #73 — the workspace facts for the briefing.
    ...(options.workspace ? { workspace: options.workspace } : {}),
    ...(options.retry ? { retry: true } : {}),
    ...(options.quotes && options.quotes.length > 0 ? { quotes: options.quotes } : {}),
    ...(options.tier ? { tier: options.tier } : {}),
    // The bench page's docked chat (lib/moe-bench-dock.ts) runs in a bench workspace: its turns say so too.
    ...(options.bench || isBenchDockWorkspace(options.workspaceId) ? { bench: true } : {}),
    // A bench workspace that runs on the admin's drafts (the dock's Draft toggle, an eval's draft arm) says so, and
    // names itself: the server applies drafts only in a bench workspace.
    ...((options.bench || isBenchDockWorkspace(options.workspaceId)) &&
    contentModeOf(options.workspaceId) === "draft"
      ? { content: "draft", workspaceId: options.workspaceId }
      : {}),
  });
  let resp = await send();
  // The chat is still answering (409 run_running): a Stop or a queued message can arrive a moment before the run's
  // row is closed, so the turn is sent again a few times before the chat says so.
  for (const wait of RUN_RUNNING_RETRY_MS) {
    if (resp.status !== 409) break;
    const code = await resp
      .clone()
      .json()
      .then((j: unknown) => (j && typeof j === "object" ? (j as { error?: unknown }).error : null))
      .catch(() => null);
    if (code !== "run_running") break;
    await delay(wait, signal);
    if (signal.aborted || hold.stopping) throw new MoeNotStartedError();
    resp = await send();
  }

  // The token was refused (it expired between Clerk's cache and the server, as on a long bench run in one tab): ask
  // Clerk for a new one and send the turn ONCE more. The server refused it before starting anything. A token the
  // caller supplied is not replaced.
  if (resp.status === 401 && !options.token && !signal.aborted) {
    const renewed = await getActiveClerkToken({ fresh: true });
    if (renewed && renewed !== bearer) {
      headers = { ...headers, Authorization: `Bearer ${renewed}` };
      resp = await send();
    }
  }

  if (!resp.ok || !resp.body) {
    // Sprint 17.6.3b — 429 path produces a typed MoeRateLimitError
    // so the chat surface can render a humane message (daily-cap vs
    // per-minute) instead of the opaque error code. Other failure
    // codes fall through to the generic Error path below.
    if (resp.status === 429) {
      throw await parseRateLimitResponse(resp);
    }
    // The sign-in lapsed: the chat says so instead of "couldn't complete".
    if (resp.status === 401) throw new Error(MOE_SIGNED_OUT);
    let detail = `${resp.status} ${resp.statusText}`;
    if (resp.status === 413) detail = "payload_too_large";
    try {
      const j = await resp.json();
      if (j && typeof j === "object" && "error" in j) {
        detail = String((j as { error: string }).error);
        // A company's shared balance (launch A-N5): not set up, or run out. The chat names the admin to ask, or
        // sends an admin to set it up; the line is already plain (moe-error-messages shows it as it is).
        const companyLine = orgRefusalLine(j);
        if (companyLine) detail = companyLine;
        // K6 — a workspace with more than one person: whose balance is empty, in the Bench's words. No fallback.
        const payLine = payRefusalLine(j);
        if (payLine) detail = payLine;
        // A refused request says which limit it broke ("invalid_request" + "too_many_files"): the chat words each.
        const reason = (j as { reason?: unknown }).reason;
        if (detail === "invalid_request" && typeof reason === "string" && reason !== "other")
          detail = `invalid_request:${reason}`;
      }
    } catch {
      /* ignore */
    }
    throw new Error(detail);
  }

  // Consume the POST stream. If it drops mid-run (no terminal event seen)
  // and we weren't aborted, reconnect to the read-only resume route and
  // keep streaming the SAME run from where we left off (Inc 8.7-web).
  const ctx: StreamCtx = {
    lastEventId: 0,
    seenTerminal: false,
    runId: undefined,
    roundId: undefined,
    gapSignalled: false,
    isResume: false,
    zeroFrameGiveUp: false,
    runEnded: false,
  };
  await consumeSseStream(resp.body, options, signal, ctx);
  if (!ctx.seenTerminal && !signal.aborted && ctx.runId) {
    await resumeLoop(options, signal, ctx);
  }
  // Abnormal end: the stream dropped with no terminal frame and resume didn't
  // recover it (disabled / run gone / exhausted), and the user didn't cancel.
  // Surface it so the caller leaves its streaming state — restoring the
  // pre-resume guarantee (a drop used to reject → onError) that the new
  // network-drop swallow in consumeSseStream would otherwise erase.
  if (!ctx.seenTerminal && !signal.aborted) {
    throw new MoeStreamInterruptedError(interruptionReason(ctx));
  }
}

/**
 * Mutable cursor shared across the POST stream and any resume reconnects.
 * `lastEventId` is the monotonic SSE id (8.6a seam) we've fully processed —
 * the Last-Event-ID we hand the resume route so it replays only what we
 * missed. `seenTerminal` short-circuits resume once the run has ended.
 */
interface StreamCtx {
  lastEventId: number;
  seenTerminal: boolean;
  runId: string | undefined;
  /**
   * The turn this stream follows: the `roundId` of the first frame (on a POST, `run:started`). Every frame carries
   * its turn's roundId and every turn numbers its frames from 1, so a frame of another turn is dropped before it can
   * touch the cursor, the terminal state or the bubble (defect B, 4 Nov 2026: a replay of an older turn showed
   * that turn's answer under the new message). Also sent to /resume so it replays this turn.
   */
  roundId: string | undefined;
  gapSignalled: boolean;
  /**
   * Issue #11 — true on any ctx used for a `/resume` connection (cold-resume
   * from a reload, or the live path's own post-drop reconnect). The gap-check
   * guard normally requires `lastEventId > 0` (a fresh POST's first frame is
   * reliably id=1 — see sse-writer.ts's per-turn `eventSeq` starting at 0 —
   * so that guard was never load-bearing there). A cold-resume seeded from
   * `fromFrameId === 0` (no persisted round yet) ALSO starts at lastEventId=0
   * but has no such guarantee — the run may already have emitted frames
   * server-side that never reached this client. `isResume` lets the guard
   * fire on that first frame too, closing the blind spot instead of
   * exempting it.
   */
  isResume: boolean;
  /**
   * Issue #11 (cause 2) — set when resumeLoop reconnects successfully but
   * delivers zero new frames and gives up, with no terminal frame ever seen.
   * Threaded into MoeStreamInterruptedError's `reason` so the caller can
   * route this specific, information-free give-up away from the generic
   * "interrupted, resend" framing (see onResumeUncertain's doc comment).
   */
  zeroFrameGiveUp: boolean;
  /**
   * Set with `zeroFrameGiveUp` when the run itself was asked and has ended on
   * the server (completed / errored / aborted): its saved thread holds the
   * answer, so the give-up is not an unknown loss.
   */
  runEnded: boolean;
}

/** Why a stream that never saw its terminal frame gave up, for MoeStreamInterruptedError. */
function interruptionReason(ctx: StreamCtx): MoeStreamInterruptedError["reason"] {
  if (ctx.runEnded) return "run_ended";
  return ctx.zeroFrameGiveUp ? "resume_exhausted" : undefined;
}

const TERMINAL_EVENT_TYPES = new Set<string>(["run:completed", "run:errored"]);

/** Bounded reconnect attempts that made forward progress before dropping again. */
const MAX_RESUME_ATTEMPTS = 5;
/** Backoff between reconnect attempts (ms). */
const RESUME_BACKOFF_MS = 1500;
/** Longest wait between re-attaches to a run that is still working but had nothing new (doubles up to this). */
const RUNNING_BACKOFF_MAX_MS = 15_000;
/**
 * How long to keep re-attaching to a run that still says "running". A run cannot outlive the API's one-hour
 * request limit (nor its one-hour resume buffer), so past this a "running" row is stale.
 */
const RUNNING_REATTACH_MAX_MS = 60 * 60_000;

/**
 * Ask the run itself whether it is still working, through the thread endpoint the chat already reads
 * (GET /workspaces/:id/moe/runs/:runId). "unknown" on any failure: the caller keeps today's give-up.
 */
async function fetchRunStatus(
  base: string,
  workspaceId: string,
  runId: string,
  headers: Record<string, string>,
  signal: AbortSignal
): Promise<"running" | "ended" | "unknown"> {
  try {
    const resp = await fetch(`${base}/workspaces/${workspaceId}/moe/runs/${runId}`, {
      method: "GET",
      signal,
      headers,
      credentials: "include",
    });
    if (!resp.ok) return "unknown";
    const body = (await resp.json()) as { run?: { status?: unknown } } | null;
    const status = body?.run?.status;
    if (status === "running") return "running";
    if (status === "completed" || status === "errored" || status === "aborted") return "ended";
    return "unknown";
  } catch {
    return "unknown";
  }
}

/** Abort-aware delay used between reconnect attempts. */
function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        resolve();
      },
      { once: true }
    );
  });
}

/**
 * Parse one SSE frame, dedupe + gap-check off the `id:` seam, then dispatch.
 * Returns true iff a `data:` frame was dispatched (keepalive comments → false).
 * Frames with no `id:` (e.g. test fixtures, comments) still dispatch — the id
 * machinery is purely additive.
 */
function handleFrame(frame: string, options: MoeRunEvents, ctx: StreamCtx): boolean {
  let id: number | undefined;
  let dataPayload: string | undefined;
  for (const l of frame.split("\n")) {
    if (l.startsWith("id:")) {
      const n = Number(l.slice(3).trim());
      if (Number.isFinite(n)) id = n;
    } else if (l.startsWith("data: ")) {
      dataPayload = l.slice("data: ".length).trim();
    }
  }
  if (!dataPayload) return false; // comment / keepalive ping
  // Dedupe: skip anything at/under the cursor (resume overlap belt-and-suspenders;
  // the server already filters seq > Last-Event-ID, but a client-side guard keeps
  // the non-idempotent dispatch safe if the seam ever overlaps).
  if (id !== undefined && id <= ctx.lastEventId) return false;
  let event: Record<string, unknown>;
  try {
    event = JSON.parse(dataPayload);
  } catch {
    return false; // malformed frame — skip, don't kill the run
  }
  // Another turn's frame: drop it without moving the cursor (its ids belong to that turn's numbering) and without
  // the gap check, the terminal state or dispatch. The server replays only one turn's stream; this is the guard.
  const frameRound = typeof event.roundId === "string" ? event.roundId : undefined;
  if (frameRound !== undefined) {
    if (ctx.roundId === undefined) ctx.roundId = frameRound;
    else if (frameRound !== ctx.roundId) return false;
  }
  // Gap: a jump in id ⇒ frames were MAXLEN-trimmed before we read them, so the
  // streamed answer is INCOMPLETE. Signal once; the complete answer is persisted.
  // Issue #11 — `ctx.lastEventId > 0` alone exempted a cold-resume seeded from
  // fromFrameId=0 (no persisted round yet): its ctx also starts at 0, but
  // unlike a genuinely fresh POST (whose first frame is reliably id=1 — see
  // sse-writer.ts's per-turn eventSeq), a resume from an unknown baseline has
  // no such guarantee. `ctx.isResume` extends the check to that first frame
  // too instead of silently exempting it.
  if (
    id !== undefined &&
    (ctx.lastEventId > 0 || ctx.isResume) &&
    id > ctx.lastEventId + 1 &&
    !ctx.gapSignalled
  ) {
    ctx.gapSignalled = true;
    options.onStreamGap?.({ fromId: ctx.lastEventId, toId: id });
  }
  // Capture run id + terminal state BEFORE dispatch so the resume decision is
  // made on the authoritative wire signal, not on a caller side effect.
  const type = typeof event.type === "string" ? event.type : "";
  if (type === "run:started" && typeof event.runId === "string") ctx.runId = event.runId;
  if (TERMINAL_EVENT_TYPES.has(type)) ctx.seenTerminal = true;
  if (id !== undefined) ctx.lastEventId = id;
  try {
    dispatch(event, options);
  } catch {
    // A malformed frame shouldn't kill the whole run — skip it.
  }
  return true;
}

/**
 * Read an SSE body to completion, dispatching each frame. Returns the number
 * of `data:` frames dispatched (so the resume loop can tell a productive
 * reconnect from an empty one). Swallows a network-drop read error (the
 * caller decides whether to resume); re-throws only a user-abort so the
 * top-level `runMoe` catch can treat it as the expected cancel.
 */
async function consumeSseStream(
  body: ReadableStream<Uint8Array>,
  options: MoeRunEvents,
  signal: AbortSignal,
  ctx: StreamCtx
): Promise<number> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let delivered = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      // SSE frames are separated by double-newline. Parse as many complete
      // frames as the buffer contains, leave the tail for the next iteration.
      let idx: number;
      while ((idx = buffer.indexOf("\n\n")) !== -1) {
        const frame = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        if (handleFrame(frame, options, ctx)) delivered += 1;
      }
    }
  } catch (err) {
    // User-initiated cancel propagates so runMoe's catch ignores it (and no
    // resume fires). A network drop is swallowed → the caller may resume.
    if (err instanceof DOMException && err.name === "AbortError") throw err;
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* already closed */
    }
  }
  return delivered;
}

/**
 * Reconnect to the read-only resume route and keep streaming the run to its
 * terminal frame after the POST stream dropped. Billing-neutral: the resume
 * route only re-sends already-emitted, already-billed frames. Gives up
 * gracefully (no error surfaced — matches the pre-resume client) when resume
 * is unavailable (503, server flag off), the run isn't found (404), or a
 * reconnect attempt makes zero forward progress AND the run, when asked, is
 * no longer running (or can't be asked). While the run still says "running",
 * it keeps re-attaching with backoff instead.
 */
/**
 * Inc 8.7-web-2 / PR3b — cold-resume entrypoint. Open the read-only /resume
 * route for an EXISTING runId from a seam cursor, with NO POST (the run is
 * already generating server-side under grace keep-alive). Reuses resumeLoop
 * so the reconnect / dedup / bounded-retry logic is identical to an
 * in-process drop recovery; the only difference is the cursor is seeded from
 * the run's persisted `last_persisted_frame_id` (PR3a) instead of a
 * live-consumed id. Connecting a reader marks the producer's watch key
 * (grace.markReader) so it stands down its abort deadline and finishes the
 * run. `sessionId` carries the runId to resume.
 */
async function resumeOnlyImpl(
  options: RunMoeOptions,
  signal: AbortSignal,
  fromFrameId: number
): Promise<void> {
  // Nothing to resume without a runId. (Defensive — the caller always sets it.)
  if (!options.sessionId) return;
  // `fromFrameId` is the seam: the id of the last persisted round's FINAL
  // frame (INCLUSIVE). Seeding ctx.lastEventId to it means both the route
  // (replays seq > Last-Event-ID) and the client dedup (skips id <= cursor)
  // EXCLUDE that frame and everything before it — the completed rounds the
  // transcript hydrate already restored — and stream only id > seam.
  const ctx: StreamCtx = {
    lastEventId: fromFrameId > 0 ? fromFrameId : 0,
    seenTerminal: false,
    runId: options.sessionId,
    // Unknown until the first frame: the resume route then serves the run's current turn, and that turn is locked in.
    roundId: undefined,
    gapSignalled: false,
    isResume: true,
    zeroFrameGiveUp: false,
    runEnded: false,
  };
  await resumeLoop(options, signal, ctx);
  // Resume exhausted (503 flag-off / 404 / zero-frame / bounded retries)
  // without a terminal frame and not aborted: surface it so the caller leaves
  // its streaming state + offers "reload to view" — same contract as the
  // POST path's abnormal-end throw.
  if (!ctx.seenTerminal && !signal.aborted) {
    throw new MoeStreamInterruptedError(interruptionReason(ctx));
  }
}

async function resumeLoop(
  options: RunMoeOptions,
  signal: AbortSignal,
  ctx: StreamCtx
): Promise<void> {
  // Issue #11 — belt-and-suspenders: any ctx that reaches resumeLoop is, by
  // definition, about to connect to /resume. Setting it here too (in
  // addition to resumeOnlyImpl's explicit seed) means the gap guard is
  // correct even for a hypothetical future caller that forgets to seed it.
  ctx.isResume = true;
  const base = options.apiBase || process.env.NEXT_PUBLIC_API_URL || "";
  // Reconnects that ended without the run's end (bounded), every resume stream opened (the "Reconnecting (n)"
  // count), and the still-running re-attach window + backoff. A run that is still working is not bounded by
  // MAX_RESUME_ATTEMPTS: it is followed until it ends, within RUNNING_REATTACH_MAX_MS.
  let attempt = 0;
  let opened = 0;
  let runningSince: number | null = null;
  let runningBackoffMs = RESUME_BACKOFF_MS;
  // A 401 on a resume asks Clerk for a new token once before giving up.
  let renewResume = false;
  let renewedOnce = false;
  while (attempt < MAX_RESUME_ATTEMPTS) {
    if (signal.aborted || ctx.seenTerminal || !ctx.runId) return;

    const bearer = options.token ?? (await getActiveClerkToken({ fresh: renewResume })) ?? "";
    renewResume = false;
    const auth: Record<string, string> = {};
    if (bearer) auth.Authorization = `Bearer ${bearer}`;
    const headers: Record<string, string> = { ...auth };
    // The monotonic id we've fully processed — the resume route replays only
    // what we missed (seq > Last-Event-ID).
    if (ctx.lastEventId > 0) headers["Last-Event-ID"] = String(ctx.lastEventId);

    // The turn we follow, so the route replays that turn's stream (unknown on a cold resume before its first frame).
    const turn = ctx.roundId ? `?roundId=${encodeURIComponent(ctx.roundId)}` : "";
    let resp: Response;
    try {
      resp = await fetch(
        `${base}/workspaces/${options.workspaceId}/moe/run/${ctx.runId}/resume${turn}`,
        {
          method: "GET",
          signal,
          headers,
          credentials: "include",
        }
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      attempt += 1;
      await delay(RESUME_BACKOFF_MS, signal); // transient network error reaching resume
      continue;
    }

    // 503 = resume disabled (server flag off) · 404 = run not found/owned ·
    // any other non-OK = give up gracefully (the run completes server-side).
    // NOTE: announce "Reconnecting…" ONLY now that a real resume stream has
    // opened — never on a doomed 503 (flag off), so the status can't outlive
    // the run (the interruption surfaced above clears it on give-up anyway).
    if (resp.status === 401 && !options.token && !renewedOnce) {
      renewedOnce = true;
      renewResume = true;
      continue;
    }
    if (!resp.ok || !resp.body) return;
    opened += 1;
    options.onReconnecting?.(opened);

    const delivered = await consumeSseStream(resp.body, options, signal, ctx);
    if (ctx.seenTerminal || signal.aborted) return;
    if (delivered === 0) {
      // Zero new frames does NOT by itself mean the run is done: a stream the
      // server could not keep following ends exactly like one that is caught
      // up. Ask the run. Still working → keep re-attaching (the caller stays
      // in its streaming state, nothing is flagged). Ended → its saved thread
      // is the answer ("run_ended"). Unknown → today's give-up (Issue #11
      // cause 2: no id here to have detected a gap off of, so the caller must
      // not treat this as a generic interruption).
      const status = await fetchRunStatus(base, options.workspaceId, ctx.runId, auth, signal);
      if (signal.aborted) return;
      if (status === "running") {
        runningSince ??= Date.now();
        if (Date.now() - runningSince < RUNNING_REATTACH_MAX_MS) {
          await delay(runningBackoffMs, signal);
          runningBackoffMs = Math.min(runningBackoffMs * 2, RUNNING_BACKOFF_MAX_MS);
          continue;
        }
      } else if (status === "ended") {
        ctx.runEnded = true;
      }
      ctx.zeroFrameGiveUp = true;
      return;
    }
    // Made progress but dropped again — reconnect (bounded).
    runningSince = null;
    runningBackoffMs = RESUME_BACKOFF_MS;
    attempt += 1;
    await delay(RESUME_BACKOFF_MS, signal);
  }
}

/** C3 — who asked, when the spawned block answers an ask from the canvas (kept with its geometry, live and on reload). */
function askOf(geo: unknown): { ask?: { askedBy: string } } {
  const ask = (geo as { ask?: { askedBy?: unknown } } | undefined)?.ask;
  return typeof ask?.askedBy === "string" && ask.askedBy ? { ask: { askedBy: ask.askedBy } } : {};
}

function dispatch(event: Record<string, unknown>, opts: MoeRunEvents) {
  opts.onFrame?.(event);
  const type = event.type as string | undefined;
  switch (type) {
    case "run:started":
      opts.onRunStarted?.(String(event.runId ?? ""));
      return;
    case "run:ack":
      if (typeof event.text === "string" && event.text.trim()) {
        opts.onAck?.({ text: event.text.trim() });
      }
      return;
    case MOE_RUN_ESTIMATE_EVENT: {
      const estimate = runEstimateSchema.safeParse(event);
      if (estimate.success) opts.onEstimate?.(estimate.data);
      return;
    }
    case "run:completed":
      opts.onRunCompleted?.({
        runId: String(event.runId ?? ""),
        stopReason: (event.stopReason as string | null | undefined) ?? null,
        sources: (event.sources as Source[] | undefined) ?? [],
        fallbackUsed: Boolean(event.fallback_used ?? event.fallbackUsed ?? false),
        ...(typeof event.assistantMessageId === "string" && event.assistantMessageId
          ? { assistantMessageId: event.assistantMessageId }
          : {}),
      });
      return;
    case "run:errored":
      opts.onError?.(String(event.error ?? "unknown error"));
      return;
    case "text":
      opts.onText?.(String(event.content ?? ""));
      return;
    case "tool_call:completed":
      opts.onToolCall?.({
        name: String(event.name ?? ""),
        tool_use_id: String(event.tool_use_id ?? ""),
        input: event.input,
        output: event.output,
        latency_ms: typeof event.latency_ms === "number" ? event.latency_ms : undefined,
      });
      return;

    // A step of the run, read defensively (an older server sends no stepId/kind).
    case MOE_ACTIVITY_EVENT:
      opts.onActivity?.(parseActivityFrame(event));
      return;

    case MOE_ACTIVITY_PHRASED_EVENT: {
      const phrased = parseActivityPhrased(event);
      if (phrased) opts.onActivityPhrased?.(phrased);
      return;
    }

    case MOE_RUN_SUMMARY_EVENT: {
      const summary = parseRunSummary(event);
      if (summary) opts.onRunSummary?.(summary);
      return;
    }

    // Phase 1c — citation grounding labels. Normalize defensively + filter to
    // valid entries so a malformed frame can't throw.
    case CITATIONS_LABELED_EVENT: {
      const raw = Array.isArray(event.labels) ? event.labels : [];
      const labels = raw
        .map((l) => l as { toolUseId?: unknown; label?: unknown })
        .filter(
          (l): l is { toolUseId: string; label: "grounded" | "partial" | "inferred" } =>
            typeof l.toolUseId === "string" &&
            (l.label === "grounded" || l.label === "partial" || l.label === "inferred")
        );
      opts.onCitationsLabeled?.({
        type: CITATIONS_LABELED_EVENT,
        runId: String(event.runId ?? ""),
        labels,
      });
      return;
    }

    // Credit lifecycle (PR-2). Defensive numeric coercion so a malformed
    // frame can't throw; callers that don't wire the handler no-op.
    case CREDIT_WARNING_EVENT:
      opts.onCreditWarning?.({
        type: CREDIT_WARNING_EVENT,
        runId: String(event.runId ?? ""),
        balanceCredits: typeof event.balanceCredits === "number" ? event.balanceCredits : 0,
        reason: "low_balance",
      });
      return;

    // Item E — actuals-only spend receipt. Defensive coercion mirrors the
    // credit frames; balanceAfter may be null (no fresh balance to report).
    case SPEND_SETTLED_EVENT:
      opts.onSpendSettled?.({
        type: SPEND_SETTLED_EVENT,
        runId: String(event.runId ?? ""),
        spentCredits: typeof event.spentCredits === "number" ? event.spentCredits : 0,
        balanceAfter: typeof event.balanceAfter === "number" ? event.balanceAfter : null,
        balanceUsd:
          typeof event.balanceUsd === "number" && Number.isFinite(event.balanceUsd)
            ? event.balanceUsd
            : null,
      });
      return;

    // 2026-05-14 — Moe canvas write-back. Emitted by the
    // `spawn_canvas_block` registry tool. The web handler maps the
    // server's pre-minted block id + per-type content into a
    // CanvasBlock and pushes it through the canvas store. Closes the
    // UX bug where Moe promised "I'll put X on the canvas" without
    // any backing tool. See `skill-event-canvas-handlers.ts`.
    case "canvas:block-spawned": {
      const blockType = event.blockType;
      // 2026-05-29 fix — `"image"` was missing from this allow-list.
      // When `generate_image` shipped (2026-05-21) the payload type
      // (`CanvasBlockSpawnedPayload.blockType`) and the canvas builder
      // (`buildCanvasBlockFromSpawnEvent`) were both updated for
      // `"image"`, but THIS narrowing guard — written for the original
      // text/table/note `spawn_canvas_block` — was not. Result: every
      // `generate_image` event was silently dropped here before reaching
      // the builder, so Moe truthfully reported "image added" while the
      // client threw the event away and nothing rendered on the canvas.
      if (
        blockType !== "text" &&
        blockType !== "table" &&
        blockType !== "note" &&
        blockType !== "image" &&
        // C4 — a chart Moe drew from a table (place_on_canvas, kind chart).
        blockType !== "chart"
      ) {
        return;
      }
      const geo = event.geometry as
        | { x?: unknown; y?: unknown; width?: unknown; height?: unknown }
        | undefined;
      opts.onCanvasBlockSpawned?.({
        blockId: String(event.blockId ?? ""),
        blockType,
        title: typeof event.title === "string" ? event.title : undefined,
        content: (event.content as Record<string, unknown>) ?? {},
        geometry: {
          x: typeof geo?.x === "number" ? geo.x : 240,
          y: typeof geo?.y === "number" ? geo.y : 240,
          width: typeof geo?.width === "number" ? geo.width : 480,
          height: typeof geo?.height === "number" ? geo.height : 240,
        },
        createdAt: String(event.createdAt ?? new Date().toISOString()),
        sessionId: typeof event.sessionId === "string" ? event.sessionId : undefined,
        sourceMessageSequenceNum:
          typeof event.sourceMessageSequenceNum === "number"
            ? event.sourceMessageSequenceNum
            : undefined,
        nearBlockId:
          typeof (geo as { nearBlockId?: unknown } | undefined)?.nearBlockId === "string"
            ? (geo as { nearBlockId: string }).nearBlockId
            : undefined,
        ...askOf(geo),
        ...(typeof event.roundId === "string" ? { roundId: event.roundId } : {}),
      });
      return;
    }

    // C2 — Moe changed a block already on the canvas.
    case "canvas:block-changed": {
      const action = event.action;
      if (action !== "edit" && action !== "move" && action !== "remove") return;
      if (typeof event.blockId !== "string" || !event.blockId) return;
      opts.onCanvasBlockChanged?.({
        blockId: event.blockId,
        action,
        blockType: typeof event.blockType === "string" ? event.blockType : "",
        expectHash: typeof event.expectHash === "string" ? event.expectHash : null,
        title: typeof event.title === "string" ? event.title : undefined,
        content:
          event.content && typeof event.content === "object"
            ? (event.content as Record<string, unknown>)
            : undefined,
        nearBlockId: typeof event.nearBlockId === "string" ? event.nearBlockId : undefined,
        sessionId: typeof event.sessionId === "string" ? event.sessionId : undefined,
        sourceMessageSequenceNum:
          typeof event.sourceMessageSequenceNum === "number"
            ? event.sourceMessageSequenceNum
            : undefined,
        ...(typeof event.roundId === "string" ? { roundId: event.roundId } : {}),
        ...(typeof event.confirmId === "string" ? { confirmId: event.confirmId } : {}),
      });
      return;
    }

    default:
      // Unknown event type — silently ignore so new server events
      // don't break older clients.
      return;
  }
}
