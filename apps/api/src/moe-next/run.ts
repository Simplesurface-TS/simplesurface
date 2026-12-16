// One agent turn, in memory: research loop with tools → answer → citation checks. The caller sets the depth and may
// hand the agent files (attached, @-mentioned, the slide under review), each a citable source F1, F2….
// Ported from the deck POC's thread runner (an internal lab repository, src/moe/run.ts); threads, persistence and the
// planner stay there until the rest of the new Moe moves over.
import type { SimplesheetTool } from "../sheets/tool.js";
import crypto from "node:crypto";
import { asksTheAnalyst } from "@simplesurface/shared";
import { answerText, toolCallsInText, withoutToolMarkup } from "./answer-hygiene.js";
import type { SourceFigures } from "@simplesurface/shared/figures";
import { chat, type Msg, type CallOpts, type CallResult, type Lane } from "./llm.js";
import {
  DEFAULT_TIER,
  MODELS,
  budgetFor,
  checkModelFor,
  clampBudget,
  fixerFor,
  reportBudgetUsd,
  turnBoundaryUsd,
  type ModelKey,
  type Tier,
} from "./models.js";
import { systemPrompt, turnContext, type AgentConfig, type Budget, type Depth } from "./agent.js";
import {
  toolSpecs,
  runTool,
  SPENDS_NOTHING,
  roundDetail,
  roundLine,
  roundTitles,
  callArgs,
  toolLines,
  draftLine,
  draftPassages,
  type Activity,
  type MakeFile,
  type PutInReport,
  type EditSimpledoc,
  type ReadArtefact,
  type ReadSaved,
  type ReadDocument,
  type RoundCall,
  type ToolCtx,
  type ToolName,
  type WorkflowCalls,
} from "./tools.js";
import { canvasLogOf } from "./receipt.js";
import {
  newEvidence,
  fileSource,
  webSource,
  imageSource,
  addPassage,
  documentUrl,
  type EvidenceStore,
} from "./evidence.js";
import { readImages, imagePassages, imageTitle, type ImageInput } from "./vision.js";
import { cleanCitations, extractClaims, type Claim } from "./cite.js";
import { splitChips, type AnswerChips } from "./chips.js";
import { keepAwaitedParts } from "../document-agents/deck-material.js";
import { judge, repair, settleQuotes, quotingNote } from "./check.js";

import { claimDoubts, ratioDoubts } from "./doubts.js";
import type { CanvasBoard, ChatPictures, PlaceOnCanvas } from "./canvas.js";
import type { ImageShell } from "./image.js";
import type { EditFile } from "./edit-file.js";
import type { RenameFile } from "./rename-file.js";
import type { FileReading } from "./readers/index.js";
import { promptPassages } from "./readers/passages.js";
import { NOOP_TURN_RECORD, mirrorTurnStep, recordLedgerEntry, type TurnRecord } from "./trace.js";
import { defineNumber, defineTable, defineText, fill } from "../moe-content/store.js";
import { boundEarlier, type HistoryItem } from "./history-did.js";
import { withSearchDownLine } from "./search-down.js";
import { newTurnLedger, type TurnLedger } from "./ledger.js";
import { IMAGE_TOOL } from "./image.js";
import { isDone, type LedgerEntry, type LedgerPass } from "@simplesurface/shared";
import type { TurnGuard } from "./turn-guard.js";
import { moeReach } from "./agent.js";
import { settleHelpFigures } from "./help.js";
import {
  imageIdsOf,
  reachOf,
  renderReach,
  withoutImageIds,
  type MoeSituation,
} from "./situation.js";

const MAX_CALLS_PER_ROUND = 6;
// content/quickwins: the loop's limits (turn.research) and the forced write's (turn.answer); read once a turn.
const maxCallsPerRound = defineNumber("setting:run.max_calls_per_round", MAX_CALLS_PER_ROUND);
const roundMaxTokens = defineNumber("setting:run.round_max_tokens", 16000);
const draftMinChars = defineNumber("setting:run.draft_min_chars", 600);
const writeAttempts = defineNumber("setting:run.write_attempts", 2);
const writeMaxTokens = defineNumber("setting:run.write_max_tokens", 16000);
/**
 * R1: how long a research round waits for a host to start answering before the next host is asked. A round writes
 * tool calls, not the long answer, so this wait does not grow with its output allowance. It applies only while another
 * host is left (llm.ts failoverFirstByteMs): the last host, and the forced write, keep the grown wait (firstByteMs).
 * A streamed call (every chat-completions host) is also held to llm.ts's first-token deadline (FIRST_TOKEN_MS, 12 s),
 * the shorter of the two applying; this wait is what a round on a whole-reply host (OpenAI's Responses API) gets.
 */
export const FIRST_BYTE_ROUND_MS = 75_000;
const firstByteRoundMs = defineNumber("setting:llm.first_byte_round_ms", FIRST_BYTE_ROUND_MS);

/** The one line the analyst reads when code's spend boundary stops the research (never a price). */
export const BOUNDARY_NOTE = "Stopping here: this answer reached its spend limit";
/** H3: its words are content (copy:run.BOUNDARY_NOTE); its line id is budget.boundary. */
const boundaryNote = defineText("copy:run.BOUNDARY_NOTE", BOUNDARY_NOTE);
/** The line when the whole chat (earlier turns and its files) is at its budget: never a price. */
export const REPORT_BUDGET_NOTE = "This chat is at its budget, so I'm answering from what I have";

// --- content/quickwins: the loop's activity lines are content; each carries a stable line id (shared nodes.ts
// ACTIVITY_LINE_NODE), so the bench maps an edited line by the id, not by its words. ---
const FILE_LINES = defineTable("copy:run.FILE_LINES", {
  reading_one: "Reading the attached file",
  reading_many: "Reading {{count}} attached files",
  unread: "Couldn't read {{name}}",
});
const IMAGE_LINES = defineTable("copy:run.IMAGE_LINES", {
  reading_one: "Reading the attached image",
  reading_many: "Reading {{count}} attached images",
  unread: "Couldn't read image {{n}}",
});
const researchBudgetLine = defineText(
  "copy:run.RESEARCH_BUDGET_LINE",
  "Research budget reached — writing the answer"
);
const reportBudgetNote = defineText("copy:run.REPORT_BUDGET_NOTE", REPORT_BUDGET_NOTE);
/** R1: the strip's line when a host was slow and the call went to the next one (line id host.slow). */
const hostSlowLine = defineText(
  "copy:run.HOST_SLOW_LINE",
  "The model service was slow, so Moe switched to its backup."
);
const keptDraftLine = defineText(
  "copy:run.KEPT_DRAFT_LINE",
  "Kept the full answer written with the last step"
);
/**
 * H4: the line under an answer kept when the turn ran out of time after Moe had written it: the draft is the answer,
 * and it was not checked against its sources (the checks need the time the turn no longer has).
 */
