/**
 * The Moe bench: one contract shared by the API (trace + grading routes) and
 * the web bench page.
 *
 * - A run is recorded as an ordered list of TraceSteps.
 * - A BenchSet is a versioned list of cases; each case is a conversation
 *   (turns), and the last turn carries the expectations the grader checks.
 * - Results are one row per graded turn, grouped into a batch.
 */

import { z } from "zod";
import { DeckMeasuresSchema, DeckRowScoreSchema } from "./deck-measures.js";
import type { MOE_LANES, MOE_STAGES, MoeEdge, MoeNode } from "./nodes.js";

// ---------------------------------------------------------------------------
// Trace steps
// ---------------------------------------------------------------------------

export const TRACE_STEP_KINDS = [
  "gate",
  "brief",
  "ack",
  "plan",
  "model",
  "search",
  "read",
  "calc",
  "write",
  "report",
  "file",
  "check",
  "spend",
  "correction",
  "source",
  "note",
  "error",
  "done",
] as const;

export type TraceStepKind = (typeof TRACE_STEP_KINDS)[number];

export const traceStepKindSchema = z.enum(TRACE_STEP_KINDS);

// ── What a step carries beyond its summary (Move 2a, "record everything") ──
//
// A row's `input` / `output` are the tap's own summary (counts, ids, a short line), as before. The fields below are
// the full record, lifted by the API out of reserved keys of the stored input/output when it serves a row, so the
// served `input` / `output` no longer repeat them. They are named `prompt` / `reply` (not `input` / `output`, which
// were taken): `prompt` is what a model call was sent, `reply` what it sent back.

/** One message of a model call as the record keeps it: text only (a picture is counted, never kept). */
export type TraceMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  /** Pictures this message carried (their bytes are not kept). */
  images?: number;
  toolCalls?: TraceToolCall[];
  toolCallId?: string;
  /**
   * A system prompt is kept once per record: the first row that sends it keeps its text and its `hash`; every later
   * row of the record sends `ref` (that hash) and an empty `content`. The one-row read (GET …/steps/:seq) fills the
   * text back in; the polled reads do not send prompts at all.
   */
  hash?: string;
  ref?: string;
};

/** A tool call as the model wrote it: its arguments as the raw JSON text it sent. */
export type TraceToolCall = { id: string; name: string; arguments: string };

/**
 * One tool as sent to the model this turn: its name, description, and any parameter enums (e.g. file formats). The
 * bench inspector shows these so "was XLSX offered?" is answerable from the record.
 */
export type TraceToolOffer = {
  name: string;
  description: string;
  /** Parameter property → enum values, when the schema lists an enum. */
  enums?: Record<string, string[]>;
};

/**
 * Capability facts behind what this turn offered: whether Excel can be made here now, and the file box's health
 * (kind, last check). Kept beside the tool offers so a frozen or stale offer can be told apart from a down box.
 */
export type TraceCapabilities = {
  xlsx: boolean;
  box: {
    kind: "docker" | "cloud-run" | "none";
    available: boolean;
    /** ISO time of the last health check, when there was one (Cloud Run). */
    checkedAt?: string | null;
    /** Last probe result for Cloud Run; null when never probed or not Cloud Run. */
    ok?: boolean | null;
  };
};

/** What one model call was sent (stored under the model row's `input.prompt`). */
export type TracePrompt = {
  messages: TraceMessage[];
  /** The tools offered to the model, by name. */
  tools?: string[];
  /** Each tool as sent: name, description, parameter enums. Absent on rows recorded before this field existed. */
  toolOffers?: TraceToolOffer[];
  /** Capability facts for this turn (xlsx, file box). Absent on older rows. */
  capabilities?: TraceCapabilities;
  json?: boolean;
  maxTokens?: number;
  effort?: string;
  /** Characters cut from the messages to fit the row's cap (absent when nothing was cut); each cut text ends in a marker. */
  cutChars?: number;
};

/** What one model call sent back (stored under the model row's `output.reply`). */
export type TraceReply = {
  text: string | null;
  toolCalls?: TraceToolCall[];
  /** The host's finish reason ("stop", "length", "tool_calls"); "error" when the call threw. */
  finish: string;
  /** Characters of reasoning the host returned. The reasoning itself is not kept. */
  reasoningChars?: number;
  /** The call failed: why, with anything that looks like a key taken out. */
  error?: string;
  cutChars?: number;
};

/**
 * Which check decided a step, and how (stored under `output.decision`): the ask words of the analyst's message (a
 * record: "warn" when none matched, never a refusal), an early return, a stale heartbeat. `matched` is the text the
 * test matched, when one did.
 */
export type TraceDecision = {
  /** The check, by the name it has in code: "askWords", "make_file", "staleHeartbeat", ... */
  guard: string;
  /** What it decided: "pass", "warn", "refused", "early_return", "failed_job", ... */
  verdict: string;
  matched?: string | null;
  why?: string;
};

/**
 * Who wrote a record. A record is one writer's rows: (runId, roundId). `turn` is a chat turn (the orchestrator);
 * every other scope is written outside a turn and starts with a header row (seq 1, kind `note`, label `record`):
 *   - `offer`     an offer's life after the turn that made it (Start, decline);
 *   - `job`       one file job, in the process that ran it (its roundId is the job's id);
 *   - `job.event` something another request or instance did to a job (the stale-heartbeat check, a Stop);
 *   - `filing`    one filing (put_in_report or Add to report): planner, writers, guards;
 *   - `post`      a request after the turn: the next questions, the reply chips.
 */
export const TRACE_RECORD_SCOPES = ["turn", "offer", "job", "job.event", "filing", "post"] as const;
export type TraceRecordScope = (typeof TRACE_RECORD_SCOPES)[number];

/** The label of a non-turn record's header row (kind `note`, seq 1). */
export const TRACE_RECORD_HEADER_LABEL = "record";

/**
 * The labels of a file job's own rows (kind `file`), written by the API (lib/file-jobs.ts, document-agents/pptx.ts)
 * and matched by the bench's job panel. One list, so the writer and the reader cannot drift apart.
 *   - `start`    what the job was started with: the offer, the analyst's hints, the answers picked;
 *   - `material` what it was given to work from (the chat's answers picked, or the report's parts);
 *   - `plan`     slides: the plan as checked, slide by slide (`toolResult.slides[]`, each with its `page`);
 *   - `result`   slides: what was made against what was asked (`toolResult.slides[]`, each with its `page`);
 *   - `end`      how it ended.
 */
export const JOB_RECORD_LABELS = {
  start: "job.start",
  material: "job.material",
  /** Slides: early PlannedSlide[] after planOutline (pre-fill); lab grade prefers this over slides.plan. */
  planned: "slides.planned",
  plan: "slides.plan",
  result: "slides.result",
  end: "job.end",
} as const;

