/**
 * The Document Engine's job runner (LEAD-CONTRACT.md §1 "Job runner", DOC-ENGINE.md §3). Replaces lib/deck-jobs.ts
 * and its GCS job JSON.
 *
 *   offer   createOffer: the report's snapshot, the format, an internal estimate (provider estimate + the billing margin,
 *           never shown: it only gates the balance before the start), the balance, the agent's questions, the blocked
 *           reason. Stored as a `file_jobs` row of kind "offer". Runs nothing.
 *   start   startJob: the report is read again (it may have grown since the offer), checked (422 too short or parts
 *           still "To come"), priced again and gated (402) before anything is spent; a second running job of the same
 *           format for the same report is refused (409, a partial unique index). The snapshot is saved through
 *           lib/file-store.ts; the agent runs in the API's background (CPU always allocated) and the browser polls.
 *   run     runFileJob: heartbeat every 15 s (it also reads Stop), Stop and the 1.5× hard stop abort the agent's
 *           AbortSignal (passed into every model call), the spend trace sums every call as it lands. On done the file
 *           is saved. Done, stopped, failed or cut off by a restart, ONE ledger line is written under the one billing
 *           rule (lib/credits/metered-usage.ts chargeMeteredWork): the job's metered spend at the normal margin, never
 *           above its hard budget (chargeableUsd), and the job says what it charged.
 *   stale   failStaleFileJobs on startup, and any read of a running job whose beat is older than a minute: failed
 *           ("the server restarted"), charged what it metered up to its last beat.
 *
 * The route layer (routes/moe/files.ts) owns HTTP and the thread; everything here takes a `FileServices` so the
 * runner is tested without a database or a model.
 */
import { simplesheetsOn } from "../sheets/switch.js";
import { createHash, randomUUID } from "node:crypto";
import { JOB_RECORD_LABELS, STORYLINE_FROM } from "@simplesurface/shared";
import { and, desc, eq, gte, lt, ne, notInArray, sql } from "drizzle-orm";
import type {
  DeckOutlineKept,
  DeckOutlineRow,
  FileCardSave,
  FileFormat,
  FileJob,
  FileOffer,
  FileSignOff,
  OfferQuestion,
  SimpleDeck,
} from "@simplesurface/shared";
import type { Database } from "../db/index.js";
import { fileJobs, type FileJobRow } from "../db/schema.js";
import { withRLS } from "../db/with-rls.js";
import { inLooksOf, type WorkspaceLook } from "../simpleslides/bench/workspace-looks.js";
import { isUniqueViolation } from "../db/pg-error.js";
import { sanitizeForJsonb } from "./sanitize-jsonb.js";
import type { TemplateUse } from "../simpleslides/template-in-chat.js";
import {
  analystTitles,
  cardEdited,
  carriedThesis,
  keepSignedOff,
  keptRows,
  markTyped,
  oneLine,
  READER_CHARS,
  ROW_TITLE_CHARS,
  sameReader,
  type CardKept,
  type OpenThesis,
  type SignedOff,
} from "./card-kept.js";
import { FIRST_LINE, lineKeep, linePlace, type LinePlace } from "./deck-line.js";
import { trackLiveWork } from "./live-work.js";
import { FELL_BACK_NOTE, tierFallback } from "./tier-fallback.js";
import { withMeteringRetry } from "./credits/metering-write-guard.js";
import { briefingOf, takeSnapshot } from "../document-agents/briefing.js";
import { agentFor } from "../document-agents/index.js";
import { asksBrief, lengthAsked } from "../document-agents/brief-pages.js";
import { withSourcePages } from "../document-agents/brief-sources.js";
import {
  balanceTooLow,
  blockedReason,
  buildOffer,
  floorWords,
  offerFormat,
  lowBalance,
  partsToComeText,
  reportNotFound,
} from "../document-agents/offer.js";
import {
  AgentError,
  type AgentDeps,
  type AgentResult,
  type Briefing,
  type DeckChange,
  type DocumentAgent,
  type FileHints,
  type ReportSnapshot,
  type SpendStep,
} from "../document-agents/types.js";
import { lookOf } from "../slide-maker/theme.js";
import { LimitStop } from "../slide-maker/make.js";
import {
  LAB_TEMPLATE_MAX,
  capLabTemplate,
  labRecordKey,
  mergeLabTemplateHints,
} from "../template-reader/lab-template.js";
import { SKILL_MARKDOWN_MAX } from "../template-reader/seed-outline.js";
import {
  rowsMaterial,
  thesisSuggestedNote,
  withRetitled,
  withoutRetitled,
} from "../document-agents/row-material.js";
import { researchAnswers } from "../moe-next/update/material.js";
import { MAKER_STEPS, typicalCostUsd } from "../file-maker/loop.js";
import { makerFormats, needsMissingBox, noBoxText } from "../file-maker/formats.js";
import type { BoxDriver, MakeFileDeps } from "../file-maker/types.js";
import type { GatheredMaterial, MakerRequest } from "../file-maker/material.js";
import { makeChatFile, MakerFailed, makerLimitsOf } from "../file-maker/job.js";
import {
  leftOutLine,
  madeLine,
  outcomeFacts,
  resultLine,
  type FileOutcome,
} from "../file-maker/outcome.js";
import { asTier, DEFAULT_TIER, modelFor, type Tier } from "../moe-next/models.js";
import { storylineName } from "./deck-name.js";
import { makeSimpleSlidesFromChat, simpleslidesSteps } from "../simpleslides/make.js";
import { lookTimeMs } from "../simpleslides/look.js";
import {
  offeredDeckType,
  offeredDeckTypes,
  resolveDeckType,
} from "../simpleslides/bench/catalogue.js";
import { deckTypeLines } from "../simpleslides/words.js";
import { offeredLooks } from "../simpleslides/bench/looks.js";
import { firstLook, offeredLook } from "../simpleslides/look-pick.js";
import { kitPath, type SlideKit } from "../simpleslides/deck.js";
import { sheetPath } from "../simpleslides/fact-sheet.js";
import { picturePath } from "../simpleslides/pictures.js";
import { bytesSha, slidePrints, type EarlyMark } from "../simpleslides/polish.js";
import { deckOf } from "../simpleslides/store.js";
import {
  changeSimpleDeck,
  simpleDeckIn,
  simpleEditQuote,
  slidesWords,
} from "../simpleslides/change.js";
import {
  changeBaseMs,
  changePerSlideMs,
  estimateSimpleSlidesUsd,
  expectPerSlideMs,
  simpleslidesExpectedMs,
  simpleslidesOn,
} from "../simpleslides/switch.js";
import type { OutcomeFacts } from "../moe-next/voice.js";
import { moesAssumptionNote } from "../moe-next/asks.js";
import { callLabel, clipValue, currentCallRecord, recordCalls } from "../moe-next/call-capture.js";
import { openRecord, type RecordStarter } from "../moe-next/scoped-record.js";
import {
  NOOP_TURN_RECORD,
  instanceName,
  redactErrorText,
  type TurnRecord,
} from "../moe-next/trace.js";
import { ORG_BALANCE_NOT_SET_UP, orgRefusalWords } from "./credits/org-billing.js";
import {
  changeSlides,
  chatSlidesQuestions,
  editMaterial,
  chatSlidesQuote,
  clampSlides,
  deckCount,
  editQuote,
  estimateSlidesUsd,
  makeSlidesFromChat,
  maxSlides,
  outlineWithinCeiling,
  slidesLimitNote,
  SLIDE_STEPS,
} from "../document-agents/pptx.js";
import {
  addsOf,
  changesCutNote,
  deckEditOf,
  slidesOf,
  slidesSeen,
  tilesAhead,
  wordsOnlyAhead,
  type DeckEdit,
  type DeckFileFix,
} from "../document-agents/deck-edit.js";
import {
  addMaterial,
  answerUnder,
  cardStored,
  deckMaterial,
  filesNamed,
  namesAnswer,
  nothingNamedFlag,
  readsMaterial,
  referenceLists,
  type AddMaterial,
  type DeckSources,
  type OutlineIn,
  type ReferenceFix,
} from "../document-agents/deck-material.js";
import {
  currentScope,
  defineNumber,
  defineTable,
  defineText,
  fill,
  liveScope,
  withContentScope,
} from "../moe-content/store.js";
import { jobContentOf, type ContentScope, type JobContent } from "../moe-content/scope.js";
import {
  firstPace,
  HISTORY_JOBS,
  markStage,
  paceOf,
  runningLine,
  scalesWithSlides,
  sizeOf,
  stageEstimates,
  timingKind,
  type FinishedTiming,
  type Pace,
  type TimingKind,
} from "./file-job-timing.js";
import { alertFounder, errorKind } from "./founder-alerts.js";

const HEARTBEAT_MS = 15_000;
/**
 * How often a running job re-reads Stop. The heartbeat (setting:jobs.heartbeat_ms, 15s) also reads it, but a deck
 * can finish inside one gap when Stop landed on another instance. This watch is the stop check; the heartbeat
 * still writes the beat the stale sweep uses.
 */
const STOP_WATCH_MS = 1_000;
/** A running job whose beat is older than this was cut off (four beats missed). */
const STALE_MS = 60_000;
/** The store's read of it (setting:jobs.stale_ms): per check, so a publish reaches a running instance. */
/** feat/workflows: the workflow jobs (workflows/jobs.ts) share the file jobs' heartbeat and staleness settings. */
export const staleAfterMs = defineNumber("setting:jobs.stale_ms", STALE_MS);
/** The store's read of it (setting:jobs.heartbeat_ms), once per job. */
export const heartbeatMs = defineNumber("setting:jobs.heartbeat_ms", HEARTBEAT_MS);
/** At most this many files are made at once for one analyst; the next one waits (C3). */
export const MAX_RUNNING_FILES = 2;
/** The store's read of it (setting:jobs.max_running_files), per start. */
const maxRunningFiles = defineNumber("setting:jobs.max_running_files", MAX_RUNNING_FILES);
/** A job stops itself when its provider spend passes this many times its estimate. */
const CAP_FACTOR = 1.5;
/** The store's read of it in hundredths (setting:jobs.cap_factor_pct: 150 = 1.5x), per cap worked out. */
const capFactorPct = defineNumber("setting:jobs.cap_factor_pct", CAP_FACTOR * 100);

/** The hard budget a job gets from its estimate (provider USD): CAP_FACTOR times it. */
const capFromEstimate = (estimateUsd: number): number => (capFactorPct() / 100) * estimateUsd;

const roundUsd6 = (usd: number): number => Math.round(usd * 1e6) / 1e6;

/**
 * The provider-side cap behind a signed cap: the most provider spend that, with the billing margin on top (what
 * settle() charges, rounded to 6 places like the ledger), still comes to no more than the signed cap.
 */
export function providerCapFor(signedCapUsd: number, marginFactor: number): number {
  const m = marginFactor >= 1 ? marginFactor : 1;
  let provider = roundUsd6(signedCapUsd / m);
  while (provider > 0 && roundUsd6(provider * m) > signedCapUsd)
    provider = roundUsd6(provider - 1e-6);
  return provider;
}

/**
 * A job's hard budget in provider USD, for every format: a chat Excel file's is the maker's own cost cap
 * (detail.capUsd, the tier's makerLimits.capUsd); a big deck's is derived from the cap the analyst signed off (detail.signedCapUsd, which
 * is what they are charged at most, margin included: it is divided by `marginFactor`, the billing margin settle()
 * applies); every other file's is CAP_FACTOR times its estimate, where the runner stops it.
 */
export const jobCapUsd = (
  job: Pick<FileJobRecord, "estimateUsd" | "detail">,
  marginFactor = 1
): number =>
  job.detail.capUsd ??
  (job.detail.signedCapUsd !== undefined
    ? providerCapFor(job.detail.signedCapUsd, marginFactor)
    : job.detail.shownCapUsd !== undefined
      ? // A new deck under the sign-off line is held to the cap its card showed too (capShownFor), never above it.
        Math.min(
          capFromEstimate(job.estimateUsd),
          providerCapFor(job.detail.shownCapUsd, marginFactor)
        )
      : capFromEstimate(job.estimateUsd));

/**
 * The billing margin as a factor on provider cost (1.2 = 20%), from the services' own pricing so it is the one
 * settle() applies. Never below 1.
 */
export async function marginFactorOf(svc: Pick<FileServices, "price">): Promise<number> {
  const { quoteUsd } = await svc.price(1);
  return Number.isFinite(quoteUsd) && quoteUsd >= 1 ? quoteUsd : 1;
}

/**
 * A runaway guard for a signed deck: its charge stops at the signed cap, so spend past that cap is ours, and a job
 * that has spent this many times the provider-side cap is stopped (charged the signed cap, never more).
 */
const SIGNED_RUNAWAY_FACTOR = 2;
/** The store's read of it in hundredths (setting:jobs.signed_runaway_pct), once per job. */
const signedRunawayPct = defineNumber(
  "setting:jobs.signed_runaway_pct",
  SIGNED_RUNAWAY_FACTOR * 100
);

/** A slide job past its cost limit stops making calls (soft); one this many times past it is aborted. */
const SOFT_RUNAWAY_FACTOR = 2;
/** The store's read of it in hundredths (setting:jobs.soft_runaway_pct), once per job. */
const softRunawayPct = defineNumber("setting:jobs.soft_runaway_pct", SOFT_RUNAWAY_FACTOR * 100);

/** A deck of this many slides or more needs the analyst's sign-off on a spend cap before it runs (CEO, 16 Oct). */
export const SIGN_OFF_SLIDES = 40;
/** The store's read of it (setting:jobs.sign_off_slides), per sign-off worked out. */
const signOffSlides = defineNumber("setting:jobs.sign_off_slides", SIGN_OFF_SLIDES);

/** Why an offer or a start is refused, in the analyst's words (copy:jobs.REFUSALS), read per refusal. */
const REFUSALS = {
  /** createOffer: a format no agent makes. */
  offer_unavailable: "Those files can't be made here yet.",
  /** createOffer: no report, and no file from the chat on this server. */
  no_report: "There's no simpledoc in this chat yet.",
  offer_gone: "That offer can't be found.",
  offer_closed: "This file option is no longer available. Ask Moe again to make it.",
  too_many_files: "One of your files is still being made. Start this one when it has finished.",
  /** startJob: a format no agent makes. */
  start_unavailable: "That kind of file can't be made here yet.",
  /** startJob: every row of a deck's outline was removed on the card. */
  outline_empty: "Keep at least one slide on the outline.",
  /** startJob: a kept row of a deck's outline has nothing to draw on (the card holds Make slides; this is the server's say). */
  outline_flagged:
    "Slide {{n}} has nothing to draw on yet. Remove it from the outline, or ask Moe to write it.",
  /** startJob: a new slide on a change card has nothing to draw on (the card holds its button; this is the server's say). */
  change_flagged:
    "The new slide after {{n}} has nothing to draw on yet. Ask Moe to write what it shows first.",
  /**
   * startJob: a change on a change card that waits (what it names has nothing usable behind it, or its tiles would have
   * too few figures: the card holds its button; this is the server's say). `why` is the card's own line.
   */
  slide_flagged: "Slide {{n}} can't change yet. {{why}}",
  /** createOffer: slides asked for without an outline (the card's "another format", or an old link). */
  outline_needed: "Ask Moe for the slides: he agrees the outline with you first.",
  /**
   * saveCard and startJob: the card was changed since this screen read it (another tab, or someone else in the chat).
   * The card is read again and shows the latest; the change that was refused is not kept.
   */
  card_changed:
    "This card was changed somewhere else, so it now shows the latest version. Your last change wasn't saved: make it again if you still want it.",
  /** saveCard: the card was started, replaced by a newer one, or put away. */
  card_closed: "This card can't be changed any more.",
  /** saveCard (3.5.16): a colleague's change to a long deck's storyline, which only the analyst and Moe edit. */
  storyline_theirs:
    "Only the analyst who asked for this deck can change its storyline. You can see it as it stands, or ask them for a change.",
};
const refusals = defineTable("copy:jobs.REFUSALS", REFUSALS);
/** A deck of SIGN_OFF_SLIDES or more, started without the analyst's OK on its cap (copy:jobs.SIGN_OFF). */
const signOffLine = defineText(
  "copy:jobs.SIGN_OFF",
  "A deck this size needs your OK on its spend limit first."
);

/**
 * The sign-off for a deck of `slides` slides: null under SIGN_OFF_SLIDES (Start asks for no OK on a smaller deck; its
 * card still shows the cap, capShownFor), else the cap the analyst must accept before it runs.
 */
export function signOffFor(
  slides: number,
  marginFactor = 1,
  tier: Tier = DEFAULT_TIER
): FileSignOff | null {
  const n = Number.isFinite(slides) ? clampSlides(slides) : 0;
  if (n < signOffSlides()) return null;
  // 3.5.16: marked, so the card asks for the sign-off itself (Make waits for it) rather than reading Make as the OK.
  return { ...capShownFor(n, marginFactor, tier), required: true };
}

/**
 * The most a deck of `slides` slides (its rows and the cover) can be charged, as its card says before Make ("Up to $X
 * for N slides"), and the estimate it was set from, both with the billing margin included (`marginFactor`, 1.2 = 20%).
 * The cap is the job's own rule on the job's own estimate (capFromEstimate on chatSlidesQuote's, for the same count and
 * tier), rounded up to the nearest $0.50, so what the job is charged (chargeableUsd: its spend, never above that rule,
 * plus the margin) is never above it. A deck of SIGN_OFF_SLIDES or more is held to it as signed (signOffGate).
 */
export function capShownFor(
  slides: number,
  marginFactor = 1,
  tier: Tier = DEFAULT_TIER
): FileSignOff {
  const n = Number.isFinite(slides) ? clampSlides(slides) : 0;
  // simpleslides (switch on): its own estimate, as the offer's quote and cap read it, so a 40-slide deck's signed cap
  // is set from what it will cost (review of #1137).
  const estimate = simpleslidesOn() ? estimateSimpleSlidesUsd : estimateSlidesUsd;
  const estimateUsd = estimate(n, tier) * (marginFactor >= 1 ? marginFactor : 1);
  return {
    // The 1e-9 keeps a float sum that lands a hair over a half dollar from rounding up a whole step.
    capUsd: Math.ceil(capFromEstimate(estimateUsd) * 2 - 1e-9) / 2,
    estimateUsd: Math.round(estimateUsd * 100) / 100,
    slides: n,
  };
}

/**
 * The cap a new deck's card shows for `slides` slides (its outline's rows plus the cover): every deck, whatever its
 * size (live 23 Nov: a 25-slide deck started with no price said), at the billing margin the job is charged at.
 */
async function signOffOfCount(
  svc: Pick<FileServices, "price">,
  slides: number,
  tier: Tier
): Promise<FileSignOff | null> {
  if (!(slides >= 1)) return null;
  const margin = await marginFactorOf(svc);
  return signOffFor(slides, margin, tier) ?? capShownFor(slides, margin, tier);
}

/**
 * What a made file is charged for, in provider USD (Joshua, 15 Oct: files cost what they really cost, capped): the
 * job's metered spend, never above its hard budget. settle() adds the normal margin through metered_usage_events, the
 * same rule a chat turn is charged by. The offer's estimate is never charged.
 */
export const chargeableUsd = (spentUsd: number, capUsd: number): number =>
  Math.max(0, Math.min(spentUsd, capUsd));

/* ───────────────────────── records ───────────────────────── */

export type OfferDetail = {
  documentTitle: string;
  /**
   * Slides (not a change to slides made earlier): the deck's title the card shows in its title field (FileOffer.title).
   * Moe's `title`, else the simpledoc's name, else the first answer's heading.
   */
  title?: string;
  /**
   * A new deck: the look Moe gave it (make_file `look`, else classic), carried to the job and the plan. Absent on other
   * offers. A simpleslides card shows the look lookShown chooses (the analyst's, Moe's, the workspace's, the deck
   * type's, classic).
   */
  look?: string;
  /**
   * Looks (S4), a new deck: the workspace's default look when the card was offered (workspaces.default_look), read
   * once then so the card and its Start agree. Absent: the workspace had none.
   */
  defaultLook?: string;
  units: string;
  questions: OfferQuestion[];
  /** One plain line when the material is thinner than the ask (see FileOffer.note). */
  note?: string;
  /** A new deck asked past the ceiling: the line and the count it holds for (see FileOffer.limit). */
  limit?: NonNullable<FileOffer["limit"]>;
  partsWithMaterial: number;
  partsTotal: number;
  alternatives: FileFormat[];
  blocked: FileOffer["blocked"];
  balanceUsd: number | null;
  /** The newest job started from this offer. */
  jobId: string | null;
  /** A replaced offer: the newer, different card that replaced it in the same chat (C4b placeOffer). */
  replacedBy?: string;
  /**
   * A deck card in a chat where a deck was asked apart from another (walk 26 Nov, lib/deck-line.ts): its line, the id
   * of the line's first card. Cards of one line replace each other; a card of another line is never replaced by them.
   * Absent: the chat's one line (every card as before).
   */
  deckLine?: string;
  /** A file made from the chat: what Moe passed on from the analyst (make_file). Absent on report files. */
  request?: MakerRequest | null;
  /** What the analyst said about the file in the chat (make_file's slides, reader, edit). */
  hints?: FileHints;
  /** Slides made from the chat (the answers, their sources read in full, the uploads), not from the report. */
  fromChat?: boolean;
  /** A deck of SIGN_OFF_SLIDES or more at the count picked: the cap to sign off before it starts. */
  signOff?: FileSignOff;
  /**
   * A new deck (decks S2): its outline as the card shows it, each row with what it draws on and, when nothing usable
   * is behind it, its flag (deck-material.ts). The count is the rows plus the cover.
   */
  outline?: DeckOutlineRow[];
  /**
   * A new deck, or a change card with new slides (C3b): the simpledoc its rows name parts of (the chat's, or the one open
   * beside it); null when none.
   */
  deckDocumentId?: string | null;
  /**
   * A deck or a change card whose rows name the answer its turn was still writing (by its number-to-be): at Start that
   * number must be the answer the card sits under, else it names nothing (deck-material.ts answerGone).
   */
  answerToCome?: number;
  /**
   * A new deck: the analyst's edits to its card (rows kept, their order and titles, the deck's title, the one
   * sentence), saved as they are made (saveCard), beside Moe's rows in `outline`. Absent until the first edit.
   */
  kept?: CardKept;
  /**
   * A change card (walk 5 Nov): the file its before-Start lines were last read from (a fingerprint of its bytes) and the
   * words-only lines read there. Start reads them again after the open editor's save; a line the card never showed
   * refuses that Start once, with the line (offerShown, startDeckEditJob).
   */
  cardRead?: { at: string; lines: string[] };
};

export type JobDetail = {
  title: string;
  steps: string[];
  answers: Record<string, string>;
  onlyPartsWithMaterial: boolean;
  units: string | null;
  flags: string[];
  fileName: string | null;
  summary: string | null;
  endedNote: string | null;
  /**
   * Set when a stale check (on read, or the boot sweep) failed the job because its beat stopped: that check gave back
   * its check-out. The run itself, should it wake later on a paused instance, then gives back nothing: the same analyst
   * may hold the file again for a later run.
   */
  cutOff?: boolean;
  /** The file was made but its cost could not be recorded (settlement failed twice): never "nothing charged". */
  settlementFailed?: boolean;
  /** What the analyst would have been charged (cost plus the margin) when the charge could not be written. */
  owedUsd?: number;
  /**
   * What the job cost at our prices (cost plus the margin), written once when it ends, however it ends: what was
   * charged on a metered account, what it would have cost on an unmetered one (`charged` false). Absent on older jobs.
   */
  costUsd?: number;
  /** False on an unmetered account (the card says "· not charged"); absent when nothing was settled. */
  charged?: boolean;
  /** Provider spend per progress step (the runner's own trace, kept on failure too). */
  spendBySteps: number[];
  /** The agent's detailed trace, on done. */
  trace: SpendStep[];
  /** How far the current step has got, while running; null when the step has no count. */
  progress?: FileJob["progress"] | null;
  /** F1 timer: when each step started (ISO), by step index (lib/file-job-timing.ts). */
  stages?: string[];
  /** F1 timer: each step's median time per slide (ms) in recent jobs of its kind, set when it starts; absent: too few. */
  stageEstimates?: number[];
  /** deck-progress: when the job last moved on (a step, a count, a word of what it is doing, the save), ISO. */
  movedAt?: string;
  /** deck-progress: the maker is done and the runner is storing the file (the running line says "Saving"). */
  saving?: boolean;
  /** deck-progress: a new simpleslides deck's slides as the card agreed them (deckCount), for "Planning 24 slides". */
  deckSlides?: number;
  /** An Excel file made from the chat: its one cost cap (provider USD), the same number the maker stops at. */
  capUsd?: number;
  /** What the step with no count is doing now (AgentDeps.onDoing), for the running line; null or absent: nothing said. */
  doing?: string | null;
  /** A deck of SIGN_OFF_SLIDES or more: the cap (provider USD) the analyst signed off, which is the job's hard budget. */
  signedCapUsd?: number;
  /**
   * A new deck under SIGN_OFF_SLIDES: the cap its card showed before Make (capShownFor, margin included, USD), which
   * pressing Make accepted. What it is charged never passes it (jobCapUsd).
   */
  shownCapUsd?: number;
  /** An Excel file made from the chat: what the maker did (outcome, untraced figures, problems left, spend, rounds). */
  result?: FileOutcome | null;
  /** What the file's checks found, written by code (AgentResult.resultLine). */
  resultLine?: string | null;
  /** A made deck: what it changed in a title the analyst signed off (AgentResult.titlesLine), shown on the card. */
  titlesLine?: string | null;
  /** The checks' record (slides: count asked and made, untraced figures, problems left, step timings). */
  outcome?: Record<string, unknown> | null;
  /** Slides: where the preview's laid-out pages are stored, once the plan is checked. */
  previewPath?: string | null;
  /** simpleslides: where the deck's pages so far are stored (each time one is finished). */
  pagesPath?: string | null;
  /**
   * simpleslides, setting:slides.early_open (deck latency PR 2): the deck saved as written, before its finishing step,
   * so it opens while the job polishes it: its document, the version and bytes saved, and each slide's print
   * (simpleslides/polish.ts). The finished slides are laid over it only where a slide's print is unchanged.
   */
  early?: EarlyMark;
  /**
   * Lab template-reader only: compact PlannedSlide[] after planOutline (pre-fill), for grade vs SlotMapping.
   * Written mid-job; prefer over the final slides.plan record.
   */
  labPlanned?: {
    skeleton: string;
    blocks: string[];
    headline: string;
    message?: string;
    followed?: boolean;
    why?: string;
    /** Library records: the template slide picked (`t<n>` or "none"). */
    tpl?: string;
  }[];
  /**
   * Lab: layout verify after fill (match / departure±reason / thin). Never overrides the plan.
   */
  labVerify?: {
    forced?: boolean;
    rows: {
      slide: number;
      matched: boolean;
      departed: boolean;
      reasonGiven: boolean;
      thin: boolean;
      thinNote?: string;
      planned: { skeleton: string; blocks: string[]; followed?: boolean; why?: string };
      expected: { skeleton?: string; blocks?: string[] };
      /** Library records: the pick, the drawn slide's layout, and met / partly / not / none. */
      tpl?: string;
      drawn?: { skeleton: string; blocks: string[] };
      grade?: string;
    }[];
  };
  /**
   * Why a failed job ended, in the chat voice's words (moe-next/voice.ts outcome): shown instead of the ended note.
   * Absent when the voice had none: code's own line stands. (A done job's line was voiced until 22 Oct; older rows keep it.)
   */
  voiceLine?: string | null;
  /**
   * A failure the same material would repeat (file-maker/job.ts MakerFailed.repeats): the card offers no Try again and
   * shows the ended note, code's own line that says what would help, not the voice's.
   */
  repeats?: boolean;
  /**
   * The content the job was started under (moe-content/scope.ts jobContentOf): the published version, and the admin
   * whose drafts a bench draft job runs on. A run restores it (runFileJob), on any instance. Absent on older jobs: live.
   */
  content?: JobContent;
  /**
   * The Moe bench's slide thumbnails of the job's file (evals/bench/thumbnails.ts): the cache folder beside the file and
   * when it was drawn. The retention sweep removes the folder with the chat and after 90 days.
   */
  benchThumbs?: { dir: string; at: string };
  /**
   * A change to slides made earlier (decks S4), while it runs: the file Moe holds checked out and the slides it is
   * changing. The editor opens that file view-only with "Moe is changing slides 2 and 7", and no save lands meanwhile.
   */
  editing?: {
    fileId: string;
    slides: number[];
    title: boolean;
    adds?: number;
    /** Moe took the check-out for the job (it was not the analyst's already): the stale check gives it back. */
    held?: boolean;
  };
  /** A change to slides, once made: the card's line (code's, from what was done) and the version kept before it. */
  edited?: {
    fileId: string;
    line: string;
    earlier: number | null;
    /** 3.5.12: the version this change saved (a simpleslides deck): Undo restores `earlier`, Redo this one. */
    now?: number;
    /** Every change was declined: the file is as it was (no new version), and `line` says why. */
    unchanged?: true;
    /** …because the change reached its cost or time limit: the card offers Try again. */
    retry?: true;
  };
};

type Base = {
  id: string;
  /** The tier the chat ran on when the offer was made; the job runs on it (moe-next/models.ts TIERS). */
  tier: Tier;
  workspaceId: string;
  userId: string;
  threadId: string;
  /** The report the file is made from; null for a file made from the chat. */
  documentId: string | null;
  format: FileFormat;
  estimateUsd: number;
  quoteUsd: number;
  createdAt: Date;
  updatedAt: Date;
};

export type FileOfferRecord = Base & {
  kind: "offer";
  status: FileOffer["status"];
  detail: OfferDetail;
};

export type FileJobRecord = Base & {
  kind: "job";
  offerId: string;
  status: FileJob["status"];
  stepIndex: number;
  spentUsd: number;
  chargedUsd: number;
  resultDocumentId: string | null;
  snapshotPath: string | null;
  snapshotAt: Date;
  stopRequested: boolean;
  heartbeatAt: Date | null;
  finishedAt: Date | null;
  detail: JobDetail;
};

