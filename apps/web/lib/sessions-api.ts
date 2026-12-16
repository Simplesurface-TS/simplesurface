"use client";

/**
 * Sprint 8 — client wrappers for the moe-runs endpoints.
 *
 *   GET    /workspaces/:wsid/moe/runs?limit=20&offset=0
 *   GET    /workspaces/:wsid/moe/runs/:runId
 *   DELETE /workspaces/:wsid/moe/runs/:runId
 *
 * Shapes mirror the server's serializer exactly (snake_case in the
 * wire shape) so the UI doesn't need a separate mapping pass.
 */

import type { Filing } from "@simplesurface/shared";
import { apiFetch } from "./api";
import type { MessageSegment } from "@/components/workspace/moe-prompt";
import type { CanvasBlockSpawnedPayload } from "./moe-run";

export interface SessionSummary {
  id: string;
  title: string;
  status: "running" | "completed" | "errored" | "aborted";
  started_at: string;
  last_message_at: string;
  ended_at: string | null;
  /**
   * Issue #35 — `total_credits_billed` is a Sprint 8 token-total
   * accumulator, NOT real credits (its server-side updates sum raw
   * input+output+cache-creation tokens, never converted). Kept for
   * internal/back-compat reference only — never render it.
   */
  total_credits_billed: number;
  /**
   * Money M2: what this chat cost, in US dollars, from the ledger's own record: its charged turns and filings at their
   * exact amounts, plus what its file and workflow jobs charged. History and the "this chat" footer read it. 0 on an
   * account that is never charged.
   */
  spent_usd: number;
  fallback_used: boolean;
  stop_reason: string | null;
  message_count: number;
  /**
   * Issue #29 — cheap legibility signals so the history list stops
   * underselling a Plan Mode run as "N msgs" when it actually gathered
   * dozens of sources across staged research. `source_count` and
   * `has_plan` are computed by the same GROUP BY/EXISTS pattern as
   * `message_count`, indexed, no extra roundtrip cost at this row scale.
   */
  source_count: number;
  has_plan: boolean;
  /**
   * Inc 8.7-web-2 / PR3 — cold-resume seam cursor (the run's
   * last_persisted_frame_id). On reload of a `running` run, the client opens
   * /resume with this as Last-Event-ID so already-hydrated completed rounds
   * aren't re-streamed. NULL = no completed round yet (resume from start).
   */
  last_persisted_frame_id: number | null;
  from_template?: boolean;
  template_imported_at?: string | null;
  /**
   * Item G — which model this conversation ran on. `model_id` is the canonical
   * registry id (null = platform default); `model_label` is its display name.
   * Absent on older cached rows; the UI shows the chip only when a label is
   * present (a non-default model was explicitly selected).
   */
  model_id?: string | null;
  model_label?: string | null;
  /** The conversation's agent (null = default Moe). */
  agent_id?: string | null;
  /** The tier the conversation runs on ("casual" | "serious"); null or absent = not recorded. */
  tier?: "casual" | "serious" | null;
  /**
   * Fork lineage (migration 0108). Non-null ⇒ this run is a "side thread"
   * forked from `forked_from_run_id` at that parent's message
   * `forked_at_sequence`. The sessions panel nests it under its parent and
   * the chat shows a "Side thread from turn N" breadcrumb. Absent on older
   * cached rows.
   */
  forked_from_run_id?: string | null;
  forked_at_sequence?: number | null;
}

export interface StoredToolCall {
  tool_use_id: string;
  name: string;
  status: "completed" | "errored";
  input?: unknown;
  output?: unknown;
  error?: string;
  latency_ms?: number;
}

export interface SessionMessage {
  id: string;
  role: "user" | "assistant";
  segments: MessageSegment[];
  tool_calls: StoredToolCall[];
  sequence_num: number;
  created_at: string;
  /**
   * Issue #3 — this round's identity (moe_messages.round_id), null for a
   * user message, a pre-migration row, or a row written in the brief
   * mixed-version window right after the migration lands. A cold-resume
   * treats any of those the same way: identity unavailable, fall back to
   * today's positional heuristic.
   */
  round_id: string | null;
}