const outOfTimeLine = defineText(
  "copy:run.OUT_OF_TIME_LINE",
  "Moe ran out of time, so this answer wasn't checked against its sources."
);
/** The loop's activity lines as the content store has them (each site reads one, once). */
export const runLines = {
  fileReading: (count: number) =>
    count === 1
      ? FILE_LINES().reading_one
      : fill(FILE_LINES().reading_many, { count: String(count) }),
  fileUnread: (name: string) => fill(FILE_LINES().unread, { name }),
  imageReading: (count: number) =>
    count === 1
      ? IMAGE_LINES().reading_one
      : fill(IMAGE_LINES().reading_many, { count: String(count) }),
  imageUnread: (n: number) => fill(IMAGE_LINES().unread, { n: String(n) }),
  researchBudget: () => researchBudgetLine(),
  reportBudget: () => reportBudgetNote(),
  keptDraft: () => keptDraftLine(),
  outOfTime: () => outOfTimeLine(),
  hostSlow: () => hostSlowLine(),
};

/** A host given up on for being slow or down (slow, silent, 429, 5xx, a network failure), not for refusing the call. */
const slowHost = (why: NonNullable<CallResult["attempts"]>[number]["why"]): boolean =>
  why === null ||
  why === "slow" ||
  why === "silent" ||
  (typeof why === "number" && (why === 429 || why >= 500));
/**
 * H5: the pictures of this chat place_on_canvas may show: the briefing's (drawn in earlier answers), and those drawn
 * this turn (the ledger), each with whether its drawing put it on the canvas.
 */
function chatPictures(
  earlier: readonly { id: string; alt: string }[],
  entries: readonly LedgerEntry[]
): ChatPictures {
  const out = new Map<string, { alt: string; drawnNow?: { onCanvas: boolean } }>(
    earlier.map((p) => [p.id, { alt: p.alt }])
  );
  for (const e of entries)
    if (e.tool === IMAGE_TOOL && e.outcome === "done" && e.ids.image)
      out.set(e.ids.image, { alt: "", drawnNow: { onCanvas: e.onCanvas === true } });
  return out;
}

/**
 * The turns whose strip already says the model service was slow, by the turn's ledger (the one object every run of a
 * turn shares: the first run, a fallback, the correction), so the line shows at most once a turn.
 */
const hostSlowTurns = new WeakSet<TurnLedger>();

/**
 * A call that thinks less: low effort, and thinking off where the host can turn it off (Together, OpenRouter). Used for
 * the rest of a turn once a call spent its whole output allowance on thinking and wrote nothing (staging 12 Nov, threads
 * 0cc7bc20 and 5599a288: 62k to 67k characters of reasoning, no text, and the turn failed after five minutes).
 */
const THINK_LESS: Pick<CallOpts, "effort" | "hostBody"> = {
  effort: "low",
  hostBody: {
    together: {
      reasoning_effort: undefined,
      reasoning: { enabled: false },
      chat_template_kwargs: { thinking: false },
    },
    openrouter: { reasoning: { enabled: false } },
  },
};
/** The call ended because its output allowance ran out, with no text and no tool call: it spent it all thinking. */
const spentOnThinking = (r: CallResult): boolean =>
  r.finish === "length" && !r.message.content?.trim() && !r.message.tool_calls?.length;

/**
 * Tool calls a host wrote as text (DSML) become the message's tool calls, and the markup leaves its text: the calls run
 * as if the host had sent them properly, and the markup never reaches an answer (staging 10 and 12 Nov).
 */
function callsFromText(message: Msg, idPrefix: string): void {
  if (message.tool_calls?.length || typeof message.content !== "string" || !message.content) return;
  const found = toolCallsInText(message.content);
  if (!found.length) return;
  message.tool_calls = found.map((c, i) => ({
    id: `${idPrefix}-${i}`,
    type: "function" as const,
    function: c,
  }));
  message.content = withoutToolMarkup(message.content).text || null;
}

/** What the research loop tells the model between rounds, and when it must write (content/quickwins). */
const LOOP_NUDGES = defineTable("prompt:run.LOOP_NUDGES", {
  no_tool_call: "Continue: use a tool, or write the final answer.",
  think_less:
    "Your thinking used the whole allowance and you wrote nothing. Think briefly now: write the answer from what you have.",
  not_answer:
    "That reply was not an answer the analyst can read: a tool call written as text does not run, and working notes are not an answer. Call the tool, or write the final answer for the analyst.",
  skipped: "Skipped: too many tool calls in one round.",
  rounds_left_one: "(1 tool round left — finish up and write the answer.)",
  rounds_left_many: "({{left}} tool rounds left — finish up and write the answer.)",
  last_round:
    "Stop researching. Write the final answer now from the evidence above, following the answer rules.",
  report_budget:
    "This chat has used its budget: say so plainly in one line, with no amounts, and say what you could not look into.",
});
/**
 * 3.5.3 (live 21 Nov: an outline card's reply spoke of "your five angles" when the analyst had named none): the sizing
 * step's search angles, under the question. They are code's, so the line says whose they are and that they are never
 * credited to the analyst, in the outline, its one sentence or the reply.
 */
const anglesLine = defineText(
  "prompt:run.ANGLES_LINE",
  'Angles code suggests, not the analyst\'s words: {{angles}}. Use them to choose what to search; they are not the analyst\'s, so never credit them to the analyst or count them out (never "your five angles", "the angles you listed"), in the answer, an outline or its one sentence. The analyst asked only what their message says.'
);
// --- H3: the prompt-side lines the run wrote in code, now content (same words) ---
const budgetLine = defineText(
  "prompt:run.BUDGET_LINE",
  "Budget for this question: up to {{rounds}} tool rounds, {{searches}} searches and {{reads}} page reads."
);
/**
 * What a call in the answer's write hears when it does not run. True words (11 Nov: "No more tool use" read as a tool that
 * is down, and Moe told the analyst "the file tool is unavailable right now"): the research time is over, the tool
 * works.
 */
const noMoreTools = defineText(
  "prompt:run.NO_MORE_TOOLS",
  "Not run: the research time for this question is over, so no more tool calls now. The tool works: never tell the analyst it is unavailable. Write the answer, and say plainly what is left to do and that you can do it when they ask."
);
const fileUnreadable = defineText(
  "prompt:run.FILE_UNREADABLE",
  "{{name}}: couldn't be read. Reason: {{reason}} Tell the user it could not be read and why, in those words; do not guess what it says."
);
const imageUnreadable = defineText(
  "prompt:run.IMAGE_UNREADABLE",
  "Image {{n}}: couldn't read image {{n}}. Tell the user it could not be read, in those words; do not guess why."
);

export const loopLines = {
  noToolCall: () => LOOP_NUDGES().no_tool_call,
  notAnswer: () => LOOP_NUDGES().not_answer,
  thinkLess: () => LOOP_NUDGES().think_less,
  skipped: () => LOOP_NUDGES().skipped,
  roundsLeft: (left: number) =>
    left === 1
      ? LOOP_NUDGES().rounds_left_one
      : fill(LOOP_NUDGES().rounds_left_many, { left: String(left) }),
  lastRound: (reportBudgetHit: boolean) => {
    const t = LOOP_NUDGES();
    return reportBudgetHit ? `${t.last_round} ${t.report_budget}` : t.last_round;
  },
};

export { clampBudget };