/** A new row names its tier, or is casual (what every row was before tiers). */
type Tiered<T extends { tier: Tier }> = Omit<T, "createdAt" | "updatedAt" | "tier"> & {
  tier?: Tier;
};
export type NewOffer = Tiered<FileOfferRecord>;
export type NewJob = Tiered<FileJobRecord>;
export type JobPatch = Partial<
  Pick<
    FileJobRecord,
    | "status"
    | "stepIndex"
    | "spentUsd"
    | "chargedUsd"
    | "resultDocumentId"
    | "finishedAt"
    | "snapshotPath"
  >
> & { detail?: Partial<JobDetail> };

/** Where offers and jobs live. `dbFileJobStore` in production; tests use an in-memory one. */
export interface FileJobStore {
  insertOffer(offer: NewOffer): Promise<FileOfferRecord>;
  getOffer(id: string): Promise<FileOfferRecord | null>;
  updateOffer(
    id: string,
    patch: { status?: FileOffer["status"]; detail?: Partial<OfferDetail> }
  ): Promise<void>;
  /**
   * One offer read and changed with nothing else changing it in between (a row lock on Postgres): `edit` sees the offer
   * as stored and returns the detail to merge in, or null to leave it as it is. The offer after it; null when the caller
   * can't see it (RLS) or there is none. The card's save (saveCard) is its one user: its version check needs it.
   */
  editOffer(
    id: string,
    edit: (offer: FileOfferRecord) => Partial<OfferDetail> | null
  ): Promise<FileOfferRecord | null>;
  /** The chat's open offers of one format, newest first (C4b placeOffer). */
  openOffers(threadId: string, format: FileFormat): Promise<FileOfferRecord[]>;
  /**
   * Every open offer of the chat, of the same format, made before offer `byId` becomes `replaced`, with
   * `detail.replacedBy` (C4b). An open card of another format (a workbook beside a deck) is left as it is, and so is
   * every offer in `keep` (a deck asked apart, lib/deck-line.ts).
   */
  replaceOpenOffers(
    threadId: string,
    byId: string,
    format: FileFormat,
    keep?: readonly string[]
  ): Promise<void>;
  /** "running" when a job of this format is already running for this report. */
  insertJob(job: NewJob): Promise<FileJobRecord | "running">;
  getJob(id: string): Promise<FileJobRecord | null>;
  /**
   * The chat's newest file job of one format, whatever its status; null when it has none. "Try again" under a
   * spreadsheet reads it (againHints). Optional: a store without it gives Try again no job to copy.
   */
  latestJob?(threadId: string, format: FileFormat): Promise<FileJobRecord | null>;
  /** True when a row changed; with `ifRunning`, only a running job changes. */
  updateJob(id: string, patch: JobPatch, ifRunning: boolean): Promise<boolean>;
  /** The heartbeat (also saves the spend so far); null when the job is no longer running. */
  beat(id: string, spentUsd: number): Promise<{ stopRequested: boolean } | null>;
  /** True when the job was running and now has Stop requested. */
  requestStop(id: string): Promise<boolean>;
  isRunning(documentId: string, format: FileFormat): Promise<boolean>;
  /**
   * F1 timer: the newest jobs of a kind that finished made and kept their step times, newest first, at most `limit`
   * (the caller's workspaces only, by the table's row security). `workspaceId`: that workspace's jobs alone (a deck's
   * pace, kept per workspace: review-1415 m2).
   */
  recentDone(kind: TimingKind, limit: number, workspaceId?: string): Promise<FinishedTiming[]>;
  /** Jobs this analyst has running now (a beat within the last minute): at most MAX_RUNNING_FILES are made at once. */
  countRunning(userId: string): Promise<number>;
}

/* ───────────────────────── the shapes the web reads ───────────────────────── */

/**
 * The offer's questions as the card shows them. A deck's count is its outline's rows, never a question: an offer
 * stored before the outline (its "How many slides") shows no count to pick (its Start is refused: Moe offers again).
 */
function questionsShown(o: FileOfferRecord): OfferQuestion[] {
  if (o.format !== "pptx") return o.detail.questions;
  const shown = o.detail.questions.filter((q) => q.id !== "slides");
  // 3.5.5: a new deck's reader as changed on the card stands for the offer's own (one option: the card's reader line).
  const reader = o.detail.outline && !o.detail.hints?.edit ? o.detail.kept?.reader : undefined;
  if (!reader) return shown;
  const q: OfferQuestion = {
    id: "reader",
    label: shown.find((x) => x.id === "reader")?.label ?? "Who reads it",
    options: [reader],
    picked: reader,
  };
  return shown.some((x) => x.id === "reader")
    ? shown.map((x) => (x.id === "reader" ? q : x))
    : [...shown, q];
}

export function toFileOffer(o: FileOfferRecord): FileOffer {
  return {
    offerId: o.id,
    threadId: o.threadId,
    format: o.format,
    documentId: o.documentId,
    documentTitle: o.detail.documentTitle,
    units: o.detail.units,
    balanceUsd: o.detail.balanceUsd,
    questions: questionsShown(o),
    ...(o.detail.note ? { note: o.detail.note } : {}),
    ...(o.detail.limit ? { limit: o.detail.limit } : {}),
    partsWithMaterial: o.detail.partsWithMaterial,
    partsTotal: o.detail.partsTotal,
    alternatives: o.detail.alternatives,
    blocked: o.detail.blocked,
    status: o.status,
    jobId: o.detail.jobId,
    // A deck card of a chat where a deck was asked apart: drawn under its answer while open, whatever came after.
    ...(o.detail.deckLine ? { apart: true as const } : {}),
    ...(o.detail.signOff ? { signOff: o.detail.signOff } : {}),
    ...(o.detail.kept?.title || o.detail.title
      ? { title: o.detail.kept?.title ?? o.detail.title }
      : {}),
    ...(o.detail.look ? { look: o.detail.look } : {}),
    // Looks (S4): a new simpleslides deck's look as the card shows it, the looks its picker offers, Moe's suggestion.
    ...(o.detail.outline && !o.detail.hints?.edit ? lookOfOffer(o) : {}),
    // The outline as the analyst left it (Moe's rows, kept, ordered and retitled on the card), never more rows than a
    // set holds, the cover added (setting:slides.max_slides); its saved version with it.
    ...(o.detail.outline
      ? {
          outline: keptOutline(o.detail.outline, o.detail.kept?.outline),
          cardVersion: o.detail.kept?.v ?? 0,
        }
      : {}),
    // 3.5.16: a new HTML deck's ceiling, so the card's count says the split of the rows it keeps (deckSplit); and
    // whether its analyst asked for sections (CTO 5 Dec: openers and a summary at any length).
    ...(o.detail.outline && !o.detail.hints?.edit && simpleslidesOn()
      ? {
          deckMax: maxSlides(),
          ...(o.detail.hints?.sectionsAsked ? { sectionsAsked: true as const } : {}),
        }
      : {}),
    // A new deck's one answer (as the analyst left it, else Moe's), and whether it is the first outline awaiting
    // sign-off, as Moe gave it (S6).
    ...(o.detail.outline && (o.detail.kept?.thesis || o.detail.hints?.thesis)
      ? { thesis: o.detail.kept?.thesis ?? o.detail.hints!.thesis! }
      : {}),
    ...(o.detail.outline && o.detail.hints?.firstOutline ? { firstOutline: true as const } : {}),
    ...(o.detail.outline && !o.detail.hints?.edit ? deckTypeOfOffer(o) : {}),
    ...editOfOffer(o),
  };
}

/**
 * An open deck card as it reads now (the card is read again each time it is shown; nothing is stored, no model call):
 *   - a change: each asked slide whose words alone can change says so before Start (deck-edit.ts wordsOnlyAhead), and
 *     one drawn as figure tiles with too few figures in reach says so and waits (tilesAhead), its flag kept beside;
 *   - an outline made while its answer was still being written (C3b): each row names that answer by its heading once
 *     it has landed, through the same read Start makes (outlineRows, cardAt).
 * A read that fails shows the card as stored.
 */
export async function offerShown(svc: FileServices, offer: FileOfferRecord): Promise<FileOffer> {
  const shown = toFileOffer(offer);
  if (offer.status !== "open" || offer.format !== "pptx") return shown;
  /** A change to a simpleslides deck (its card says how long it takes, as a new deck's does). */
  let simpleChange = false;
  try {
    const edit = shown.edit;
    // One read of the file for every line below (deckReads keeps it).
    const reads = svc.readDocument ? deckReads(svc, offer.workspaceId) : null;
    // A simpleslides deck: no words-only or tiles line (every page is Moe's to write again), only each slide named.
    const simple = edit && reads ? simpleDeckIn(await reads.readDocument!(edit.fileId)) : null;
    simpleChange = !!(edit && simple);
    if (edit && simple) {
      const seen = slidesSeen(edit, slidesWords(simple), simple.title);
      if (seen.size)
        shown.edit = {
          ...edit,
          changes: edit.changes.map((c, i) =>
            seen.has(i) ? { ...c, seen: seen.get(i)!.slice(0, 300) } : c
          ),
        };
    } else if (edit && reads) {
      const ahead = await wordsOnlyAhead(edit, reads);
      // The tiles line judges with what the changes name: a read of it that fails judges nothing.
      const material = await shownMaterial(svc, offer, edit).then(
        (m) => ({ m }),
        () => null
      );
      const tiles = material
        ? await tilesAhead(edit, reads, material.m)
        : new Map<number, string>();
      // What the card's lines were read from: Start reads them again after the editor's save (walk 5 Nov).
      const bytes = await reads.readDocument!(edit.fileId);
      // A write this reader may not make (a viewer's card) never hides the card's lines: it is only not kept.
      if (bytes)
        await keepCardRead(svc, offer, fingerprint(bytes), [...ahead.values()]).catch((err) =>
          svc.log.warn({ err, offerId: offer.id }, "file offer: the card's read was not kept")
        );
      // Each change's slide as the newest saved file shows it: the analyst sees which slide it is before Start.
      const seen = bytes
        ? slidesSeen(edit, bytes, offer.detail.documentTitle)
        : new Map<number, string>();
      if (ahead.size || tiles.size || seen.size)
        shown.edit = {
          ...edit,
          changes: edit.changes.map((c, i) => {
            const flag = [c.flag, tiles.get(i), ahead.get(i)].filter(Boolean).join(" ");
            return {
              ...c,
              ...(flag ? { flag: flag.slice(0, 600) } : {}),
              ...(c.waits || tiles.has(i) ? { waits: true as const } : {}),
              ...(seen.has(i) ? { seen: seen.get(i)!.slice(0, 300) } : {}),
            };
          }),
        };
    }
    const rows = shown.outline;
    // A card the analyst retitled is read again too: each row's note speaks to the title they will sign off (sprint B,
    // 10 Nov: a title figure its material doesn't give, or a title too long for a slide, is said before Make).
    if (rows && (offer.detail.answerToCome || offer.detail.kept) && svc.deckSources) {
      const { rows: now } = await outlineRows(
        svc,
        {
          threadId: offer.threadId,
          documentId: offer.detail.deckDocumentId ?? null,
          offeredAt: offer.createdAt,
          title: offer.detail.title ?? offer.detail.documentTitle,
        },
        rows.map((r) => ({ title: r.title, from: r.from })),
        cardAt(offer, "shown")
      );
      shown.outline = rows.map((r, i) => {
        const read = now[i];
        const flag = r.flag ?? read?.flag;
        // The note read now is for the title as it stands; one stored for Moe's own title does not carry over.
        const { note: stored, ...row } = r;
        // A title research suggests in place of the signed-off one stays first (23 Nov; keptOutline drops it once
        // the analyst retitles the row).
        const note = read ? withRetitled(read.note, row.retitled) : stored;
        return {
          ...row,
          fromLabel: read?.fromLabel ?? r.fromLabel,
          ...(flag ? { flag } : {}),
          ...(read?.material ? { material: read.material } : {}),
          ...(note ? { note } : {}),
        };
      });
    }
  } catch (err) {
    svc.log.warn({ err, offerId: offer.id }, "file offer: read again for the card failed");
  }
  // A new deck's cap for the rows the card keeps now (a row removed lowers it): what Make holds the build to.
  if (shown.outline && !shown.edit) {
    const cap = await signOffOfCount(
      svc,
      deckCount(shown.outline, !!shown.sectionsAsked),
      offer.tier
    ).catch((err) => {
      svc.log.warn({ err, offerId: offer.id }, "file offer: the card's cap was not worked out");
      return null;
    });
    if (cap) shown.signOff = cap;
  }
  // deck-progress: about how long it takes, said before Start (a simpleslides deck, new or changed).
  const newDeck = !!shown.outline && !shown.edit && simpleslidesOn();
  if (newDeck || simpleChange) {
    // Never slows the offer (review-1415 m3): a read that takes longer than PACE_WAIT_MS shows the card without the line.
    let waited: ReturnType<typeof setTimeout> | undefined;
    const pace = await Promise.race([
      deckPace(svc, offer.workspaceId, simpleChange).catch((err) => {
        svc.log.warn({ err, offerId: offer.id }, "file offer: the card's time was not worked out");
        return null;
      }),
      new Promise<null>((resolve) => {
        waited = setTimeout(() => {
          svc.log.warn({ offerId: offer.id }, "file offer: the card's time took too long to read");
          resolve(null);
        }, PACE_WAIT_MS);
        waited.unref?.();
      }),
    ]);
    clearTimeout(waited);
    if (pace) shown.pace = pace;
  }
  return shown;
}

/** deck-progress: a workspace's pace, kept a few minutes (the card is read again at every edit to it). */
const PACE_KEEP_MS = 5 * 60_000;
const PACE_KEEP_MAX = 500;
/** How long the offer waits for the pace before it is shown without it. */
const PACE_WAIT_MS = 1_500;
const paces = new Map<string, { at: number; pace: Pace }>();

/**
 * deck-progress: about how long a simpleslides deck takes, new or changed (`edit`), for the card before Start: from the
 * recent decks of the kind that finished in this workspace (paceOf; the table's row security too), else,
 * before three have, the settings' first pace (firstPace: a new deck's time a slide and the look's own time, a change's
 * own base and time a slide), with a wide band. Kept per workspace and kind for PACE_KEEP_MS, so an outline being edited reads it once.
 */
async function deckPace(svc: FileServices, workspaceId: string, edit: boolean): Promise<Pace> {
  const key = `${workspaceId}:${edit ? "change" : "new"}`;
  const kept = paces.get(key);
  if (kept && Date.now() - kept.at < PACE_KEEP_MS) return kept.pace;
  const history = await svc.store.recentDone(
    { format: "pptx", deck: true, edit },
    HISTORY_JOBS,
    workspaceId
  );
  const pace =
    paceOf(history, expectPerSlideMs() / 1000) ??
    firstPace(edit, {
      lookMs: lookTimeMs(),
      perSlideMs: expectPerSlideMs(),
      changeBaseMs: changeBaseMs(),
      changePerSlideMs: changePerSlideMs(),
    });
  if (paces.size >= PACE_KEEP_MAX) paces.clear();
  paces.set(key, { at: Date.now(), pace });
  return pace;
}

/** A file's bytes, as one short fingerprint: which version a card's lines were read from. */
const fingerprint = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** The file and lines a change card was read from, kept on the offer when they differ from what it holds. */
async function keepCardRead(
  svc: FileServices,
  offer: FileOfferRecord,
  at: string,
  lines: string[]
): Promise<void> {
  const had = offer.detail.cardRead;
  if (
    had?.at === at &&
    had.lines.length === lines.length &&
    had.lines.every((l, i) => l === lines[i])
  )
    return;
  const cardRead = { at, lines };
  await svc.store.updateOffer(offer.id, { detail: { cardRead } });
  offer.detail.cardRead = cardRead;
}

/**
 * At Start, after the open editor's save (walk 5 Nov, step 4: the card read the stored file while the editor still held
 * a slide the analyst added): the words-only lines read again from the file the job will change. A line the card never
 * showed is returned, once: it is kept as shown, so the next Start goes ahead. A card never read (an older one) or read
 * from this same file returns nothing.
 */
async function linesSinceCard(
  svc: FileServices,
  offer: FileOfferRecord,
  edit: DeckEdit,
  reads: Pick<AgentDeps, "readDocument" | "readVersions">
): Promise<string[]> {
  const seen = offer.detail.cardRead;
  const bytes = seen ? await reads.readDocument!(edit.fileId) : null;
  if (!seen || !bytes) return [];
  const at = fingerprint(bytes);
  if (at === seen.at) return [];
  const lines = [...(await wordsOnlyAhead(edit, reads)).values()];
  await keepCardRead(svc, offer, at, lines);
  return lines.filter((l) => !seen.lines.includes(l));
}

/**
 * The deck's file and its earlier versions, read once each for one card (wordsOnlyAhead and tilesAhead read the same
 * file): code reads only, no spend.
 */
function deckReads(
  svc: FileServices,
  workspaceId: string
): Pick<AgentDeps, "readDocument" | "readVersions"> {
  const once = new Map<string, Promise<Buffer | null>>();
  return {
    readDocument: (id) => {
      if (!once.has(id)) once.set(id, svc.readDocument!(workspaceId, id));
      return once.get(id)!;
    },
    ...(svc.readVersions
      ? { readVersions: (id: string) => svc.readVersions!(workspaceId, id) }
      : {}),
  };
}

/** The material a shown change card's changes name, read as Start reads it (null when none names any). */
async function shownMaterial(
  svc: FileServices,
  offer: FileOfferRecord,
  edit: DeckEdit
): Promise<AddMaterial | null> {
  if (!svc.deckSources || !edit.changes.some((c) => readsMaterial(c) && c.kind !== "add"))
    return null;
  const read = await addRows(
    svc,
    {
      threadId: offer.threadId,
      documentId: offer.detail.deckDocumentId ?? null,
      offeredAt: offer.createdAt,
      title: offer.detail.documentTitle,
    },
    edit.changes,
    cardAt(offer)
  );
  return read?.material ?? null;
}

/** A change to slides made earlier: the changes the card lists (an older one-slide offer read too). */
function editOfOffer(o: FileOfferRecord): Pick<FileOffer, "edit"> {
  const edit = o.format === "pptx" ? deckEditOf(o.detail.hints?.edit).edit : null;
  return edit ? { edit } : {};
}

/** A done deck's count asked and made, from the maker's record (pptx.ts resultOf), when an ask was made. */
function slideCounts(j: FileJobRecord): { asked: number; made: number } | null {
  if (j.format !== "pptx" || j.status !== "done") return null;
  const o = j.detail.outcome;
  const asked = o?.asked;
  const made = o?.made;
  return typeof asked === "number" && typeof made === "number" ? { asked, made } : null;
}

/**
 * A job whose file is a simpleslides deck: a new deck made as HTML pages (answers.deck, set at Start), or a change to a
 * deck (answers.deck, set from the changed file's format at Start; a change finished before that carried it has the
 * maker's record, outcome.deck). Either way the card offers the deck's own PPTX and PDF, never its stored JSON.
 */
function isSimpleDeckJob(j: FileJobRecord): boolean {
  return j.detail.answers.deck === "simpleslides" || j.detail.outcome?.deck === "simpleslides";
}

function toFileJob(j: FileJobRecord, reportUpdatedAt: Date | null, now = new Date()): FileJob {
  const counts = slideCounts(j);
  return {
    id: j.id,
    threadId: j.threadId,
    format: j.format,
    status: j.status,
    steps: j.detail.steps,
    stepIndex: j.stepIndex,
    ...(j.status === "running" && j.detail.progress ? { progress: j.detail.progress } : {}),
    quoteUsd: j.quoteUsd,
    // What it charged, however it ended (the one billing rule): a stopped or failed job says its amount too.
    chargedUsd: j.status === "running" ? 0 : j.chargedUsd,
    // What it cost, once it has ended: said once, never while it runs (it would only grow).
    ...(j.status !== "running" && typeof j.detail.costUsd === "number"
      ? {
          costUsd: j.detail.costUsd,
          ...(typeof j.detail.charged === "boolean" ? { charged: j.detail.charged } : {}),
        }
      : {}),
    ...(j.status !== "running" && j.detail.settlementFailed
      ? {
          settlementFailed: true,
          ...(typeof j.detail.owedUsd === "number" ? { owedUsd: j.detail.owedUsd } : {}),
        }
      : {}),
    documentId: j.resultDocumentId,
    // Deck latency PR 2: written and saved, still polishing (JobDetail.early).
    ...(j.status === "running" && j.detail.early
      ? { openable: { documentId: j.detail.early.documentId } }
      : {}),
    fileName: j.detail.fileName,
    units: j.detail.units,
    flags: j.detail.flags.slice(0, 5),
    snapshotAt: j.snapshotAt.toISOString(),
    reportChangedSince: !!reportUpdatedAt && reportUpdatedAt.getTime() > j.snapshotAt.getTime(),
    endedNote:
      (j.status !== "done" && !j.detail.repeats && j.detail.voiceLine) || j.detail.endedNote,
    ...(j.status === "failed" && j.detail.repeats ? { repeats: true } : {}),
    ...(j.status === "done" && j.detail.voiceLine
      ? { resultLine: j.detail.voiceLine }
      : j.detail.result
        ? { resultLine: resultLine(j.detail.result) }
        : j.detail.resultLine
          ? { resultLine: j.detail.resultLine }
          : {}),
    ...(counts ? { counts } : {}),
    ...(j.status === "done" && j.detail.result && madeLine(j.detail.result)
      ? { madeLine: madeLine(j.detail.result)! }
      : {}),
    ...(j.status === "done" && j.detail.result && leftOutLine(j.detail.result)
      ? { leftOutLine: leftOutLine(j.detail.result)! }
      : {}),
    ...(j.status === "done" && j.detail.titlesLine ? { titlesLine: j.detail.titlesLine } : {}),
    ...(j.detail.previewPath ? { preview: true } : {}),
    // A simpleslides deck, new or changed: the card's downloads go through the deck's exporter, never the raw file.
    ...(isSimpleDeckJob(j) ? { deck: "simpleslides" as const } : {}),
    ...(j.detail.answers.deck === "simpleslides" && Number(j.detail.answers.expectMs) > 0
      ? {
          expectedSeconds: Math.min(
            36_000,
            Math.max(1, Math.round(Number(j.detail.answers.expectMs) / 1000))
          ),
        }
      : {}),
    // F1 timer: the running card's stage and time left, worked out now (lib/file-job-timing.ts).
    ...(j.status === "running" ? { running: runningLine(j, now) } : {}),
    // A simpleslides deck whose maker returned: the card shows no Stop (the server ignores one, stopJob).
    ...(j.status === "running" && j.detail.saving && j.detail.answers.deck === "simpleslides"
      ? { saving: true as const }
      : {}),
    ...(j.detail.editing ? { editing: j.detail.editing } : {}),
    ...(j.status === "done" && j.detail.edited ? { edited: j.detail.edited } : {}),
    createdAt: j.createdAt.toISOString(),
    updatedAt: j.updatedAt.toISOString(),
  };
}

/* ───────────────────────── services ───────────────────────── */

/**
 * One ledger line of a job: what it charged (US$, 0 on an unmetered account), what the work cost at our prices (cost
 * plus the margin, the same figure whether it was charged or not), and whether it was charged (false: unmetered).
 */
export type Settled = { chargedUsd: number; costUsd: number; charged: boolean };

/** What a job's end writes about its cost (JobDetail.costUsd / charged); nothing when nothing was settled. */
function costDetail(cost: { costUsd: number; charged?: boolean } | null): Partial<JobDetail> {
  if (!cost) return {};
  return {
    costUsd: Math.round(cost.costUsd * 1_000_000) / 1_000_000,
    ...(cost.charged !== undefined ? { charged: cost.charged } : {}),
  };
}

export type FileLog = {
  info: (obj: object, msg: string) => void;
  warn: (obj: object, msg: string) => void;
  error: (obj: object, msg: string) => void;
};

/** The log as the metering guard reads it (it logs one structured `moe.metering.write_failed` after its one retry). */
const meterLog = (log: FileLog) => ({
  warn: (obj: unknown, msg?: string) => log.warn(obj as object, msg ?? ""),
  error: (obj: unknown, msg?: string) => log.error(obj as object, msg ?? ""),
});

/** Everything the runner needs from the outside world, bound to one caller. */
export type FileServices = {
  store: FileJobStore;
  /** The report now: its title, body and when it last changed; null when it can't be read. */
  loadReport(documentId: string): Promise<{ title: string; json: unknown; updatedAt: Date } | null>;
  /** When the report last changed (the card says so when it changed after the snapshot); null when gone. */
  reportUpdatedAt(documentId: string): Promise<Date | null>;
  /** Provider cost → the price the analyst pays, and the credits the gate requires for it. */
  price(estimateUsd: number): Promise<{ quoteUsd: number; credits: number }>;
  /** The balance that pays for work in this workspace (K6: its funding, for a member on the pay switch). */
  balance(workspaceId: string): Promise<{ balanceUsd: number | null; enforced: boolean }>;
  /** The credit gate (lib/credits/standalone-gate.ts) for work in this workspace; `body` is its 402 reply. */
  gate(
    credits: number,
    workspaceId: string
  ): Promise<{ ok: true } | { ok: false; body: Record<string, unknown> }>;
  putFile(path: string, bytes: Buffer, mime: string): Promise<void>;
  /** Adds the finished file to the workspace (a documents row); returns its id. */
  addDocument(job: FileJobRecord, made: AgentResult, storagePath: string): Promise<string>;
  /**
   * A ledger line for the job, however it ended (the one billing rule): done, stopped, failed or cut off. Returns what
   * it charged and what the work cost at our prices (Settled). `billedUsd` is the provider cost charged for
   * (chargeableUsd: the spend, capped at the job's hard budget); `made` the file when one was made; `spentUsd` the true
   * spend. `idempotencyKey` defaults to `file-job:<id>`; a failed job's outcome line uses `file-job:<id>:outcome`.
   */
  settle(
    job: FileJobRecord,
    billedUsd: number,
    made?: AgentResult | null,
    spentUsd?: number,
    idempotencyKey?: string
  ): Promise<Settled>;
  model: AgentDeps["model"];
  /** The file maker (files made from the chat): the model client and the box. */
  maker?: { chat: MakeFileDeps["chat"]; box: BoxDriver };
  /**
   * The material a chat file is made from: the answers, the named uploads (original bytes) and the cited sources read
   * in full. `missingUploads` names what the request named but the workspace does not have.
   */
  material?: (
    offer: FileOfferRecord,
    signal: AbortSignal
  ) => Promise<GatheredMaterial & { missingUploads?: string[] }>;
  /** Draws a finished file's pages for a workspace (the Document Server), when this server has one. */
  renderFor?: (workspaceId: string) => AgentDeps["render"];
  /** A workspace file's bytes (slides: a change to slides starts from the file as it is now). */
  readDocument?: (workspaceId: string, documentId: string) => Promise<Buffer | null>;
  /** A workspace file's earlier versions (file_versions), newest first, each read on demand. */
  readVersions?: (
    workspaceId: string,
    documentId: string
  ) => Promise<(() => Promise<Buffer | null>)[]>;
  /**
   * The decks this chat made that are still in the workspace, newest first (at most `limit`): what a change to a deck
   * can name when Moe named a file that is not one (make_file NO_OFFER bad_file).
   */
  decksOf?: (
    threadId: string,
    workspaceId: string,
    limit: number
  ) => Promise<{ fileId: string; title: string; madeAt: string | null }[]>;
  /** A workspace file's name and format, read with the caller's access; null when it is not there. */
  fileOf?: (
    workspaceId: string,
    documentId: string
  ) => Promise<{ title: string; format: string } | null>;
  /**
   * Slides changed in place (decks S4): the file's check-out (K7), taken for the job in every workspace, a workspace
   * of one included, and given back when the job ends however it ends. Refused with the line Moe says when someone
   * else holds it. `heldBy` only reads: that line when someone else holds it now, else null.
   */
  checkOut?: (
    workspaceId: string,
    documentId: string,
    userId: string
  ) => Promise<
    { ok: true; took: boolean; release: () => Promise<void> } | { ok: false; line: string }
  >;
  heldBy?: (workspaceId: string, documentId: string, userId: string) => Promise<string | null>;
  /**
   * Decks S4b: what an open editor of the file has not saved yet is saved now, and waited for (about 10 s): `pending`
   * when it did not come in time (the change does not start), else `none` or `saved`.
   */
  flushEditor?: (workspaceId: string, documentId: string) => Promise<"none" | "saved" | "pending">;
  /**
   * Decks S4b: a change to slides whose job was cut off (its beat went stale) gives back the check-out it took. Called
   * by the stale check that fails the job.
   */
  releaseStaleHold?: (job: FileJobRecord) => Promise<void>;
  /** True while a change to this file's slides is running. */
  editRunning?: (workspaceId: string, documentId: string) => Promise<boolean>;
  /**
   * Deck latency PR 2: true while the job that made this deck is still polishing it (saved early, JobDetail.early).
   * A change is not started then: the polish's save would land under it and the change would fail, charged.
   */
  polishing?: (workspaceId: string, documentId: string) => Promise<boolean>;
  /**
   * Saves a changed file over the one it replaces: a new stored copy, `documents.version` + 1, and the versions kept
   * (file_versions: the copy before, once, then this one). Returns the number of the version kept before it.
   */
  replaceDocument?: (
    job: FileJobRecord,
    documentId: string,
    made: AgentResult,
    storagePath: string
  ) => Promise<{ earlier: number | null; now?: number }>;
  /**
   * Deck latency PR 2: the finished deck laid over the deck saved early (simpleslides/polish.ts), saved as one version
   * (routes/moe/deck-edit-services.ts). A deck still exactly as saved early takes the finished bytes as they are.
   * Returns the slides the finished deck changed that were kept because they had changed since (`skipped`), and
   * `gone` when the deck is no longer there. Absent: no deck is saved early.
   */
  polishDeck?: (
    job: FileJobRecord,
    early: EarlyMark,
    made: AgentResult
  ) => Promise<{ applied: string[]; skipped: string[]; gone?: true }>;
  /** A simpleslides deck's kit, as stored beside it (simpleslides/store.ts readDeckKit): a change to it reads it. */
  readKit?: (workspaceId: string, documentId: string, deck: SimpleDeck) => Promise<SlideKit | null>;
  /**
   * A deck's material, read by code with no spend (decks S2): the chat's messages (as they were when the offer was
   * made, `offeredAt`; null: as they are now), its sources with their figure ledgers, and the simpledoc `documentId`.
   */
  deckSources?: (q: {
    threadId: string;
    documentId: string | null;
    offeredAt: Date | null;
    /** The file names the rows name (Phase 1 S3): this chat's sources at those files come whole. */
    files?: readonly string[];
  }) => Promise<DeckSources>;
  /**
   * Slides: the heading of the first answer a deck is made from (the first answer the request names, else the chat's
   * newest), the title field's last fallback. Code only, one read of the chat. Null when it has none.
   */
  answerHeading?: (threadId: string, answers: number[] | null) => Promise<string | null>;
  /** A picture in the report, by its address (Word: lib/report-images.ts), read with the job owner's access. */
  readImage?: AgentDeps["readImage"];
  /**
   * Looks (S4): the workspace's default look for new decks (workspaces.default_look), or null when it has none. Absent
   * (tests, the bench): none.
   */
  defaultLook?: (workspaceId: string) => Promise<string | null>;
  /**
   * How a job turned out, in the chat voice's words (moe-next/voice.ts outcome); `line` is code's own when the voice
   * has none. Absent (tests): code's line stands.
   */
  voiceOutcome?: (facts: OutcomeFacts) => Promise<{ line: string; voiced: boolean; usd: number }>;
  log: FileLog;
  now(): Date;
  heartbeatMs?: number;
  /**
   * The Moe bench's records of offers and jobs (moe-next/scoped-record.ts): each job's run, status changes, material,
   * plan against result and model calls. Absent (tests): nothing is recorded.
   */
  record?: RecordStarter;
  /**
   * The content scope a draft job runs in (moe-content/scope.ts scopeForJob): that admin's drafts, read again, so a run
   * on any instance keeps them. Absent (tests): a draft job runs in the scope it was started from.
   */
  draftScope?: (stored: JobContent) => Promise<ContentScope>;
  /**
   * Looks S7: the job's workspace's own looks (read from its templates), so a deck made in one (`ws-<uuid>`) draws in
   * it: the run is scoped to the job's workspace only (simpleslides/bench/workspace-looks.ts). Absent: none.
   */
  workspaceLooks?: (workspaceId: string) => Promise<WorkspaceLook[]>;
};