/**
 * Issue #7 — a single quoted stage under a `SessionRunPlan`, mirroring
 * `moe_run_plan_stages`. `result_summary` / `ended_at` are null until the
 * stage closes; a stage with `status: "running"` and no `ended_at` at hydrate
 * time is one whose closing round never reached `persistAssistantRound`
 * (interrupted) — see `findTrailingOpenStage` in moe-prompt.tsx.
 */
export interface SessionRunPlanStage {
  id: string;
  stage_index: number;
  title: string;
  objective: string;
  status: "pending" | "running" | "completed" | "skipped" | "stopped";
  quote_credits: number;
  spent_credits: number;
  result_summary: {
    findings: { text: string; sourceIds: string[] }[];
    sourceIds: string[];
    artifactIds: string[];
    overran: boolean;
  } | null;
  started_at: string | null;
  ended_at: string | null;
}

/**
 * Issue #7 — the durable source the scoping-proposal / stage-checkpoint cards
 * hydrate from, mirroring `moe_run_plans`. A run can have more than one over
 * its lifetime (a plan reaches a terminal status, then a fresh recon proposes
 * a new one); `plans` on `SessionDetail` returns all of them, oldest first.
 */
export interface SessionRunPlan {
  id: string;
  status: "proposed" | "executing" | "paused" | "completed" | "abandoned";
  current_stage_index: number;
  /** BuiltProposal snapshot + reconCredits — see moe-runs.ts's GET handler. */
  proposal: {
    findings: { text: string; sourceIds: string[] }[];
    gaps: { text: string; kind: "findable" | "constructed" }[];
    stages: { stageIndex: number; title: string; objective: string; quoteCredits: number }[];
    reconCredits: number;
  };
  created_at: string;
  stages: SessionRunPlanStage[];
}

/**
 * One rewind of the chat ("Roll back to here"), as GET /moe/runs/:id returns it: where it sits, what it took out,
 * what it kept (the report changes Moe made from the rewound messages, and files still being made from them).
 */
export interface SessionRewind {
  rewindId: string;
  /** The last sequence number kept: the strip sits after the messages up to here. */
  afterSeq: number;
  /** Questions and answers it took out of the chat. */
  messageCount: number;
  /** Report changes from the rewound messages still in the report; the strip offers their Undo. */
  keptFilings: Filing[];
  /** Files from the rewound messages still being made: they will arrive in Files. */
  filesInProgress: { jobId: string; format: string }[];
  /** "Undo rewind" is offered: the newest rewind, with nothing said since. */
  canUndo: boolean;
}

export interface SessionDetail {
  // Issue #29's source_count/has_plan are list-endpoint-only additions
  // (serializeRun, shared by both routes, doesn't compute them — only the
  // list handler's extra GROUP BY/EXISTS queries do) — omitted here so the
  // type matches what this endpoint actually returns.
  run: Omit<SessionSummary, "message_count" | "source_count" | "has_plan">;
  messages: SessionMessage[];
  plans: SessionRunPlan[];
  /** The chat's rewinds, oldest first; absent from an older API. */
  rewinds?: SessionRewind[];
}

export interface SessionsListResponse {
  /** Top-level conversations only (forks are nested below). */
  runs: SessionSummary[];
  /**
   * Side threads (forks + their descendants) grouped by parent run id. Each
   * list is ordered by divergence point then age. Keys are ids that appear
   * either in `runs` or nested elsewhere in this map (a promoted chain).
   */
  side_threads: Record<string, SessionSummary[]>;
  limit: number;
  offset: number;
}

export function fetchSessions(
  workspaceId: string,
  opts: { limit?: number; offset?: number } = {}
): Promise<SessionsListResponse> {
  const qs = new URLSearchParams();
  if (opts.limit !== undefined) qs.set("limit", String(opts.limit));
  if (opts.offset !== undefined) qs.set("offset", String(opts.offset));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return apiFetch<SessionsListResponse>(`/workspaces/${workspaceId}/moe/runs${suffix}`);
}