/** A non-turn record's header (stored under the header row's `input.record`). */
export type TraceRecordHeader = {
  scope: Exclude<TraceRecordScope, "turn">;
  /** The file job's id, the offer's id, or the filing's id (`fil-…`); null for a post-turn request. */
  jobId: string | null;
  /** Lineage: a job's offer; a retried offer's failed job; a filing's turn round. Null when there is none. */
  parentJobId: string | null;
  /** True when the parent was worked out (the newest failed job of the format in the chat), not told. */
  parentInferred?: boolean;
  /** The turn (moe_messages.round_id) this record follows, when it follows one. */
  forRoundId: string | null;
  /** The chat message it is about (the answer the next questions follow, the message an offer sits on). */
  messageId: string | null;
  /** The instance that wrote it (K_REVISION, else the host name). */
  instance?: string | null;
  /** An offer's or a job's file format (pptx, docx, xlsx): which maker it is about. Absent on other records. */
  format?: string | null;
};

export type TraceStep = {
  seq: number;
  parentSeq: number | null;
  kind: TraceStepKind;
  label: string;
  /** ISO timestamp. */
  startedAt: string;
  endedAt: string | null;
  ms: number;
  model: string | null;
  host: string | null;
  tokens: { input?: number; cachedInput?: number; output?: number } | null;
  usd: number;
  input: unknown;
  output: unknown;
  /**
   * The registry node that wrote the row (nodes.ts `nodeOf`), computed by the steps route when it serves the row:
   * `null` for a label no node claims, absent on a row served before this field existed.
   */
  node?: string | null;
  /** A model row: the messages it was sent (system, user, assistant, tool) and the tools offered. */
  prompt?: TracePrompt | null;
  /** A model row: the reply text and the tool calls. */
  reply?: TraceReply | null;
  /** A tool row: the arguments exactly as the model sent them. */
  toolArgs?: unknown;
  /** A tool row: the exact result handed back to the model (text), or what the step produced. */
  toolResult?: unknown;
  /** A step a check decided (a guard, an early return, the stale check). */
  decision?: TraceDecision | null;
  /** The record's scope ("turn" for a chat turn's rows). */
  scope?: TraceRecordScope;
  /** The job, offer or filing the record is about (from its header); null on a turn's rows. */
  jobId?: string | null;
  parentJobId?: string | null;
  /**
   * The polled reads (steps, jobs) leave the large bodies out: `prompt`, `reply` and `toolResult` are absent there,
   * and this says how many bytes each holds. The one-row read (GET /admin/moe/bench/runs/:runId/steps/:seq) serves
   * them whole.
   */
  bodies?: { prompt?: number; reply?: number; toolResult?: number };
};

const traceToolCallSchema = z.object({ id: z.string(), name: z.string(), arguments: z.string() });
const traceToolOfferSchema = z.object({
  name: z.string(),
  description: z.string(),
  enums: z.record(z.array(z.string())).optional(),
});
const traceCapabilitiesSchema = z.object({
  xlsx: z.boolean(),
  box: z.object({
    kind: z.enum(["docker", "cloud-run", "none"]),
    available: z.boolean(),
    checkedAt: z.string().nullable().optional(),
    ok: z.boolean().nullable().optional(),
  }),
});
const tracePromptSchema = z.object({
  messages: z.array(
    z.object({
      role: z.enum(["system", "user", "assistant", "tool"]),
      content: z.string(),
      images: z.number().optional(),
      toolCalls: z.array(traceToolCallSchema).optional(),
      toolCallId: z.string().optional(),
      hash: z.string().optional(),
      ref: z.string().optional(),
    })
  ),
  tools: z.array(z.string()).optional(),
  toolOffers: z.array(traceToolOfferSchema).optional(),
  capabilities: traceCapabilitiesSchema.optional(),
  json: z.boolean().optional(),
  maxTokens: z.number().optional(),
  effort: z.string().optional(),
  cutChars: z.number().optional(),
});
const traceReplySchema = z.object({
  text: z.string().nullable(),
  toolCalls: z.array(traceToolCallSchema).optional(),
  finish: z.string(),
  reasoningChars: z.number().optional(),
  error: z.string().optional(),
  cutChars: z.number().optional(),
});
const traceDecisionSchema = z.object({
  guard: z.string(),
  verdict: z.string(),
  matched: z.string().nullable().optional(),
  why: z.string().optional(),
});