/* ───────────────────────── the offer ───────────────────────── */

export type OfferInput = {
  threadId: string;
  workspaceId: string;
  userId: string;
  /** The thread's report; null when the chat has none (a file from the chat needs none). */
  documentId: string | null;
  /** The chat's tier (moe_runs.tier): the offer carries it and the job copies it. Default casual. */
  tier?: Tier;
  format?: FileFormat;
  /** What Moe passed on from the analyst (make_file); used by files made from the chat. */
  request?: MakerRequest | null;
  /** What the analyst said about the file in the chat (make_file's slides, reader, edit). */
  hints?: FileHints;
  /**
   * The turn offering this is still writing its answer (make_file mid-turn): a deck's row or a new slide may name that
   * answer by its number-to-be, the next answer number (deck-material.ts answerToCome).
   */
  answerToCome?: boolean;
  /**
   * The workspace files the turn offering this read, by document id (attached, or read with the read tool): stored as
   * the chat's sources only when the turn ends, so a row naming one waits on it (deck-material.ts filesThisTurn).
   */
  filesRead?: readonly string[];
};

export type Refusal = {
  status: 402 | 404 | 409 | 422 | 503;
  error: string;
  message: string;
  /** Sent with the refusal (the gate's balance and required credits). */
  extra?: Record<string, unknown>;
  /**
   * For Moe only, never sent: a reference on make_file's call that does not resolve, with what it can name instead
   * (C3). No card was made; Moe fixes the call in the same round, and the analyst never sees it.
   */
  fix?: ReferenceFix | DeckFileFix;
};

/**
 * The price the analyst pays for this format from this report now: the agent's quote plus the billing margin. The one
 * path for the offer, the start and the make-file nudge, so they always say the same price.
 */
async function priceOf(
  svc: Pick<FileServices, "price">,
  agent: DocumentAgent,
  snapshot: ReportSnapshot | null,
  hints?: FileHints,
  /** The tier the file is made on: the serious model costs more per slide, and the job's cap follows the estimate. */
  tier?: Tier
): Promise<{ estimateUsd: number; quoteUsd: number; credits: number }> {
  const estimateUsd = snapshot ? agent.quote(snapshot, hints, tier).usd : 0;
  const priced = estimateUsd > 0 ? await svc.price(estimateUsd) : { quoteUsd: 0, credits: 0 };
  return { estimateUsd, ...priced };
}

/** Formats the file maker builds from the chat (no report needed): Excel today; slides when the slide maker lands. */
export const isChatFormat = (f: FileFormat): boolean => (makerFormats() as string[]).includes(f);

/**
 * A file from the chat this server can't make, because it has no box (Cloud Run without FILE_BOX_URL): refused in plain
 * words before anything is read or charged. Null when the format can be made here, or is not the maker's.
 */
export function noBoxRefusal(format: FileFormat | null | undefined): Refusal | null {
  return format && needsMissingBox(format)
    ? { status: 422, error: "no_box", message: noBoxText(format) }
    : null;
}

/** A short title for a file made from the chat, from the analyst's words. */
export function chatFileTitle(
  what: string | null | undefined,
  fallback = "Spreadsheet from the chat"
): string {
  const t = (what ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.?!]+$/, "");
  if (!t) return fallback;
  const cut = t.length > 70 ? `${t.slice(0, 70).replace(/\s+\S*$/, "")}…` : t;
  return cut.charAt(0).toUpperCase() + cut.slice(1);
}

/** Two JSON values alike whatever their keys' order (a jsonb column gives keys back in its own order). */
function sameValue(a: unknown, b: unknown): boolean {
  const sorted = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sorted)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.entries(v as Record<string, unknown>)
              .filter(([, x]) => x !== undefined)
              .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
              .map(([k, x]) => [k, sorted(x)])
          )
        : v;
  return JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
}

/** The words an ask starts with that name no work: a verb of asking, an article, the file's format. */
const ASK_LEAD =
  /^(?:(?:please|can you|could you|now)\s+)*(?:(?:build|make|create|give|prepare|produce|put together|do)(?:\s+me)?\s+)?(?:(?:an?|the)\s+)?(?:(?:\.?xlsx|excel|spreadsheet|workbook)\s+(?:of\s+)?(?=\S))?/i;

/**
 * An Excel offer's title: Moe's (make_file `title`, a short name that names the subject), else one from the ask without
 * its lead words: "Build an .xlsx revenue model: 2024 revenue by…" is "Revenue model" (walk 11 Nov).
 */
export function excelTitle(request: MakerRequest, hints?: FileHints): string {
  const given = hints?.title ?? request.extra?.title;
  const own = cleanTitle(typeof given === "string" ? given : null)?.slice(0, 100);
  if (own) return own;
  const work = (request.what ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(ASK_LEAD, "")
    .replace(/^(.{3,}?)\s*[:;].*$/, "$1");
  return chatFileTitle(work || request.what);
}

/**
 * An offer for a file made from the chat. Its estimate (a typical file's cost, typicalCostUsd, plus the billing margin)
 * only gates the balance; it is never shown or charged. The file is charged what it really cost, capped at the maker's
 * cost cap (the tier's makerLimits.capUsd) plus the margin; a file that is not made charges nothing; the job row keeps the true spend.
 */
async function createChatOffer(
  svc: FileServices,
  input: OfferInput,
  format: FileFormat
): Promise<PlacedOffer> {
  // Priced for the model the tier's maker really runs (the serious model costs more per file than the casual one).
  const tier = input.tier ?? DEFAULT_TIER;
  const estimateUsd = typicalCostUsd(modelFor(tier, "maker"));
  const [balance, priced] = await Promise.all([
    svc.balance(input.workspaceId),
    svc.price(estimateUsd),
  ]);
  const request = keptRequest(input.request);
  const blocked: FileOffer["blocked"] =
    balance.enforced && balance.balanceUsd !== null && balance.balanceUsd < priced.quoteUsd
      ? {
          reason: "balance_low",
          text: lowBalance(balance.balanceUsd, "this spreadsheet"),
        }
      : null;
  const documentTitle = excelTitle(request, input.hints);
  const note = moesAssumptionNote(request);
  // The same call again (a correction round asking once more, walk 11 Nov): no second card. The chat's open card for
  // the same request is given back, as a deck's is (placeOffer); a different workbook is a card of its own.
  const [open] = await svc.store.openOffers(input.threadId, format);
  if (
    open &&
    open.detail.documentTitle === documentTitle &&
    sameValue(open.detail.request ?? null, request)
  )
    return { ...placed(open), same: true };
  const rec = await svc.store.insertOffer({
    id: randomUUID(),
    kind: "offer",
    tier,
    workspaceId: input.workspaceId,
    userId: input.userId,
    threadId: input.threadId,
    documentId: input.documentId,
    format,
    status: "open",
    estimateUsd,
    quoteUsd: priced.quoteUsd,
    detail: {
      documentTitle,
      units: "a workbook",
      ...noteOf(note),
      questions: [],
      partsWithMaterial: 0,
      partsTotal: 0,
      alternatives: [],
      blocked,
      balanceUsd: balance.balanceUsd,
      jobId: null,
      request,
    },
  });
  return toFileOffer(rec);
}

/** The request as kept on a chat offer: the analyst's words, cut to size. */
function keptRequest(r: MakerRequest | null | undefined): MakerRequest {
  return {
    what: (r?.what ?? "").slice(0, 1000),
    assumptions: r?.assumptions?.slice(0, 2000) ?? null,
    ...(r?.figures?.length ? { figures: r.figures.slice(0, 60) } : {}),
    answers: r?.answers?.slice(0, 20) ?? null,
    uploads: r?.uploads?.slice(0, 20) ?? null,
    ...(r?.extra ? { extra: r.extra } : {}),
  };
}

/** A deck's title when nothing names one: the analyst sees it in the title field and can change it. */
const DECK_TITLE_FALLBACK = "Slides from the chat";

/** A title as kept: one line, cut to the field's size; null when blank. */
function cleanTitle(t: string | null | undefined): string | null {
  const one = (t ?? "").replace(/\s+/g, " ").trim();
  return one ? one.slice(0, 200) : null;
}

/** Moe's title for the deck (make_file `title`), when it gave one. */
const deckTitleOf = (hints: FileHints | undefined): string | null => cleanTitle(hints?.title);

/**
 * The title field of a deck made from the chat: Moe's title, else the simpledoc's name, else the first answer's
 * heading, else the deck's storyline (lib/deck-name.ts), else DECK_TITLE_FALLBACK. Null for a change to slides made earlier (it has no title field).
 */
async function deckTitle(svc: FileServices, input: OfferInput): Promise<string | null> {
  if (input.hints?.edit) return null;
  const moes = deckTitleOf(input.hints);
  if (moes) return moes;
  if (input.documentId) {
    // The simpledoc's name as its own offer reads it (the snapshot's title).
    const report = await svc.loadReport(input.documentId).catch(() => null);
    const name = report ? cleanTitle(snapshotOf(input.documentId, report, svc.now()).title) : null;
    if (name) return name;
  }
  const heading = svc.answerHeading
    ? await svc.answerHeading(input.threadId, input.request?.answers ?? null).catch(() => null)
    : null;
  // 3.5.11: nothing names the deck: its storyline does (its one sentence, else its first slide), never a placeholder.
  return cleanTitle(heading) ?? storylineName(input.hints) ?? DECK_TITLE_FALLBACK;
}

/** The first answer an outline names, for the title field's last fallback (else the chat's newest). */
const firstNamedAnswer = (hints: FileHints | undefined): number[] | null => {
  const n = (hints?.outline ?? []).flatMap((r) => r.from.answers ?? []);
  return n.length ? [Math.min(...n)] : null;
};

/**
 * The title field of a new deck: Moe's title, else the simpledoc's name, else the first answer's heading, else
 * DECK_TITLE_FALLBACK. Null for a change to slides made earlier (it has no title field).
 */
async function deckTitleFor(svc: FileServices, input: OfferInput): Promise<string | null> {
  if (input.hints?.edit) return null;
  const outlineAnswers = firstNamedAnswer(input.hints);
  return deckTitle(svc, {
    ...input,
    ...(outlineAnswers
      ? { request: { ...(input.request ?? { what: "" }), answers: outlineAnswers } }
      : {}),
  });
}

/**
 * An outline's rows as the card shows them: each with its id, title, what it draws on in the analyst's words, and
 * its flag when nothing usable is behind it. Read by code from the chat and the simpledoc (no spend).
 */
/** Where a deck's material is read for: an offer (its turn maybe still writing its answer), or a card made earlier. */
type DeckAt =
  | {
      writing: boolean;
      /** The workspace files the offering turn read (OfferInput.filesRead). */
      filesRead?: readonly string[];
    }
  | {
      offerId: string;
      answerToCome: number | null;
      /**
       * Read for the card on screen (offerShown), never for Start or the job: a card on no stored message yet is read as
       * its turn still writing the answer it names (cardStored).
       */
      shown?: true;
    };

/**
 * A deck's material, with the answer its turn writes accounted for (write, then offer, in one turn). At the offer, a
 * turn still writing its answer may name it by its number-to-be. For a card made earlier that named it, the number must
 * be the answer the card sits under: when its turn ended with no answer text, the number names nothing, whatever answer
 * took it since, so the row is flagged and Start waits, never made from another answer.
 */
async function deckRead(
  svc: Pick<FileServices, "deckSources">,
  q: { threadId: string; documentId: string | null; offeredAt: Date | null },
  at: DeckAt,
  /** The file names the rows or changes name: read whole (deckSourcesOn). */
  files: readonly string[] = []
): Promise<DeckSources> {
  const read = await svc.deckSources!({
    threadId: q.threadId,
    documentId: q.documentId,
    offeredAt: q.offeredAt,
    ...(files.length ? { files } : {}),
  });
  // Read, then offer, in one turn: a file the turn read is stored as a source when it ends.
  const sources =
    "writing" in at && at.filesRead?.length ? { ...read, filesThisTurn: at.filesRead } : read;
  if ("writing" in at)
    return at.writing
      ? { ...sources, answerToCome: researchAnswers(sources.messages).length + 1 }
      : sources;
  const n = at.answerToCome;
  if (n === null || answerUnder(sources.messages, at.offerId) === n) return sources;
  // Shown while its turn still runs (walk 5 Nov): the turn stores the card with its answer, so the card is on no message
  // yet and its answer is still to come, as at the offer. Only while that turn runs (the run record says so): a turn
  // that crashed or was stopped before storing the card has ended, and its answer names nothing. Start and the job
  // never read it so: there, it names nothing.
  if ("shown" in at && at.shown && sources.turnRunning && !cardStored(sources.messages, at.offerId))
    return { ...sources, answerToCome: n };
  return { ...sources, answerGone: n };
}

/** Where a card made earlier is read again: its own id, and the answer-to-come it named. */
const cardAt = (offer: Pick<FileOfferRecord, "id" | "detail">, shown?: "shown"): DeckAt => ({
  offerId: offer.id,
  answerToCome: offer.detail.answerToCome ?? null,
  ...(shown ? { shown: true as const } : {}),
});

async function outlineRows(
  svc: Pick<FileServices, "deckSources">,
  q: { threadId: string; documentId: string | null; offeredAt: Date | null; title: string },
  outline: OutlineIn[],
  at: DeckAt
): Promise<{
  rows: DeckOutlineRow[];
  fix: ReferenceFix | null;
  toCome: number | null;
  /** For a card made earlier: the number of the answer it sits under, as the chat now holds it (answerUnder). */
  under: number | null;
}> {
  const sources = await deckRead(svc, q, at, filesNamed(outline));
  const read = deckMaterial(sources, outline, q.title);
  // What stands behind each row, from the facts just read (S6): no new read.
  const behind = rowsMaterial(read.facts, read.rows, read.focus);
  return {
    toCome: read.toCome,
    under: "offerId" in at ? answerUnder(sources.messages, at.offerId) : null,
    rows: read.rows.map((r, i) => ({
      id: `r${i + 1}`,
      title: r.title,
      from: r.from,
      fromLabel: r.fromLabel.slice(0, 600),
      ...(r.flag ? { flag: r.flag.slice(0, 300) } : {}),
      ...(outline[i]?.message ? { message: outline[i]!.message } : {}),
      ...(outline[i]?.section ? { section: outline[i]!.section } : {}),
      ...behind[i],
    })),
    fix: read.unresolved.length
      ? { of: "reference", problems: read.unresolved, ...referenceLists(sources) }
      : null,
  };
}

/**
 * A deck card's rows as Start reads them again (no spend): what each draws on, from the chat and the simpledoc as they
 * hold it now, the answer the card names read from its stored message. One read for Start (startChatSlidesJob), the
 * end of the turn that made the card (keepTurnCardFlags) and the bench's card check (evals/bench/load.ts), so the
 * card, Start and the grader never disagree on whether a row has something to draw on. `under` is the answer the card
 * sits under.
 */
export async function cardRowsNow(
  svc: Pick<FileServices, "deckSources">,
  offer: Pick<FileOfferRecord, "id" | "threadId" | "createdAt" | "detail">,
  outline: readonly OutlineIn[],
  title: string = offer.detail.title ?? offer.detail.documentTitle
): Promise<{ rows: DeckOutlineRow[]; under: number | null }> {
  const read = await outlineRows(
    svc,
    {
      threadId: offer.threadId,
      documentId: offer.detail.deckDocumentId ?? null,
      offeredAt: offer.createdAt,
      title,
    },
    outline.map((r) => ({ title: r.title, from: r.from })),
    cardAt(offer)
  );
  return { rows: read.rows, under: read.under };
}

/**
 * A change card's changes as Start reads them again (no spend): each new slide, and each change that names what it is
 * made from, read as the offer saw the chat (addRows, cardAt). The change-card half of cardRowsNow: one read for Start
 * (startDeckEditJob), the end of the turn that made the card (keepTurnCardFlags) and the bench's card check. Null when
 * no change reads material.
 */
export async function cardChangesNow(
  svc: Pick<FileServices, "deckSources">,
  offer: Pick<FileOfferRecord, "id" | "threadId" | "createdAt" | "detail">,
  changes: readonly DeckChange[]
): ReturnType<typeof addRows> {
  return addRows(
    svc,
    {
      threadId: offer.threadId,
      documentId: offer.detail.deckDocumentId ?? null,
      offeredAt: offer.createdAt,
      title: offer.detail.documentTitle,
    },
    changes,
    cardAt(offer)
  );
}

/**
 * A row or change of a card a turn made that names the turn's own answer and, read as Start reads it once that answer
 * is stored, has nothing to draw on: the card, the row's slide (an outline row's place plus the cover; a change's own
 * slide, the one a new slide follows) and what it is.
 */
export type RowLeft = { offerId: string; slide: number; of: "row" | "add" | "change" };

/** A deck card a turn made, read as Start reads it, when it names the answer it sits under (`n`). */
type TurnCardRead =
  | { offer: FileOfferRecord; n: number; rows: DeckOutlineRow[] }
  | { offer: FileOfferRecord; n: number; edit: DeckEdit; changes: DeckChange[] };

/**
 * The deck cards a turn made (`offerIds`), each read as Start reads it once the turn has stored its answer (5 Nov: an
 * outline row, d5 t2, and a new slide, d3 t3, named the answer Moe was writing; it held nothing for them, the card
 * showed no flag and Start refused). Only an open card, a new deck's outline or a change card, that names the answer
 * it sits under. Code only, no spend.
 */
async function turnCardReads(
  svc: Pick<FileServices, "deckSources" | "store">,
  offerIds: readonly string[]
): Promise<TurnCardRead[]> {
  if (!svc.deckSources) return [];
  const out: TurnCardRead[] = [];
  for (const id of new Set(offerIds)) {
    const offer = await svc.store.getOffer(id);
    if (!offer || offer.status !== "open" || offer.format !== "pptx") continue;
    // The answer the card sits under; a card whose turn stored no answer text still names the one it was to sit under.
    const answerOf = (under: number | null) => under ?? offer.detail.answerToCome ?? null;
    const edit = offer.detail.hints?.edit ? deckEditOf(offer.detail.hints.edit).edit : null;
    if (edit) {
      const now = await cardChangesNow(svc, offer, edit.changes);
      const n = now ? answerOf(now.under) : null;
      if (now && n !== null && edit.changes.some((c) => readsMaterial(c) && namesAnswer(c.from, n)))
        out.push({ offer, n, edit, changes: now.changes });
      continue;
    }
    const outline = offer.detail.outline;
    if (!outline?.length) continue;
    const { rows, under } = await cardRowsNow(svc, offer, outline);
    const n = answerOf(under);
    if (n !== null && outline.some((r) => namesAnswer(r.from, n))) out.push({ offer, n, rows });
  }
  return out;
}

/**
 * One card per answer (routes/moe/one-card.ts): the offers a turn put away for a later card become `replaced` by it, as
 * a same-format card replaces the one before it (placeOffer), so their cards draw nothing and no briefing lists them as
 * open. Only an offer still open and not started is replaced; anything else is left as it is. Code only, no spend.
 */
export async function replaceTurnOffers(
  svc: Pick<FileServices, "store">,
  offerIds: readonly string[],
  byId: string
): Promise<string[]> {
  const replaced: string[] = [];
  for (const id of new Set(offerIds)) {
    if (id === byId) continue;
    const offer = await svc.store.getOffer(id);
    if (!offer || offer.status !== "open" || offer.detail.jobId) continue;
    await svc.store.updateOffer(id, { status: "replaced", detail: { replacedBy: byId } });
    replaced.push(id);
  }
  return replaced;
}

/**
 * At the end of the turn that made them: each of its deck cards that names its answer is stored with every row's (or
 * reading change's) flag as Start reads it now, so the card never shows a row unflagged that Start would refuse (its
 * button waits for it, as Start would), and a row the answer now holds carries no flag left from before. No model round
 * comes of it: Moe was told at make_file what each row needs from the answer (prompt:make-file.OFFER_LINE needs_*), and
 * the card says the rest. Returns the rows left flagged that name the answer. Code only, no spend.
 */
export async function keepTurnCardFlags(
  svc: Pick<FileServices, "deckSources" | "store">,
  offerIds: readonly string[]
): Promise<RowLeft[]> {
  const left: RowLeft[] = [];
  for (const read of await turnCardReads(svc, offerIds)) {
    const { offer, n } = read;
    if ("rows" in read) {
      const stored = offer.detail.outline!;
      const outline = stored.map((r, i): DeckOutlineRow => {
        const { flag: _was, material: _had, note: _noted, ...row } = r;
        void _was;
        void _had;
        void _noted;
        const now = read.rows[i];
        const flag = now?.flag;
        if (flag && namesAnswer(r.from, n))
          left.push({ offerId: offer.id, slide: i + 2, of: "row" });
        // What stands behind the row, as the stored answer now holds it (S6), with the flag; a title research suggests
        // in place of the signed-off one stays first in the note (23 Nov).
        const note = withRetitled(now?.note, row.retitled);
        return {
          ...row,
          ...(flag ? { flag } : {}),
          ...(now?.material ? { material: now.material } : {}),
          ...(note ? { note } : {}),
        };
      });
      const shownOf = (r: DeckOutlineRow) =>
        JSON.stringify([r.flag ?? null, r.material ?? null, r.note ?? null]);
      if (stored.some((r, i) => shownOf(r) !== shownOf(outline[i]!)))
        await svc.store.updateOffer(offer.id, { detail: { outline } });
      continue;
    }
    // A change card: each change that reads material carries the flag (and, a changed slide, the wait) Start reads.
    const stored = read.edit.changes;
    const changes = stored.map((c, i): DeckChange => {
      if (!readsMaterial(c)) return c;
      const { flag: _flag, waits: _waits, ...kept } = c;
      void _flag;
      void _waits;
      const now = read.changes[i];
      if (now?.flag && namesAnswer(c.from, n))
        left.push({ offerId: offer.id, slide: c.slide, of: c.kind === "add" ? "add" : "change" });
      return now?.flag
        ? { ...kept, flag: now.flag, ...(now.waits ? { waits: true as const } : {}) }
        : kept;
    });
    const same = (a: DeckChange, z: DeckChange) =>
      (a.flag ?? null) === (z.flag ?? null) && !!a.waits === !!z.waits;
    if (stored.some((c, i) => !same(c, changes[i]!)))
      await svc.store.updateOffer(offer.id, {
        detail: { hints: { ...offer.detail.hints, edit: { ...read.edit, changes } } },
      });
  }
  return left;
}

/**
 * An offer as make_file gets it: `same` when the chat's open card was this very card, so no new one was made (C4b);
 * `toCome` when its rows or changes name the answer the turn is still writing, by its number-to-be (detail.answerToCome):
 * make_file tells Moe what each of those needs from that answer.
 */
export type PlacedOffer = FileOffer & {
  /** Looks S7: the analyst's template in this chat, as code read it (simpleslides/template-in-chat.ts): Moe says it. */
  template?: TemplateUse;
  same?: true;
  toCome?: number;
  /**
   * The open card this new one replaced, when the analyst had changed it (S6: their edits are saved on the card): Moe
   * is told, so he never replaces their work unseen. The replaced card keeps their edits, read at its address.
   */
  replacesEdited?: string;
};

/** An offer as make_file gets it, with the answer still being written that its rows name. */
const placed = (o: FileOfferRecord): PlacedOffer => ({
  ...toFileOffer(o),
  ...(o.detail.answerToCome ? { toCome: o.detail.answerToCome } : {}),
});

/** What a card shows, for telling an identical call from a new card: its rows with their flags, or its changes. */
function cardShown(o: Pick<FileOfferRecord, "format" | "documentId" | "detail">): string {
  const d = o.detail;
  return JSON.stringify({
    format: o.format,
    documentId: o.documentId,
    deck: d.deckDocumentId ?? null,
    toCome: d.answerToCome ?? null,
    title: d.title ?? null,
    documentTitle: d.documentTitle,
    // The reader and the one sentence as the card shows them (28 Nov): the analyst's kept over Moe's, so a card that
    // carries theirs (carriedHints, carriedThesis) is the same card as the one it would replace.
    reader: d.kept?.reader ?? d.hints?.reader ?? null,
    look: d.look ?? null,
    outline: (d.outline ?? []).map((r) => [
      r.title,
      r.from,
      r.flag ?? null,
      r.message ?? null,
      r.retitled ?? null,
      r.section ?? null,
    ]),
    // Lab: skill on/off and layout-on-rows must not collapse into the same open card (clone-make A/B).
    skill: d.hints?.skillClear ? "clear" : (d.hints?.skillMarkdown?.slice(0, 120) ?? null),
    labForce: d.hints?.labForceLayout ? true : null,
    labClear: d.hints?.labClear ? true : null,
    // Lab: the record's content, not only its name (a re-seed in the same chat must never hand back a stale card).
    labTemplate: d.hints?.labTemplate ? labRecordKey(d.hints.labTemplate) : null,
    labRows: (d.hints?.outline ?? []).map((r) => [
      r.labSkeleton ?? null,
      r.labBlocks ?? null,
      r.labNeeds ?? null,
    ]),
    thesis: d.kept?.thesis ?? d.hints?.thesis ?? null,
    thesisSuggested: d.hints?.thesisSuggested ?? null,
    first: d.hints?.firstOutline ?? null,
    edit: d.hints?.edit ?? null,
    note: d.note ?? null,
    blocked: d.blocked?.reason ?? null,
    signOff: d.signOff?.capUsd ?? null,
  });
}

/**
 * One deck card per ask (C4b): a deck offer (a new deck's outline card, or a change card) is first held against the
 * chat's newest open deck card. The same card (the same rows, flags, changes, title and reader) makes no new row: the
 * open one is given back, marked `same`. A different card is stored, and every earlier open deck card of the chat,
 * outline or change card, whatever deck it is for, becomes `replaced` by it (it starts nothing; the web shows it as it
 * shows any older card). Open cards of other formats (a workbook, a DOCX) are never touched: a chat that asks for two
 * files keeps both. Code, not Moe: a repeated call can never leave two live deck cards.
 *
 * The analyst's saved edits (S6, `detail.kept`) sit beside Moe's rows and are not part of the comparison: Moe's same
 * call gives back the open card with their edits as they are (it never undoes one), and a different call replaces it,
 * with `replacesEdited` when it had edits, so Moe is told (make_file).
 */
async function placeOffer(svc: FileServices, offer: NewOffer): Promise<PlacedOffer> {
  // Decks asked apart (walk 26 Nov): the open card this one follows, if any, by its line (lib/deck-line.ts). A chat
  // with one line follows its newest open card, as before.
  const opens = await svc.store.openOffers(offer.threadId, offer.format);
  const place: LinePlace & { follows?: FileOfferRecord } =
    offer.format === "pptx"
      ? linePlace(opens, offer.detail.hints)
      : { follows: opens[0], apart: false };
  const open = place.follows;
  // The open card given back still names the answer it waits on (`toCome`): a correction asking again keeps its parts.
  if (open && cardShown(open) === cardShown(offer)) {
    // The same card with another deck type suggested (or none now): the open card stays, the analyst's edits with it,
    // and only the suggestion it shows changes.
    // Looks (S4): the same for a look Moe suggests.
    const suggested = offer.detail.hints?.deckTypeSuggested;
    const lookSuggested = offer.detail.hints?.lookSuggested;
    if (
      suggested === open.detail.hints?.deckTypeSuggested &&
      lookSuggested === open.detail.hints?.lookSuggested
    )
      return { ...placed(open), same: true };
    const {
      deckTypeSuggested: _was,
      lookSuggested: _wasLook,
      lookWhy: _wasWhy,
      ...rest
    } = open.detail.hints ?? {};
    void _was;
    void _wasLook;
    // 3.5.5: Moe's reason goes with the look it is for: the new suggestion's, else the open card's own look's.
    const lookWhy = lookSuggested ? offer.detail.hints?.lookWhy : _wasWhy;
    const hints: FileHints = {
      ...rest,
      ...(suggested ? { deckTypeSuggested: suggested } : {}),
      ...(lookSuggested ? { lookSuggested } : {}),
      ...(lookWhy ? { lookWhy } : {}),
    };
    await svc.store.updateOffer(open.id, { detail: { hints } });
    return { ...placed({ ...open, detail: { ...open.detail, hints } }), same: true };
  }
  // Lab template-reader: Research's make_file replaces the seeded firstOutline card and does not re-send
  // skillMarkdown (not on the tool schema). Carry it onto the successor so Make still gets the overlay —
  // unless the successor sets skillClear (lab OFF arm must never inherit a prior skill).
  const skillClear = offer.detail.hints?.skillClear === true;
  const priorSkill =
    !skillClear && open?.detail.hints?.skillMarkdown?.trim()
      ? open.detail.hints.skillMarkdown.trim()
      : undefined;
  const inheritSkill =
    !!priorSkill && !offer.detail.hints?.skillMarkdown?.trim()
      ? { skillMarkdown: priorSkill.slice(0, SKILL_MARKDOWN_MAX) }
      : {};
  // Lab: one template record + row layout defaults survive Research (Moe's outline omits them).
  // labClear (the lab's no-template arm) never inherits a record or row layouts from the card it replaces.
  const labClear = offer.detail.hints?.labClear === true;
  const labMerged = labClear
    ? { labTemplate: offer.detail.hints?.labTemplate, outline: offer.detail.hints?.outline }
    : mergeLabTemplateHints(open?.detail.hints, {
        labTemplate: offer.detail.hints?.labTemplate,
        outline: offer.detail.hints?.outline,
      });
  const labForce = offer.detail.hints?.labForceLayout === true;
  const changedLab =
    labMerged.labTemplate !== offer.detail.hints?.labTemplate ||
    labMerged.outline !== offer.detail.hints?.outline;
  const next: NewOffer =
    inheritSkill.skillMarkdown || changedLab || skillClear || labForce
      ? {
          ...offer,
          detail: {
            ...offer.detail,
            hints: {
              ...offer.detail.hints,
              ...inheritSkill,
              ...(labMerged.outline ? { outline: labMerged.outline } : {}),
              ...(labMerged.labTemplate ? { labTemplate: labMerged.labTemplate } : {}),
              ...(skillClear ? { skillClear: true as const } : {}),
              ...(labForce ? { labForceLayout: true as const } : {}),
            },
          },
        }
      : offer;
  const { line, keep } = lineKeep(opens, place, next.id, !!next.detail.hints?.edit);
  const rec = await svc.store.insertOffer(
    line === FIRST_LINE ? next : { ...next, detail: { ...next.detail, deckLine: line } }
  );
  // A deck asked apart: each card left open keeps its own line from now on, so the chat keeps drawing it.
  if (place.apart)
    for (const o of opens)
      if (!o.detail.deckLine) await svc.store.updateOffer(o.id, { detail: { deckLine: o.id } });
  await svc.store.replaceOpenOffers(offer.threadId, rec.id, offer.format, keep);
  const edited =
    !!open &&
    cardEdited(open.detail.outline ?? [], open.detail.kept, {
      title: open.detail.title ?? null,
      thesis: open.detail.hints?.thesis ?? null,
      reader: open.detail.hints?.reader ?? null,
    });
  return { ...placed(rec), ...(edited ? { replacesEdited: open.id } : {}) };
}

/** A change as Moe sent it, with no card words: the label, flag and wait are code's, read at the offer. */
const bare = (c: DeckChange): DeckChange => {
  const { fromLabel: _label, flag: _flag, waits: _waits, ...kept } = c;
  void _label;
  void _flag;
  void _waits;
  return kept;
};

/**
 * A change card's rows that read material, read as outline rows are (C3b): each new slide, and each change that names
 * what its new words are made from (4 Nov), with its From label and, when nothing usable is behind it, its flag (the card
 * holds its button for it; a change's flag carries `waits`, as a change may show a line that does not hold it). Any
 * label, flag or wait the call carried is replaced by code's. Null when no row reads material.
 */
async function addRows(
  svc: Pick<FileServices, "deckSources">,
  q: { threadId: string; documentId: string | null; offeredAt: Date | null; title: string },
  changes: readonly DeckChange[],
  at: DeckAt
): Promise<{
  changes: DeckChange[];
  fix: ReferenceFix | null;
  toCome: number | null;
  /** For a card made earlier: the number of the answer it sits under, as the chat now holds it (answerUnder). */
  under: number | null;
  /** The source text each reading row draws on, by its index in the changes (the change's price: editQuote). */
  chars: Map<number, number>;
  /** The material itself, for what the card checks before Start (deck-edit.ts tilesAhead). */
  material: AddMaterial;
} | null> {
  if (!changes.some(readsMaterial)) return null;
  const sources = await deckRead(svc, q, at, filesNamed(changes));
  const read = addMaterial(sources, changes, q.title);
  return {
    toCome: read.toCome,
    under: "offerId" in at ? answerUnder(sources.messages, at.offerId) : null,
    chars: read.chars,
    material: read,
    changes: changes.map((c, i) => {
      const kept = bare(c);
      const row = read.rows.get(i);
      return row
        ? {
            ...kept,
            fromLabel: row.fromLabel.slice(0, 600),
            ...(row.flag
              ? {
                  flag: row.flag.slice(0, 300),
                  ...(c.kind === "add" ? {} : { waits: true as const }),
                }
              : {}),
          }
        : kept;
    }),
    fix: read.unresolved.length
      ? { of: "reference", problems: read.unresolved, ...referenceLists(sources) }
      : null,
  };
}

/**
 * An offer for slides from the chat: a new deck from its outline (decks S2), or a change to slides made earlier. The
 * estimate (the outline's rows plus the cover, plus the billing margin) only gates the balance; the slides are charged
 * what they really cost, capped at CAP_FACTOR times the estimate. The rows are read now, by code: a row with nothing
 * usable behind it is flagged on the card, and Make slides waits for it. A row whose reference names nothing that
 * exists (an answer past the chat's count, a part the simpledoc does not have, no title) makes no card: the refusal
 * carries what it can name instead, for Moe to fix in the same round (C3).
 */
async function createChatSlidesOffer(
  svc: FileServices,
  input: OfferInput
): Promise<PlacedOffer | Refusal> {
  const tier = input.tier ?? DEFAULT_TIER;
  const edit = !!input.hints?.edit;
  // A card that replaces the chat's open new-deck card keeps that card's deck type and reader (carriedHints). A deck
  // asked apart (walk 26 Nov) follows no open card and takes nothing from one; with decks apart, the card of its line
  // (lib/deck-line.ts).
  const open =
    edit || !input.hints
      ? undefined
      : linePlace(await svc.store.openOffers(input.threadId, "pptx"), input.hints).follows;
  // Looks (S4): the workspace's default look, read once for the card and its Start (a read that fails: none). Only on
  // the HTML deck path: a deck made the older way is always classic.
  const defaultLook =
    edit || !simpleslidesOn()
      ? null
      : (offeredLook(await svc.defaultLook?.(input.workspaceId).catch(() => null))?.id ?? null);
  // The researched card that follows the signed-off first outline keeps its titles and one sentence (23 Nov):
  // Moe's different ones are suggestions on the card (keepSignedOff).
  const signed = edit ? null : signedOffOf(open, input.hints);
  const kept = keepSignedOff(
    signed,
    edit ? [] : outlineWithinCeiling(input.hints?.outline ?? []),
    input.hints?.thesis
  );
  // The one sentence (28 Nov, walk S3): at research, the one signed off (keepSignedOff); before it, the open card's when
  // it is the analyst's or Moe left his out (carriedThesis). Either way, whether it is the analyst's goes with it.
  const openThesis = edit ? null : thesisOfOpen(open);
  const sentence = signed
    ? {
        thesis: kept.thesis,
        thesisSuggested: kept.thesisSuggested,
        picked:
          !!openThesis?.theirs &&
          !!kept.thesis &&
          kept.thesis === oneLine(openThesis.thesis, ROW_TITLE_CHARS),
      }
    : carriedThesis(openThesis, input.hints?.thesis);
  // The outline held to the most one set holds; the offer says so when the cut bit (copy:slides.LIMIT_NOTE).
  const outline = kept.rows;
  const hints: FileHints | undefined = input.hints
    ? edit
      ? input.hints
      : carriedHints(open, {
          ...lookAgainstDefault(input.hints, defaultLook),
          outline,
          ...(sentence.thesis ? { thesis: sentence.thesis } : {}),
          ...(sentence.thesisSuggested ? { thesisSuggested: sentence.thesisSuggested } : {}),
          ...(sentence.picked ? { thesisPicked: true as const } : {}),
        })
    : undefined;
  // The rows first: a reference that does not resolve makes no card, before anything is priced or titled. The rows
  // never read the title (it is the facts' title only), so the fallback stands in for it here.
  const read = edit
    ? null
    : await outlineRows(
        svc,
        {
          threadId: input.threadId,
          documentId: input.documentId,
          offeredAt: null,
          title: DECK_TITLE_FALLBACK,
        },
        outline,
        { writing: !!input.answerToCome, filesRead: input.filesRead }
      );
  if (read?.fix)
    return {
      status: 422,
      error: "bad_reference",
      message: refusals().outline_needed,
      fix: read.fix,
    };
  // A row whose signed-off title stayed carries Moe's as a suggestion, first in its note. A row whose title the analyst
  // wrote on the card this one replaces is marked theirs (28 Nov), so every later card, Moe and Make know it.
  const theirs = open
    ? analystTitles(open.detail.outline, open.detail.kept?.outline)
    : new Set<string>();
  const rows = read
    ? markTyped(
        read.rows.map((r, i) => {
          const retitled = kept.retitled[i];
          if (!retitled) return r;
          const note = withRetitled(r.note, retitled);
          return { ...r, retitled, ...(note ? { note } : {}) };
        }),
        theirs
      )
    : null;
  const quote = chatSlidesQuote(hints, tier);
  const [balance, priced, title] = await Promise.all([
    svc.balance(input.workspaceId),
    svc.price(quote.usd),
    deckTitleFor(svc, input),
  ]);
  const request = keptRequest(input.request);
  const questions = chatSlidesQuestions(hints);
  const blocked: FileOffer["blocked"] =
    balance.enforced && balance.balanceUsd !== null && balance.balanceUsd < priced.quoteUsd
      ? {
          reason: "balance_low",
          text: lowBalance(balance.balanceUsd, "these slides"),
        }
      : null;
  const limit = edit ? null : slidesLimitNote(hints);
  return placeOffer(svc, {
    id: randomUUID(),
    kind: "offer",
    tier,
    workspaceId: input.workspaceId,
    userId: input.userId,
    threadId: input.threadId,
    // A deck's simpledoc is material its rows name (detail.deckDocumentId), never the deck's own report: two decks of
    // one simpledoc are two jobs, not "already being made".
    documentId: null,
    format: "pptx",
    status: "open",
    estimateUsd: quote.usd,
    quoteUsd: priced.quoteUsd,
    detail: {
      // A deck is named by its title field, never by the request's words (chatFileTitle). A change to slides made
      // earlier (no title field) keeps today's line, the change in the analyst's words.
      documentTitle: title ?? chatFileTitle(request.what, DECK_TITLE_FALLBACK),
      ...(title ? { title } : {}),
      ...(rows ? { look: firstLook([hints?.look]) } : {}),
      ...(rows && defaultLook ? { defaultLook } : {}),
      units: quote.units,
      ...noteOf(
        [moesAssumptionNote(request), thesisSuggestedNote(sentence.thesisSuggested)]
          .filter(Boolean)
          .join(" ")
          .slice(0, 300)
      ),
      // Shown while the card shows the most one set holds; a row removed makes it untrue (copy:slides.LIMIT_NOTE).
      ...(limit ? { limit: { text: limit, slides: maxSlides() } } : {}),
      questions,
      partsWithMaterial: 0,
      partsTotal: 0,
      alternatives: [],
      blocked,
      balanceUsd: balance.balanceUsd,
      jobId: null,
      request,
      fromChat: true,
      ...(rows ? { outline: rows, deckDocumentId: input.documentId } : {}),
      ...(read?.toCome ? { answerToCome: read.toCome } : {}),
      ...(rows
        ? signOffDetail(await signOffOfCount(svc, deckCount(rows, !!hints?.sectionsAsked), tier))
        : {}),
      ...(hints ? { hints } : {}),
    },
  });
}

/** An offer's note, when there is one. */
const noteOf = (note: string | undefined | null): { note?: string } => (note ? { note } : {});

const signOffDetail = (signOff: FileSignOff | null): { signOff?: FileSignOff } =>
  signOff ? { signOff } : {};

/**
 * A DOCX file's Sources with the pages the chat cited and an upload's real title (3.5.19), read from the chat the
 * simpledoc was written in. Any other format, or no chat to read: the briefing as it is. A failed read is logged and
 * the file is made with the Sources as the simpledoc has them.
 */
async function withCitedPages(
  svc: FileServices,
  offer: { format: FileFormat; threadId: string; documentId: string | null },
  briefing: Briefing
): Promise<Briefing> {
  if (offer.format !== "docx" || !svc.deckSources || !briefing.sources.length) return briefing;
  try {
    const read = await svc.deckSources({
      threadId: offer.threadId,
      documentId: offer.documentId,
      offeredAt: null,
    });
    return {
      ...briefing,
      sources: withSourcePages(briefing.sources, read.messages, read.sessionSources),
    };
  } catch (err) {
    svc.log.warn({ err, threadId: offer.threadId }, "file job: cited pages not read");
    return briefing;
  }
}

/** A new offer (stored), or a refusal when the format can't be made on this server. */
export async function createOffer(
  svc: FileServices,
  input: OfferInput
): Promise<PlacedOffer | Refusal> {
  const noBox = noBoxRefusal(input.format);
  if (noBox) return noBox;
  // A change to slides made earlier: its own card, whatever the chat holds (decks S4).
  if (input.hints?.edit) return createDeckEditOffer(svc, input, input.hints.edit);
  if (input.format && isChatFormat(input.format)) return createChatOffer(svc, input, input.format);
  if (input.format && !agentFor(input.format)) {
    return {
      status: 422,
      error: "format_unavailable",
      message: refusals().offer_unavailable,
    };
  }
  // A new deck is made from its outline, whether or not the chat has a simpledoc (its rows name the parts they draw on).
  // Without an outline there is no deck to offer: Moe agrees one with the analyst first.
  if (input.format === "pptx" && !input.hints?.edit) {
    if (!input.hints?.outline?.length || !svc.deckSources)
      return { status: 422, error: "outline_needed", message: refusals().outline_needed };
    return createChatSlidesOffer(svc, input);
  }
  // A change to slides made earlier, in a chat with no simpledoc.
  if (input.format === "pptx" && !input.documentId) return createChatSlidesOffer(svc, input);
  // No report and no format asked: a file from the chat (Excel), when this server makes one.
  if (!input.documentId) {
    if (!input.format && isChatFormat("xlsx")) return createChatOffer(svc, input, "xlsx");
    return { status: 422, error: "no_report", message: refusals().no_report };
  }
  const documentId = input.documentId;
  const report = await svc.loadReport(documentId);
  const snapshot = report ? snapshotOf(documentId, report, svc.now()) : null;
  const format = offerFormat(snapshot, input.format);
  if (isChatFormat(format)) return createChatOffer(svc, input, format);
  // The aim suggests slides: a deck is offered only from its outline, never from the simpledoc alone.
  if (format === "pptx" && !input.hints?.edit) {
    if (!input.hints?.outline?.length || !svc.deckSources)
      return { status: 422, error: "outline_needed", message: refusals().outline_needed };
    return createChatSlidesOffer(svc, input);
  }
  // A Word brief of a length ("about 400 words"): a model writes it, so the offer is priced (and capped) for that call.
  // Asked in pages ("a 2-page brief", 3.5.19): that many pages' words, and the pages kept for the check.
  const wanted = format === "docx" ? lengthAsked(input.request?.what) : null;
  const hints: FileHints | undefined = wanted
    ? { ...input.hints, words: wanted.words, ...(wanted.pages ? { pages: wanted.pages } : {}) }
    : input.hints;
  const [balance, running] = await Promise.all([
    svc.balance(input.workspaceId),
    svc.store.isRunning(documentId, format),
  ]);
  const agent = agentFor(format)!;
  const priced = await priceOf(svc, agent, snapshot, hints, input.tier);
  const built = buildOffer({
    ...(hints ? { hints } : {}),
    ...(input.tier ? { tier: input.tier } : {}),
    offerId: randomUUID(),
    threadId: input.threadId,
    documentId,
    snapshot,
    format,
    price: () => priced.quoteUsd,
    balanceUsd: balance.balanceUsd,
    balanceEnforced: balance.enforced,
    running,
  });
  const rec = await svc.store.insertOffer({
    id: built.offerId,
    kind: "offer",
    tier: input.tier ?? DEFAULT_TIER,
    workspaceId: input.workspaceId,
    userId: input.userId,
    threadId: input.threadId,
    documentId,
    format,
    status: "open",
    estimateUsd: built.estimateUsd,
    quoteUsd: built.quoteUsd,
    detail: {
      documentTitle: built.documentTitle,
      // Slides: the title field starts as Moe's title, else the simpledoc's name. A change to slides made earlier has none.
      ...(format === "pptx" && !hints?.edit
        ? { title: deckTitleOf(hints) ?? built.documentTitle }
        : {}),
      units: built.units,
      questions: built.questions,
      ...noteOf(
        [built.note, moesAssumptionNote(input.request)].filter(Boolean).join(" ") || undefined
      ),
      partsWithMaterial: built.partsWithMaterial,
      partsTotal: built.partsTotal,
      alternatives: built.alternatives,
      blocked: built.blocked,
      balanceUsd: built.balanceUsd,
      jobId: null,
      ...(hints ? { hints } : {}),
      // What the analyst asked for, in their words: a Word file reads its length from it ("about 400 words").
      ...(input.request?.what ? { request: keptRequest(input.request) } : {}),
    },
  });
  return toFileOffer(rec);
}

function snapshotOf(
  documentId: string,
  report: { title: string; json: unknown },
  now: Date
): ReportSnapshot {
  return takeSnapshot({
    documentId,
    fallbackTitle: report.title.replace(/\.simpledoc$/i, ""),
    json: (report.json ?? null) as never,
    takenAt: now.toISOString(),
  });
}

/* ───────────────────────── the start ───────────────────────── */

/** The analyst's answers, kept to the offer's questions: a listed option, or their own words. */
function cleanAnswers(
  questions: OfferQuestion[],
  answers: Record<string, string>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const q of questions) {
    const given = answers[q.id]?.replace(/\s+/g, " ").trim().slice(0, 300);
    out[q.id] = given || q.picked;
  }
  return out;
}