export type TurnStep = {
  step: string;
  model?: string;
  /** The harness model key, for metering (absent on search and read steps). */
  modelKey?: ModelKey;
  host?: string;
  /** The tier the turn ran on (models.ts), on every cost row and step record. */
  tier?: Tier;
  ms: number;
  usd: number;
  tokens?: { in: number; cached: number; out: number };
  /** For the Moe bench's turn record (moe-next/trace.ts), set only when it is on: when the step began (epoch ms), and the short input and output it keeps. Metering ignores them. */
  startedAt?: number;
  input?: unknown;
  output?: unknown;
  /** A paid step that is not a model call or an Exa call (a drawn image): the provider's model id and what it bought. */
  meter?: { provider: string; model: string; units: Record<string, number | string> };
};
/** One research round as its calls are issued: the raw fact line, the calls, and the titles of the pages it reads. */
export type RoundStart = {
  /** 1-based. */
  n: number;
  /** roundLine(): "Searching the web (2 searches); reading statista.com". */
  line: string;
  /** roundDetail(): the round's search queries, beside the line and never in it. */
  detail?: string;
  calls: RoundCall[];
  /** The titles of the pages this round reads that Moe has seen before (for the chat voice). */
  titles: string[];
  /** Sources the answer can cite so far. */
  sources: number;
};

export type TurnResult = {
  answer: string;
  claims: Claim[];
  evidence: EvidenceStore;
  activity: Activity[];
  trace: TurnStep[];
  model: ModelKey;
  usd: number;
  ms: number;
  stats: {
    rounds: number;
    searches: number;
    reads: number;
    forcedWrite: boolean;
    /** H4: the turn's deadline hit after Moe had written a full draft: the draft is the answer, unchecked. */
    outOfTime?: true;
    /**
     * The parts a card of this turn waits on that Moe wrote beside a tool call and not in his last message, kept in the
     * answer by their headings (deck-material.ts keepAwaitedParts).
     */
    keptParts?: string[];
  };
  /** The chips Moe wrote under its answer (chips.ts), taken out of `answer`; null when it wrote none or a bad block. */
  chips: AnswerChips | null;
  /** Why a chips block Moe wrote gave none (for the turn record). */
  chipsDropped?: string;
};