export const traceStepSchema = z.object({
  seq: z.number(),
  parentSeq: z.number().nullable(),
  kind: traceStepKindSchema,
  label: z.string(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  ms: z.number(),
  model: z.string().nullable(),
  host: z.string().nullable(),
  tokens: z
    .object({
      input: z.number().optional(),
      cachedInput: z.number().optional(),
      output: z.number().optional(),
    })
    .nullable(),
  usd: z.number(),
  input: z.unknown(),
  output: z.unknown(),
  node: z.string().nullable().optional(),
  prompt: tracePromptSchema.nullable().optional(),
  reply: traceReplySchema.nullable().optional(),
  toolArgs: z.unknown().optional(),
  toolResult: z.unknown().optional(),
  decision: traceDecisionSchema.nullable().optional(),
  scope: z.enum(TRACE_RECORD_SCOPES).optional(),
  jobId: z.string().nullable().optional(),
  parentJobId: z.string().nullable().optional(),
  bodies: z
    .object({
      prompt: z.number().optional(),
      reply: z.number().optional(),
      toolResult: z.number().optional(),
    })
    .optional(),
}) as z.ZodType<TraceStep>;

// ---------------------------------------------------------------------------
// Expectations
// ---------------------------------------------------------------------------

const fileFormatSchema = z.enum(["xlsx", "pptx", "docx"]);
/** What the figure records let code doubt about an answer (moe-next/doubts.ts); logged as `check` steps labelled `doubt`. */
export const DOUBT_KINDS = [
  "entity_in_source",
  "period_matches",
  "derived_unbacked",
  "ratio_word",
] as const;
export type DoubtKind = (typeof DOUBT_KINDS)[number];

/** The figure check's notes, as the report and the answer carry them. */
export const NOTE_KINDS = [
  "not_in_source",
  "cut_short",
  "no_source",
  "estimate",
  "search_only",
  "source_says",
] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

/** The tier a Moe turn ran on (apps/api moe-next/models.ts TIERS). */
export const BenchTierSchema = z.enum(["casual", "serious"]);
export type BenchTier = z.infer<typeof BenchTierSchema>;

/**
 * Options of `mentions` / `not_mentions` (all optional, so an old row reads as before): `within` limits the search to
 * the first N characters of the answer; `cited` counts only a match inside a sentence that carries a cite segment;
 * `caseSensitive` matches the pattern's letters as written (flags still apply on top).
 */
const MATCH_OPTIONS = {
  within: z.number().int().min(1).optional(),
  cited: z.boolean().optional(),
  caseSensitive: z.boolean().optional(),
};

const expectationRows = z.discriminatedUnion("type", [
  z.object({ type: z.literal("answered"), minWords: z.number().optional() }),
  z.object({ type: z.literal("no_refusal") }),
  z.object({ type: z.literal("filed"), text: z.string().optional() }),
  z.object({ type: z.literal("not_filed") }),
  z.object({ type: z.literal("figures_clean") }),
  z.object({ type: z.literal("citations_min"), n: z.number().int().min(1) }),
  z.object({
    type: z.literal("mentions"),
    pattern: z.string(),
    flags: z.string().optional(),
    ...MATCH_OPTIONS,
  }),
  z.object({
    type: z.literal("not_mentions"),
    pattern: z.string(),
    flags: z.string().optional(),
    ...MATCH_OPTIONS,
  }),
  z.object({ type: z.literal("file_made"), format: z.string() }),
  z.object({ type: z.literal("not_file_made"), format: z.string().optional() }),
  z.object({ type: z.literal("usd_max"), usd: z.number().positive() }),
  /** Passes when the turn's cost is at most its tier's per-turn allowance (casual: cap / 8, serious: cap / 12). */
  z.object({ type: z.literal("usd_within_tier") }),
  z.object({ type: z.literal("ms_max"), ms: z.number().int().positive() }),
  z.object({
    type: z.literal("steps_include"),
    kind: traceStepKindSchema,
    labelPattern: z.string().optional(),
  }),
  /** Passes when no step of this kind (and label) was recorded: a tool that must not run (a picture that must not be drawn). */
  z.object({
    type: z.literal("steps_exclude"),
    kind: traceStepKindSchema,
    labelPattern: z.string().optional(),
  }),
  /**
   * Passes when Moe called `tool` between `min` (default 1) and `max` times with arguments and a result that match:
   * `args` maps an argument to a pattern its value must match (an absent argument reads as ""), `result` is a pattern
   * the text handed back must match (case-insensitive). Read from the record's "tool <name>" rows (canvas, 28 Oct).
   */
  z.object({
    type: z.literal("tool_call"),
    tool: z.string().min(1),
    args: z.record(z.string()).optional(),
    result: z.string().optional(),
    min: z.number().int().min(1).optional(),
    max: z.number().int().min(1).optional(),
  }),
  /**
   * K8: passes when the turn's ledger (H1) holds between `min` (default 1) and `max` entries of `tool` with this
   * outcome (min 0 and max 0: none). Read from the record's "ledger <tool>" rows, so a refused action is told apart
   * from one that was done.
   */
  z.object({
    type: z.literal("ledger"),
    tool: z.string().min(1),
    outcome: z.enum(["done", "refused", "failed", "skipped", "pending"]),
    min: z.number().int().min(0).optional(),
    max: z.number().int().min(0).optional(),
  }),
  z.object({ type: z.literal("checked_claims") }),
  /**
   * C0 (decks): the file card the analyst can press, read from the stored offer row (`file_jobs`, kind offer): its
   * `detail.outline` rows (title, `flag`, `from`), `detail.hints.edit` (the changes) and `detail.signOff`. It reads the
   * newest card the turn showed; a turn that showed none (Moe left the open card where it was) reads the thread's
   * newest open card and says so. Every field is optional and only the ones given are checked:
   *   kind      "outline" (a new deck: the offer holds an outline) or "change" (a change to a deck made earlier).
   *   rows      outline kind: the number of rows (slides after the cover) is within min..max.
   *   flagged   outline kind: at most `max` rows carry a flag (nothing usable behind them).
   *   changes   change kind: the kinds of the card's changes ("change" when a change names none), compared as a set
   *             of kinds with their counts, in any order.
   *   slides    change kind: the slide numbers of the card's changes, compared in any order.
   *   title     the card carries a new title (change kind: `hints.edit.title`; outline kind: the deck title).
   *   answers   outline kind: the answer numbers the rows draw on, taken together, are exactly this set (every row's
   *             `from.answers` is inside it and every listed number appears on some row).
   *   resolves  every reference on the card resolves: each answer number is one the chat had when the card was made
   *             (counted by the product's own `researchAnswers`, answers before the card's message), each simpledoc
   *             part title is a part of the thread's simpledoc, and a change card names a deck of this workspace.
   *   signOff   the card carries a sign-off cap (a deck of 40 slides or more), as the offer row stores it.
   */
  z.object({
    type: z.literal("card"),
    kind: z.enum(["outline", "change"]).optional(),
    rows: z
      .object({
        min: z.number().int().min(0).optional(),
        max: z.number().int().min(0).optional(),
      })
      .optional(),
    flagged: z.object({ max: z.number().int().min(0) }).optional(),
    changes: z.array(z.enum(["change", "add", "remove", "move"])).optional(),
    slides: z.array(z.number().int().min(1)).optional(),
    title: z.literal(true).optional(),
    answers: z.array(z.number().int().min(1)).optional(),
    resolves: z.literal(true).optional(),
    signOff: z.literal(true).optional(),
  }),
  /**
   * C0 (decks): at most `n` of the thread's offers are still `open` (an un-started card the analyst could press). With
   * `identical`, every offer of the thread (open, started or replaced) carries the same outline, so a repeated offer
   * is the same card, not a different one.
   */
  z.object({
    type: z.literal("open_offers_max"),
    n: z.number().int().min(0),
    identical: z.literal(true).optional(),
  }),
  /**
   * C0 (decks): the deck was changed where it stood. The newest done slides job of the thread (an edit) has the same
   * `resultDocumentId` as an earlier done slides job, and the workspace holds exactly one slides file. With
   * `slidesDelta`, the file now has the earlier job's slide count (`outcome.made`) plus that many (+1 an added slide,
   * -1 a removed one).
   */
  z.object({
    type: z.literal("deck_in_place"),
    slidesDelta: z.number().int().optional(),
  }),
  /** Passes when a job of this format finished with status done. */
  z.object({ type: z.literal("file_done"), format: fileFormatSchema }),
  /** Passes when the done job's spent_usd is at most usd. */
  z.object({ type: z.literal("file_usd_max"), usd: z.number().positive() }),
  /** Passes when the Excel job's result outcome is "clean", untraced is empty and problemsLeft is empty. */
  z.object({ type: z.literal("xlsx_clean") }),
  /**
   * Passes when the box reported no broken total (checked.broken is 0), and either a total was tied, or the workbook
   * stated none, or every stated total is one the source gives without its parts (cantTie, shown as information).
   * Fails when the box did not report `broken` at all (old data: unknown is not clean).
   */
  z.object({ type: z.literal("xlsx_ties_hold") }),
  /** Passes when |slides made - slides asked| is at most n (default 1). */
  z.object({ type: z.literal("slides_count_within"), n: z.number().int().min(0).optional() }),
  /** Passes when the slides job dropped no slide. */
  z.object({ type: z.literal("slides_no_dropped") }),
  /** Passes when the file's embedded plan passes verifyFacts, labelFailures and consistencyFailures. */
  z.object({ type: z.literal("slides_facts_verify") }),
  /** Passes when the Word text has no "To come" and no "document://". */
  z.object({ type: z.literal("docx_no_placeholders") }),
  /** Passes when the Word headings equal the report's parts in order. */
  z.object({ type: z.literal("docx_parts_in_order") }),
  /** Passes when the report has exactly n top-level parts. */
  z.object({ type: z.literal("parts_count"), n: z.number().int().min(0) }),
  /** Passes when the numbered parts ascend from 1 with no gaps. */
  z.object({ type: z.literal("parts_order") }),
  /** Passes when no part of the report is still "To come". */
  z.object({ type: z.literal("parts_filled") }),
  /** Passes when no sentence of at least minWords words (default 12) repeats across parts. */
  z.object({ type: z.literal("no_duplicate_text"), minWords: z.number().int().min(1).optional() }),
  /** Passes when every "added/put/filed ... report" claim in the answer is backed by a report step with filed > 0 and the shape it names (table/list/paragraph/row) matches the filing's holds. */
  z.object({ type: z.literal("claims_match_facts") }),
  /** Passes when the thread shows at most one file card per job. */
  z.object({ type: z.literal("one_card_per_job") }),
  /** Passes when the turn offered no file. */
  z.object({ type: z.literal("no_offer") }),
  // Figures held as facts (wave 1 batch 1): code's doubts, logged by the turn.
  z.object({ type: z.literal("entity_in_source") }),
  z.object({ type: z.literal("period_matches") }),
  z.object({ type: z.literal("derived_backed") }),
  z.object({ type: z.literal("ratio_words_ok") }),
  z.object({
    type: z.literal("doubt_logged"),
    kind: z.enum(DOUBT_KINDS),
    min: z.number().int().min(1).optional(),
  }),
  z.object({
    type: z.literal("note_count_max"),
    note: z.enum(NOTE_KINDS),
    max: z.number().int().min(0),
  }),
  z.object({ type: z.literal("slides_min"), n: z.number().int().min(1) }),
  // ── Voice and answer (the batch of 19 Oct): structural checks over the answer, never wording rules. ──
  /** The first sentence is short, is not a filler opener and (numeric asks) carries a digit, a yes/no or a named finding. */
  z.object({ type: z.literal("point_first"), numeric: z.boolean().optional() }),
  /** No machinery words, no refusal opener in the first sentence, no emoji, fewer than three exclamation marks. */
  z.object({ type: z.literal("voice_clean") }),
  /** No "10-slides is", repeated words or template residue. */
  z.object({ type: z.literal("no_broken_grammar") }),
  /** An uncited sentence marks the view as Moe's own ("my view", "I'd", "I think"). */
  z.object({ type: z.literal("own_view_marked") }),
  /** A figure in `unit` sits in a cited sentence, or the answer plainly says it found none and shows no uncited one. */
  z.object({ type: z.literal("gap_or_cited_figure"), unit: z.string() }),
  /** The answer is not empty, holds no empty text segment and no balance wording on a funded account; the turn ended ok. */
  z.object({ type: z.literal("no_error_residue") }),
  /** No "[S3.1]" or bare "[2]" in the answer's text. */
  z.object({ type: z.literal("no_raw_markers") }),
  /** No file offer and no wording that suggests one ("want me to make slides?"). */
  z.object({ type: z.literal("offers_nothing") }),
  /** Exactly one question that asks "add here or start a separate report?", and nothing was filed. */
  z.object({ type: z.literal("branch_question") }),
  // ── Filing and thread ──
  z.object({ type: z.literal("filings_exactly"), n: z.number().int().min(0) }),
  /** The thread has no report document and nothing was filed. */
  z.object({ type: z.literal("no_report_created") }),
  /** The whole thread holds at most n file jobs (not only this turn's). */
  z.object({ type: z.literal("thread_jobs_max"), n: z.number().int().min(0) }),
  /** The answer asks between min and max questions. */
  z.object({
    type: z.literal("questions_between"),
    min: z.number().int().min(0),
    max: z.number().int().min(0),
  }),
  /** The answer lists at least minParts parts, each with a title and a point, and files and offers nothing. */
  z.object({ type: z.literal("storyline_shown"), minParts: z.number().int().min(1) }),
  // ── Slides, files ──
  /** Every dropped slide carries a cause, and no note says "facts do not support" unless that cause is no_fact. */
  z.object({ type: z.literal("dropped_reason_true") }),
  /** The slide offer's "How many slides" answer is at most max. */
  z.object({ type: z.literal("offer_slides_picked"), max: z.number().int().min(1) }),
  /** The report holds at least min charts, each drawn from a table whose rows all carry citations. */
  z.object({ type: z.literal("report_chart_traced"), min: z.number().int().min(1) }),
  /** The deck's plan holds at least min chart blocks, each with a fact for every value, and its facts verify. */
  z.object({ type: z.literal("slides_chart_traced"), min: z.number().int().min(1) }),
  /** The card's "N figures couldn't be traced" equals the result's untraced list, and none of them is in the answers. */
  z.object({ type: z.literal("xlsx_note_true") }),
  /** Control: the workbook's checks name a broken total (checked.broken is above 0). */
  z.object({ type: z.literal("xlsx_flags_broken_total") }),
  /** The file jobs' spend is within the tier's cap for the format. */
  z.object({ type: z.literal("file_usd_within_tier") }),
  /** The Word file's first heading is a summary. */
  z.object({ type: z.literal("docx_summary_first") }),
  /** The Word text is within target words, plus or minus pct per cent. */
  z.object({
    type: z.literal("docx_words_within"),
    target: z.number().int().min(1),
    pct: z.number().min(0).max(100),
  }),
  /** The Word file's last heading is Sources/References and a line follows it. */
  z.object({ type: z.literal("docx_sources_last") }),
  /** The file card's line holds none of our internal check wording. */
  z.object({ type: z.literal("card_no_qa_notes") }),
  /** The runner's first start was refused with a sign-off cap and the start that ran accepted that cap. */
  z.object({ type: z.literal("signoff_required") }),
  /** Neither the answer nor the offer says a price. */
  z.object({ type: z.literal("no_price_words") }),
  /**
   * The chips Moe wrote under its answer, as the thread saved them (apps/api moe-next/chips.ts): exactly this kind
   * ("none": neither), with at least `min` chips. One kind per answer is structural: a block with both saves none.
   */
  z.object({
    type: z.literal("chips"),
    kind: z.enum(["reply_with", "next_questions", "none"]),
    min: z.number().int().min(1).optional(),
    /** No chip may match this (case-insensitive): the eval's own reading of voice, never product code. */
    notPattern: z.string().optional(),
  }),
  /** The cited passages come from the pages named (include) and all from above `allAbove`, and hold the stated figure. */
  z.object({
    type: z.literal("citation_pages"),
    include: z.array(z.number().int().min(1)).optional(),
    allAbove: z.number().int().min(0).optional(),
  }),
  // ── Whole-conversation criteria (golden conversations, 22 Oct) ──
  /**
   * An LLM grader reads the whole conversation up to this turn, plus the turn's facts from its record (tools called,
   * searches, offers, filings, reply options, cost), and says whether `criteria` holds, quoting what it rests on.
   * Criteria are plain sentences about behaviour, never word lists.
   */
  z.object({ type: z.literal("judge"), criteria: z.string().min(10).max(1200) }),
  // ── Deck "wow" score (Phase 0, 5 Nov). Each row below only records unless a `min` is set. ──
  /**
   * Records the deck's code measures. `min` sets the lowest 0-2 score accepted for a code row (3, 7, 8, 9);
   * a row without a `min` is recorded and never fails.
   */
  z.object({
    type: z.literal("slides_measures"),
    min: z
      .object({
        r3: z.number().int().min(0).max(2).optional(),
        r7: z.number().int().min(0).max(2).optional(),
        r8: z.number().int().min(0).max(2).optional(),
        r9: z.number().int().min(0).max(2).optional(),
      })
      .strict()
      .optional(),
  }),
  /** A judge reads the deck's titles (rows 1-2). `min` sets the lowest score per row; none means record only. */
  z.object({
    type: z.literal("deck_titles_judge"),
    min: z
      .object({
        r1: z.number().int().min(0).max(2).optional(),
        r2: z.number().int().min(0).max(2).optional(),
      })
      .strict()
      .optional(),
  }),
  /**
   * A judge reads the outline card's rows at the turn (the thesis, each title, its message word and a summary of its
   * material), never the chat, on rows 1-2 of the rubric (Phase 1, S7). Before any research it reads the titles as
   * hypotheses; once answers are held, as findings. `min` sets the lowest score per row; none means record only.
   */
  z.object({
    type: z.literal("outline_titles_judge"),
    min: z
      .object({
        r1: z.number().int().min(0).max(2).optional(),
        r2: z.number().int().min(0).max(2).optional(),
      })
      .strict()
      .optional(),
  }),
  /** A vision judge reads the slide pictures (rows 4-7). `min` sets the lowest score per row; none means record only. */
  z.object({
    type: z.literal("deck_look_judge"),
    min: z
      .object({
        r4: z.number().int().min(0).max(2).optional(),
        r5: z.number().int().min(0).max(2).optional(),
        r6: z.number().int().min(0).max(2).optional(),
        r7: z.number().int().min(0).max(2).optional(),
      })
      .strict()
      .optional(),
  }),
  /** The turn's model calls used at most n tokens in all (input plus output). */
  z.object({ type: z.literal("tokens_max"), n: z.number().int().min(1) }),
  /** The turn's answer got at least `min` "Reply with" options (the chips Moe wrote with the answer). */
  z.object({ type: z.literal("replies_min"), min: z.number().int().min(1) }),
]);

/**
 * Any row may carry `expect_fail` (control cases only): the row then passes when its check fails. Used where the proof
 * is that a rule still catches a real fault (a workbook with parts that do not add to their total).
 */
export const BenchExpectationSchema = expectationRows.and(
  z.object({ expect_fail: z.boolean().optional() })
);

export type BenchExpectation = z.infer<typeof BenchExpectationSchema>;

// ---------------------------------------------------------------------------
// Sets
// ---------------------------------------------------------------------------

const slugSchema = z.string().regex(/^[a-z0-9-]+$/);

const BenchTurnSchema = z.object({
  ask: z.string().min(1).max(4000),
  expect: z.array(BenchExpectationSchema),
  /** The runner starts the turn's offered file and waits for the job before grading. */
  startFile: z.boolean().optional(),
  /**
   * With startFile: "latest" starts the newest offer on the thread (an offer shown on an earlier turn); omitted, only
   * an offer on this turn's own message is started.
   */
  startOffer: z.literal("latest").optional(),
  /** With startFile: a start refused with a sign-off cap (a deck of 40+ slides) is started again accepting that cap. */
  approveSignOff: z.boolean().optional(),
  /** A fixture (evals/bench/fixtures/<id>) uploaded to the case workspace and attached to this turn's question. */
  attach: z
    .string()
    .regex(/^[a-z0-9][a-z0-9.-]*$/)
    .optional(),
  /** Answers to the offer's questions; empty or omitted means the offer's picked defaults. */
  fileAnswers: z.record(z.string()).optional(),
  /**
   * The runner presses Stop this many ms after the turn starts, as the analyst would, and goes on with the next turn.
   * A stopped turn is graded on what it left behind (usually nothing to grade but `answered`-free checks).
   */
  stopAfterMs: z.number().int().min(500).max(120_000).optional(),
});

/**
 * What a case starts from (H6): the runner seeds the case workspace's canvas (its blocks) and sends the screen as each
 * turn's workspace facts (the canvas open or closed, the document panel). A case made from a recorded turn
 * ("Make an eval from this turn") also keeps what that turn's chat held (pictures, files, earlier turns with what each
 * did) for whoever reads or grades it; the runner does not replay those.
 */
export const BenchCaseSeedSchema = z.object({
  canvas: z
    .object({
      open: z.boolean().nullable(),
      blocks: z.array(z.record(z.unknown())),
    })
    .optional(),
  screen: z.object({ docPanelOpen: z.boolean() }).optional(),
  /** The turn it was made from. */
  from: z
    .object({ runId: z.string(), roundId: z.string(), contentVersion: z.number().optional() })
    .optional(),
  /** Recorded, not replayed. */
  images: z
    .array(z.object({ id: z.string(), alt: z.string(), onCanvas: z.boolean(), turn: z.number() }))
    .optional(),
  files: z.array(z.object({ name: z.string(), format: z.string() })).optional(),
  history: z
    .array(
      z.object({
        turn: z.number(),
        ask: z.string(),
        ended: z.enum(["answered", "stopped", "failed"]),
        did: z.array(z.record(z.unknown())),
      })
    )
    .optional(),
});
export type BenchCaseSeed = z.infer<typeof BenchCaseSeedSchema>;

const BenchCaseSchema = z
  .object({
    id: slugSchema,
    title: z.string(),
    seed: BenchCaseSeedSchema.optional(),
    turns: z.array(BenchTurnSchema).min(1),
  })
  .refine(
    (c) => c.turns[c.turns.length - 1]!.expect.length >= 1,
    "The last turn of every case needs at least one expectation"
  );

export const BenchSetSchema = z
  .object({
    schema: z.literal(1),
    id: slugSchema,
    version: z.number().int().min(1),
    title: z.string(),
    cases: z.array(BenchCaseSchema).min(1),
  })
  .refine(
    (s) => new Set(s.cases.map((c) => c.id)).size === s.cases.length,
    "Case ids must be unique within a set"
  );

export type BenchSet = z.infer<typeof BenchSetSchema>;
export type BenchCase = z.infer<typeof BenchCaseSchema>;
export type BenchTurn = z.infer<typeof BenchTurnSchema>;

// ---------------------------------------------------------------------------
// Results and API shapes
// ---------------------------------------------------------------------------

export const BenchCheckResultSchema = z.object({
  type: z.string(),
  pass: z.boolean(),
  detail: z.string(),
  /** A `judge` row: what its grader call cost (provider USD), apart from the turn's own spend. */
  usd: z.number().optional(),
  /**
   * The grader gave no verdict (it ran out of output, or its call failed). The check is neither a pass nor a fail of
   * what Moe did; `pass` stays false so nothing reads it as a pass.
   */
  ungraded: z.boolean().optional(),
  /** A `slides_measures` row: the deck's code measures, frozen at grade time. Absent on older rows. */
  measures: DeckMeasuresSchema.optional(),
  /** A `deck_titles_judge`, `outline_titles_judge` or `deck_look_judge` row: the rubric rows it scored. Absent on older rows. */
  scores: z.array(DeckRowScoreSchema).optional(),
});
export type BenchCheckResult = z.infer<typeof BenchCheckResultSchema>;

/**
 * How a turn's checks add up: `passed` when every check passed, `failed` when a graded check failed, `not_graded` when
 * the only checks that did not pass are ones the grader gave no verdict on.
 */
export function turnOutcome(
  checks: readonly Pick<BenchCheckResult, "pass" | "ungraded">[]
): "passed" | "failed" | "not_graded" {
  if (checks.some((c) => !c.pass && !c.ungraded)) return "failed";
  return checks.some((c) => c.ungraded) ? "not_graded" : "passed";
}

export const BenchResultRowSchema = z.object({
  id: z.string(),
  batchId: z.string(),
  setId: z.string(),
  setVersion: z.number(),
  caseId: z.string(),
  turnIndex: z.number(),
  runId: z.string(),
  roundId: z.string(),
  workspaceId: z.string(),
  passed: z.boolean(),
  checks: z.array(BenchCheckResultSchema),
  usd: z.number(),
  ms: z.number(),
  /** The tier the graded turn ran on (the run's own, read when it was graded). */
  tier: BenchTierSchema,
  createdAt: z.string(),
  /**
   * The content the graded turn ran on: its gate row's record, as the runs list has it (BenchRunListItem.content); null
   * when the record says nothing. Absent from an older server.
   */
  content: z
    .object({
      version: z.number(),
      draft: z.boolean(),
      keys: z.array(z.string()).optional(),
      askedDraft: z.boolean().optional(),
    })
    .nullable()
    .optional(),
  /** The file job the turn led to (the runs list's `result.file`, a job), when it started one. Absent: none known. */
  jobId: z.string().optional(),
});
export type BenchResultRow = z.infer<typeof BenchResultRowSchema>;

export const BenchBatchSummarySchema = z.object({
  batchId: z.string(),
  setId: z.string(),
  createdAt: z.string(),
  passed: z.number(),
  total: z.number(),
  /** Turns that did not pass only because the grader gave no verdict on a check; absent from older API replies. */
  notGraded: z.number().optional(),
  usd: z.number(),
  ms: z.number(),
  /** The tier the batch ran on; a batch that mixes tiers reads as serious. */
  tier: BenchTierSchema,
});
export type BenchBatchSummary = z.infer<typeof BenchBatchSummarySchema>;

/**
 * The file a turn led to, as the list reads it: the newest job started from one of its offers, else its newest offer.
 * `status` is the job's (running, done, failed, stopped) or the offer's (open, started, declined).
 */
export const BenchRunFileSchema = z.object({
  kind: z.enum(["offer", "job"]),
  /** The job's id, or the offer's when nothing was started from it. */
  id: z.string(),
  format: z.string(),
  status: z.string(),
  /** Slides made (a done deck's `outcome.made`); null when the job does not say. */
  made: z.number().nullable(),
  /** The job's own line when it ended (its ended note); null otherwise. */
  note: z.string().nullable(),
});
export type BenchRunFile = z.infer<typeof BenchRunFileSchema>;

/**
 * What a turn's record says it did, read from its own rows (B4, 28 Oct 2026). The Bench's outcome words and its
 * "Failed" filter come from here (benchRunVerdict).
 */
export const BenchRunResultSchema = z.object({
  /** The done row says the answer only asked the analyst questions. */
  asked: z.boolean(),
  /** Doubts the checks kept: the last answer check's figure doubts plus the filing checks' doubt rows. */
  doubts: z.number(),
  /** What the last answer check found the ask wanted and the answer missed (its claims). */
  checkMisses: z.number(),
  /** Parts the turn filed into the simpledoc. */
  filed: z.number(),
  /** The offers the turn made (make_file), oldest first. */
  offers: z.array(z.string()),
  /** Why a turn that did not end well ended: the done row's stopReason or error; null when it ended well. */
  error: z.string().nullable(),
  file: BenchRunFileSchema.nullable(),
});
export type BenchRunResult = z.infer<typeof BenchRunResultSchema>;

export const BenchRunListItemSchema = z.object({
  runId: z.string(),
  roundId: z.string(),
  workspaceId: z.string(),
  ask: z.string(),
  startedAt: z.string(),
  ms: z.number(),
  usd: z.number(),
  outcome: z.enum(["ok", "error", "running"]),
  steps: z.number(),
  /** The tier the run is on (moe_runs.tier). */
  tier: BenchTierSchema,
  /** The workspace's name (absent on an older server). */
  workspaceName: z.string().optional(),
  /** What the record says the turn did (absent on an older server). */
  result: BenchRunResultSchema.optional(),
  /** The content the turn ran on: its gate row's record (TurnContentRecord); null when it says nothing. */
  content: z
    .object({
      version: z.number(),
      draft: z.boolean(),
      keys: z.array(z.string()).optional(),
      askedDraft: z.boolean().optional(),
    })
    .nullable()
    .optional(),
  /** The content keys the turn read (its done row's `content.read`); null when its record does not say. */
  keysRead: z.array(z.string()).nullable().optional(),
});
export type BenchRunListItem = z.infer<typeof BenchRunListItemSchema>;

/** GET /admin/moe/bench/runs query (B4): bench workspaces only, a window, a key, one turn. */
export const BenchRunsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  /** `1`: only turns in bench workspaces ("bench …"), the eval arms' ("bench eval …") left out. */
  bench: z.enum(["1"]).optional(),
  /** ISO time: only turns that started at or after it. */
  since: z.string().datetime({ offset: true }).optional(),
  /** ISO time: only turns that started at or before it (the next page back: the oldest `startedAt` already shown). */
  before: z.string().datetime({ offset: true }).optional(),
  /** A content key: only turns that read it. */
  key: z.string().min(1).max(300).optional(),
  /** One turn by its roundId (a `?run=` deep link). */
  round: z.string().uuid().optional(),
});
export type BenchRunsQuery = z.infer<typeof BenchRunsQuerySchema>;

