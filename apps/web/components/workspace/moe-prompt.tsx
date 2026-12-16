"use client";

import {
  Fragment,
  type ComponentProps,
  memo,
  useState,
  useRef,
  useEffect,
  useCallback,
  useLayoutEffect,
  useMemo,
} from "react";
import {
  Send,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Square,
  Paperclip,
  PauseCircle,
  Wrench,
  Play,
  X,
  Coins,
  Bot,
  FileText,
  GitBranch,
} from "lucide-react";
import { toast } from "@simplesurface/ui";
import { useShallow } from "zustand/react/shallow";
import Link from "next/link";
// Sprint 35 Phase A: useDockState retired alongside the float chrome.
// Moe is now docked as a flex sibling in the workspace row (see
// components/workspace/moe-panel.tsx); the localStorage-backed
// drag-position state has no consumers post-35.
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { MoeIcon } from "@/components/icons/moe-icon";
// Sprint 29.C.3 / 29.C.4 — Tailwind v4 Preflight strips default UA
// styling off block-level GFM elements (table, pre, ul, ol, blockquote)
// and the prose-class string in this file never replaced the missing
// rules, so those elements landed in chat as run-on un-styled text. The
// shared moeMarkdownComponents map wires each into a styled wrapper
// (broadsheet borders/padding/fonts; copy-as-TSV on tables, copy-raw on
// fenced code). One source of truth; both ReactMarkdown call sites in
// this file consume it.
import { moeMarkdownComponents } from "@/components/markdown/moe-markdown-overrides";
// Sprint 12.5g: MoeActiveContext type-import retired — only
// consumer was runContextSourceRef (gone with create_block).
import { useWorkspaceStore, MOE_PROMPT_HEIGHT_DEFAULTS } from "@/lib/workspace-store";
import { openFeedback } from "@/lib/comms";
import { getActiveClerkToken } from "@/lib/api";
import { useAgents } from "@/lib/agents/use-agents";
import { ResizeHandle } from "@/components/ui/resize-handle";
import { useCanvasStore } from "@/lib/canvas-store";
import { useCommandsStore } from "@/lib/commands-store";
import { addCreatedDocument, useDocumentStore } from "@/lib/document-store";
import { STOPPED_RUN_COPY } from "@/lib/run-status-format";
// Sprint 28.D.E — Moe ribbon (Option B). Replaces the inline 7-element
// flex row with a 4-always-visible + 1-conditional-dot + overflow-menu
// layout. The MoeSpendChip role moved into the ribbon's overflow menu;
// the chip component is no longer mounted from this file.
import { useFollowBottom } from "./use-follow-bottom";
import { HonestAIFooter } from "./honest-ai-footer";
import { CanViewComposer, PayHint, useCollabViewOnly } from "@/components/collab/team";
import {
  balanceOverLine,
  humanizeMoeError,
  moeErrorAction,
  moeErrorHeading,
  moeErrorLink,
  moeErrorRetryable,
  MOE_NOT_STARTED,
  OUT_OF_FUNDS_HEADING,
} from "@/lib/moe-error-messages";
import { useCreditBalance } from "@/lib/use-credit-balance";
import { broadcastCreditsRefresh } from "@/lib/credits-events";
// Sprint 12.5g: getDocumentEditorRef / getEditorRef imports retired
// alongside the write_to_* handler removal. The editor-ref registry
// still exists for non-Moe consumers (e.g. canvas paste-into-doc);
// the import here was Moe-specific and is now unreachable.
import {
  COMMAND_COPY,
  askForBox,
  commandForToken,
  fillAsk,
  isConnectorToolName,
  matchCommands,
  type Command,
  type CommandHave,
  connectorToolName,
  filingSchema,
  readableUploadMimeType,
  RECEIPT_CALL,
  receiptOf,
  thisChatText,
  type TurnReceipt,
} from "@simplesurface/shared";
import type { ConnectorSummary } from "@simplesurface/shared";
import { runMoe } from "@/lib/moe-run";
import { TierSwitch } from "@/components/workspace/tier-switch";
import { isMoeTier, loadLastTier, saveLastTier, type MoeTier } from "@/lib/moe-tier";
import type { ToolCallEvent, MoeAttachmentPayload, RunMoeOptions } from "@/lib/moe-run";
import { MoeToolCards, type ChatToolCall } from "./moe-tool-card";
// Sprint 36C — multimodal Moe input (Phase 1 MVP). Paperclip + paste
// + thumbnail strip + per-image limits. See moe-attachment-strip.tsx
// for the chip-row component; the file-validation + base64-encoding
// helpers live below in this file (close to the only call site).
import { MoeAttachmentStrip, type StagedAttachment } from "./moe-attachment-strip";
import {
  MoeFileChips,
  MOE_FILE_ACCEPT,
  MOE_MAX_FILES,
  MOE_MAX_UPLOAD_BYTES,
  readyDocumentIds,
  tooBigChipText,
  uploadFailureText,
  type StagedFile,
} from "./moe-file-chips";
import type { MoeRateLimitError, RateLimitFlavor } from "@/lib/moe-rate-limit";
// Plain-chat `spawn_canvas_block` → canvas-store bridge. Returns the lean
// `onCanvasBlockSpawned` handler that materializes a text/table/note/image
// block on the canvas in response to the SSE spawn event.
import { useCanvasBlockSpawnHandler } from "@/lib/canvas-block-spawn-handler";
import { changeBlock, moeCanvasBatchKey, recordMoePlacedChart } from "@/lib/moe-canvas-changes";
// H4 — the page tells the turn whether it made Moe's canvas change.
import { reportMoeCanvasOutcome } from "@/lib/moe-canvas-outcome";
import {
  MoeReceipt,
  readStoppedReceipt,
  receiptFromToolCalls,
} from "@/components/moe/receipt/moe-receipt";
import {
  CanvasAskLine,
  splitCanvasAskSegments,
  type CanvasAskOf,
} from "@/components/moe/canvas-ask-line";
// Sprint 12.5g: CreateBlockPayload + OnlyOfficeStep type imports
// dropped — the only consumers were the create_block / write_to_*
// handlers retired with the registry-side tool removal.
import type { AnswerReplies, RunEstimate, Source } from "@simplesurface/shared";
import type {
  MoeCitationLabel,
  CitationsLabeledSseEvent,
  CreditWarningSseEvent,
  SpendSettledSseEvent,
} from "@simplesurface/shared";
// Sprint 5 inline-citations wiring.
import { useSourcesStore } from "@/lib/sources-store";
// Sprint 12.5g: postCitationEdges retired — was wired to record
// (source → block) edges when create_block fired. Cite-only flows
// don't need it; the cite tool's executor persists its own edges.
import type { SessionSource } from "@/lib/sources-api";
import { putChatAnswerOnCanvas, putPictureOnCanvas, showBlocks } from "@/lib/moe-canvas";
import { MoePutOnCanvasButton } from "./moe-put-on-canvas-button";
import { MoeDocumentCard } from "./moe-document-card";
import { copyAnswerToClipboard } from "@/lib/moe-copy";
import { CitationGroup, type CitedPassage, type CiteItem } from "@/components/moe/citation-marker";
import { TRAILING_CITE_TAG, remarkTrailingCiteAnchor } from "@/lib/remark-trailing-cite-anchor";
import {
  LOOSE_CITE_NUMBERS_ATTR,
  LOOSE_CITE_TAG,
  remarkLooseCiteMarks,
} from "@/lib/remark-loose-cite-marks";
// Sprint 8 persistence + sessions panel wiring.
import {
  clearFreshMoeChat,
  markFreshMoeChat,
  preferFreshMoeChat,
  useSessionsStore,
} from "@/lib/sessions-store";
import { isFreshWorkspaceLaunch } from "@/lib/workspace-launch-intent";
import { withChipText } from "@/lib/home/home-chips";
import {
  fetchSessionDetail,
  rewindSession,
  undoRewindSession,
  type SessionDetail,
  type SessionRewind,
} from "@/lib/sessions-api";
import {
  QuoteCards,
  ReplySelectionChip,
  SelectedPassageChip,
  quotesAsSent,
  splitQuoteSegments,
  usePassageMarks,
  type ComposerQuote,
  type PassageMark,
  type QuotedPassage,
} from "@/components/moe/quotes/quotes";
import { RewindDialog, RewindStrip, keptLinesFor } from "@/components/moe/rewind/rewind";
import { selectionToSend as simpledocSelectionToSend } from "@/components/workspace/simpledoc/ask-moe";
import { slideSelectionToSend } from "@/components/simpleslides/ask-moe";
import { slidePlaceLabel } from "@/components/simpleslides/slide-place";

/** What the open file points Moe at for the next message: words selected in a simpledoc, or a slide of a deck. */
const selectionToSend = (input: Parameters<typeof simpledocSelectionToSend>[0]) =>
  simpledocSelectionToSend(input) ?? slideSelectionToSend(input);
import { useIsPlatformAdmin } from "@/lib/use-is-platform-admin";
import { useMoeBenchRelay } from "@/lib/moe-bench-relay";
import { useMoeChatTabs } from "@/lib/moe-chat-tabs";
import {
  BACK_TO_MAIN_CHAT,
  BACK_TO_MAIN_CHAT_SHORT,
  MAKE_MAIN_CHAT,
  SIDE_CHAT,
  SIDE_CHAT_MARKER,
} from "@/lib/side-chat-words";
import {
  isResumeReattachEnabled,
  deriveColdResumeSeed,
  shouldContinueInPlace,
  resolveRoundContinuation,
} from "@/lib/resume-reattach";
import { reportResumeAnomaly } from "@/lib/resume-anomaly";
import {
  GENERATE_IMAGE_TOOL,
  chatImageOf,
  coerceMessageSegments,
  isValidMessageSegment,
  splitDocumentSegments,
  splitFileSegments,
  splitImageSegments,
  splitUpdateSegments,
  stripToPlainText,
  type ChatImage,
  type CreatedDocument,
} from "@/lib/message-segments";
import { ChatImages } from "@/components/moe/images/chat-images";
import { shrinkImage } from "@/lib/shrink-image";
import { SentImages } from "@/components/workspace/sent-images";
import { sanitizeChatMarkdown } from "@/lib/html-to-markdown";
import { useMoeSendMode, keydownSends, toggleSendMode, sendModeLabel } from "@/lib/moe-send-mode";
import { clearMoeDraft } from "@/lib/moe-draft";
import { useMoeDraft } from "@/lib/use-moe-draft";
import {
  type QueuedPrompt,
  enqueuePrompt,
  dequeuePrompt,
  removeQueuedPrompt,
} from "@/lib/moe-queue";
import { claimReconcile, reconcileRunCanvasArtifacts } from "@/lib/reload-reconcile";
import { useCameBack } from "@/lib/use-came-back";
// Sprint 35 Phase B: SessionsPanel import retired here — History
// became a top-level MoePanel tab and SessionsPanel mounts from
// MoePanel's History-tab branch. handleSelectSession stays defined
// in this file for any future in-chat deep-link path.
// Sprint 12.5b (Day 2.1): MoeSourcesSection retired. S4 UI hygiene
// (2026-09-20): the per-response inline chip strip retired too — the
// inline [N] links and the "N sources found" row already carry the
// sources. Only the shared per-response numbering helper remains.
import { buildResponseSourceMap } from "@/components/workspace/moe-response-sources";
// Release #73 — an idle new chat opens with one code-written line naming the workspace's files (no chips).
import { MoeOpeningLine } from "@/components/workspace/moe-welcome";
// Comms — first-step guides: under the opening line of an empty chat, and under the newest answer that can be added.
import { FirstQuestionGuide, SimpledocGuide } from "@/components/guides/first-step-guides";
import { markGuideDone } from "@/lib/guides";
// Composer drawer: the chevron-button + "@" summon one filterable,
// keyboard-navigable menu for run controls (model choice) and callable
// tools/connectors.
import { MoeMentionMenu } from "@/components/workspace/moe-mention-menu";
// Smart update: the chat's "/" suggestions (shared commands list) and the cards of its two opens.
import { SlashSuggestions } from "@/components/moe/update/slash-suggestions";
import { slashTokenOf, updateAsk } from "@/components/moe/update/chat-slash";
import { answerTitles, insertPhrase } from "@/components/workspace/mention-targets";
import { UpdateCardView } from "@/components/moe/update/update-card-view";
// Filing (add-first): "Adding to the document…", the filed line, the question, the replies and the offers.
import {
  FilingView,
  NextQuestions,
  ReplyChips,
  type FilingHandlers,
} from "@/components/moe/filing/filing-view";
import { keepShownExtras, noteFilingCharge, useFiling } from "@/components/moe/filing/use-filing";
import {
  filingFromToolCalls,
  foldFilingPairs,
  restoredFilingState,
} from "@/components/moe/filing/restore";
import { threadReportEmptied } from "@/components/moe/filing/turn";
import { endedWithoutAnswer, isEmptyAssistantTurn } from "./empty-turn";
import { offerStartedIn } from "./replies-after-start";
import {
  applyMoeEdit,
  EDIT_FILE_TOOL,
  editLinesFromToolCalls,
  foldEditLines,
  isMoeEditSent,
  reportMoeEdit,
} from "@/lib/editor-moe-apply";
import { applyMoeRename, RENAME_FILE_TOOL } from "@/lib/moe-rename";
import { QUIET } from "@/components/moe/lead/styles";
import {
  filingAsks,
  filingIsFiled,
  PUT_IN_REPORT_TOOL,
  EDIT_SIMPLEDOC_TOOL,
  EDIT_SIMPLESHEET_TOOL,
  type AnswerNext,
  type FilingState,
} from "@/components/moe/filing/types";
import {
  AnswerActions,
  AnswerByline,
  BYLINE_LINK,
  type BylineActions,
} from "@/components/moe/lead/answer-byline";
import { FileJobView } from "@/components/moe/files/file-offer";
import { MessageOffers } from "@/components/moe/files/message-offers";
import { WorkflowJobCard } from "@/components/moe/files/workflow-start";
import { cardOwners, isDuplicateCard, offerDrawnAt } from "@/components/moe/files/one-card";
import {
  cardSavesPending,
  endedJobsUsd,
  flushCardSaves,
  forgetEndedJobs,
  refreshOpenDeckCards,
  useFileJobsStore,
} from "@/lib/file-jobs-store";
import { buildWorkspaceFacts } from "@/lib/moe-workspace-facts";
import {
  isFileCardFrame,
  MAKE_FILE_TOOL,
  OFFER_POINTER_FRAME,
  offerIdFromToolOutput,
  WORKFLOW_JOB_TOOL,
} from "@/lib/api-files";
import { useSmartUpdate } from "@/components/moe/update/use-smart-update";
import { resolveTarget } from "@/components/moe/update/targets";
import { UPDATE_RESULT_TOOL } from "@/components/moe/update/types";
import type { UpdateCard } from "@/components/moe/update/types";
import { useConnectors } from "@/lib/moe-studio/use-connectors";
// The working strip (contract §8.1): Moe's one live line and counter above the answer, then the done line.
import { WorkingStrip } from "@/components/moe/working/working-strip";
import { ANSWER_PROSE } from "@/components/moe/answer-styles";
import {
  applyActivity,
  applyEstimate,
  applyPhrased,
  applySummary,
  foldWork,
  startWork,
  workFromSummary,
  type WorkState,
} from "@/components/moe/working/state";
import {
  siteOf,
  summaryFromMessage,
  type MoeActivitySseEvent,
  type MoeRunSummary,
} from "@/lib/chat-shapes";

/**
 * Sprint 17.6.3c — countdown formatter for the rate-limit banner.
 *
 * Tuned for at-a-glance readability while the timer ticks: under
 * a minute we show the literal seconds count so the analyst sees
 * the timer move; for longer locks (typically the daily-cap path,
 * which can be hours) we collapse to "Nm" / "Nh" / "Nd" so the
 * chip doesn't churn on every tick.
 *
 * Mirrors `humanizeDuration` in lib/moe-rate-limit.ts but keeps
 * the under-60s branch in seconds — the parsed-message formatter
 * collapses to a single line (no live ticker), so this UI helper
 * gets its own copy rather than coupling the two formatting choices.
 */
function formatRateLimitCountdown(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.ceil(seconds / 3600);
  if (hours < 24) return `${hours}h`;
  const days = Math.ceil(seconds / 86400);
  return `${days}d`;
}

interface ChatSource {
  title: string;
  url: string;
}

/**
 * Sprint 6: segment-based assistant message content. Each assistant
 * message streams as an ordered interleave of text deltas and `cite`
 * tool calls; persisting that order lets the renderer drop citation
 * markers mid-sentence instead of clumping them into a trailing
 * strip (the Sprint-5 compromise).
 *
 * Invariants:
 *   - consecutive `text` segments are merged on append, so a single
 *     paragraph of streamed deltas is one segment;
 *   - a `cite` segment breaks the run — the next text delta creates
 *     a fresh `text` segment that follows the cite in render order;
 *   - `segments` coexists with `content` for assistant messages:
 *     `content` stays the concatenated plain text for "Send to
 *     canvas / doc" affordances, which don't care about cites, and
 *     for the fallback renderer when a message has no cites.
 */
export type MessageSegment =
  | { type: "text"; text: string }
  | {
      type: "cite";
      toolUseId: string;
      sourceIds: string[];
      claim?: string;
      /**
       * Phase 1c.2 — provenance grounding label PERSISTED on the segment
       * (server patches it post-answer; rides the segments jsonb). Present
       * on hydrated/reloaded messages so the badge survives a refresh; absent
       * mid-live-run (the live label arrives via the `citationLabels` map
       * instead) and whenever TRUST_LABELING is off.
       */
      label?: MoeCitationLabel;
      /** The passage each source was cited for (its words, and its page in a PDF), so the card and Open use THAT one. */
      passages?: CitedPassage[];
    };

/** Merge a patch into the LAST assistant message (immutably): the run's live handlers write to its own turn. */
function attachToLastAssistant(
  messages: ChatMessage[],
  patch: Partial<ChatMessage>
): ChatMessage[] {
  const next = [...messages];
  for (let j = next.length - 1; j >= 0; j -= 1) {
    if (next[j]?.role === "assistant") {
      next[j] = { ...next[j], ...patch };
      break;
    }
  }
  return next;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  /** Wave 1 — the files sent with a user message (names), shown under it. Not persisted, like attached images. */
  attachedFileNames?: string[];
  /** Photos sent with this message, shown on the bubble. Not persisted. */
  sentImages?: { url: string; alt: string }[];
  /** The passages of Moe's answers this message replied to ("Reply" on a selection), shown as cards above it. */
  quotes?: QuotedPassage[];
  /** C3 — asked from the canvas: the blocks it was about, shown above it. */
  canvasAsk?: CanvasAskOf;
  /**
   * Sprint 35E — moeMessages.sequenceNum for hydrated messages.
   * Rendered as `data-msg-seq` on the per-message wrapper so the
   * canvas → Moe-message navigation effect can locate the originating
   * message and scroll-into-view + amber-flash it. Absent on
   * client-only placeholders (the empty assistant row appended at
   * stream start; user messages added optimistically before the
   * server returns the assigned sequence num) — the navigation
   * target is always a persisted message hydrated through
   * fetchSessionDetail, so the render-time absence here is a normal
   * state, not an error.
   */
  sequenceNum?: number;
  /**
   * Issue #3 — this round's persisted identity (moe_messages.round_id), set
   * at hydrate time from the same field on `SessionMessage`. Absent on
   * client-only placeholders and user messages (a round is an assistant
   * concept); null on a persisted row with no identity signal (pre-migration
   * / mixed-version window). Consumed by `deriveColdResumeSeed` /
   * `resolveRoundContinuation` to decide whether a cold-resume is
   * continuing THIS specific round rather than merely "the last message".
   */
  roundId?: string | null;
  /** When true, `content` is the plain error text — rendered with
   * Alert chrome instead of the usual markdown prose flow. */
  isError?: boolean;
  sources?: ChatSource[];
  /**
   * Sprint 6: interleaved text + cite segments for assistant
   * messages. Missing on user / error / cancelled messages where
   * citations never apply; set on every in-progress or completed
   * assistant message. When empty or missing, the renderer falls
   * back to rendering `content` as plain markdown.
   */
  segments?: MessageSegment[];
  /** A file this turn made (e.g. the .pptx from "Create slides"), from its saved `document` segment. */
  document?: CreatedDocument;
  /**
   * /update and /docx: the card this message carries (working row, which-document choice, the proposal, a note).
   * A reloaded thread rebuilds a proposal card from the saved `update_proposal` segment; the proposal itself is
   * read from the server by id.
   */
  updateCard?: UpdateCard;
  /** The saved answer's id (from run:completed, or the saved row): "Add to simpledoc" names exactly this answer. */
  messageId?: string;
  /** Filing: what happened when this answer went into the report (adding, the filed line, a question, an offer). */
  filing?: FilingState;
  /** The next questions under an answer that no filing gave any for (contract §8.3). */
  answerNext?: AnswerNext;
  /** "Reply with": ready replies under a message where Moe asks the analyst questions (never with answerNext). */
  answerReplies?: AnswerReplies;
  /**
   * Release #73 — the Ack (`run:ack`): what Moe is about to do, the working strip's line until the first round.
   * Live only; never saved as an answer.
   */
  ack?: string;
  /**
   * The working strip (contract §8.1): the run's live line, counter and steps, then its done line. Live from the
   * SSE `activity` / `activity:phrased` / `run:summary` frames; a saved answer has it from its saved summary.
   * Never part of the answer's text.
   */
  work?: WorkState;
  /**
   * Release #73 — the files Moe offered in this turn (`file_offer` segments, or its `make_file` tool calls live), in
   * order. A correction round may add a card that replaces the first: each is drawn, a replaced one as nothing.
   */
  fileOfferIds?: string[];
  /** Open cards of earlier answers this answer points to (make_file found the same card): a link, not a card. */
  offerPointerIds?: string[];
  /** Pictures Moe drew in this turn (`image` segments, or its `generate_image` tool calls live). */
  images?: ChatImage[];
  /**
   * Moe's edits of a DOCX in this turn (edit_file), one line each, by tool call: "Changing …" while the editor
   * applies it, then what actually changed, written by code from the editor's read-back (lib/editor-moe-apply.ts).
   * Live only for now.
   */
  editLines?: { id: string; text: string }[];
  /** C2 — Moe changed blocks already on the canvas in this turn: the batch the Keep / Undo line reads. Live only. */
  canvasChangeKey?: string;
  /**
   * H5 — what Moe did in this turn, in lines code wrote from the turn's record (the `moe_receipt` tool call, live and
   * saved): the canvas line, blocks not made, a stopped turn's line, and the words of the filed line and the badges.
   */
  receipt?: TurnReceipt;
  /** Release #73 — a file being made or made in this turn (`file_job` segment) with no offer on the message. */
  fileJobId?: string;
  /** feat/workflows: a workflow job Moe offered in this turn (its Start card, then how it ran). */
  workflowJobId?: string;
  /**
   * The line /update writes after an update is applied ("Updated 'Report': 1 change applied."). It is a record of
   * what happened, not an answer, so its byline has no links. Set when a saved thread is reopened; the applied card
   * itself already carries Open document and Undo.
   */
  isUpdateOutcome?: boolean;
  /**
   * PR-B2 — completed tool calls that surface a readable chat card (today:
   * connector tools). Appended as `tool_call:completed` events land and
   * rehydrated from the persisted message's tool_calls. web_search (→ sources
   * panel), cite (→ inline markers) and run_skill (→ canvas) are intentionally
   * excluded — they have their own rendering.
   */
  toolCalls?: ChatToolCall[];
  /**
   * The canvas blocks this answer was put on the canvas as ("Put on canvas"), in THIS session. Lets the action
   * show those blocks instead of adding a second copy. Not persisted; a reloaded conversation finds its blocks by
   * run and message number instead (`findAnswerBlocks`).
   */
  canvasBlockIds?: string[];
  // Sprint 12.5g: pendingCanvasBlocks field retired with the
  // create_block handler. Chat-only Moe never produces blocks to
  // hold back for confirmation.
  /**
   * True when the user hit Cancel (or Esc) mid-stream. Any content
   * already streamed stays put (mutations that already committed
   * stay on the canvas / in the doc — the tool calls succeeded),
   * we just mark the message so the UI can show a "(cancelled)"
   * indicator and suppress the mid-stream "Thinking…" placeholder.
   */
  cancelled?: boolean;
  /**
   * Phase 8 / Inc 8.7-web — set when the resumed SSE stream skipped event
   * ids (frames evicted by the Redis MAXLEN trim before this client read
   * them). The streamed reconstruction is INCOMPLETE; the authoritative
   * answer is persisted, so the UI shows a muted "reconnected — some output
   * was dropped; reload to see the saved answer" notice rather than passing
   * the truncated text off as complete.
   */
  incompleteStream?: boolean;
  /**
   * Money M2: what this turn was charged, as its done line says (the run summary's `priceUsd` when charged), for a turn
   * that ended on this page. The "this chat" footer adds it to the chat's saved total (`spent_usd`), which already
   * holds every turn saved before the chat was opened. A re-priced line replaces it. Absent when nothing was charged.
   */
  spentUsd?: number;
}

/** Money M2: what a run summary says was charged, or nothing (an account never charged, or a turn that cost 0). */
function chargedUsdOf(summary: MoeRunSummary): number | undefined {
  return summary.charged && summary.priceUsd > 0 ? summary.priceUsd : undefined;
}

/**
 * Classify the outcome of a run-hydration failure.
 *
 * A missing run is a NORMAL, recoverable state — not a user-facing
 * error. It arises when:
 *   - the Sprint 37 auto-resume picks a most-recent session id whose
 *     detail no longer resolves (common in the demo flow, where a
 *     cloned workspace carries a session pointer that doesn't survive
 *     the clone boundary), or
 *   - a deep-linked run was deleted server-side.
 *
 * `apiFetch` throws `new Error("<stable_error_key>")`, so the backend's
 * 404 `run_not_found` reaches us as `err.message === "run_not_found"`.
 * That case → `reset-fresh`: drop the stale pointer and render
 * MoeWelcome. Anything else (network blip, 5xx) → `show-error` with the
 * message so the user knows the hydrate genuinely failed.
 *
 * Exported pure so the decision is unit-testable without mounting the
 * full MoePrompt (its SSE driver + ~20 stores).
 */
export type RunHydrationOutcome = { kind: "reset-fresh" } | { kind: "show-error"; message: string };

export function classifyRunHydrationOutcome(err: unknown): RunHydrationOutcome {
  const code = err instanceof Error ? err.message : "";
  if (code === "run_not_found") return { kind: "reset-fresh" };
  return {
    kind: "show-error",
    message: err instanceof Error ? err.message : "Failed to load conversation",
  };
}

/**
 * The thread a Retry starts from: the failed turn's error (or empty) reply comes off; the analyst's question stays
 * as it is, once. The server re-runs the stored question (`retry`), so neither side keeps a second copy.
 */
export function threadForRetry(messages: ChatMessage[]): ChatMessage[] {
  const last = messages[messages.length - 1];
  if (last?.role === "assistant" && (last.isError || (!last.content && !last.segments?.length))) {
    return messages.slice(0, -1);
  }
  return messages;
}

/**
 * The failure a reloaded thread shows when the server recorded one for its last, unanswered question. The run's
 * stop reason names it; `humanizeMoeError` words it. Null when the server recorded no failure (the client lost the
 * stream, or the analyst stopped the run), which keeps the interrupted card.
 */
export function recordedFailure(run: {
  status: string;
  stop_reason?: string | null;
}): ChatMessage | null {
  if (run.status !== "errored") return null;
  return {
    role: "assistant",
    // The causes the chat words plainly ("model_unavailable", "run_interrupted", "turn_deadline"); any other stays
    // the generic line. A restart that closed the turn itself says what the reaper's close says.
    content:
      run.stop_reason === "model_unavailable"
        ? "model_unavailable"
        : run.stop_reason === "reaped_orphan" || run.stop_reason === "restart"
          ? "run_interrupted"
          : run.stop_reason === "turn_deadline"
            ? "turn_deadline"
            : "run_errored",
    isError: true,
  };
}

/**
 * #33 — interrupted-run resume affordance for conversational Moe.
 *
 * Rendered at the foot of the chat thread when a generation was
 * interrupted (the analyst navigated away / hit Cancel / the SSE stream
 * aborted before a clean run:completed). Calm, editorial register —
 * paper-cream card with a pause glyph, not error chrome — because an
 * interruption is an intentional cost guardrail, not a failure.
 *
/** How long the other-tab send check may wait before sending anyway. */
export const OTHER_TAB_CHECK_MS = 2_500;
/** A server run whose last message is older than this is treated as stuck after a crash, not live on another tab. */
export const STALE_OTHER_TAB_MS = 120_000;

/**
 * What a reading of a run shows: its status, how it stopped, its last message and its rewinds. Two readings with the
 * same key paint the same thread, so the came-back check stops at the run when the key matches what is on screen.
 */
function runShownKey(runId: string, detail: SessionDetail): string {
  const last = detail.messages[detail.messages.length - 1];
  return [
    runId,
    detail.run.status,
    detail.run.stop_reason ?? "",
    detail.run.last_message_at,
    detail.messages.length,
    last?.id ?? "",
    detail.rewinds?.length ?? 0,
  ].join("|");
}

export function runStillLiveOnOtherTab(
  run: { status?: string; last_message_at?: string; started_at?: string } | null | undefined,
  now = Date.now()
): boolean {
  if (run?.status !== "running") return false;
  const at = Date.parse(run.last_message_at || run.started_at || "");
  if (!Number.isFinite(at)) return true;
  return now - at <= STALE_OTHER_TAB_MS;
}

/**
 * Under "Out of funds." while the balance is below zero (walk 11 Nov): what happens to the amount over, in one plain
 * sentence. Reads the balance the chip shows; nothing when the balance is not over.
 */
function BalanceOverLine() {
  const credits = useCreditBalance();
  const line = balanceOverLine(credits?.provisioned ? credits.balanceUsd : null);
  return line ? (
    <div data-testid="moe-error-over" className="text-ink-medium break-words">
      {line}
    </div>
  ) : null;
}

/**
 * Resume re-sends the last user turn (the only "resume" mechanism the
 * backend offers: re-POST the same sessionId, which regenerates the
 * assistant reply cleanly). `onDismiss` clears the affordance without
 * re-running.
 *
 * Exported + extracted so moe-prompt.test.tsx can pin the render +
 * click contract without mounting the full MoePrompt (react-markdown,
 * the SSE driver, ~20 stores). Same pattern as MoeSkillRunChips.
 *
 * D9 (2026-09-18) — `cancelled` swaps the body copy for a stopped run
 * (the reload-time equivalent of the live `msg.cancelled` marker) while
 * keeping the same Resume/Dismiss actions: Resume still re-sends the
 * last user turn either way, so the affordance itself doesn't change,
 * only the honesty of why the turn is unfinished.
 */
export function MoePausedResume({
  onResume,
  onDismiss,
  disabled,
  cancelled,
}: {
  onResume: () => void;
  onDismiss: () => void;
  /** True while a run is already streaming — Resume becomes a no-op. */
  disabled?: boolean;
  /** True when the hydrated run's stop_reason is durably "cancelled". */
  cancelled?: boolean;
}) {
  return (
    <div
      data-testid="moe-paused-resume"
      className="mt-1 px-3 py-2 rounded-md bg-paper-cream border border-paper-parchment flex items-center gap-2"
    >
      <PauseCircle size={14} className="text-ink-light flex-shrink-0" aria-hidden="true" />
      <div className="flex-1 min-w-0">
        <div className="text-[12px] text-ink-dark font-medium">
          {cancelled ? STOPPED_RUN_COPY : "Paused — the reply was interrupted"}
        </div>
        <div className="text-[10px] text-ink-light leading-snug">
          {cancelled
            ? "Resume sends your last message again."
            : "The reply didn't finish (you navigated away, or the connection dropped). Resume sends your last message again."}
        </div>
      </div>
      <button
        type="button"
        onClick={onDismiss}
        data-testid="moe-paused-dismiss"
        className="px-2 py-1 rounded text-[11px] font-medium text-ink-medium hover:text-ink-dark hover:bg-paper-sand transition-colors duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30"
      >
        Dismiss
      </button>
      <button
        type="button"
        onClick={onResume}
        disabled={disabled}
        data-testid="moe-paused-resume-button"
        className="px-3 py-1 rounded text-[11px] font-medium bg-accent-amber text-on-accent hover:bg-accent-amber-light transition-colors duration-fast disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30"
      >
        Resume →
      </button>
    </div>
  );
}

/**
 * PR-B3 — inline parameter strip for running a connector tool DIRECTLY
 * from the composer (no agent, no popup).
 *
 * The analyst picks a tool from the command menu's "Tools" group; the
 * parent sets `pendingToolRun` and renders THIS strip ABOVE the composer
 * textarea (inline, contiguous with the input — never a modal). The strip
 * shows one labelled text input per declared connector input, runs the
 * connector's Test endpoint on "Run", and hands the resulting tool-call
 * back via `onDone` so the parent appends a synthetic assistant message —
 * which the existing `MoeToolCards` renders as the readable card (Copy +
 * Send to canvas).
 *
 * Design note: direct-run results are client-side + ephemeral. There's no
 * LLM run to persist them to (the Test endpoint just executes the HTTP
 * connector and returns the clean `mappedText`), so the card's "Send to
 * canvas" is how the analyst keeps the output. This is a deliberate v1
 * simplification — the alternative (minting a server-side run row just to
 * persist a parameterless tool call) would add a write path with no
 * conversational anchor.
 *
 * Owns its own `useConnectors` so hooks are never called conditionally —
 * the parent renders the strip only when `pendingToolRun` is set, and the
 * hook lives inside the strip's always-mounted body. Exported so
 * moe-prompt.test.tsx can render it standalone (same extraction pattern as
 * MoeSkillRunChips) without mounting the full MoePrompt.
 */