/** The offer's hints with the analyst's answers on top (the reader they picked or typed). */
function hintsOf(
  hints: FileHints | undefined,
  answers: Record<string, string>
): FileHints | undefined {
  const reader = answers.reader?.trim();
  if (!hints && !reader) return undefined;
  return {
    ...hints,
    ...(reader ? { reader } : {}),
  };
}

/**
 * A deck's outline as the card keeps it: the stored rows named, by id and in the card's order, each with its title as
 * left (blank: the offer's; lib/card-kept.ts keptRows). The card can retitle, reorder and remove rows, never add one or
 * change what it draws on, so an unknown id is dropped. Held to the most one set holds. Absent `kept`: the offer's own
 * rows.
 */
export function keptOutline(
  stored: readonly DeckOutlineRow[],
  kept: DeckOutlineKept | undefined
): DeckOutlineRow[] {
  const byId = new Map(stored.map((r) => [r.id, r]));
  // A row the analyst retitled on the card has their answer to research's suggestion: the note no longer offers it.
  return outlineWithinCeiling(keptRows(stored, kept)).map((r) => {
    if (!r.retitled || r.title === byId.get(r.id)?.title) return r;
    const { retitled, note, ...rest } = r;
    const left = withoutRetitled(note, retitled);
    return { ...rest, ...(left ? { note: left } : {}) };
  });
}

/**
 * 3.5.16: a new deck long enough for its storyline (STORYLINE_FROM slides or more as its card keeps it), which only the
 * analyst whose chat made it and Moe edit; a colleague sees it.
 */
function storylineOf(o: Pick<FileOfferRecord, "detail">): boolean {
  if (!o.detail.outline || o.detail.hints?.edit) return false;
  return (
    deckCount(
      keptOutline(o.detail.outline, o.detail.kept?.outline),
      !!o.detail.hints?.sectionsAsked
    ) >= STORYLINE_FROM
  );
}

/**
 * A deck's title at Start: the title field as the analyst left it, else the offer's own. Null for anything that is not
 * a new deck (another format, or a change to slides made earlier: those have no title field).
 */
function startTitle(offer: FileOfferRecord, given: string | undefined): string | null {
  if (offer.format !== "pptx" || offer.detail.hints?.edit) return null;
  return cleanTitle(given) ?? cleanTitle(offer.detail.title);
}

/**
 * G2: a new deck's deck type at Start: as the card left it, else Moe's; only one the Bench offers (null otherwise: the
 * job then makes the default).
 */
function startDeckType(offer: FileOfferRecord, given: string | undefined): string | null {
  return (
    offeredDeckType(given)?.id ??
    offeredDeckType(offer.detail.kept?.deckType)?.id ??
    offeredDeckType(offer.detail.hints?.deckType)?.id ??
    null
  );
}

/**
 * G2: a new deck card's deck type line (simpleslides only): the type it is made as (the card's pick, else Moe's, else
 * the default), the types Change lists, and the line's words.
 */
function deckTypeOfOffer(
  o: FileOfferRecord
): Pick<FileOffer, "deckType" | "deckTypes" | "deckTypeWords" | "deckTypeSuggested"> {
  if (!simpleslidesOn()) return {};
  const choices = offeredDeckTypes();
  const now = deckTypeShown(o);
  if (!now || !choices.length) return {};
  const w = deckTypeLines();
  // A type Moe named after the card had one: shown as a suggestion until the analyst takes it (then it is the card's).
  const suggested = offeredDeckType(o.detail.hints?.deckTypeSuggested);
  return {
    deckType: now.id,
    deckTypes: choices,
    deckTypeWords: {
      label: w.label,
      change: w.change,
      close: w.close,
      suggests: w.suggests,
      use: w.use,
      keeps: w.keeps,
    },
    // A type the analyst picked on the card is theirs: Moe's other one is no longer put to them (live 23 Nov: Board
    // paper came back as a suggestion after the analyst had changed away from it).
    ...(suggested &&
    suggested.id !== now.id &&
    !o.detail.kept?.deckType &&
    !o.detail.hints?.deckTypePicked
      ? { deckTypeSuggested: suggested.id }
      : {}),
  };
}

/** The deck type a new deck's card shows: the analyst's pick on the card, else Moe's, else the default. */
const deckTypeShown = (o: Pick<FileOfferRecord, "detail">) =>
  offeredDeckType(o.detail.kept?.deckType) ??
  offeredDeckType(o.detail.hints?.deckType) ??
  resolveDeckType(null);

/**
 * Looks (S4): the look a new deck's card shows, in the order a deck's look is chosen (simpleslides/look-pick.ts): the
 * analyst's pick on the card, else Moe's, else the workspace's default (as it was when the card was offered), else the
 * deck type's `look` (the card's deck type, or the one given), else classic. The first one named decides; one no longer
 * offered draws classic.
 */
export function lookShown(o: Pick<FileOfferRecord, "detail">, deckType?: string | null): string {
  const deck = deckType ? resolveDeckType(deckType) : deckTypeShown(o);
  return firstLook([o.detail.kept?.look, o.detail.hints?.look, o.detail.defaultLook, deck?.look]);
}

/**
 * Looks (S4): a new deck's look at Start: the one the card showed at Start (the analyst's pick, as the web sends it),
 * else as lookShown chooses for the deck type it is made as. An id not offered now (unknown, removed) draws classic.
 */
export function startLook(
  offer: Pick<FileOfferRecord, "detail">,
  given: string | undefined,
  deckType: string | null
): string {
  return given?.trim() ? firstLook([given]) : lookShown(offer, deckType);
}

/**
 * Looks (S4): a new simpleslides deck card's look line: the look it is drawn in (lookShown), the looks the picker
 * offers, and a look Moe named that the card did not take (shown as a suggestion only the analyst accepts).
 */
function lookOfOffer(
  o: FileOfferRecord
): Pick<FileOffer, "look" | "looks" | "lookSuggested" | "lookWhy"> {
  if (!simpleslidesOn()) return {};
  const looks = offeredLooks();
  if (!looks.length) return {};
  const now = lookShown(o);
  const suggested = offeredLook(o.detail.hints?.lookSuggested);
  // A look the analyst picked on the card is theirs: Moe's other one is no longer put to them.
  const shownSuggested =
    suggested && suggested.id !== now && !o.detail.kept?.look ? suggested.id : null;
  const why = lookWhyOf(o, now, shownSuggested);
  return {
    look: now,
    looks,
    ...(shownSuggested ? { lookSuggested: shownSuggested } : {}),
    ...(why ? { lookWhy: why } : {}),
  };
}

/**
 * 3.5.5: Moe's reason for his look ("Editorial, for a LinkedIn audience"), with the look it is for: his suggestion when
 * the card shows one, else the card's own look when that is his (not the analyst's pick, the workspace's default or the
 * deck type's). Null when Moe gave no reason, or the look it was for is not on the card.
 */
export function lookWhyOf(
  o: Pick<FileOfferRecord, "detail">,
  now: string,
  suggested: string | null
): { look: string; why: string } | null {
  const h = o.detail.hints;
  const why = h?.lookWhy?.trim();
  if (!why) return null;
  if (suggested) return { look: suggested, why };
  const moes = offeredLook(h?.look)?.id;
  if (!moes || moes !== now || o.detail.kept?.look || h?.lookPicked) return null;
  return { look: now, why };
}

/**
 * Looks (S4): Moe never overrides the workspace's default look without asking. On a new card, a look Moe names that
 * is not the workspace's default is not the card's: it is shown as a suggestion the analyst can accept. A look carried
 * from the deck "Try again" makes again (`lookPicked`) stays. No default: Moe's look stands.
 */
export function lookAgainstDefault(hints: FileHints, defaultLook: string | null): FileHints {
  const moes = offeredLook(hints.look)?.id;
  if (!moes || !defaultLook || moes === defaultLook || hints.lookPicked || hints.lookAsked)
    return hints;
  const { look: _moes, ...rest } = hints;
  void _moes;
  return { ...rest, lookSuggested: moes };
}

/**
 * A new deck's card that replaces the chat's open new-deck card (the outline offered again after research, or after a
 * correction) keeps what that card settled (20 Nov; live decks 19 Nov):
 *  - its deck type: the one the open card showed (the analyst's Change, else Moe's first offer, else the default).
 *    It stays through research. A different type Moe names on the new call is kept beside it as a suggestion
 *    (`deckTypeSuggested`), which the card shows and only the analyst accepts. Before this the new call's type, or the
 *    default when it named none, silently became the card's ("General" turned into "Board paper").
 *  - its reader, when the new call names none: the reader does not vanish because Moe left it out the second time.
 * A reader Moe does name stands as he passed it: code cannot tell whose words are the analyst's; only the same reader in
 * other words (sameReader: "Board", "the board") keeps the words the open card showed. Anything else (the
 * rows, the title, the one sentence) is the new call's. With no open new-deck card, the hints as given.
 */
/**
 * The storyline the analyst signed off, when this call offers the researched card after it (23 Nov): the chat's open
 * card is a new deck's first outline (its sign-off is what starts the research) and this call's card is not one. Its
 * rows and one sentence as the analyst left them on the card. Null otherwise: a later card's titles are Moe's to
 * change when the analyst asks for it in the chat.
 */
export function signedOffOf(
  open: Pick<FileOfferRecord, "format" | "detail"> | undefined,
  hints: FileHints | undefined
): SignedOff | null {
  if (!open || open.format !== "pptx" || !open.detail.outline?.length) return null;
  if (!open.detail.hints?.firstOutline || open.detail.hints.edit) return null;
  if (!hints || hints.edit || hints.firstOutline) return null;
  return {
    rows: keptRows(open.detail.outline, open.detail.kept?.outline),
    thesis: oneLine(open.detail.kept?.thesis ?? open.detail.hints.thesis, ROW_TITLE_CHARS),
  };
}

/**
 * The one sentence of the new-deck card a new one replaces, as that card showed it (the analyst's, else Moe's), and
 * whether it is the analyst's: changed on that card, or carried to it as theirs (`thesisPicked`). Null with no such card.
 */
export function thesisOfOpen(
  open: Pick<FileOfferRecord, "format" | "detail"> | undefined
): OpenThesis | null {
  if (!open || open.format !== "pptx" || !open.detail.outline?.length || open.detail.hints?.edit)
    return null;
  const moes = oneLine(open.detail.hints?.thesis, ROW_TITLE_CHARS);
  const changed = oneLine(open.detail.kept?.thesis, ROW_TITLE_CHARS);
  if (changed && changed !== moes) return { thesis: changed, theirs: true, moes };
  return { thesis: moes, theirs: !!moes && !!open.detail.hints?.thesisPicked };
}

export function carriedHints(
  open: Pick<FileOfferRecord, "format" | "detail"> | undefined,
  hints: FileHints
): FileHints {
  if (!open || open.format !== "pptx" || !open.detail.outline || open.detail.hints?.edit)
    return hints;
  if (hints.edit) return hints;
  const {
    deckTypeSuggested: _unasked,
    look: _look,
    lookSuggested: _lookSuggested,
    lookPicked: _lookPicked,
    lookWhy: _lookWhy,
    ...out
  }: FileHints = { ...hints };
  void _lookWhy;
  void _unasked;
  void _look;
  void _lookSuggested;
  void _lookPicked;
  // The reader the analyst set on the open card (3.5.5), or on a card before it (28 Nov, walk S4: it held one card, then
  // research's call named the first reader again), is theirs: it stands over the new call's, on every later card. Else
  // Moe's, when the new call names none. Moe is told when his differs (make_file readerKept).
  const changed = oneLine(open.detail.kept?.reader, READER_CHARS);
  const reader = open.detail.hints?.reader;
  const theirs =
    changed ?? (open.detail.hints?.readerPicked ? oneLine(reader, READER_CHARS) : null);
  if (theirs) {
    out.reader = theirs;
    out.readerPicked = true;
  } else {
    delete out.readerPicked;
    // Moe's reader stands when he names none now, or names the same reader in other words (3.5.6: "Board" on the first
    // card, "The board" after research): the card keeps the words it showed, so the line never changes under the analyst.
    if (reader && (!out.reader || sameReader(out.reader, reader))) out.reader = reader;
  }
  Object.assign(out, carriedLook(open, hints));
  const shown = simpleslidesOn() ? deckTypeShown(open) : null;
  if (!shown) return out;
  const moes = offeredDeckType(hints.deckType);
  // The analyst picked the open card's type (on it, or on a card before it): it stays theirs, with no suggestion.
  const picked = !!open.detail.kept?.deckType || !!open.detail.hints?.deckTypePicked;
  return {
    ...out,
    deckType: shown.id,
    ...(picked ? { deckTypePicked: true as const } : {}),
    ...(moes && moes.id !== shown.id && !picked ? { deckTypeSuggested: moes.id } : {}),
  };
}