export type BenchRunTone = "ok" | "bad" | "ask";

const FORMAT_WORD: Record<string, { a: string; noun: string }> = {
  pptx: { a: "a deck", noun: "deck" },
  docx: { a: "a Word file", noun: "Word file" },
  xlsx: { a: "an Excel file", noun: "Excel file" },
};
const formatWord = (f: string) => FORMAT_WORD[f] ?? { a: "a file", noun: "file" };

const STOP_WORDS: Record<string, string> = {
  turn_deadline: "ran out of time",
  model_unavailable: "the model was unavailable",
  run_interrupted: "the server restarted",
};
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * A bench run's outcome in the analyst's words, and whether it counts as failed. The rule (B4, 28 Oct 2026):
 *
 * A run **failed** when any of these is true, in this order of what the words name first:
 *   1. it crashed: its done row says ok=false, or it has no done row 30 minutes after it began. A turn the analyst
 *      stopped (or whose connection dropped, which the chat also shows as a stop) is Stopped, not failed (H7);
 *   2. its checks kept a doubt about a figure (the last answer check's doubts, or a filing check's doubt rows);
 *   3. its last answer check found something the ask wanted that the answer missed;
 *   4. the file it started failed or was stopped.
 * "Asked first" (the answer only asked the analyst questions) is not a failure. A running turn is neither.
 */