export function DirectToolRunStrip({
  connector,
  onDone,
  onCancel,
}: {
  connector: ConnectorSummary;
  /** Called on a successful run with the synthetic tool-call to append. */
  onDone: (call: ChatToolCall) => void;
  /** Clear the strip without running. */
  onCancel: () => void;
}) {
  const { testConnector } = useConnectors();
  const [values, setValues] = useState<Record<string, string>>({});
  const [running, setRunning] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Run is gated until every REQUIRED input is non-empty. Optional
  // inputs may be left blank (the connector decides how to render them).
  const canRun = connector.inputSchema
    .filter((d) => d.required)
    .every((d) => (values[d.name] ?? "").trim().length > 0);

  async function run() {
    if (!canRun || running) return;
    setRunning(true);
    setErrorMsg(null);
    try {
      const result = await testConnector(connector.id, values);
      if (result.ok === false) {
        // Keep the strip open so the analyst can fix inputs and retry.
        setErrorMsg(result.message || result.error || "The tool did not work.");
        return;
      }
      // The synthetic call's `name` MUST be `connectorToolName(id)` so the
      // card resolves the connector's display name and shows the CLEAN
      // mappedText (falling back to the wrapped output, then empty).
      onDone({
        tool_use_id: crypto.randomUUID(),
        name: connectorToolName(connector.id),
        input: values,
        output: result.mappedText ?? result.output ?? "",
        latency_ms: undefined,
      });
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "The tool did not work.");
    } finally {
      setRunning(false);
    }
  }

  return (
    <div
      data-testid="moe-tool-run-strip"
      className="mx-3.5 mt-2 rounded-md border border-paper-parchment bg-paper-cream"
    >
      <div className="flex items-center gap-1.5 border-b border-paper-parchment px-2.5 py-1.5">
        <Wrench size={12} className="flex-shrink-0 text-accent-amber" aria-hidden />
        <span className="truncate text-[12px] font-medium text-ink-dark">Run {connector.name}</span>
        <span className="flex-1" />
        <button
          type="button"
          onClick={onCancel}
          aria-label="Cancel tool run"
          data-testid="moe-tool-run-cancel"
          className="inline-flex h-5 w-5 items-center justify-center rounded-sm text-ink-light hover:bg-paper-sand hover:text-ink-dark transition-colors duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30"
        >
          <X size={12} />
        </button>
      </div>

      <div className="flex flex-col gap-2 px-2.5 py-2">
        {connector.inputSchema.length === 0 ? (
          <p className="text-[11px] text-ink-medium">This tool takes no inputs — just hit Run.</p>
        ) : (
          connector.inputSchema.map((decl) => (
            <label key={decl.name} className="flex flex-col gap-0.5">
              <span className="text-[11px] font-medium text-ink-dark">
                {decl.label}
                {decl.required && <span className="ml-0.5 text-semantic-error">*</span>}
              </span>
              {decl.description && (
                <span className="text-[10px] leading-snug text-ink-light">{decl.description}</span>
              )}
              <input
                type="text"
                value={values[decl.name] ?? ""}
                onChange={(e) => setValues((prev) => ({ ...prev, [decl.name]: e.target.value }))}
                disabled={running}
                data-testid={`moe-tool-run-input-${decl.name}`}
                aria-label={decl.label}
                className="rounded-sm border border-paper-parchment bg-paper-white px-2 py-1 text-[12px] text-ink-black outline-none focus:border-accent-amber disabled:opacity-60"
              />
            </label>
          ))
        )}

        <p className="text-[10px] leading-snug text-ink-light">
          Calls {connector.name} — an external service you configured.
        </p>

        {errorMsg && (
          <div
            data-testid="moe-tool-run-error"
            className="flex items-start gap-1.5 rounded-sm bg-semantic-error/10 px-2 py-1 text-[11px] text-semantic-error"
          >
            <AlertCircle size={12} className="mt-0.5 flex-shrink-0" aria-hidden />
            <span>{errorMsg}</span>
          </div>
        )}

        <div className="flex items-center justify-end">
          <button
            type="button"
            onClick={run}
            disabled={!canRun || running}
            data-testid="moe-tool-run-button"
            className="inline-flex items-center gap-1.5 rounded-md bg-accent-amber px-3 py-1 text-[12px] font-medium text-on-accent hover:bg-accent-amber-light transition-colors duration-fast disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30"
          >
            {running ? (
              <>
                <Loader2 size={12} className="animate-spin" aria-hidden /> Running…
              </>
            ) : (
              <>
                <Play size={12} aria-hidden /> Run
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

// Sprint 12.5b (Day 3.3 + 3.5): the ContextChip component (workspace-
// scope pill in Moe header) and getContextualSuggestions helper
// (chip text generator) were retired with the header strip-down +
// suggestion-chips removal. The Moe header now reads as just
// drag-handle + "Moe" + ×; the empty chat starts with no
// suggestions. Active-context still drives Moe's request shape
// internally (block/doc/pdf scoping) — only the visible pill is gone.

/* ── Segment helpers (Sprint 6 truly-inline citations) ─────── */

/**
 * Append a streamed text delta to the last segment of an assistant
 * message. If the last segment is already text we concat; if it's a
 * cite (or if segments is empty) we push a fresh text segment. Pure
 * function — returns the new array, never mutates.
 *
 * Runs inside `setMessages`, so the hot-path cost is one array
 * clone per delta; empirically that's dwarfed by React's reconciler
 * pass, and keeping the state update immutable keeps dev-mode
 * double-invocation cheap.
 */
export function appendTextSegment(
  segments: MessageSegment[] | undefined,
  chunk: string
): MessageSegment[] {
  const list = segments ? [...segments] : [];
  const last = list[list.length - 1];
  if (last && last.type === "text") {
    list[list.length - 1] = { type: "text", text: last.text + chunk };
  } else {
    list.push({ type: "text", text: chunk });
  }
  return list;
}

/**
 * Push a cite segment after the current tail. De-dupes on
 * `toolUseId` so an SSE redelivery (unlikely, but cheap to guard)
 * doesn't double-render a marker.
 */
export function appendCiteSegment(
  segments: MessageSegment[] | undefined,
  cite: { toolUseId: string; sourceIds: string[]; claim?: string; passages?: CitedPassage[] }
): MessageSegment[] {
  const list = segments ? [...segments] : [];
  if (list.some((s) => s.type === "cite" && s.toolUseId === cite.toolUseId)) return list;
  list.push({ type: "cite", ...cite });
  return list;
}

/**
 * Paragraph break to insert before a NEW text block when it would
 * otherwise be glued onto the previous text block with no separator
 * (2026-06-04 fix). The orchestrator emits one `text` SSE event per
 * content block (`onText`), so consecutive blocks are paragraph-grained;
 * bare concatenation produced run-ons like "…before writing it.Good
 * data." Returns "\n\n" only when the prior committed segment is text,
 * neither side already supplies whitespace, and there's actually
 * something to separate — so it never adds a leading break to a fresh
 * message or doubles an existing newline, and never fires right after a
 * cite (the marker stays inline within its paragraph).
 */
export function blockSeparator(segments: MessageSegment[] | undefined, chunk: string): string {
  const last = segments?.[segments.length - 1];
  if (!last || last.type !== "text" || last.text.length === 0) return "";
  if (/\s$/.test(last.text) || /^\s/.test(chunk)) return "";
  return "\n\n";
}

/** Concatenate the text segments for "Send to canvas / doc" paths. */
export function segmentsToText(segments: MessageSegment[] | undefined): string {
  if (!segments) return "";
  return segments
    .filter((s): s is Extract<MessageSegment, { type: "text" }> => s.type === "text")
    .map((s) => s.text)
    .join("");
}

/** True when segments contain at least one cite — drives the switch
 *  to the inline renderer. Pure text messages keep the normal
 *  ReactMarkdown path so block elements (headings, lists, tables,
 *  code blocks) render correctly. */
export function segmentsHaveCites(segments: MessageSegment[]): boolean {
  return segments.some((s) => s.type === "cite");
}

/** Duck-typed cite-segment guard — tolerant of the malformed/legacy shapes
 *  `isValidMessageSegment` also has to defend against (see the "belt-and-
 *  braces" render fallback below), so a stray non-cite value just passes
 *  through the dedupe untouched instead of throwing. */
function isCiteSegment(seg: unknown): seg is Extract<MessageSegment, { type: "cite" }> {
  return (
    typeof seg === "object" &&
    seg !== null &&
    (seg as { type?: unknown }).type === "cite" &&
    Array.isArray((seg as { sourceIds?: unknown }).sourceIds)
  );
}

/**
 * Closing punctuation — the characters that belong hard against what
 * precedes them. A separating space in front of one reads as "[2] ."
 * (D23, seen live 2026-09-19).
 */
const CLOSING_PUNCTUATION_RE = /^["'”’)\]}»…,.;:!?]/;

/** True when this text starts a new line (it opens with a line break), rather than continuing the one before. */
export function opensLine(text: string): boolean {
  return /^[ \t]*\n/.test(text);
}

/** True when this text opens with punctuation that must not be pushed off. */
export function startsWithClosingPunctuation(text: string): boolean {
  return CLOSING_PUNCTUATION_RE.test(text);
}

/**
 * Which cite segments belong INSIDE the text segment before them (D23).
 *
 * A run of cites directly after a text segment marks the end of that
 * text, so it is rendered within that segment's markdown rather than as
 * a sibling after whatever block the markdown ended in. Returns the map
 * from text-segment index to its cites, and the set of cite indices that
 * the top-level pass must therefore skip. Pure — unit-tested.
 */
export function collectTrailingCites(segments: MessageSegment[]): {
  byTextIndex: Map<number, Extract<MessageSegment, { type: "cite" }>[]>;
  consumed: Set<number>;
} {
  const byTextIndex = new Map<number, Extract<MessageSegment, { type: "cite" }>[]>();
  const consumed = new Set<number>();
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (!isValidMessageSegment(seg) || seg.type !== "text") continue;
    const cites: Extract<MessageSegment, { type: "cite" }>[] = [];
    for (let j = i + 1; j < segments.length && isCiteSegment(segments[j]); j++) {
      cites.push(segments[j] as Extract<MessageSegment, { type: "cite" }>);
      consumed.add(j);
    }
    if (cites.length > 0) byTextIndex.set(i, cites);
  }
  return { byTextIndex, consumed };
}

/** The last line of `text` when it is a table row (it starts with a pipe), else null. */
function openTableRow(text: string): string | null {
  const last = text.slice(text.lastIndexOf("\n") + 1);
  return /^\s*\|/.test(last) ? last : null;
}

/**
 * A citation the model put inside a table (a Source column cell) splits the answer into text, cite, text, and each
 * piece is parsed as markdown on its own: the rows around the cite lose their header and delimiter, and the table
 * paints as raw pipes with the source number stranded in the middle. This joins the pieces back into one text, with
 * the cite written into the cell as its display number ("[4]"), which the loose-cite plugin draws as the same chip
 * inside the cell. Only a cite that sits in a table row, with the table carrying on after it, is joined; every other
 * cite is left to the usual trailing-chip path. Pure — unit-tested.
 */
export function mendSplitTables(
  segments: MessageSegment[],
  displayMap?: ReadonlyMap<string, number>
): MessageSegment[] {
  const out: MessageSegment[] = [];
  for (let i = 0; i < segments.length; i++) {
    const first = segments[i]!;
    if (!isValidMessageSegment(first) || first.type !== "text") {
      out.push(first);
      continue;
    }
    let text: string = first.text;
    for (;;) {
      let k = i + 1;
      const numbers: number[] = [];
      while (k < segments.length && isCiteSegment(segments[k])) {
        for (const id of (segments[k] as Extract<MessageSegment, { type: "cite" }>).sourceIds) {
          const n = displayMap?.get(id);
          if (n !== undefined && !numbers.includes(n)) numbers.push(n);
        }
        k += 1;
      }
      const next = segments[k];
      const row = k > i + 1 && next && isValidMessageSegment(next) && next.type === "text";
      if (!row || !(next as { text: string }).text || openTableRow(text) === null) break;
      const rest = (next as { text: string }).text;
      const marker = numbers.length > 0 ? `[${numbers.join(", ")}]` : "";
      const rowLine = openTableRow(text)!;
      const closed = /\|\s*$/.test(rowLine);
      let joined: string | null = null;
      if (!opensLine(rest) && (!closed || /^\s*\|/.test(rest))) {
        // The row carries on after the cite: the cite is a cell of it.
        joined = `${text.trimEnd()}${marker ? ` ${marker}` : ""}${/^\s/.test(rest) ? "" : " "}${rest}`;
      } else if (opensLine(rest) && closed && /^\s*\n\s*\|/.test(rest)) {
        // The row ended and the next row follows: the cite is the last cell of the row that ended.
        const body: string = text.replace(/\s*\|\s*$/, "");
        joined = `${body}${marker ? ` ${marker}` : ""} |${rest}`;
      }
      if (joined === null) break;
      text = joined;
      i = k;
    }
    out.push({ type: "text", text });
  }
  return out;
}

/** A well-formed text segment with nothing but whitespace: it paints an empty paragraph, so it is not drawn. */
export function isBlankTextSegment(seg: unknown): boolean {
  return (
    typeof seg === "object" &&
    seg !== null &&
    (seg as { type?: unknown }).type === "text" &&
    typeof (seg as { text?: unknown }).text === "string" &&
    (seg as { text: string }).text.trim().length === 0
  );
}

/** The cited passages on a cite frame, read defensively (an older server sends none). Undefined when there are none. */
export function readCitedPassages(raw: unknown): CitedPassage[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: CitedPassage[] = [];
  for (const p of raw) {
    if (typeof p !== "object" || p === null) continue;
    const { sourceId, page, excerpt } = p as {
      sourceId?: unknown;
      page?: unknown;
      excerpt?: unknown;
    };
    if (typeof sourceId !== "string") continue;
    const pageNo =
      typeof page === "number" && Number.isInteger(page) && page > 0 ? page : undefined;
    const text = typeof excerpt === "string" && excerpt.trim() ? excerpt : undefined;
    if (pageNo === undefined && text === undefined) continue;
    out.push({
      sourceId,
      ...(pageNo !== undefined ? { page: pageNo } : {}),
      ...(text ? { excerpt: text } : {}),
    });
  }
  return out.length ? out : undefined;
}

/**
 * The cite segment a `cite` tool frame carries, or null (another tool, or no source ids). Shared by the live send and
 * the re-attach, so an answer streams in with the same segments, in the same order, as the thread saves.
 */
export function citeOfToolCall(event: ToolCallEvent): {
  toolUseId: string;
  sourceIds: string[];
  claim?: string;
  passages?: CitedPassage[];
} | null {
  if (event.name !== "cite" || !event.input) return null;
  const citeInput = event.input as { source_ids?: unknown; claim?: unknown; passages?: unknown };
  // Phase 1 (trust substrate) — render the live citation from the cite tool's VALIDATED set
  // (`output.cited_source_ids`), not the raw model-emitted `input.source_ids`, so a dropped id never flashes live and
  // vanishes on reload. Fall back to the raw input only if the output shape is absent.
  const validated = (event.output as { cited_source_ids?: unknown } | undefined)?.cited_source_ids;
  const raw = Array.isArray(validated)
    ? validated
    : Array.isArray(citeInput.source_ids)
      ? citeInput.source_ids
      : [];
  const sourceIds = raw.filter((s): s is string => typeof s === "string");
  if (sourceIds.length === 0) return null;
  const passages = readCitedPassages(citeInput.passages);
  return {
    toolUseId: event.tool_use_id,
    sourceIds,
    // Sprint 1B (F-3) — SSE-boundary guard: only a string claim reaches the segment, so a malformed cite frame can
    // never build a structurally-invalid cite.
    claim: typeof citeInput.claim === "string" ? citeInput.claim : undefined,
    ...(passages ? { passages } : {}),
  };
}

/**
 * A `web_search` frame's sources, into the sources store for this run, so the right rail and the chips update live
 * without waiting for the DB-backed refetch.
 */
function addLiveSources(event: ToolCallEvent, runId: string | null): void {
  if (event.name !== "web_search" || !event.output || !runId) return;
  const output = event.output as { sources?: Source[] };
  if (!output.sources || output.sources.length === 0) return;
  // One store update for the whole batch: every chip reading the store renders once, not per source.
  const createdAt = new Date().toISOString();
  const batch = output.sources.map((src) => {
    // The publisher host (`site`, §8.3) rides along for the chip's card; the store keeps it as is.
    const sessionSource: SessionSource & { site?: string | null } = {
      // Synthesized id — the real DB row id isn't on the SSE envelope. When the panel next refetches, rows with the
      // matching source_id overwrite this entry with the persisted id.
      id: `live-${runId}-${src.source_id}`,
      source_id: src.source_id,
      url: src.url,
      title: src.title,
      published_at: src.published_at ?? null,
      excerpt: src.excerpt ?? "",
      created_at: createdAt,
      site: siteOf(src),
    };
    return sessionSource;
  });
  useSourcesStore.getState().addSources(runId, batch);
}

/** Same set of source ids, regardless of order. */
function sameSourceIds(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const bSet = new Set(b);
  return a.every((id) => bSet.has(id));
}

/**
 * Sprint M3-A (A4) — the composer's send-mode glyph (⌘↵ / Ctrl↵) was
 * hardcoded to the Mac symbol regardless of platform. `sendModeLabel` (from
 * `@/lib/moe-send-mode`) already spells out "⌘/Ctrl+Enter to send" for the
 * aria-label + tooltip, so only this glyph needed platform detection. Pure
 * + exported so it's unit-testable without mounting the component; prefers
 * the Client Hints `userAgentData.platform` (Chromium) and falls back to
 * the legacy `platform` / `userAgent` strings every browser still sets.
 */
export function detectApplePlatform(
  nav: { platform?: string; userAgent?: string; userAgentData?: { platform?: string } } | undefined
): boolean {
  if (!nav) return false;
  const platform = nav.userAgentData?.platform || nav.platform || "";
  if (/Mac|iPhone|iPad|iPod/i.test(platform)) return true;
  return /Mac OS X|iPhone|iPad|iPod/i.test(nav.userAgent || "");
}

const NO_NUMBERS: ReadonlySet<number> = new Set();

/**
 * The remark plugins for one piece of an answer's markdown. A number in brackets left in its text ("[10, 11]" in a
 * table's Source column) becomes a chip when one of the answer's sources is shown under it, and is taken out when
 * none is, so no raw marker reaches the screen (items 16, 17). With chips of its own the piece also ends in the
 * trailing-chip anchor.
 */
function plugins(known: ReadonlySet<number>, anchored: boolean) {
  return anchored
    ? [remarkGfm, remarkLooseCiteMarks(known), remarkTrailingCiteAnchor]
    : [remarkGfm, remarkLooseCiteMarks(known)];
}

/** The display numbers a response's sources are shown under, and the source behind each number. */
function numbersOf(displayMap: Map<string, number> | undefined): {
  known: ReadonlySet<number>;
  sourceFor: ReadonlyMap<number, string>;
} {
  if (!displayMap || displayMap.size === 0) return { known: NO_NUMBERS, sourceFor: new Map() };
  const sourceFor = new Map<number, string>();
  for (const [sourceId, n] of displayMap) if (!sourceFor.has(n)) sourceFor.set(n, sourceId);
  return { known: new Set(sourceFor.keys()), sourceFor };
}

/** Same chips: the same sources, claims and verdicts in the same order. */
function sameCiteItems(a: CiteItem[] | null, b: CiteItem[] | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every(
    (x, k) => x.sourceId === b[k]!.sourceId && x.claim === b[k]!.claim && x.label === b[k]!.label
  );
}

interface TextSegmentProps {
  text: string;
  /** The message's first text segment: the leaked directive lead-in is stripped there only. */
  isHead: boolean;
  /** The chips drawn at this segment's last inline position, or null. */
  inlineItems: CiteItem[] | null;
  /** A space after those chips (prose follows); none before closing punctuation. */
  spaceAfterCites: boolean;
  /** The segment starts a new line (its text opens with a line break): its first paragraph is a block. */
  breakBefore: boolean;
  /** What follows starts a new line (or nothing follows): its last paragraph is a block. */
  breakAfter: boolean;
  displayMap?: Map<string, number>;
}

/**
 * One text segment's markdown, parsed once. Memoised on what it shows (its text, its chips and their numbers), so an
 * answer arriving as many frames, or the message list re-rendering, never re-parses a segment that did not change.
 */
export const TextSegment = memo(
  function TextSegment({
    text,
    isHead,
    inlineItems,
    spaceAfterCites,
    breakBefore,
    breakAfter,
    displayMap,
  }: TextSegmentProps) {
    const markdown = useMemo(
      () => sanitizeChatMarkdown(text, { isMessageHead: isHead }),
      [text, isHead]
    );
    const { known, sourceFor } = useMemo(() => numbersOf(displayMap), [displayMap]);
    const remarkPlugins = useMemo(() => plugins(known, Boolean(inlineItems)), [known, inlineItems]);
    // Where the markdown's first and last paragraphs would sit, to tell them from the ones in between.
    const firstAt = markdown.search(/\S/);
    const lastEnd = markdown.trimEnd().length;
    const components = useMemo(
      () =>
        ({
          // Sprint 29.C.4 — shared block-element overrides (table, pre, ul, ol, blockquote). Spread first so the
          // segment-specific `p` override below wins for inline paragraph flow around CitationMarker.
          ...moeMarkdownComponents,
          // A paragraph that continues the line of the segment before it (the first, when the text does not open
          // with a line break), or that the next segment continues (the last, when what follows does not start a new
          // line), is an inline span so text flows around the chips. Every other paragraph is a paragraph: a contents
          // list of bold "1. …" lines reads one per line, never run together (#98). We don't rewrite li/h1/h2 so
          // structured elements still render block-level.
          p: ({
            children,
            node,
          }: {
            children?: React.ReactNode;
            node?: { position?: { start: { offset?: number }; end: { offset?: number } } };
          }) => {
            const first = node?.position?.start.offset === firstAt;
            const last = node?.position?.end.offset === lastEnd;
            const joinsBefore = first && !breakBefore;
            const joinsAfter = last && !breakAfter;
            if (!joinsBefore && !joinsAfter) return <p>{children}</p>;
            // A paragraph the next segment continues that starts a paragraph of its own (the stored text has a blank
            // line before it): inline, so its chip and the text after it stay on its line, but on a new line with a
            // paragraph's space above it, never run on after the paragraph before it (#98).
            return joinsAfter && !joinsBefore ? (
              <span
                data-new-paragraph=""
                className="md-inline before:block before:h-1.5 before:content-['']"
              >
                {children}
              </span>
            ) : (
              <span className="md-inline">{children}</span>
            );
          },
          // The anchor the plugin left at the markdown's last inline position — this segment's trailing chips. The
          // cast is for the key only: `Components` is typed to the known HTML tag names, and this is a custom
          // element that react-markdown resolves the same way.
          //
          // The separating space rides along INSIDE the markdown rather than sitting between the segments, so it
          // is always on the chip's right: after the chips in a paragraph (where the next sentence continues the
          // line) and harmlessly at the end of a list item or of the anchor's own paragraph (where the next
          // sentence already starts a new line).
          [TRAILING_CITE_TAG]: () => (
            <>
              <CitationGroup items={inlineItems ?? []} displayMap={displayMap} />
              {spaceAfterCites ? " " : null}
            </>
          ),
          // A source number left in the words (a table's Source column): the same chip the answer uses.
          [LOOSE_CITE_TAG]: (props: Record<string, unknown>) => (
            <LooseCiteChip
              numbers={String(props[LOOSE_CITE_NUMBERS_ATTR] ?? "")}
              sourceFor={sourceFor}
              displayMap={displayMap}
            />
          ),
        }) as Components,
      [
        inlineItems,
        spaceAfterCites,
        displayMap,
        sourceFor,
        firstAt,
        lastEnd,
        breakBefore,
        breakAfter,
      ]
    );
    return (
      <ReactMarkdown remarkPlugins={remarkPlugins} components={components}>
        {/* PR M2-A legs 1+3 — convert any raw HTML to markdown and strip a leaked directive lead-in before markdown
            render, so neither ever paints as literal text. */}
        {markdown}
      </ReactMarkdown>
    );
  },
  (prev, next) =>
    prev.text === next.text &&
    prev.isHead === next.isHead &&
    prev.spaceAfterCites === next.spaceAfterCites &&
    prev.breakBefore === next.breakBefore &&
    prev.breakAfter === next.breakAfter &&
    sameCiteItems(prev.inlineItems, next.inlineItems) &&
    // Only the numbers of this segment's own chips matter...
    (prev.inlineItems ?? []).every(
      (it) => prev.displayMap?.get(it.sourceId) === next.displayMap?.get(it.sourceId)
    ) &&
    // ...and, when its words hold a bracketed number (a table's Source column), every number a source is shown under.
    (!BRACKETED_NUMBER_RE.test(next.text) || sameDisplayNumbers(prev.displayMap, next.displayMap))
);

const BRACKETED_NUMBER_RE = /\[\s*\d/;

/** The same source numbers in both maps. */
function sameDisplayNumbers(
  a: Map<string, number> | undefined,
  b: Map<string, number> | undefined
): boolean {
  if (a === b) return true;
  if ((a?.size ?? 0) !== (b?.size ?? 0)) return false;
  for (const [id, n] of a ?? []) if (b?.get(id) !== n) return false;
  return true;
}

/** A source number left in an answer's words, drawn as the chip of the source it is shown under. */
function LooseCiteChip({
  numbers,
  sourceFor,
  displayMap,
}: {
  numbers: string;
  sourceFor: ReadonlyMap<number, string>;
  displayMap?: Map<string, number>;
}) {
  const items: CiteItem[] = numbers
    .split(",")
    .map((n) => sourceFor.get(Number(n)))
    .filter((id): id is string => Boolean(id))
    .map((sourceId) => ({ sourceId }));
  return items.length ? <CitationGroup items={items} displayMap={displayMap} /> : null;
}

/** A finished answer that is one block of markdown (no chips), parsed once per content. */
const AnswerMarkdown = memo(function AnswerMarkdown({ content }: { content: string }) {
  const markdown = useMemo(() => sanitizeChatMarkdown(content, { isMessageHead: true }), [content]);
  // No chips to point a bracketed number at: the markers are taken out rather than left raw.
  const remarkPlugins = useMemo(() => plugins(NO_NUMBERS, false), []);
  return (
    // Sprint 29.C.4 — shared block-element overrides (table + pre + ul/ol + blockquote).
    <ReactMarkdown remarkPlugins={remarkPlugins} components={moeMarkdownComponents}>
      {markdown}
    </ReactMarkdown>
  );
});

/**
 * The analyst's own message (M4-2): display-sanitized once per content so pasted raw HTML doesn't paint as literal
 * tags. A plain-text render, never markdown: we don't reinterpret the analyst's own typed text.
 */
const UserMessageText = memo(function UserMessageText({ content }: { content: string }) {
  const text = useMemo(() => sanitizeChatMarkdown(content), [content]);
  return <>{text}</>;
});

const responseMaps = new WeakMap<MessageSegment[], Map<string, number>>();
const NO_SEGMENTS_MAP = new Map<string, number>();

/**
 * Sprint 12.5b (Day 2.3) — the per-response source-id → display-number map, built once per segments array: an
 * unchanged message keeps the same map, so its memoised segments skip re-rendering.
 */
export function responseDisplayMapFor(segments: MessageSegment[] | undefined): Map<string, number> {
  if (!segments) return NO_SEGMENTS_MAP;
  let map = responseMaps.get(segments);
  if (!map) {
    map = buildResponseSourceMap(
      segments
        .filter((s): s is Extract<MessageSegment, { type: "cite" }> => s.type === "cite")
        .map((s) => s.sourceIds)
    );
    responseMaps.set(segments, map);
  }
  return map;
}

/**
 * Render a segment array as an inline interleave of markdown prose
 * and `<CitationMarker>`s. Text segments unwrap their top-level
 * `<p>` into a `<span>` so cite markers sit mid-paragraph instead
 * of popping below each chunk; any block elements (headings, lists,
 * code blocks) inside a text segment still render correctly
 * because only the outer paragraph tag is rewritten.
 *
 * Exported for unit testing — the moe-prompt component uses it
 * directly.
 */
export const MessageSegments = memo(function MessageSegments({
  segments,
  displayMap,
  citationLabels,
}: {
  segments: MessageSegment[];
  /**
   * Sprint 12.5b (Day 2.3) — per-response source-id → display-
   * number map. Threaded through to each CitationMarker so the
   * inline [N] markers and the strip below the response stay
   * numerically aligned (response-local numbering, not session-
   * global). When omitted the markers fall back to the s\d+ →
   * digit derivation.
   */
  displayMap?: Map<string, number>;
  /**
   * Phase 1c — tool_use_id → grounding label, populated non-blocking
   * from the `citations:labeled` SSE frame. Keyed by the cite's
   * toolUseId (globally unique), so a flat map resolves the label for
   * any message's cite. Empty whenever TRUST_LABELING is off (no frame
   * arrives) → markers render label-less, exactly as before.
   */
  citationLabels?: ReadonlyMap<string, MoeCitationLabel>;
}) {
  // FIXES 2026-08-09 (3c) — collapse a cite segment that carries the SAME
  // sourceIds as the immediately preceding cite segment: the model calling
  // `cite` twice back to back with identical ids. A rendering
  // invariant, not a behaviour flag (same posture as one-source-per-cite):
  // no data changes, the duplicate segment just isn't emitted a second time.
  // An answer segment with no words in it is not drawn (item 2: no empty message box).
  const drawn = segments.filter((seg) => !isBlankTextSegment(seg));
  const dedupedSegments = mendSplitTables(
    drawn.filter((seg, i) => {
      if (i === 0 || !isCiteSegment(seg)) return true;
      const prev = drawn[i - 1];
      return !isCiteSegment(prev) || !sameSourceIds(seg.sourceIds, prev.sourceIds);
    }),
    displayMap
  );
  // PR M2-A leg 3 — the leaked `table:` directive lead-in only ever appears at
  // the message HEAD, so the head-only strip targets the FIRST text segment.
  const firstTextIndex = dedupedSegments.findIndex((s) => s.type === "text");
  // S4 (D23) — where a chip SITS relative to the claim it marks.
  //
  // The segments arrive in the right ORDER already (text, then the cite
  // for it — `appendCiteSegment` appends after the committed text, and
  // the API emits no offsets for us to get wrong). Everything wrong was
  // in this render, where each segment was its own top-level sibling:
  //
  //   1. A chip is an inline-flex box, so the browser could break the
  //      line before it and the chip began the next line, reading as a
  //      prefix of the sentence after it. CitationMarker now emits a
  //      word joiner in front of every chip, which removes that break
  //      opportunity for every call site.
  //   2. When the preceding text segment's markdown ended in a BLOCK —
  //      a bullet list, a paragraph, a table — the chips were siblings
  //      AFTER that block, which no word joiner can reach. So a cite
  //      that follows a text segment is now rendered INSIDE that
  //      segment's markdown, at its last inline position (see
  //      `remarkTrailingCiteAnchor`): the end of the last list item, of
  //      the last paragraph, or on its own line under a table.
  //   3. What remains at the top level is a cite with no text before it
  //      to belong to. A space separates it from the text that follows,
  //      so the break lands on the chip's RIGHT — except before closing
  //      punctuation, where a space would read as "[2] .".
  const trailingCites = collectTrailingCites(dedupedSegments);
  // Contract §8.1 — adjacent markers group into ONE chip showing the count. A run of cite segments becomes one
  // CitationGroup. Each item carries its cite's claim and verdict; the card shows each claim and verdict once, for
  // all the sources cited with it together, and quotes each source's own passage from the sources store.
  const citeItems = (cites: Extract<MessageSegment, { type: "cite" }>[]): CiteItem[] =>
    cites.flatMap((c) =>
      c.sourceIds.map((sourceId) => ({
        sourceId,
        ...(c.passages?.find((p) => p.sourceId === sourceId)
          ? { passage: c.passages.find((p) => p.sourceId === sourceId) }
          : {}),
        ...(c.claim ? { claim: c.claim } : {}),
        ...((c.label ?? citationLabels?.get(c.toolUseId))
          ? { label: c.label ?? citationLabels?.get(c.toolUseId) }
          : {}),
      }))
    );
  const isLooseCite = (j: number) =>
    isCiteSegment(dedupedSegments[j]) && !trailingCites.consumed.has(j);
  const looseRunFrom = (start: number) => {
    const run: Extract<MessageSegment, { type: "cite" }>[] = [];
    for (let j = start; isLooseCite(j); j += 1) {
      run.push(dedupedSegments[j] as Extract<MessageSegment, { type: "cite" }>);
    }
    return run;
  };
  return (
    <div data-testid="message-segments" className="[&_span.md-inline]:inline">
      {dedupedSegments.map((seg, i) => {
        // Rendered inside the preceding text segment, not here.
        if (trailingCites.consumed.has(i)) return null;
        // Sprint 1B (F-3) — belt-and-braces render fallback. The data
        // boundaries (hydration + live build) already coerce, but a segment
        // that still isn't a well-formed text|cite renders as tag-stripped
        // plain text — NEVER a broken cite marker or raw markup — so it can't
        // throw and poison the rest of the message.
        if (!isValidMessageSegment(seg)) {
          const s = seg as { text?: unknown };
          const text = stripToPlainText(
            typeof s.text === "string" ? s.text : JSON.stringify(seg ?? null)
          );
          return text ? (
            <span key={`f-${i}`} className="md-inline">
              {text}
            </span>
          ) : null;
        }
        // A top-level chip immediately before this text (case 3 above).
        const followsLooseCite =
          isCiteSegment(dedupedSegments[i - 1]) && !trailingCites.consumed.has(i - 1);
        const inlineCites = trailingCites.byTextIndex.get(i);
        // What follows this segment's own chips: prose wants a space
        // between, closing punctuation wants none ("[2] ." is wrong).
        const afterCites = inlineCites ? dedupedSegments[i + 1 + inlineCites.length] : undefined;
        const spaceAfterCites =
          afterCites !== undefined &&
          isValidMessageSegment(afterCites) &&
          afterCites.type === "text" &&
          !startsWithClosingPunctuation(afterCites.text);
        return seg.type === "text" ? (
          <Fragment key={`t-${i}`}>
            {followsLooseCite && !startsWithClosingPunctuation(seg.text) ? " " : null}
            <TextSegment
              text={seg.text}
              isHead={i === firstTextIndex}
              inlineItems={inlineCites ? citeItems(inlineCites) : null}
              spaceAfterCites={spaceAfterCites}
              breakBefore={i === firstTextIndex || opensLine(seg.text)}
              breakAfter={
                !(
                  afterCites !== undefined &&
                  isValidMessageSegment(afterCites) &&
                  afterCites.type === "text" &&
                  !opensLine(afterCites.text)
                )
              }
              displayMap={displayMap}
            />
          </Fragment>
        ) : isLooseCite(i - 1) ? null : (
          // The first of a run of loose cites draws the whole run as one chip.
          <CitationGroup
            key={`c-${seg.toolUseId}`}
            items={citeItems(looseRunFrom(i))}
            displayMap={displayMap}
          />
        );
      })}
    </div>
  );
});

// Sprint 12.5g: `materializeBlock` retired alongside the create_block
// handler. The CreateBlockPayload union it switched on still lives in
// `@simplesurface/shared` for canvas-side block creation paths (the floating
// palette, paste pipeline) — it just isn't a Moe concern anymore.

export interface MoePromptProps {
  workspaceName: string;
  workspaceId?: string;
  /**
   * Docked in another page (the Moe bench's workspace) rather than the app's Moe panel: it renders whether or not the
   * app's panel is open, and takes no window-wide keys (no Tab focus trap, no Esc-to-close) and no app chrome (no
   * header ribbon, no "Watch on bench"). The page opens a chat with `useSessionsStore.getState().openThread(chatId)`.
   */
  docked?: boolean;
  /** The bench's own turns: sent with `bench` on the run request (the bench's trace gate). */
  bench?: boolean;
}

/* ── Multimodal limits (Sprint 36C, mirrors API + locked spec Q5) ── */

/** Home v3 walk S7 — shown while a workspace's chat is still loading (never the empty-workspace line). */
const THREAD_LOADING = "Loading your chat…";

/** Hard cap on attachments per prompt. */
export const MOE_MAX_ATTACHMENTS = 5;
/** Per-image raw byte cap (8 MB; the API's request cap, B-5). */
export const MOE_MAX_IMAGE_BYTES = 8 * 1024 * 1024;
/** Aggregate raw byte cap across all attachments (8 MB: one request, B-5). */
export const MOE_MAX_TOTAL_BYTES = 8 * 1024 * 1024;
/** The one line shown when the staged images are still too big to send together after shrinking. */
export const MOE_IMAGES_TOO_LARGE_TOGETHER =
  "These images are too large to send together. Try fewer at a time.";
/** Allowed MIME types — matches Anthropic's vision support set. */
export const MOE_ALLOWED_IMAGE_TYPES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);
const noop = () => {};

/** A file card's Open. The file may not be loaded yet (a reopened conversation, a file just made), so fetch it first. */
function openMadeDocument(documentId: string) {
  void useDocumentStore
    .getState()
    .openCreatedDocument(documentId)
    .then((opened) => {
      if (opened) useWorkspaceStore.getState().setDocPanelOpen(true);
    });
}

/**
 * Read a File into a base64-encoded string (no `data:` prefix).
 * Returns the base64 payload only; caller pairs it with the file's
 * MIME type when constructing the wire-shape attachment.
 *
 * Pure async, no FileReader leak — the reader instance is captured
 * in the closure and dies with it. Errors surface as the promise
 * rejection so the caller can toast a generic "couldn't read file"
 * message without poking at FileReader internals.
 */
export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== "string") {
        reject(new Error("FileReader did not return a string"));
        return;
      }
      // result is a `data:image/png;base64,...` URL — strip the prefix.
      const commaIdx = result.indexOf(",");
      if (commaIdx === -1) {
        reject(new Error("FileReader result missing data: prefix"));
        return;
      }
      resolve(result.slice(commaIdx + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error("FileReader error"));
    reader.readAsDataURL(file);
  });
}

/**
 * Validate a candidate attachment file. Returns `null` on success
 * or a humane error string on rejection. The string is the
 * toast-message body — keep it short and analyst-readable.
 *
 * Validation order matches user-facing concerns: format first
 * (most likely failure on a wrong-format paste), then per-image
 * size, then count + total. The caller decides which validation
 * to run — count + total live in render state, but format + per-
 * image size are file-intrinsic.
 */
export function validateAttachmentFile(file: File): string | null {
  if (!MOE_ALLOWED_IMAGE_TYPES.has(file.type)) {
    return `Unsupported image type. Use PNG, JPEG, WebP, or GIF.`;
  }
  if (file.size > MOE_MAX_IMAGE_BYTES) {
    const mb = (file.size / 1024 / 1024).toFixed(1);
    return `Image is too large (${mb} MB). Max 8 MB per image.`;
  }
  return null;
}

/**
 * Sprint 36 polish — drag-drop filter helper.
 *
 * Filters a DataTransfer.files array down to the entries that look
 * like images (MIME type starts with "image/"). Per-item format and
 * size validation is the caller's job (handled by `tryStageFiles` →
 * `validateAttachmentFile` so all three entry points — paperclip,
 * paste, drop — use the same gating + toast pipeline).
 *
 * Why a separate helper: the drop event also fires when the user
 * drags a folder, a non-image file, or text. We want to silently
 * skip the obviously non-image entries here so `tryStageFiles`
 * doesn't toast "Unsupported image type" for every random text file
 * that came along — only files with image MIME types reach the
 * validator, where MIME-allowlist toasting IS appropriate (we got
 * a PNG variant we don't support, etc.).
 *
 * Exported for unit testing without spinning up the full component.
 */
export function filterImageFiles(files: FileList | File[]): File[] {
  const list = Array.from(files);
  return list.filter((f) => f.type.startsWith("image/"));
}