/**
 * Looks (S4): what a card that replaces the chat's open new-deck card keeps of its look, as for its deck type. The look
 * the analyst picked (on the open card, or on a card before it) stays theirs (`lookPicked`), and Moe's other look is
 * not put to them. A look Moe gave the open card stays through research; a different one he names now is a suggestion
 * the card shows (`lookSuggested`). When the open card showed no one's pick (the workspace's default, the deck type's,
 * classic), the new card shows the same, and Moe's look is a suggestion. Moe's look on this call is his `look`, or the
 * one already turned into a suggestion against the workspace's default (lookAgainstDefault).
 */
function carriedLook(
  open: Pick<FileOfferRecord, "detail">,
  hints: FileHints
): Pick<FileHints, "look" | "lookPicked" | "lookSuggested" | "lookWhy"> {
  const kept = offeredLook(open.detail.kept?.look)?.id;
  const given = kept ?? offeredLook(open.detail.hints?.look)?.id;
  const picked = !!kept || !!open.detail.hints?.lookPicked;
  const moes = offeredLook(hints.look ?? hints.lookSuggested)?.id;
  const shown = lookShown(open);
  // The analyst asked for this look in the chat (their template): it is the card's, unless they picked one on a card.
  if (hints.lookAsked && moes && !picked)
    return { look: moes, ...(hints.lookWhy ? { lookWhy: hints.lookWhy } : {}) };
  const suggests = !!moes && moes !== shown && (!picked || !!hints.lookAsked);
  // 3.5.5: Moe's reason stays with the look it is for: his new suggestion's, else the look his open card gave.
  const why = suggests
    ? hints.lookWhy
    : moes && moes === given
      ? (hints.lookWhy ?? open.detail.hints?.lookWhy)
      : open.detail.hints?.lookWhy;
  return {
    ...(given ? { look: given } : {}),
    ...(picked ? { lookPicked: true as const } : {}),
    // A template the analyst asked for in the chat is still put to them beside the look they picked (Looks S7).
    ...(suggests ? { lookSuggested: moes } : {}),
    ...(why ? { lookWhy: why } : {}),
  };
}

/**
 * A new deck's one sentence at Start (S6): as the card left it, else the offer's (Moe's `thesis`); null when neither has
 * one. Blank on the card keeps the offer's, as the title field does.
 */
function startThesis(offer: FileOfferRecord, given: string | undefined): string | null {
  const one = (t: string | undefined) =>
    (t ?? "").replace(/\s+/g, " ").trim().slice(0, 300) || null;
  return one(given) ?? one(offer.detail.hints?.thesis);
}

/**
 * A deck of SIGN_OFF_SLIDES or more at the count answered: the 422 unless the analyst accepted the cap the server works
 * out for that count (the client's own number is only compared, never trusted); else the cap to run the job under.
 * Null for anything smaller or any other file: nothing changes there and no price is involved.
 */
async function signOffGate(
  svc: Pick<FileServices, "price">,
  offer: FileOfferRecord,
  outline: DeckOutlineRow[] | null,
  acceptCapUsd: number | undefined
): Promise<Refusal | { signedCapUsd: number } | null> {
  if (offer.format !== "pptx" || !outline) return null;
  // The count is the outline's rows as kept at Start, plus the cover.
  const slides = deckCount(outline, !!offer.detail.hints?.sectionsAsked);
  if (!signOffFor(slides)) return null;
  const signOff = signOffFor(slides, await marginFactorOf(svc), offer.tier)!;
  if (acceptCapUsd === undefined || Math.abs(acceptCapUsd - signOff.capUsd) > 0.001)
    return {
      status: 422,
      error: "sign_off_required",
      message: signOffLine(),
      extra: { signOff },
    };
  return { signedCapUsd: signOff.capUsd };
}

type StartRequest = {
  userId: string;
  answers: Record<string, string>;
  onlyPartsWithMaterial: boolean;
  /** Slides: the title field as the card shows it at Start (blank: the offer's). */
  title?: string;
  /** A new deck: the look the card showed (the offer's own when absent; an id nothing knows draws classic). */
  look?: string;
  /** A new deck: the outline rows the analyst kept on the card, by id, in order (absent: the offer's own). */
  outline?: DeckOutlineKept;
  /** A new deck: the one sentence as the card shows it at Start, maybe edited (blank: the offer's; S6). */
  thesis?: string;
  /** G2, a new deck: the deck type the card shows at Start (absent: the card's saved one, else Moe's). */
  deckType?: string;
  /**
   * A new deck: the card's saved version the analyst saw. Another is refused `card_changed` (someone changed the card
   * since). Absent (a client from before the card's saves, the bench): no check.
   */
  cardVersion?: number;
  /** The cap the analyst signed off, for a deck of SIGN_OFF_SLIDES or more. */
  acceptCapUsd?: number;
};

/**
 * Starts a job from an offer. `userId` is the analyst who clicked: the gate, the job and the charge are theirs. A Start
 * that is refused goes on the offer's record (the Moe bench): what was asked and which check refused it.
 */
export async function startJob(
  svc: FileServices,
  offerId: string,
  request: StartRequest
): Promise<FileJob | Refusal> {
  const out = await startJobNow(svc, offerId, request);
  if (svc.record?.on() && "error" in out) {
    const offer = await svc.store.getOffer(offerId).catch(() => null);
    if (offer) {
      const orec = await openRecord(svc.record, {
        scope: "offer",
        runId: offer.threadId,
        workspaceId: offer.workspaceId,
        format: offer.format,
        jobId: offer.id,
        parentJobId: null,
        forRoundId: null,
        messageId: null,
      });
      if (orec.enabled) {
        orec.done("file", "offer.start refused", {
          input: {
            toolArgs: clipValue({
              answers: request.answers,
              onlyPartsWithMaterial: request.onlyPartsWithMaterial,
              outline: request.outline ?? null,
              acceptCapUsd: request.acceptCapUsd ?? null,
            }),
          },
          output: {
            toolResult: { status: out.status, error: out.error, message: out.message },
            decision: { guard: out.error, verdict: "refused", why: out.message },
            offerStatus: offer.status,
            instance: instanceName(),
          },
        });
        void orec.finish();
      }
    }
  }
  return out;
}

async function startJobNow(
  svc: FileServices,
  offerId: string,
  request: StartRequest
): Promise<FileJob | Refusal> {
  const offer = await svc.store.getOffer(offerId);
  if (!offer) return { status: 404, error: "offer_not_found", message: refusals().offer_gone };
  // A declined offer starts nothing ("Not now", or the chat was rolled back past it): Moe offers again on request. Nor
  // does one a newer, different card replaced (C4b): the newer card is the one to start.
  if (offer.status === "declined" || offer.status === "replaced")
    return {
      status: 409,
      error: "offer_closed",
      message: refusals().offer_closed,
    };
  // An Excel offer stored where this server has no box: refused before the material is read or anything is charged.
  const noBox = noBoxRefusal(offer.format);
  if (noBox) return noBox;
  // At most two files at a time for one analyst: the next waits, in plain words (C3).
  if ((await svc.store.countRunning(request.userId)) >= maxRunningFiles())
    return {
      status: 409,
      error: "too_many_files",
      message: refusals().too_many_files,
    };
  // Excel is made from the chat now, including an offer made before the switch (from the answer it sits under).
  if (isChatFormat(offer.format)) return startChatJob(svc, offer, request.userId);
  // A change to slides made earlier (decks S4).
  if (offer.format === "pptx" && offer.detail.hints?.edit)
    return startDeckEditJob(svc, offer, request.userId);
  // A new deck: the outline as the card kept it, held to the most one set holds (rows plus the cover). Read before
  // anything else, because the count is the rows. A deck offer from before the outline has none: Moe offers again.
  const deck = offer.format === "pptx" && !offer.detail.hints?.edit;
  if (deck && !offer.detail.outline)
    return { status: 409, error: "offer_closed", message: refusals().offer_closed };
  // The card changed since this screen read it (another tab, someone else in the chat): nothing starts from what it
  // showed; the card is read again (the web does so on this error) and Start is pressed on what it shows now.
  const kept = deck ? offer.detail.kept : undefined;
  if (deck && request.cardVersion !== undefined && request.cardVersion !== (kept?.v ?? 0))
    return { status: 409, error: "card_changed", message: refusals().card_changed };
  // The card as the analyst left it: the rows, title and one sentence the Start sends, else the card's saved edits
  // (saveCard), else Moe's.
  const outline = deck
    ? keptOutline(offer.detail.outline!, request.outline ?? kept?.outline)
    : null;
  if (outline && !outline.length)
    return { status: 422, error: "outline_empty", message: refusals().outline_empty };
  const asKept: StartRequest = deck
    ? {
        ...request,
        ...(request.title === undefined && kept?.title ? { title: kept.title } : {}),
        ...(request.thesis === undefined && kept?.thesis ? { thesis: kept.thesis } : {}),
        ...(request.deckType === undefined && kept?.deckType ? { deckType: kept.deckType } : {}),
        ...(request.look === undefined && kept?.look ? { look: kept.look } : {}),
        // 3.5.5: the reader as changed on the card, when Start sends none of its own.
        ...(!request.answers.reader?.trim() && kept?.reader
          ? { answers: { ...request.answers, reader: kept.reader } }
          : {}),
      }
    : request;
  // A big deck is signed off before anything is read, priced or gated.
  const signed = await signOffGate(svc, offer, outline, request.acceptCapUsd);
  if (signed && "status" in signed) return signed;
  if (offer.format === "pptx" && (outline || offer.detail.fromChat))
    return startChatSlidesJob(svc, offer, asKept, outline, signed?.signedCapUsd);
  const agent = agentFor(offer.format);
  if (!agent)
    return {
      status: 422,
      error: "format_unavailable",
      message: refusals().start_unavailable,
    };
  const report = offer.documentId ? await svc.loadReport(offer.documentId) : null;
  if (!report || !offer.documentId)
    return {
      status: 422,
      error: "no_report",
      message: reportNotFound(),
    };
  const now = svc.now();
  const reportId = offer.documentId;
  const snapshot = snapshotOf(reportId, report, now);
  const briefing = await withCitedPages(
    svc,
    offer,
    briefingOf(snapshot, { skipEmptyParts: agent.skipsEmptyParts })
  );

  // The analyst's answers (a slide count) price the file as made.
  const length = offer.format === "docx" ? lengthAsked(offer.detail.request?.what) : null;
  const asked = length?.words ?? null;
  const answered = hintsOf(offer.detail.hints, request.answers);
  const hints: FileHints | undefined = length
    ? { ...answered, words: length.words, ...(length.pages ? { pages: length.pages } : {}) }
    : answered;
  // The report may have grown or shrunk since the offer: count, price and gate again.
  const { estimateUsd, ...priced } = await priceOf(svc, agent, snapshot, hints, offer.tier);
  const short = blockedReason(agent, {
    words: floorWords(agent, briefing),
    quoteUsd: priced.quoteUsd,
    balanceUsd: null,
    balanceEnforced: false,
    running: false,
  });
  if (short) return { status: 422, error: short.reason, message: short.text };
  const withMaterial = snapshot.parts.filter((p) => p.hasMaterial).length;
  if (
    agent.skipsEmptyParts &&
    withMaterial < snapshot.parts.length &&
    !request.onlyPartsWithMaterial
  )
    return {
      status: 422,
      error: "parts_to_come",
      message: partsToComeText(agent, withMaterial, snapshot.parts.length),
    };
  if (await svc.store.isRunning(reportId, offer.format))
    return {
      status: 409,
      error: "running",
      message: blockedReason(agent, {
        words: floorWords(agent, briefing),
        quoteUsd: 0,
        balanceUsd: null,
        balanceEnforced: false,
        running: true,
      })!.text,
    };
  const refused = await gateOrRefuse(
    svc,
    priced,
    offer.workspaceId,
    (balanceUsd) =>
      blockedReason(agent, {
        words: floorWords(agent, briefing),
        quoteUsd: priced.quoteUsd,
        balanceUsd,
        balanceEnforced: true,
        running: false,
      })?.text ?? null
  );
  if (refused) return refused;

  const answers = cleanAnswers(offer.detail.questions, request.answers);
  if (hints?.edit) answers.edit = JSON.stringify(hints.edit);
  // Slides: the title field as the analyst left it at Start, else the offer's.
  const title = startTitle(offer, request.title);
  if (title) answers.title = title;
  // A Word brief of a length ("about 400 words"): the analyst's words, as Moe passed them on.
  if (asked) answers.words = String(asked);
  // Asked in pages, the file must fit them; asked for a brief with no length, it still opens on its Summary (3.5.19).
  if (length?.pages) answers.pages = String(length.pages);
  if (offer.format === "docx" && asksBrief(offer.detail.request?.what)) answers.summary = "1";
  const jobId = randomUUID();
  const inserted = await svc.store.insertJob({
    id: jobId,
    kind: "job",
    tier: offer.tier,
    offerId: offer.id,
    workspaceId: offer.workspaceId,
    userId: request.userId,
    threadId: offer.threadId,
    documentId: offer.documentId,
    format: offer.format,
    status: "running",
    stepIndex: 0,
    estimateUsd,
    quoteUsd: priced.quoteUsd,
    spentUsd: 0,
    chargedUsd: 0,
    resultDocumentId: null,
    snapshotPath: null,
    snapshotAt: now,
    stopRequested: false,
    heartbeatAt: now,
    finishedAt: null,
    detail: {
      title: title ?? snapshot.title,
      steps: agent.steps,
      answers,
      onlyPartsWithMaterial: request.onlyPartsWithMaterial,
      units: null,
      flags: [],
      fileName: null,
      summary: null,
      endedNote: null,
      spendBySteps: [],
      trace: [],
      content: jobContentOf(currentScope() ?? liveScope()),
      ...(signed ? { signedCapUsd: signed.signedCapUsd } : {}),
    },
  });
  if (inserted === "running")
    return {
      status: 409,
      error: "running",
      message: blockedReason(agent, {
        words: 0,
        quoteUsd: 0,
        balanceUsd: null,
        balanceEnforced: false,
        running: true,
      })!.text,
    };
  await svc.store.updateOffer(offer.id, { status: "started", detail: { jobId } });

  // The copy of the report the file is made from, kept with the job.
  const snapshotPath = `workspaces/${offer.workspaceId}/file-jobs/${jobId}/snapshot.json`;
  try {
    await svc.putFile(snapshotPath, Buffer.from(JSON.stringify(snapshot)), "application/json");
    await svc.store.updateJob(jobId, { snapshotPath }, false);
    inserted.snapshotPath = snapshotPath;
  } catch (err) {
    svc.log.warn({ err, jobId }, "file job: the snapshot could not be saved");
  }

  // Not awaited: the file outlives this request and reports through its row.
  void runRecorded(
    svc,
    {
      steps: agent.steps,
      noun: agent.noun,
      leftOut: briefing.leftOut,
      make: (deps) => agent.make(briefing, answers, deps),
    },
    inserted,
    { offer, asked: request.answers, material: () => reportMaterial(briefing) }
  );
  return toFileJob(inserted, null);
}

/**
 * A company's gate refusal in words (launch A-N5): the shared balance isn't set up, or the company pool is empty. A
 * member is told which admin to ask; an admin where to fix it. Null for a personal balance.
 */
function companyGateWords(body: Record<string, unknown>): string | null {
  if (body.scope !== "org") return null;
  const refusal = {
    role: body.role === "admin" ? ("admin" as const) : ("member" as const),
    admins: Array.isArray(body.admins)
      ? body.admins.filter((a): a is string => typeof a === "string")
      : [],
  };
  if (body.error === ORG_BALANCE_NOT_SET_UP)
    return orgRefusalWords(refusal, "not_set_up", "so this file can't be made yet");
  if (body.error === "out_of_budget")
    return orgRefusalWords(refusal, "empty", "so this file can't be made yet");
  return null;
}

/**
 * The credit gate before anything is spent: null when it passes, else the 402 in plain words. No price: a file's cost
 * is said once it is made.
 */
async function gateOrRefuse(
  svc: FileServices,
  priced: { quoteUsd: number; credits: number },
  workspaceId: string,
  lowBalanceText: (balanceUsd: number) => string | null
): Promise<Refusal | null> {
  if (priced.credits <= 0) return null;
  const gate = await svc.gate(priced.credits, workspaceId);
  if (gate.ok) return null;
  if (gate.body.error === "billing_unavailable")
    return {
      status: 503,
      error: "billing_unavailable",
      message: String(gate.body.message ?? ""),
      extra: gate.body,
    };
  const balance = await svc
    .balance(workspaceId)
    .catch(() => ({ balanceUsd: null, enforced: true }));
  const message = balance.balanceUsd !== null ? lowBalanceText(balance.balanceUsd) : null;
  const error = String(gate.body.error ?? "out_of_budget");
  // K6 — in a workspace with more than one person, whose balance is empty (copy:collab.LINES ws_empty / me_empty).
  const teamLine =
    typeof gate.body.message === "string" && gate.body.line ? gate.body.message : null;
  return {
    status: 402,
    error,
    message:
      teamLine ??
      companyGateWords(gate.body) ??
      (error === "out_of_budget" ? message : null) ??
      balanceTooLow(),
    extra: gate.body,
  };
}

const CHAT_RUNNING = "This spreadsheet is already being made. Its card shows how far it has got.";
const CHAT_SLIDES_RUNNING =
  "These slides are already being made. Their card shows how far they have got.";
/** A file from the chat already being made from this option (copy:jobs.RUNNING), read per refusal. */
const runningLines = defineTable("copy:jobs.RUNNING", {
  spreadsheet: CHAT_RUNNING,
  slides: CHAT_SLIDES_RUNNING,
});
/** A file from the chat this server can't make (copy:jobs.NOT_ON_SERVER), read per refusal. */
const notOnServer = defineTable("copy:jobs.NOT_ON_SERVER", {
  spreadsheet: "Spreadsheets can't be made on this server yet.",
  slides: "Slides from the chat can't be made on this server yet.",
});

/**
 * Starts a file made from the chat. No report: the material is read when the job runs. Its estimate is priced again
 * and gated. One running job per offer (a partial unique index): a double click makes one job and one charge.
 */
async function startChatJob(
  svc: FileServices,
  offer: FileOfferRecord,
  userId: string
): Promise<FileJob | Refusal> {
  if (!svc.maker || !svc.material)
    return {
      status: 422,
      error: "format_unavailable",
      message: notOnServer().spreadsheet,
    };
  const tier = asTier(offer.tier) ?? DEFAULT_TIER;
  const capUsd = makerLimitsOf(tier).capUsd;
  const estimateUsd = typicalCostUsd(modelFor(tier, "maker"));
  const priced = await svc.price(estimateUsd);
  const refused = await gateOrRefuse(svc, priced, offer.workspaceId, (balanceUsd) =>
    lowBalance(balanceUsd, "this spreadsheet")
  );
  if (refused) return refused;
  const request: MakerRequest = offer.detail.request ?? {
    // An Excel offer made before files came from the chat: the answer it sits under, as a workbook.
    what: "An XLSX workbook of this answer: its figures and tables, each with its source.",
  };
  const now = svc.now();
  const jobId = randomUUID();
  const title = offer.detail.documentTitle || chatFileTitle(request.what);
  // "Build a working model" as a simplesheet (setting:sheets.simplesheets, read once here); off, today's workbook.
  const simplesheet = offer.format === "xlsx" && simplesheetsOn();
  const inserted = await svc.store.insertJob({
    id: jobId,
    kind: "job",
    tier: offer.tier,
    offerId: offer.id,
    workspaceId: offer.workspaceId,
    userId,
    threadId: offer.threadId,
    documentId: offer.documentId,
    format: offer.format,
    status: "running",
    stepIndex: 0,
    estimateUsd,
    quoteUsd: priced.quoteUsd,
    spentUsd: 0,
    chargedUsd: 0,
    resultDocumentId: null,
    snapshotPath: null,
    snapshotAt: now,
    stopRequested: false,
    heartbeatAt: now,
    finishedAt: null,
    detail: {
      title,
      steps: MAKER_STEPS,
      answers: simplesheet ? { sheet: "simplesheet" } : {},
      onlyPartsWithMaterial: false,
      units: null,
      flags: [],
      fileName: null,
      summary: null,
      endedNote: null,
      spendBySteps: [],
      trace: [],
      content: jobContentOf(currentScope() ?? liveScope()),
      capUsd,
      result: null,
    },
  });
  if (inserted === "running")
    return { status: 409, error: "running", message: runningLines().spreadsheet };
  await svc.store.updateOffer(offer.id, { status: "started", detail: { jobId } });
  const maker = svc.maker;
  const material = svc.material;
  void runRecorded(
    svc,
    {
      steps: MAKER_STEPS,
      noun: "spreadsheet",
      leftOut: [],
      make: (deps) =>
        makeChatFile({
          format: offer.format as "xlsx",
          request,
          title,
          material: (signal) => keptMaterial(() => material(offer, signal)),
          maker: deps.fallback ? { ...maker, chat: deps.fallback.chat(maker.chat) } : maker,
          deps,
          capUsd,
          log: (msg, obj) => svc.log.info(obj ?? {}, msg),
          ...(simplesheet ? { simplesheet: true } : {}),
        }),
    },
    inserted,
    { offer, asked: {} }
  );
  return toFileJob(inserted, null);
}

/**
 * Starts slides from the chat: a new deck from the outline the analyst kept (decks S2), or a change to slides made
 * earlier. A deck's rows are read again by code (no spend) and a row with nothing to draw on is refused in plain words;
 * then the estimate is priced again for the count (rows plus the cover) and gated. One running job per offer (a
 * partial unique index): one job, one charge.
 */
async function startChatSlidesJob(
  svc: FileServices,
  offer: FileOfferRecord,
  request: {
    userId: string;
    answers: Record<string, string>;
    title?: string;
    look?: string;
    thesis?: string;
    deckType?: string;
  },
  outline: DeckOutlineRow[] | null,
  signedCapUsd?: number
): Promise<FileJob | Refusal> {
  if (outline && !svc.deckSources)
    return {
      status: 422,
      error: "format_unavailable",
      message: notOnServer().slides,
    };
  // The title field as the analyst left it at Start, else the offer's; never the request's words.
  const titled = startTitle(offer, request.title);
  const title =
    titled ??
    (offer.detail.documentTitle || storylineName(offer.detail.hints) || DECK_TITLE_FALLBACK);
  const deckDocumentId = offer.detail.deckDocumentId ?? null;
  if (outline) {
    // What each kept row draws on, as the chat and the simpledoc hold it now (as the offer saw the chat).
    const { rows: now } = await cardRowsNow(svc, offer, outline, title);
    // A first outline is not researched yet: a row of it that names nothing is research to do, never a slide in words.
    const first = !!offer.detail.hints?.firstOutline;
    const flagged = outline.findIndex(
      (r, i) => r.flag || now[i]?.flag || (first && nothingNamedFlag(r.from))
    );
    if (flagged >= 0)
      return {
        status: 422,
        error: "outline_flagged",
        message: fill(refusals().outline_flagged, { n: String(flagged + 2) }),
      };
  }
  const hints = hintsOf(
    outline ? { ...offer.detail.hints, outline } : offer.detail.hints,
    request.answers
  );
  const quote = chatSlidesQuote(hints, offer.tier);
  const priced = await svc.price(quote.usd);
  const refused = await gateOrRefuse(svc, priced, offer.workspaceId, (balanceUsd) =>
    lowBalance(balanceUsd, "these slides")
  );
  if (refused) return refused;
  // A new deck the analyst did not sign off (under SIGN_OFF_SLIDES): the cap its card showed for these rows, which Make
  // accepted, is the most it is charged.
  const shownCapUsd =
    outline && !hints?.edit && signedCapUsd === undefined
      ? (await signOffOfCount(svc, deckCount(outline, !!hints?.sectionsAsked), offer.tier))?.capUsd
      : undefined;
  // simpleslides (slice 1): a new deck from its outline is made as HTML pages when the Bench switch is on. Read once,
  // here; a change to a deck made earlier is always the .pptx path.
  const simple = !!outline && !hints?.edit && simpleslidesOn();
  const answers = cleanAnswers(offer.detail.questions, request.answers);
  // 3.5.5: a new deck's reader goes to the job (and its plan) as the card left it, even on a card offered with none.
  const reader = outline && !hints?.edit ? oneLine(hints?.reader, READER_CHARS) : null;
  if (reader) answers.reader = reader;
  if (hints?.edit) answers.edit = JSON.stringify(hints.edit);
  if (simple) {
    answers.deck = "simpleslides";
    // About how long it takes, fixed at the start (the card's time left reads it): its slides, the cover included.
    // 3.5.16: a long deck's openers and summary are pages too (deckCount).
    answers.expectMs = String(
      simpleslidesExpectedMs(deckCount(outline ?? [], !!hints?.sectionsAsked), lookTimeMs())
    );
    // CTO 5 Dec: the analyst asked for sections, so the maker adds the openers and summary at any length.
    if (hints?.sectionsAsked) answers.sections = "1";
  }
  const steps = simple
    ? simpleslidesSteps(outline ? deckCount(outline, !!hints?.sectionsAsked) - 1 : undefined)
    : SLIDE_STEPS;
  if (titled) answers.title = titled;
  // A new deck's one sentence, as the card left it, else Moe's: the cover's subtitle (S6). None: the cover as today.
  const thesis = outline ? startThesis(offer, request.thesis) : null;
  if (thesis) answers.thesis = thesis;
  // 28 Nov: the sentence is the analyst's (changed on the card, or carried as theirs): the planner keeps their words.
  if (thesis && (offer.detail.hints?.thesisPicked || thesis !== startThesis(offer, undefined)))
    answers.thesis_own = "1";
  // G2: a new simpleslides deck's deck type, as the card left it, else Moe's (an id the Bench no longer offers is left
  // out: the job then makes the default deck type).
  const deckType = simple ? startDeckType(offer, request.deckType) : null;
  if (deckType) answers.deck_type = deckType;
  // A new deck: the look it is drawn in. Looks (S4), a simpleslides deck: the analyst's pick, else Moe's, else the
  // workspace's default, else its deck type's, else classic (startLook; an id no longer offered draws classic). A deck
  // made the older way: as the card carried it, else the offer's; an unknown one draws classic.
  if (outline)
    answers.look = simple
      ? startLook(offer, request.look, deckType)
      : lookOf(request.look ?? offer.detail.look);
  // Lab template-reader: genre skill draft on the offer survives Research; forward into this Make only.
  // skillClear (lab OFF) never forwards a skill, even if a stale hint somehow still held one.
  {
    const clear = offer.detail.hints?.skillClear === true;
    if (clear) answers.skillClear = "1";
    const skill = !clear ? offer.detail.hints?.skillMarkdown?.trim() : undefined;
    if (skill) answers.skillMarkdown = skill.slice(0, SKILL_MARKDOWN_MAX);
  }
  // Lab: one template record + optional force arm ride answers into Make (never rebuild mid-job).
  {
    const labTemplate = capLabTemplate(offer.detail.hints?.labTemplate);
    if (labTemplate) {
      const raw = JSON.stringify(labTemplate);
      if (raw.length <= LAB_TEMPLATE_MAX) answers.labTemplate = raw;
    }
    if (offer.detail.hints?.labForceLayout === true) answers.labForceLayout = "1";
  }
  // The rows the deck is made from, as kept: each slide's title and what it draws on (OutlineIn).
  // A row the analyst retitled on the card is marked, so the build names any change to its title (sprint B).
  // Lab layout fields live on hints.outline (DeckOutlineRow has none): reattach by row index.
  const moeTitle = new Map((offer.detail.outline ?? []).map((r) => [r.id, r.title]));
  const hintRows = offer.detail.hints?.outline ?? [];
  if (outline)
    answers.outline = JSON.stringify(
      outline.map((r, i): OutlineIn => {
        const lab = hintRows[i];
        return {
          title: r.title,
          from: r.from,
          // The row's kind of point goes with it, so "Try again" keeps it (S6).
          ...(r.message ? { message: r.message } : {}),
          // 3.5.16: and its section, so the maker opens it and "Try again" keeps it.
          ...(r.section ? { section: r.section } : {}),
          // 28 Nov: or one the analyst wrote on an earlier card, carried here as theirs (`typed`).
          ...(r.typed || (moeTitle.has(r.id) && moeTitle.get(r.id) !== r.title)
            ? { signed: true as const }
            : {}),
          ...(lab?.labSkeleton ? { labSkeleton: lab.labSkeleton } : {}),
          ...(lab?.labBlocks?.length ? { labBlocks: lab.labBlocks } : {}),
          ...(lab?.labNeeds?.trim() ? { labNeeds: lab.labNeeds.trim() } : {}),
        };
      })
    );
  const now = svc.now();
  const jobId = randomUUID();
  const inserted = await svc.store.insertJob({
    id: jobId,
    kind: "job",
    tier: offer.tier,
    offerId: offer.id,
    workspaceId: offer.workspaceId,
    userId: request.userId,
    threadId: offer.threadId,
    documentId: offer.documentId,
    format: "pptx",
    status: "running",
    stepIndex: 0,
    estimateUsd: quote.usd,
    quoteUsd: priced.quoteUsd,
    spentUsd: 0,
    chargedUsd: 0,
    resultDocumentId: null,
    snapshotPath: null,
    snapshotAt: now,
    stopRequested: false,
    heartbeatAt: now,
    finishedAt: null,
    detail: {
      title,
      steps,
      answers,
      onlyPartsWithMaterial: false,
      units: null,
      flags: [],
      fileName: null,
      summary: null,
      endedNote: null,
      spendBySteps: [],
      trace: [],
      content: jobContentOf(currentScope() ?? liveScope()),
      ...(signedCapUsd ? { signedCapUsd } : {}),
      ...(shownCapUsd !== undefined ? { shownCapUsd } : {}),
      ...(simple && outline ? { deckSlides: deckCount(outline, !!hints?.sectionsAsked) } : {}),
    },
  });
  if (inserted === "running")
    return { status: 409, error: "running", message: runningLines().slides };
  await svc.store.updateOffer(offer.id, { status: "started", detail: { jobId } });
  // Switch off: exactly today's maker; on: the simpleslides maker on the same material, card and charge rules.
  const makeDeck = simple ? makeSimpleSlidesFromChat : makeSlidesFromChat;
  void runRecorded(
    svc,
    {
      steps,
      noun: "slides",
      leftOut: [],
      make: (deps) =>
        makeDeck({
          title,
          sources: async () => {
            const jrec = currentCallRecord()?.rec ?? NOOP_TURN_RECORD;
            const startedAt = Date.now();
            const read = await deckRead(
              svc,
              { threadId: offer.threadId, documentId: deckDocumentId, offeredAt: offer.createdAt },
              cardAt(offer),
              filesNamed(outline ?? [])
            );
            recordMaterial(jrec, startedAt, {
              from: "outline",
              messages: read.messages.length,
              sources: read.sessionSources.length,
              simpledoc: read.report?.title ?? null,
              rows: answers.outline ? JSON.parse(answers.outline) : null,
            });
            return read;
          },
          answers,
          deps,
        }),
    },
    inserted,
    { offer, asked: request.answers }
  );
  return toFileJob(inserted, null);
}