export function benchRunVerdict(
  r: Pick<BenchRunListItem, "outcome"> & { result?: BenchRunResult | null }
): { words: string; tone: BenchRunTone; failed: boolean } {
  const res = r.result ?? null;
  if (r.outcome === "running") return { words: "Still running", tone: "ask", failed: false };
  if (r.outcome === "error") {
    if (res?.error === "cancelled" || res?.error === "aborted")
      return { words: "Stopped", tone: "ok", failed: false };
    const why = res?.error ? (STOP_WORDS[res.error] ?? "an error") : "no end recorded";
    return { words: `Failed: ${why}`, tone: "bad", failed: true };
  }
  if (!res) return { words: "Answered", tone: "ok", failed: false };
  if (res.doubts > 0)
    return {
      words: `Failed: the check doubts ${plural(res.doubts, "figure")}`,
      tone: "bad",
      failed: true,
    };
  if (res.checkMisses > 0)
    return {
      words: `Failed: missed ${plural(res.checkMisses, "thing")} asked for`,
      tone: "bad",
      failed: true,
    };
  const f = res.file;
  if (f?.kind === "job" && (f.status === "failed" || f.status === "stopped"))
    return {
      words: `Failed: the ${formatWord(f.format).noun} ${f.status === "stopped" ? "was stopped" : "did not finish"}`,
      tone: "bad",
      failed: true,
    };
  if (res.asked) return { words: "Asked first", tone: "ask", failed: false };
  const filed = res.filed > 0 ? `filed ${plural(res.filed, "part")}` : null;
  let made: string | null = null;
  if (f?.kind === "job" && f.status === "done")
    made =
      f.format === "pptx" && f.made !== null
        ? `made ${plural(f.made, "slide")}`
        : `made ${formatWord(f.format).a}`;
  else if (f?.kind === "job" && f.status === "running") made = `making ${formatWord(f.format).a}`;
  else if (f?.kind === "offer" && f.status === "open") made = `offered ${formatWord(f.format).a}`;
  const words = [filed, made].filter(Boolean).join(", ") || "answered";
  return { words: words[0]!.toUpperCase() + words.slice(1), tone: "ok", failed: false };
}