export async function runAgentTurn(input: {
  agent: AgentConfig;
  question: string;
  depth: Depth;
  /** The tier this turn runs on (models.ts TIERS): its budgets, its checker and the spend boundary. Default casual. */
  tier?: Tier;
  /** This turn's research limits when the planner set them (plan.ts); code clamps them to the tier's budget for the
   *  depth, so they can only be smaller. Absent: the tier's budget for the depth. */
  budget?: Budget;
  /** Angles from the planner: short phrases naming what to look for and where. */
  angles?: string[];
  /** What this report has already cost (US$ of our cost): its earlier turns and its files. With this turn's spend it is
   *  held to the report ceiling (models.ts reportBudgetUsd): near it no new round starts and the answer says the report is at its budget. */
  reportSpentUsd?: number;
  /** Files given with the question (attached, @-mentioned, the document or canvas block asked about), each already
   *  read by its reader. A readable file becomes its own citable source (F1, F2…); an unreadable one is named with
   *  its reason, so Moe tells the user instead of guessing. */
  files?: { name: string; reading: FileReading; documentId?: string; kind?: string }[];
  /** Images attached to the question. Each is read by the image reader first; its write-up becomes a citable source
   *  (I1…) at `url`, a stable address for that attachment. */
  images?: (ImageInput & {
    url: string;
    /** The canvas block this picture is, when it came from a selected image block rather than an attachment. */
    block?: string;
  })[];
  /** false = label claims whose citations fail instead of rewriting them (for answers that quote a document). */
  rewrite?: boolean;
  today?: string;
  /** Pages Moe read earlier in this conversation, so a follow-up can cite them without searching again. */
  earlierSources?: {
    url: string;
    title: string;
    published?: string;
    passages: string[];
    /** The source's stored figure ledger (moe_source_figures), under the stored session's ids. */
    figures?: SourceFigures | null;
    /**
     * A simpledoc of the workspace (its document:// address), with the text of the blocks Moe wrote in it: its passages
     * are cited by what they rest on (tools.ts draftPassages).
     */
    draft?: { moeWrote: string[] };
  }[];
  /**
   * Earlier turns of this conversation, oldest first, as plain text (history-did.ts earlierHistory: each answer with
   * what its turn did in front of it).
   */
  history?: HistoryItem[];
  /**
   * The analyst's own messages in this chat, oldest first, the latest last: their words only, never Moe's answers, a
   * passage they replied to or a note code added to the question. The claim check reads the rates they gave from them
   * (cite.ts extractClaims). Absent (a review or a workflow step, whose question code wrote): nothing is theirs.
   */
  said?: readonly string[];
  /** Stops the turn between model calls and cancels the call in flight. */
  signal?: AbortSignal;
  /**
   * The prompt-cache key every model call of this turn sends (llm.ts promptCacheKey: stable per conversation and tier,
   * so the next turn of the chat finds its prefix cached). Absent (a review, a workflow helper): a key for this turn
   * alone.
   */
  cacheKey?: string;
  /** Called as each step happens, so the chat can show what Moe is doing. */
  onActivity?: (a: Activity) => void;
  /** Called when a research round's calls are issued, before they run (the chat's round line and the chat voice). */
  onRound?: (r: RoundStart) => void;
  /**
   * Called once with the answer as the turn will return it, as soon as it is written: before the citation check runs,
   * so the chat can show the answer then and add the check's labels when it returns (26 Nov: the answer waited ~10 s,
   * up to 60 s, on the check). Only when the check cannot change the answer's words or its claims' texts (`rewrite`
   * false): the check then only sets each claim's verdict. The check runs while it does; the turn returns after both,
   * and fails if it fails. Not called on a turn whose answer is not checked (out of time, `answerChecks` false).
   */
  onAnswer?: (written: {
    answer: string;
    claims: Claim[];
    evidence: EvidenceStore;
  }) => Promise<void>;
  /** Receives every paid step as it happens, so a caller can meter what a stopped or failed turn spent. */
  trace?: TurnStep[];
  /** The Moe bench's record of this turn: each paid step is mirrored into it as it happens (off unless MOE_TRACE=1). */
  turnRecord?: TurnRecord;
  /**
   * The turn's ledger (H1), shared by every run of the turn: each acting tool call's entry is appended to it, once, in
   * the tool round. Absent: this run keeps its own.
   */
  ledger?: TurnLedger;
  /** Which run of the turn this is, stamped on every entry it appends. Default "first". */
  pass?: LedgerPass;
  /**
   * H4: the turn's one guard, asked before every acting call: once the turn was stopped (or the chat is another
   * turn's) no tool acts. Absent: no check.
   */
  guard?: TurnGuard;
  /**
   * H4: whether the turn's whole deadline stopped it (not the analyst). Then a full draft Moe had written is kept as
   * the answer, unchecked, instead of being thrown away with the turn.
   */
  deadlineHit?: () => boolean;
  /**
   * When the turn runs out of rounds or time and the answer is written with no tools: what Moe is told if code will put
   * that answer into the simpledoc (routes/moe/put-in-report.ts fileForcedAnswer), so the answer never says it was not
   * added (staging 12 Nov: "The table has not been added to the simpledoc" above the line that said where it went).
   * Null: nothing is filed for it.
   */
  forcedWriteNote?: () => string | null;
  /**
   * R1a (5 Dec walk): what a put_in_report call made in that write hears when code will file the answer
   * (fileForcedAnswer): that it goes in once written, never "Not run … say what is left", so Moe never says it
   * couldn't file what code files. Null: nothing is filed for it, and the call hears that it did not run.
   */
  forcedPutResult?: () => string | null;
  /**
   * 28 Nov (live walk C4): a line said after the rounds-left nudge, while the turn still has tools (a first outline whose
   * card is still to offer again). Null: the nudge alone.
   */
  roundsLeftNote?: () => string | null;
  /** Writes a block to the workspace canvas. Without it the agent is not offered the canvas tool. */
  canvas?: PlaceOnCanvas;
  /** The canvas as the turn read it, and the way to change its blocks. Without it the agent is not offered
   *  change_on_canvas and reads no board. */
  canvasBoard?: CanvasBoard;
  /** Shows a file offer under the answer. Without it the agent is not offered the make_file tool. */
  makeFile?: MakeFile;
  /** Puts an answer of the chat, or content Moe writes, into its report. Without it the agent is not offered the put_in_report tool. */
  putInReport?: PutInReport;
  /** Sends paragraph edits of a DOCX to the page's editor (edit-file.ts). Without it the agent is not offered edit_file. */
  editFile?: EditFile;
  /** Edits the simpledoc. Without it the agent is not offered the edit_simpledoc tool. */
  editSimpledoc?: EditSimpledoc;
  /** Renames a file of the workspace now (rename-file.ts). Without it the agent is not offered rename_file. */
  renameFile?: RenameFile;
  /** Reads or changes a simplesheet (sheets/tool.ts). Without it edit_simplesheet is not offered, nor named. */
  editSimplesheet?: SimplesheetTool;
  /** Reads a workspace file through the read tool, on any turn (routes/moe/workspace-read.ts). */
  readDocument?: ReadDocument;
  /** Reads a card or a file job of this chat through the read tool (routes/moe/artefact-read.ts, C2). */
  readArtefact?: ReadArtefact;
  /** Finds the workspace's saved sources for the read tool: their saved copies (routes/moe/saved-sources.ts). */
  readSaved?: ReadSaved;
  /** Draws a picture (moe-next/image.ts). Without it the agent is not offered the generate_image tool. */
  image?: ImageShell;
  /**
   * The turn's situational record (H3, moe-next/situation.ts): what the turn offers and the canvas as read. With it the
   * run reads neither the tool list nor the board itself, and records its limits on it. Absent (a workflow helper, a
   * slide review): the run works out its tools from the shells it was given.
   */
  situation?: MoeSituation;
  // --- feat/workflows: a workflow helper's config (apps/api/src/workflows/helper.ts). Absent, every one keeps today's turn. ---
  /** The evidence store to add to (a workflow run shares one, so passage ids are unique across its helpers). */
  evidence?: EvidenceStore;
  /** A hard spend cap (US$ of our cost) in place of the tier's turn boundary: no new round starts past it. */
  spendCapUsd?: number;
  /** false: no claim judge and no rewrite after the answer (a helper's output is checked by the workflow's Check steps). */
  answerChecks?: false;
  /** The model-call queue (llm.ts LANES). Default: the run's. */
  lane?: Lane;
  /** deep-research: a page's quality tier for gather's labels (deep-research/source-tiers.ts); absent, a rule stands in. */
  sourceTier?: ToolCtx["sourceTier"];
  /**
   * Published workflows offered as tools (workflows/moe-tool.ts workflowTools), given this turn's trace (so the turn's
   * meter charges their steps), Stop and what is left of the spend boundary. Absent: none offered.
   */
  workflows?: (env: {
    trace: TurnStep[];
    signal?: AbortSignal;
    leftUsd: () => number;
  }) => WorkflowCalls;
}): Promise<TurnResult> {
  const started = Date.now();
  const shells: Partial<Record<ToolName, unknown>> = {
    place_on_canvas: input.canvas,
    change_on_canvas: input.canvasBoard,
    make_file: input.makeFile,
    put_in_report: input.putInReport,
    edit_simpledoc: input.editSimpledoc,
    generate_image: input.image,
    edit_file: input.editFile,
    edit_simplesheet: input.editSimplesheet,
    rename_file: input.renameFile,
  };
  /** A tool runs only with its shell; the rest need none. */
  const has = (t: ToolName) => !(t in shells) || !!shells[t];
  // What the turn offers: the situation's (the chat shell built it), else from the shells this run was given.
  const reach =
    input.situation?.reach ?? reachOf({ tools: input.agent.tools, has, ask: input.question });
  const offered = new Set(reach.offered);
  const agent = {
    ...input.agent,
    tools: input.agent.tools.filter((t) => offered.has(t) && has(t)),
    ...(input.agent.reach ? { reachText: renderReach(moeReach(), reach) } : {}),
  };
  if (input.situation) input.situation.turn.pass = input.pass ?? "first";
  const model = agent.model;
  const tier = input.tier ?? DEFAULT_TIER;
  const checker = checkModelFor(tier, model);
  const evidence = input.evidence ?? newEvidence();
  const activity: Activity[] = [];
  const trace: TurnStep[] = input.trace ?? [];
  const rec = input.turnRecord ?? NOOP_TURN_RECORD;
  const ledger = input.ledger ?? newTurnLedger();
  const pass = input.pass ?? "first";
  /** A paid step: on the cost trace (metered) and, when the turn record is on, on the record. */
  const pushStep = (s: TurnStep, call?: CallResult) => {
    const step = { ...s, tier };
    trace.push(step);
    // The call itself goes to the record only (its prompt and reply, when captured), never onto the cost trace.
    mirrorTurnStep(rec, call ? { ...step, call } : step);
  };
  let usd = 0;
  const citable = () => evidence.sources.filter((s) => s.kind !== "calc").length;
  const note = (a: Omit<Activity, "at">) => {
    const entry: Activity = { at: new Date().toISOString(), ...a, sources: citable() };
    activity.push(entry);
    input.onActivity?.(entry);
  };
  const signal = input.signal;
  const stopIfCancelled = () => {
    if (signal?.aborted) {
      const e = new Error("The run was stopped.");
      e.name = "AbortError";
      throw e;
    }
  };
  /** Time spent waiting on hosts the calls then left (R1): the research time budget does not count it. */
  let hostWaitMs = 0;
  const record = (step: string, c: CallResult) => {
    if (c.attempts?.length) {
      hostWaitMs += c.attempts.reduce((n, a) => n + a.ms, 0);
      if (!hostSlowTurns.has(ledger) && c.attempts.some((a) => slowHost(a.why))) {
        hostSlowTurns.add(ledger);
        note({ kind: "note", text: runLines.hostSlow(), line: "host.slow" });
      }
    }
    pushStep(
      {
        step,
        model: MODELS[c.model].label,
        modelKey: c.model,
        host: c.host,
        ms: c.ms,
        usd: c.usd,
        tokens: { in: c.inTok, cached: c.cachedTok, out: c.outTok },
        ...(rec.enabled
          ? {
              startedAt: Date.now() - c.ms,
              output: {
                finish: c.finish,
                ...(c.message.tool_calls?.length
                  ? { tools: c.message.tool_calls.map((t) => t.function.name) }
                  : {}),
                chars: (c.message.content ?? "").length,
                ...(c.thinkTok ? { thinkTokens: c.thinkTok } : {}),
              },
            }
          : {}),
      },
      c
    );
    usd += c.usd;
  };

  /**
   * After an entry joins the ledger: the canvas receipt, rewritten from the whole ledger when a block was placed or
   * changed (C6's line, its words copy:receipt.CANVAS), and the entry on the Bench's record.
   */
  const noteAction = (entry: LedgerEntry) => {
    recordLedgerEntry(rec, entry);
    const canvasBlock = entry.tool === "place_on_canvas" || entry.tool === "change_on_canvas";
    // H4: a block the analyst's page did not make says so on the strip; one not confirmed yet is not claimed.
    if (canvasBlock && entry.outcome === "skipped") {
      note({
        kind: "note",
        text: toolLines.skipped(entry.tool, entry.kind ?? "block"),
        line: "canvas.skipped",
      });
      return;
    }
    if (!isDone(entry)) return;
    // A picture on the canvas joins the receipt; its own line already says so, so the receipt is rewritten for it
    // only when the answer had placed or changed something on the canvas before it.
    const picture = entry.tool === IMAGE_TOOL && entry.onCanvas === true;
    if (!canvasBlock && !picture) return;
    const before = canvasLogOf(
      ledger.entries.filter((e) => e.seq < entry.seq),
      isDone
    );
    if (picture && !before.placed.length && !before.changed.length && !before.removed.length)
      return;
    const receipt = toolLines.landed(canvasLogOf(ledger.entries, isDone));
    if (entry.tool === "change_on_canvas")
      note({ kind: "canvas", text: receipt, line: "canvas.changed" });
    else note({ kind: "canvas", text: receipt, line: "canvas.placed" });
  };

  let preamble = "";
  // The canvas as the turn read it: each block's id, kind, title, who made it, place and first line.
  const board = input.situation
    ? input.situation.inventory.canvas.board
    : input.canvasBoard?.text();
  if (board) preamble += `${board}\n\n`;
  if (input.earlierSources?.length) {
    const blocks = input.earlierSources.map((e) => {
      // A simpledoc read in an earlier turn: its passages are cited by what they rest on (tools.ts draftPassages).
      if (e.draft) {
        const draft = fileSource(evidence, `doc-${e.url}`, e.title, e.url, "simpledoc");
        const whole = e.passages.join("\n\n");
        const lines = e.passages.map(
          (p) => `  ${draftLine(draftPassages(evidence, draft, p, whole, e.draft!.moeWrote), p)}`
        );
        return [`[${draft.id}] ${e.title} (a simpledoc)`, ...lines].join("\n");
      }
      const src = webSource(evidence, { url: e.url, title: e.title, published: e.published });
      // Its figures come back under this turn's id for it, before its passages are added (they are not read again).
      if (e.figures) evidence.loadFigures(src, e.figures);
      const lines = e.passages.map((p) => `  [${addPassage(evidence, src, p).id}] ${p}`);
      return [`[${src.id}] ${src.title}${src.site ? ` — ${src.site}` : ""}`, ...lines].join("\n");
    });
    preamble += `Sources you read earlier in this conversation (cite them by these ids when they support a claim):\n\n${blocks.join("\n\n")}\n\n`;
  }
  const docSourceIds = new Set<string>();
  if (input.files?.length) {
    const count = input.files.length;
    note({ kind: "file", text: runLines.fileReading(count), line: "file.reading" });
    const blocks: string[] = [];
    for (const f of input.files) {
      const reading: FileReading =
        f.reading.ok && !f.reading.passages.length
          ? { ok: false, reason: "The file is empty." }
          : f.reading;
      if (!reading.ok) {
        note({ kind: "note", text: runLines.fileUnread(f.name), line: "file.unread" });
        blocks.push(
          fill(fileUnreadable(), {
            name: f.name,
            reason: reading.reason.trim().replace(/([^.!?])$/, "$1."),
          })
        );
        continue;
      }
      const src = fileSource(
        evidence,
        `context-${crypto.randomUUID()}`,
        f.name,
        f.documentId ? documentUrl(f.documentId) : undefined,
        f.kind
      );
      docSourceIds.add(src.id);
      // A long file is read in full and kept whole; the prompt shows the budget it always had: the file's opening and
      // the passages closest to the question. The rest is reached by page (the read tool's `pages`).
      const { shown, total } = promptPassages(reading.passages, input.question);
      if (shown.length < total)
        evidence.setPage(src.id, reading.passages.join("\n\n"), {
          state: reading.note ? "cut" : "full",
          how: "file",
          ...(reading.note ? { note: reading.note } : {}),
        });
      const lines = shown.map((text) => {
        const p = addPassage(evidence, src, text, { keepLines: true });
        return `[${p.id}] ${p.text}`;
      });
      const notes = [
        reading.note,
        shown.length < total
          ? `showing ${shown.length} of its ${total} passages: the start and the ones closest to the question; the rest is read too, and read with pages (e.g. "120-125") gives any of it`
          : null,
      ].filter(Boolean);
      const head = `[${src.id}] ${f.name}${notes.length ? ` (${notes.join("; ")})` : ""}`;
      blocks.push([head, ...lines].join("\n"));
    }
    preamble +=
      `${count === 1 ? "A file was" : `${count} files were`} given with this question. Quote and cite ` +
      `${count === 1 ? "it" : "them"} with these ids:\n\n${blocks.join("\n\n")}\n\n`;
  }
  if (input.images?.length) {
    stopIfCancelled();
    const count = input.images.length;
    note({ kind: "image", text: runLines.imageReading(count), line: "image.reading" });
    const readings = await readImages(input.images, {
      onCall: (c) => record("image", c),
      signal,
    });
    const blocks: string[] = [];
    for (const r of readings) {
      if (!r.ok) {
        note({ kind: "note", text: runLines.imageUnread(r.n), line: "image.unread" });
        blocks.push(fill(imageUnreadable(), { n: String(r.n) }));
        continue;
      }
      const src = imageSource(evidence, input.images[r.n - 1].url, imageTitle(r.n, r.text));
      const lines = imagePassages(r.text).map((text) => {
        const p = addPassage(evidence, src, text, { keepLines: true });
        return `[${p.id}] ${p.text}`;
      });
      const block = input.images[r.n - 1].block;
      blocks.push([`[${src.id}] Image ${r.n}${block ? ` (${block})` : ""}`, ...lines].join("\n"));
    }
    // Pictures from the canvas blocks the user selected are not "attached": said so, so Moe never claims otherwise.
    const fromCanvas = input.images.some((i) => i.block);
    preamble +=
      `${
        fromCanvas
          ? `${count === 1 ? "An image comes" : `${count} images come`} with this question (attached, or an image block the user selected on the canvas)`
          : `The user attached ${count === 1 ? "an image" : `${count} images`}`
      }. An image reader wrote out what ` +
      `${count === 1 ? "it shows" : "each shows"}, without interpretation; cite it with these ids:\n\n` +
      `${blocks.join("\n\n")}\n\n`;
  }

  const tierBudget = budgetFor(tier, input.depth);
  const budget = input.budget ? clampBudget(input.budget, tierBudget) : tierBudget;
  if (input.situation) input.situation.limits = { ...budget, roundsLeft: budget.rounds };
  // The failsafe: no new research round starts once this turn's metered spend (the shared trace: sizing step, model
  // calls, searches and reads) is past the boundary. The boundary is code's, the agent is skilled to stay far under it.
  const boundaryUsd = turnBoundaryUsd(tier);
  // feat/workflows: a helper's own cap stands in for the turn's boundary.
  const roundCapUsd = input.spendCapUsd ?? boundaryUsd;
  const reportCeilingUsd = reportBudgetUsd();
  const spentUsd = () => trace.reduce((n, s) => n + s.usd, 0);
  const reportSpent = Math.max(0, input.reportSpentUsd ?? 0);
  let boundaryHit = false;
  let reportBudgetHit = false;
  const today = input.today || new Date().toISOString().slice(0, 10);
  const angles = (input.angles ?? []).map((a) => a.trim()).filter(Boolean);
  // The planner's angles are code's, never the analyst's: labelled so, so Moe never says "you listed five angles"
  // (prompt:run.ANGLES_LINE).
  const angleLine = angles.length ? `${fill(anglesLine(), { angles: angles.join("; ") })}\n` : "";
  // The newest turns that fit; when older ones were left out, the head of the history says how many (H2).
  const boundedHistory = boundEarlier(input.history ?? []);
  if (boundedHistory.tooLong) throw new Error("chat_too_long");
  // The system prompt and the earlier turns are the same bytes on every turn of the chat, so the host reads them (and
  // the tools between them) from its cache; what is this turn's alone (its reach and briefing) heads its own message.
  const context = turnContext(agent);
  const head = context ? `${context}\n\n` : "";
  const messages: Msg[] = [
    { role: "system", content: systemPrompt(agent, today) },
    ...boundedHistory.history.map((m): Msg => ({ role: m.role, content: m.text })),
    {
      role: "user",
      content: `${head}${preamble}${input.question}\n\n${angleLine}${fill(budgetLine(), {
        rounds: String(budget.rounds),
        searches: String(budget.searches),
        reads: String(budget.reads),
      })}`,
    },
  ];
  const used = { searches: 0, reads: 0 };
  const searchDown = { on: false };
  const ctx: ToolCtx = {
    ev: evidence,
    budget,
    used,
    activity: note,
    searchDown,
    canvas: input.canvas,
    canvasBoard: input.canvasBoard,
    ...(input.situation?.screen.canvasOpen === false ? { canvasClosed: true } : {}),
    pictures: () => chatPictures(input.situation?.inventory.images ?? [], ledger.entries),
    makeFile: input.makeFile,
    written: () => beside,
    putInReport: input.putInReport,
    editFile: input.editFile,
    editSimpledoc: input.editSimpledoc,
    ...(input.renameFile ? { renameFile: input.renameFile } : {}),
    ...(input.editSimplesheet ? { editSimplesheet: input.editSimplesheet } : {}),
    readDocument: input.readDocument,
    readArtefact: input.readArtefact,
    ...(input.readSaved ? { readSaved: input.readSaved } : {}),
    ...(input.guard ? { guard: input.guard } : {}),
    // A picture's price must fit what the question may still spend: its boundary and the report ceiling.
    image: input.image
      ? {
          shell: input.image,
          room: () =>
            Math.max(
              0,
              Math.min(boundaryUsd - spentUsd(), reportCeilingUsd - reportSpent - spentUsd())
            ),
          drew: (d) => {
            pushStep({
              step: "draw",
              ms: d.ms,
              usd: d.usd,
              meter: { provider: d.provider, model: d.model, units: d.units },
              ...(rec.enabled ? { startedAt: Date.now() - d.ms, input: d.units } : {}),
            });
            usd += d.usd;
          },
          // The picture check's model call goes on the trace like the loop's own (image.ts labels it "image.check").
          record,
          ...(signal ? { signal } : {}),
        }
      : undefined,
    // deep-research: gather's search writer runs on the turn's tier and stops with it.
    tier,
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.sourceTier ? { sourceTier: input.sourceTier } : {}),
    spend: (cost, what, detail) => {
      pushStep({
        step: what,
        ms: detail?.ms ?? 0,
        usd: cost,
        ...(rec.enabled && detail
          ? { startedAt: Date.now() - detail.ms, input: detail.input }
          : {}),
      });
      usd += cost;
    },
  };
  const workflows = input.workflows?.({
    trace,
    ...(signal ? { signal } : {}),
    leftUsd: () => turnBoundaryUsd(tier) - spentUsd(),
  });
  if (workflows) ctx.workflows = workflows;
  const tools = workflows?.specs.length
    ? [...toolSpecs(agent.tools), ...workflows.specs]
    : toolSpecs(agent.tools);
  ctx.offered = new Set(tools.map((t) => t.function.name));
  // Same key on every call of this turn (and, from the chat, of every turn of the conversation on this tier), so the host
  // routes them to one replica and the prompt's prefix stays cached.
  const affinity = input.cacheKey ?? crypto.randomUUID();
  const deadline = started + budget.minutes * 60_000;
  /** Whether the research time is up: Moe's own work, not the wait on a host that was then left (R1). */
  const outOfTime = () => Date.now() - hostWaitMs >= deadline;
  /** The rounds that can still start before the research time is up, at the pace of this turn's rounds so far. */
  const roundsInTime = () => {
    const now = Date.now() - hostWaitMs;
    if (now >= deadline) return 0;
    return Math.ceil((deadline - now) / ((now - started) / rounds));
  };
  let answer = "";
  let draft = "";
  let rounds = 0;
  let forcedWrite = false;
  const maxCalls = maxCallsPerRound();
  const roundTokens = roundMaxTokens();
  const roundFirstByteMs = firstByteRoundMs();
  const draftMin = draftMinChars();
  /** H4: the turn's deadline stopped it after Moe had written a full draft: that draft is the answer. */
  let keptOnDeadline = false;
  /** What Moe wrote beside his tool calls, in order, and the parts of this answer the turn's cards wait on. */
  const beside: string[] = [];
  const awaited: string[] = [];
  /** A call spent its whole allowance thinking and wrote nothing: every later call of the turn thinks less. */
  let thinkLess = false;
  const thinking = () => (thinkLess ? THINK_LESS : {});

  try {
    while (rounds < budget.rounds && !outOfTime()) {
      if (reportSpent + spentUsd() >= reportCeilingUsd) {
        boundaryHit = true;
        reportBudgetHit = true;
        note({ kind: "note", text: runLines.reportBudget(), line: "budget.report" });
        break;
      }
      if (spentUsd() > roundCapUsd) {
        boundaryHit = true;
        note({ kind: "note", text: boundaryNote(), line: "budget.boundary" });
        break;
      }
      rounds++;
      if (input.situation?.limits) input.situation.limits.roundsLeft = budget.rounds - rounds;
      stopIfCancelled();
      const res = await chat({
        model,
        messages,
        tools,
        toolChoice: "auto",
        affinity,
        maxTokens: roundTokens,
        failoverFirstByteMs: roundFirstByteMs,
        signal,
        ...(input.lane ? { lane: input.lane } : {}),
        ...thinking(),
      });
      record("research", res);
      callsFromText(res.message, `text-${rounds}`);
      messages.push(res.message);
      const spent = spentOnThinking(res);
      if (spent) thinkLess = true;
      const calls = res.message.tool_calls || [];
      // Some models write the whole answer in the same message as a last tool call, then follow up with a one-line
      // note ("my answer above is complete"). Keep the longest answer-sized draft of this turn.
      // What Moe wrote, fit to be read: tool-call markup out, a lead of working notes off, internal words in the
      // analyst's (answer-hygiene.ts). Only markup or notes is no answer.
      const written = answerText(res.message.content?.trim() || "");
      if (calls.length && written.answer.length > draftMin) draft = written.answer;
      // Any text beside a call, chips taken off: a part a card waits on may be in it (keepAwaitedParts below).
      if (calls.length && written.answer) beside.push(splitChips(written.answer).answer);
      if (!calls.length) {
        answer = written.answer;
        if (draft && answer.length < draft.length / 3) {
          note({ kind: "note", text: runLines.keptDraft(), line: "answer.kept" });
          answer = draft;
          res.message.content = draft;
        }
        // A reply that is only chips is no answer: it goes the way an empty one does (chips.ts takes them off later).
        if (answer && !splitChips(answer).answer) answer = "";
        if (answer) break;
        // A tool call written as text never ran, and notes are not an answer: Moe is told which, then asked again.
        messages.push({
          role: "user",
          content: spent
            ? loopLines.thinkLess()
            : written.markup || written.notes
              ? loopLines.notAnswer()
              : loopLines.noToolCall(),
        });
        continue;
      }
      const run = calls.slice(0, maxCalls);
      if (input.onRound) {
        const roundCalls = run.map((c) => ({
          name: c.function.name,
          args: callArgs(c.function.arguments),
        }));
        const line = roundLine(roundCalls, evidence);
        const detail = roundDetail(roundCalls);
        if (line)
          input.onRound({
            n: rounds,
            line,
            ...(detail ? { detail } : {}),
            calls: roundCalls,
            titles: roundTitles(roundCalls, evidence),
            sources: citable(),
          });
      }
      const results = await Promise.all(
        run.map((c) => runTool(c.function.name, c.function.arguments, ctx))
      );
      // The one place the turn's actions are written (H1): each acting call's entry, in call order.
      for (const r of results) if (r.entry) noteAction(ledger.append(r.entry, pass));
      for (const r of results) if (r.awaits) awaited.push(...r.awaits);
      // The time stop takes the tools away as the rounds stop does, so Moe hears it coming the same way: the rounds
      // left are the fewer of those the budget allows and those the time allows (round 0e3697bd, 10 Nov: In-depth was
      // still placing its tables at 199 s).
      const left = Math.min(budget.rounds - rounds, roundsInTime());
      const skipped = loopLines.skipped();
      calls.forEach((c, k) => {
        let content = k < run.length ? results[k]!.text : skipped;
        if (k === calls.length - 1 && left <= 2 && left > 0) {
          const more = input.roundsLeftNote?.() ?? null;
          content += `\n\n${loopLines.roundsLeft(left)}${more ? ` ${more}` : ""}`;
        }
        messages.push({ role: "tool", tool_call_id: c.id, content });
      });
    }

    // Out of rounds or time without an answer: ask for it now, tools off.
    if (!answer) {
      forcedWrite = true;
      // Said only when the research budget ran out (its rounds, or its time without the host waits).
      if (!boundaryHit && (rounds >= budget.rounds || outOfTime()))
        note({ kind: "note", text: runLines.researchBudget(), line: "budget.research" });
      const filedNote = input.forcedWriteNote?.() ?? null;
      const putResult = input.forcedPutResult?.() ?? null;
      messages.push({
        role: "user",
        content: [loopLines.lastRound(reportBudgetHit), filedNote].filter(Boolean).join("\n\n"),
      });
      let attempts = writeAttempts();
      const writeTokens = writeMaxTokens();
      /** The calls that spend nothing and ran during the write, by tool: each runs once. */
      const ranFree = new Set<string>();
      for (let attempt = 0; attempt < attempts && !answer; attempt++) {
        stopIfCancelled();
        let res: CallResult;
        try {
          res = await chat({
            model,
            messages,
            tools,
            toolChoice: "none",
            affinity,
            maxTokens: writeTokens,
            signal,
            ...(input.lane ? { lane: input.lane } : {}),
            ...thinking(),
          });
        } catch (err) {
          // H4: the write failed (a host down, a call timed out) with a full draft in hand: the draft is kept below.
          // A stop is not a failure: it goes on up.
          if (draft && !signal?.aborted) break;
          throw err;
        }
        record("write", res);
        callsFromText(res.message, `text-write-${attempt}`);
        messages.push(res.message);
        // All its allowance spent thinking, nothing written: once, the write is asked again thinking less, with an
        // attempt of its own, so the turn answers from what it has instead of failing.
        if (spentOnThinking(res) && !thinkLess) {
          thinkLess = true;
          attempts++;
          messages.push({ role: "user", content: loopLines.thinkLess() });
          continue;
        }
        const wrote = answerText(res.message.content?.trim() || "").answer;
        if (res.message.tool_calls?.length) {
          if (wrote) beside.push(splitChips(wrote).answer);
          // The host ignored tool_choice. The research is over, not the turn's actions: a call that spends nothing
          // (a file offer, a block on the canvas, an edit of the simpledoc) still runs, once each, so Moe never tells
          // the analyst a working tool is unavailable (walk of 11 Nov: the spend limit stopped the research, Moe
          // called make_file, heard "No more tool use" and wrote "the file tool is unavailable right now"). Any
          // other call is answered with the refusal, so the conversation stays well-formed.
          const free = res.message.tool_calls.filter(
            (c) => SPENDS_NOTHING.has(c.function.name) && !ranFree.has(c.function.name)
          );
          const results = await Promise.all(
            free.map((c) => runTool(c.function.name, c.function.arguments, ctx))
          );
          for (const r of results) if (r.entry) noteAction(ledger.append(r.entry, pass));
          for (const r of results) if (r.awaits) awaited.push(...r.awaits);
          for (const c of free) ranFree.add(c.function.name);
          for (const c of res.message.tool_calls) {
            const k = free.indexOf(c);
            messages.push({
              role: "tool",
              tool_call_id: c.id,
              content:
                k >= 0
                  ? `${results[k]!.text}\n\n${noMoreTools()}`
                  : c.function.name === "put_in_report" && putResult
                    ? putResult
                    : noMoreTools(),
            });
          }
          // The call that ran is not an attempt at the answer: the write gets its own.
          if (free.length) attempts++;
          continue;
        }
        answer = wrote;
        if (answer && !splitChips(answer).answer) answer = "";
      }
      // H4: no answer from the write, but a full draft from the last step: that draft is the answer, not thrown away.
      if (!answer && draft) {
        note({ kind: "note", text: runLines.keptDraft(), line: "answer.kept" });
        answer = draft;
      }
      if (!answer) throw new Error("The model did not produce an answer.");
    }
  } catch (err) {
    // H4: the turn's deadline stopped it (not the analyst) after Moe had written a full draft: keep it as the answer.
    if (!draft || !signal?.aborted || !input.deadlineHit?.()) throw err;
    answer = draft;
    keptOnDeadline = true;
  }

  // A part a card of this turn waits on, written beside a tool call and not in the last message, is the answer's: it
  // goes in before the last message's words, so what Start reads is what Moe wrote and saw (6 Nov, add a slide).
  const kept = keepAwaitedParts(answer, awaited, beside);
  answer = kept.answer;
  const keptParts = kept.kept.length ? { keptParts: kept.kept } : {};

  if (keptOnDeadline) {
    // Out of time: the checks need model calls the stopped turn can't make. The citations are cleaned by code, the
    // claims are kept unchecked, and the line under the answer says so.
    note({ kind: "note", text: runLines.outOfTime(), line: "answer.out_of_time" });
    const split = splitChips(answer);
    const text = input.situation
      ? withoutImageIds(split.answer, imageIdsOf(input.situation))
      : split.answer;
    const cleaned = cleanCitations(text, evidence);
    return {
      answer: `${withSearchDownLine(cleaned.answer.trim(), searchDown.on)}\n\n*${runLines.outOfTime()}*`,
      claims: extractClaims(cleaned.answer, evidence, input.said),
      evidence,
      activity,
      trace,
      model,
      usd,
      ms: Date.now() - started,
      stats: {
        rounds,
        searches: used.searches,
        reads: used.reads,
        forcedWrite,
        outOfTime: true,
        ...keptParts,
      },
      chips: split.chips,
      ...(split.dropped ? { chipsDropped: split.dropped } : {}),
    };
  }

  // Citations: drop ids that do not exist, check figures by code, have another lab's model check support, then
  // (unless the answer quotes a document) rewrite what fails once. Whatever still fails is labelled. A message that
  // asks the analyst questions (no citation, a question: asksTheAnalyst) has nothing to check: no step, no check.
  stopIfCancelled();
  // The chips Moe wrote as the answer's last part come out first: the checks, the chat and the re-flow read the answer
  // alone (chips.ts).
  const split = splitChips(answer);
  // A picture's id is for Moe's tools, never the analyst's eyes: code takes out any of this chat's ids (H3).
  answer = input.situation
    ? withoutImageIds(split.answer, imageIdsOf(input.situation))
    : split.answer;
  // Every figure of every page read is in the record before any check looks one up.
  await evidence.settled();
  if (input.answerChecks === false)
    return {
      answer: withSearchDownLine(answer.trim(), searchDown.on),
      claims: [],
      evidence,
      activity,
      trace,
      model,
      usd,
      ms: Date.now() - started,
      stats: { rounds, searches: used.searches, reads: used.reads, forcedWrite, ...keptParts },
      chips: split.chips,
      ...(split.dropped ? { chipsDropped: split.dropped } : {}),
    };
  const cleaned = cleanCitations(answer, evidence);
  const asks = asksTheAnalyst(cleaned.answer);
  // The analyst's own rates ("at 6% growth") are theirs: never missing from a passage Moe cites (cite.ts).
  let claims = extractClaims(cleaned.answer, evidence, input.said);
  // A figure a help page read this turn states is the page's, named in the answer, not an uncited one (help.ts).
  settleHelpFigures(claims, ctx.helpRead ?? []);
  // Only a claim that cites a source has something to check it against: a picture's or a placement's answer cites
  // nothing, so it gets no check step and no checker call (C6).
  const sourced = claims.filter((c) => c.cites.length);
  const checked = sourced.length && !asks ? sourced.length : 0;
  const claimsWord = `claim${checked === 1 ? "" : "s"} against their sources`;
  if (checked) note({ kind: "check", text: `Checking ${checked} ${claimsWord}`, count: checked });
  // A document under review: its own figures are not "missing" from any claim, cited or not (settleQuotes).
  const settled = !asks && docSourceIds.size ? settleQuotes(claims, evidence) : [];
  // The answer's words and its claims' texts are final here when nothing rewrites them: the chat shows the answer now,
  // while the check runs, instead of after it. The check sets only each claim's verdict (check.ts judge).
  const shown =
    input.onAnswer && input.rewrite === false
      ? input.onAnswer({
          answer: withSearchDownLine(cleaned.answer, searchDown.on),
          claims,
          evidence,
        })
      : undefined;
  // Read below; never left to reject unread while the check runs.
  shown?.catch(() => undefined);
  if (checked) {
    await judge(
      sourced.filter((c) => !settled.includes(c)),
      evidence,
      checker,
      (c) => record("check", c),
      docSourceIds.size ? quotingNote() : undefined
    );
  }
  // The turn ends once the answer is shown too, and fails if showing it failed.
  await shown;
  let finalAnswer = cleaned.answer;
  if (input.rewrite !== false && !asks) {
    const fixed = await repair(
      cleaned.answer,
      claims,
      evidence,
      fixerFor(model, checker),
      checker,
      (c) => record("fix", c),
      input.said
    );
    finalAnswer = fixed.answer;
    claims = fixed.claims;
    // The rewrite's claims are read afresh: the help pages' figures stay theirs.
    settleHelpFigures(claims, ctx.helpRead ?? []);
  }
  // What the records let code doubt about the answer: logged in the turn record, never shown and never blocking.
  if (!asks) {
    try {
      const doubts = [...claimDoubts(claims, finalAnswer, evidence), ...ratioDoubts(finalAnswer)];
      for (const d of doubts)
        input.onActivity?.({
          at: new Date().toISOString(),
          kind: "check",
          text: "doubt",
          quiet: true,
          sources: citable(),
          trace: { output: d },
        });
    } catch {
      /* a doubt that cannot be worked out is no doubt */
    }
  }
  // The check has returned: its step reads as done (the chat shell gives it the first check step's id, so the strip
  // and the run's summary replace "Checking…" rather than add a line).
  if (checked) note({ kind: "check", text: `Checked ${checked} ${claimsWord}`, count: checked });

  return {
    answer: withSearchDownLine(finalAnswer, searchDown.on),
    claims,
    evidence,
    activity,
    trace,
    model,
    usd,
    ms: Date.now() - started,
    stats: { rounds, searches: used.searches, reads: used.reads, forcedWrite, ...keptParts },
    chips: split.chips,
    ...(split.dropped ? { chipsDropped: split.dropped } : {}),
  };
}