/**
 * "Try again" under a deck that failed or stopped: the hints and request of the offer it was started from, with the
 * outline as Start kept it, so the new offer is the deck the analyst agreed. Null when that job is not a deck of this
 * chat (the new offer is then made as any other).
 */
export async function againHints(
  svc: FileServices,
  jobId: string,
  threadId: string
): Promise<{ hints: FileHints; request: MakerRequest | null; documentId: string | null } | null> {
  const job = await svc.store.getJob(jobId).catch(() => null);
  if (job && job.threadId === threadId && isChatFormat(job.format) && job.format !== "pptx")
    return againChatFile(svc, job);
  if (!job || job.threadId !== threadId || job.format !== "pptx") return null;
  const offer = await svc.store.getOffer(job.offerId).catch(() => null);
  // A change to slides made earlier: the same change again.
  if (offer?.detail.hints?.edit)
    return {
      hints: { edit: offer.detail.hints.edit },
      request: offer.detail.request ?? null,
      documentId: offer.documentId,
    };
  if (!offer?.detail.outline) return null;
  const outline = (() => {
    try {
      const rows = JSON.parse(job.detail.answers.outline ?? "null") as unknown;
      return Array.isArray(rows) ? (rows as OutlineIn[]) : null;
    } catch {
      return null;
    }
  })();
  const title = job.detail.answers.title ?? offer.detail.title;
  const reader = job.detail.answers.reader ?? offer.detail.hints?.reader;
  const thesis = job.detail.answers.thesis ?? offer.detail.hints?.thesis;
  const deckType = job.detail.answers.deck_type ?? offer.detail.hints?.deckType;
  const labTemplate = capLabTemplate(
    offer.detail.hints?.labTemplate ??
      (() => {
        try {
          return job.detail.answers.labTemplate
            ? JSON.parse(job.detail.answers.labTemplate)
            : undefined;
        } catch {
          return undefined;
        }
      })()
  );
  return {
    hints: {
      outline:
        outline ??
        offer.detail.outline.map(
          (r): OutlineIn => ({
            title: r.title,
            from: r.from,
            ...(r.message ? { message: r.message } : {}),
            ...(r.section ? { section: r.section } : {}),
          })
        ),
      ...(title ? { title } : {}),
      ...(reader ? { reader } : {}),
      ...(thesis ? { thesis } : {}),
      ...(deckType ? { deckType } : {}),
      // The look the first deck was drawn in. Looks (S4), on the HTML deck path: kept as the analyst's (Moe's or the
      // workspace's default never replace it).
      look: firstLook([job.detail.answers.look ?? offer.detail.look]),
      ...(simpleslidesOn() ? { lookPicked: true as const } : {}),
      ...(labTemplate ? { labTemplate } : {}),
      ...(job.detail.answers.labForceLayout === "1" || offer.detail.hints?.labForceLayout
        ? { labForceLayout: true as const }
        : {}),
      ...(job.detail.answers.skillClear === "1" || offer.detail.hints?.skillClear
        ? { skillClear: true as const }
        : {}),
      ...(job.detail.answers.skillMarkdown?.trim()
        ? { skillMarkdown: job.detail.answers.skillMarkdown.trim().slice(0, SKILL_MARKDOWN_MAX) }
        : offer.detail.hints?.skillMarkdown
          ? { skillMarkdown: offer.detail.hints.skillMarkdown }
          : {}),
    },
    request: offer.detail.request ?? null,
    documentId: offer.detail.deckDocumentId ?? null,
  };
}

/**
 * "Try again" under a spreadsheet that failed or stopped (walk 18 Nov: the new card was "Spreadsheet from the chat" with
 * no assumptions): the request of the offer the job was started from, whole (the analyst's words, the assumptions, the
 * figures from sources, the answers and uploads it names), and its title. Null when that offer can't be read.
 */
async function againChatFile(
  svc: FileServices,
  job: FileJobRecord
): Promise<{ hints: FileHints; request: MakerRequest | null; documentId: string | null } | null> {
  const offer = await svc.store.getOffer(job.offerId).catch(() => null);
  if (!offer?.detail.request) return null;
  const title = job.detail.title || offer.detail.documentTitle;
  return {
    hints: title ? { title } : {},
    request: offer.detail.request,
    documentId: offer.documentId,
  };
}

/**
 * "Try again" sent with no job (the web names the job for a deck only): the chat's newest job of a chat file's format,
 * when it failed or was stopped, is the one the button sits under. Null for a deck, a Word file, or when that job made
 * its file or is still running (nothing to try again).
 */
export async function againOfNewest(
  svc: FileServices,
  threadId: string,
  format: FileFormat | null | undefined
): Promise<{ hints: FileHints; request: MakerRequest | null; documentId: string | null } | null> {
  if (!format || format === "pptx" || !isChatFormat(format) || !svc.store.latestJob) return null;
  const job = await svc.store.latestJob(threadId, format).catch(() => null);
  if (!job || (job.status !== "failed" && job.status !== "stopped")) return null;
  return againChatFile(svc, job);
}

/* ───────────────────────── a change to slides made earlier (decks S4) ───────────────────────── */

/** A workspace file's id, as the documents table holds it. */
const FILE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The change card's refusals (copy:jobs.EDIT), read per refusal. */
const editRefusals = defineTable("copy:jobs.EDIT", {
  not_found: "That slides file isn't in this workspace any more, so there is nothing to change.",
  running: "Moe is already changing that file. Its card shows how far it has got.",
  polishing:
    "Moe is still polishing that deck. Start the change again once the deck's card says it's done. Nothing was charged.",
  unsaved:
    "The deck is open with changes that haven't saved yet. Close the editor or wait a moment, then start the change again.",
  card_changed:
    "The deck changed since this card was read. {{lines}} Nothing was charged: press Start again to go ahead.",
});

/**
 * The change card: "Change slides 2 and 7 of The Inference Market", each change in the analyst's words. Refused when
 * the file is gone or someone else has it checked out (Moe says so, in the check-out's words).
 */
async function createDeckEditOffer(
  svc: FileServices,
  input: OfferInput,
  given: DeckEdit
): Promise<PlacedOffer | Refusal> {
  const { edit, cut } = deckEditOf(given);
  if (!edit) return { status: 404, error: "file_not_found", message: editRefusals().not_found };
  // An id that is no file id (a title, "f1") is no deck: never asked of the database, whose id column would refuse it
  // and fail the turn. A read that fails is no deck either, so Moe still gets the list.
  const file =
    svc.fileOf && FILE_ID.test(edit.fileId)
      ? await svc.fileOf(input.workspaceId, edit.fileId).catch(() => null)
      : null;
  // Not a deck of this workspace (a simpledoc's id, a DOCX, an id from nowhere): no card, and Moe is given the chat's
  // decks to name instead (C3). The analyst's own line stays for a file that went before Start (startDeckEditJob).
  if (svc.fileOf && (!file || !DECK_FORMATS.has(file.format)))
    return {
      status: 404,
      error: "bad_file",
      message: editRefusals().not_found,
      fix: {
        of: "file",
        fileId: edit.fileId,
        decks: svc.decksOf
          ? await svc.decksOf(input.threadId, input.workspaceId, 5).catch(() => [])
          : [],
      },
    };
  // The new slides and the changes that name their material, read as outline rows (C3b): one that names nothing that
  // exists makes no card, and Moe is given what it can name instead; one with nothing usable behind it is flagged on the
  // card, and its button waits.
  if (edit.changes.some(readsMaterial) && !svc.deckSources)
    return { status: 422, error: "format_unavailable", message: notOnServer().slides };
  const adds = await addRows(
    svc,
    {
      threadId: input.threadId,
      documentId: input.documentId,
      offeredAt: null,
      title: file?.title ?? DECK_TITLE_FALLBACK,
    },
    edit.changes,
    { writing: !!input.answerToCome, filesRead: input.filesRead }
  );
  if (adds?.fix)
    return {
      status: 422,
      error: "bad_reference",
      message: refusals().outline_needed,
      fix: adds.fix,
    };
  const held = svc.heldBy ? await svc.heldBy(input.workspaceId, edit.fileId, input.userId) : null;
  if (held) return { status: 409, error: "checked_out", message: held };
  // Priced on the chat's tier, each new slide from the material it names: the job's start prices it the same way. A
  // simpleslides deck's pages are priced as its own pages are.
  const quote = quoteFor(
    edit,
    file?.format === "simpleslides",
    input.tier ?? DEFAULT_TIER,
    adds?.chars
  );
  const [balance, priced] = await Promise.all([
    svc.balance(input.workspaceId),
    svc.price(quote.usd),
  ]);
  const blocked: FileOffer["blocked"] =
    balance.enforced && balance.balanceUsd !== null && balance.balanceUsd < priced.quoteUsd
      ? { reason: "balance_low", text: lowBalance(balance.balanceUsd, "this change") }
      : null;
  return placeOffer(svc, {
    id: randomUUID(),
    kind: "offer",
    tier: input.tier ?? DEFAULT_TIER,
    workspaceId: input.workspaceId,
    userId: input.userId,
    threadId: input.threadId,
    documentId: null,
    format: "pptx",
    status: "open",
    estimateUsd: quote.usd,
    quoteUsd: priced.quoteUsd,
    detail: {
      // The deck's own name: the card says which file changes.
      documentTitle: (file?.title ?? "the slides").replace(/\.pptx$/i, ""),
      units: quote.units,
      // More changes asked than one card holds: the card says only the first are on it (a row was dropped).
      ...noteOf(
        cut.length || (input.hints?.changesAsked ?? 0) > edit.changes.length
          ? changesCutNote()
          : undefined
      ),
      questions: [],
      partsWithMaterial: 0,
      partsTotal: 0,
      alternatives: [],
      blocked,
      balanceUsd: balance.balanceUsd,
      jobId: null,
      request: keptRequest(input.request),
      fromChat: true,
      hints: { edit: { ...edit, changes: adds ? adds.changes : edit.changes.map(bare) } },
      ...(adds ? { deckDocumentId: input.documentId } : {}),
      ...(adds?.toCome ? { answerToCome: adds.toCome } : {}),
    },
  });
}

/** The formats a change to a deck can name: a .pptx Moe made, and a simpleslides deck. */
const DECK_FORMATS = new Set(["pptx", "simpleslides"]);

/** A change's quote: a .pptx deck's (pptx.ts editQuote), or a simpleslides deck's pages (change.ts simpleEditQuote). */
function quoteFor(
  edit: DeckEdit,
  simple: boolean,
  tier: Tier,
  addChars?: ReadonlyMap<number, number>
): { usd: number; units: string } {
  const pptx = editQuote(edit, tier, addChars);
  return simple ? simpleEditQuote(edit, pptx.units, tier) : pptx;
}

/**
 * Starts a change to slides made earlier: priced and gated, then the file is checked out for the job (in every
 * workspace) so the editor is view-only while Moe changes it; the job gives it back when it ends, however it ends.
 */
async function startDeckEditJob(
  svc: FileServices,
  offer: FileOfferRecord,
  userId: string
): Promise<FileJob | Refusal> {
  const edit = deckEditOf(offer.detail.hints?.edit).edit;
  if (!edit) return { status: 404, error: "file_not_found", message: editRefusals().not_found };
  // A new slide, and a change that names its material, is made from what it names (C3b; a change since 4 Nov): read
  // again as the offer saw the chat (cardChangesNow); one with nothing to draw on holds the start, as a flagged outline
  // row does.
  const deckDocumentId = offer.detail.deckDocumentId ?? null;
  const reading = edit.changes.some(readsMaterial);
  if (reading && !svc.deckSources)
    return { status: 422, error: "format_unavailable", message: notOnServer().slides };
  let addChars: Map<number, number> | undefined;
  let material: AddMaterial | null = null;
  if (reading) {
    const now = await cardChangesNow(svc, offer, edit.changes);
    const at = edit.changes.findIndex(
      (c, i) => readsMaterial(c) && (c.flag || now?.changes[i]?.flag)
    );
    const flagged = edit.changes[at];
    if (flagged)
      return {
        status: 422,
        error: "change_flagged",
        message:
          flagged.kind === "add"
            ? fill(refusals().change_flagged, { n: String(flagged.slide) })
            : fill(refusals().slide_flagged, {
                n: String(flagged.slide),
                why: (now?.changes[at]?.flag ?? flagged.flag)!,
              }),
      };
    addChars = now?.chars;
    material = now?.material ?? null;
  }
  // A simpleslides deck takes its own path (simpleslides/change.ts): the same card, check-out and save rules.
  const file = svc.fileOf
    ? await svc.fileOf(offer.workspaceId, edit.fileId).catch(() => null)
    : null;
  const simple = file?.format === "simpleslides";
  // The offer's price, read again as the card saw the chat: the estimate, and so the job's cap (jobCapUsd).
  const quote = quoteFor(edit, simple, offer.tier, addChars);
  const priced = await svc.price(quote.usd);
  const refused = await gateOrRefuse(svc, priced, offer.workspaceId, (balanceUsd) =>
    lowBalance(balanceUsd, "this change")
  );
  if (refused) return refused;
  if (svc.editRunning && (await svc.editRunning(offer.workspaceId, edit.fileId)))
    return { status: 409, error: "running", message: editRefusals().running };
  // Deck latency PR 2: the deck opened early and its make job still polishes it. A change now would read the deck
  // before the polish saves over it and fail as changed meanwhile, charged: it doesn't start, and nothing is charged.
  if (svc.polishing && (await svc.polishing(offer.workspaceId, edit.fileId)))
    return { status: 409, error: "polishing", message: editRefusals().polishing };
  // The analyst's unsaved work in an open editor goes in first; when it can't in time, nothing starts (Start stays).
  const flushed = svc.flushEditor ? await svc.flushEditor(offer.workspaceId, edit.fileId) : "none";
  if (flushed === "pending")
    return { status: 409, error: "editor_unsaved", message: editRefusals().unsaved };
  // Read from the file as the editor's save left it (walk 5 Nov), once for both checks. A changed slide drawn as figure
  // tiles with fewer than two figures in reach waits, as its card says (tilesAhead). A file that can't be read says
  // nothing here: the job says it.
  const reads = svc.readDocument && !simple ? deckReads(svc, offer.workspaceId) : null;
  const tiles = reads
    ? await tilesAhead(edit, reads, material).catch(() => new Map<number, string>())
    : new Map<number, string>();
  const [tile] = tiles;
  if (tile)
    return {
      status: 422,
      error: "change_flagged",
      message: fill(refusals().slide_flagged, {
        n: String(edit.changes[tile[0]]!.slide),
        why: tile[1],
      }),
    };
  // A line the card never showed (the editor's save added or changed a slide since it was read): said before paying,
  // once; the next Start goes ahead.
  const late = reads ? await linesSinceCard(svc, offer, edit, reads).catch(() => []) : [];
  if (late.length)
    return {
      status: 409,
      error: "card_changed",
      message: fill(editRefusals().card_changed, { lines: late.join(" ") }),
    };
  const hold = svc.checkOut ? await svc.checkOut(offer.workspaceId, edit.fileId, userId) : null;
  if (hold && !hold.ok) return { status: 409, error: "checked_out", message: hold.line };
  const release = hold?.ok ? hold.release : null;
  const answers: Record<string, string> = { edit: JSON.stringify(edit) };
  // A change to a simpleslides deck is a deck job: its card (running and done) is a deck's, its downloads the deck's
  // exporter's. From the changed file's format, since a change's offer carries no deck answer of its own.
  if (simple) answers.deck = "simpleslides";
  const now = svc.now();
  let inserted: FileJobRecord | "running";
  try {
    inserted = await svc.store.insertJob({
      id: randomUUID(),
      kind: "job",
      tier: offer.tier,
      offerId: offer.id,
      workspaceId: offer.workspaceId,
      userId,
      threadId: offer.threadId,
      documentId: null,
      format: "pptx",
      status: "running",
      stepIndex: 0,
      estimateUsd: quote.usd,
      quoteUsd: priced.quoteUsd,
      spentUsd: 0,
      chargedUsd: 0,
      resultDocumentId: null,
      snapshotPath: null,
      snapshotAt: now,
      stopRequested: false,
      heartbeatAt: now,
      finishedAt: null,
      detail: {
        title: offer.detail.documentTitle,
        steps: SLIDE_STEPS,
        answers,
        onlyPartsWithMaterial: false,
        units: null,
        flags: [],
        fileName: null,
        summary: null,
        endedNote: null,
        spendBySteps: [],
        trace: [],
        content: jobContentOf(currentScope() ?? liveScope()),
        editing: {
          fileId: edit.fileId,
          slides: slidesOf(edit),
          title: !!edit.title,
          ...(addsOf(edit) ? { adds: addsOf(edit) } : {}),
          ...(hold?.ok && hold.took ? { held: true } : {}),
        },
      },
    });
  } catch (err) {
    await release?.().catch(() => undefined);
    throw err;
  }
  if (inserted === "running") {
    await release?.().catch(() => undefined);
    return { status: 409, error: "running", message: editRefusals().running };
  }
  await svc.store.updateOffer(offer.id, { status: "started", detail: { jobId: inserted.id } });
  void runRecorded(
    svc,
    {
      steps: SLIDE_STEPS,
      noun: "slides",
      leftOut: [],
      make: (deps) => {
        const sources = reading
          ? () =>
              deckRead(
                svc,
                {
                  threadId: offer.threadId,
                  documentId: deckDocumentId,
                  offeredAt: offer.createdAt,
                },
                cardAt(offer),
                filesNamed(edit.changes)
              )
          : undefined;
        return simple
          ? changeSimpleDeck(edit, deps, {
              readKit: (deck) =>
                svc.readKit
                  ? svc.readKit(offer.workspaceId, edit.fileId, deck)
                  : Promise.resolve(null),
              maxSlides: maxSlides(),
              ...editMaterial(edit, deps, sources),
            })
          : changeSlides(edit, deps, sources);
      },
      ...(release ? { release } : {}),
    },
    inserted,
    { offer, asked: answers }
  );
  return toFileJob(inserted, null);
}

/* ───────────────────────── the run ───────────────────────── */

/** Why a job was stopped: the analyst, its cost cap, its row gone elsewhere, or this instance shutting down (B-2). */
type StopWhy = "stop" | "cap" | "gone" | "restart";
class Stopped extends Error {
  constructor(public why: StopWhy) {
    super(`file job ${why}`);
  }
}

const live = new Map<
  string,
  {
    controller: AbortController;
    done: Promise<void>;
    /** A deck whose maker has returned: a Stop is ignored and the finished deck kept (runJobNow keepsMade). */
    keepsMade?: () => boolean;
  }
>();

/** Where a job ended, by why (copy:jobs.STOPPED): `{{step}}` is the step it was on, first letter lowered by code. */
const stoppedLines = defineTable("copy:jobs.STOPPED", {
  stop: "Stopped while {{step}}.",
  cap: "Stopped while {{step}}: it was costing more than its price.",
  failed: "Stopped while {{step}}.",
  // deck-progress: the step a job is on once its maker is done and the file is being stored ("Stopped while saving the
  // file.").
  saving_step: "Saving the file",
});

/**
 * The job's own words for where it ended: "Stopped while drawing charts." `saving`: the maker was done and the file was
 * being stored ("Stopped while saving the file.").
 */
export function endedNote(
  why: StopWhy | "failed",
  steps: string[],
  stepIndex: number,
  err: unknown,
  saving = false
): string {
  const lines = stoppedLines();
  const step = saving ? lines.saving_step : (steps[stepIndex] ?? steps[0] ?? "starting");
  const where = { step: `${step.charAt(0).toLowerCase()}${step.slice(1)}` };
  if (why === "stop") return fill(lines.stop, where);
  if (why === "cap") return fill(lines.cap, where);
  if (err instanceof AgentError && err.message) return err.message.slice(0, 300);
  return fill(lines.failed, where);
}

/** A job that changes one slide of a file made before (make_file's `edit`). */
const isEdit = (job: FileJobRecord) => !!job.detail.answers.edit;

/** The voice's line for a job's end; null when the job has no voice (tests) or the voice failed outright. */
async function sayOutcome(
  svc: FileServices,
  facts: OutcomeFacts
): Promise<{ line: string; voiced: boolean; usd: number } | null> {
  if (!svc.voiceOutcome || !facts.line.trim()) return null;
  return svc.voiceOutcome(facts).catch((err: unknown) => {
    svc.log.warn({ err }, "file job: the outcome line failed; code's line stands");
    return null;
  });
}

/**
 * A made file as the record keeps it: plan against result (slides: the count asked, made and dropped, the problems
 * and untraced figures, the edit asked for), the units, flags and result line, and the agent's spend trace.
 */
function madeRecord(made: AgentResult, job: FileJobRecord): Record<string, unknown> {
  return {
    asked: {
      slides: job.detail.answers.outline
        ? (JSON.parse(job.detail.answers.outline) as unknown[]).length + 1
        : null,
      edit: job.detail.answers.edit ?? null,
    },
    outcome: made.outcome ?? null,
    units: made.units,
    flags: made.flags,
    resultLine: made.resultLine ?? null,
    summary: made.summary,
    fileName: made.fileName,
    trace: made.trace,
  };
}

/** What a job runs: its progress steps, what the card calls the file, what the file leaves out, and the making. */
export type JobPlan = {
  steps: string[];
  noun: string;
  leftOut: string[];
  make: (deps: AgentDeps) => Promise<AgentResult>;
  /** Called once the job has ended, however it ended (a change to slides gives back its check-out). */
  release?: () => Promise<void>;
};

/** What a job's model calls are labelled on its record (nodes.ts nodeOf: slides → job.pptx, maker → job.xlsx). */
const JOB_CALLS: Record<FileFormat, string> = {
  pptx: "slides",
  xlsx: "maker",
  docx: "docx",
};

/**
 * Runs a job with its record (the Moe bench): the record opens first (its id is the job's), its first row says what
 * the job was started with, and every model call the job makes goes on it. With no record on, the job runs at once
 * exactly as before.
 */
async function runRecorded(
  svc: FileServices,
  plan: JobPlan,
  job: FileJobRecord,
  from: {
    offer: FileOfferRecord;
    asked: Record<string, string>;
    /**
     * A file made from the report: what it is given (the report's parts), known before it runs, so the record says it
     * at the start. A chat file records its material as it gathers it (`keptMaterial`).
     */
    material?: () => unknown;
  }
): Promise<void> {
  if (!svc.record?.on()) return runFileJob(svc, plan, job);
  const jrec = await openRecord(svc.record, {
    scope: "job",
    runId: job.threadId,
    workspaceId: job.workspaceId,
    format: job.format,
    recordId: job.id,
    jobId: job.id,
    parentJobId: from.offer.id,
    forRoundId: null,
    messageId: null,
  });
  jrec.done("file", JOB_RECORD_LABELS.start, {
    input: {
      offerId: from.offer.id,
      offerStatus: from.offer.status,
      asked: clipValue(from.asked),
      hints: clipValue(from.offer.detail.hints ?? null),
      request: clipValue(from.offer.detail.request ?? null),
      questions: clipValue(from.offer.detail.questions),
    },
    output: {
      format: job.format,
      tier: job.tier,
      answers: clipValue(job.detail.answers),
      edit: !!job.detail.answers.edit,
      steps: job.detail.steps,
      estimateUsd: job.estimateUsd,
      quoteUsd: job.quoteUsd,
      ...(job.detail.capUsd !== undefined ? { capUsd: job.detail.capUsd } : {}),
      ...(job.detail.signedCapUsd !== undefined ? { signedCapUsd: job.detail.signedCapUsd } : {}),
      instance: instanceName(),
    },
  });
  if (from.material) {
    const startedAt = Date.now();
    recordMaterial(jrec, startedAt, from.material());
  }
  return recordCalls(jrec, JOB_CALLS[job.format] ?? "job", () => runFileJob(svc, plan, job, jrec));
}

/** The material row of a job's record (the Moe bench): one label and one shape for every path. */
function recordMaterial(jrec: TurnRecord, startedAt: number, summary: unknown): void {
  if (!jrec.enabled) return;
  jrec.done("file", JOB_RECORD_LABELS.material, {
    startedAt,
    ms: Date.now() - startedAt,
    output: { toolResult: clipValue(summary) },
  });
}

/**
 * What a file made from the report is given, as the record keeps it: the report's title and aim, each part with its
 * words and tables (and whether it has material yet), the parts left out, and the counts of figures and sources. Never
 * the report's text: the job's snapshot keeps that.
 */
function reportMaterial(b: Briefing): unknown {
  return {
    from: "report",
    title: b.title,
    aim: b.aim,
    parts: b.parts.map((p) => ({
      where: p.where,
      words: p.words,
      tables: p.tables,
      hasMaterial: p.hasMaterial,
      figures: p.figures.length,
    })),
    leftOut: b.leftOut,
    words: b.words,
    tables: b.tables,
    figures: b.figures.length,
    sources: b.sources.length,
  };
}

/**
 * The material a chat file is made from, on the job's record (the Moe bench): which answers it took (by message), the
 * sources read in full, the uploads, and what the request named that the workspace lacks. The material itself is
 * unchanged.
 */
async function keptMaterial<T extends GatheredMaterial & { missingUploads?: string[] }>(
  read: () => Promise<T>
): Promise<T> {
  const jrec = currentCallRecord()?.rec ?? NOOP_TURN_RECORD;
  const startedAt = Date.now();
  const m = await read();
  recordMaterial(jrec, startedAt, { from: "chat", ...(materialSummary(m) as object) });
  return m;
}

/** What the record keeps of the material: what was picked and from where, with each text's length (never the bytes). */
function materialSummary(m: GatheredMaterial & { missingUploads?: string[] }): unknown {
  const shape = (v: unknown): unknown => {
    if (Buffer.isBuffer(v)) return { bytes: v.length };
    if (typeof v === "string")
      return v.length > 2_000 ? { chars: v.length, start: v.slice(0, 2_000) } : v;
    if (Array.isArray(v)) return v.map(shape);
    if (v && typeof v === "object")
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, shape(x)])
      );
    return v;
  };
  return shape(m);
}

/**
 * Looks S7: runs `fn` with a workspace's own looks (its templates, `ws-…`) in the catalogue, read through
 * `svc.workspaceLooks` (as the caller, under RLS): offering, showing, saving and starting a new deck's card, and the job,
 * all resolve a `ws-` look this way, so a template look picked on the card (or the workspace's default) is the deck's.
 * No reader, or a read that fails: the Bench's looks only (a `ws-` pick then draws classic, as before).
 */
export function inSvcLooks<T>(
  svc: Pick<FileServices, "workspaceLooks" | "log">,
  workspaceId: string,
  fn: () => Promise<T>
): Promise<T> {
  const load = svc.workspaceLooks;
  if (!load) return fn();
  return inLooksOf(workspaceId, load, fn, (err) =>
    svc.log.warn({ err, workspaceId }, "looks.workspace_looks_unread")
  );
}

/**
 * Runs one job to the end, in the content it was started under (detail.content): a draft job on its admin's drafts,
 * read again; any other job pinned to the published version this instance has now. Never throws: what happened is
 * written on the job's row.
 */
export async function runFileJob(
  svc: FileServices,
  plan: JobPlan,
  job: FileJobRecord,
  /** The job's record (the Moe bench): its steps, heartbeat stops and end. Off unless runRecorded opened one. */
  jrec: TurnRecord = NOOP_TURN_RECORD
): Promise<void> {
  const stored = job.detail.content;
  let scope = currentScope() ?? liveScope();
  if (stored?.draftOf && svc.draftScope && scope.draftOf !== stored.draftOf) {
    try {
      scope = await svc.draftScope(stored);
    } catch (err) {
      // The drafts can't be read: the job runs on the published content, and says so in the log.
      svc.log.warn({ err, jobId: job.id }, "moe_content.job_drafts_unread");
      scope = liveScope();
    }
  }
  // Looks S7: the job's workspace's own looks, for this workspace only; a read that fails leaves them out (classic).
  return withContentScope(scope, () =>
    inSvcLooks(svc, job.workspaceId, () => runJobNow(svc, plan, job, jrec))
  );
}

/**
 * The fields of a file job's completion line (moe.file_job.summary): which job, how it ended, its provider spend (US$,
 * our cost), what was charged, and its wall time from the start of the run to its end.
 */
export function fileJobSummary(
  job: Pick<FileJobRecord, "id" | "format" | "tier" | "workspaceId" | "threadId">,
  run: {
    status: string;
    spentUsd: number;
    chargedUsd: number;
    durationMs: number;
    steps: number;
    stepIndex: number;
  }
): Record<string, unknown> {
  return {
    jobId: job.id,
    format: job.format,
    tier: job.tier,
    workspaceId: job.workspaceId,
    runId: job.threadId,
    status: run.status,
    providerCostUsd: roundUsd6(run.spentUsd),
    chargedUsd: roundUsd6(run.chargedUsd),
    durationMs: Math.max(0, Math.round(run.durationMs)),
    stepsDone: Math.min(run.steps, run.stepIndex + 1),
    steps: run.steps,
  };
}