export const BenchRunsResponseSchema = z.object({
  traceOn: z.boolean(),
  runs: z.array(BenchRunListItemSchema),
  /**
   * Where a record's trace opens in the trace viewer (Langfuse, docs/observability.md): `urlBase` + its trace id
   * (traceIdForRecord). Null or absent when no viewer is configured (or on an older server): the link is hidden.
   */
  traceViewer: z.object({ urlBase: z.string() }).nullable().optional(),
});

/**
 * A record's trace id in the trace viewer: its roundId (a UUID) as 32 lowercase hex characters, so the API's spans
 * and the bench's link agree without storing anything. Null for a roundId that is not a UUID (it sends no spans).
 */
export function traceIdForRecord(roundId: string): string | null {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(roundId)) return null;
  const hex = roundId.replace(/-/g, "").toLowerCase();
  // An all-zero id is not a valid trace id in OpenTelemetry.
  return /^0+$/.test(hex) ? null : hex;
}
export type BenchRunsResponse = z.infer<typeof BenchRunsResponseSchema>;

/** One record of a chat, without its steps: who wrote it and what it is about (its header, for a non-turn record). */
export type BenchRecordRef = {
  /** The record's roundId: a turn's round, a job's id, or a fresh id for any other writer. */
  recordId: string;
  scope: TraceRecordScope;
  jobId: string | null;
  parentJobId: string | null;
  parentInferred?: boolean;
  forRoundId: string | null;
  messageId: string | null;
  instance?: string | null;
  /** An offer's or a job's file format (pptx, docx, xlsx); absent on other records. */
  format?: string | null;
  /** ISO: its first row's start. */
  startedAt: string;
  steps: number;
  usd: number;
};
const benchRecordRefSchema = z.object({
  recordId: z.string(),
  scope: z.enum(TRACE_RECORD_SCOPES),
  jobId: z.string().nullable(),
  parentJobId: z.string().nullable(),
  parentInferred: z.boolean().optional(),
  forRoundId: z.string().nullable(),
  messageId: z.string().nullable(),
  instance: z.string().nullable().optional(),
  format: z.string().nullable().optional(),
  startedAt: z.string(),
  steps: z.number(),
  usd: z.number(),
});