/** Response from POST /workspaces/:wsid/moe/runs/:runId/fork. */
export interface ForkSessionResponse {
  run: SessionSummary;
  copied_message_count: number;
  copied_source_count: number;
  copied_citation_count: number;
  forked_at_sequence: number;
  promoted: boolean;
}

/**
 * "Try a different angle" / assistant handoff — fork a conversation at
 * `atSequenceNum` (a large number = the latest turn; the server clamps).
 * `agentId`/`modelId` switch the assistant; `promoteToMain` makes the fork
 * the canonical thread (the handoff shape).
 */
export function forkSession(
  workspaceId: string,
  runId: string,
  body: {
    /** A sequence number to copy up to; or `atMessageId`. */
    atSequenceNum?: number;
    /** "Branch from here": the message to branch after (the server copies up to the end of its turn). */
    atMessageId?: string;
    agentId?: string | null;
    modelId?: string | null;
    promoteToMain?: boolean;
  }
): Promise<ForkSessionResponse> {
  return apiFetch<ForkSessionResponse>(`/workspaces/${workspaceId}/moe/runs/${runId}/fork`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** "Make this the main thread" — promote a fork so it is canonical. */
export function promoteMainThread(
  workspaceId: string,
  runId: string
): Promise<{ run: SessionSummary; demoted_run_id: string | null; already_main: boolean }> {
  return apiFetch<{ run: SessionSummary; demoted_run_id: string | null; already_main: boolean }>(
    `/workspaces/${workspaceId}/moe/runs/${runId}/promote-main`,
    { method: "POST" }
  );
}

/** "Roll back to here": the messages after this answer's turn leave the chat (report changes and files stay). */
export function rewindSession(
  workspaceId: string,
  runId: string,
  afterMessageId: string
): Promise<{ rewind_id: string; hidden_count: number; declined_offer_count: number }> {
  return apiFetch(`/workspaces/${workspaceId}/moe/runs/${runId}/rewind`, {
    method: "POST",
    body: JSON.stringify({ afterMessageId }),
  });
}

/** "Undo rewind": the messages one rewind took out come back. */
export function undoRewindSession(
  workspaceId: string,
  runId: string,
  rewindId: string
): Promise<{ restored_count: number; reopened_offer_count: number }> {
  return apiFetch(`/workspaces/${workspaceId}/moe/runs/${runId}/rewind/undo`, {
    method: "POST",
    body: JSON.stringify({ rewindId }),
  });
}

export function fetchSessionDetail(workspaceId: string, runId: string): Promise<SessionDetail> {
  return apiFetch<SessionDetail>(`/workspaces/${workspaceId}/moe/runs/${runId}`);
}

export function deleteSession(workspaceId: string, runId: string): Promise<{ deleted: true }> {
  return apiFetch<{ deleted: true }>(`/workspaces/${workspaceId}/moe/runs/${runId}`, {
    method: "DELETE",
  });
}

/**
 * Inc 8.7-web-2 — a run's durable canvas artifacts, reshaped server-side
 * into the SAME SSE payloads the live client consumes so the reload
 * reconcile can feed them through the existing canvas builders.
 */
export interface CanvasArtifactsResponse {
  spawns: CanvasBlockSpawnedPayload[];
}

/**
 * Drain a run's durable canvas artifacts for the reload reconcile (Inc
 * 8.7-web-2 / PR2). Returns null — inert — on ANY failure. The common
 * case is the 503 the endpoint returns while MOE_SSE_RESUME is off (so
 * this is a no-op until the resume flip); it also covers 404 (run gone)
 * and network blips. A drain failure must NEVER break session hydration,
 * so the caller treats null as "nothing to recover".
 */
export async function fetchCanvasArtifacts(
  workspaceId: string,
  runId: string
): Promise<CanvasArtifactsResponse | null> {
  try {
    return await apiFetch<CanvasArtifactsResponse>(
      `/workspaces/${workspaceId}/moe/runs/${runId}/canvas-artifacts`
    );
  } catch {
    return null;
  }
}