function runJobNow(
  svc: FileServices,
  plan: JobPlan,
  job: FileJobRecord,
  jrec: TurnRecord
): Promise<void> {
  const { store, log } = svc;
  const controller = new AbortController();
  /** The maker returned and the runner is storing the file (JobDetail.saving): the card says "Saving". */
  let saving = false;
  /**
   * CTO (8 Dec, a finished $1.28 deck thrown away by a Stop while it saved): once a simpleslides deck's maker has
   * returned, a Stop is ignored and the finished deck is kept. Any other file stops as before.
   */
  const deckJob = job.detail.answers.deck === "simpleslides";
  const keepsMade = () => deckJob && saving;
  const abort = (why: StopWhy) => {
    if (why === "stop" && keepsMade()) return;
    if (!controller.signal.aborted) controller.abort(new Stopped(why));
  };
  // A deploy or scale-in (SIGTERM, server.ts): the job is stopped with a restart reason, so the end below writes it
  // failed with the restart line, charges nothing and keeps its spend in the cost record (B-2, A3-S6).
  const releaseLive = trackLiveWork(() => abort("restart"));
  // One cap, the job's hard budget (jobCapUsd). A chat file's is the maker's own (detail.capUsd): the maker checks it
  // before every call, so the runner does not stop it a second time. Every other file stops at 1.5x its estimate.
  // Every file is charged what it spent, never above this cap (chargeableUsd); spent_usd keeps the true spend.
  const chatCap = job.detail.capUsd;
  // A signed deck's cap is derived from the cap signed off (margin included), so the margin is read first (below).
  const signed = job.detail.signedCapUsd !== undefined;
  let cap = jobCapUsd(job);
  let spent = 0;
  // Slides stop softly at their cost limit, a change to a deck too (walk 10 Nov: a one-slide add aborted while looking at
  // the finished slides, and its written slide was thrown away): no more calls, and what is written and checked is handed
  // over (always hand files over).
  const soft = job.format === "pptx";
  let overBudget = false;
  // The runaway factors, read once for the job (in its content scope).
  const signedRunaway = signedRunawayPct() / 100;
  const softRunaway = softRunawayPct() / 100;
  let stepIndex = 0;
  const spendBySteps: number[] = [];
  /** When this run of the job began, and how it ended: the job's one completion line (fileJobSummary) says both. */
  const runStartedAt = Date.now();
  let ended: { status: string; chargedUsd: number } = { status: "gone", chargedUsd: 0 };
  // F1 timer: when each step started (the first, now), and the medians of the job's kind for the card.
  let stages = markStage(job.detail.stages, 0, svc.now());

  /** The record's heartbeat rows: only a beat that stops the job, or fails, is written (never one per beat). */
  const beatRow = (what: string, extra: Record<string, unknown> = {}) => {
    if (jrec.enabled)
      jrec.done("file", "job.heartbeat", {
        output: { what, spentUsd: spent, stepIndex, instance: instanceName(), ...extra },
      });
  };
  const beat = async () => {
    try {
      const r = await store.beat(job.id, spent);
      if (!r) {
        if (!controller.signal.aborted) beatRow("gone: the row is no longer running");
        abort("gone");
      } else if (r.stopRequested) {
        if (!controller.signal.aborted) beatRow("stop requested");
        abort("stop");
      }
    } catch (err) {
      beatRow("failed", { error: redactErrorText(err) });
      log.warn({ err, jobId: job.id }, "file job: heartbeat failed");
    }
  };
  const timer = setInterval(() => void beat(), svc.heartbeatMs ?? heartbeatMs());
  timer.unref?.();
  // Stop from another instance: the heartbeat may be many seconds away, and a deck would finish and be charged
  // for all of it. This only reads the flag the Stop route sets. Never clear stopRequested here: the watch and the
  // re-read after the file is stored both have to see the same flag, and clearing it loses the stop.
  const stopWatch = setInterval(
    () => {
      void store
        .getJob(job.id)
        .then((row) => {
          if (row?.stopRequested) abort("stop");
        })
        .catch((err) => log.warn({ err, jobId: job.id }, "file job: stop check failed"));
    },
    Math.min(STOP_WATCH_MS, svc.heartbeatMs ?? STOP_WATCH_MS)
  );
  stopWatch.unref?.();
  /** Whether the row asks for a Stop now (a read that fails: no). */
  const stopAsked = () =>
    store
      .getJob(job.id)
      .then((row) => !!row?.stopRequested)
      .catch((err) => {
        log.warn({ err, jobId: job.id }, "file job: stop check failed");
        return false;
      });

  // Step and progress writes go one after another, so a step's reset never lands after its first count.
  let progressWrites: Promise<unknown> = Promise.resolve();
  const saveProgress = (patch: JobPatch, what: string) => {
    progressWrites = progressWrites
      .then(() => store.updateJob(job.id, patch, true))
      .catch((err) => log.warn({ err, jobId: job.id }, `file job: ${what} not saved`));
  };
  saveProgress({ detail: { stages } }, "stage times");
  progressWrites = progressWrites
    .then(() => store.recentDone(timingKind(job.format, job.detail.answers), HISTORY_JOBS))
    .then((history) =>
      stageEstimates(history, plan.steps.length, (i) => scalesWithSlides(job.detail.answers, i))
    )
    .then((est) =>
      est ? store.updateJob(job.id, { detail: { stageEstimates: est } }, true) : null
    )
    .catch((err) => log.warn({ err, jobId: job.id }, "file job: stage medians not read"));
  // A $$ job whose OpenAI call fails goes on with the $ models, and the card says so.
  const fallback = tierFallback(job.tier);
  // Deck latency PR 2 (setting:slides.early_open; the maker calls onWritten only when it is on): the deck saved as
  // written, before its finishing step, and what the job keeps of it (JobDetail.early).
  let early: { mark: EarlyMark; result: AgentResult } | null = null;
  let earlySaving: Promise<void> = Promise.resolve();
  const saveEarly = (result: AgentResult) => {
    earlySaving = (async () => {
      const storagePath = `workspaces/${job.workspaceId}/${Date.now()}-${result.fileName}`;
      await svc.putFile(storagePath, result.bytes, result.mime);
      const documentId = await svc.addDocument(job, result, storagePath);
      const kitAt = result.kit ? kitPath(job.workspaceId, documentId, result.kit.sha) : null;
      if (result.kit && kitAt)
        await svc
          .putFile(kitAt, result.kit.bytes, "application/json")
          .catch((err) => log.warn({ err, jobId: job.id }, "file job: simpleslides kit not saved"));
      const deck = deckOf(result.bytes);
      // A new document starts at version 1 (addDocument).
      const mark: EarlyMark = {
        documentId,
        version: 1,
        sha: bytesSha(result.bytes),
        slides: deck ? slidePrints(deck) : {},
        fileName: result.fileName,
        units: result.units.slice(0, 80),
      };
      // Its own link on the progress chain, caught here like every other writer's, so a write that fails never
      // stops the step, running line and pages writes after it.
      const marking = progressWrites.then(() =>
        store.updateJob(job.id, { detail: { early: mark } }, true)
      );
      progressWrites = marking.catch(() => undefined);
      try {
        await marking;
        log.info({ jobId: job.id, documentId }, "simpleslides.early_open.saved");
      } catch (err) {
        // The deck is saved, but the row doesn't say so: the card never shows it open early, and a restart would end
        // the job failed. The runner still polishes this deck (never a second one beside it), and says so.
        log.error({ err, jobId: job.id, documentId }, "simpleslides.early_open.not_marked");
      }
      // Set once the row's write has settled: the end reads it only after that (await earlySaving).
      early = { mark, result };
    })().catch((err) =>
      log.warn({ err, jobId: job.id }, "file job: the written deck was not saved early")
    );
  };
  /** deck-progress: when the job last moved on (JobDetail.movedAt), written with each step, count and word. */
  const movedAt = () => svc.now().toISOString();
  const deps: AgentDeps = {
    onStep: (i) => {
      const next = Math.max(0, Math.min(plan.steps.length - 1, Math.floor(i)));
      if (next === stepIndex) return;
      stepIndex = next;
      if (jrec.enabled)
        jrec.done("file", "job.step", {
          output: { stepIndex, step: plan.steps[stepIndex] ?? null, spentUsd: spent },
        });
      // A new step starts without a count, and its start is kept (F1 timer).
      stages = markStage(stages, stepIndex, svc.now());
      saveProgress(
        { stepIndex, detail: { progress: null, doing: null, stages, movedAt: movedAt() } },
        "step"
      );
    },
    onDoing: (what) => {
      const doing = what?.replace(/\s+/g, " ").trim().slice(0, 80) || null;
      saveProgress({ detail: { doing, movedAt: movedAt() } }, "doing");
    },
    onProgress: (p) => {
      const total = Math.max(1, Math.floor(p.total));
      const done = Math.min(Math.max(0, Math.floor(p.done)), total);
      saveProgress(
        {
          detail: {
            progress: { done, total, ...(p.label ? { label: p.label.slice(0, 120) } : {}) },
            movedAt: movedAt(),
          },
        },
        "progress"
      );
    },
    onSpend: (usd) => {
      if (!(usd > 0)) return;
      spent += usd;
      spendBySteps[stepIndex] = (spendBySteps[stepIndex] ?? 0) + usd;
      if (chatCap !== undefined) return;
      // A signed deck is charged at most what was signed (the charge is capped below), so it may spend on to twice that
      // cap before it stops.
      const limit = signed ? signedRunaway * cap : cap;
      // Slides stop softly: the maker makes no more calls and hands over the slides it has (the card says it stopped at
      // its cost limit); only a runaway well past the limit is aborted.
      if (soft) {
        if (spent > limit) overBudget = true;
        if (spent > softRunaway * limit) abort("cap");
      } else if (spent > limit) abort("cap");
    },
    ...(soft
      ? {
          overBudget: () => overBudget,
          budget: () => ({
            spentUsd: spent,
            limitUsd: chatCap !== undefined ? Infinity : signed ? signedRunaway * cap : cap,
          }),
        }
      : {}),
    signal: controller.signal,
    warn: (fields, msg, level) => log[level ?? "warn"]({ ...fields, jobId: job.id }, msg),
    model: fallback.json(svc.model),
    fallback,
    // The job runs on the tier its chat ran on when the offer was made (models.ts TIERS).
    tier: job.tier,
    render: svc.renderFor?.(job.workspaceId),
    ...(svc.readDocument
      ? { readDocument: (documentId: string) => svc.readDocument!(job.workspaceId, documentId) }
      : {}),
    ...(svc.readVersions
      ? { readVersions: (documentId: string) => svc.readVersions!(job.workspaceId, documentId) }
      : {}),
    ...(svc.readImage ? { readImage: svc.readImage } : {}),
    ...(svc.polishDeck ? { onWritten: saveEarly } : {}),
    // simpleslides: the deck's pages so far, as each is finished (the card shows them as they come).
    onPages: (deck) => {
      const pagesPath = `workspaces/${job.workspaceId}/file-jobs/${job.id}/pages.json`;
      progressWrites = progressWrites
        .then(() => svc.putFile(pagesPath, Buffer.from(JSON.stringify(deck)), "application/json"))
        .then(() =>
          job.detail.pagesPath === pagesPath
            ? null
            : store.updateJob(job.id, { detail: { pagesPath } }, true).then(() => {
                job.detail.pagesPath = pagesPath;
              })
        )
        .catch((err) => log.warn({ err, jobId: job.id }, "file job: pages not saved"));
    },
    onPreview: (pages) => {
      const previewPath = `workspaces/${job.workspaceId}/file-jobs/${job.id}/preview.json`;
      progressWrites = progressWrites
        .then(() =>
          svc.putFile(previewPath, Buffer.from(JSON.stringify(pages)), "application/json")
        )
        .then(() => store.updateJob(job.id, { detail: { previewPath } }, true))
        .catch((err) => log.warn({ err, jobId: job.id }, "file job: preview not saved"));
    },
    // Lab template-reader: stash early PlannedSlide[] for grade (prefer over final slides.plan).
    onPlanned: (p) => {
      const labPlanned = p.slides
        .map((s) => {
          const o = s && typeof s === "object" ? (s as Record<string, unknown>) : null;
          if (!o) return null;
          const skeleton = typeof o.skeleton === "string" ? o.skeleton : "";
          const blocks = Array.isArray(o.blocks)
            ? o.blocks.filter((b): b is string => typeof b === "string")
            : [];
          const headline = typeof o.headline === "string" ? o.headline : "";
          const message = typeof o.message === "string" ? o.message : undefined;
          const followed = typeof o.followed === "boolean" ? o.followed : undefined;
          const why = typeof o.why === "string" ? o.why.trim().slice(0, 240) : undefined;
          const tpl = typeof o.tpl === "string" ? o.tpl.slice(0, 8) : undefined;
          if (!skeleton) return null;
          return {
            skeleton,
            blocks,
            headline: headline.slice(0, 300),
            ...(message ? { message } : {}),
            ...(followed !== undefined ? { followed } : {}),
            ...(why ? { why } : {}),
            ...(tpl ? { tpl } : {}),
          };
        })
        .filter((x): x is NonNullable<typeof x> => !!x);
      saveProgress({ detail: { labPlanned } }, "lab planned");
    },
    // Lab: verify layout vs template defaults after fill — record only, never override.
    onLabVerify: (p) => {
      const rows = Array.isArray(p.rows) ? p.rows : [];
      saveProgress(
        {
          detail: {
            labVerify: {
              ...(p.forced ? { forced: true as const } : {}),
              rows: rows.slice(0, 80).map((r) => {
                const o = r && typeof r === "object" ? (r as Record<string, unknown>) : {};
                const planned =
                  o.planned && typeof o.planned === "object"
                    ? (o.planned as Record<string, unknown>)
                    : {};
                const expected =
                  o.expected && typeof o.expected === "object"
                    ? (o.expected as Record<string, unknown>)
                    : {};
                return {
                  slide: typeof o.slide === "number" ? o.slide : 0,
                  matched: o.matched === true,
                  departed: o.departed === true,
                  reasonGiven: o.reasonGiven === true,
                  thin: o.thin === true,
                  ...(typeof o.thinNote === "string" ? { thinNote: o.thinNote.slice(0, 200) } : {}),
                  planned: {
                    skeleton: typeof planned.skeleton === "string" ? planned.skeleton : "",
                    blocks: Array.isArray(planned.blocks)
                      ? planned.blocks.filter((b): b is string => typeof b === "string")
                      : [],
                    ...(typeof planned.followed === "boolean"
                      ? { followed: planned.followed }
                      : {}),
                    ...(typeof planned.why === "string" ? { why: planned.why.slice(0, 240) } : {}),
                  },
                  // Lab library records: the row's pick, its drawn layout and its grade (lab-structure.ts).
                  ...(typeof o.tpl === "string" ? { tpl: o.tpl.slice(0, 8) } : {}),
                  ...(typeof o.grade === "string" ? { grade: o.grade.slice(0, 8) } : {}),
                  ...(o.drawn && typeof o.drawn === "object"
                    ? {
                        drawn: {
                          skeleton: String((o.drawn as { skeleton?: unknown }).skeleton ?? ""),
                          blocks: (Array.isArray((o.drawn as { blocks?: unknown }).blocks)
                            ? ((o.drawn as { blocks: unknown[] }).blocks as unknown[])
                            : []
                          ).filter((b): b is string => typeof b === "string"),
                        },
                      }
                    : {}),
                  expected: {
                    ...(typeof expected.skeleton === "string"
                      ? { skeleton: expected.skeleton }
                      : {}),
                    ...(Array.isArray(expected.blocks)
                      ? {
                          blocks: expected.blocks.filter((b): b is string => typeof b === "string"),
                        }
                      : {}),
                  },
                };
              }),
            },
          },
        },
        "lab verify"
      );
    },
  };

  const done = (async () => {
    let made: AgentResult | null = null;
    let failure: unknown = null;
    try {
      if (signed || job.detail.shownCapUsd !== undefined)
        cap = jobCapUsd(job, await marginFactorOf(svc));
      made = await plan.make(deps);
      controller.signal.throwIfAborted();
      // A deck: a Stop asked before its maker returned still stops it (the watch reads the flag only every second).
      if (deckJob && (await stopAsked())) throw new Stopped("stop");
      controller.signal.throwIfAborted();
      // deck-progress: the maker is done; the file is stored, saved and charged next, and the card says "Saving". A
      // deck's Stop is ignored from here (keepsMade).
      saving = true;
      saveProgress({ detail: { saving: true, movedAt: movedAt() } }, "saving");
      // The record says the job fell back (the bench reads it); the analyst's card shows no note (CEO, 22 Oct).
      if (fallback.used()) {
        const note = FELL_BACK_NOTE;
        made = {
          ...made,
          flags: [note, ...made.flags],
          ...(made.resultLine ? { resultLine: `${made.resultLine} ${note}`.slice(0, 600) } : {}),
        };
      }
    } catch (err) {
      failure = err;
    }
    // Deck latency PR 2, rule 3: a deck saved early is never lost to a late failure (a restart, a failed or timed-out
    // finishing step): the job ends done with the deck as written, charged as a made file. A Stop still stops (the deck
    // stays in the files), and a row that ended elsewhere stays as it ended.
    await earlySaving;
    let keptEarly = false;
    const earlyNow = early as { mark: EarlyMark; result: AgentResult } | null;
    if (earlyNow && failure) {
      const why = controller.signal.reason instanceof Stopped ? controller.signal.reason.why : null;
      if (why !== "stop" && why !== "gone") {
        log.warn({ err: failure, jobId: job.id }, "simpleslides.polish.failed_kept_written");
        made = earlyNow.result;
        failure = null;
        keptEarly = true;
      }
    }
    // The beat goes on until the job's last write (B-3): a file being stored, charged and voiced is still running, so
    // no other instance's stale check fails it meanwhile. It stops in the finally below.

    if (made && !failure) {
      try {
        // Cut off meanwhile (the stale check on another instance): leave the row as it is.
        const current = await store.getJob(job.id);
        if (!current || current.status !== "running") {
          if (jrec.enabled)
            jrec.done("file", JOB_RECORD_LABELS.end, {
              output: {
                status: current?.status ?? "gone",
                stored: false,
                spentUsd: spent,
                result: clipValue(madeRecord(made, job)),
                decision: {
                  guard: "stillRunning",
                  verdict: "not_saved",
                  why: `the file was made but the row was ${current ? `already ${current.status}` : "gone"}, so it was neither stored nor charged`,
                },
                instance: instanceName(),
              },
            });
          return;
        }
        if (current.stopRequested && !keepsMade()) throw new Stopped("stop");
        // A change to slides made earlier is saved over the same file, its earlier version kept (decks S4). One whose
        // every change was declined writes nothing: the file stays as it is, and the card says what wasn't changed.
        const replaces = made.replaces && svc.replaceDocument ? made.replaces : null;
        // fact-library: the deck's fact sheet, under its workspace by its own sha (its kit names it). Never read by the
        // deck: a sheet that could not be stored loses nothing the deck shows.
        if (made.sheet)
          void svc
            .putFile(
              sheetPath(job.workspaceId, made.sheet.sha),
              made.sheet.bytes,
              "application/json"
            )
            .catch((err) =>
              log.warn({ err, jobId: job.id }, "file job: simpleslides fact sheet not saved")
            );
        let edited: JobDetail["edited"] | undefined;
        let resultDocumentId: string | null;
        // The line is whole sentences that fit the card (deck-edit.ts fitLine), never cut here.
        if (replaces?.unchanged) {
          // Nothing changed (tester 10 Nov, job 0de76a9a): no new version, and the card says so with why, never as a
          // finished file (the web shows `unchanged` as its own line, with no Download).
          resultDocumentId = replaces.documentId;
          edited = {
            fileId: replaces.documentId,
            line: replaces.line,
            earlier: null,
            unchanged: true,
            // Nothing landed at the cost limit: Try again may make it, so the card offers it.
            ...(replaces.retry ? { retry: true as const } : {}),
          };
        } else if (replaces) {
          const storagePath = `workspaces/${job.workspaceId}/${Date.now()}-${made.fileName}`;
          // A simpleslides deck is saved as a version of its own (simpleslides/store.ts saveDeck writes its copy in the
          // deck's versions folder); its new kit goes first, so the deck never names a kit that isn't stored.
          if (made.documentFormat === "simpleslides") {
            const kitAt = made.kit
              ? kitPath(job.workspaceId, replaces.documentId, made.kit.sha)
              : null;
            if (made.kit && kitAt) await svc.putFile(kitAt, made.kit.bytes, "application/json");
          } else await svc.putFile(storagePath, made.bytes, made.mime);
          const r = await svc.replaceDocument!(job, replaces.documentId, made, storagePath);
          resultDocumentId = replaces.documentId;
          edited = {
            fileId: replaces.documentId,
            line: replaces.line,
            earlier: r.earlier,
            ...(r.now ? { now: r.now } : {}),
          };
        } else if (earlyNow) {
          // Deck latency PR 2: the deck is the one saved early. The finished slides go over it where nobody changed
          // them, in one version (polish.ts); its pictures and kit go first, so the deck never names a file not stored.
          resultDocumentId = earlyNow.mark.documentId;
          if (made !== earlyNow.result) {
            const kitAt = made.kit
              ? kitPath(job.workspaceId, resultDocumentId, made.kit.sha)
              : null;
            if (made.kit && kitAt)
              await svc
                .putFile(kitAt, made.kit.bytes, "application/json")
                .catch((err) =>
                  log.warn({ err, jobId: job.id }, "file job: simpleslides kit not saved")
                );
            for (const pic of made.pictures ?? []) {
              const at = picturePath(job.workspaceId, resultDocumentId, pic);
              if (at)
                await svc
                  .putFile(at, pic.bytes, pic.mime)
                  .catch((err) =>
                    log.warn({ err, jobId: job.id }, "file job: simpleslides picture not saved")
                  );
            }
            try {
              const r = await svc.polishDeck!(job, earlyNow.mark, made);
              // Deleted while it polished: the job ends done with no file, so the card's Open leads nowhere.
              if (r.gone) resultDocumentId = null;
              for (const slide of r.skipped)
                log.info(
                  { jobId: job.id, documentId: earlyNow.mark.documentId, slide },
                  "simpleslides.polish.skipped_user_edit"
                );
              log.info(
                {
                  jobId: job.id,
                  documentId: earlyNow.mark.documentId,
                  applied: r.applied.length,
                  skipped: r.skipped.length,
                  gone: !!r.gone,
                },
                "simpleslides.polish.applied"
              );
            } catch (err) {
              // The polish could not be saved: the deck stays as written (rule 3), and the card says what it holds.
              log.warn({ err, jobId: job.id }, "simpleslides.polish.failed_kept_written");
              made = earlyNow.result;
            }
          }
        } else {
          const storagePath = `workspaces/${job.workspaceId}/${Date.now()}-${made.fileName}`;
          await svc.putFile(storagePath, made.bytes, made.mime);
          resultDocumentId = await svc.addDocument(job, made, storagePath);
          // simpleslides deck v2: its material, frozen, in the deck's own versions folder (it goes with the deck). A kit
          // that could not be stored leaves the deck readable and not editable (the edit routes say so).
          const kitAt = made.kit ? kitPath(job.workspaceId, resultDocumentId, made.kit.sha) : null;
          if (made.kit && kitAt)
            await svc
              .putFile(kitAt, made.kit.bytes, "application/json")
              .catch((err) =>
                log.warn({ err, jobId: job.id }, "file job: simpleslides kit not saved")
              );
          // Its pictures, in the same folder: one that could not be stored shows as an empty slot.
          for (const pic of made.pictures ?? []) {
            const at = picturePath(job.workspaceId, resultDocumentId, pic);
            if (at)
              await svc
                .putFile(at, pic.bytes, pic.mime)
                .catch((err) =>
                  log.warn({ err, jobId: job.id }, "file job: simpleslides picture not saved")
                );
          }
        }
        // The file is in storage, but Download is the row's result. Stop can land during putFile/addDocument,
        // after make() returned and before this row is marked done. Re-read: if Stop is set, or the run was
        // already aborted, do not mark done and do not keep resultDocumentId. The stop path below charges what
        // was metered. The flag stays set so this read cannot race the 1s watch by clearing it.
        const handed = await store.getJob(job.id);
        if (!handed || handed.status !== "running") {
          if (jrec.enabled)
            jrec.done("file", JOB_RECORD_LABELS.end, {
              output: {
                status: handed?.status ?? "gone",
                stored: true,
                spentUsd: spent,
                result: clipValue(madeRecord(made, job)),
                decision: {
                  guard: "stillRunning",
                  verdict: "not_saved",
                  why: `the file was stored but the row was ${handed ? `already ${handed.status}` : "gone"} before it was marked done, so the result was not published and it was not charged here`,
                },
                instance: instanceName(),
              },
            });
          return;
        }
        if ((handed.stopRequested && !keepsMade()) || (controller.signal.aborted && !keptEarly)) {
          controller.signal.throwIfAborted();
          throw new Stopped("stop");
        }
        let charged = 0;
        let settlementFailed = false;
        let owedUsd: number | undefined;
        // What it cost at our prices, for the card ("38¢", or "38¢ · not charged" on an unmetered account).
        let cost: { costUsd: number; charged?: boolean } | null = null;
        // What it really cost, capped: one rule for every format. A file short of its asked count costs less on
        // its own, because it spent less.
        const billed = chargeableUsd(spent, cap);
        if (billed > 0) {
          // One retry, then one structured alert (moe.metering.write_failed): the file is already made and handed over,
          // so a settlement that fails never takes it back, but it is never passed off as "nothing charged".
          const settled = await withMeteringRetry(
            () => svc.settle(job, billed, made, spent),
            {
              site: "file-jobs.settle",
              operation: `files.${job.format}`,
              providerCostUsd: billed,
              idempotencyKey: `file-job:${job.id}`,
              workspaceId: job.workspaceId,
            },
            meterLog(log)
          );
          if (settled === null) {
            settlementFailed = true;
            log.error({ jobId: job.id, spent, billed }, "file job: settlement failed");
            const priced = await svc.price(billed).catch(() => null);
            if (priced && priced.quoteUsd > 0) {
              owedUsd = priced.quoteUsd;
              cost = { costUsd: owedUsd };
            }
          } else {
            charged = settled.chargedUsd;
            cost = { costUsd: settled.costUsd, charged: settled.charged };
          }
        }
        // No line is voiced for a made file: the card is the file's name, the count when it differs from the ask, the
        // charge and Download, all from code (CEO, 22 Oct).
        const saved = await store.updateJob(
          job.id,
          {
            status: "done",
            stepIndex,
            spentUsd: spent,
            chargedUsd: charged,
            resultDocumentId,
            finishedAt: svc.now(),
            detail: {
              units: made.units.slice(0, 80),
              // The maker's notes, for the bench; the analyst's card never shows them.
              flags: made.flags.map((f) => f.slice(0, 200)).slice(0, 5),
              fileName: made.fileName,
              summary: made.summary,
              spendBySteps,
              trace: made.trace,
              ...(chatCap !== undefined && made.outcome
                ? { result: made.outcome as FileOutcome }
                : { resultLine: made.resultLine ?? null, outcome: made.outcome ?? null }),
              // Live walk C5: a change to a title the analyst signed off, said on the card.
              ...(made.titlesLine ? { titlesLine: made.titlesLine.slice(0, 600) } : {}),
              ...(settlementFailed
                ? { settlementFailed: true, ...(owedUsd ? { owedUsd } : {}) }
                : {}),
              ...costDetail(cost),
              ...(edited ? { edited } : {}),
            },
          },
          true
        );
        // The row ended elsewhere meanwhile (a stale check on another instance): it already says how it ended and what
        // it charged (one ledger line per job: the same key), so it is left as it is, and said in the log (B-3).
        if (!saved)
          log.error(
            { jobId: job.id, spent, charged, resultDocumentId },
            "file job: made, but the row had already ended elsewhere"
          );
        else log.info({ jobId: job.id, spent, charged, resultDocumentId }, "file job: done");
        ended = { status: saved ? "done" : "ended_elsewhere", chargedUsd: charged };
        if (jrec.enabled)
          jrec.done("file", JOB_RECORD_LABELS.end, {
            output: {
              status: "done",
              stored: true,
              resultDocumentId,
              spentUsd: spent,
              chargedUsd: charged,
              ...(settlementFailed
                ? { settlementFailed: true, ...(owedUsd ? { owedUsd } : {}) }
                : {}),
              result: clipValue(madeRecord(made, job)),
              instance: instanceName(),
            },
          });
        return;
      } catch (err) {
        failure = err;
      }
    }

    const reason = controller.signal.aborted ? controller.signal.reason : failure;
    // A soft stop whose limit escaped the maker ended at its cost limit, and says so; any other failure (a save that
    // failed, say) is a failure, and logged as one.
    const why: StopWhy | "failed" =
      reason instanceof Stopped
        ? reason.why
        : failure instanceof LimitStop && failure.why === "cost"
          ? "cap"
          : "failed";
    if (why === "gone") {
      if (jrec.enabled)
        jrec.done("file", JOB_RECORD_LABELS.end, {
          output: {
            status: "gone",
            spentUsd: spent,
            why: "the row stopped running elsewhere (the stale check or a restart sweep)",
            instance: instanceName(),
          },
        });
      return;
    }
    if (why === "failed") {
      log.error({ err: failure, jobId: job.id }, "file job: failed");
      // Founder alerts: a file job the analyst saw fail (a Stop or a cost limit is not a failure).
      alertFounder("run_failed", {
        userId: job.userId,
        what: `${job.format} file job`,
        errorKind: errorKind(failure),
        runId: job.threadId,
        eventId: `file-job:${job.id}`,
      });
    }
    // A restart says so in the job's own line (copy:jobs.INTERRUPTED), the same as the stale check's.
    const note =
      why === "restart"
        ? interruptedNote()
        : endedNote(why, plan.steps, stepIndex, failure, deckJob && saving);
    // Stopped, failed or cut off by a restart: charged what it metered up to here (the one billing rule), and the card
    // says how much. One retry, then one structured alert, as for a made file.
    let charged = 0;
    let settlementFailed = false;
    let owedUsd: number | undefined;
    // What it cost at our prices up to here, for the line ("38¢", or "38¢ · not charged").
    const cost = { costUsd: 0, charged: undefined as boolean | undefined, any: false };
    const addCost = (usd: number, wasCharged?: boolean) => {
      cost.any = true;
      cost.costUsd += usd;
      if (wasCharged !== undefined) cost.charged = (cost.charged ?? false) || wasCharged;
    };
    const billed = chargeableUsd(spent, cap);
    if (billed > 0) {
      const settled = await withMeteringRetry(
        () => svc.settle(job, billed, null, spent),
        {
          site: "file-jobs.settle",
          operation: `files.${job.format}`,
          providerCostUsd: billed,
          idempotencyKey: `file-job:${job.id}`,
          workspaceId: job.workspaceId,
        },
        meterLog(log)
      );
      if (settled === null) {
        settlementFailed = true;
        log.error({ jobId: job.id, spent, billed }, "file job: settlement failed");
        const priced = await svc.price(billed).catch(() => null);
        if (priced && priced.quoteUsd > 0) {
          owedUsd = priced.quoteUsd;
          addCost(priced.quoteUsd);
        }
      } else {
        charged = settled.chargedUsd;
        addCost(settled.costUsd, settled.charged);
      }
    }
    // Why it ended, in the chat voice's words; not for a Stop the analyst pressed (the card says that itself).
    // Not for a restart either: the instance has seconds left.
    const said =
      why === "stop" || why === "restart"
        ? null
        : await callLabel("voice.outcome", () =>
            sayOutcome(svc, {
              kind: failure instanceof AgentError && isEdit(job) ? "edit declined" : "file failed",
              what: plan.noun,
              cents: charged > 0 ? Math.round(charged * 100) : null,
              ...(settlementFailed ? { chargeUnknown: true } : {}),
              ...(failure instanceof MakerFailed ? outcomeFacts(failure.outcome) : {}),
              line:
                failure instanceof MakerFailed
                  ? `${note} ${resultLine(failure.outcome)}`.trim()
                  : note,
            })
          );
    const beforeOutcome = spent;
    const lineUsd = said?.usd ?? 0;
    spent += lineUsd;
    // The outcome line is metered too (the one billing rule): a second ledger key so a replay never double-charges
    // the job's own line. Stop and restart never voice, so they never reach this. Unmetered stays charged 0.
    // Headroom under the hard budget (not a float subtract of two capped totals).
    const outcomeBilled = chargeableUsd(lineUsd, Math.max(0, cap - beforeOutcome));
    if (outcomeBilled > 0) {
      const outcomeKey = `file-job:${job.id}:outcome`;
      const settled = await withMeteringRetry(
        () => svc.settle(job, outcomeBilled, null, spent, outcomeKey),
        {
          site: "file-jobs.settle",
          operation: `files.${job.format}`,
          providerCostUsd: outcomeBilled,
          idempotencyKey: outcomeKey,
          workspaceId: job.workspaceId,
        },
        meterLog(log)
      );
      if (settled === null) {
        settlementFailed = true;
        log.error(
          { jobId: job.id, spent, outcomeBilled },
          "file job: outcome line settlement failed"
        );
        const priced = await svc.price(outcomeBilled).catch(() => null);
        if (priced && priced.quoteUsd > 0) {
          owedUsd = (owedUsd ?? 0) + priced.quoteUsd;
          addCost(priced.quoteUsd);
        }
      } else {
        charged += settled.chargedUsd;
        addCost(settled.costUsd, settled.charged);
      }
    }
    await store
      .updateJob(
        job.id,
        {
          status: why === "stop" ? "stopped" : "failed",
          stepIndex,
          spentUsd: spent,
          chargedUsd: charged,
          finishedAt: svc.now(),
          detail: {
            endedNote: note,
            spendBySteps,
            ...(failure instanceof MakerFailed ? { result: failure.outcome } : {}),
            ...(failure instanceof MakerFailed && failure.repeats ? { repeats: true } : {}),
            voiceLine: said?.voiced ? said.line : null,
            ...(settlementFailed
              ? { settlementFailed: true, ...(owedUsd ? { owedUsd } : {}) }
              : {}),
            ...costDetail(cost.any ? cost : null),
          },
        },
        true
      )
      .catch((err) => log.error({ err, jobId: job.id }, "file job: the end was not saved"));
    ended = {
      status: why === "stop" ? "stopped" : why === "failed" ? "failed" : why,
      chargedUsd: charged,
    };
    if (jrec.enabled)
      jrec.done("file", JOB_RECORD_LABELS.end, {
        output: {
          status: why === "stop" ? "stopped" : "failed",
          why,
          endedNote: note,
          chargedUsd: charged,
          ...(settlementFailed ? { settlementFailed: true, ...(owedUsd ? { owedUsd } : {}) } : {}),
          ...(failure ? { error: redactErrorText(failure) } : {}),
          ...(failure instanceof MakerFailed ? { result: clipValue(failure.outcome) } : {}),
          spentUsd: spent,
          voiceLine: said?.voiced ? said.line : null,
          instance: instanceName(),
        },
      });
  })().finally(async () => {
    clearInterval(timer);
    clearInterval(stopWatch);
    // One line per job run, however it ended, with what it cost and how long it took: the cost study reads file jobs
    // from it as it reads chat turns from moe.run.summary.
    log.info(
      fileJobSummary(job, {
        status: ended.status,
        spentUsd: spent,
        chargedUsd: ended.chargedUsd,
        durationMs: Date.now() - runStartedAt,
        steps: plan.steps.length,
        stepIndex,
      }),
      "moe.file_job.summary"
    );
    live.delete(job.id);
    releaseLive();
    void jrec.finish();
    // Done, failed, stopped or gone: what the job held is given back (a change to slides: its check-out). Cut off by
    // a stale check: that check gave it back, and the analyst's next run may hold the file now (their lease, not this
    // run's), so a run that wakes late gives back nothing.
    if (plan.release) {
      const row = await store.getJob(job.id).catch(() => null);
      if (!row?.detail.cutOff)
        await plan
          .release()
          .catch((err: unknown) =>
            log.error({ err, jobId: job.id }, "file job: could not give back the check-out")
          );
    }
  });

  live.set(job.id, { controller, done, keepsMade });
  return done;
}