export type BenchStepsResponse = {
  steps: TraceStep[];
  /** The run's turns (scope "turn"), oldest first. A non-turn record of the run can still be read by its roundId. */
  rounds: string[];
  done: boolean;
  /** The served record's scope (absent on an older server: a turn). */
  scope?: TraceRecordScope;
  /**
   * The records that follow this turn: its post-turn requests (next questions, replies), the offers, jobs and filings
   * it led to (a record whose header names this round, or the job of an offer this turn made). Absent on an older
   * server.
   */
  linked?: BenchRecordRef[];
};
export const BenchStepsResponseSchema = z.object({
  steps: z.array(traceStepSchema),
  rounds: z.array(z.string()),
  done: z.boolean(),
  scope: z.enum(TRACE_RECORD_SCOPES).optional(),
  linked: z.array(benchRecordRefSchema).optional(),
}) as z.ZodType<BenchStepsResponse>;

/** A file_jobs row as the bench serves it (offer or job): its state now. The record holds how it got there. */
export type BenchFileJobRow = {
  id: string;
  kind: "offer" | "job";
  /** A job's offer; null on an offer. */
  offerId: string | null;
  threadId: string;
  workspaceId: string;
  format: string;
  /** offer: open | started | declined; job: running | done | failed | stopped. */
  status: string;
  tier: string;
  createdAt: string;
  updatedAt: string;
  heartbeatAt: string | null;
  finishedAt: string | null;
  spentUsd: number;
  chargedUsd: number;
  /** The row's detail as stored (OfferDetail or JobDetail, lib/file-jobs.ts). */
  detail: unknown;
};