/**
 * Sprint 35E — canvas → Moe-message navigation hook.
 *
 * Encapsulates the two-effect dance that consumes a pending scroll
 * hint set by openMoeWithContext (when the analyst clicks "Ask Moe"
 * on a Moe-generated canvas block):
 *
 *   1. SCROLL effect — fires once `currentRunId` matches `hint.runId`
 *      (the run-switch effect in MoePrompt has hydrated the right
 *      thread). Waits 200ms for React to commit the message DOM nodes
 *      added by setMessages, then queries `[data-msg-seq=N]`,
 *      scrollIntoView's the match, applies the amber flash classes
 *      for 1.5s, and clears the hint via `clearHint`.
 *
 *   2. DELETED-RUN fallback — fires after 3s. If the hint is still
 *      pending and `currentRunId` never advanced to `hint.runId`
 *      (the run was deleted server-side, fetchSessionDetail 404'd
 *      and never updated currentRunIdRef → MoePrompt's effect didn't
 *      re-write the store), invokes `onDeletedRun` so the caller can
 *      surface a banner / toast and clears the hint.
 *
 * Lives outside MoePrompt's body so it can be tested in isolation
 * without spinning up react-markdown, the SSE driver, and the rest
 * of the chat surface — see moe-prompt.test.tsx Sprint 35E suite.
 *
 * The 200ms scroll-deferment is empirical: long enough that
 * setMessages → React commit → DOM paint has finished after a
 * hydrate, short enough that the analyst doesn't perceive lag
 * (sub-perceptible at 200ms, the human "this UI froze" threshold
 * starts ~250ms). The 3s fail-timer matches the typical
 * fetchSessionDetail tail latency budget on a warm Cloud Run
 * instance — anything slower is likely a real outage and surfacing
 * the banner is the right call.
 */
export function usePendingScrollToMessage({
  pendingScrollToMessage,
  currentRunId,
  clearHint,
  onDeletedRun,
}: {
  pendingScrollToMessage: { runId: string; sequenceNum: number } | null;
  currentRunId: string | null;
  clearHint: () => void;
  onDeletedRun: () => void;
}) {
  // Effect 1 — scroll + flash once the run id matches.
  useEffect(() => {
    if (!pendingScrollToMessage) return;
    if (currentRunId !== pendingScrollToMessage.runId) return;
    const timer = setTimeout(() => {
      const el = document.querySelector(
        `[data-msg-seq="${pendingScrollToMessage.sequenceNum}"]`
      ) as HTMLElement | null;
      if (!el) {
        // Run switched but message not present — likely deleted or
        // pre-pagination. Clear the hint; no flash.
        clearHint();
        return;
      }
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.classList.add("bg-accent-amber/20", "transition-colors", "duration-1000");
      // After the visible flash window (1.5s), drop the highlight
      // class. Hold the transition class for one more second so the
      // fade-out animation actually plays before we strip it; without
      // that the bg snaps to transparent instantly.
      setTimeout(() => {
        el.classList.remove("bg-accent-amber/20");
        setTimeout(() => el.classList.remove("transition-colors", "duration-1000"), 1000);
      }, 1500);
      clearHint();
    }, 200);
    return () => clearTimeout(timer);
  }, [pendingScrollToMessage, currentRunId, clearHint]);

  // Effect 2 — deleted-run fallback after 3s.
  useEffect(() => {
    if (!pendingScrollToMessage) return;
    const failTimer = setTimeout(() => {
      // Re-read the store inside the timer to guard against the case
      // where the scroll effect fired in the meantime (cleared the
      // hint, currentRunId now matches). The dependency array would
      // re-run this effect on hint changes, but we want the snapshot
      // at firing time, not effect-creation time.
      const stillPending = useWorkspaceStore.getState().pendingScrollToMessage;
      const liveRunId = useSessionsStore.getState().currentRunId;
      if (!stillPending) return;
      if (liveRunId !== stillPending.runId) {
        clearHint();
        onDeletedRun();
      }
    }, 3000);
    return () => clearTimeout(failTimer);
  }, [pendingScrollToMessage, clearHint, onDeletedRun]);
}

// Sprint 12.5 (2.4) retired the magnetic dock here. The pre-12.5
// MOE_DOCK_DIMENSIONS / MOE_STORAGE_KEY / MOE_ALLOWED_EDGES /
// MOE_DEFAULT_DOCK constants moved into apps/web/lib/dock-state.ts
// (storage key changed shape with the new schema; old persisted
// values are dropped and the defaults take over).
//
// Sprint 35 Phase A: containerRef prop retired. Moe no longer drags
// itself relative to a container — it docks as a flex sibling in
// the workspace row (MoePanel parent) and fills its parent slot.

/**
 * Issue #11 — every SSE event type that can legitimately fire mid-stream on
 * BOTH a live send and a cold-resumed stream, marked REQUIRED (not the
 * optional shape `RunMoeOptions` uses for every caller). `sharedMidRunHandlers`
 * below is the single implementation satisfying this type; both `runMoe` call
 * sites spread it. Adding a new field here without adding it to that object
 * is a compile error — the "impossible by construction" bar, not a reminder
 * to keep two hand-typed literals in sync.
 */
type MidRunHandlers = Required<
  Pick<RunMoeOptions, "onCitationsLabeled" | "onCreditWarning" | "onSpendSettled">
>;

// Sprint 12.5b (Day 3.3): workspaceName parameter retained even
// though the visible context pill is gone — Moe's
// openMoeWithContext flow + a few internal labels still read it.
// Tunable wording for side chats lives in lib/side-chat-words.ts (one name on every surface).
export { SIDE_CHAT_MARKER, BACK_TO_MAIN_CHAT } from "@/lib/side-chat-words";
/** Tunable wording: another chat was opened while Moe is still answering in this one. */
export const OPENS_WHEN_DONE =
  "Moe is still answering here. The chat you picked opens when the answer is done.";

/** What "Roll back to here" under answer `i` takes out: every message from the next question on. */
function rolledBackCount(messages: ChatMessage[], i: number): number {
  const next = messages.findIndex((m, j) => j > i && m.role === "user");
  if (next < 0) return 0;
  return (
    messages
      .slice(next)
      // Counted as the strip counts them (rewind-run.ts messageCount): questions, and answers with words.
      .filter((m) => m.role === "user" || (!m.isError && m.content.trim().length > 0)).length
  );
}

/** What a chat row does, through the chat's latest handlers (the object itself never changes, so rows stay memoised). */
interface ChatMessageRowActions {
  copy: (i: number) => void;
  putOnCanvas: (i: number) => void;
  showOnCanvas: (blockIds: string[]) => void;
  addToReport: (i: number) => void;
  branch: (messageId: string) => void;
  rewind: (messageId: string, i: number) => void;
  retry: (text: string) => void;
  pickReply: (text: string, messageId: string) => void;
  chooseUpdate: ReturnType<typeof useSmartUpdate>["choose"];
  openReport: (documentId: string) => void;
  /** S6 — a first deck outline's sign-off, sent as the analyst's message; false when nothing was sent. */
  sendOutlineSignOff: (text: string) => boolean;
}

interface ChatMessageRowProps {
  /** The message as the thread holds it. */
  storedMsg: ChatMessage;
  i: number;
  /** The run ended with no answer and nothing else to show: the error line stands in (item 2). */
  standIn: boolean;
  /** The last message, while Moe is still answering it. */
  streamingTail: boolean;
  /** The last message, while the paused card speaks for it. */
  pausedTail: boolean;
  isStreaming: boolean;
  isRateLimited: boolean;
  /** The question right above this last message (Retry sends it again); else null. */
  retryText: string | null;
  copied: boolean;
  chatId: string | null;
  docked: boolean;
  /** "Roll back to here" would take messages out. */
  canRewind: boolean;
  /** A custom agent answers: its name and the neutral glyph, never "Moe". */
  customAgent: boolean;
  agentName: string;
  citationLabels: ReadonlyMap<string, MoeCitationLabel>;
  /** Its "Reply with" chips are still live. */
  showReplies: boolean;
  /** A newer answer has words: this one's next questions go. */
  olderThanNewest: boolean;
  /** Its file's card is drawn by an earlier message. */
  duplicateCard: boolean;
  /** The offers it points to that another answer draws, comma separated (a string, so the memo holds). */
  cardsShownElsewhere: string;
  offerSuperseded: boolean;
  reportEmptied: boolean;
  workflowSuperseded: boolean;
  filingHandlers: FilingHandlers;
  actions: ChatMessageRowActions;
}

/**
 * One message of the chat, drawn from props alone: the message, its place in the thread and the chat state that
 * touches it. Memoised, so a frame of the answer being written, a keystroke in the message box or a store change
 * re-renders the row that changed, never every past message (the chat froze on long threads, 7 Nov).
 */