/* ───────────────────────── reading and stopping ───────────────────────── */

/** The line for a job a restart cut off (C4): honest, and what to do. */
const INTERRUPTED = "It was interrupted by a restart. Start it again.";
/** The store's read of it (copy:jobs.INTERRUPTED), once per check that fails jobs. */
const interruptedNote = defineText("copy:jobs.INTERRUPTED", INTERRUPTED);

/**
 * A running job whose beat is stale is failed here and charged what it metered up to its last beat (the one billing
 * rule; the beat saves the spend so far). The row is claimed first, so two readers cannot both end it.
 */
async function settledView(svc: FileServices, job: FileJobRecord): Promise<FileJobRecord> {
  const now = svc.now().getTime();
  const beat = (job.heartbeatAt ?? job.createdAt).getTime();
  const stale = staleAfterMs();
  if (job.status !== "running" || now - beat <= stale || live.has(job.id)) return job;
  const interrupted = interruptedNote();
  // The record of this decision (the Moe bench, D3): a poll here can fail a job another instance is still running.
  const event = await openRecord(svc.record, {
    scope: "job.event",
    runId: job.threadId,
    workspaceId: job.workspaceId,
    format: job.format,
    jobId: job.id,
    parentJobId: job.offerId,
    forRoundId: null,
    messageId: null,
  });
  // Deck latency PR 2, rule 3: a deck saved early (JobDetail.early) is never lost to a cut-off run: it ends done with
  // the deck as written (charged below, as any cut-off run is).
  const kept = job.detail.early;
  const changed = await svc.store.updateJob(
    job.id,
    kept
      ? {
          status: "done",
          chargedUsd: 0,
          finishedAt: svc.now(),
          resultDocumentId: kept.documentId,
          // What the card says of a made file, as the runner's own end writes it (the deck as written).
          detail: {
            cutOff: true,
            ...(kept.fileName ? { fileName: kept.fileName } : {}),
            ...(kept.units ? { units: kept.units } : {}),
          },
        }
      : {
          status: "failed",
          chargedUsd: 0,
          finishedAt: svc.now(),
          detail: { endedNote: interrupted, cutOff: true },
        },
    true
  );
  // A change to slides cut off with its beat: the check-out it took ends with it (decks S4b).
  if (changed && job.detail.editing?.held && svc.releaseStaleHold)
    await svc
      .releaseStaleHold(job)
      .catch((err: unknown) =>
        svc.log.error({ err, jobId: job.id }, "file job: a stale change kept its check-out")
      );
  if (changed) {
    const billed = chargeableUsd(job.spentUsd, jobCapUsd(job, await marginFactorOf(svc)));
    if (billed > 0) {
      const settled = await svc.settle(job, billed, null, job.spentUsd).catch((err: unknown) => {
        svc.log.error({ err, jobId: job.id }, "file job: an interrupted job was not charged");
        return null;
      });
      await svc.store
        .updateJob(
          job.id,
          settled === null
            ? { detail: { settlementFailed: true } }
            : { chargedUsd: settled.chargedUsd, detail: costDetail(settled) },
          false
        )
        .catch((err: unknown) =>
          svc.log.error({ err, jobId: job.id }, "file job: an interrupted job's charge not saved")
        );
    }
  }
  if (event.enabled) {
    event.done("file", "job.stale", {
      output: {
        heartbeatAt: new Date(beat).toISOString(),
        spentUsd: job.spentUsd,
        changed,
        decision: {
          guard: "staleHeartbeat",
          verdict: changed ? (kept ? "kept_early" : "failed_job") : "no_change",
          why: `last beat ${now - beat} ms ago (stale after ${stale} ms) and not running on this instance`,
        },
        ...(kept ? {} : { endedNote: interrupted }),
        instance: instanceName(),
      },
    });
    void event.finish();
  }
  return (await svc.store.getJob(job.id)) ?? job;
}

export async function readJob(svc: FileServices, jobId: string): Promise<FileJob | null> {
  const job = await svc.store.getJob(jobId);
  if (!job) return null;
  const view = await settledView(svc, job);
  const changedAt = view.documentId
    ? await svc.reportUpdatedAt(view.documentId).catch(() => null)
    : null;
  return toFileJob(view, changedAt);
}

/**
 * Stop: the row says so (the heartbeat on any instance reads it) and a run on this instance stops at once. Waits a
 * moment for that run to write its end, so the answer usually already says "stopped". A simpleslides deck that is
 * saving (its maker returned) is not stopped: the finished deck is kept (CTO, 8 Dec), and the job is returned as it is.
 */
export async function stopJob(svc: FileServices, jobId: string): Promise<FileJob | null> {
  const job = await svc.store.getJob(jobId);
  if (!job) return null;
  const run = live.get(jobId);
  const keeps =
    run?.keepsMade?.() ?? (job.detail.answers.deck === "simpleslides" && !!job.detail.saving);
  if (job.status === "running" && keeps) {
    svc.log.info({ jobId }, "file job: Stop ignored, the deck is saving");
    return readJob(svc, jobId);
  }
  if (job.status === "running") {
    await svc.store.requestStop(jobId);
    const event = await openRecord(svc.record, {
      scope: "job.event",
      runId: job.threadId,
      workspaceId: job.workspaceId,
      format: job.format,
      jobId: job.id,
      parentJobId: job.offerId,
      forRoundId: null,
      messageId: null,
    });
    if (event.enabled) {
      event.done("file", "job.stop", {
        output: { runningHere: live.has(jobId), spentUsd: job.spentUsd, instance: instanceName() },
      });
      void event.finish();
    }
    if (run && !run.keepsMade?.()) {
      run.controller.abort(new Stopped("stop"));
      await Promise.race([run.done, new Promise((r) => setTimeout(r, 3_000))]);
    }
  }
  return readJob(svc, jobId);
}

/** Marks an open offer declined ("Not now"). */
export async function declineOffer(svc: FileServices, offerId: string): Promise<FileOffer | null> {
  const offer = await svc.store.getOffer(offerId);
  if (!offer) return null;
  if (offer.status === "open") await svc.store.updateOffer(offerId, { status: "declined" });
  const orec = await openRecord(svc.record, {
    scope: "offer",
    runId: offer.threadId,
    workspaceId: offer.workspaceId,
    format: offer.format,
    jobId: offer.id,
    parentJobId: null,
    forRoundId: null,
    messageId: null,
  });
  if (orec.enabled) {
    orec.done("file", "offer.declined", { output: { was: offer.status } });
    void orec.finish();
  }
  const again = await svc.store.getOffer(offerId);
  return again ? toFileOffer(again) : null;
}

/**
 * The analyst's edits to a new deck's card, saved as they make them (S6): the rows kept, their order and titles, the
 * deck's title and the one sentence, the whole card each time. Saved only on the version they were made on, read and
 * written with nothing in between (FileJobStore.editOffer), so two quick edits or two people never overwrite each other
 * unseen: another version is refused `card_changed` and the web reads the card again. Only an open new-deck card
 * changes; Moe's rows (`outline`) are never written here, only the analyst's layer beside them (`kept`), so the end of a
 * turn re-flagging Moe's rows and a save never undo each other. No money moves: Start works the count, the cap and the
 * price out again from the card as it then stands. Null: no such card for this caller (RLS).
 */
export async function saveCard(
  svc: FileServices,
  offerId: string,
  save: FileCardSave,
  /** Who saves (3.5.16): a long deck's storyline is the analyst's to edit; absent, as before (anyone who may edit). */
  by?: string
): Promise<FileOffer | Refusal | null> {
  let refused: Refusal | null = null;
  const rec = await svc.store.editOffer(offerId, (o) => {
    if (o.status !== "open" || o.format !== "pptx" || o.detail.hints?.edit || !o.detail.outline) {
      refused = { status: 409, error: "card_closed", message: refusals().card_closed };
      return null;
    }
    if (by !== undefined && by !== o.userId && storylineOf(o)) {
      refused = { status: 409, error: "storyline_theirs", message: refusals().storyline_theirs };
      return null;
    }
    if (save.cardVersion !== (o.detail.kept?.v ?? 0)) {
      refused = { status: 409, error: "card_changed", message: refusals().card_changed };
      return null;
    }
    // The rows as kept (unknown ids dropped), and blank title or sentence kept as Moe's: as Start would read them.
    const rows = keptRows(o.detail.outline, save.outline);
    const title = o.detail.title !== undefined ? cleanTitle(save.title) : null;
    const thesis = oneLine(save.thesis, ROW_TITLE_CHARS);
    const deckType = offeredDeckType(save.deckType)?.id;
    // Looks (S4): only a look offered now is kept (another is left out: the card then shows its own).
    const look = offeredLook(save.look)?.id;
    const reader = oneLine(save.reader, READER_CHARS);
    const kept: CardKept = {
      v: save.cardVersion + 1,
      outline: rows.map((r) => ({ id: r.id, title: r.title })),
      ...(title ? { title } : {}),
      ...(thesis ? { thesis } : {}),
      ...(deckType ? { deckType } : {}),
      ...(look ? { look } : {}),
      ...(reader ? { reader } : {}),
    };
    return { kept };
  });
  if (!rec) return null;
  // Assigned in the edit above (TypeScript does not follow a write made inside a callback).
  const why = refused as Refusal | null;
  // The card as the web shows it, read again as any open deck card is (offerShown).
  return why ?? offerShown(svc, rec);
}

/* ───────────────────────── the database ───────────────────────── */

const num = (v: unknown) => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};

function fromRow(r: FileJobRow): FileOfferRecord | FileJobRecord {
  const base: Base = {
    id: r.id,
    tier: asTier(r.tier) ?? DEFAULT_TIER,
    workspaceId: r.workspaceId,
    userId: r.userId,
    threadId: r.threadId,
    documentId: r.documentId,
    format: r.format as FileFormat,
    estimateUsd: num(r.estimateUsd),
    quoteUsd: num(r.quoteUsd),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
  if (r.kind === "offer")
    return {
      ...base,
      kind: "offer",
      status: r.status as FileOffer["status"],
      detail: r.detail as OfferDetail,
    };
  return {
    ...base,
    kind: "job",
    offerId: r.offerId ?? "",
    status: r.status as FileJob["status"],
    stepIndex: r.stepIndex,
    spentUsd: num(r.spentUsd),
    chargedUsd: num(r.chargedUsd),
    resultDocumentId: r.resultDocumentId,
    snapshotPath: r.snapshotPath,
    snapshotAt: r.snapshotAt ?? r.createdAt,
    stopRequested: r.stopRequested,
    heartbeatAt: r.heartbeatAt,
    finishedAt: r.finishedAt,
    detail: r.detail as JobDetail,
  };
}

const usd = (n: number) => n.toFixed(6);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The store on Postgres, under the caller's RLS view (workspace membership). */
export function dbFileJobStore(
  db: Database,
  ctx: { userId: string; orgId: string | null }
): FileJobStore {
  const tx = <T>(fn: (t: Database) => Promise<T>) => withRLS(db, ctx, fn);
  const one = async (id: string, kind: "offer" | "job") => {
    if (!UUID.test(id)) return null;
    const [row] = await tx((t) =>
      t
        .select()
        .from(fileJobs)
        .where(and(eq(fileJobs.id, id), eq(fileJobs.kind, kind)))
        .limit(1)
    );
    return row ? fromRow(row) : null;
  };
  const detailPatch = (patch: object) =>
    sql`${fileJobs.detail} || ${JSON.stringify(sanitizeForJsonb(patch))}::jsonb`;
  return {
    async insertOffer(o) {
      const [row] = await tx((t) =>
        t
          .insert(fileJobs)
          .values({
            id: o.id,
            kind: "offer",
            tier: o.tier ?? DEFAULT_TIER,
            workspaceId: o.workspaceId,
            userId: o.userId,
            threadId: o.threadId,
            documentId: o.documentId,
            format: o.format,
            status: o.status,
            estimateUsd: usd(o.estimateUsd),
            quoteUsd: usd(o.quoteUsd),
            detail: sanitizeForJsonb(o.detail),
          })
          .returning()
      );
      return fromRow(row!) as FileOfferRecord;
    },
    getOffer: async (id) => (await one(id, "offer")) as FileOfferRecord | null,
    async openOffers(threadId, format) {
      const rows = await tx((t) =>
        t
          .select()
          .from(fileJobs)
          .where(
            and(
              eq(fileJobs.threadId, threadId),
              eq(fileJobs.kind, "offer"),
              eq(fileJobs.format, format),
              eq(fileJobs.status, "open")
            )
          )
          .orderBy(desc(fileJobs.createdAt))
          .limit(20)
      );
      return rows.map((r) => fromRow(r) as FileOfferRecord);
    },
    async editOffer(id, edit) {
      if (!UUID.test(id)) return null;
      // One transaction under the caller's RLS view: the row is locked as it is read, so a second save waits and then
      // reads this one's version.
      return tx(async (t) => {
        const [row] = await t
          .select()
          .from(fileJobs)
          .where(and(eq(fileJobs.id, id), eq(fileJobs.kind, "offer")))
          .limit(1)
          .for("update");
        if (!row) return null;
        const offer = fromRow(row) as FileOfferRecord;
        const patch = edit(offer);
        if (!patch) return offer;
        const [next] = await t
          .update(fileJobs)
          .set({ detail: detailPatch(patch), updatedAt: new Date() })
          .where(and(eq(fileJobs.id, id), eq(fileJobs.kind, "offer")))
          .returning();
        return next ? (fromRow(next) as FileOfferRecord) : null;
      });
    },
    async replaceOpenOffers(threadId, byId, format, keep = []) {
      // Only offers made before the new one: two calls racing in one round never replace each other's newer card.
      await tx((t) =>
        t
          .update(fileJobs)
          .set({
            status: "replaced",
            detail: detailPatch({ replacedBy: byId }),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(fileJobs.threadId, threadId),
              eq(fileJobs.kind, "offer"),
              eq(fileJobs.format, format),
              eq(fileJobs.status, "open"),
              ne(fileJobs.id, byId),
              ...(keep.length ? [notInArray(fileJobs.id, [...keep])] : []),
              lt(
                fileJobs.createdAt,
                sql`(select n.created_at from file_jobs n where n.id = ${byId})`
              )
            )
          )
      );
    },
    async updateOffer(id, patch) {
      await tx((t) =>
        t
          .update(fileJobs)
          .set({
            ...(patch.status ? { status: patch.status } : {}),
            ...(patch.detail ? { detail: detailPatch(patch.detail) } : {}),
            updatedAt: new Date(),
          })
          .where(and(eq(fileJobs.id, id), eq(fileJobs.kind, "offer")))
      );
    },
    async insertJob(j) {
      try {
        const [row] = await tx((t) =>
          t
            .insert(fileJobs)
            .values({
              id: j.id,
              kind: "job",
              tier: j.tier ?? DEFAULT_TIER,
              offerId: j.offerId,
              workspaceId: j.workspaceId,
              userId: j.userId,
              threadId: j.threadId,
              documentId: j.documentId,
              format: j.format,
              status: "running",
              stepIndex: j.stepIndex,
              estimateUsd: usd(j.estimateUsd),
              quoteUsd: usd(j.quoteUsd),
              snapshotAt: j.snapshotAt,
              heartbeatAt: j.heartbeatAt,
              detail: sanitizeForJsonb(j.detail),
            })
            .returning()
        );
        return fromRow(row!) as FileJobRecord;
      } catch (err) {
        if (
          isUniqueViolation(err, "file_jobs_one_running_uidx") ||
          isUniqueViolation(err, "file_jobs_one_running_per_offer_uidx")
        )
          return "running";
        throw err;
      }
    },
    getJob: async (id) => (await one(id, "job")) as FileJobRecord | null,
    async latestJob(threadId, format) {
      const [row] = await tx((t) =>
        t
          .select()
          .from(fileJobs)
          .where(
            and(
              eq(fileJobs.threadId, threadId),
              eq(fileJobs.kind, "job"),
              eq(fileJobs.format, format)
            )
          )
          .orderBy(desc(fileJobs.createdAt))
          .limit(1)
      );
      return row ? (fromRow(row) as FileJobRecord) : null;
    },
    async updateJob(id, patch, ifRunning) {
      const { detail, spentUsd, chargedUsd, ...rest } = patch;
      const rows = await tx((t) =>
        t
          .update(fileJobs)
          .set({
            ...rest,
            ...(spentUsd !== undefined ? { spentUsd: usd(spentUsd) } : {}),
            ...(chargedUsd !== undefined ? { chargedUsd: usd(chargedUsd) } : {}),
            ...(detail ? { detail: detailPatch(detail) } : {}),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(fileJobs.id, id),
              eq(fileJobs.kind, "job"),
              ...(ifRunning ? [eq(fileJobs.status, "running")] : [])
            )
          )
          .returning({ id: fileJobs.id })
      );
      return rows.length > 0;
    },
    async beat(id, spentUsd) {
      const [row] = await tx((t) =>
        t
          .update(fileJobs)
          .set({ heartbeatAt: new Date(), spentUsd: usd(spentUsd), updatedAt: new Date() })
          .where(and(eq(fileJobs.id, id), eq(fileJobs.status, "running")))
          .returning({ stopRequested: fileJobs.stopRequested })
      );
      return row ? { stopRequested: row.stopRequested } : null;
    },
    async requestStop(id) {
      const rows = await tx((t) =>
        t
          .update(fileJobs)
          .set({ stopRequested: true, updatedAt: new Date() })
          .where(and(eq(fileJobs.id, id), eq(fileJobs.status, "running")))
          .returning({ id: fileJobs.id })
      );
      return rows.length > 0;
    },
    async countRunning(userId) {
      const rows = await tx((t) =>
        t
          .select({ id: fileJobs.id })
          .from(fileJobs)
          .where(
            and(
              eq(fileJobs.userId, userId),
              eq(fileJobs.kind, "job"),
              eq(fileJobs.status, "running"),
              // A job whose beat stopped (a restart cut it off) is not running any more.
              gte(
                fileJobs.heartbeatAt,
                sql`now() - make_interval(secs => ${staleAfterMs() / 1000})`
              )
            )
          )
      );
      return rows.length;
    },
    async isRunning(documentId, format) {
      const rows = await tx((t) =>
        t
          .select({ id: fileJobs.id })
          .from(fileJobs)
          .where(
            and(
              eq(fileJobs.documentId, documentId),
              eq(fileJobs.format, format),
              eq(fileJobs.kind, "job"),
              eq(fileJobs.status, "running")
            )
          )
          .limit(1)
      );
      return rows.length > 0;
    },
    async recentDone(kind, limit, workspaceId) {
      const rows = await tx((t) =>
        t
          .select({ detail: fileJobs.detail, finishedAt: fileJobs.finishedAt })
          .from(fileJobs)
          .where(
            and(
              eq(fileJobs.kind, "job"),
              eq(fileJobs.status, "done"),
              eq(fileJobs.format, kind.format),
              workspaceId ? eq(fileJobs.workspaceId, workspaceId) : undefined,
              sql`${fileJobs.finishedAt} IS NOT NULL`,
              sql`jsonb_typeof(${fileJobs.detail} -> 'stages') = 'array'`,
              kind.deck
                ? sql`${fileJobs.detail} -> 'answers' ->> 'deck' = 'simpleslides'`
                : sql`(${fileJobs.detail} -> 'answers' ->> 'deck') IS NULL`,
              kind.edit
                ? sql`${fileJobs.detail} -> 'answers' ? 'edit'`
                : sql`NOT (${fileJobs.detail} -> 'answers' ? 'edit')`
            )
          )
          .orderBy(desc(fileJobs.finishedAt))
          .limit(Math.max(1, Math.min(100, Math.floor(limit))))
      );
      return rows.map((r) => {
        const detail = r.detail as JobDetail;
        return {
          stages: Array.isArray(detail.stages) ? detail.stages.map(String) : [],
          finishedAt: r.finishedAt!,
          size: sizeOf(detail.answers ?? {}),
        };
      });
    },
  };
}

/**
 * On API start (server.ts): every running job whose beat is stale was cut off by a restart. It fails with "interrupted,
 * start it again" and is charged what it metered up to its last beat (the one billing rule), through `charge` (the
 * owner's ledger line; routes/moe/files.ts chargeFileJob). Called with the elevated handle (BYPASSRLS): it acts on
 * every workspace.
 */
export async function failStaleFileJobs(
  db: Database,
  staleMs = staleAfterMs(),
  /** The Moe bench's records: each job this sweep fails gets a `job.stale` row. Absent: none. */
  record?: RecordStarter,
  /** Charges a job what it metered (provider US$ up to its last beat); returns the settlement. Absent: not charged. */
  charge?: StaleCharge,
  /** Gives back the check-out a change to slides took (decks S4b). Absent: none given back here. */
  releaseHold?: (job: FileJobRecord) => Promise<void>
): Promise<number> {
  const interrupted = interruptedNote();
  const stale = and(
    eq(fileJobs.kind, "job"),
    eq(fileJobs.status, "running"),
    lt(fileJobs.heartbeatAt, sql`now() - make_interval(secs => ${staleMs / 1000})`)
  );
  // Deck latency PR 2, rule 3: a deck saved early (detail.early) is never lost to a restart: its job ends done with
  // the deck as written, and is charged what it metered below, as any cut-off job is.
  const kept = await db
    .update(fileJobs)
    .set({
      status: "done",
      chargedUsd: "0",
      finishedAt: new Date(),
      updatedAt: new Date(),
      resultDocumentId: sql`(${fileJobs.detail}->'early'->>'documentId')::uuid`,
      // What the card says of a made file, as the runner's own end writes it (the deck as written).
      detail: sql`${fileJobs.detail} || jsonb_strip_nulls(jsonb_build_object('cutOff', true, 'fileName', ${fileJobs.detail}->'early'->'fileName', 'units', ${fileJobs.detail}->'early'->'units'))`,
    })
    .where(and(stale, sql`${fileJobs.detail} ? 'early'`))
    .returning();
  const failed = await db
    .update(fileJobs)
    .set({
      status: "failed",
      chargedUsd: "0",
      finishedAt: new Date(),
      updatedAt: new Date(),
      detail: sql`${fileJobs.detail} || ${JSON.stringify({ endedNote: interrupted, cutOff: true })}::jsonb`,
    })
    // Never a job that saved its deck early: one that went stale between the two updates (each reads its own now())
    // is left running for the next sweep, which ends it done.
    .where(and(stale, sql`NOT (${fileJobs.detail} ? 'early')`))
    .returning();
  const rows = [...kept, ...failed];
  const keptIds = new Set(kept.map((r) => r.id));
  for (const r of rows) {
    const keptEarly = keptIds.has(r.id);
    const spent = num(r.spentUsd);
    const cut = fromRow(r) as FileJobRecord;
    if (releaseHold && cut.detail.editing?.held) await releaseHold(cut).catch(() => undefined);
    const event = await openRecord(record, {
      scope: "job.event",
      runId: r.threadId,
      workspaceId: r.workspaceId,
      format: r.format,
      jobId: r.id,
      parentJobId: r.offerId,
      forRoundId: null,
      messageId: null,
    });
    if (event.enabled) {
      event.done("file", "job.stale", {
        output: {
          spentUsd: spent,
          changed: true,
          decision: {
            guard: "bootSweep",
            verdict: keptEarly ? "kept_early" : "failed_job",
            why: `running with a beat older than ${staleMs} ms when this instance started`,
          },
          ...(keptEarly ? {} : { endedNote: interrupted }),
          instance: instanceName(),
        },
      });
      void event.finish();
    }
    if (spent > 0 && charge) {
      const job = fromRow(r) as FileJobRecord;
      const settled = await charge(job, spent).catch(() => null);
      await db
        .update(fileJobs)
        .set(
          settled === null
            ? {
                detail: sql`${fileJobs.detail} || ${JSON.stringify({ settlementFailed: true })}::jsonb`,
                updatedAt: new Date(),
              }
            : {
                chargedUsd: usd(settled.chargedUsd),
                detail: sql`${fileJobs.detail} || ${JSON.stringify(costDetail(settled))}::jsonb`,
                updatedAt: new Date(),
              }
        )
        .where(eq(fileJobs.id, r.id))
        .catch(() => undefined);
    }
  }
  return rows.length;
}

/** The boot sweep's charge for a job a restart cut off (routes/moe/files.ts staleFileJobCharge). */
export type StaleCharge = (job: FileJobRecord, spentUsd: number) => Promise<Settled>;

/**
 * A boot sweep that also catches the jobs whose last beat was still fresh when the server started (an old revision
 * still draining): it runs now, and again once such a job's beat is old enough to be stale. Timers never hold the
 * process open.
 */
export function sweepStaleFileJobsOnBoot(
  db: Database,
  log: Pick<FileLog, "warn" | "error">,
  delaysMs: number[] = [0, staleAfterMs() + 30_000, 5 * 60_000],
  record?: RecordStarter,
  charge?: StaleCharge,
  releaseHold?: (job: FileJobRecord) => Promise<void>
): void {
  for (const delay of delaysMs) {
    const run = () =>
      void failStaleFileJobs(db, staleAfterMs(), record, charge, releaseHold)
        .then((failed) => {
          if (failed) log.warn({ failed }, "file jobs: failed the runs a restart cut off");
        })
        .catch((err: unknown) => log.error({ err }, "file jobs: the stale sweep failed"));
    if (delay === 0) run();
    else setTimeout(run, delay).unref?.();
  }
}