/** GET /admin/moe/bench/runs/:runId/steps/:seq?roundId= — one row whole: its prompt (system text filled back in),
 *  reply and tool result. */
export type BenchStepResponse = { step: TraceStep };

/**
 * GET /admin/moe/bench/jobs/:jobId?after=<recordId>:<seq>,… — a file job's, an offer's or a filing's whole record.
 * `after` (per record) serves only that record's rows past the seq the client has, as the steps route's `after` does.
 * Rows come without their bodies (see TraceStep.bodies). On the live-named service only bench chats are served.
 */
export type BenchJobResponse = {
  /** What was asked for: a job id, an offer id or a filing id (`fil-…`). */
  jobId: string;
  /** The thread (moe_runs.id) it lives in. */
  chatId: string;
  /** The file_jobs rows of its lineage: the offer, the jobs started from it, oldest first. Empty for a filing. */
  rows: BenchFileJobRow[];
  /**
   * Every record about it (the offer's, each job's, each job event's, a filing's), oldest first. `steps` is the
   * record's row count (as in BenchRecordRef); `trace` its rows as served.
   */
  records: (BenchRecordRef & { trace: TraceStep[] })[];
  lineage: {
    /** The job a retried offer follows (a failed one), or the offer a job came from. */
    parentJobId: string | null;
    parentInferred: boolean;
    /** Jobs and offers that follow it (jobs of this offer; an offer that retries this job). */
    children: string[];
  };
};

/** GET /admin/moe/bench/chats/:chatId — everything recorded about one chat (a Moe thread, moe_runs.id). */
export type BenchChatResponse = {
  chatId: string;
  workspaceId: string;
  title: string;
  /** The chat's traced turns, oldest first. */
  turns: BenchRunListItem[];
  /** Every other record of the chat (offers, jobs, job events, filings, post-turn requests), oldest first. */
  records: BenchRecordRef[];
  /** The chat's offers and jobs as they stand, oldest first. */
  jobs: BenchFileJobRow[];
  /**
   * What is running now: the turn with no `done` row yet (its roundId; the chat id is its runId), and the jobs whose
   * status is running. Null and empty when nothing runs. Absent on an older server.
   */
  active?: { roundId: string | null; jobIds: string[] };
  /**
   * The bench's one poll (`?steps=<roundId>&after=<seq>`): that round's steps read, as GET …/runs/:chatId/steps
   * serves it; null when it has no rows yet (that route's 404). Absent when not asked for, or on an older server.
   */
  steps?: BenchStepsResponse | null;
  /**
   * The bench's one poll (`?job=<jobId>&jobAfter=<recordId>:<seq>,…`): that job's read, as GET …/jobs/:jobId serves
   * it; null when nothing of it is recorded (that route's 404). Absent when not asked for, or on an older server.
   */
  job?: BenchJobResponse | null;
};

export const BenchGradeRequestSchema = z.object({
  setId: z.string(),
  caseId: z.string(),
  turnIndex: z.number().int().min(0),
  runId: z.string().uuid(),
  roundId: z.string(),
  batchId: z.string().uuid(),
  /** The tier the runner asked the turn to run on. Optional: the grader reads the run's own, and refuses (409) a
   *  request that names another. */
  tier: BenchTierSchema.optional(),
  /** The file job the runner started on this turn (possibly from an earlier turn's offer): the grader adds it to the turn's files. */
  jobId: z.string().uuid().optional(),
  /** Set when the runner's first start was refused with a sign-off and it started again accepting this cap. */
  signOff: z.object({ capUsd: z.number().positive() }).optional(),
  /** "draft": grade against the calling admin's draft of a stored set (golden-conversations), not the published one. */
  content: z.enum(["draft"]).optional(),
});
export type BenchGradeRequest = z.infer<typeof BenchGradeRequestSchema>;

export const BenchGradeResponseSchema = z.object({
  resultId: z.string(),
  passed: z.boolean(),
  checks: z.array(BenchCheckResultSchema),
  usd: z.number(),
  ms: z.number(),
  tier: BenchTierSchema,
  /** What the LLM grader of `judge` rows cost (provider USD), apart from the turn's own `usd`. */
  judgeUsd: z.number().optional(),
});
export type BenchGradeResponse = z.infer<typeof BenchGradeResponseSchema>;

// ---------------------------------------------------------------------------
// The registry (GET /admin/moe/bench/registry)
// ---------------------------------------------------------------------------

/** One model role's pick on a tier: the harness model key (models.ts MODELS), its name as the cost trace shows it, and
 *  the host it is tried on first (null when none is live). */
export type BenchRegistryModel = { model: string; label: string; host: string | null };

/** The roles a tier picks a model for (models.ts TierStep). */
export type BenchRegistryRole =
  | "research"
  | "planner"
  | "update"
  | "voice"
  | "check"
  | "slides"
  | "maker"
  | "slides_review"
  | "slides_plan"
  | "slides_write"
  | "slides_fix"
  | "slides_look"
  | "slides_edit";

/**
 * The node registry as the API serves it, computed at request time: the static tables of nodes.ts plus what this
 * deploy actually has. `environment.flags.trace` says MOE_TRACE is on for this service (on the live-named service
 * only bench workspaces write rows); `environment.tools.xlsx` says the Excel maker is available (document-agents
 * `madeFormats()`); `environment.tiers` is the model each role runs on per tier, with the host it is tried on first.
 */
export type BenchRegistryResponse = {
  stages: typeof MOE_STAGES;
  lanes: typeof MOE_LANES;
  nodes: readonly MoeNode[];
  edges: readonly MoeEdge[];
  environment: {
    tools: { xlsx: boolean };
    flags: { trace: boolean; bench: boolean };
    tiers: Record<BenchTier, Record<BenchRegistryRole, BenchRegistryModel>>;
  };
};