const ChatMessageRow = memo(function ChatMessageRow({
  storedMsg,
  i,
  standIn,
  streamingTail,
  pausedTail,
  isStreaming,
  isRateLimited,
  retryText,
  copied,
  chatId,
  docked,
  canRewind,
  customAgent,
  agentName,
  citationLabels,
  showReplies,
  olderThanNewest,
  duplicateCard,
  cardsShownElsewhere,
  offerSuperseded,
  reportEmptied,
  workflowSuperseded,
  filingHandlers,
  actions,
}: ChatMessageRowProps) {
  const msg: ChatMessage = standIn
    ? { ...storedMsg, isError: true, content: "run_errored" }
    : storedMsg;
  // Sprint 12.5b (Day 2.3): build a per-response
  // source-id → display-number map by walking the
  // message's cite segments in order. The same map
  // drives the inline [N] markers AND the strip
  // below the response, so [1] in the prose is the
  // first chip in the strip (per-response, not
  // session-global).
  // Built once per segments array (an unchanged message keeps its map, so it is not re-rendered).
  const responseDisplayMap =
    msg.role === "assistant" ? responseDisplayMapFor(msg.segments) : NO_SEGMENTS_MAP;
  // Release #73 — the byline links go on a finished answer only: not while it streams, not on an
  // error, an /update card or outcome, a turn that is only a file, and not while Moe asks
  // something (a clash, an off-plan detour).
  const moeAsks = filingAsks(msg.filing);
  const bylineActions: BylineActions | null =
    msg.role === "assistant" &&
    !msg.isError &&
    !msg.updateCard &&
    !msg.isUpdateOutcome &&
    !streamingTail &&
    (Boolean(msg.segments?.length) || Boolean(msg.content.trim())) &&
    !moeAsks
      ? {
          copied,
          onCopy: () => actions.copy(i),
          canvasLink: (
            <MoePutOnCanvasButton
              {...(msg.canvasBlockIds ? { blockIds: msg.canvasBlockIds } : {})}
              sessionId={chatId}
              {...(msg.sequenceNum !== undefined ? { sequenceNum: msg.sequenceNum } : {})}
              onPut={() => actions.putOnCanvas(i)}
              onShow={actions.showOnCanvas}
              className={BYLINE_LINK}
            />
          ),
          onAddToReport: filingIsFiled(msg.filing) ? null : () => actions.addToReport(i),
          addDisabled:
            isStreaming || msg.filing?.kind === "pending" || msg.filing?.kind === "filing",
          // Branch and Roll back act on a saved answer (its id), and wait while Moe answers or files.
          ...(msg.messageId && chatId && !docked
            ? {
                onBranch: () => actions.branch(msg.messageId!),
                ...(canRewind ? { onRewind: () => actions.rewind(msg.messageId!, i) } : {}),
                chatActionsDisabled:
                  isStreaming || msg.filing?.kind === "pending" || msg.filing?.kind === "filing",
              }
            : {}),
          ...(msg.messageId && chatId && !docked
            ? {
                onSomethingWrong: () =>
                  openFeedback({ threadId: chatId, messageId: msg.messageId! }),
              }
            : {}),
        }
      : null;
  return (
    <div
      // Sprint 35E — when the message was hydrated from
      // moeMessages (post-fetchSessionDetail), it carries
      // a sequenceNum which we expose as data-msg-seq for
      // the canvas → Moe-message scroll effect's query
      // selector. Client-only placeholders (the empty
      // assistant row at stream start; user messages
      // appended optimistically before the server
      // assigns a sequence) don't have a sequenceNum and
      // intentionally don't carry the attribute — the
      // scroll target is always a persisted message.
      data-msg-seq={msg.sequenceNum}
      {...(msg.messageId ? { "data-message-id": msg.messageId } : {})}
      className="min-w-0 max-w-full"
    >
      {msg.role === "user" ? (
        <div
          data-testid={`moe-user-message-${i}`}
          className="bg-paper-cream rounded-md px-3 py-2 text-[13px] text-ink-dark"
        >
          {/* M4-2 — same display sanitizer as the assistant path
            (M2-A) so pasted raw HTML doesn't paint as literal
            tags in the user's own bubble. Display-only: what's
            stored/sent to the model is untouched. No
            isMessageHead — the leading-directive strip is an
            assistant-only artifact, never something a user
            types. Plain markdown/plain-text messages pass
            through byte-identical since this stays a plain-text
            render (no ReactMarkdown) — we don't reinterpret the
            user's own typed text as markdown. */}
          {msg.canvasAsk ? (
            <CanvasAskLine ask={msg.canvasAsk} testId={`moe-user-message-canvas-ask-${i}`} />
          ) : null}
          {msg.quotes?.length ? (
            <div className="mb-1.5">
              <QuoteCards quotes={msg.quotes} testId={`moe-user-message-quotes-${i}`} />
            </div>
          ) : null}
          <UserMessageText content={msg.content} />
          {msg.sentImages && msg.sentImages.length > 0 ? (
            <SentImages images={msg.sentImages} />
          ) : null}
          {msg.attachedFileNames && msg.attachedFileNames.length > 0 && (
            <ul
              data-testid={`moe-user-message-files-${i}`}
              aria-label="Files sent with this message"
              className="mt-1.5 flex flex-wrap gap-1"
            >
              {msg.attachedFileNames.map((name, k) => (
                <li
                  key={`${name}-${k}`}
                  className="inline-flex max-w-[220px] items-center gap-1 rounded-sm bg-paper-white/70 px-1.5 py-0.5 text-[11px] text-ink-medium"
                >
                  <FileText size={10} className="flex-shrink-0" aria-hidden />
                  <span className="truncate">{name}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div
          className="group/answer relative min-w-0 rounded-sm text-[13px] text-ink-medium leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30"
          // The byline's links show on hover or focus of the answer, so a finished answer can be
          // reached by keyboard.
          {...(bylineActions ? { tabIndex: 0, "aria-label": "Moe's answer" } : {})}
        >
          {/* Release #73 — the byline: the name (PR agent-identity A.1: a custom agent's own name and the
            neutral Bot glyph, never "Moe" for another agent). The answer's links sit under its body. */}
          <AnswerByline
            icon={
              customAgent ? (
                <Bot size={10} className="text-accent-amber" />
              ) : (
                <MoeIcon size={10} className="text-accent-amber" />
              )
            }
            name={agentName}
          />

          {/* The working strip (contract §8.1): above the answer slot, the live line and counter while Moe
            works, then the done line. Not part of the answer: Copy, Add to simpledoc and Put on canvas
            read the answer's segments. */}
          {msg.work ? <WorkingStrip work={msg.work} ack={msg.ack} /> : null}

          {/* Error block — styled distinctly from normal prose
          so the analyst can tell at a glance that something
          failed. Also carries a role=alert so screen readers
          announce it. */}
          {msg.isError && (
            <div
              role="alert"
              className="flex items-start gap-2 px-2.5 py-2 bg-semantic-error/8 border border-semantic-error/25 rounded-md text-[12px] text-ink-dark"
            >
              <AlertCircle size={14} className="text-semantic-error flex-shrink-0 mt-px" />
              <div className="flex-1 min-w-0">
                <div className="font-semibold text-semantic-error mb-0.5">
                  {moeErrorHeading(msg.content)}
                </div>
                {/* Moe UX audit: humanize the raw error (e.g.
                  "firecrawl_timeout … exceeded 30000ms") into
                  plain, actionable English. The raw text is not
                  shown, not even as a tooltip. */}
                <div className="text-ink-medium break-words">{humanizeMoeError(msg.content)}</div>
                {moeErrorHeading(msg.content) === OUT_OF_FUNDS_HEADING ? <BalanceOverLine /> : null}
                {(() => {
                  // Launch A-N5: an admin whose company balance isn't set up goes straight to it.
                  // Launch B-6: a balance that ran out gets Add funds, in place of Retry.
                  const link = moeErrorLink(msg.content);
                  return link ? (
                    <Link
                      href={link.href}
                      data-testid="moe-error-link"
                      className="mt-1 inline-block font-medium text-ink-dark underline"
                    >
                      {link.label}
                    </Link>
                  ) : null;
                })()}
              </div>
              {retryText !== null && moeErrorRetryable(msg.content) && (
                <button
                  type="button"
                  onClick={() => actions.retry(retryText)}
                  // Not while the rate limit holds the input (B-6): it would only be refused again.
                  disabled={isStreaming || isRateLimited}
                  data-testid="moe-retry-button"
                  className="flex-shrink-0 px-2.5 py-1 rounded text-[11px] font-medium bg-accent-amber text-on-accent hover:bg-accent-amber-light transition-colors duration-fast disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30"
                >
                  {moeErrorAction(msg.content)}
                </button>
              )}
            </div>
          )}

          {/* PR-B2 — readable, copyable tool-result cards (connectors). */}
          {msg.toolCalls && msg.toolCalls.length > 0 && <MoeToolCards calls={msg.toolCalls} />}

          {!msg.isError && (
            <div data-testid="moe-answer" className={ANSWER_PROSE}>
              {/* Sprint 6: segment-aware rendering. When
              the message has interleaved text + cite
              segments, render each segment inline so
              citation markers land mid-sentence. For
              messages with only one text segment (or
              a legacy message with no segments at all),
              fall back to the normal markdown path so
              block elements (headings, lists, tables)
              render as intended. */}
              {msg.role === "assistant" && msg.segments && segmentsHaveCites(msg.segments) ? (
                <MessageSegments
                  segments={msg.segments}
                  displayMap={responseDisplayMap}
                  citationLabels={citationLabels}
                />
              ) : msg.content ? (
                // PR M2-A legs 1+3 — sanitized the same way the segment path is; parsed once per content.
                <AnswerMarkdown content={msg.content} />
              ) : null}
            </div>
          )}

          {/* On a finished answer, "Copy · Put on canvas · Add to simpledoc" under its body (14 Oct). */}
          <AnswerActions actions={bylineActions} />
          {/* Comms — the simpledoc guide, under the newest answer that can be added (it shows once, ever). */}
          {bylineActions?.onAddToReport && !olderThanNewest ? <SimpledocGuide /> : null}

          {/* Under Moe's questions, ready replies; under an answer, the next questions (contract §8.1).
            Never both. */}
          {/* They answer Moe's questions: gone once the analyst has sent the next message, or used one. */}
          <ReplyChips
            replies={showReplies ? msg.answerReplies?.replies : undefined}
            onPick={(text) => actions.pickReply(text, msg.answerReplies!.messageId)}
          />
          {/* Only under the newest answer, as after a reload. An older answer's go once a newer
            answer arrives, not when the next question is sent: a link can still be clicked (and is
            queued) while Moe is answering. */}
          <NextQuestions
            state={msg.filing}
            answerNext={msg.answerNext}
            hidden={moeAsks || Boolean(msg.answerReplies?.replies.length) || olderThanNewest}
            handlers={filingHandlers}
            onAddToSimpledoc={
              bylineActions?.onAddToReport && !bylineActions.addDisabled
                ? bylineActions.onAddToReport
                : null
            }
          />

          {msg.images?.length ? (
            <MoeChatImages
              images={msg.images}
              words={msg.receipt?.words.picture}
              onPutOnCanvas={(image) => {
                const put = putPictureOnCanvas(
                  image,
                  chatId && msg.sequenceNum !== undefined
                    ? { runId: chatId, sequenceNum: msg.sequenceNum }
                    : undefined
                );
                if (!put.ok) toast("The canvas is still loading — try again in a moment");
              }}
            />
          ) : null}

          {msg.document ? <MoeDocumentCard {...msg.document} onOpen={openMadeDocument} /> : null}

          {/* Smart update — the working row, which-document choice, proposal or note for /update and
            /docx. A reloaded proposal reads itself from the server by id. */}
          {msg.updateCard ? (
            <UpdateCardView
              card={msg.updateCard}
              onChoose={actions.chooseUpdate}
              onOpenDocument={actions.openReport}
            />
          ) : null}

          {/* Moe's edits of a DOCX in this turn: what actually changed, from the editor's read-back. */}
          {msg.editLines?.map((l) => (
            <p key={l.id} data-testid="moe-edit-line" role="status" className={QUIET}>
              {l.text}
            </p>
          ))}

          {/* H5 — what Moe did, from the turn's record; C2's Keep · Undo beside the canvas line. */}
          <MoeReceipt receipt={msg.receipt} canvasChangeKey={msg.canvasChangeKey} />

          {/* Release #73 — a file Moe offered or made in this turn: the offer, the running line, the
            card. Read from the server by id, so it is the same after a reload. */}
          {msg.fileOfferIds?.length || msg.offerPointerIds?.length ? (
            <MessageOffers
              offerIds={msg.fileOfferIds ?? []}
              pointerIds={msg.offerPointerIds ?? []}
              cardShown={(id) => cardsShownElsewhere.split(",").includes(id)}
              onOpen={openMadeDocument}
              superseded={offerSuperseded}
              reportEmptied={reportEmptied}
              chatId={chatId}
              onSend={actions.sendOutlineSignOff}
            />
          ) : null}
          {/* feat/workflows: the one Start card for a workflow job, then how it ran. */}
          {msg.workflowJobId ? (
            <WorkflowJobCard
              jobId={msg.workflowJobId}
              onOpen={openMadeDocument}
              superseded={workflowSuperseded}
              chatId={chatId}
            />
          ) : null}
          {!msg.fileOfferIds?.length && msg.fileJobId && !duplicateCard ? (
            <FileJobView jobId={msg.fileJobId} onOpen={openMadeDocument} chatId={chatId} />
          ) : null}

          {/* The lead line: the filed line and at most one nudge; or, when Moe asks, only the question
            and its answers. */}
          <FilingView
            state={msg.filing}
            words={msg.receipt?.words.filed}
            handlers={filingHandlers}
            holding={streamingTail}
            chatId={chatId}
          />

          {/* Stopped marker — muted footer line on any
          assistant message the user stopped from the
          client. Sits under the prose so the partial
          streamed content (if any) is preserved and
          read first.

          D9 (2026-09-18) — the copy says who stopped it
          and nothing more (STOPPED_RUN_COPY). Stop does
          halt the server-side run now (the explicit
          cancel route, Inc 8.7b), so the old "may
          continue in the background" caveat described
          behaviour that no longer exists. */}
          {msg.cancelled &&
            !pausedTail &&
            !msg.receipt?.lines.some((l) => l.kind === "stopped") && (
              <div
                className="mt-1.5 text-[10px] text-ink-light font-italic italic"
                data-testid="moe-cancelled-marker"
              >
                {/* Sprint 25.1 (P1-B) — unified copy via
                shared constant. Same string Moe card +
                run-status panel use. */}
                {STOPPED_RUN_COPY}
              </div>
            )}

          {/* Phase 8 / Inc 8.7-web — honest incomplete-stream
            notice. The resumed stream skipped event ids (frames
            aged out of the Redis buffer before this client read
            them), so the text above is a partial reconstruction.
            The complete answer is saved server-side; we tell the
            truth rather than render the truncation as final. */}
          {msg.incompleteStream && (
            <div
              className="mt-1.5 text-[10px] text-ink-light italic"
              data-testid="moe-incomplete-stream-marker"
            >
              Reconnected — some streamed output was dropped. The complete answer is saved; reload
              this conversation to view it.
            </div>
          )}

          {/* S4 UI hygiene (2026-09-20): the horizontally
            scrolling strip of source chips that used to
            sit here was removed. The sources under an
            answer are already reachable twice — the
            inline [N] citation links in the prose, and
            the "N sources found" collapsible row below —
            and a third copy earned none of the width.
            `responseDisplayMap` (built above) still
            numbers the inline [N] markers per response. */}

          {/* Sprint 12.5g: "Insert N → Canvas" pending-
              blocks UI retired alongside the create_block
              handler. Chat-only Moe never produces blocks
              for confirmation. */}

          {/* Sprint 12.5b (Day 4.4): "Send to Canvas"
              and "Insert in Doc" buttons removed —
              Sprint 12 scope leak. The Sprint 12
              clipboard flow (Ctrl+C from Moe → Ctrl+V
              into the canvas or doc) is the
              replacement; no explicit "send"
              affordance needed. */}
        </div>
      )}
    </div>
  );
});

/**
 * A file card frame onto the answer being written (the last row, an assistant one). One handler for the live send and
 * the re-attached stream: live, 10 Dec, a chat re-attached to a running reply dropped these frames, so no Make slides
 * card was drawn until a reload.
 */
function applyFileCardFrame(
  event: ToolCallEvent,
  setMessages: (update: (prev: ChatMessage[]) => ChatMessage[]) => void
): void {
  // Release #73 — Moe offered a file: the offer goes under this answer (read from the server by id).
  if (event.name === MAKE_FILE_TOOL) {
    const offerId = offerIdFromToolOutput(event.output);
    if (!offerId) return;
    setMessages((prev) => {
      const last = prev[prev.length - 1];
      if (!last || last.role !== "assistant") return prev;
      if (last.fileOfferIds?.includes(offerId)) return prev;
      // One card per answer, the latest (api routes/moe/one-card.ts): an offer after a workflow's Start card puts that
      // card away. Earlier offers stay listed; the server marked them replaced, so the re-read below makes them draw
      // nothing.
      const { workflowJobId: _put, ...rest } = last;
      void _put;
      return [
        ...prev.slice(0, -1),
        { ...rest, fileOfferIds: [...(last.fileOfferIds ?? []), offerId] },
      ];
    });
    // A new card replaces the chat's open deck card on the server (C4b), and the store reads a card once: the cards
    // read as open are read again, so a replaced one stops drawing at once.
    const files = useFileJobsStore.getState();
    for (const [id, e] of Object.entries(files.offers))
      if (id !== offerId && e.offer?.status === "open" && !e.offer.jobId)
        void files.loadOffer(id, { force: true });
    return;
  }

  // Moe asked for a card the chat already has open: this answer points to it (a link, never a second card).
  if (event.name === OFFER_POINTER_FRAME) {
    const offerId = (event.output as { openOfferId?: unknown } | null)?.openOfferId;
    if (typeof offerId !== "string" || !offerId) return;
    setMessages((prev) => {
      const last = prev[prev.length - 1];
      if (!last || last.role !== "assistant") return prev;
      if (last.offerPointerIds?.includes(offerId)) return prev;
      return [
        ...prev.slice(0, -1),
        { ...last, offerPointerIds: [...(last.offerPointerIds ?? []), offerId] },
      ];
    });
    return;
  }

  // feat/workflows: Moe offered a workflow job: its Start card goes under this answer (read by id).
  if (event.name === WORKFLOW_JOB_TOOL) {
    const jobId = (event.output as { jobId?: unknown } | null)?.jobId;
    if (typeof jobId !== "string" || !jobId) return;
    setMessages((prev) => {
      const last = prev[prev.length - 1];
      if (!last || last.role !== "assistant") return prev;
      return [...prev.slice(0, -1), { ...last, workflowJobId: jobId }];
    });
    // One card per answer: an offer this answer showed before the Start card was put away (replaced) on the server, so
    // the open cards are read again and it stops drawing.
    const files = useFileJobsStore.getState();
    for (const [id, e] of Object.entries(files.offers))
      if (e.offer?.status === "open" && !e.offer.jobId) void files.loadOffer(id, { force: true });
  }
}

export function MoePrompt({
  workspaceName: _workspaceName,
  workspaceId,
  bench = false,
  docked = false,
}: MoePromptProps) {
  const {
    moePanelOpen,
    toggleMoePanel,
    stagedMoePrompt,
    clearStagedPrompt,
    activeContext,
    clearActiveContext,
    // Sprint 35E — canvas → Moe-message navigation. The hint is set
    // by openMoeWithContext when the analyst clicks "Ask Moe" on a
    // Moe-generated canvas block; the effect below consumes + clears
    // it after the scroll + flash runs (or after the deleted-run
    // fallback fires).
    pendingScrollToMessage,
    setPendingScrollToMessage,
    pendingMoeAttachment,
    setPendingMoeAttachment,
    pendingMoeQuote,
    setPendingMoeQuote,
    moeDocSelection,
    setMoeDocSelection,
    pendingMoeAutoRun,
    clearPendingMoeAutoRun,
    // Smart update: a simple.doc "open beside the chat" is the target of /update and /docx.
    docPanelOpen,
    // PR agent-identity — the chat surfaces (message header, composer
    // placeholder, empty-state pitch) need to know which agent is
    // actually answering, the same way MoeAgentSwitcher does. Reading
    // it here (rather than only via getState() at submit time) makes
    // the label reactive to a mid-session agent switch.
    activeAgentId,
  } = useWorkspaceStore(
    // Only what the chat reads: a change elsewhere in the workspace (a pane resized, a tab opened) re-renders nothing.
    useShallow((s) => ({
      moePanelOpen: s.moePanelOpen,
      toggleMoePanel: s.toggleMoePanel,
      stagedMoePrompt: s.stagedMoePrompt,
      clearStagedPrompt: s.clearStagedPrompt,
      activeContext: s.activeContext,
      clearActiveContext: s.clearActiveContext,
      pendingScrollToMessage: s.pendingScrollToMessage,
      setPendingScrollToMessage: s.setPendingScrollToMessage,
      pendingMoeAttachment: s.pendingMoeAttachment,
      setPendingMoeAttachment: s.setPendingMoeAttachment,
      pendingMoeQuote: s.pendingMoeQuote,
      setPendingMoeQuote: s.setPendingMoeQuote,
      moeDocSelection: s.moeDocSelection,
      setMoeDocSelection: s.setMoeDocSelection,
      pendingMoeAutoRun: s.pendingMoeAutoRun,
      clearPendingMoeAutoRun: s.clearPendingMoeAutoRun,
      docPanelOpen: s.docPanelOpen,
      activeAgentId: s.activeAgentId,
    }))
  );
  // Sourced the same way MoeAgentSwitcher resolves the active agent:
  // activeAgentId null (or not found in the list) falls back to Moe.
  const { agents: agentList } = useAgents();
  const activeAgent = activeAgentId
    ? (agentList.find((a) => a.id === activeAgentId) ?? null)
    : null;
  const activeAgentName = activeAgent ? activeAgent.name : "Moe";
  // 2026-05-15 — Moe prompt drag-to-resize. The textarea's height
  // ceiling reads from the store; the analyst drags a top-edge
  // handle to set it. Live drag state overrides the persisted value
  // during a drag (commit on pointerup) so the panel tracks the
  // cursor without thrashing localStorage on every intermediate
  // pixel. Null in the store means "use the 72px default."
  const moePromptHeight = useWorkspaceStore((s) => s.moePromptHeight);
  const setMoePromptHeight = useWorkspaceStore((s) => s.setMoePromptHeight);
  const [promptDragHeight, setPromptDragHeight] = useState<number | null>(null);
  // Sprint 35 Phase B — Skills/LLMOps trigger retired from the
  // Moe header overflow menu. Skills are now a top-level tab in
  // MoePanel; the ribbon's overflow menu only carries actions
  // that don't have a tab home (currently the customization
  // detail rows). Pre-35B: toggleLLMOpsSlideOver + llmopsOpen
  // gated the overflow-menu Skills row.
  // Sprint 12.5b (Day 3.3): activeContext + clearActiveContext remain
  // wired (still used for scope state internally) even though the
  // visible context pill in the header was removed.
  void activeContext;
  void clearActiveContext;
  // Sprint 9 audit: removed `useAuthStore((s) => s.token)` — under
  // the Sprint-7 compat shim it always returned null, and the guard
  // in `sendMessage` below (`if (!text.trim() || !token …)`) killed
  // every send. `runMoe` resolves the live Clerk token internally.
  // Sprint 12.5b (Day 4.4): blocks + addBlock selectors used to
  // back the handleSendToCanvas path. Both were removed when the
  // "Send to Canvas" button retired; the canvas-block-create event
  // handler at line ~840 reads addBlock directly from
  // useCanvasStore.getState() so React subscriptions aren't needed.

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  // Issue #26 / money M2 — the chat's saved total (`spent_usd`, US dollars) on hydrate (handleSelectSession), so a
  // reopened chat shows what it cost straight away; turns that end on this page add their own (ChatMessage.spentUsd).
  // Reset to 0 everywhere `setMessages([])` starts a fresh conversation.
  const [hydratedBaselineUsd, setHydratedBaselineUsd] = useState(0);
  // Migration 0108 (fork lineage) — non-null when the open conversation is a
  // "side thread": drives the persistent "Side thread from turn N · back to
  // main thread" breadcrumb. The parent is canonical, always; the fork says
  // so on every screen. Set on hydrate, cleared on a fresh conversation.
  const [forkLineage, setForkLineage] = useState<{
    parentRunId: string;
    forkedAtSequence: number | null;
  } | null>(null);
  // The chat's rewinds ("Roll back to here") as its last read returned them, kept with the chat they belong to so a
  // switch to another chat never shows them.
  const [rewinds, setRewinds] = useState<{ runId: string; list: SessionRewind[] } | null>(null);
  // "Roll back to here" asked: the answer and how many messages after it leave the chat (the dialog says so).
  const [rewindAsk, setRewindAsk] = useState<{
    messageId: string;
    count: number;
    kept: string[];
  } | null>(null);
  const [rewindBusy, setRewindBusy] = useState(false);
  const [chatActionNote, setChatActionNote] = useState<string | null>(null);
  // The quote cards in the message box: any number, from any answers, each removable. Read at send time.
  const [quotes, setQuotes] = useState<ComposerQuote[]>([]);
  const quotesRef = useRef<ComposerQuote[]>([]);
  quotesRef.current = quotes;
  const quoteKeyRef = useRef(0);
  // A card's note when its words are cut or left out by the limit for quoted words (as the server will cut them).
  const quoteNotes = useMemo(() => quotesAsSent(quotes).notes, [quotes]);
  // Phase 1c — non-blocking citation grounding labels, keyed by the cite's
  // tool_use_id (globally unique → one flat map covers every message's
  // cites). Populated from the `citations:labeled` SSE frame, which only
  // arrives when TRUST_LABELING is on; otherwise this stays empty and the
  // inline markers render label-less, exactly as before. We never reset it
  // on conversation switch: the keys are unique per cite, so stale entries
  // can never match a different turn's marker, and a fresh load (which has
  // no labels yet — persistence is 1c.2) simply starts empty.
  const [citationLabels, setCitationLabels] = useState<Map<string, MoeCitationLabel>>(
    () => new Map()
  );
  // Merge an incoming `citations:labeled` frame into the label map. Shared
  // by the live-send and cold-resume runMoe calls. Functional updater →
  // no stale-closure risk; we clone so React sees a new reference.
  const handleCitationsLabeled = useCallback((event: CitationsLabeledSseEvent) => {
    if (event.labels.length === 0) return;
    setCitationLabels((prev) => {
      const next = new Map(prev);
      for (const entry of event.labels) next.set(entry.toolUseId, entry.label);
      return next;
    });
  }, []);

  // Credit lifecycle (run-lifecycle hardening, PR-2): a low-balance warning refreshes the sidebar chip (it tints
  // amber on its own low-balance threshold).
  const handleCreditWarning = useCallback((_event: CreditWarningSseEvent) => {
    broadcastCreditsRefresh();
  }, []);
  // A charge settled: the balance just changed, and the frame says to what (the caller's own balance), so the chip
  // moves with the charge rather than after a second read. What the turn cost comes from its done line (run:summary).
  const handleSpendSettled = useCallback((event: SpendSettledSseEvent) => {
    broadcastCreditsRefresh(
      typeof event.balanceUsd === "number" ? { balanceUsd: event.balanceUsd } : undefined
    );
  }, []);
  // The working strip: each step, the voice's line and the summary go to the run's own turn (the last assistant
  // message). Shared by the live send and the cold-resume re-attach (which opens its bubble first).
  const updateTailWork = useCallback((fn: (work: WorkState) => WorkState) => {
    setMessages((prev) => {
      for (let j = prev.length - 1; j >= 0; j -= 1) {
        const m = prev[j];
        if (m?.role !== "assistant") continue;
        const next = [...prev];
        next[j] = { ...m, work: fn(m.work ?? startWork(Date.now())) };
        return next;
      }
      return prev;
    });
  }, []);
  const handleActivity = useCallback(
    (event: MoeActivitySseEvent) => updateTailWork((w) => applyActivity(w, event)),
    [updateTailWork]
  );
  const handleActivityPhrased = useCallback(
    (event: { stepId: string; text: string }) =>
      updateTailWork((w) => applyPhrased(w, event.stepId, event.text)),
    [updateTailWork]
  );
  // The time left from recent turns (F1 rule): the strip counts it down, never up.
  const handleEstimate = useCallback(
    (estimate: RunEstimate) => updateTailWork((w) => applyEstimate(w, estimate)),
    [updateTailWork]
  );
  // The done line, and (money M2) what the turn was charged, for the "this chat" footer.
  const handleRunSummary = useCallback((summary: MoeRunSummary) => {
    setMessages((prev) => {
      const tail = [...prev].reverse().find((m) => m.role === "assistant");
      if (!tail) return prev;
      return attachToLastAssistant(prev, {
        work: applySummary(tail.work ?? startWork(Date.now()), summary),
        spentUsd: chargedUsdOf(summary),
      });
    });
  }, []);
  /** The answer arrived, or the run ended without one: the strip folds into its done line. */
  const foldTailWork = useCallback(
    () => updateTailWork((w) => foldWork(w, Date.now())),
    [updateTailWork]
  );
  // Issue #11 — the mid-run event surface that fires on EITHER a live send or a cold-resumed stream, built through
  // ONE implementation. `MidRunHandlers` marks every field REQUIRED, so adding one to that alias without adding it
  // here is a compile error at both call sites. The strip's handlers are not in it: the cold resume opens its bubble
  // before a step lands, so it wraps them.
  const sharedMidRunHandlers: MidRunHandlers = useMemo(
    () => ({
      onCitationsLabeled: handleCitationsLabeled,
      onCreditWarning: handleCreditWarning,
      onSpendSettled: handleSpendSettled,
    }),
    [handleCitationsLabeled, handleCreditWarning, handleSpendSettled]
  );
  const [input, setInput] = useMoeDraft(workspaceId);
  // Sprint 1B (G-2) — composer send-mode (Enter vs ⌘/Ctrl+Enter). Persisted to
  // localStorage; default ⌘/Ctrl+Enter. Local state (composer-scoped), seeded
  // from storage on mount.
  const [sendMode, setSendMode] = useMoeSendMode();
  // A4 — the send-mode glyph is platform-specific (⌘↵ on Mac, Ctrl↵
  // elsewhere). Starts false (server-safe default, matches the non-Mac
  // glyph) and resolves client-side on mount — same seed-after-mount idiom
  // as sendMode above — so SSR/hydration never sees a platform mismatch.
  const [isMacPlatform, setIsMacPlatform] = useState(false);
  useEffect(() => {
    setIsMacPlatform(detectApplePlatform(typeof navigator === "undefined" ? undefined : navigator));
  }, []);
  // The chat's tier ($ everyday / $$ in-depth). A new chat starts on the user's last pick; an opened chat shows its
  // own (set on hydrate). The next message carries it, and the server keeps it for the chat from then on.
  const [tier, setTier] = useState<MoeTier>("casual");
  const tierRef = useRef<MoeTier>("casual");
  useEffect(() => {
    const last = loadLastTier();
    tierRef.current = last;
    setTier(last);
  }, []);
  const changeTier = useCallback((next: MoeTier) => {
    tierRef.current = next;
    setTier(next);
    saveLastTier(next);
  }, []);
  const cycleSendMode = useCallback(() => {
    setSendMode(toggleSendMode(sendMode));
  }, [sendMode, setSendMode]);
  // Sprint 1B (G-4) — follow-ups enqueued WHILE a run streams. Cancellable
  // chips; the front auto-sends when the current run ends. Monotonic id counter
  // keeps chip keys + targeted cancel stable across re-renders.
  const [promptQueue, setPromptQueue] = useState<QueuedPrompt[]>([]);
  const queueIdRef = useRef(0);
  // Sprint 36C — staged image attachments. Local component state
  // (not a store) because attachments are transient per-send and
  // shouldn't survive a workspace switch. Object URLs are revoked
  // in `removeAttachment` and at submit time so we don't leak.
  const [attachedImages, setAttachedImages] = useState<StagedAttachment[]>([]);
  // Wave 1 — files Moe reads with the next message: uploaded with the paperclip / drop, or @-mentioned. Every change
  // goes through `updateFiles`, which keeps the ref current synchronously, so back-to-back picks can't pass the cap
  // and an upload finishing later updates the right chip.
  const [attachedFiles, setAttachedFiles] = useState<StagedFile[]>([]);
  const attachedFilesRef = useRef<StagedFile[]>([]);
  const updateFiles = useCallback((fn: (prev: StagedFile[]) => StagedFile[]) => {
    const next = fn(attachedFilesRef.current);
    attachedFilesRef.current = next;
    setAttachedFiles(next);
  }, []);
  // Sprint 36 polish — drag-drop visual feedback. Flips true while a
  // drag is hovering the input row; the wrapper div tints with an
  // amber ring while the flag is set so the analyst sees "drop here"
  // before they release.
  const [dragActive, setDragActive] = useState(false);
  // Composer drawer: choose the next-chat model or run a connector.
  // Opened by typing "@" or via the composer chevron.
  const [showMentionMenu, setShowMentionMenu] = useState(false);
  // Which "/" suggestion is highlighted (the list shows while the whole message is one `/token`).
  const [slashCursor, setSlashCursor] = useState(0);
  // Where the caret sat in the message box when "@" opened the menu, so focus can go back to the same spot.
  const mentionCaretRef = useRef<{ start: number; end: number } | null>(null);
  // PR-B3 — direct connector run. Set when the analyst picks a tool from
  // the command menu's "Tools" group; drives the inline parameter strip
  // rendered above the composer (DirectToolRunStrip). Null when no tool is
  // queued. On a successful run the strip's result is appended as a
  // synthetic assistant message so MoeToolCards renders the readable card.
  const [pendingToolRun, setPendingToolRun] = useState<ConnectorSummary | null>(null);
  // Hidden file input for the paperclip button — `useRef` over
  // `useState` because we never re-render based on its presence.
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  // K6 — collaboration: Can view has no Moe composer.
  const collabViewOnly = useCollabViewOnly();
  // Sprint 35E — inline error banner shown above the chat thread when
  // the canvas → Moe-message navigation can't complete (e.g. the run
  // referenced by the canvas block was deleted server-side). Set by
  // the deleted-run fallback effect; auto-cleared after 4s. We use an
  // inline banner rather than a toast because Moe doesn't have a toast
  // primitive in the chat surface today and adding one for a single
  // edge case would over-couple the panel to a global toaster.
  const [navErrorBanner, setNavErrorBanner] = useState<string | null>(null);

  // #33 — interrupted-run resume. When a generation is interrupted (the
  // user navigated away / hit Cancel / the stream aborted before a
  // terminal run:completed), `pausedTurn` holds the last user prompt so
  // we can re-send it on Resume. The backend has NO chat-resume
  // endpoint: resume === re-POST the last user turn with the same
  // sessionId, which regenerates the assistant reply cleanly. Null when
  // there's nothing to resume.
  // D9 (2026-09-18) — `cancelled` is true when the hydrated run's
  // `stop_reason` is durably "cancelled" (the analyst clicked Stop, not a
  // dropped connection). Only the reload/select-session hydrate path below
  // sets it; the live onInterrupted path never does, since a mid-stream
  // client-side Stop already renders `msg.cancelled` directly and never
  // reaches pausedTurn. See `handleSelectSession` for why this can only be
  // known post-hydrate, and `MoePausedResume` for the copy it swaps.
  const [pausedTurn, setPausedTurn] = useState<{
    userText: string;
    cancelled?: boolean;
  } | null>(null);
  /** The question of a run hydrated while still working: Resume for it only if its re-attach finds nothing. */
  const heldPausedTurnRef = useRef<{ userText: string; cancelled?: boolean } | null>(null);
  // Sprint M3-A (A3) — which message's "Copy answer" button is showing the
  // transient "Copied" state. At most one at a time (a click always fires
  // on THIS message), so a single index (not a Set) is enough.
  const [copiedAnswerIndex, setCopiedAnswerIndex] = useState<number | null>(null);
  // #33 — tracks whether the in-flight run reached a terminal state
  // (run:completed / run:errored / rate-limit). The
  // unmount + cancel paths read this to decide whether an abort was a
  // genuine interruption (run still in flight → offer Resume) or just a
  // teardown after the run already finished (nothing to resume). A ref
  // (not state) because the unmount cleanup closure must read the latest
  // value without re-subscribing.
  const runFinalizedRef = useRef(true);
  // Mirror of the last user prompt text for the in-flight run, so the
  // unmount handler can stash it into a resume hint even though it can't
  // call setState on a torn-down component (it writes a module-scoped
  // pending hint the next mount drains — see below).
  const inFlightUserTextRef = useRef<string | null>(null);
  // Point 67 — which send is the current one (bumped per send), so a late callback from an earlier send's run can
  // tell it is no longer the live turn.
  const turnSeqRef = useRef(0);
  // Point 67 — the current send's run reached the server (`run:started`). Stop says "you stopped this run" only then.
  const runStartedThisTurnRef = useRef(false);
  // Sprint 16.5 §3.1 — skill-event → canvas handlers. Stable identity
  // (memoized inside the hook) so spreading them into runMoe options
  // doesn't trigger reconnects on each chat re-render. See
  // `lib/skill-event-canvas-handlers.ts` header.
  //
  // Sprint 35C — wire the chat-side observer that folds skill
  // lifecycle deltas into the in-flight assistant message's
  // `skillRuns` array. The observer mutates the message most
  // recently appended (the assistant message currently streaming);
  // the chip renderer below the existing toolStatus row turns the
  // array into inline progress UI. The callback is wrapped in
  // Plain-chat canvas spawn handler (skills system removed in PR-DEL —
  // there are no more per-message skill chips / artifact strips).
  const canvasSpawnHandler = useCanvasBlockSpawnHandler();
  // Sprint 35 Phase B — internal "chat" / "history" view toggle
  // retired. History was promoted from a within-Moe view swap to a
  // top-level MoePanel tab; this component now only renders the
  // chat surface. The Sprint 8 history-view branch + the MoeRibbon
  // overflow-menu "Conversation history" entry that drove it both
  // retired alongside.
  // Sprint 17.6.3c — rate-limit input lock. When a 429 fires (daily
  // token cap or per-minute ceiling), we capture the unblock epoch
  // and the flavor + lock both the textarea and Send button until
  // the wall clock crosses it. The chat error row is still emitted
  // by 17.6.3b's onError formatter; this state powers the input-area
  // affordances (countdown chip + disabled controls) so the analyst
  // sees the lock both at the message level AND at the action level.
  //
  // Invariants:
  //   - `rateLimitedUntil === null` means "input is free" — no lock,
  //     no chip, controls behave normally.
  //   - When set, it's an absolute epoch ms; the tick effect below
  //     re-renders every second to update the chip and clears state
  //     when Date.now() crosses the threshold.
  //   - The flavor drives chip copy: daily-cap shows "Daily Moe
  //     budget reached. Resets in <duration>"; per-minute / unknown
  //     shows "Rate limited — try again in <Ns>".
  const [rateLimitedUntil, setRateLimitedUntil] = useState<number | null>(null);
  const [rateLimitFlavor, setRateLimitFlavor] = useState<RateLimitFlavor | null>(null);
  // Re-render every second while a lock is active so the countdown
  // chip stays accurate. We don't store seconds-remaining as state —
  // we derive it on each tick from `Date.now()` to avoid drift.
  const [, setNowTickMs] = useState<number>(0);
  useEffect(() => {
    if (rateLimitedUntil === null) return;
    const id = window.setInterval(() => {
      const now = Date.now();
      if (now >= rateLimitedUntil) {
        setRateLimitedUntil(null);
        setRateLimitFlavor(null);
        return;
      }
      setNowTickMs(now);
    }, 1000);
    return () => window.clearInterval(id);
  }, [rateLimitedUntil]);
  const rateLimitSecondsRemaining =
    rateLimitedUntil !== null ? Math.max(0, Math.ceil((rateLimitedUntil - Date.now()) / 1000)) : 0;
  const isRateLimited = rateLimitedUntil !== null && rateLimitSecondsRemaining > 0;

  // Sprint 17.5.2b — Moe-header badges. Two signals analysts care
  // about at a glance:
  //
  //   1. Persona forked: workspace has overridden the default Moe
  //      persona body. The runtime is using a customized voice /
  //      domain framing.
  //   2. Custom model: workspace has at least one model override
  //      (per-skill or workspace-default). At least one skill in
  //      this workspace runs on a non-default model.
  //
  // Both read from the existing commands-store cache. Lazy-loaded
  // on Moe panel mount so the panel doesn't pay the round-trip
  // cost when the user hasn't opened Moe in this session yet.
  const loadPersonaForksForWorkspace = useCommandsStore((s) => s.loadPersonaForksForWorkspace);
  useEffect(() => {
    if (!workspaceId) return;
    void loadPersonaForksForWorkspace(workspaceId);
  }, [workspaceId, loadPersonaForksForWorkspace]);
  // Sprint 8: sessions store drives the currentRunId (threaded to
  // the next POST as sessionId). Non-reactive writes go through
  // `useSessionsStore.getState()` so we don't eat re-renders on
  // every unrelated list change.
  // Home v3 walk B1 — the run pointer is read only for THIS workspace, and every write here is stamped with it, so
  // a chat from the workspace the analyst just left can never be fetched or continued in this one.
  const currentRunIdFromStore = useSessionsStore((s) =>
    workspaceId && s.currentRunWorkspaceId === workspaceId ? s.currentRunId : null
  );
  // Item E / money M2 — what this chat cost, in US dollars: the saved total from the ledger's record (spent_usd), plus
  // each turn that ended on this page at its done line's amount. So the footer equals the charged done lines. Derived,
  // never counted up: a replayed or re-priced summary replaces its turn's amount, and a saved turn never carries one.
  // File jobs that ended on this page are added too (money fix, 7 Nov): the saved total was read before they ended, and
  // the History row reads the same ledger, so the footer and the row agree without a reload.
  const endedFileCharges = useFileJobsStore((st) => st.endedCharges);
  const sessionSpentUsd = useMemo(
    () =>
      hydratedBaselineUsd +
      messages.reduce((sum, m) => sum + (m.spentUsd ?? 0), 0) +
      endedJobsUsd(endedFileCharges, currentRunIdFromStore),
    [messages, hydratedBaselineUsd, endedFileCharges, currentRunIdFromStore]
  );
  const setCurrentRunIdInStore = useCallback(
    (runId: string | null) =>
      useSessionsStore.getState().setCurrentRunId(runId, workspaceId ?? null),
    [workspaceId]
  );
  // Home v3 walk S7 — while this workspace's chat list (or the chat it points at) is still on its way, the panel says
  // so instead of showing the empty-workspace line for a few seconds.
  const sessionsListPending = useSessionsStore((s) => {
    if (!workspaceId) return false;
    const entry = s.sessionsByWorkspace[workspaceId];
    return !entry || entry.loading;
  });
  const [threadLoadTimedOut, setThreadLoadTimedOut] = useState(false);
  // Re-walk N2 — known at mount: a workspace that was just created has no chat to load.
  const [freshWorkspace] = useState(() =>
    workspaceId ? isFreshWorkspaceLaunch(workspaceId) : false
  );
  const autoRunPending = useWorkspaceStore((s) => s.pendingMoeAutoRun !== null);
  // Adopt a run id set without a workspace (palette, canvas "open in Moe", the bench) and drop one from another
  // workspace — before any passive effect below can read it.
  useLayoutEffect(() => {
    if (!workspaceId) return;
    const claim = () => useSessionsStore.getState().claimRunScope(workspaceId);
    claim();
    return useSessionsStore.subscribe(claim);
  }, [workspaceId]);
  // Platform admins only: every stream frame and file event goes to the Moe bench's channel, and the header links to
  // the bench following this chat. Anyone else gets no channel and no link.
  const isPlatformAdmin = useIsPlatformAdmin();
  const relayFrame = useMoeBenchRelay(isPlatformAdmin, workspaceId ?? null, () =>
    useSessionsStore.getState().currentRunIdIn(workspaceId)
  );
  // Shown in the app's Moe panel when it is open; docked in another page (the bench), always.
  const panelOpen = moePanelOpen || docked;
  // The panel's chat tabs hold "+" and the answering chat's close while Moe answers (moe-chat-tabs.tsx).
  useEffect(() => {
    if (docked) return;
    useMoeChatTabs.getState().setStreaming(isStreaming);
  }, [docked, isStreaming]);
  useEffect(() => {
    if (docked) return;
    return () => useMoeChatTabs.getState().setStreaming(false);
  }, [docked]);
  const refreshSessionsAction = useSessionsStore((s) => s.refreshSessions);
  // The sessions list is fetched on mount (not only when History opens), so the panel's auto-resume of the most
  // recent chat has the list to read. Guarded so a fetch SessionsPanel just kicked off is not stomped on.
  useEffect(() => {
    if (!workspaceId) return;
    const entry = useSessionsStore.getState().sessionsByWorkspace[workspaceId];
    if (entry && (entry.loading || entry.loadedAt !== null)) return;
    void refreshSessionsAction(workspaceId);
  }, [workspaceId, refreshSessionsAction]);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // Sprint 35 Phase A: panelRef anchors the focus-trap loop. Pre-35
  // this was named `dockRef` because the same element was both the
  // drag target (for the magnetic dock) and the focus-trap root; the
  // dock retired alongside the float chrome, but the focus trap stays
  // and still needs a stable handle on the panel root.
  const panelRef = useRef<HTMLDivElement>(null);
  // The thread: a selection inside one of Moe's answers there shows the Reply chip.
  const threadRef = useRef<HTMLDivElement>(null);
  const stopRef = useRef<(() => void) | null>(null);
  // Sprint 5: keep the current Moe runId around so the SSE handlers
  // can key into `useSourcesStore` (sessions are keyed by runId)
  // without having to thread it through every callback.
  const currentRunIdRef = useRef<string | null>(null);
  /** Whether this chat is still on the page (H7: a stopped turn's receipt is read after the Stop). */
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // The run this tab started. A follow-up here is not another tab's stale view, so it does not wait on a server read.
  const ownedRunIdRef = useRef<string | null>(null);
  // Set while a send is re-entering after the server-run check, so the check runs once.
  const skipServerRunCheckRef = useRef(false);
  // A second press while the other-tab check is in flight must not start another read or send.
  const sendCheckInFlightRef = useRef(false);
  // S6 — set while a send waits for a deck card's edits to be saved, so a second press sends nothing more.
  const cardFlushInFlightRef = useRef(false);
  const skipCardFlushRef = useRef(false);
  // Inc 8.7-web-2 / PR3b — stop() for an in-flight cold-resume stream (reload
  // re-attach). Aborting it releases the /resume reader so the producer's
  // grace deadline re-arms. Cancelled before starting a new cold-resume or
  // switching sessions, so two reloads can't double-stream into one canvas.
  const coldResumeStopRef = useRef<(() => void) | null>(null);
  // The key of the reading on screen (runShownKey), set by each full hydrate; null after a failed one. A turn streamed
  // in this tab leaves it behind on purpose: the next came-back then reads the thread in full, once.
  const shownRunRef = useRef<string | null>(null);
  // One came-back check at a time.
  const cameBackReadRef = useRef(false);
  // Sprint 12.5g: runContextSourceRef + pendingCanvasBlocksRef
  // retired with the create_block handler. Doc/pdf-scope vs.
  // canvas-scope routing was create_block-only; chat-only Moe
  // doesn't auto-insert anything anywhere.

  // Sprint 35 Phase A: dock state, drag handlers, dockStyle, and the
  // grip handler bundle all retired with the float chrome. The Moe
  // panel now lives in the workspace flex row (see MoePanel) and
  // fills its parent slot — no positioning state to track.
  // Sprint 41: the no-op `grip` + `isDraggingMoe` placeholders that
  // fed MoeRibbon's retired drag-handle prop also dropped — MoeRibbon
  // no longer accepts those props.

  // Unmount stops the live run, on the next tick. Strict mode's simulated unmount remounts at once, and the mount
  // clears the pending stop, so a run sent from the dashboard is not aborted before its request goes out (point 67).
  const unmountStopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (unmountStopTimerRef.current !== null) {
      clearTimeout(unmountStopTimerRef.current);
      unmountStopTimerRef.current = null;
    }
    return () => {
      unmountStopTimerRef.current = setTimeout(() => {
        unmountStopTimerRef.current = null;
        stopRef.current?.();
      }, 0);
    };
  }, []);

  // Follow the bottom only while the reader is there. Scrolled up, nothing moves their view; new content offers "Jump to
  // latest" instead. The signature changes only when something new is visibly there, so a re-read of the same thread
  // (the tab regaining focus) rebuilds `messages` without offering a jump.
  const lastMessage = messages[messages.length - 1];
  const threadSignature = `${messages.length}:${lastMessage?.content.length ?? 0}:${lastMessage?.segments?.length ?? 0}:${lastMessage?.work?.steps.length ?? 0}`;
  const {
    showJump: showJumpToLatest,
    onScroll: onThreadScroll,
    followNow: followThreadNow,
    jumpToLatest,
  } = useFollowBottom({
    scrollRef: threadRef,
    trigger: messages,
    signature: threadSignature,
    streaming: isStreaming,
    resetKey: currentRunIdFromStore ?? null,
  });

  // Textarea height is analyst-controlled.
  //
  // 2026-05-15 — pre-fix the prompt auto-grew between an 88px floor
  // and a 200px ceiling regardless of analyst preference; analysts
  // reported it felt "a little too big" at rest, with no way to
  // change it. Now the textarea sits at whatever height the analyst
  // has set (default 72px = ~3 lines of 13px text at leading-snug).
  // A long paste scrolls internally rather than blowing the input
  // past the chosen size; the analyst drags the top-edge ResizeHandle
  // (mounted below) to give themselves more room. Live drag state
  // overrides the persisted value during a drag (commit on pointerup)
  // so the panel tracks the cursor without thrashing localStorage.
  const effectivePromptHeight =
    promptDragHeight ?? moePromptHeight ?? MOE_PROMPT_HEIGHT_DEFAULTS.DEFAULT;

  useEffect(() => {
    if (moePanelOpen && inputRef.current) {
      setTimeout(() => inputRef.current?.focus(), 200);
    }
  }, [moePanelOpen]);

  // Sprint 17.5.3a — focus trap inside the Moe panel while open.
  //
  // Pre-17.5.3 the panel had focus-on-open (above) + Esc-to-close
  // (header onKeyDown), but Tab from the last interactive element
  // moved focus OUT of the panel into the canvas behind it. Keyboard
  // users would press Tab to reach the Send button after typing,
  // press Tab again to (incorrectly) explore canvas affordances,
  // and lose the Moe context.
  //
  // Implementation: a window-level keydown listener gated on
  // moePanelOpen. On Tab/Shift+Tab, if the next focus target would
  // be outside the panel, redirect to the first/last focusable
  // element inside the panel.
  //
  // Why not the `inert` attribute on siblings: would also block
  // pointer events (the Moe panel is a non-modal dialog — users
  // CAN click outside while it's open; the magnetic-dock + canvas-
  // resize interactions stay live). `inert` would break that.
  //
  // Why not a focus-trap library: ~30 lines + zero deps. The set of
  // focusable elements inside the panel is small (input, send,
  // close, drag-handle, history-toggle, message action buttons) so
  // the standard querySelectorAll('[tabindex]:not([tabindex="-1"]),
  // a[href], button:not(:disabled), input:not(:disabled),
  // textarea:not(:disabled)') is fast enough to recompute per Tab.
  useEffect(() => {
    // Docked in another page, the chat is one part of it: the page's own Tab order stands.
    if (!moePanelOpen || docked) return;
    const FOCUSABLE_SELECTOR =
      'a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const panel = panelRef.current;
      if (!panel) return;
      const focusables = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (el) => el.offsetParent !== null // skip hidden
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;

      // If active is OUTSIDE the panel, pull focus back to first.
      // This covers the case where focus drifted to the canvas
      // (e.g. user clicked there) and they tab back into Moe.
      if (active && !panel.contains(active)) {
        e.preventDefault();
        first.focus();
        return;
      }

      // Wrap forward (Tab past last → first).
      if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
        return;
      }

      // Wrap backward (Shift+Tab past first → last).
      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [moePanelOpen, docked]);

  // Sprint 37 — Moe auto-resumes the most recent chat on panel open.
  //
  // History:
  //   - Pre-12.5f: `currentRunId` persisted across panel-close/reopen
  //     within the same page lifetime — continuation by default.
  //   - 12.5f Bug G reversed that to "every reopen starts fresh"
  //     because a stale topic was anchoring follow-up questions hours
  //     later.
  //   - Sprint 37 reverses again — analysts flagged the empty welcome
  //     on every reopen as friction; their muscle memory expects the
  //     last conversation to still be there. The [+] new-conversation
  //     button in the ribbon stays the explicit clean-slate path.
  //     First-time analysts (no sessions yet) still see MoeWelcome.
  //
  // Behavior on close → open:
  //   1. If the sessions list for this workspace is non-empty, set
  //      `currentRunId` to the most recent session id. The Sprint 35B
  //      effect below (`useEffect` watching `currentRunIdFromStore`)
  //      hydrates the messages array as soon as the id diverges from
  //      the in-flight ref.
  //   2. If the sessions list is still loading at panel-open time
  //      (race: workspace just mounted, panel opened immediately
  //      before the /sessions GET landed), subscribe to the store
  //      until the list settles, then apply rule (1) once. The
  //      subscription clears as soon as it fires or the panel closes
  //      so we don't keep an open subscription past its useful life.
  //   3. If sessions resolve to an empty list (first-time analyst,
  //      cleared history), keep the fresh-conversation state so
  //      MoeWelcome renders.
  //
  // Guard on `!isStreaming` so an in-flight run isn't decapitated by
  // a panel reopen mid-stream.
  const moePanelOpenPrev = useRef(false);
  useEffect(() => {
    const prev = moePanelOpenPrev.current;
    moePanelOpenPrev.current = moePanelOpen;
    if (!moePanelOpen) return;
    if (prev) return; // already open; not a transition
    if (isStreaming) return; // don't yank live state
    if (!workspaceId) return;

    // Don't override if there's already a currentRunId in the store
    // (e.g. user clicked a session row in the History tab right as
    // the panel opened) — the auto-resume should only fire when the
    // store is in its "fresh" state.
    const sessionsState = useSessionsStore.getState();
    if (sessionsState.currentRunId !== null) return;
    // New chat (unsent): keep the empty welcome; do not yank back the last History row.
    if (preferFreshMoeChat(workspaceId)) return;

    function pickMostRecent(): string | null {
      const entry = useSessionsStore.getState().sessionsByWorkspace[workspaceId!];
      if (!entry || entry.runs.length === 0) return null;
      // Sessions list is newest-first (upsertSession prepends; the
      // fetcher returns ORDER BY started_at DESC) — index 0 is the
      // most recent.
      return entry.runs[0].id;
    }

    const entry = sessionsState.sessionsByWorkspace[workspaceId];
    if (entry && !entry.loading) {
      const recent = pickMostRecent();
      if (recent) {
        setCurrentRunIdInStore(recent);
        // The handleSelectSession effect below will hydrate messages
        // once currentRunIdFromStore propagates through the selector.
        return;
      }
      // Empty sessions list → fall through to fresh-state defaults.
    } else {
      // List hasn't loaded yet. Subscribe until it settles, then
      // apply the same rule once. Unsubscribe defensively when the
      // panel closes mid-wait (effect cleanup) or after firing.
      let cleared = false;
      const unsubscribe = useSessionsStore.subscribe((s) => {
        if (cleared) return;
        const e = s.sessionsByWorkspace[workspaceId];
        if (!e) return;
        if (e.loading) return;
        cleared = true;
        unsubscribe();
        // Only apply if the panel is still open AND nothing else has
        // claimed currentRunId in the meantime.
        if (!useWorkspaceStore.getState().moePanelOpen) return;
        if (useSessionsStore.getState().currentRunIdIn(workspaceId) !== null) return;
        if (preferFreshMoeChat(workspaceId)) return;
        if (e.runs.length === 0) return;
        setCurrentRunIdInStore(e.runs[0].id);
      });
      return () => {
        // Torn down before the list arrived (StrictMode's dev re-run, or a
        // dependency change): forget this transition so the re-run waits for
        // the list again instead of exiting on `prev` with nobody waiting.
        if (!cleared) moePanelOpenPrev.current = prev;
        cleared = true;
        unsubscribe();
      };
    }

    // Fresh-state defaults — no recent session to resume.
    setCurrentRunIdInStore(null);
    currentRunIdRef.current = null;
    setMessages([]);
    setHydratedBaselineUsd(0);
    setForkLineage(null);
    useSourcesStore.getState().setActiveSession(null);
  }, [moePanelOpen, isStreaming, workspaceId, setCurrentRunIdInStore]);

  // Root fix for cross-workspace stale-run 404s.
  //
  // `currentRunId` is a single GLOBAL value in the sessions store, but
  // Moe runs are workspace-scoped (the moe_runs rows are filtered by
  // workspaceId on both list and detail). Without this reset, switching
  // workspaces leaves `currentRunId` pointing at the PREVIOUS
  // workspace's run, so the next hydration fires
  // `fetchSessionDetail(newWorkspace, oldRunId)` → 404 `run_not_found`.
  // (Layer 1's classifyRunHydrationOutcome now swallows that 404
  // gracefully, but the real bug is the stale pointer crossing the
  // workspace boundary — fix it at the source.)
  //
  // On a real A→B switch we drop the pointer + displayed thread so B
  // starts from a clean slate; B's own most-recent chat re-resumes on
  // the next panel-open via the Sprint 37 auto-resume effect above.
  // The initial mount (prev === null) is skipped so we don't clobber
  // that first-paint auto-resume. A mid-stream switch is left alone
  // (the `isStreaming` guard) — rare, and Layer 1 backstops any 404.
  const prevWorkspaceIdRef = useRef<string | null>(null);
  useEffect(() => {
    const prev = prevWorkspaceIdRef.current;
    const next = workspaceId ?? null;
    prevWorkspaceIdRef.current = next;
    if (prev === null || prev === next) return;
    if (isStreaming) return;
    currentRunIdRef.current = null;
    setCurrentRunIdInStore(null);
    setMessages([]);
    setHydratedBaselineUsd(0);
    setForkLineage(null);
    useSourcesStore.getState().setActiveSession(null);
  }, [workspaceId, isStreaming, setCurrentRunIdInStore]);

  // Pass 14: stage a pre-packaged prompt into the input instead of
  // auto-firing it. The user reviews / edits, then presses Send
  // (or hits Enter). This was previously a 300 ms setTimeout that
  // invoked sendMessage directly — the "Moe started talking before
  // I could see what it was going to say" class of bug.
  //
  // We do NOT clear activeContext here. activeContext is the durable
  // scope; stagedMoePrompt is a one-shot pre-fill, independent of
  // scope. Calling clearStagedPrompt after consumption prevents a
  // stale prompt from re-populating the textarea on later renders.
  useEffect(() => {
    if (!moePanelOpen || !stagedMoePrompt) return;
    const { prompt, append } = stagedMoePrompt;
    if (prompt) {
      // A prompt chip (review N-11) keeps what the analyst typed and adds its text on a new line.
      setInput(append ? (current) => withChipText(current, prompt) : prompt);
    }
    // Focus the input so the user can edit immediately or just hit
    // Enter if the pre-fill is already what they want. rAF ensures
    // the textarea has rendered its height-adjusted size before we
    // move cursor / selection.
    requestAnimationFrame(() => inputRef.current?.focus());
    clearStagedPrompt();
  }, [stagedMoePrompt, moePanelOpen, clearStagedPrompt]);

  // Phase 2 (BlockShell) — canvas → Moe image-attachment bridge.
  //
  // When the analyst clicks Send-to-Moe on an image block, BlockShell
  // fetches the bytes and writes them to `pendingMoeAttachment`. We
  // pick the payload up here and fold it into the local
  // `attachedImages` state so the existing chip surface + send-time
  // base64 path light up unchanged. One-shot: we clear the slot
  // immediately so a remount doesn't double-stage.
  useEffect(() => {
    if (!pendingMoeAttachment) return;
    // Build a synthetic File from the base64 payload so the existing
    // attachedImages plumbing (file.size for total checks, file.type
    // for validation, FileReader for send-time encoding) works
    // without a separate code path.
    const { mediaType, dataBase64, sizeBytes, previewUrl, alt } = pendingMoeAttachment;
    try {
      // Decode base64 → Uint8Array → Blob → File. atob is the inverse
      // of btoa; the resulting binary string maps 1:1 to byte values.
      const binary = atob(dataBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const blob = new Blob([bytes], { type: mediaType });
      const ext = mediaType.split("/")[1] || "png";
      const file = new File(
        [blob],
        `canvas-${alt.slice(0, 20).replace(/\W+/g, "-") || "image"}.${ext}`,
        {
          type: mediaType,
        }
      );
      const id =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `canvas-att-${Date.now()}`;
      setAttachedImages((prev) => {
        // Respect the same cap as paste/paperclip. If we're at the
        // cap, toast and drop the canvas push.
        if (prev.length >= MOE_MAX_ATTACHMENTS) {
          toast(
            `Couldn't attach canvas image — Moe already has ${MOE_MAX_ATTACHMENTS} images staged.`
          );
          try {
            URL.revokeObjectURL(previewUrl);
          } catch {
            // No-op
          }
          return prev;
        }
        return [
          ...prev,
          {
            id,
            file,
            previewUrl,
            sizeMB: sizeBytes / 1024 / 1024,
          },
        ];
      });
    } catch {
      toast("Couldn't decode canvas image — only the prompt was staged");
      try {
        URL.revokeObjectURL(previewUrl);
      } catch {
        // No-op
      }
    } finally {
      // Clear the slot so a remount doesn't double-stage. The store
      // setter no longer revokes the previewUrl — MoePrompt now owns
      // the URL once the payload lands in attachedImages, and the
      // remove/send-time lifecycle revokes it like any other chip.
      setPendingMoeAttachment(null);
    }
  }, [pendingMoeAttachment, setPendingMoeAttachment]);

  // Sprint 12.5b (Day 4.4): handleSendToCanvas + handleSendToDocument
  // removed. The "Send to Canvas" / "Insert in Doc" buttons that
  // called them were retired with the same lock; the Sprint 12
  // clipboard pipeline replaces both as the way content moves from
  // Moe responses into workspace surfaces.

  // ── Sprint 36C — multimodal attach handlers ────────────────────
  //
  // Three entry points for staging an attachment, all of which
  // funnel through `tryStageFiles` so the validation + count cap +
  // total-bytes cap live in one place:
  //   - paperclip click → file picker → `<input>` change event;
  //   - paste on textarea → clipboard items containing images;
  //   - drag-drop on the input row (Sprint 36 polish) → DataTransfer
  //     files split by `stageAnyFiles`: images staged, readable files uploaded.
  //
  // `tryStageFiles` rejects with a toast and returns the list of
  // accepted files. The caller pushes those onto `attachedImages`.
  // We compute the cap-checks against the LIVE state (functional
  // setter form) so back-to-back paste events don't race past the
  // limit by reading a stale `attachedImages.length`.
  const stageShrunkFiles = useCallback((files: File[]) => {
    if (files.length === 0) return;
    setAttachedImages((prev) => {
      const remainingSlots = MOE_MAX_ATTACHMENTS - prev.length;
      if (remainingSlots <= 0) {
        toast(`You can attach at most ${MOE_MAX_ATTACHMENTS} images per message.`);
        return prev;
      }
      const currentTotal = prev.reduce((sum, a) => sum + a.file.size, 0);
      const accepted: StagedAttachment[] = [];
      let runningTotal = currentTotal;
      for (const file of files) {
        if (accepted.length >= remainingSlots) {
          toast(
            `Only the first ${remainingSlots} of your ${files.length} files were attached (max ${MOE_MAX_ATTACHMENTS}).`
          );
          break;
        }
        const err = validateAttachmentFile(file);
        if (err) {
          toast(err);
          continue;
        }
        if (runningTotal + file.size > MOE_MAX_TOTAL_BYTES) {
          toast(MOE_IMAGES_TOO_LARGE_TOGETHER);
          continue;
        }
        runningTotal += file.size;
        accepted.push({
          id:
            typeof crypto !== "undefined" && "randomUUID" in crypto
              ? crypto.randomUUID()
              : `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          file,
          previewUrl: URL.createObjectURL(file),
          sizeMB: file.size / 1024 / 1024,
        });
      }
      return prev.concat(accepted);
    });
  }, []);

  // A photo is scaled down first (long edge 2048 px, JPEG), so a normal phone photo fits the server's 8 MB of images
  // per request; the checks above then run on what will actually be sent.
  const tryStageFiles = useCallback(
    (files: File[]) => {
      if (files.length === 0) return;
      void Promise.all(files.map((f) => shrinkImage(f))).then(stageShrunkFiles);
    },
    [stageShrunkFiles]
  );

  // Wave 1 — a file Moe can read (PDF, Word, PowerPoint, Excel, CSV/TSV, JSON, text, markdown) is uploaded to the
  // workspace through the same upload the sidebar uses, without opening it, and sent as a document id. Its chip
  // says while it uploads and if it fails.
  const stageFileUploads = useCallback(
    (files: File[]) => {
      if (files.length === 0) return;
      const room = MOE_MAX_FILES - attachedFilesRef.current.length;
      if (room <= 0) {
        toast(`You can attach at most ${MOE_MAX_FILES} files per message.`);
        return;
      }
      if (files.length > room) {
        toast(
          `Only the first ${room} of your ${files.length} files were attached (max ${MOE_MAX_FILES}).`
        );
      }
      const staged = files.slice(0, room).map((file) => ({
        file,
        chip: {
          id:
            typeof crypto !== "undefined" && "randomUUID" in crypto
              ? crypto.randomUUID()
              : `file-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          name: file.name || "Untitled file",
          status: "uploading",
        } satisfies StagedFile,
      }));
      updateFiles((prev) => prev.concat(staged.map((s) => s.chip)));
      const settle = (id: string, patch: Partial<StagedFile>) =>
        updateFiles((prev) => prev.map((f) => (f.id === id ? { ...f, ...patch } : f)));
      for (const { file, chip } of staged) {
        if (file.size > MOE_MAX_UPLOAD_BYTES) {
          settle(chip.id, { status: "failed", error: tooBigChipText(file) });
          continue;
        }
        // Browsers often report "" for .md / .tsv; store it under the type its extension names.
        const type = readableUploadMimeType(file.name);
        const upload = type && file.type !== type ? new File([file], file.name, { type }) : file;
        useDocumentStore
          .getState()
          .uploadFile(upload, { open: false })
          .then((documentId) =>
            settle(
              chip.id,
              documentId
                ? { status: "ready", documentId }
                : { status: "failed", error: "No workspace is open." }
            )
          )
          .catch((err: unknown) =>
            settle(chip.id, { status: "failed", error: uploadFailureText(err) })
          );
      }
    },
    [updateFiles]
  );

  // Paperclip and drop: images are staged inline (existing path); files Moe can read are uploaded; anything else
  // is refused with a plain line.
  const stageAnyFiles = useCallback(
    (files: File[]) => {
      const images = files.filter((f) => f.type.startsWith("image/"));
      const readable = files.filter(
        (f) => !f.type.startsWith("image/") && readableUploadMimeType(f.name) !== null
      );
      if (images.length + readable.length < files.length) {
        toast(
          "Moe can read PDF, DOCX, PPTX, XLSX, CSV, TSV, JSON, text and markdown files, and images."
        );
      }
      tryStageFiles(images);
      stageFileUploads(readable);
    },
    [tryStageFiles, stageFileUploads]
  );

  const removeFile = useCallback(
    (id: string) => updateFiles((prev) => prev.filter((f) => f.id !== id)),
    [updateFiles]
  );

  // @-Documents pick: the document is already in the workspace, so its chip is ready at once.
  const addMentionedFile = useCallback(
    (doc: { id: string; title: string }) => {
      if (attachedFilesRef.current.some((f) => f.documentId === doc.id)) return;
      if (attachedFilesRef.current.length >= MOE_MAX_FILES) {
        toast(`You can attach at most ${MOE_MAX_FILES} files per message.`);
        return;
      }
      updateFiles((prev) => [
        ...prev,
        { id: `doc-${doc.id}`, name: doc.title, status: "ready", documentId: doc.id },
      ]);
    },
    [updateFiles]
  );

  // Bug #45 — the "@" menu takes focus into its own filter box and unmounts when it closes, which dropped focus on
  // the page body. After a pick (or Escape) the message box gets focus back, caret where it was when "@" was typed.
  // Nothing was inserted into the box for "@" or the filter text, so there is no "@query" to remove.
  const restoreComposerFocus = useCallback(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    const caret = mentionCaretRef.current;
    if (caret) {
      const max = el.value.length;
      el.setSelectionRange(Math.min(caret.start, max), Math.min(caret.end, max));
    }
  }, []);

  /* ── Smart update: /update, /docx, suggestions ─────────────── */

  const docsById = useDocumentStore((s) => s.docsById);
  const docOrder = useDocumentStore((s) => s.docOrder);
  // The opening line of a new chat names these.
  const workspaceFileNames = useMemo(
    () => docOrder.flatMap((id) => (docsById[id]?.title ? [docsById[id]!.title] : [])),
    [docOrder, docsById]
  );
  const activeDocumentIdForUpdate = useDocumentStore((s) => s.activeDocumentId);
  // Point Moe at a passage: the words selected in the simpledoc open beside the chat go with the next message.
  const selectionForMoe = selectionToSend({
    selection: moeDocSelection,
    activeDocumentId: activeDocumentIdForUpdate,
    docPanelOpen,
    quotes,
  });
  const mentionedDocIds = useMemo(
    () => attachedFiles.flatMap((f) => (f.documentId ? [f.documentId] : [])),
    [attachedFiles]
  );
  // The simple.doc the next /update acts on: the open one, else an @-mentioned one. Null: the chat asks.
  const updateTarget = useMemo(
    () =>
      resolveTarget({
        docsById,
        activeDocumentId: activeDocumentIdForUpdate,
        docPanelOpen,
        mentionedDocumentIds: mentionedDocIds,
      }),
    [docsById, activeDocumentIdForUpdate, docPanelOpen, mentionedDocIds]
  );
  // Filing: after each finished answer Moe files it into the report (or asks what the report is for), one filing
  // at a time per thread. "Next" links and "Back to the document" put a question in the box; they never send it.
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const fillComposer = useCallback(
    (text: string, mentionDocumentId?: string | null) => {
      setInput(text);
      // A nudge that names a file puts it in the box as an @-mention, the same chip the "@" menu adds.
      if (mentionDocumentId) {
        const doc = useDocumentStore.getState().docsById[mentionDocumentId];
        if (doc) addMentionedFile({ id: doc.id, title: doc.title });
      }
      requestAnimationFrame(() => {
        const el = inputRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(text.length, text.length);
      });
    },
    [addMentionedFile]
  );
  /** The messages whose "Reply with" chips were used: they are gone once one is clicked (point 66). */
  const [repliesUsed, setRepliesUsed] = useState<readonly string[]>([]);
  // `sendReply` is declared below `sendMessage`; the chips and next questions above it reach it through this ref.
  const sendReplyRef = useRef<(text: string) => void>(noop);
  /** A "Reply with" chip sends its reply (Joshua, 15 Oct). The chips then go. */
  const pickReply = useCallback((text: string, messageId: string) => {
    sendReplyRef.current(text);
    setRepliesUsed((used) => (used.includes(messageId) ? used : [...used, messageId]));
  }, []);
  const filing = useFiling({
    setMessages,
    getMessages: () => messagesRef.current,
    getThreadId: () => currentRunIdRef.current ?? currentRunIdFromStore ?? null,
    getOpenDocumentId: () => {
      const ds = useDocumentStore.getState();
      const open = ds.activeDocumentId ? ds.docsById[ds.activeDocumentId] : undefined;
      return open && open.format === "simpledoc" && useWorkspaceStore.getState().docPanelOpen
        ? open.id
        : null;
    },
    fillComposer,
    sendReply: (text) => sendReplyRef.current(text),
  });
  /**
   * Moe filed into the simpledoc (put_in_report) or edited it (edit_simpledoc) during a turn: the filed line goes under
   * its answer, and the simpledoc is listed in the Documents sidebar (walk 11 Nov: the chat's simpledoc never showed
   * there; a re-attached chat dropped these frames). `countCharge`: on a live send, what the filing cost joins "this
   * chat", as a button's filing does (walk 11 Nov: the footer ran about 20 cents under History, Moe's filings missing).
   * A re-attached chat leaves it out: its saved total already holds the filings replayed from before the reload.
   */
  const onMoeFiledFrame = useCallback(
    (output: unknown, o: { runId: string | null; countCharge: boolean }) => {
      const parsed = filingSchema.safeParse((output as { filing?: unknown } | null)?.filing);
      // A re-attached chat replays the turn's frames, and the filings it saved before the reload are already on the
      // page (hydrate): a filing shown once is not added again.
      const shown =
        parsed.success &&
        messagesRef.current.some(
          (m) =>
            m.filing?.kind === "filed" &&
            (m.filing.filing.id === parsed.data.id ||
              (m.filing.earlier ?? []).some((f) => f.id === parsed.data.id))
        );
      if (!shown) filing.onMoeFiled(output);
      if (!parsed.success) return;
      if (o.countCharge) noteFilingCharge(o.runId, parsed.data);
      if (parsed.data.documentId) void addCreatedDocument(parsed.data.documentId);
    },
    [filing]
  );
  const smartUpdate = useSmartUpdate({
    setMessages,
    getThreadId: () => currentRunIdRef.current ?? currentRunIdFromStore ?? null,
    getTarget: () => {
      // Read the stores now, not a render ago: a document may have been opened or @-mentioned a moment ago.
      const ds = useDocumentStore.getState();
      return resolveTarget({
        docsById: ds.docsById,
        activeDocumentId: ds.activeDocumentId,
        docPanelOpen: useWorkspaceStore.getState().docPanelOpen,
        mentionedDocumentIds: attachedFilesRef.current.flatMap((f) =>
          f.documentId ? [f.documentId] : []
        ),
      });
    },
    // /update is "Add everything from this chat to the simpledoc": the same filing, with every answer not yet in it.
    onAddEverything: filing.addEverything,
  });
  // Each finished answer gets the chips Moe wrote with it; nothing is filed unasked. On the streaming → done edge only.
  const wasStreamingRef = useRef(false);
  useEffect(() => {
    if (wasStreamingRef.current && !isStreaming) filing.onAnswerFinished();
    wasStreamingRef.current = isStreaming;
  }, [isStreaming, filing]);
  const filingHandlers = useMemo(
    () => ({
      onShow: filing.show,
      onUndo: filing.undo,
      onRetry: filing.retry,
      onAnswerQuestion: filing.answerQuestion,
      onAnswerOffPlan: filing.answerOffPlan,
      onAddAsPart: filing.addAsPart,
      onPickNext: filing.pickNext,
      onNudgeLink: filing.nudgeLink,
      sheet: { onOpen: filing.openFile, onUndo: filing.undoSheet },
    }),
    [filing]
  );

  const handlePaperclipClick = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleFileInputChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files ? Array.from(e.target.files) : [];
      stageAnyFiles(files);
      // Reset the input so picking the same file twice in a row still
      // fires `onChange` the second time (browsers debounce identical
      // selections otherwise).
      if (fileInputRef.current) fileInputRef.current.value = "";
    },
    [stageAnyFiles]
  );

  const handlePaste = useCallback(
    (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const items = e.clipboardData?.items;
      if (!items || items.length === 0) return;
      const imageFiles: File[] = [];
      for (const item of items) {
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const f = item.getAsFile();
          if (f) imageFiles.push(f);
        }
      }
      if (imageFiles.length === 0) return;
      // We have at least one image — intercept so the textarea
      // doesn't also paste the image as text (browsers serialize
      // pasted images as a placeholder name string in the textarea).
      e.preventDefault();
      tryStageFiles(imageFiles);
    },
    [tryStageFiles]
  );

  // ── Sprint 36 polish — drag-drop on the input row ───────────────
  //
  // Third entry point alongside paperclip + paste. preventDefault on
  // dragOver is mandatory: without it the browser refuses to fire
  // `drop` (HTML5 spec) and treats the event as a navigate-to-file.
  // The row wrapper (NOT the textarea) is the drop target so the
  // analyst can drop anywhere in the input area — paperclip cell,
  // textarea, or send-button cell — and the handler still fires.
  // We guard against the dragLeave that fires when the cursor crosses
  // an internal child boundary by checking relatedTarget; that's the
  // standard "ghost flicker" fix for nested drop targets.
  const handleDragOver = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    setDragActive(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    // Only reset when the cursor genuinely leaves the wrapper, not
    // when it crosses into a child. relatedTarget=null signals an
    // out-of-document drop or a cross-iframe leave; treat that as a
    // genuine leave too.
    const next = e.relatedTarget as Node | null;
    if (next && e.currentTarget.contains(next)) return;
    setDragActive(false);
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      setDragActive(false);
      const dropped = e.dataTransfer?.files;
      if (!dropped || dropped.length === 0) return;
      stageAnyFiles(Array.from(dropped));
    },
    [stageAnyFiles]
  );

  const removeAttachment = useCallback((id: string) => {
    setAttachedImages((prev) => {
      const target = prev.find((a) => a.id === id);
      if (target) {
        try {
          URL.revokeObjectURL(target.previewUrl);
        } catch {
          // Object URL revoke is best-effort — a missing object URL
          // surfaces as a no-op in modern browsers but older ones
          // can throw. Either way we proceed with state removal.
        }
      }
      return prev.filter((a) => a.id !== id);
    });
  }, []);

  // Revoke any leftover object URLs on unmount so a workspace switch
  // doesn't leak in-memory blob references.
  useEffect(() => {
    return () => {
      attachedImages.forEach((a) => {
        try {
          URL.revokeObjectURL(a.previewUrl);
        } catch {
          // best effort — see removeAttachment
        }
      });
    };
    // We intentionally read attachedImages from the closure on
    // unmount only. A change-tracking dep here would re-fire the
    // cleanup whenever the list mutates and double-revoke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sendMessage = useCallback(
    (text: string, opts?: { triggerBlockId?: string; retry?: boolean }) => {
      // A message may be cards only (passages the analyst replied to, with their comments) and no words typed.
      const cardsOnly = !text.trim() && (opts?.retry || quotesRef.current.length > 0);
      if ((!text.trim() && !cardsOnly) || !workspaceId || isStreaming) return;
      // S6 — a deck card's edit still on its way to the server is saved first (a few hundred ms; never more than a few
      // seconds), so Moe reads the card as the analyst left it, whatever they type.
      if (!skipCardFlushRef.current && cardSavesPending()) {
        if (cardFlushInFlightRef.current) return;
        cardFlushInFlightRef.current = true;
        void flushCardSaves().finally(() => {
          cardFlushInFlightRef.current = false;
          // Once: a save that could not land leaves its line on the card, and the message goes anyway.
          skipCardFlushRef.current = true;
          try {
            sendMessage(text, opts);
          } finally {
            skipCardFlushRef.current = false;
          }
        });
        return;
      }
      // Another tab may already be running this chat. Ask the server before sending: a 409 would show
      // "Didn't start" and then this tab's error chrome on the other tab's run. A running chat is re-read instead.
      if (
        !opts?.retry &&
        !skipServerRunCheckRef.current &&
        currentRunIdRef.current &&
        currentRunIdRef.current !== ownedRunIdRef.current
      ) {
        if (sendCheckInFlightRef.current) return;
        const runId = currentRunIdRef.current;
        const snapshot = text;
        sendCheckInFlightRef.current = true;
        let settled = false;
        const goAhead = () => {
          skipServerRunCheckRef.current = true;
          try {
            sendMessage(snapshot, opts);
          } finally {
            skipServerRunCheckRef.current = false;
          }
        };
        const finish = (next: "send" | "other-tab") => {
          if (settled) return;
          settled = true;
          sendCheckInFlightRef.current = false;
          if (next === "other-tab") {
            useSessionsStore.getState().openThread(runId, workspaceId);
            return;
          }
          goAhead();
        };
        // A hung read must not block send. A chat stuck "running" after a crash (last message old) is not live.
        const timeout = window.setTimeout(() => finish("send"), OTHER_TAB_CHECK_MS);
        // Promise.resolve so a missing or throwing read cannot throw before .then (the send would never go out).
        void Promise.resolve()
          .then(() => fetchSessionDetail(workspaceId, runId))
          .then((detail) => {
            window.clearTimeout(timeout);
            if (runStillLiveOnOtherTab(detail?.run)) finish("other-tab");
            else finish("send");
          })
          .catch(() => {
            window.clearTimeout(timeout);
            finish("send");
          });
        return;
      }
      if (attachedFilesRef.current.some((f) => f.status === "uploading")) {
        toast("Wait for the files to finish uploading, then send.");
        return;
      }

      // Wave 1 — the files Moe reads with this message: the ready ones (a failed upload is not sent). The chips
      // clear on send, like the image strip.
      const fileSnapshot = attachedFilesRef.current.filter((f) => f.status === "ready");
      updateFiles(() => []);

      // Sprint 36C — snapshot the staged attachments at send time so
      // a late paste / paperclip pick during the in-flight encoding
      // doesn't sneak into this turn. We clear the visible strip
      // immediately after the snapshot for the same reason — UX
      // feedback that the attachments are committed to this run.
      const stagedSnapshot = attachedImages;
      setAttachedImages([]);
      // Object URLs hang around for the lifetime of the in-flight
      // encode below; we revoke them after the runMoe call kicks off.

      // The quote cards go with this message (a retry re-runs the stored question, whose quotes the server keeps).
      // Within the limit for quoted words, cut as the server cuts them: the sent message shows what is stored.
      // The words selected in the open simpledoc go too, as one more passage (its place names their blocks, so
      // "rewrite this" edits exactly them), and the chip clears. A retry's passages are the stored ones.
      const pointed = opts?.retry
        ? null
        : selectionToSend({
            selection: useWorkspaceStore.getState().moeDocSelection,
            activeDocumentId: useDocumentStore.getState().activeDocumentId,
            docPanelOpen: useWorkspaceStore.getState().docPanelOpen,
            quotes: quotesRef.current,
          });
      if (pointed) useWorkspaceStore.getState().setMoeDocSelection(null);
      const quoteSnapshot: QuotedPassage[] = opts?.retry
        ? []
        : quotesAsSent([
            ...quotesRef.current,
            ...(pointed ? [{ ...pointed, key: "selection" }] : []),
          ]).sent;
      if (!opts?.retry && quoteSnapshot.length) setQuotes([]);
      const userMessage: ChatMessage = {
        role: "user",
        content: text.trim(),
        ...(fileSnapshot.length > 0 ? { attachedFileNames: fileSnapshot.map((f) => f.name) } : {}),
        ...(stagedSnapshot.length > 0
          ? {
              sentImages: stagedSnapshot.map((a) => ({
                url: a.previewUrl,
                alt: a.file.name || "Image",
              })),
            }
          : {}),
        ...(quoteSnapshot.length > 0 ? { quotes: quoteSnapshot } : {}),
      };
      // A retry re-runs the question already in the thread: no second copy of it.
      followThreadNow();
      if (opts?.retry) {
        // Money M2: the retry's done line carries the failed try's charge. A failed try saved before this chat was
        // opened is already in the saved total (it carries no live amount): it comes off there, so it counts once.
        const prev = messagesRef.current;
        const failed = prev[prev.length - 1];
        const savedCharge =
          failed &&
          threadForRetry(prev) !== prev &&
          failed.spentUsd === undefined &&
          failed.work?.summary
            ? chargedUsdOf(failed.work.summary)
            : undefined;
        if (savedCharge) setHydratedBaselineUsd((b) => Math.max(0, b - savedCharge));
      }
      setMessages((prev) => (opts?.retry ? threadForRetry(prev) : [...prev, userMessage]));
      if (!opts?.retry) setInput("");
      setIsStreaming(true);
      // #33 — a fresh send supersedes any prior paused affordance. Mark the run not-yet-finalized + stash the user
      // text so the interruption detectors (unmount, cancel) know what to offer for resume.
      setPausedTurn(null);
      runFinalizedRef.current = false;
      inFlightUserTextRef.current = text.trim();
      turnSeqRef.current += 1;
      const turn = turnSeqRef.current;
      runStartedThisTurnRef.current = false;
      // The run's own turn, filled in as it arrives; its working strip starts now.
      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: "", sources: [], work: startWork(Date.now()) },
      ]);

      // The answer arrives as whole `text` blocks (after the citation check); cites interleave with them. These
      // accumulators are the turn's text and segments; the first block folds the working strip.
      let committedContent = "";
      let committedSegments: MessageSegment[] | undefined;

      // Read the current activeContext at send time so every turn
      // forwards the right trigger hint to the backend — not just
      // the first one. This is the core fix for "Ask Moe about this
      // table" previously losing its block id after the first
      // auto-send.
      const ctx = useWorkspaceStore.getState().activeContext;
      const triggerBlockId = opts?.triggerBlockId ?? ctx?.blockId;
      // Document scope: pass triggerDocumentId. If scope is document
      // and the activeContext doesn't carry an explicit documentId
      // (most call sites don't — they just say "active doc"), fall
      // back to the document store's activeDocumentId. The server reads
      // that document for the turn (Wave 1 loadFiles).
      // A PDF the analyst asked about from the PDF viewer is scoped by its file id; the run reads documents by id.
      const pdfDocumentId =
        ctx?.source === "pdf" && ctx.pdfFileId
          ? Object.values(useDocumentStore.getState().docsById).find(
              (d) => d.fileId === ctx.pdfFileId
            )?.id
          : undefined;
      const triggerDocumentId =
        ctx?.source === "document"
          ? (ctx.documentId ?? useDocumentStore.getState().activeDocumentId ?? undefined)
          : pdfDocumentId;
      // Wave 1 — the attached / @-mentioned files. The server reads the scoped document and these, once each.
      const documentIds = readyDocumentIds(fileSnapshot);
      // PR D — the analyst's currently-open document tab, sent as a silent hint for the workspace tools. It does
      // not make Moe read that document; only the scoped document and the attached files are read.
      const activeDocumentIdForRun = useDocumentStore.getState().activeDocumentId ?? undefined;
      // The scoped document and attached files are read server-side before Moe starts (Wave 1), so the prompt is
      // sent as typed: no "[scope: …]" prefix naming tools Moe doesn't have.
      const scopedPrompt = text.trim();

      // Sprint 8: thread the currentRunId into the sessionId arg
      // so the backend treats follow-up messages as continuations
      // of the same conversation instead of spinning fresh runs.
      const continuationSessionId =
        useSessionsStore.getState().currentRunIdIn(workspaceId) ?? undefined;
      // The chat this turn belongs to (named by run:started for a new chat). Its late frames (the summary, the
      // narrator's lines, the spend) can arrive after run:completed, when another chat may already
      // be open (an open asked for while Moe answered waits for the answer): they go to this chat's own answer, or
      // nowhere, never to the last answer of the chat on screen.
      let turnRunId: string | null = continuationSessionId ?? null;
      const toThisChat =
        <A extends unknown[]>(fn: (...args: A) => void) =>
        (...args: A) => {
          if (currentRunIdRef.current === turnRunId) fn(...args);
        };
      // A message sent once this turn has ended (a queued one, or the next question) is the chat's last answer by
      // then, so this turn's late frames (the done line re-priced after run:completed) go to this turn's own answer,
      // by its saved id, or nowhere: never onto the newer answer's strip.
      let turnMessageId: string | null = null;
      const toThisTurn =
        <A extends unknown[]>(fn: (...args: A) => void) =>
        (...args: A) => {
          if (turnSeqRef.current === turn) fn(...args);
        };

      // PR-A2 — the Agent this conversation runs as (null = default Moe).
      // Read at send time + threaded into runMoe so the orchestrator loads
      // the agent's instructions + tool allow-list. Only takes effect on a
      // fresh conversation; a continuation keeps the run's persisted agent.
      const activeAgentId = useWorkspaceStore.getState().activeAgentId;

      // Sprint 36C — encode staged image attachments to base64 before the SSE stream opens. If encoding any
      // attachment fails, we surface a toast, turn the assistant placeholder into an error row, and bail before
      // hitting the network.
      void (async () => {
        let attachmentsPayload: MoeAttachmentPayload[] | undefined;
        if (stagedSnapshot.length > 0) {
          try {
            const encoded = await Promise.all(
              stagedSnapshot.map(async (a) => ({
                mediaType: a.file.type,
                dataBase64: await fileToBase64(a.file),
              }))
            );
            attachmentsPayload = encoded;
          } catch (err) {
            const msg = err instanceof Error ? err.message : "unknown error";
            toast(`Couldn't read attached images — ${msg}`);
            // Tear down the stream-state we tentatively committed.
            setIsStreaming(false);
            setMessages((prev) => {
              // Replace the empty assistant placeholder with an error
              // row so the analyst sees something happened.
              const updated = [...prev];
              const last = updated[updated.length - 1];
              if (last && last.role === "assistant" && last.content === "") {
                updated[updated.length - 1] = {
                  role: "assistant",
                  content: `Couldn't read attached images — ${msg}`,
                  isError: true,
                };
              }
              return updated;
            });
            return;
          }
        }

        // C2 — Moe reads the canvas as saved: an edit made in the last seconds is saved first. The blocks selected
        // now travel with the message (Moe may change the analyst's blocks only when the message points at them).
        if (useCanvasStore.getState().isDirty)
          await useCanvasStore
            .getState()
            .flushPendingSave()
            .catch(() => undefined);
        const canvasSelection = [
          ...new Set([...useCanvasStore.getState().selectedBlockIds, ...(ctx?.blockIds ?? [])]),
        ];

        // The Keep / Undo line goes under this answer (once per answer).
        const showCanvasChangesLine = (key: string) =>
          setMessages((prev) => {
            const last = prev[prev.length - 1];
            if (!last || last.role !== "assistant" || last.canvasChangeKey === key) return prev;
            return [...prev.slice(0, -1), { ...last, canvasChangeKey: key }];
          });

        // The bubble keeps these preview URLs. Revoking them here would blank the photos just sent.
        const stop = runMoe({
          workspaceId,
          prompt: scopedPrompt,
          triggerBlockId,
          canvasSelection,
          triggerDocumentId,
          activeDocumentId: activeDocumentIdForRun,
          sessionId: continuationSessionId,
          agentId: activeAgentId,
          tier: tierRef.current,
          attachments: attachmentsPayload,
          documentIds,
          // Release #73 — what only the web knows (open tabs, panels) for Moe's briefing.
          workspace: buildWorkspaceFacts(useWorkspaceStore.getState()),
          retry: opts?.retry,
          // The passages replied to, beside the message (never inside it).
          ...(quoteSnapshot.length > 0 ? { quotes: quoteSnapshot } : {}),
          ...(bench ? { bench: true } : {}),
          // Admins: every frame also goes to the Moe bench's channel.
          onFrame: relayFrame,

          // Plain-chat canvas spawn handler — materializes a
          // text/table/note/image block from the `spawn_canvas_block`
          // SSE event. Spread BEFORE the chat-specific handlers below.
          ...canvasSpawnHandler,
          // C2 — Moe changed a block already on the canvas: applied (if the block is as Moe read it), and the Keep /
          // Undo line goes under this answer.
          onCanvasBlockChanged: (event) => {
            void reportMoeCanvasOutcome(event, changeBlock(event));
            showCanvasChangesLine(moeCanvasBatchKey(event));
          },
          // C4 — a chart Moe drew from a table joins the answer's Keep / Undo line (other new blocks do not).
          onCanvasBlockSpawned: (event) => {
            canvasSpawnHandler.onCanvasBlockSpawned?.(event);
            if (event.blockType !== "chart") return;
            recordMoePlacedChart(event);
            showCanvasChangesLine(moeCanvasBatchKey(event));
          },

          // Issue #11 — every mid-run event type shared with cold-resume (citations, credit warning, spend receipt),
          // built through ONE implementation. See MidRunHandlers' doc comment.
          ...sharedMidRunHandlers,
          onSpendSettled: toThisChat(sharedMidRunHandlers.onSpendSettled),

          // The working strip, live (contract §8.1): each step, the narrator's line, the summary.
          onActivity: toThisChat(toThisTurn(handleActivity)),
          onActivityPhrased: toThisChat(toThisTurn(handleActivityPhrased)),
          onEstimate: toThisChat(toThisTurn(handleEstimate)),
          onRunSummary: toThisChat((summary: MoeRunSummary) => {
            // A summary after run:completed re-prices the done line: a late charge, so the balance is read again
            // (money M2).
            if (turnMessageId) broadcastCreditsRefresh();
            if (turnSeqRef.current === turn) return handleRunSummary(summary);
            const id = turnMessageId;
            if (!id) return;
            setMessages((prev) =>
              prev.map((m) =>
                m.role === "assistant" && m.messageId === id && m.work
                  ? { ...m, work: applySummary(m.work, summary), spentUsd: chargedUsdOf(summary) }
                  : m
              )
            );
          }),

          onRunStarted: (runId) => {
            if (turnSeqRef.current === turn) runStartedThisTurnRef.current = true;
            turnRunId = runId;
            ownedRunIdRef.current = runId;
            // Sprint 5: broadcast the session id to the sources panel
            // so it fetches the (initially empty) ledger and is ready
            // to hydrate as web_search tool_call:completed events land.
            currentRunIdRef.current = runId;
            useSourcesStore.getState().setActiveSession(runId);
            // Sprint 8: mirror into the sessions store so subsequent
            // sends carry it AND the panel can show the new row even
            // before the list refetches.
            useSessionsStore.getState().setCurrentRunId(runId, workspaceId ?? null);
            if (workspaceId) {
              clearFreshMoeChat(workspaceId);
              useSessionsStore.getState().upsertSession(workspaceId, {
                id: runId,
                title:
                  text.trim().slice(0, 60) + (text.trim().length > 60 ? "…" : "") ||
                  "New conversation",
                status: "running",
                started_at: new Date().toISOString(),
                last_message_at: new Date().toISOString(),
                ended_at: null,
                total_credits_billed: 0,
                spent_usd: 0,
                fallback_used: false,
                stop_reason: null,
                message_count: 0,
                // Issue #29 — genuinely true for a just-started run: no
                // sources gathered and no plan proposed yet. The next real
                // fetchSessions list refetch (or hydrate) supplies the
                // real counts once the server has something to report.
                source_count: 0,
                has_plan: false,
                // No completed round yet on a fresh run; the server seam
                // (PR3a) populates this as rounds persist.
                last_persisted_frame_id: null,
              });
            }
          },

          onText: (chunk) => {
            // One whole block of the answer. Consecutive blocks are separated by a paragraph break (see
            // `blockSeparator`) so they don't run together ("…writing it.Good data."). The first one folds the
            // working strip into its done line.
            const sep = blockSeparator(committedSegments, chunk);
            committedContent += sep + chunk;
            committedSegments = appendTextSegment(committedSegments, sep + chunk);
            const committedContentSnapshot = committedContent;
            const committedSegmentsSnapshot = committedSegments;
            setMessages((prev) => {
              const updated = [...prev];
              const last = updated[updated.length - 1];
              // The turn's own assistant row; if the thread was replaced under this stream, drop the block rather
              // than write it onto (or crash on) a row that isn't this turn's (Home v3 walk B1).
              if (!last || last.role !== "assistant") return prev;
              updated[updated.length - 1] = {
                ...last,
                content: committedContentSnapshot,
                segments: committedSegmentsSnapshot,
                ...(last.work ? { work: foldWork(last.work, Date.now()) } : {}),
              };
              return updated;
            });
          },

          // Release #73 — the Ack: what Moe is about to do, the working strip's line until the first round.
          onAck: (ack) => {
            setMessages((prev) => {
              const last = prev[prev.length - 1];
              if (!last || last.role !== "assistant") return prev;
              return [...prev.slice(0, -1), { ...last, ack: ack.text }];
            });
          },

          onToolCall: (event: ToolCallEvent) => {
            // H5 — the turn's receipt, rewritten as the turn acts and once more when it ends: the lines under this answer.
            if (event.name === RECEIPT_CALL) {
              const receipt = receiptOf(event.output);
              if (receipt)
                setMessages((prev) => {
                  const last = prev[prev.length - 1];
                  if (!last || last.role !== "assistant") return prev;
                  return [...prev.slice(0, -1), { ...last, receipt }];
                });
            }

            // Moe drew a picture: its thumbnail goes under this answer (the bytes are read by id).
            if (event.name === GENERATE_IMAGE_TOOL) {
              const image = chatImageOf(event.output);
              if (image) {
                setMessages((prev) => {
                  const last = prev[prev.length - 1];
                  if (!last || last.role !== "assistant") return prev;
                  if (last.images?.some((i) => i.imageId === image.imageId)) return prev;
                  return [
                    ...prev.slice(0, -1),
                    { ...last, images: [...(last.images ?? []), image] },
                  ];
                });
              }
            }

            // Release #73 — a file card (an offer, a pointer to an open card, a workflow's Start card) under this answer.
            applyFileCardFrame(event, setMessages);

            // #96 — Moe put an answer into the report: the filed line goes under that answer. A change to a
            // simplesheet is filed the same way, with its own line (Keep, Undo).
            if (
              event.name === PUT_IN_REPORT_TOOL ||
              event.name === EDIT_SIMPLEDOC_TOOL ||
              event.name === EDIT_SIMPLESHEET_TOOL
            )
              onMoeFiledFrame(event.output, { runId: turnRunId, countCharge: true });
            // Moe changed a simplesheet: it is saved as a new version, so an open editor opens again on it (a session
            // opened before the change would only have its saves kept aside).
            if (event.name === EDIT_SIMPLESHEET_TOOL) {
              const changed = filingSchema.safeParse(
                (event.output as { filing?: unknown } | null)?.filing
              );
              if (changed.success && changed.data.documentId)
                useWorkspaceStore.getState().bumpDocReloadKey(changed.data.documentId);
            }

            // 3.5.11: Moe renamed a file: the files list, the tab and an open deck show the name as saved.
            if (event.name === RENAME_FILE_TOOL) applyMoeRename(event.output);

            // Moe changed a DOCX: the page applies it in the editor now (opening the file first), and the line under
            // this answer says what actually changed. The turn does not wait for it.
            if (event.name === EDIT_FILE_TOOL && isMoeEditSent(event.output)) {
              const sent = event.output;
              const id = event.tool_use_id;
              const setLine = (text: string | null, add: boolean) =>
                setMessages((prev) => {
                  if (add && text !== null) {
                    const last = prev[prev.length - 1];
                    if (!last || last.role !== "assistant") return prev;
                    return [
                      ...prev.slice(0, -1),
                      { ...last, editLines: [...(last.editLines ?? []), { id, text }] },
                    ];
                  }
                  // The line written from the read-back; none (a replayed frame already applied) drops it.
                  return prev.map((m) =>
                    m.editLines?.some((l) => l.id === id)
                      ? {
                          ...m,
                          editLines: m.editLines.flatMap((l) =>
                            l.id !== id ? [l] : text === null ? [] : [{ id, text }]
                          ),
                        }
                      : m
                  );
                });
              const runForEdit = currentRunIdRef.current;
              void applyMoeEdit(sent, id).then((done) => {
                setLine(done?.line ?? null, false);
                // The server keeps what happened, so a reload shows the same line and Moe's next turn knows.
                if (done && runForEdit) void reportMoeEdit(runForEdit, id, done.outcome);
              });
              setLine(`Changing ${sent.name}…`, true);
            }

            // PR-B2 — a connector tool's result renders as a readable chat card.
            if (
              isConnectorToolName(event.name) &&
              event.output !== undefined &&
              event.output !== null
            ) {
              const cardCall: ChatToolCall = {
                tool_use_id: event.tool_use_id,
                name: event.name,
                input: event.input,
                output: event.output,
                latency_ms: event.latency_ms,
              };
              setMessages((prev) => {
                const updated = [...prev];
                const last = updated[updated.length - 1];
                if (!last || last.role !== "assistant") return prev;
                updated[updated.length - 1] = {
                  ...last,
                  toolCalls: [...(last.toolCalls ?? []), cardCall],
                };
                return updated;
              });
            }

            // The run's sources (`web_search` → `{ sources }`): into the sources-panel store so the right rail
            // updates live without waiting for the DB-backed refetch.
            addLiveSources(event, currentRunIdRef.current);

            // Sprint 5: cite tool emits an inline citation marker.
            const cite = citeOfToolCall(event);
            if (cite) {
              // 2026-06-04 fix — write the cite into the AUTHORITATIVE
              // `committedSegments` accumulator, not just the rendered
              // message state, so the next `onText` keeps it.
              committedSegments = appendCiteSegment(committedSegments, cite);
              const committedSegmentsSnapshot = committedSegments;
              setMessages((prev) => {
                const updated = [...prev];
                const last = updated[updated.length - 1];
                if (!last || last.role !== "assistant") return prev;
                updated[updated.length - 1] = {
                  ...last,
                  segments: committedSegmentsSnapshot,
                };
                return updated;
              });
            }
          },

          onRunCompleted: (summary) => {
            turnMessageId = summary.assistantMessageId ?? null;
            const sources: ChatSource[] = summary.sources.map((s) => ({
              title: s.title,
              url: s.url,
            }));
            setMessages((prev) => {
              const updated = [...prev];
              const last = updated[updated.length - 1];
              if (!last || last.role !== "assistant") return prev;
              updated[updated.length - 1] = {
                ...last,
                content: committedContent,
                sources: sources.length > 0 ? sources : undefined,
                ...(last.work ? { work: foldWork(last.work, Date.now()) } : {}),
                ...(summary.assistantMessageId ? { messageId: summary.assistantMessageId } : {}),
              };
              return updated;
            });
            setIsStreaming(false);
            if (stopRef.current === stop) stopRef.current = null;
            // #33 — clean completion: the run finalized, so an abort
            // after this point is teardown, not an interruption.
            runFinalizedRef.current = true;
            inFlightUserTextRef.current = null;
            // Sprint 8: refresh the sessions list so the new row
            // reflects server-side totals (status=completed,
            // message_count, etc.). Best-effort; a stale list will
            // refresh on next mount anyway.
            if (workspaceId) {
              void useSessionsStore.getState().refreshSessions(workspaceId);
            }
            broadcastCreditsRefresh();
            // The answer is stored now: an open deck card (outline or change) read while it was written is read again.
            refreshOpenDeckCards();
          },

          onError: (message) => {
            setMessages((prev) => {
              const updated = [...prev];
              // If the last message is the empty assistant placeholder, fill it
              if (updated.length > 0 && updated[updated.length - 1].role === "assistant") {
                const last = updated[updated.length - 1];
                updated[updated.length - 1] = {
                  role: "assistant",
                  content: message,
                  isError: true,
                  ...(last.work ? { work: foldWork(last.work, Date.now()) } : {}),
                  // Its done line says what it was charged: "this chat" counts it too (money M2).
                  ...(last.spentUsd ? { spentUsd: last.spentUsd } : {}),
                };
              } else {
                updated.push({ role: "assistant", content: message, isError: true });
              }
              return updated;
            });
            setIsStreaming(false);
            if (stopRef.current === stop) stopRef.current = null;
            // #33 — an error is a terminal state; not a resumable
            // interruption. Clear the in-flight resume tracking.
            runFinalizedRef.current = true;
            inFlightUserTextRef.current = null;
            // Money M2: a stopped or failed turn is charged before it ends (charge first, then the line), so the
            // balance is read again now.
            broadcastCreditsRefresh();
          },

          // Sprint 17.6.3c — structured rate-limit handler. Fires
          // alongside onError (which still fills the chat row with the
          // formatted message); this callback is what powers the
          // input-lock + countdown chip. We compute the unblock epoch
          // from the parsed Retry-After: a missing / zero value falls
          // through with no lock so callers without a known reset
          // window aren't trapped indefinitely.
          onRateLimit: (err: MoeRateLimitError) => {
            const retryAfterSec = err.details.retryAfterSec;
            if (typeof retryAfterSec === "number" && retryAfterSec > 0) {
              setRateLimitedUntil(Date.now() + retryAfterSec * 1000);
              setRateLimitFlavor(err.details.flavor);
            }
          },

          // Phase 8 / Inc 8.7-web — the SSE stream dropped mid-run and the driver is reconnecting to the resume
          // route. The working strip says so (its live line) until the next step lands.
          onReconnecting: (attempt) => {
            updateTailWork((w) =>
              applyActivity(w, {
                type: "activity",
                phase: "run",
                round: 0,
                action: "reflect",
                label: attempt > 1 ? `Reconnecting (${attempt})` : "Reconnecting",
                elapsedMs: 0,
                sourcesSoFar: 0,
                stepId: "reconnecting",
                kind: "note",
                // The connection's state, not something the run did: never listed.
                fact: false,
              })
            );
          },

          // Phase 8 / Inc 8.7-web — the resumed stream skipped event ids:
          // frames aged out of the Redis buffer before we read them, so the
          // streamed text is incomplete. Mark the in-flight assistant message
          // so it renders the honest "saved answer — reload" notice instead of
          // passing the truncation off as the final answer.
          onStreamGap: () => {
            setMessages((prev) => {
              if (prev.length === 0) return prev;
              const last = prev[prev.length - 1];
              if (last.role !== "assistant") return prev;
              return [...prev.slice(0, -1), { ...last, incompleteStream: true }];
            });
          },

          // Phase 8 / Inc 8.7-web — the stream dropped and resume couldn't
          // recover (disabled / run gone / exhausted), and the user didn't
          // cancel. Leave the streaming state cleanly and offer a resend (the
          // #33 interruption affordance) so the analyst isn't wedged.
          onInterrupted: () => {
            setIsStreaming(false);
            if (stopRef.current === stop) stopRef.current = null;
            foldTailWork();
            // A message of cards only has no text ("") and is still a turn to resume.
            if (!runFinalizedRef.current && inFlightUserTextRef.current !== null) {
              setPausedTurn({ userText: inFlightUserTextRef.current });
            }
            runFinalizedRef.current = true;
          },

          // Issue #11 (cause 2) — the resume reconnect succeeded but delivered
          // zero new frames before giving up, with no terminal frame ever
          // seen. We cannot tell "the run already finished" from "content was
          // unrecoverably lost" — so this must NOT offer a resend (a resend on
          // an already-completed run re-asks and re-bills the same question).
          // Point at the saved conversation instead.
          onResumeUncertain: () => {
            setIsStreaming(false);
            if (stopRef.current === stop) stopRef.current = null;
            setMessages((prev) => {
              if (prev.length === 0) return prev;
              const last = prev[prev.length - 1];
              if (last.role !== "assistant") return prev;
              return [
                ...prev.slice(0, -1),
                {
                  ...last,
                  incompleteStream: true,
                  ...(last.work ? { work: foldWork(last.work, Date.now()) } : {}),
                },
              ];
            });
            // Deliberately no setPausedTurn — no resend affordance.
            runFinalizedRef.current = true;
          },

          // The stream was lost and could not be followed, but the run has ended on the server: its answer is
          // saved. Re-read the thread (the saved answer and its real "Worked" line) instead of flagging a partial
          // one or offering a resend.
          onRunEnded: () => {
            setIsStreaming(false);
            if (stopRef.current === stop) stopRef.current = null;
            runFinalizedRef.current = true;
            inFlightUserTextRef.current = null;
            if (workspaceId) void useSessionsStore.getState().refreshSessions(workspaceId);
            const endedRunId = currentRunIdRef.current;
            if (
              endedRunId &&
              useSessionsStore.getState().currentRunIdIn(workspaceId) === endedRunId
            ) {
              useSessionsStore.getState().openThread(endedRunId, workspaceId ?? null);
            }
          },

          // Point 67 — stopped before the request went out: nothing was asked, so the answer says so and offers to
          // send again, instead of sitting in a stream that will never come. A stop that already ended this turn
          // (Cancel), or a later send, owns the thread by then.
          onNotStarted: () => {
            if (turnSeqRef.current !== turn || runFinalizedRef.current) return;
            runFinalizedRef.current = true;
            inFlightUserTextRef.current = null;
            setIsStreaming(false);
            if (stopRef.current === stop) stopRef.current = null;
            setMessages((prev) => {
              const last = prev[prev.length - 1];
              if (!last || last.role !== "assistant") return prev;
              return [
                ...prev.slice(0, -1),
                { role: "assistant", content: MOE_NOT_STARTED, isError: true },
              ];
            });
          },
        });

        stopRef.current = stop;
      })();
    },
    // Sprint 36C — attachedImages is read at the top of sendMessage
    // (snapshot before the encode IIFE runs). Listed as a dep so the
    // memoized callback always closes over the latest staged set.
    [
      workspaceId,
      isStreaming,
      attachedImages,
      updateFiles,
      canvasSpawnHandler,
      sharedMidRunHandlers,
      handleActivity,
      handleActivityPhrased,
      handleEstimate,
      handleRunSummary,
      updateTailWork,
      foldTailWork,
      filing,
      onMoeFiledFrame,
      bench,
      relayFrame,
      followThreadNow,
    ]
  );

  /**
   * Sends text as the analyst's next message: the composer, a "Reply with" chip and a "Next steps" link
   * all go through here. While a run streams it is queued and sent when the run ends (Sprint 1B G-4), never dropped.
   * The same text already running or queued is not sent again, so a double click starts one run.
   */
  const sendReply = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      if (!runFinalizedRef.current && inFlightUserTextRef.current === trimmed) return;
      if (isStreaming) {
        queueIdRef.current += 1;
        const id = `q${queueIdRef.current}`;
        setPromptQueue((q) =>
          q.some((p) => p.text === trimmed) ? q : enqueuePrompt(q, id, trimmed)
        );
        setInput("");
      } else {
        sendMessage(trimmed);
      }
      // Sprint 1B (G-3) — a sent prompt is no longer a draft to restore.
      clearMoeDraft(workspaceId);
    },
    [isStreaming, sendMessage, workspaceId]
  );
  sendReplyRef.current = sendReply;

  // The chat's "/": the suggestions show while the whole message is one `/token` (chat-slash.ts).
  const slashToken = slashTokenOf(input);
  const deckTitle = useMemo(() => {
    const decks = docOrder.flatMap((id) =>
      docsById[id]?.format === "pptx" ? [docsById[id]!] : []
    );
    return (decks.find((d) => d.id === activeDocumentIdForUpdate) ?? decks[0])?.title || null;
  }, [docOrder, docsById, activeDocumentIdForUpdate]);
  const slashHave = useCallback(
    (): CommandHave => ({
      thread: answerTitles(messagesRef.current, isStreaming).length > 0,
      deck: deckTitle !== null,
    }),
    [isStreaming, deckTitle]
  );
  const slashList = useMemo(
    () => (slashToken === null ? [] : matchCommands(slashToken, slashHave())),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- slashHave reads the live messages; the token and stream state are what change the list
    [slashToken, slashHave, messages]
  );
  useEffect(() => setSlashCursor(0), [slashToken]);

  /** A command picked from the list (a click or Tab): an ask lands in the box; an open's token does, to run on Send. */
  const pickSlash = useCallback(
    (cmd: Command) => {
      const ask = COMMAND_COPY[cmd.id]!.ask;
      if (cmd.kind === "ask" && ask) {
        fillComposer(askForBox(fillAsk(ask, { deck: deckTitle ?? "" })));
      } else {
        fillComposer(`${cmd.aliases?.[0] ?? `/${cmd.id}`} `);
      }
    },
    [fillComposer, deckTitle]
  );

  // The composer's send path.
  const submitComposer = useCallback(() => {
    const trimmed = input.trim();
    if (!trimmed) {
      // Cards only: the passages and the analyst's comments on them are the message. Not while Moe answers (a queued
      // message is text only).
      if (quotesRef.current.length > 0 && !isStreaming) {
        sendMessage("");
        clearMoeDraft(workspaceId);
      }
      return;
    }
    // `/update` with words is an ask: Moe gets the words as a normal turn.
    const ask = updateAsk(trimmed);
    if (ask) {
      sendReply(ask);
      return;
    }
    // A whole message that is one `/token`: the command it names runs (an ask lands in the box, never sent); one it
    // only starts is completed from the list. Anything else is a message to Moe as typed.
    const token = slashTokenOf(trimmed);
    if (token !== null) {
      const cmd = commandForToken(token, slashHave());
      if (cmd?.kind === "ask") return pickSlash(cmd);
      if (cmd) {
        if (isStreaming) {
          toast("Moe is still answering. Run the command when it has finished.");
          return;
        }
        // An @-mentioned document was used as the target: it is not also read with a next message.
        const started = smartUpdate.start(cmd.id === "update" ? "update" : "docx", trimmed);
        if (started) {
          updateFiles((prev) =>
            prev.filter((f) => !(f.documentId && docsById[f.documentId]?.format === "simpledoc"))
          );
          setInput("");
          clearMoeDraft(workspaceId);
        }
        return;
      }
      if (trimmed === input && slashList.length > 0) {
        return pickSlash(slashList[Math.min(slashCursor, slashList.length - 1)]!);
      }
    }
    sendReply(trimmed);
  }, [
    input,
    smartUpdate,
    docsById,
    updateFiles,
    sendReply,
    sendMessage,
    isStreaming,
    workspaceId,
    slashHave,
    slashList,
    slashCursor,
    pickSlash,
  ]);

  // Sprint 1B (G-3) — draft persistence lives in useMoeDraft (per workspace; cleared on a successful send above).

  // Sprint 1B (G-4) — auto-send the front of the queue when the current run
  // ends. sendMessage flips isStreaming back on synchronously, so this fires at
  // most once per run-end (the guard short-circuits the batched re-run).
  useEffect(() => {
    if (isStreaming || promptQueue.length === 0) return;
    const { next, rest } = dequeuePrompt(promptQueue);
    if (!next) return;
    setPromptQueue(rest);
    sendMessage(next.text);
  }, [isStreaming, promptQueue, sendMessage]);

  // The dashboard's Send: sent exactly once. In dev, React strict mode runs this effect twice with the same
  // `pendingMoeAutoRun` before the clear below has rendered, so the nonce of the one already sent is kept (point 67).
  const autoRunSentRef = useRef<string | null>(null);
  useEffect(() => {
    if (!moePanelOpen || !pendingMoeAutoRun || isStreaming) return;
    if (autoRunSentRef.current === pendingMoeAutoRun.nonce) return;
    autoRunSentRef.current = pendingMoeAutoRun.nonce;
    const prompt = pendingMoeAutoRun.prompt.trim();
    const homeFiles = pendingMoeAutoRun.files ?? [];
    clearPendingMoeAutoRun();
    if (!prompt) return;
    // Home v3 — files attached on Home are already uploaded into this workspace: stage them as ready chips so
    // Moe reads them with the message (updateFiles keeps the ref current synchronously for sendMessage).
    if (homeFiles.length > 0) {
      updateFiles(() =>
        homeFiles.slice(0, MOE_MAX_FILES).map((f) => ({
          id: `home-${f.documentId}`,
          name: f.name,
          status: "ready" as const,
          documentId: f.documentId,
        }))
      );
    }
    sendMessage(prompt);
  }, [
    moePanelOpen,
    pendingMoeAutoRun,
    isStreaming,
    clearPendingMoeAutoRun,
    sendMessage,
    updateFiles,
  ]);

  /**
   * #33 — resume an interrupted conversational turn. There is NO
   * chat-resume endpoint: re-sending the last user turn with the same
   * sessionId (which `sendMessage` threads from the sessions store)
   * regenerates the assistant reply cleanly. We clear the paused
   * affordance first so the Resume button can't double-fire, then
   * re-send the captured user text. Guarded on !isStreaming so a Resume
   * click during an already-restarted run is a no-op.
   */
  const resumePausedTurn = useCallback(() => {
    if (!pausedTurn || isStreaming) return;
    const { userText } = pausedTurn;
    setPausedTurn(null);
    sendMessage(userText, { retry: true });
  }, [pausedTurn, isStreaming, sendMessage]);

  /**
   * S6 — a first deck outline's "Looks right, research it": the analyst's go, sent as their own message (the same as
   * typing it). False while a turn still runs: nothing is sent, and the card's link stays live.
   */
  const sendOutlineSignOff = useCallback(
    (text: string): boolean => {
      if (isStreaming || !workspaceId) return false;
      sendMessage(text);
      return true;
    },
    [isStreaming, workspaceId, sendMessage]
  );

  /** Retry on a failed turn: re-runs the question before it, without a second copy of it in the thread. */
  const retryFailedTurn = useCallback(
    (question: string) => {
      if (isStreaming) return;
      setPausedTurn(null);
      sendMessage(question, { retry: true });
    },
    [isStreaming, sendMessage]
  );

  /**
   * Cancel an in-flight Moe run. Aborts the SSE stream via stopRef,
   * drops the timer, and marks the current assistant message
   * `cancelled: true` so the UI stops showing the "Thinking…"
   * placeholder and instead renders a muted "(cancelled)" marker.
   *
   * What stays: any text Moe streamed before the cancel stays in the
   * chat. Any mutations Moe already committed (create_block,
   * write_to_document, etc.) stay on the canvas / in the doc — the
   * tool calls succeeded, we can't un-call them. What doesn't happen:
   * the run-completed sources merge + pending-canvas-blocks commit.
   * That's acceptable: a cancelled run is a partial run; the user
   * can re-send to continue.
   *
   * Safe to call when isStreaming is false — a no-op branch handles
   * double-cancel and stale Esc keys. Wrapped in useCallback because
   * the Esc handler + Cancel button reference it across renders.
   */
  /**
   * Sprint 8: clear the in-memory chat + session id. Next send
   * creates a fresh run. Safe to call any time — explicitly
   * available via the sessions panel's "New conversation" button
   * AND via the Moe header's new-chat action.
   */
  const handleNewConversation = useCallback(() => {
    if (isStreaming) return;
    setMessages([]);
    currentRunIdRef.current = null;
    setCurrentRunIdInStore(null);
    useSourcesStore.getState().setActiveSession(null);
    // #33 — a fresh conversation drops any pending resume affordance from the
    // prior thread so it doesn't linger over the empty welcome state.
    setPausedTurn(null);
    // Item E / Issue #26 — the live portion of the session spend total is
    // derived from messages (below), so clearing messages above already
    // resets it; the hydrated-baseline portion needs its own reset since
    // it's separate state, not message-derived.
    setHydratedBaselineUsd(0);
    setForkLineage(null);
    // Empty New chat is not saved (no History row until the first send). Mark
    // the intent so a reload keeps the empty welcome instead of auto-resuming
    // the previous chat.
    if (workspaceId) markFreshMoeChat(workspaceId);
    // Sprint 35 Phase B — internal view switcher retired alongside
    // the History tab promotion; this surface is chat-only now.
  }, [isStreaming, setCurrentRunIdInStore, workspaceId]);

  // The new-document panel's "Create a report": a fresh thread with the
  // composed prompt staged for review (never auto-sent). A request made
  // mid-run waits here until the run ends.
  const pendingFreshMoeThread = useWorkspaceStore((s) => s.pendingFreshMoeThread);
  useEffect(() => {
    if (!moePanelOpen || !pendingFreshMoeThread || isStreaming) return;
    handleNewConversation();
    const { prompt } = pendingFreshMoeThread;
    // A prompt chip on the empty panel (review N-11): what is typed in the box stays, the chip goes after it.
    setInput((current) => withChipText(current, prompt));
    useWorkspaceStore.getState().clearPendingFreshMoeThread();
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  }, [moePanelOpen, pendingFreshMoeThread, isStreaming, handleNewConversation]);

  // Migration 0108 — the side-thread breadcrumb actions.
  const handleBackToMainThread = useCallback(() => {
    if (!forkLineage) return;
    // Same open-by-id pipeline the History tab uses; the effect watching the open hydrates the parent conversation
    // (once the answer is done, if Moe is still answering here).
    useSessionsStore.getState().openThread(forkLineage.parentRunId, workspaceId ?? null);
  }, [forkLineage]);

  const handleMakeMainThread = useCallback(async () => {
    if (isStreaming || !workspaceId) return;
    const runId = useSessionsStore.getState().currentRunIdIn(workspaceId);
    if (!runId) return;
    try {
      await useSessionsStore.getState().promoteMainThread(workspaceId, runId);
      // This run is now canonical — drop the breadcrumb.
      setForkLineage(null);
    } catch {
      /* the sessions store surfaces the error on the History panel */
    }
  }, [isStreaming, workspaceId]);

  /** "Branch from here": a side chat with everything up to the end of this answer's turn, opened at once. */
  const handleBranchFrom = useCallback(
    async (messageId: string) => {
      const runId = useSessionsStore.getState().currentRunIdIn(workspaceId);
      if (isStreaming || !workspaceId || !runId) return;
      setChatActionNote(null);
      try {
        const newId = await useSessionsStore
          .getState()
          .forkSession(workspaceId, runId, { atMessageId: messageId });
        useSessionsStore.getState().openThread(newId, workspaceId ?? null);
      } catch {
        setChatActionNote("Couldn't start a side chat from there. Try again.");
      }
    },
    [isStreaming, workspaceId]
  );

  /** "Roll back to here" confirmed: the later messages leave the chat; the chat is read again. */
  const confirmRewind = useCallback(async () => {
    const runId = useSessionsStore.getState().currentRunIdIn(workspaceId);
    if (!rewindAsk || !workspaceId || !runId || isStreaming) return;
    setRewindBusy(true);
    setChatActionNote(null);
    try {
      await rewindSession(workspaceId, runId, rewindAsk.messageId);
      useSessionsStore.getState().openThread(runId, workspaceId ?? null);
    } catch (err) {
      setChatActionNote(
        err instanceof Error && err.message ? err.message : "Couldn't roll back. Try again."
      );
    } finally {
      setRewindBusy(false);
      setRewindAsk(null);
    }
  }, [rewindAsk, workspaceId, isStreaming]);

  /** "Undo rewind": the messages that rewind took out come back. */
  const handleUndoRewind = useCallback(
    async (rewindId: string) => {
      const runId = useSessionsStore.getState().currentRunIdIn(workspaceId);
      if (!workspaceId || !runId || isStreaming) return;
      setChatActionNote(null);
      try {
        await undoRewindSession(workspaceId, runId, rewindId);
      } catch (err) {
        setChatActionNote(
          err instanceof Error && err.message ? err.message : "Couldn't bring them back. Try again."
        );
      }
      useSessionsStore.getState().openThread(runId, workspaceId ?? null);
    },
    [workspaceId, isStreaming]
  );

  /**
   * "Reply" on a selection (after the comment box at the highlight), or "Ask Moe" in the editor: one more card in the
   * message box, and the box gets the focus.
   */
  const addQuote = useCallback((q: QuotedPassage & { cut?: boolean; mark?: PassageMark }) => {
    quoteKeyRef.current += 1;
    const runId = useSessionsStore.getState().currentRunId;
    setQuotes((cur) => [
      ...cur,
      { ...q, key: `q${quoteKeyRef.current}`, ...(q.mark ? { markRunId: runId } : {}) },
    ]);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, []);
  const focusComposer = useCallback(() => {
    requestAnimationFrame(() => inputRef.current?.focus());
  }, []);
  // The words of each waiting card stay marked on their answer (and the passage the comment box is open on), in this
  // chat only. Drawn again when the chat re-renders.
  const [pendingMark, setPendingMark] = useState<PassageMark | null>(null);
  const passageMarks = useMemo(
    () => [
      ...quotes.flatMap((q) => (q.mark && q.markRunId === currentRunIdFromStore ? [q.mark] : [])),
      ...(pendingMark ? [pendingMark] : []),
    ],
    [quotes, pendingMark, currentRunIdFromStore]
  );
  usePassageMarks(threadRef, passageMarks, messages);

  // "Ask Moe" outside the chat (the DOCX editor's menu): the passage arrives through the store as one more card in the
  // message box. Nothing is sent; the analyst writes their ask and sends it.
  useEffect(() => {
    if (!pendingMoeQuote) return;
    addQuote(pendingMoeQuote);
    setPendingMoeQuote(null);
  }, [pendingMoeQuote, setPendingMoeQuote, addQuote]);

  /**
   * What an answer is made of, for the two actions under it. A turn that only has `content` (a legacy or
   * synthetic message, or one whose segments never arrived) is one text segment — so "Copy" and "Create
   * simple.doc" are offered on exactly the same answers rather than one of them quietly dropping out.
   */
  const answerSegments = useCallback((msg: ChatMessage): MessageSegment[] => {
    if (msg.segments?.length) return msg.segments;
    return msg.content ? [{ type: "text", text: msg.content }] : [];
  }, []);

  /** The sources this conversation has loaded — what a cite's `[N]` resolves to. */
  const sessionSources = useCallback((): SessionSource[] => {
    const sessionId = currentRunIdRef.current ?? currentRunIdFromStore;
    return sessionId ? (useSourcesStore.getState().sessions[sessionId]?.sources ?? []) : [];
  }, [currentRunIdFromStore]);

  /**
   * D15 — copy one answer, structure and all. The clipboard gets `text/html` (headings, lists, bold, tables, real
   * links, the Sources list) and the answer's markdown as `text/plain`, both built from the message's SEGMENTS by
   * `moe-copy` — not from the rendered DOM, which only ever carried flat text.
   */
  const handleCopyAnswer = useCallback(
    async (index: number) => {
      const msg = messages[index];
      if (!msg) return;
      let ok = false;
      try {
        ok = await copyAnswerToClipboard({
          segments: answerSegments(msg),
          sources: sessionSources(),
          labelFor: (id) => citationLabels.get(id),
        });
      } catch {
        ok = false;
      }
      if (!ok) {
        toast("Couldn't copy answer");
        return;
      }
      setCopiedAnswerIndex(index);
      toast("Answer copied");
      setTimeout(() => setCopiedAnswerIndex((cur) => (cur === index ? null : cur)), 1500);
    },
    [messages, answerSegments, sessionSources, citationLabels]
  );

  /**
   * "Put on canvas": the finished answer as blocks on the canvas — prose as a text block, each table as a table
   * block, citations kept (`moe-canvas`). The blocks carry the answer's run and message number, so they are Moe's
   * answer blocks and are found again after a reload; a live answer's number is read from the saved chat first. The
   * blocks' ids and the number are remembered on the message, so the next click shows them rather than adding them.
   */
  const handlePutOnCanvas = useCallback(
    async (index: number) => {
      const msg = messages[index];
      if (!msg) return;
      const segments = answerSegments(msg);
      if (!segments.length) return;
      const question = [...messages.slice(0, index)]
        .reverse()
        .find((m) => m.role === "user")?.content;
      const runId = currentRunIdRef.current ?? currentRunIdFromStore;
      const result = await putChatAnswerOnCanvas(
        {
          segments,
          sources: sessionSources(),
          labelFor: (id) => citationLabels.get(id),
          ...(question ? { question } : {}),
        },
        {
          workspaceId,
          runId,
          ...(msg.sequenceNum !== undefined ? { sequenceNum: msg.sequenceNum } : {}),
          ...(msg.messageId ? { messageId: msg.messageId } : {}),
          newest: !messages.slice(index + 1).some((m) => m.role === "assistant"),
          held: {
            messageIds: messages.flatMap((m, i) =>
              i !== index && m.messageId ? [m.messageId] : []
            ),
            maxSequenceNum: messages.reduce<number | null>(
              (max, m, i) =>
                i !== index && m.sequenceNum !== undefined
                  ? Math.max(max ?? 0, m.sequenceNum)
                  : max,
              null
            ),
          },
        }
      );
      if (!result.ok) {
        if (result.reason === "busy") return;
        toast(
          result.reason === "loading"
            ? "The canvas is still loading — try again in a moment"
            : result.reason === "unsaved"
              ? "This answer is still being saved — try again in a moment"
              : "Nothing in this answer to put on the canvas"
        );
        return;
      }
      // The same message, found by its saved id (the list may have changed while the number was read).
      setMessages((prev) =>
        prev.map((m, i) =>
          (msg.messageId ? m.messageId === msg.messageId : i === index && m.role === "assistant")
            ? { ...m, canvasBlockIds: result.blockIds, sequenceNum: result.sequenceNum }
            : m
        )
      );
      toast(
        result.blockIds.length === 1
          ? "Put 1 block on the canvas"
          : `Put ${result.blockIds.length} blocks on the canvas`
      );
    },
    [messages, answerSegments, sessionSources, citationLabels, currentRunIdFromStore, workspaceId]
  );

  /** The answer is already on the canvas: show the canvas and go to its blocks. */
  const handleShowOnCanvas = useCallback((blockIds: string[]) => {
    const first = blockIds[0];
    if (first) showBlocks(first);
  }, []);

  /** D3 — reopen the simple.doc this answer already became, rather than creating a duplicate of it. */
  const handleOpenReport = useCallback((documentId: string) => {
    useDocumentStore.getState().switchTo(documentId);
    useWorkspaceStore.getState().setDocPanelOpen(true);
  }, []);

  // What a chat row does. The rows are memoised, so they get one object for the chat's life, which calls whatever
  // handler is current (handlers that close over this render's state would re-render every row on every change).
  const rowActionsRef = useRef<ChatMessageRowActions | null>(null);
  rowActionsRef.current = {
    copy: (i) => void handleCopyAnswer(i),
    putOnCanvas: (i) => void handlePutOnCanvas(i),
    showOnCanvas: handleShowOnCanvas,
    addToReport: (i) => filing.addToReport(i),
    branch: (messageId) => void handleBranchFrom(messageId),
    rewind: (messageId, i) =>
      setRewindAsk({
        messageId,
        count: rolledBackCount(messagesRef.current, i),
        kept: keptLinesFor(messagesRef.current.slice(i + 1)),
      }),
    retry: (text) => retryFailedTurn(text),
    pickReply,
    chooseUpdate: smartUpdate.choose,
    openReport: handleOpenReport,
    sendOutlineSignOff,
  };
  const rowActions = useMemo<ChatMessageRowActions>(() => {
    const now = () => rowActionsRef.current!;
    return {
      copy: (i) => now().copy(i),
      putOnCanvas: (i) => now().putOnCanvas(i),
      showOnCanvas: (blockIds) => now().showOnCanvas(blockIds),
      addToReport: (i) => now().addToReport(i),
      branch: (messageId) => now().branch(messageId),
      rewind: (messageId, i) => now().rewind(messageId, i),
      retry: (text) => now().retry(text),
      pickReply: (text, messageId) => now().pickReply(text, messageId),
      chooseUpdate: (...args) => now().chooseUpdate(...args),
      openReport: (documentId) => now().openReport(documentId),
      sendOutlineSignOff: (text) => now().sendOutlineSignOff(text),
    };
  }, []);

  /**
   * Sprint 8: hydrate the chat area from a persisted run. Fetches
   * the session detail via the API (runs + messages) and rewrites
   * our in-memory messages array from the stored segments.
   * tool_calls and sources are NOT rehydrated here — Sprint 9+ can
   * replay them if the UX need becomes real; for now an opened
   * session renders the prose + cite markers but omits the
   * interactive "sent to canvas / doc" buttons and the pending-
   * canvas-blocks affordances.
   */
  // Inc 8.7-web-2 / PR3b — cold-resume. On reload of a still-generating run,
  // re-attach to its live SSE stream via the read-only /resume route (from
  // the persisted seam cursor) so the run finishes + persists instead of
  // dying when its 60s grace deadline elapses with no reader. The in-flight
  // round's output streams into a fresh assistant bubble; its canvas
  // artifacts materialize through the same handlers the live path uses (PR2
  // dedup keeps them idempotent vs the reconcile + canvas hydrate).
  //
  // INERT until the resume flip: the UI is seeded LAZILY — only once a real
  // /resume stream opens (onReconnecting fires after resp.ok). While the flag
  // is off the route 503s, resumeOnlyImpl exhausts → onInterrupted with the
  // bubble never opened → ZERO visible change (no spinner, no empty bubble,
  // pausedTurn untouched), exactly matching pre-PR3 behavior.
  const startColdResume = useCallback(
    (
      runId: string,
      fromFrameId: number,
      // Sprint 1B (C) — the hydrated in-flight assistant tail, if the reloaded
      // transcript ended on a partial assistant turn (single-assistant-row).
      // Under NEXT_PUBLIC_MOE_RESUME_REATTACH the resume CONTINUES that bubble
      // in place instead of appending a second one (kills the split/duplicate
      // turn). Null when the tail is a user message (interrupted) or absent.
      seed?: {
        content: string;
        segments: MessageSegment[] | undefined;
        roundId: string | null;
      } | null
    ) => {
      if (!workspaceId) return;
      // Cancel any prior in-flight cold-resume (rapid reload / session switch).
      coldResumeStopRef.current?.();

      const reattach = isResumeReattachEnabled();
      // Continue-in-place is only correct when we actually have a hydrated
      // assistant tail to continue; otherwise fall back to the append path.
      // Issue #3 — this is the POSITIONAL heuristic starting value; `onFrame`
      // below refines it to the real, identity-based decision once the
      // resumed stream's first frame reveals its round id. Mutable so that
      // refinement can happen exactly once, in place.
      let continueInPlace = shouldContinueInPlace(reattach, seed ?? null);

      let opened = false;
      // Issue #11 (point 1) — `handleFrame` (moe-run.ts) fires `onStreamGap`
      // BEFORE `dispatch` for the SAME frame, but `opened` only flips true
      // FROM WITHIN dispatch (inside a content handler's `ensureBubble()`
      // call). When the gap-triggering frame is ALSO the first content frame
      // post-resume — the common case — `onStreamGap` used to fire while
      // `opened` was still false, silently dropping the marker (and
      // `ctx.gapSignalled` is one-shot, so there was no second chance).
      // `gapPending` decouples "a gap was detected" from "a bubble exists to
      // mark": set unconditionally here, flushed the moment a bubble exists
      // (immediately if one already does, or from `ensureBubble` the instant
      // one opens) — order-independent instead of order-dependent.
      let gapPending = false;
      let committedContent = continueInPlace ? seed!.content : "";
      let committedSegments: MessageSegment[] | undefined = continueInPlace
        ? seed!.segments
        : undefined;
      // Issue #3 — resolve the round-identity refinement exactly once, on
      // the resumed stream's FIRST frame (of any type). `dispatch` in
      // moe-run.ts calls `onFrame` before any type-specific handler for the
      // same frame, so by the time a content handler calls `ensureBubble()`
      // below, `continueInPlace` already reflects the real decision — no
      // "open the wrong bubble then roll it back" case to handle. See
      // resolveRoundContinuation's docstring for why this can only ever
      // correct `continueInPlace` from true to false, never the reverse.
      let roundResolved = false;
      const resolveRoundOnFirstFrame = (event: Record<string, unknown>) => {
        if (roundResolved) return;
        roundResolved = true;
        if (!reattach) return; // Issue #3 doesn't apply — nothing to resolve or report
        const hydratedId = seed?.roundId ?? null;
        const frameId = event.roundId;
        const bothKnown = typeof hydratedId === "string" && typeof frameId === "string";
        const before = continueInPlace;
        const resolved = resolveRoundContinuation(reattach, before, hydratedId, frameId);
        if (bothKnown && resolved !== before) {
          // Only reachable true → false (see resolveRoundContinuation) — the
          // hydrated tail turned out to belong to a DIFFERENT, already-closed
          // round than the one that's actually resuming. Drop the seed
          // instead of letting the new round's text merge onto it.
          continueInPlace = resolved;
          committedContent = "";
          committedSegments = undefined;
          reportResumeAnomaly("round_mismatch_corrected", { runId });
        } else if (!bothKnown) {
          reportResumeAnomaly("identity_unavailable", {
            runId,
            missingSide: typeof hydratedId !== "string" ? "hydrated" : "frame",
          });
        }
      };

      const markTailIncomplete = () => {
        setMessages((prev) => {
          const last = prev[prev.length - 1];
          if (!last || last.role !== "assistant") return prev;
          return [...prev.slice(0, -1), { ...last, incompleteStream: true }];
        });
      };
      // Issue #11 (point 1) — apply a pending gap marker once a bubble
      // actually exists. Called both from `onStreamGap` (covers a gap
      // detected AFTER the bubble already opened — today's working case) and
      // from `ensureBubble` (covers a gap detected on the SAME frame that
      // opens the bubble — the case that was silently dropped before).
      const flushGapMarker = () => {
        if (gapPending && opened) {
          gapPending = false;
          markTailIncomplete();
        }
      };
      // A text block folds the tail's working strip, like the live path.
      const updateTail = (content: string, segments: MessageSegment[] | undefined) => {
        setMessages((prev) => {
          const last = prev[prev.length - 1];
          if (!last || last.role !== "assistant") return prev;
          return [
            ...prev.slice(0, -1),
            {
              ...last,
              content,
              segments,
              ...(last.work ? { work: foldWork(last.work, Date.now()) } : {}),
            },
          ];
        });
      };
      // Issue #3 — streaming state (pausedTurn clear + isStreaming) is safe
      // to arm as soon as the resume connection opens (onReconnecting), well
      // before any frame — and hence before any round-identity information —
      // exists. Bubble identity (continue vs. append) is a SEPARATE concern
      // that must wait for `resolveRoundOnFirstFrame` to have run, which only
      // happens once a real frame arrives. Splitting these two used to be one
      // "ensureBubble" that conflated them; onReconnecting firing first (a
      // pure network event, no frame) would otherwise open a bubble under the
      // stale, unrefined heuristic.
      let streamingArmed = false;
      /**
       * The re-attach could not follow the run and nothing of it showed: only now is the turn paused, so Resume is
       * offered (hydrate holds it while the run is live: walk 11 Nov, a fresh tab said "Paused" over a live run).
       */
      const offerHeldResume = () => {
        const held = heldPausedTurnRef.current;
        heldPausedTurnRef.current = null;
        if (held) setPausedTurn(held);
      };
      const armStreaming = () => {
        // First content: drop Resume. Stop may already be showing from onReconnecting.
        heldPausedTurnRef.current = null;
        setPausedTurn(null);
        if (streamingArmed) return;
        streamingArmed = true;
        setIsStreaming(true);
      };
      // Seed the assistant bubble ONLY when the stream actually has content
      // to place — keeps the flag-off path a no-op, and (Issue #3) is always
      // called AFTER resolveRoundOnFirstFrame has run for the same frame.
      const ensureBubble = () => {
        armStreaming();
        if (opened) return;
        opened = true;
        // Sprint 1B (C) — when the reloaded transcript already ended on the
        // in-flight assistant partial, CONTINUE that bubble in place (the
        // committed accumulators are seeded from it above) instead of pushing a
        // second bubble, so the resumed tail lands on the same turn. Otherwise
        // (interrupted user tail, flag off, or Issue #3's round mismatch) push
        // a fresh bubble as before.
        if (!continueInPlace) {
          setMessages((prev) => [
            ...prev,
            { role: "assistant", content: "", work: startWork(Date.now()) },
          ]);
        }
        // Issue #11 (point 1) — the bubble now exists; apply any gap marker
        // that arrived before it did (same-frame ordering case).
        flushGapMarker();
      };
      // Sprint 1B (C) — robust un-freeze: on ANY terminal ordering, drop the
      // streaming state even if no bubble opened (a terminal-first resume could
      // otherwise strand the composer disabled). Hydrate now shows Stop before
      // the stream opens, so this must run for flag-off / never-opened endings
      // too — otherwise Stop and the locked composer stick.
      const endStreaming = () => {
        if (stop && stopRef.current === stop) stopRef.current = null;
        if (stop && coldResumeStopRef.current === stop) coldResumeStopRef.current = null;
        setIsStreaming(false);
        if (opened) foldTailWork();
        // Item I — the live send path refreshes the sessions list on
        // completion (so the History row's status flips running → completed),
        // but the cold-resume / re-attach path never did: a run that finished
        // while re-attached kept a stale "running" tag in the list until the
        // panel remounted. endStreaming is the single choke point all three
        // terminal orderings (completed / errored / interrupted) call, so one
        // refresh here fixes every ordering. A terminal frame means the run
        // reached a terminal state server-side, so the list is stale regardless
        // of whether a bubble opened — refresh unconditionally.
        if (workspaceId) void useSessionsStore.getState().refreshSessions(workspaceId);
      };

      const stop = runMoe({
        workspaceId,
        prompt: "",
        sessionId: runId,
        resumeFromFrameId: fromFrameId,
        // Reuse canvas materialization (spawn blocks). It only fires when
        // frames arrive (stream open), so it stays inert when the flag is off.
        ...canvasSpawnHandler,
        // H4 — a reader that resumed the turn makes Moe's canvas changes too, and tells the turn (the server counts
        // it as a listening page, like the tab that asked).
        onCanvasBlockChanged: (event) => {
          void reportMoeCanvasOutcome(event, changeBlock(event));
        },
        // Issue #11 — every mid-run event type shared with the live send
        // (connector consent, the C15 plan/scoping cards, citations, context
        // usage, credit lifecycle, spend receipt), built through ONE
        // implementation — see MidRunHandlers. This is where onConnectorConsent
        // was previously missing entirely: a connector call needing consent on
        // a cold-resumed run completed its round looking normal, with the one
        // signal the analyst needed to act on silently dropped.
        ...sharedMidRunHandlers,
        // Issue #3 — fires before any type-specific handler for the same
        // frame (moe-run.ts's dispatch order), so continueInPlace is already
        // resolved by the time any of the content handlers below call
        // ensureBubble().
        onFrame: (frame) => {
          relayFrame(frame);
          resolveRoundOnFirstFrame(frame);
        },
        // Issue #3 — a pure network event (the resume GET succeeded), not a
        // frame: no round id is known yet, so this never opens a bubble.
        // Stop shows now (the run is live). Resume stays until the first content
        // frame (armStreaming). The working-strip timer still starts on content.
        onReconnecting: () => {
          if (streamingArmed) return;
          streamingArmed = true;
          setIsStreaming(true);
        },
        onText: (chunk) => {
          ensureBubble();
          const sep = blockSeparator(committedSegments, chunk);
          committedContent += sep + chunk;
          committedSegments = appendTextSegment(committedSegments, sep + chunk);
          updateTail(committedContent, committedSegments);
        },
        onStreamGap: () => {
          // Issue #11 (point 1) — set unconditionally; flushGapMarker applies
          // it now if a bubble already exists, or ensureBubble applies it the
          // moment one opens (same-frame ordering case).
          gapPending = true;
          flushGapMarker();
        },
        // The working strip on re-attach: the same handlers as the live send, after the bubble exists.
        onActivity: (event) => {
          ensureBubble();
          handleActivity(event);
        },
        onActivityPhrased: (event) => {
          ensureBubble();
          handleActivityPhrased(event);
        },
        onEstimate: (estimate) => {
          ensureBubble();
          handleEstimate(estimate);
        },
        onRunSummary: (summary) => {
          ensureBubble();
          handleRunSummary(summary);
        },
        // Moe's filings and simpledoc edits on a re-attached turn: the filed line under this turn's answer and the
        // simpledoc in the sidebar, as on a live send (they were dropped here before).
        onToolCall: (event) => {
          // The answer's sources and chips, as on a live send. Without them a re-attached answer (a chat opened, or
          // reopened, on a run still working) drew no chips, and each text after a cite was joined to the one before
          // by a paragraph break (`blockSeparator`), so ". Point: …" started a new line (live, 25 Nov).
          addLiveSources(event, runId);
          const cite = citeOfToolCall(event);
          if (cite) {
            ensureBubble();
            committedSegments = appendCiteSegment(committedSegments, cite);
            updateTail(committedContent, committedSegments);
            return;
          }
          // 3.5.11: a rename on a re-attached turn shows as on a live send.
          if (event.name === RENAME_FILE_TOOL) {
            applyMoeRename(event.output);
            return;
          }
          // The file cards, as on a live send (live, 10 Dec: a chat re-attached to a running reply drew no card).
          if (isFileCardFrame(event)) {
            ensureBubble();
            applyFileCardFrame(event, setMessages);
            return;
          }
          if (
            event.name !== PUT_IN_REPORT_TOOL &&
            event.name !== EDIT_SIMPLEDOC_TOOL &&
            event.name !== EDIT_SIMPLESHEET_TOOL
          )
            return;
          ensureBubble();
          onMoeFiledFrame(event.output, { runId, countCharge: false });
        },
        onRunCompleted: () => {
          endStreaming();
          refreshOpenDeckCards();
          // Money M2: the re-attached turn was charged as it ended; the balance is read again.
          broadcastCreditsRefresh();
          // The answer is saved before the run ends: re-read the thread, so what the answer holds and this stream
          // did not carry (a card offered before the re-attach, live 10 Dec) shows now, not after a reload. If the
          // analyst has since moved to another thread, leave it.
          if (useSessionsStore.getState().currentRunIdIn(workspaceId) === runId) {
            useSessionsStore.getState().openThread(runId, workspaceId ?? null);
          }
        },
        onError: () => {
          // The run may still complete + persist server-side; the canonical
          // answer is recoverable on the next reload. Mark the bubble so the
          // analyst knows to reload for it.
          endStreaming();
          if (opened) markTailIncomplete();
          else offerHeldResume();
          broadcastCreditsRefresh();
        },
        onInterrupted: () => {
          // Sprint 1B (C) — un-freeze on interrupt in ALL orderings (even when
          // no bubble opened) so a terminal-first resume can't strand the
          // composer disabled. markTailIncomplete only when a bubble exists.
          endStreaming();
          if (opened) markTailIncomplete();
          else offerHeldResume();
          // opened === false ⇒ the stream never opened (flag off / run gone):
          // the hydrated transcript + pausedTurn stay untouched.
        },
        // Issue #11 (cause 2) — cold-resume's onInterrupted above already
        // never offers a resend (there's no in-flight prompt to resend when
        // re-attaching to an existing run — pausedTurn is a live-send-only
        // concept), so wiring this separately is behaviorally a no-op today.
        // Wired explicitly anyway so `runMoe`'s reason-routing doesn't
        // silently depend on that coincidence, and so a future change to
        // onInterrupted's cold-resume behavior can't accidentally regress
        // this specific, information-free give-up path.
        onResumeUncertain: () => {
          endStreaming();
          if (opened) markTailIncomplete();
          else offerHeldResume();
        },
        // The stream could not be followed to its end, but the run has ended on the server: its saved thread is
        // the answer. Re-read it so the saved answer and the real "Worked" time (from its run summary) replace the
        // partial bubble, instead of folding the strip at "now" and flagging dropped output. If the analyst has
        // since moved to another thread, leave it.
        onRunEnded: () => {
          endStreaming();
          if (useSessionsStore.getState().currentRunIdIn(workspaceId) === runId) {
            useSessionsStore.getState().openThread(runId, workspaceId ?? null);
          }
        },
      });
      coldResumeStopRef.current = stop;
      // Stop after a reload must hit the same cancel POST as a live send. The abort handle used to live only on
      // coldResumeStopRef, so handleCancel returned at once (stopRef was null) and the run ran to the end.
      stopRef.current = stop;
      runStartedThisTurnRef.current = true;
    },
    [
      relayFrame,
      workspaceId,
      canvasSpawnHandler,
      sharedMidRunHandlers,
      handleActivity,
      handleActivityPhrased,
      handleEstimate,
      handleRunSummary,
      foldTailWork,
      onMoeFiledFrame,
    ]
  );

  const handleSelectSession = useCallback(
    async (runId: string, fetched?: SessionDetail) => {
      if (!workspaceId || isStreaming) return;
      // A session switch supersedes any in-flight cold-resume.
      coldResumeStopRef.current?.();
      // A send that starts while the thread is read (a message queued behind a re-attached reply goes the moment it
      // ends) owns the thread: the reading is dropped, never written over the new turn.
      const turn = turnSeqRef.current;
      try {
        // The came-back check has already read the run; it hands the reading over instead of asking again.
        const detail = fetched ?? (await fetchSessionDetail(workspaceId, runId));
        if (turnSeqRef.current !== turn) return;
        const hydratedAll: ChatMessage[] = detail.messages.map((m) => {
          // Sprint 1B (F-3) — runtime-validate the persisted segments at the
          // hydration boundary. A structurally-corrupt segment (bare string,
          // wrong shape, leaked markup) is salvaged to neutral plain text so it
          // can never poison this message's — or, via a thrown render, every
          // later turn's — rendering. Telemetry fires on any salvage.
          // A file the turn made rides its segments as a `document` segment: take it out first so it renders
          // as a card (like a live run) instead of being salvaged into its own JSON as text.
          // The passages an analyst's message replied to ride its segments as `quote`: taken out first, shown as cards.
          const { rest: afterAsk, canvasAsk } = splitCanvasAskSegments(m.segments);
          const { rest: afterQuotes, quotes: msgQuotes } = splitQuoteSegments(afterAsk);
          const { rest: afterDocs, documents } = splitDocumentSegments(afterQuotes);
          // Release #73 — a file Moe offered or made rides its segments too: the offer / job is read by id.
          const {
            rest: afterFileSegs,
            offerIds,
            jobIds,
            workflowJobIds,
            pointerIds,
          } = splitFileSegments(afterDocs);
          // Pictures Moe drew ride its segments too: taken out before the text check, shown as thumbnails.
          const { rest: afterFiles, images } = splitImageSegments(afterFileSegs);
          const workflowJobId =
            workflowJobIds[0] ??
            m.tool_calls
              .filter((tc) => tc.name === WORKFLOW_JOB_TOOL)
              .map((tc) => (tc.output as { jobId?: unknown } | null)?.jobId)
              .find((id): id is string => typeof id === "string" && id.length > 0);
          // Every offer the answer holds (a correction round may have replaced the first with a second). An offer whose
          // segment was not saved is still on the turn's `make_file` tool call.
          const fileOfferIds = offerIds.length
            ? [...new Set(offerIds)]
            : m.tool_calls
                .filter((tc) => tc.name === MAKE_FILE_TOOL)
                .map((tc) => offerIdFromToolOutput(tc.output))
                .filter((id): id is string => Boolean(id));
          // A planned /update rides its segments the same way: take it out, and show the proposal card for it.
          const { rest, proposalIds } = splitUpdateSegments(afterFiles);
          const cleanSegments = coerceMessageSegments(rest, `hydrate:${m.role}`).segments;
          const textContent = cleanSegments
            .filter((s): s is Extract<MessageSegment, { type: "text" }> => s.type === "text")
            .map((s) => s.text)
            .join("");
          const proposalId = m.role === "assistant" ? proposalIds[0] : undefined;
          return {
            role: m.role,
            ...(m.role === "user" && msgQuotes.length ? { quotes: msgQuotes } : {}),
            ...(m.role === "user" && canvasAsk ? { canvasAsk } : {}),
            // The card says what the one line of text beside it said, so the line is not shown twice.
            content: proposalId ? "" : textContent,
            segments: m.role === "assistant" && !proposalId ? cleanSegments : undefined,
            ...(proposalId
              ? { updateCard: { kind: "proposal" as const, key: `p-${proposalId}`, proposalId } }
              : {}),
            ...(m.role === "assistant" && documents[0] ? { document: documents[0] } : {}),
            ...(m.role === "assistant" && fileOfferIds.length ? { fileOfferIds } : {}),
            ...(m.role === "assistant" && pointerIds.length
              ? { offerPointerIds: [...new Set(pointerIds)] }
              : {}),
            ...(m.role === "assistant" && images.length ? { images } : {}),
            // H5 — the turn's receipt comes back with the answer: the same lines as when it ran.
            ...(m.role === "assistant" && receiptFromToolCalls(m.tool_calls)
              ? { receipt: receiptFromToolCalls(m.tool_calls)! }
              : {}),
            ...(m.role === "assistant" && !fileOfferIds.length && jobIds[0]
              ? { fileJobId: jobIds[0] }
              : {}),
            ...(m.role === "assistant" && workflowJobId ? { workflowJobId } : {}),
            ...(m.role === "assistant" && m.tool_calls.some((tc) => tc.name === UPDATE_RESULT_TOOL)
              ? { isUpdateOutcome: true }
              : {}),
            // PR-B2 — rehydrate connector tool calls so their readable cards
            // survive a reload / open-from-History. Only connectors surface a
            // card today; other persisted tool_calls (web_search/cite) have
            // their own rendering and are intentionally skipped.
            toolCalls: m.tool_calls
              .filter(
                (tc) =>
                  isConnectorToolName(tc.name) && tc.output !== undefined && tc.output !== null
              )
              .map((tc) => ({
                tool_use_id: tc.tool_use_id,
                name: tc.name,
                input: tc.input,
                output: tc.output,
                latency_ms: tc.latency_ms,
              })),
            // The done line and its steps come back with the answer (its saved run summary); the live line never
            // does. A stop stamps `stopped` on that summary so every stopped turn — not only the run's latest
            // stop_reason — reloads as "Stopped by you."
            ...(m.role === "assistant" && summaryFromMessage(m)
              ? {
                  work: workFromSummary(summaryFromMessage(m)!),
                  ...(summaryFromMessage(m)!.stopped ? { cancelled: true } : {}),
                }
              : {}),
            // Sprint 35E — propagate the persisted sequence number so
            // the per-message wrapper renders data-msg-seq, which the
            // canvas → Moe-message scroll effect uses as its query
            // selector target.
            sequenceNum: m.sequence_num,
            // Issue #3 — carried through so a cold-resume of THIS run can
            // compare the resumed stream's round identity against the tail
            // it hydrated, instead of assuming "last message" means "the
            // round that's resuming".
            roundId: m.round_id,
            messageId: m.id,
            // Moe's edit_file calls of this turn, with what the editor did (the stored outcome): the line under the answer.
            ...(m.role === "assistant" && editLinesFromToolCalls(m.tool_calls).length
              ? { editLines: editLinesFromToolCalls(m.tool_calls) }
              : {}),
            // A filing saved on the thread: the filed line comes back where it was.
            ...(m.role === "assistant" && filingFromToolCalls(m.tool_calls)
              ? { filing: restoredFilingState(filingFromToolCalls(m.tool_calls)!) }
              : {}),
          };
        });
        // A saved filing with no text of its own joins the answer before it.
        // A saved edit with no text of its own (it sits before its answer) joins the answer it belongs to.
        const withEdits = foldEditLines(hydratedAll, detail.messages);
        const { messages: folded } = foldFilingPairs(withEdits.messages, withEdits.raws);
        // A failure the server recorded for the last question shows as that failure, with Retry; the interrupted
        // card below is only for a stream the client lost.
        // A turn that stopped or failed saves its done line (what it did and what it cost) with no answer: the failure
        // shows above that line, and a stopped turn keeps its "stopped" marker and Resume, as before it had a line.
        const tail = folded[folded.length - 1];
        const endedOnlyLine =
          tail?.role === "assistant" &&
          !!tail.work &&
          !tail.content.trim() &&
          !tail.segments?.some((s) => s.type !== "text") &&
          detail.run.status !== "completed" &&
          detail.run.status !== "running";
        const failure = tail?.role === "user" || endedOnlyLine ? recordedFailure(detail.run) : null;
        // A cancelled or aborted stop is one Stopped notice, never also "Couldn't complete — Retry".
        // `cancelled` keeps the empty done-line out of the error stand-in. When the question sits
        // right above the line, the paused card is that notice and the line does not repeat it.
        const stoppedByYou =
          detail.run.stop_reason === "cancelled" || detail.run.stop_reason === "aborted";
        // An aborted row is a stop, even when stop_reason was never written (a Stop that
        // closed the stream but missed the cancel POST). Stamp cancelled so the empty
        // done-line is not rewritten as "Couldn't complete — Retry" at paint.
        const stoppedRow = stoppedByYou || detail.run.status === "aborted";
        // Older stopped turns (before summary.stopped): an empty done-line that is not the
        // tail was a Stop the analyst continued past (Retry removes a failed empty turn). Stamp
        // cancelled so reload does not paint them red.
        const withOlderStops: ChatMessage[] = folded.map((m, i) => {
          if (i === folded.length - 1) return m;
          if (m.cancelled || m.role !== "assistant" || !m.work) return m;
          if (m.content.trim() || m.segments?.some((s) => s.type !== "text")) return m;
          return { ...m, cancelled: true };
        });
        const hydrated: ChatMessage[] = endedOnlyLine
          ? [
              ...withOlderStops.slice(0, -1),
              failure && !stoppedRow
                ? { ...tail!, ...failure, segments: undefined }
                : {
                    ...tail!,
                    segments: undefined,
                    ...(stoppedRow || tail?.cancelled ? { cancelled: true } : {}),
                  },
            ]
          : failure
            ? [...withOlderStops, failure]
            : withOlderStops;
        // The same thread read again keeps the chips and answered nudges it shows (the read has neither until the
        // thread state lands), so nothing under the last answer drops out and back in.
        const sameRun = currentRunIdRef.current === runId;
        setMessages((shown) => (sameRun ? keepShownExtras(shown, hydrated) : hydrated));
        // What is on screen now, for the came-back check (it re-reads only when the run moved past this).
        shownRunRef.current = runShownKey(runId, detail);
        // What each rewind kept: the strip where the rolled-back messages were.
        setRewinds({ runId, list: detail.rewinds ?? [] });
        // Filing: a thread with answers, no report and no answer to the aim question asks it again.
        void filing.onHydrated(runId);
        // Keep the chat ribbon's active agent in lockstep with the
        // conversation it just opened. `activeAgentId` (workspace store) had
        // only two setters — the agent switcher and the command palette —
        // so nothing synced it on hydrate: opening an old agent's thread (or
        // any thread after switching agents) left the ribbon showing the
        // last-selected assistant, mis-bylining Moe's answers as that agent.
        // The run's own agent is already on the payload (serializeRun →
        // agent_id); this just consumes it. null = default Moe.
        useWorkspaceStore.getState().setActiveAgentId(detail.run.agent_id ?? null);
        // The switch shows the tier this chat runs on (without touching the user's remembered pick).
        if (isMoeTier(detail.run.tier)) {
          tierRef.current = detail.run.tier;
          setTier(detail.run.tier);
        }
        // Issue #26 / money M2 — seed "this chat" from the ledger's record (spent_usd: the chat's charged turns and
        // filings, and its jobs). A turn still running (the cold-resume seed below) adds its own done line's amount
        // when it ends. Never total_credits_billed: a token total, not money (issue #35).
        setHydratedBaselineUsd(detail.run.spent_usd ?? 0);
        forgetEndedJobs(runId);
        // Migration 0108 — remember whether this conversation is a side thread
        // so the chat can show the "back to main thread" breadcrumb.
        setForkLineage(
          detail.run.forked_from_run_id
            ? {
                parentRunId: detail.run.forked_from_run_id,
                forkedAtSequence: detail.run.forked_at_sequence ?? null,
              }
            : null
        );
        // Issue #26 condition 3 — a run still working when the thread is opened takes the analyst there instead of
        // leaving them to notice the panel is closed. Docked in another page, the app's panel is not this chat's.
        if (detail.run.status === "running" && !docked) {
          useWorkspaceStore.setState({ moePanelOpen: true });
        }
        currentRunIdRef.current = runId;
        setCurrentRunIdInStore(runId);
        clearFreshMoeChat(workspaceId);
        useSourcesStore.getState().setActiveSession(runId);
        // 2026-06-04 fix — repopulate the sources store from the DB so the
        // hydrated cite markers ([N]) can resolve to their source rows. The
        // store is otherwise filled only by LIVE SSE `addSources` during a
        // run, so on reload / open-from-History the persisted cite segments
        // had no rows to point at and the inline-sources strip rendered
        // empty (provenance silently lost). `loadSession` was built for
        // exactly this but was never called. Best-effort; a failure just
        // leaves the strip empty rather than breaking hydration.
        void useSourcesStore.getState().loadSession(workspaceId, runId);
        // #33 — interrupted-run detection on (re)hydrate. The backend
        // persists the user prompt but DROPS the partial assistant
        // reply when a generation is interrupted (navigate-away). So a
        // hydrated thread that ENDS on a user message is an interrupted
        // turn: surface Resume (re-send that user turn). A cleanly
        // completed thread always ends on an assistant message, so this
        // never false-positives on normal sessions.
        // A stopped turn's saved done line sits after its question: the question is still the one to resume.
        const lastHydrated =
          endedOnlyLine && detail.run.status !== "errored"
            ? hydrated[hydrated.length - 2]
            : hydrated[hydrated.length - 1];
        if (lastHydrated && lastHydrated.role === "user") {
          // D9 — a run the analyst stopped now durably carries
          // `stop_reason: "cancelled"` (server-side; see run-status-format.ts's
          // STOPPED_RUN_COPY doc comment). Anything else — null (genuine
          // interruption), another reason, or missing on an older API
          // response — keeps today's "interrupted" wording; we only ever
          // special-case the one value we can trust.
          const paused = {
            userText: lastHydrated.content,
            cancelled:
              detail.run.stop_reason === "cancelled" ||
              detail.run.stop_reason === "aborted" ||
              // A saved empty done-line on an aborted row is a stop, even when
              // stop_reason was never written. Genuine interruptions end on the
              // question (no done-line) and keep the interrupted card.
              (endedOnlyLine && detail.run.status === "aborted"),
          };
          // A run still working ends on its question too (its answer is not saved yet): it is live, not paused.
          // The re-attach below shows it running; Resume is offered only if that re-attach finds nothing to follow
          // (walk 11 Nov: a fresh tab said "Paused — the reply was interrupted" over a live run).
          if (detail.run.status === "running") {
            heldPausedTurnRef.current = paused;
            setPausedTurn(null);
          } else {
            heldPausedTurnRef.current = null;
            setPausedTurn(paused);
          }
        } else {
          heldPausedTurnRef.current = null;
          setPausedTurn(null);
        }
        // Inc 8.7-web-2 (D) — recover canvas artifacts a post-reload run
        // produced with no client attached. Fire-and-forget AFTER chat
        // hydration so the thread renders immediately; the reconcile awaits
        // canvas-ready internally and is inert until the resume flip. Gated
        // to runs whose artifacts could still be unrecovered (running /
        // recently-ended) so historical opens issue no drain GET.
        // An ended run drains once per tab; a re-read of the same ended run does not drain again.
        if (claimReconcile(runId, detail.run, Date.now())) {
          void reconcileRunCanvasArtifacts(workspaceId, runId, canvasSpawnHandler);
        }
        // Inc 8.7-web-2 / PR3b — re-attach to a still-generating run so it
        // streams to completion + persists (otherwise its grace deadline
        // elapses with no reader and the in-flight round is lost). Self-no-ops
        // when the resume flag is off (the /resume stream never opens).
        if (detail.run.status === "running") {
          // Sprint 1B (C) — if the reloaded transcript already ends on the
          // in-flight assistant partial (single-assistant-row persists it per
          // round), hand it to the resume as a seed so the post-seam tail
          // CONTINUES that bubble in place instead of appearing as a second,
          // split bubble. A user tail (interrupted turn) → no seed → append.
          const seed = deriveColdResumeSeed(hydrated[hydrated.length - 1]);
          // The run is still on the server: show Stop and keep the empty done-line
          // from becoming "Couldn't complete" before /resume opens (isStreaming
          // gates endedWithoutAnswer). The run id is already `runId`.
          setIsStreaming(true);
          startColdResume(runId, detail.run.last_persisted_frame_id ?? 0, seed);
        }
        // Sprint 35 Phase B — view switcher retired; chat-only.
      } catch (err) {
        shownRunRef.current = null;
        const outcome = classifyRunHydrationOutcome(err);
        if (outcome.kind === "reset-fresh") {
          // Missing run (stale auto-resume pointer or deleted run) is a
          // normal, recoverable state — silently drop the pointer and
          // fall back to a fresh conversation so MoeWelcome renders
          // instead of a scary "something went wrong" bubble. See
          // classifyRunHydrationOutcome for the full rationale.
          currentRunIdRef.current = null;
          setCurrentRunIdInStore(null);
          setMessages([]);
          setHydratedBaselineUsd(0);
          setForkLineage(null);
          setPausedTurn(null);
          useSourcesStore.getState().setActiveSession(null);
          return;
        }
        // Genuine failure (network blip, 5xx) — surface it so the user
        // knows the hydrate failed rather than silently opening empty. Its own words: a load, not a reply (B-6).
        setMessages([
          {
            role: "assistant",
            content: "chat_not_loaded",
            isError: true,
          },
        ]);
      }
    },
    [
      workspaceId,
      isStreaming,
      setCurrentRunIdInStore,
      canvasSpawnHandler,
      startColdResume,
      filing,
      docked,
    ]
  );

  // Sprint 35 Phase B — when MoePanel's History tab routes a session
  // selection here (by setting sessions-store.currentRunId and
  // switching back to the Chat tab), MoePrompt is already mounted —
  // the panel stays open across tab switches — so the existing
  // close→open transition effect doesn't fire. Watch currentRunId
  // changes directly and hydrate when the store-side id diverges
  // from the in-flight ref. Skips the streaming case (don't yank
  // live state; an open asked for meanwhile is applied once it ends)
  // and the no-op case (id matches what we're already showing) —
  // unless the thread was explicitly opened again (`openThread`: a
  // History pick, or a run that ended while its stream was lost),
  // which always re-reads it.
  const threadOpenSeq = useSessionsStore((s) => s.threadOpenSeq);
  const appliedThreadOpenSeqRef = useRef(threadOpenSeq);
  // Another chat opened while Moe is still answering in this one (a History pick, "Back to main chat", a side chat
  // link). One chat streams at a time, and closing the stream would end the answer, so the pick waits here and the
  // store keeps naming the chat on screen: the stream never renders under another chat's name. Applied when the
  // answer is done.
  const pendingOpenRef = useRef<string | null>(null);
  useEffect(() => {
    if (!panelOpen) return;
    if (isStreaming) {
      const shown = currentRunIdRef.current;
      if (currentRunIdFromStore && shown && currentRunIdFromStore !== shown) {
        pendingOpenRef.current = currentRunIdFromStore;
        setCurrentRunIdInStore(shown);
        setChatActionNote(OPENS_WHEN_DONE);
      }
      return;
    }
    if (pendingOpenRef.current) {
      const next = pendingOpenRef.current;
      pendingOpenRef.current = null;
      setChatActionNote((n) => (n === OPENS_WHEN_DONE ? null : n));
      useSessionsStore.getState().openThread(next, workspaceId ?? null);
      return;
    }
    if (!currentRunIdFromStore) {
      // History's "New conversation", or the open chat deleted there: the store let go of the chat, so the screen does
      // too (B-6). Before, the old thread stayed up and the next message silently started a new chat under it.
      if (currentRunIdRef.current) handleNewConversation();
      return;
    }
    const reopened = appliedThreadOpenSeqRef.current !== threadOpenSeq;
    if (currentRunIdRef.current === currentRunIdFromStore && !reopened) return;
    appliedThreadOpenSeqRef.current = threadOpenSeq;
    void handleSelectSession(currentRunIdFromStore);
  }, [
    panelOpen,
    isStreaming,
    currentRunIdFromStore,
    threadOpenSeq,
    handleSelectSession,
    handleNewConversation,
    setCurrentRunIdInStore,
  ]);

  // Two tabs, one chat. This tab's run id is its own. Coming back (lib/use-came-back.ts: focus and visibility as one
  // event, after 30 s away, at most once a minute) reads the run once. When its status and last message are what this
  // tab shows, that is the whole check. When the run moved (the other tab asked something), the reading is shown in
  // full: thread state, sources and the canvas drain follow, as on any open. The send-time check stays as it is.
  // Whether a turn is streaming now: the check's reading lands later than the closure that asked for it, and a send
  // made meanwhile must not be painted over.
  const streamingNowRef = useRef(isStreaming);
  useEffect(() => {
    streamingNowRef.current = isStreaming;
  }, [isStreaming]);
  useCameBack(() => {
    const runId = currentRunIdRef.current;
    if (!workspaceId || !runId || isStreaming || cameBackReadRef.current) return;
    cameBackReadRef.current = true;
    void fetchSessionDetail(workspaceId, runId)
      .then((detail) => {
        if (currentRunIdRef.current !== runId || streamingNowRef.current) return;
        if (shownRunRef.current === runShownKey(runId, detail)) return;
        return handleSelectSession(runId, detail);
      })
      .catch(() => {
        // A failed check changes nothing on screen; the next came-back or a send checks again.
      })
      .finally(() => {
        cameBackReadRef.current = false;
      });
  }, Boolean(workspaceId));

  // Issue #26 condition 3 — auto-reopen the Moe panel on workspace mount
  // when the most recent run needs attention, so the analyst is TAKEN to
  // that state instead of left to notice the panel is closed and go
  // hunting for it. Deliberately independent of `moePanelOpen` — unlike
  // Sprint 37's auto-resume effect above (gated on a panel-open
  // TRANSITION) and the Sprint 35B watcher just above (gated on the panel
  // already being open), this calls handleSelectSession directly so it
  // fires once per workspace mount regardless of the panel's current
  // visibility. handleSelectSession itself decides whether the hydrated
  // state actually warrants forcing moePanelOpen true (see the
  // needsAttention check inside it) — a cleanly-completed run hydrates
  // quietly with the panel left as the user last had it.
  const autoAttentionCheckedRef = useRef<string | null>(null);
  useEffect(() => {
    // Docked in another page, that page opens the chat it wants (openThread); nothing is opened for it.
    if (!workspaceId || docked) return;
    const wsId = workspaceId;
    if (autoAttentionCheckedRef.current === wsId) return;
    if (isStreaming) return;
    // Someone else already claimed currentRunId (a user click, or this
    // same effect already ran for this workspace) — don't second-guess it.
    if (useSessionsStore.getState().currentRunIdIn(wsId) !== null) return;
    // New chat (unsent): leave the empty welcome; do not open the last History row.
    if (preferFreshMoeChat(wsId)) {
      autoAttentionCheckedRef.current = wsId;
      return;
    }
    autoAttentionCheckedRef.current = wsId;

    function pickMostRecent(): string | null {
      const entry = useSessionsStore.getState().sessionsByWorkspace[wsId];
      if (!entry || entry.runs.length === 0) return null;
      return entry.runs[0].id;
    }

    function proceed() {
      if (useSessionsStore.getState().currentRunIdIn(wsId) !== null) return;
      if (preferFreshMoeChat(wsId)) return;
      const recent = pickMostRecent();
      if (recent) void handleSelectSession(recent);
    }

    const entry = useSessionsStore.getState().sessionsByWorkspace[wsId];
    if (entry && !entry.loading) {
      proceed();
      return;
    }
    if (!entry) {
      void useSessionsStore.getState().refreshSessions(wsId);
    }
    let cleared = false;
    const unsubscribe = useSessionsStore.subscribe((s) => {
      if (cleared) return;
      const e = s.sessionsByWorkspace[wsId];
      if (!e || e.loading) return;
      cleared = true;
      unsubscribe();
      proceed();
    });
    return () => {
      // Torn down before the list arrived (StrictMode's dev re-run, or a
      // dependency change): un-mark the check so the re-run looks again
      // instead of exiting on the marker with nobody waiting for the list.
      if (!cleared) autoAttentionCheckedRef.current = null;
      cleared = true;
      unsubscribe();
    };
  }, [workspaceId, isStreaming, handleSelectSession, docked]);

  // Sprint 35E — canvas → Moe-message navigation. Two effects:
  //   1. Pending scroll-to-message consumer — once currentRunId
  //      matches the hint's runId (the run-switch hydrated the right
  //      thread), find the [data-msg-seq=N] element, scrollIntoView
  //      it, amber-flash for 1.5s, clear the hint.
  //   2. Deleted-run fallback — if currentRunId never matches within
  //      3s (hydrate 404'd, run was deleted), surface an inline
  //      "Conversation no longer available." banner.
  // Both behaviors live in the named hook below so they're
  // independently testable without spinning up the full MoePrompt.
  usePendingScrollToMessage({
    pendingScrollToMessage,
    currentRunId: currentRunIdFromStore,
    clearHint: () => setPendingScrollToMessage(null),
    onDeletedRun: () => {
      setNavErrorBanner("Conversation no longer available.");
      setTimeout(() => setNavErrorBanner(null), 4000);
    },
  });

  const handleCancel = useCallback(() => {
    const stop = stopRef.current ?? coldResumeStopRef.current;
    if (!stop) return;

    // Sprint 17.1 Fix 1 — if a skill is in-flight, POST the explicit
    // cancel endpoint BEFORE closing the SSE. Two reasons:
    //
    //   1. Cloud Run's load balancer doesn't reliably propagate the SSE
    //      TCP FIN to the Fastify server when the EventSource closes —
    //      the orchestrator's `request.raw.signal` may not abort before
    //      the next Firecrawl scrape (~5–10s) runs to completion. The
    //      cancel POST flips `skill_runs.status='aborted'` immediately
    //      AND fires the in-memory AbortController on the same instance.
    //   2. The DB row needs to read 'aborted' on the LLMOps Recent Runs
    //      panel even if the abort signal misses (cross-instance) —
    //      the cancel endpoint is the user-visible-state writer.
    //
    // Fire-and-forget — UI cancel must not depend on the network round-
    // trip. If the POST fails (network blip, auth issue), the SSE
    // close still happens and the user sees "(cancelled)" in chat.
    //
    // Wrapped in an async IIFE because Clerk's getToken is async; the
    // outer `void` keeps the IIFE itself fire-and-forget so the SSE
    // close below isn't blocked by the auth-token resolve.
    // Phase 8 / Inc 8.7-web — also cancel the CHAT RUN explicitly. With
    // grace-period keep-alive (8.7b-1) live, closing the SSE socket no longer
    // aborts a chat run — it opens a grace window the run keeps generating
    // (and billing) through. The POST cancel flips the run to 'aborted' and
    // sets the cross-instance cancel key the orchestrator polls, so Stop
    // truly stops the run + the spend. Fire-and-forget for the same reasons
    // as the skill cancel below; 503s harmlessly when resume is disabled
    // (server flag off → closing the socket still cancels, today's behavior).
    // A live send cancels once run:started named it. A reload re-attach already has
    // that id (the hydrated run): closing /resume does not stop the producer.
    const chatRunId =
      runStartedThisTurnRef.current || coldResumeStopRef.current ? currentRunIdRef.current : null;
    const postCancel = (path: string): void => {
      void (async () => {
        const headers: Record<string, string> = {};
        // A failed read resolves null: the POST then falls back to cookie auth via credentials:'include'.
        const tok = await getActiveClerkToken();
        if (tok) headers.Authorization = `Bearer ${tok}`;
        try {
          await fetch(`${process.env.NEXT_PUBLIC_API_URL || ""}${path}`, {
            method: "POST",
            credentials: "include",
            headers,
          });
        } catch (err) {
          // Cancel POST failure is non-fatal. The SSE close happens
          // regardless; the user sees their cancel reflected in chat.
          // eslint-disable-next-line no-console
          console.warn("[moe] cancel POST failed (non-fatal)", err);
        }
      })();
    };
    const stoppedARun = Boolean(chatRunId && workspaceId);
    if (stoppedARun) {
      postCancel(`/workspaces/${workspaceId}/moe/run/${chatRunId}/cancel`);
    }

    // Finalized before the abort, so the run's own not-started callback leaves this turn to Cancel.
    runFinalizedRef.current = true;
    stop();
    stopRef.current = null;
    coldResumeStopRef.current = null;
    setIsStreaming(false);
    setMessages((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      if (last.role !== "assistant") return prev;
      // No run reached the server: there is nothing to say "you stopped" about. The empty answer goes.
      if (!stoppedARun) return prev.slice(0, -1);
      return [
        ...prev.slice(0, -1),
        {
          ...last,
          cancelled: true,
          ...(last.work ? { work: foldWork(last.work, Date.now()) } : {}),
        },
      ];
    });
    // H7 — what landed before the Stop, live: the stopped turn's receipt, read from the saved thread once the turn
    // has saved it (the stream that would have carried it is closed). It goes on this turn's answer only while that
    // answer is still the chat's last message.
    if (stoppedARun && workspaceId && chatRunId) {
      const wanted = () => mountedRef.current && currentRunIdRef.current === chatRunId;
      // Money M2: the same read brings the stopped turn's done line, saved after its charge (charge first, then the
      // line): its amount goes on the line and into "this chat", and the balance is read again.
      let saved: SessionDetail | null = null;
      const read = async () => (saved = await fetchSessionDetail(workspaceId, chatRunId));
      void readStoppedReceipt(read, { wanted }).then((receipt) => {
        broadcastCreditsRefresh();
        if (!receipt || !wanted()) return;
        const tail = (saved?.messages ?? [])
          .filter((x) => x.role === "assistant")
          .sort((a, b) => a.sequence_num - b.sequence_num)
          .at(-1);
        const summary = tail ? summaryFromMessage(tail) : null;
        setMessages((prev) => {
          const last = prev[prev.length - 1];
          if (!last || last.role !== "assistant" || !last.cancelled) return prev;
          return [
            ...prev.slice(0, -1),
            {
              ...last,
              receipt,
              ...(summary
                ? {
                    work: applySummary(last.work ?? workFromSummary(summary), summary),
                    spentUsd: chargedUsdOf(summary),
                  }
                : {}),
            },
          ];
        });
      });
    }
    // FIXES 2026-08-09 (3b) — this used to also call setPausedTurn here,
    // which renders "Paused — the run was interrupted... you navigated away,
    // or the connection dropped" ALONGSIDE the honest `msg.cancelled` marker
    // above (STOPPED_RUN_COPY: "Stopped — the run may continue in the
    // background"). A deliberate Esc-cancel is neither of pausedTurn's other
    // two causes (nav-away, dropped connection) — msg.cancelled already
    // covers this turn precisely, so a second, less accurate card is just
    // noise. Resume isn't lost in any real sense: the analyst chose to stop,
    // and re-sending the message re-runs it at full cost anyway.
    runFinalizedRef.current = true;
  }, [workspaceId]);

  // One card per file job (item 20): the job an offer started, read from the offers the page holds. A primitive
  // signature, so a poll of a running job does not re-render the whole chat.
  const offerJobs = useFileJobsStore((st) =>
    JSON.stringify(
      Object.values(st.offers)
        .flatMap((e) => (e.offer?.jobId ? [[e.offer.offerId, e.offer.jobId]] : []))
        .sort()
    )
  );
  const jobOfOffer = useMemo(() => {
    const byOffer = new Map<string, string>(JSON.parse(offerJobs) as [string, string][]);
    return (offerId: string) => byOffer.get(offerId) ?? null;
  }, [offerJobs]);
  const fileCardOwners = useMemo(() => cardOwners(messages, jobOfOffer), [messages, jobOfOffer]);
  // Deck cards kept apart (walk 26 Nov: a second deck in the same chat), drawn under their own answer while not
  // replaced (FileOfferView): a pointer to one is a link, never a second copy. A primitive signature, as above.
  const apartOffers = useFileJobsStore((st) =>
    Object.values(st.offers)
      .flatMap((e) =>
        e.offer?.apart && e.offer.status !== "replaced" && !e.dismissed ? [e.offer.offerId] : []
      )
      .sort()
      .join(",")
  );

  // Floating "Ask Moe" entry point has been retired. Moe is now opened
  // from the canvas palette (block-palette.tsx) or via Ctrl+M, and
  // scoped automatically by per-block floating panels (block-shell.tsx).
  // Capped at 8s: a list or thread that never arrives falls back to the opening line rather than spinning forever.
  const threadLoadPending =
    messages.length === 0 &&
    !isStreaming &&
    !threadLoadTimedOut &&
    !freshWorkspace &&
    !autoRunPending &&
    (currentRunIdFromStore !== null || sessionsListPending);
  useEffect(() => {
    if (!threadLoadPending) return;
    const t = setTimeout(() => setThreadLoadTimedOut(true), 8000);
    return () => clearTimeout(t);
  }, [threadLoadPending]);

  // First-step guides: what this chat shows the person has done hides its guide for this visit (the server reads it
  // from the record next time).
  useEffect(() => {
    if (messages.length) markGuideDone("first-question");
    if (messages.some((m) => filingIsFiled(m.filing))) markGuideDone("simpledoc");
  }, [messages]);

  if (!panelOpen) {
    return null;
  }

  const hasMessages = messages.length > 0;
  const lastUserAt = messages.map((m) => m.role).lastIndexOf("user");
  // A file offer (slides, spreadsheet) stays under its answer until it is started or declined (the server says which)
  // or a newer offer replaces it, never just because the analyst wrote again: Moe points to its Start button, so the
  // button must still be there (launch blocker A-2). Undo emptying the report takes away what an offer is made from.
  let lastOfferAt = -1;
  messages.forEach((m, j) => {
    if (m.fileOfferIds?.length) lastOfferAt = j;
  });
  // Where each offer's card is drawn: an answer that holds it and is not superseded, or a deck card kept apart (a
  // pointer brings it into view).
  const keptApart = new Set(apartOffers.split(","));
  const drawnAt = offerDrawnAt(messages, (id) => keptApart.has(id));
  // The newest answer with words in it (as use-filing's offerNext reads "newest"): a turn still waiting for its first
  // words is not one yet, so the answer above it keeps its next questions until the new answer arrives.
  let newestAnswerAt = -1;
  messages.forEach((m, j) => {
    if (m.role === "assistant" && (m.content.trim() || m.segments?.length)) newestAnswerAt = j;
  });
  const reportEmptied = threadReportEmptied(messages.map((m) => m.filing));
  // The side thread's breadcrumb counts the questions it was branched after, not stored rows.
  const sideThreadQuestion =
    forkLineage?.forkedAtSequence != null
      ? messages.filter(
          (m) =>
            m.role === "user" &&
            m.sequenceNum !== undefined &&
            m.sequenceNum <= forkLineage.forkedAtSequence!
        ).length
      : 0;
  // A side chat says where it starts, in the thread itself: after the last message it copied from the main chat (the
  // breadcrumb at the top scrolls out of view as soon as the chat opens at its newest answer).
  let branchAt = -1;
  if (forkLineage?.forkedAtSequence != null)
    messages.forEach((m, j) => {
      if (m.sequenceNum !== undefined && m.sequenceNum <= forkLineage.forkedAtSequence!)
        branchAt = j;
    });
  const branchMarker = (
    <div
      key="branch-marker"
      data-testid="moe-side-thread-marker"
      className="my-2 flex items-center gap-2 text-[11px] text-ink-light"
    >
      <span className="h-px flex-1 border-t border-dashed border-paper-parchment" aria-hidden />
      <GitBranch size={11} className="flex-shrink-0" aria-hidden />
      <span>
        {SIDE_CHAT_MARKER} ·{" "}
        <button
          type="button"
          onClick={handleBackToMainThread}
          data-testid="moe-side-thread-marker-back"
          className="text-accent-amber-dark hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30 rounded-sm"
        >
          {BACK_TO_MAIN_CHAT}
        </button>
      </span>
      <span className="h-px flex-1 border-t border-dashed border-paper-parchment" aria-hidden />
    </div>
  );

  // Each rewind's strip sits after the last message it kept (before the first message, when it kept none).
  const openRewinds =
    rewinds && rewinds.runId === currentRunIdFromStore ? rewinds.list : ([] as SessionRewind[]);
  const stripsAfter = new Map<number, SessionRewind[]>();
  for (const r of openRewinds) {
    let at = -1;
    messages.forEach((m, j) => {
      if (m.sequenceNum !== undefined && m.sequenceNum <= r.afterSeq) at = j;
    });
    // A question asked since the chat was read means the rolled-back messages can't come back (the server refuses).
    const movedOn = messages.some(
      (m, j) => j > at && m.role === "user" && m.sequenceNum === undefined
    );
    stripsAfter.set(at, [...(stripsAfter.get(at) ?? []), movedOn ? { ...r, canUndo: false } : r]);
  }
  /** What sits after message `at`: its roll-back strips, and where a side chat starts. */
  const rewindStrips = (at: number) => [
    ...(stripsAfter.get(at) ?? []).map((r) => (
      <RewindStrip
        key={r.rewindId}
        rewind={r}
        disabled={isStreaming}
        chatId={currentRunIdFromStore}
        onUndoRewind={(id) => void handleUndoRewind(id)}
      />
    )),
    ...(branchAt >= 0 && at === branchAt ? [branchMarker] : []),
  ];
  /** A message that paints nothing still carries what follows it (it is often the report's state row). */
  const stripOnly = (i: number) =>
    stripsAfter.has(i) || (branchAt >= 0 && i === branchAt) ? (
      <Fragment key={i}>{rewindStrips(i)}</Fragment>
    ) : null;
  return (
    // Dialog container. role=dialog + aria-modal=false + tabIndex=-1
    // + an onKeyDown for Escape is the standard ARIA pattern for a
    // non-blocking floating panel. The lint rule below is a false
    // positive here — dialog IS an interactive role.
    //
    // Sprint 35 Phase A: float chrome retired. The container now
    // fills its parent (MoePanel), which controls the docked
    // width via the `moePanelWidth` store slice + ResizeHandle.
    // Pre-35: position:absolute with w-[380px] + dockStyle from
    // useDockState, z-40, elevated shadow on drag. The new shape
    // is a plain flex column that takes the parent's full height
    // and width — no positioning state, no z-index stacking, no
    // hardcoded width.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="false"
      aria-labelledby="moe-panel-title"
      tabIndex={-1}
      className="flex h-full w-full flex-col bg-paper-white outline-none overflow-hidden"
      onKeyDown={(e) => {
        // Escape that a card, menu or popover already used to close itself is not also the panel's (item 23).
        if (e.key === "Escape" && !e.defaultPrevented && !docked) {
          e.stopPropagation();
          // Pass 14: Esc cancels an in-flight run first; only closes
          // the panel when nothing is running. Two-stage Esc gives
          // the user a consistent "back out" key — first press stops
          // Moe, second press closes.
          if (isStreaming) {
            handleCancel();
          } else {
            toggleMoePanel();
          }
        }
      }}
    >
      {/* No header row here: the Moe panel's one row of chat tabs (moe-chat-tabs.tsx) carries "+" (a new chat),
          History, "Watch on bench" for admins and the close. Docked on the bench, there is none. */}
      <ReplySelectionChip
        containerRef={threadRef}
        disabled={isStreaming}
        onReply={addQuote}
        onPending={setPendingMark}
        onDone={focusComposer}
      />
      <RewindDialog
        open={rewindAsk !== null}
        count={rewindAsk?.count ?? 0}
        kept={rewindAsk?.kept ?? []}
        busy={rewindBusy}
        onConfirm={() => void confirmRewind()}
        onCancel={() => setRewindAsk(null)}
      />

      {/* Phase 7 / Inc 7.1 — the demo-allowance chip/strip was removed
          with the orphaned per-user demo-metering stack (its caller was
          the retired Experts run-executor; chat runs on platform keys
          with no per-user demo budget). */}

      {/* Sprint 35 Phase B — history view branch retired. History
          is now a top-level tab in MoePanel; selecting a session
          there pushes the user back to the Chat tab and MoePrompt
          re-mounts to hydrate from sessions-store. handleSelectSession
          stays defined for any future deep-link entry point but is
          no longer called from this file. */}

      {/* Messages */}
      {/* The thread scrolls up and down only. Anything wider than the panel (a wide table, a long link) scrolls inside its
          own box or wraps; it never makes the whole thread scroll sideways. A citation's sources card floats inside
          this box (data-citation-bounds), so it never covers the input below. */}
      <div
        ref={threadRef}
        onScroll={onThreadScroll}
        data-testid="moe-prompt-thread"
        data-citation-bounds=""
        className="flex-1 overflow-y-auto overflow-x-hidden px-3.5 py-3 min-h-[120px]"
      >
        {/* Sprint 35E — inline navigation-error banner. Surfaces the
            "deleted-run" outcome of the canvas → Moe-message flow
            (the canvas block referenced a moeRun that no longer
            exists). Auto-clears after 4s; rendered above the
            welcome / messages so the analyst sees it regardless of
            which surface is showing. role="alert" so screen readers
            announce it; styled with the warning palette to match
            the toast aesthetic without a global toaster dependency. */}
        {navErrorBanner && (
          <div
            role="alert"
            data-testid="moe-nav-error-banner"
            className="mb-2 px-3 py-2 rounded text-[12px] bg-semantic-warning/10 text-semantic-warning border border-semantic-warning/30"
          >
            {navErrorBanner}
          </div>
        )}
        {/* Migration 0108 — persistent side-thread breadcrumb. The parent is
            canonical, always; a fork says so on every screen. "Back to main
            thread" reopens the parent; "Make this the main thread" swaps
            which run is canonical (a reversible pointer flip). */}
        {forkLineage && (
          <div
            data-testid="moe-side-thread-breadcrumb"
            className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded border border-paper-parchment bg-paper-sand/50 px-3 py-1.5 text-[11px] text-ink-medium"
          >
            <GitBranch size={11} className="flex-shrink-0 text-ink-light" aria-hidden />
            <span>
              {SIDE_CHAT}
              {sideThreadQuestion ? ` from question ${sideThreadQuestion}` : ""}
            </span>
            <span aria-hidden>·</span>
            <button
              type="button"
              onClick={handleBackToMainThread}
              data-testid="moe-side-thread-back"
              className="text-accent-amber-dark hover:underline disabled:opacity-50 disabled:no-underline"
            >
              {BACK_TO_MAIN_CHAT_SHORT}
            </button>
            <span aria-hidden>·</span>
            <button
              type="button"
              onClick={() => void handleMakeMainThread()}
              disabled={isStreaming}
              data-testid="moe-side-thread-promote"
              className="text-ink-light hover:text-ink-dark hover:underline disabled:opacity-50"
            >
              {MAKE_MAIN_CHAT}
            </button>
          </div>
        )}
        {/* Release #73 — an idle new chat: one line in Moe's voice naming the workspace's files, written by code.
            No starter chips; until the person first asks, the first-question guide adds one example (Comms). */}
        {!hasMessages && threadLoadPending ? (
          <p
            className="flex items-center gap-2 px-1 py-2 text-[13px] text-ink-medium"
            role="status"
            data-testid="moe-thread-loading"
          >
            <Loader2 size={13} className="animate-spin" aria-hidden />
            {THREAD_LOADING}
          </p>
        ) : !hasMessages ? (
          <>
            <MoeOpeningLine
              fileNames={workspaceFileNames}
              name={activeAgentName}
              {...(activeAgent ? { icon: <Bot size={10} className="text-accent-amber" /> } : {})}
            />
            <FirstQuestionGuide onTry={fillComposer} />
          </>
        ) : (
          <div className="flex min-w-0 flex-col gap-3">
            {rewindStrips(-1)}
            {messages.map((storedMsg, i) => {
              const streamingTail = isStreaming && i === messages.length - 1;
              const pausedTail = Boolean(pausedTurn) && i === messages.length - 1;
              // A run that ended with no answer text and nothing else to show never paints an empty box: the error
              // line stands in its place (item 2).
              const standIn = endedWithoutAnswer(storedMsg, streamingTail) && !pausedTail;
              const msg: ChatMessage = standIn
                ? { ...storedMsg, isError: true, content: "run_errored" }
                : storedMsg;
              // The preview card is retired from the chat (filing replaced it): an old saved proposal shows nothing.
              if (msg.updateCard?.kind === "proposal") return stripOnly(i);
              // A turn with nothing in it paints only Moe's name above blank space: it is left out.
              if (isEmptyAssistantTurn(msg, streamingTail)) return stripOnly(i);
              // A file's card is drawn once, by the first message that names its job; a later message that is only
              // that job's saved segment draws nothing.
              const duplicateCard = isDuplicateCard(msg, i, fileCardOwners, jobOfOffer);
              if (
                duplicateCard &&
                !msg.content.trim() &&
                !(msg.segments ?? []).some((sg) => sg.type === "cite" || sg.text.trim())
              )
                return stripOnly(i);
              // Every prop is a value that changes only when this row's drawing does (see ChatMessageRow).
              return (
                <Fragment key={i}>
                  <ChatMessageRow
                    storedMsg={storedMsg}
                    i={i}
                    standIn={standIn}
                    streamingTail={streamingTail}
                    pausedTail={pausedTail}
                    isStreaming={isStreaming}
                    isRateLimited={isRateLimited}
                    retryText={
                      i === messages.length - 1 && messages[i - 1]?.role === "user"
                        ? messages[i - 1]!.content
                        : null
                    }
                    copied={copiedAnswerIndex === i}
                    chatId={currentRunIdFromStore}
                    docked={docked}
                    // Roll back takes out at least the next question, so it has something to take while one follows.
                    canRewind={i < lastUserAt}
                    customAgent={activeAgent !== null}
                    agentName={activeAgentName}
                    citationLabels={citationLabels}
                    showReplies={
                      Boolean(msg.answerReplies) &&
                      i > lastUserAt &&
                      !repliesUsed.includes(msg.answerReplies!.messageId) &&
                      // Pressing the card's Make answers them: the chips go once its job starts.
                      !offerStartedIn(msg, jobOfOffer)
                    }
                    olderThanNewest={i < newestAnswerAt}
                    duplicateCard={duplicateCard}
                    cardsShownElsewhere={(msg.offerPointerIds ?? [])
                      .filter((id) => (drawnAt.get(id) ?? i) !== i)
                      .join(",")}
                    offerSuperseded={i < lastOfferAt}
                    reportEmptied={reportEmptied}
                    workflowSuperseded={i < lastUserAt}
                    filingHandlers={filingHandlers}
                    actions={rowActions}
                  />
                  {rewindStrips(i)}
                </Fragment>
              );
            })}

            {/* #33 — interrupted-run resume affordance. */}
            {pausedTurn && (
              <MoePausedResume
                onResume={resumePausedTurn}
                onDismiss={() => setPausedTurn(null)}
                disabled={isStreaming}
                cancelled={pausedTurn.cancelled}
              />
            )}

            {showJumpToLatest && (
              <div className="sticky bottom-3 h-0 flex justify-center">
                <button
                  type="button"
                  onClick={jumpToLatest}
                  data-testid="moe-jump-to-latest"
                  className="-translate-y-full px-3 py-1 rounded-full text-[11px] font-medium bg-accent-amber text-on-accent shadow-md hover:bg-accent-amber-light transition-colors duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30"
                >
                  Jump to latest ↓
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* New-chat lives solely in the ribbon now (single, labeled
          affordance). The former composer-area "New conversation"
          link was removed to avoid two competing new-chat controls. */}

      {/* Sprint 12.5b (Day 2.1): the Moe-embedded sources section was
          retired entirely; S4 UI hygiene (2026-09-20) retired the
          per-response chip strip that replaced it. Sources reach the
          analyst through the inline [N] citation links in the prose
          and the "N sources found" collapsible row under the answer. */}

      {/* Sprint 17.6.3c — rate-limit countdown banner. Sits above
          the input row when a 429 lock is active. Uses the same
          semantic-warning palette as the existing in-flight retry
          notice for visual continuity: this is "your action is
          paused", not "your run errored" (the chat row already
          carries the latter). Tooltip on the chip carries the long
          form copy + the absolute reset time so analysts who need
          to plan ahead can see it without doing math.
       */}
      {isRateLimited && (
        <div
          className="px-3.5 pt-2 pb-1 border-t border-paper-parchment flex items-center gap-2 flex-shrink-0"
          data-testid="moe-rate-limit-banner"
          data-rate-limit-flavor={rateLimitFlavor ?? ""}
        >
          <div
            className="flex items-center gap-1.5 px-2 py-1 rounded text-[11px] font-medium"
            style={{
              background: "var(--color-semantic-warning, #C58A3D)20",
              color: "var(--color-semantic-warning, #C58A3D)",
              border: "1px solid var(--color-semantic-warning, #C58A3D)40",
            }}
            title={
              rateLimitFlavor === "daily-cap"
                ? `You've reached today's limit on Moe. It resets at ${new Date(rateLimitedUntil ?? 0).toLocaleTimeString()}.`
                : `Try again at ${new Date(rateLimitedUntil ?? 0).toLocaleTimeString()}`
            }
          >
            <AlertCircle size={11} />
            <span>
              {rateLimitFlavor === "daily-cap"
                ? `Today's limit reached — resets in ${formatRateLimitCountdown(rateLimitSecondsRemaining)}`
                : `Rate limited — retry in ${formatRateLimitCountdown(rateLimitSecondsRemaining)}`}
            </span>
          </div>
        </div>
      )}

      {/* PR-B3 — direct connector-run parameter strip. Rendered INLINE
          above the composer (not a popup) when the analyst picks a tool
          from the command menu's "Tools" group. On a successful run the
          result is appended as a synthetic assistant message so the
          existing MoeToolCards renders the readable card (Copy + Send to
          canvas). Mounted only while a tool is queued, so its
          useConnectors hook is never called conditionally. */}
      {pendingToolRun && (
        <DirectToolRunStrip
          connector={pendingToolRun}
          onCancel={() => setPendingToolRun(null)}
          onDone={(call) => {
            setMessages((prev) => [...prev, { role: "assistant", content: "", toolCalls: [call] }]);
            setPendingToolRun(null);
          }}
        />
      )}

      {/* Item E — session-cumulative spend (actuals only), in dollars and cents. A quiet running total of what
          THIS chat has cost so far; resets on new chat. Release #73: the only cost line in the chat (no per-answer
          chip under answers, as in the mock-up). */}
      {sessionSpentUsd > 0 && !isStreaming && (
        <div
          data-testid="moe-session-spend"
          className="px-3.5 pt-1 flex items-center justify-end gap-1.5 text-[10px] text-ink-light flex-shrink-0"
        >
          <Coins size={10} className="flex-shrink-0" aria-hidden />
          <span>{thisChatText(sessionSpentUsd)}</span>
        </div>
      )}

      {/* Sprint 36C — staged image-attachment thumbnail strip. Sits
          ABOVE the input row (between the rate-limit banner and the
          textarea) so it's contiguous with the input the analyst is
          composing. Component renders null when empty so the input
          row collapses to its single-row layout. */}
      <MoeAttachmentStrip attachments={attachedImages} onRemove={removeAttachment} />
      <MoeFileChips files={attachedFiles} onRemove={removeFile} />

      {/* Input — Sprint 36 polish wires drag-drop on this wrapper
          (not the textarea) so the analyst can drop anywhere in the
          input area. `dragActive` flips on dragOver and resets on
          drop or leave; while active, an amber ring telegraphs the
          drop target. The drag-drop is a progressive enhancement
          over the keyboard-accessible paperclip button + paste, so
          there's no keyboard equivalent for the drop itself — the
          paperclip button (just inside this wrapper) is the
          accessible-by-keyboard path. The eslint-disable below is
          for the wrapper getting drag handlers without becoming
          interactive in the AT sense. */}
      {/* K6 — Can view has no Moe: the one line in place of the composer (the server refuses a viewer's run too). */}
      {collabViewOnly ? (
        <CanViewComposer />
      ) : (
        /* eslint-disable-next-line jsx-a11y/no-static-element-interactions */
        <div
          data-testid="moe-prompt-input-row"
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`relative px-3.5 py-2.5 border-t border-paper-parchment flex-shrink-0 transition-shadow duration-fast ${
            dragActive ? "ring-2 ring-accent-amber/40 ring-offset-1 ring-offset-paper-cream" : ""
          }`}
        >
          {/* Composer drawer. Model choice is a next-chat setting; connector
            picks open the inline tool-run strip. */}
          {showMentionMenu && (
            <div className="absolute left-3.5 right-3.5 bottom-[calc(100%-2px)] z-20">
              <MoeMentionMenu
                workspaceId={workspaceId ?? ""}
                onPickConnector={(connector) => {
                  setShowMentionMenu(false);
                  setPendingToolRun(connector);
                }}
                answers={answerTitles(messages, isStreaming)}
                onPickPhrase={(phrase) => {
                  setShowMentionMenu(false);
                  const next = insertPhrase(input, mentionCaretRef.current, phrase);
                  setInput(next.text);
                  mentionCaretRef.current = { start: next.caret, end: next.caret };
                  requestAnimationFrame(() => restoreComposerFocus());
                }}
                onPickDocument={(doc) => {
                  setShowMentionMenu(false);
                  // Wave 1 — the document joins the files Moe reads with the next message (a chip); several can be
                  // picked, and all are sent as documentIds.
                  addMentionedFile(doc);
                  restoreComposerFocus();
                }}
                onClose={(reason) => {
                  setShowMentionMenu(false);
                  // Escape hands focus back to the message box. A click elsewhere keeps the focus where the user put it.
                  if (reason === "escape") restoreComposerFocus();
                }}
              />
            </div>
          )}
          {slashToken !== null && slashList.length > 0 && (
            <div className="absolute left-3.5 right-3.5 bottom-[calc(100%-2px)] z-20">
              <SlashSuggestions commands={slashList} active={slashCursor} onPick={pickSlash} />
            </div>
          )}
          {/* Sprint 36C — paperclip attach button. Hidden file input
            remains a separate element so the button can open the
            picker via a ref click. */}
          <input
            ref={fileInputRef}
            type="file"
            accept={`image/png,image/jpeg,image/webp,image/gif,${MOE_FILE_ACCEPT}`}
            multiple
            onChange={handleFileInputChange}
            className="hidden"
            data-testid="moe-attachment-file-input"
            aria-hidden
            tabIndex={-1}
          />
          {/* Sprint 38 — input card.
            Pre-38 the row was [Paperclip] [Chevron] [Textarea] [Send]
            as four siblings — the bordered icon buttons read as
            chunky chrome competing with the textarea. The redesign
            collapses everything into ONE card: the textarea is the
            card; the paperclip + chevron + send sit INSIDE the card
            as small icon-only buttons at the bottom edge.
            The textarea reserves padding-bottom (pb-10) so the cursor
            stays above the icon row; the icon row uses absolute
            positioning + pointer-events-none on the strip so empty
            space between icons still focuses the textarea on click.
            Each button reverses pointer-events to capture its own
            clicks. */}
          {/* Sprint 1B (G-4) — queued follow-ups: cancellable chips that
            auto-send when the current run ends. */}
          {promptQueue.length > 0 && (
            <div
              className="flex flex-wrap gap-1 mb-1.5"
              data-testid="moe-prompt-queue"
              aria-label="Queued prompts"
            >
              {promptQueue.map((q) => (
                <span
                  key={q.id}
                  className="inline-flex items-center gap-1 max-w-full rounded-md bg-paper-sand border border-paper-parchment px-2 py-0.5 text-[11px] text-ink-dark"
                  title={q.text}
                >
                  <span className="truncate max-w-[180px]">{q.text}</span>
                  <button
                    type="button"
                    onClick={() => setPromptQueue((cur) => removeQueuedPrompt(cur, q.id))}
                    aria-label="Remove queued prompt"
                    className="text-ink-light hover:text-semantic-error transition-colors duration-fast cursor-pointer"
                  >
                    <X size={10} />
                  </button>
                </span>
              ))}
            </div>
          )}
          {chatActionNote ? (
            <p
              role="status"
              data-testid="moe-chat-action-note"
              className="mb-1.5 text-[12px] text-ink-medium"
            >
              {chatActionNote}
            </p>
          ) : null}
          {selectionForMoe ? (
            <div className="mb-1.5">
              <SelectedPassageChip
                name={slidePlaceLabel(selectionForMoe.place)}
                text={selectionForMoe.text}
                onRemove={() => setMoeDocSelection(null)}
              />
            </div>
          ) : null}
          {quotes.length > 0 && (
            <div className="mb-1.5">
              <QuoteCards
                quotes={quotes}
                notes={quoteNotes}
                testId="moe-composer-quotes"
                onRemove={(index) => setQuotes((cur) => cur.filter((_, k) => k !== index))}
              />
            </div>
          )}
          <div
            className={`relative bg-paper-cream border rounded-md transition-colors duration-fast ${
              isStreaming || isRateLimited ? "opacity-70" : ""
            } focus-within:border-accent-amber border-paper-parchment`}
          >
            {/* 2026-05-15 — top-edge ResizeHandle. Bottom of the input
              card stays anchored to the icon-strip row; analysts drag
              this top edge UP to grow the textarea, DOWN to shrink it.
              Clamped to [72, 360]. The 3px outer offset on the handle
              straddles the card's border so the hit area is generous
              without making the rest line look heavier. */}
            <ResizeHandle
              getInitialWidth={() => effectivePromptHeight}
              minWidth={MOE_PROMPT_HEIGHT_DEFAULTS.MIN}
              maxWidth={MOE_PROMPT_HEIGHT_DEFAULTS.MAX}
              direction="top"
              onResize={setPromptDragHeight}
              onResizeEnd={(h) => {
                setPromptDragHeight(null);
                setMoePromptHeight(h);
              }}
              aria-label="Resize Moe prompt"
            />
            <textarea
              ref={inputRef}
              // Sprint 38 → 2026-05-15: rows attribute is a fallback only;
              // the inline style.height drives the actual size. `rows={1}`
              // keeps the textarea from over-rendering at SSR before the
              // effective height applies.
              rows={1}
              value={input}
              style={{ height: effectivePromptHeight }}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                // The "/" list is passive: it never takes focus, a "/" always types, and Enter sends as usual
                // (see submitComposer). Arrows move its highlight and Tab picks, only while it is showing.
                if (slashToken === input && slashList.length > 0 && !e.shiftKey && !e.altKey) {
                  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                    e.preventDefault();
                    const step = e.key === "ArrowDown" ? 1 : -1;
                    setSlashCursor((c) => Math.min(Math.max(c + step, 0), slashList.length - 1));
                    return;
                  }
                  if (e.key === "Tab") {
                    e.preventDefault();
                    pickSlash(slashList[Math.min(slashCursor, slashList.length - 1)]!);
                    return;
                  }
                }
                // Inc 8.4 — "@" drawer interceptor: only at message start or
                // after whitespace, so an email address (a@b.com) or "@"
                // mid-token still types literally. Opens the files / answers / tools drawer.
                if (e.key === "@" && !e.ctrlKey && !e.metaKey && !e.altKey) {
                  const target = e.currentTarget;
                  const caret = target.selectionStart ?? 0;
                  const charBefore = caret > 0 ? target.value.charAt(caret - 1) : "";
                  const atMessageStart = caret === 0;
                  const afterWhitespace = caret > 0 && /\s/.test(charBefore);
                  if (atMessageStart || afterWhitespace) {
                    e.preventDefault();
                    mentionCaretRef.current = { start: caret, end: target.selectionEnd ?? caret };
                    setShowMentionMenu(true);
                    return;
                  }
                  // mid-token `@` (e.g. an email): fall through to insert.
                }
                // Sprint 1B (G-2) — send on the analyst's chosen key combo
                // (default ⌘/Ctrl+Enter; plain Enter inserts a newline). The
                // other Enter presses fall through to the textarea's default.
                if (keydownSends(e, sendMode)) {
                  e.preventDefault();
                  submitComposer();
                }
              }}
              onPaste={handlePaste}
              placeholder={
                isRateLimited
                  ? "Paused — see banner above"
                  : isStreaming
                    ? "Queue a follow-up…"
                    : updateTarget
                      ? `Ask about ${updateTarget.title}…`
                      : `Ask ${activeAgentName} anything...`
              }
              data-testid="moe-prompt-input"
              // Sprint 1B (G-4) — the composer stays typeable WHILE a run streams
              // so a follow-up can be queued (it auto-sends on run end). Only a
              // rate-limit pause freezes it now.
              disabled={isRateLimited}
              // 2026-05-15 — static min/max-h retired. Height now lives
              // on the inline style above (driven by the moePromptHeight
              // store slice + top-edge ResizeHandle). overflow-y-auto so
              // a long paste scrolls inside the card rather than blowing
              // past the analyst's chosen height.
              className="block w-full resize-none overflow-y-auto bg-transparent border-0 outline-none focus:outline-none focus:ring-0 text-[13px] text-ink-black placeholder:text-ink-light px-3 pt-2.5 pb-10 leading-snug disabled:cursor-not-allowed"
            />
            {/* Icon strip — absolute bottom edge inside the card.
              pointer-events-none on the strip lets the empty middle
              space pass clicks through to the textarea; each button
              re-enables pointer-events so its own clicks work.
              FIXES-AUDIT-2026-07-10 PR 6 (composer strip overflow) — the
              left cluster grew ~115px when PR F moved the Plan/Deep
              toggles here; at narrow panel widths (~320-400px) it had
              nothing stopping it from overlapping the send controls on
              the right. `min-w-0 overflow-x-auto` lets the left cluster
              scroll horizontally instead of colliding; `flex-shrink-0` on
              the right cluster keeps Send always fully visible and
              clickable.
              FIXES 2026-08-09 (3e) — the strip had NO background, only the
              textarea's `pb-10` between it and the text. At the 72px default
              height that leaves ~22px of content box, and `overflow-y-auto`
              scrolls arbitrary lines of a long paste straight through that
              band, under the (transparent) icons. `bg-paper-cream` — the
              card's own background — makes the strip actually OCCLUDE
              scrolled-under text instead of overlaying it; `pointer-events-
              none` stays on this container so the empty middle still passes
              clicks through to the textarea underneath it. */}
            <div
              className="absolute left-2 right-2 bottom-1.5 flex items-center justify-between gap-1 rounded-md bg-paper-cream pointer-events-none"
              aria-hidden={false}
            >
              <div className="flex items-center gap-1 pointer-events-auto min-w-0 overflow-x-auto">
                <button
                  type="button"
                  onClick={handlePaperclipClick}
                  disabled={
                    isStreaming ||
                    isRateLimited ||
                    (attachedImages.length >= MOE_MAX_ATTACHMENTS &&
                      attachedFiles.length >= MOE_MAX_FILES)
                  }
                  aria-label="Attach files or images"
                  title={
                    attachedImages.length >= MOE_MAX_ATTACHMENTS &&
                    attachedFiles.length >= MOE_MAX_FILES
                      ? `Max ${MOE_MAX_FILES} files and ${MOE_MAX_ATTACHMENTS} images per message`
                      : "Attach files or images for Moe to read (paste also works for images)"
                  }
                  data-testid="moe-attachment-paperclip"
                  className="w-7 h-7 flex items-center justify-center rounded-md text-ink-light hover:text-ink-dark hover:bg-paper-sand disabled:opacity-40 disabled:cursor-not-allowed transition-colors duration-fast cursor-pointer"
                >
                  <Paperclip size={14} />
                </button>
              </div>
              <div className="pointer-events-auto flex items-center gap-1.5 flex-shrink-0">
                <TierSwitch value={tier} onChange={changeTier} disabled={isStreaming} />
                {/* Sprint 1B (G-2) — quiet send-mode indicator, click to toggle
                  between Enter-to-send and ⌘/Ctrl+Enter-to-send (persisted). */}
                <button
                  type="button"
                  onClick={cycleSendMode}
                  aria-label={`Send key: ${sendModeLabel(sendMode)} (click to change)`}
                  title={`${sendModeLabel(sendMode)} — click to change`}
                  data-testid="moe-send-mode"
                  className="text-[10px] text-ink-light hover:text-ink-dark transition-colors duration-fast cursor-pointer whitespace-nowrap"
                >
                  {sendMode === "enter" ? "Enter" : isMacPlatform ? "⌘↵" : "Ctrl↵"}
                </button>
                {isStreaming ? (
                  /* Cancel button — swaps in for Send while streaming.
                   Uses semantic-error tint so it reads as a destructive
                   action; users can also hit Esc. */
                  <button
                    onClick={handleCancel}
                    aria-label="Cancel Moe run"
                    title="Cancel (Esc)"
                    className="w-7 h-7 bg-semantic-error/10 hover:bg-semantic-error/20 border border-semantic-error/30 rounded-md flex items-center justify-center text-semantic-error transition-colors duration-fast cursor-pointer"
                  >
                    <Square size={11} fill="currentColor" />
                  </button>
                ) : (
                  <button
                    onClick={() => submitComposer()}
                    disabled={(!input.trim() && quotes.length === 0) || isRateLimited}
                    aria-label="Send to Moe"
                    title={`Send (${sendModeLabel(sendMode)})`}
                    data-testid="moe-prompt-submit"
                    className="w-7 h-7 bg-accent-amber rounded-md flex items-center justify-center text-on-accent hover:bg-accent-amber-light transition-colors duration-fast disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <Send size={12} />
                  </button>
                )}
              </div>
            </div>
          </div>
          {/* Trust spine (Moe UX audit): the AI-fallibility caption was built
            but mounted nowhere. It belongs at the moment of AI interaction —
            directly under the composer — so the analyst always has the
            "verify important info" reminder in view. */}
          <HonestAIFooter />
          {/* K1 — collaboration: who pays for the next ask (switch on, more than one person). */}
          <PayHint />
        </div>
      )}
    </div>
  );
}

/** The pictures under an answer. The canvas says which are on it (by image id), so "Put picture on canvas" is only
 * offered for one that isn't, and that holds after a reload (the canvas is loaded from the server). */
function MoeChatImages(props: ComponentProps<typeof ChatImages>) {
  const blocks = useCanvasStore((s) => s.blocks);
  const placedIds = useMemo(() => {
    const ids = new Set<string>();
    for (const b of blocks) {
      const id = (b.data as { imageId?: unknown } | undefined)?.imageId;
      if (b.type === "image" && typeof id === "string") ids.add(id);
    }
    return ids;
  }, [blocks]);
  return <ChatImages {...props} placedIds={placedIds} />;
}
