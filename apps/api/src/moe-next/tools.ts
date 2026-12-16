// Moe's tools. Few and sharp: find, read, calculate. Every result comes back as short passages with ids, and every
// passage lands in the evidence store — so what the model can cite is exactly what it saw.
import type { ToolSpec } from "./llm.js";
import type { FigureLog } from "./update/engine.js";
import {
  exaSearch,
  searchHighlightChars,
  EXA_CATEGORIES,
  ExaError,
  type ExaCategory,
} from "../lib/search-providers/exa.js";
import { searchDownLine } from "./search-down.js";
import { passageLinks } from "./filing/self-source.js";
import { writtenByMoe } from "./filing/authorship.js";
import {
  lastPageOf,
  pagesNote,
  parsePages,
  passagesOnPages,
  placeOf,
  readWholePage,
} from "./readers/page.js";
import { evaluate, formatNumber, parse, type CalcNode } from "./calc.js";
import {
  inputsUnit,
  isPercent,
  operandWarnings,
  ratioAsPercent,
  scaledTwice,
  unitAgainstInputs,
} from "./calc-check.js";
import { convertUnit, readUnit, unitText, withUnit } from "./numbers.js";
import {
  webSource,
  calcSource,
  calcLine,
  calcStep,
  fileSource,
  documentUrl,
  savedIdOf,
  addPassage,
  getSource,
  normUrl,
  passagesOf,
  siteOf,
  type EvidenceStore,
  type Passage,
  type StoredPage,
  type Source,
} from "./evidence.js";
import type { FileReading } from "./readers/types.js";
import { judgePage, fileLinkKind, readErrorWords } from "./page-check.js";
import { highlightParagraphs, pickByWords, toParagraphs } from "./passages.js";
import {
  changeOnCanvas,
  changeOnCanvasSpec,
  placeOnCanvas,
  placeOnCanvasSpec,
  type CanvasBoard,
  type PlaceOnCanvas,
} from "./canvas.js";
import { IMAGE_TOOL, generateImage, generateImageSpec, type ImageCtx } from "./image.js";
import { makeFileSpecNow } from "../document-agents/make-file.js";
import { putInReportSpec } from "./put-in-report.js";
import { editFileSpec, type EditFile } from "./edit-file.js";
import { renameFileSpec, type RenameFile } from "./rename-file.js";
import { editSimpledocSpec } from "./edit-simpledoc.js";
import { simplesheetSpec, type SimplesheetTool } from "../sheets/tool.js";
import { gather, gatherSpec } from "../deep-research/gather.js";
import { HELP_TOOL, readHelp } from "./help.js";
import type { Tier } from "./models.js";
import { specTexts, withSpecTexts } from "./spec-text.js";
import { defineNumber, defineTable, defineText, derive, fill } from "../moe-content/store.js";
import { type LedgerDraft, type MoeStepKind, type TraceDecision } from "@simplesurface/shared";
import { clipValue, currentCallRecord } from "./call-capture.js";
import { receiptLines } from "./receipt.js";
import { recordToolCall } from "./trace.js";
import { isTurnStopped, type TurnGuard } from "./turn-guard.js";
import type { CanvasChange, ChatPictures, PageWord } from "./canvas.js";

export type ToolName =
  | "search"
  | "read"
  | "calculate"
  | "place_on_canvas"
  | "change_on_canvas"
  | "make_file"
  | "put_in_report"
  | "edit_simpledoc"
  | "generate_image"
  | "edit_file"
  // A simplesheet: read with real values, or changed by the engine with Undo (sheets/tool.ts; phase 1, its switch).
  | "edit_simplesheet"
  // 3.5.11: a file renamed now, in the analyst's words (rename-file.ts).
  | "rename_file"
  // Our own help pages (help.ts): how Simplesurface works, read by name.
  | "read_help"
  // deep-research (L3): a helper-only tool (search that reads every page); never in Moe's own list (agent.ts).
  | "gather";

/**
 * feat/workflows: the published workflows Moe may call as tools (workflows/moe-tool.ts), bound to this turn. Never
 * given to a workflow's helpers (catalogue/tools.ts), so a workflow cannot call one.
 */
export type WorkflowCalls = {
  specs: ToolSpec[];
  has(name: string): boolean;
  call(name: string, args: Record<string, unknown>): Promise<string>;
};

/** Offers the analyst a file made from the report (document-agents/make-file.ts); runs nothing. */
export type MakeFile = (
  args: unknown,
  /** What Moe has written beside his calls so far this turn: the parts a card waits on are checked against it. */
  written?: readonly string[],
  /** What the turn read: a figure Moe passes as read in a source is checked against it (asks.ts offerArgs). */
  ev?: EvidenceStore
) => Promise<{
  text: string;
  /** The offer's segment; null when the engine refused. */ segment?: unknown;
  /** The headings of parts of the answer being written that the card names (make-file.ts MakeFileResult). */
  awaits?: string[];
}>;

/**
 * Puts an answer of the chat, or content Moe writes, into its report (moe-next/put-in-report.ts). `ev` is what the turn
 * read, so the content's citation ids resolve; `step` is the chat's step line, if any.
 */
export type PutInReport = (
  args: Record<string, unknown>,
  ev?: EvidenceStore
) => Promise<{
  text: string;
  step?: string;
  checks?: FigureLog[];
  /**
   * What the call did, typed (the turn ledger reads it): which ask it was, and the filing it wrote. "this" files when the
   * answer is saved, so it has no filing yet. Absent: nothing went in.
   */
  filed?: { as: PutAs; filingId?: string };
}>;

/** Which put_in_report ask a call was: this answer, a chart, written content, an earlier answer. */
export type PutAs = "this" | "chart" | "content" | "answer";

/** Changes what the simpledoc holds (moe-next/edit-simpledoc.ts): a look, or ops applied all or nothing. */
export type EditSimpledoc = (
  args: Record<string, unknown>,
  ev?: EvidenceStore
) => Promise<{
  text: string;
  /** The edit's filing when the ops were written (the turn ledger reads it); absent when nothing changed. */
  filingId?: string;
  /** A look at the simpledoc: nothing was changed or asked to change (no ledger entry). */
  looked?: true;
}>;

/**
 * Reads a file of the workspace by its `document://` address, id or exact name (routes/moe/workspace-read.ts), the way
 * an attached file is read. Null when the reference is not a workspace file (the read tool then reads the web).
 */
export type ReadDocument = (ref: string) => Promise<{
  documentId: string | null;
  name: string;
  kind?: string;
  /** A simpledoc: the text of the blocks Moe wrote and the analyst has not changed (filing/authorship.ts). */
  moeWrote?: string[];
  /** Which file a name meant, when two or more files share it (workspace-read.ts byName). */
  note?: string;
  reading: FileReading;
} | null>;

/** A source the analyst saved to the workspace, as the read tool reads it: the page's address and the copy kept. */
export type SavedCopy = {
  /** workspace_sources.id (its `saved://` address). */
  id: string;
  /** The page's address (workspace_sources.reference.url): what a citation of it opens, the saved row itself. */
  url: string;
  title: string;
  /** Its publication date (YYYY-MM-DD), when known. */
  published?: string;
  /** When the analyst saved it (ISO). */
  savedAt: string;
  /** The saved copy's text (workspace_sources.body_text); null when no copy was kept. */
  text: string | null;
};

/**
 * Finds a saved source of this workspace by its id (a `saved://` address) or by the page's address
 * (routes/moe/saved-sources.ts). Null when it is not one.
 */
export type ReadSaved = (ref: { id: string } | { url: string }) => Promise<SavedCopy | null>;

/**
 * Reads a card or a file job of this chat by its `offer://` or `job://` address (routes/moe/artefact-read.ts): Moe's
 * own record as plain text, never a source, no read budget. Null when the reference is neither.
 */
export type ReadArtefact = (ref: string) => Promise<string | null>;

/**
 * One step of the turn as the chat's step list shows it (LEAD-CONTRACT.md §8.1): a complete plain line, never a tool
 * or model name. `count` is the number the line states (a search's results, the claims checked). Round lines are
 * not activities: they go to `onRound` (run.ts) when a round's calls are issued.
 */
export type Activity = {
  at: string;
  kind: Exclude<MoeStepKind, "round">;
  text: string;
  /** What the step worked on, beside its line: a search's query (and filters). */
  detail?: string;
  ids?: string[];
  count?: number;
  /** Sources the answer can cite so far (set by the turn). */
  sources?: number;
  /** What the Moe bench's turn record keeps of the step (moe-next/trace.ts): how long it took, what went in and came out. Read by nothing else. */
  trace?: { ms?: number; input?: unknown; output?: unknown };
  /** For the turn record only: nothing is shown to the analyst or sent to the chat voice (a logged doubt). */
  quiet?: true;
  /**
   * The line's stable id (shared moe/nodes.ts ACTIVITY_LINE_NODE), where its words are a content-store key: the bench
   * maps the row and the live frame by it, so an edited line keeps its node.
   */
  line?: string;
};

export type ToolCtx = {
  ev: EvidenceStore;
  /** Records what a search or page read cost; `detail` is for the turn record (how long it took, what it was for). */
  spend: (
    usd: number,
    what: "search" | "read",
    detail?: { ms: number; input?: Record<string, unknown> }
  ) => void;
  budget: { searches: number; reads: number };
  /** `docs`: workspace files read this turn (they cost nothing, but are capped). */
  used: { searches: number; reads: number; docs?: number };
  activity: (a: Omit<Activity, "at">) => void;
  /** Writes a block to the workspace canvas; absent when the turn has no canvas. Costs no search or read. */
  canvas?: PlaceOnCanvas;
  /** The canvas as this turn read it, and the way to change its blocks; absent when the turn has no canvas. */
  canvasBoard?: CanvasBoard;
  /** The app says the canvas is closed this turn: a placement still lands, and its result says it shows when opened. */
  canvasClosed?: boolean;
  /** H5: the pictures of this chat an image block may show, read when a placement asks (this turn's drawings too). */
  pictures?: () => ChatPictures;
  /** Shows a file offer under the answer; absent when the turn has no chat to show it in. */
  makeFile?: MakeFile;
  /** What Moe has written beside his calls so far this turn, the current call's message included (run.ts). */
  written?: () => readonly string[];
  /** Puts an answer or content into the chat's report; absent when the turn has no chat thread to file from. */
  putInReport?: PutInReport;
  /** Sends paragraph edits of a DOCX to the page's editor (edit-file.ts); absent when the turn has no workspace. */
  editFile?: EditFile;
  /** Edits the simpledoc; absent when the turn has no chat thread. */
  editSimpledoc?: EditSimpledoc;
  /** Renames a file of the workspace now (rename-file.ts); absent when the turn has no workspace. */
  renameFile?: RenameFile;
  /** Reads or changes a simplesheet (sheets/tool.ts); absent with setting:sheets.simplesheets off. */
  editSimplesheet?: SimplesheetTool;
  /** Reads a workspace file; absent when the turn has no workspace (the read tool then reads the web only). */
  readDocument?: ReadDocument;
  /** Reads a card or a file job of this chat (C2); absent when the turn has no chat thread. */
  readArtefact?: ReadArtefact;
  /** Finds the workspace's saved sources; absent when the turn has no workspace (read then reads the web only). */
  readSaved?: ReadSaved;
  /** Draws a picture (moe-next/image.ts); absent when drawing is off or the turn has no chat to show it in. */
  image?: Omit<ImageCtx, "activity">;
  /** The tier the call runs on (a tool that calls a model picks it by tier: gather's search writer). Default casual. */
  tier?: Tier;
  /** Cancels a tool's own model calls (the run was stopped). */
  signal?: AbortSignal;
  /**
   * A page's quality tier from the domain registry (lib/source-quality.ts), for gather's labels and order; absent, the
   * excluded-domains rule stands in as the low-quality list. Labels rank a page lower; nothing is left out.
   */
  sourceTier?: (url: string) => "standard" | "soft_deny" | "low_quality";
  /** feat/workflows: published workflows offered as tools this turn; absent, none are. */
  workflows?: WorkflowCalls;
  /** The tool names offered this turn (run.ts, from the specs sent): a call to any other runs nothing. Absent: no check. */
  offered?: ReadonlySet<string>;
  /** Set when Exa does not answer, so the turn can put one plain line under the answer. */
  searchDown?: { on: boolean };
  /**
   * H4: the turn's one guard, asked before every acting call (and by the shells again at the moment they write). Once
   * the turn was stopped or the chat is another turn's, the call does not act: a refused entry, reason "stopped".
   * Absent: no check (a helper's run, a test).
   */
  guard?: TurnGuard;
  /** The help pages read this turn (read_help), their Markdown: run.ts settles the figures they state (help.ts). */
  helpRead?: string[];
};

/** What a tool call returns: the text Moe reads, and, for a call that acted, its ledger entry (H1). */
export type ToolResult = {
  text: string;
  entry?: LedgerDraft;
  /** make_file: the parts of the answer being written that its card waits on, by heading (run.ts keeps them). */
  awaits?: string[];
};

/** The tools whose calls act on something the analyst sees (a workflow call too): each writes a ledger entry. */
const ACTING = new Set<string>([
  "place_on_canvas",
  "change_on_canvas",
  "make_file",
  "put_in_report",
  "edit_simpledoc",
  IMAGE_TOOL,
  "edit_file",
  "edit_simplesheet",
  "rename_file",
]);

/**
 * The acting tools whose call spends nothing (no model, no paid service): a file offer (the analyst starts the file), a
 * block on the canvas, an edit of the simpledoc or of a file. When the research budget or time is up they still run
 * (run.ts, the answer's write), since what stopped the research does not stop them.
 */
export const SPENDS_NOTHING: ReadonlySet<string> = new Set([
  "make_file",
  "place_on_canvas",
  "change_on_canvas",
  "edit_simpledoc",
  "edit_file",
  "edit_simplesheet",
  "rename_file",
]);

type Args = Record<string, unknown>;

type ResearchTool = "search" | "read" | "calculate" | "read_help";
const SPECS: Record<ResearchTool, ToolSpec> = {
  search: {
    type: "function",
    function: {
      name: "search",
      description:
        "Search the web. Returns up to 6 results, each with passages relevant to the query and citable ids like [S3.1]. " +
        "Use `category` to target company pages, financial reports " +
        "(annual reports, filings), news or research publications; `sites` to search only certain domains (e.g. a registry or " +
        "trade directory); `country` to prefer results from one country; `since` for recent material only.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "What to look for, phrased the way a good source would state it.",
          },
          category: { type: "string", enum: [...EXA_CATEGORIES] },
          sites: {
            type: "array",
            items: { type: "string" },
            description: 'Only search these domains, e.g. ["mca.gov.in", "nseindia.com"].',
          },
          country: { type: "string", description: "Two-letter country code, e.g. IN." },
          since: {
            type: "string",
            description: "Only material published on or after this date (YYYY-MM-DD).",
          },
        },
        required: ["query"],
      },
    },
  },
  read: {
    type: "function",
    function: {
      name: "read",
      description:
        'Read a page found by search (by its id, e.g. "S3") or any URL, and get the passages relevant to `focus`. ' +
        "It also reads any file in the analyst's workspace, on any turn: pass its document:// address from FILES in " +
        "the briefing (the simpledoc too), and a card or file job of this chat by its offer:// or job:// address " +
        "from the briefing. " +
        "It reads a source the analyst saved to the workspace by its saved:// address from SAVED SOURCES in the " +
        "briefing: the copy they saved, never the live page, at no cost. " +
        "Read when a search passage is promising but incomplete, or when the exact figure, date or definition matters. " +
        "If the result says the page came back nearly empty, do not cite it; tell the user you could not read it.",
      parameters: {
        type: "object",
        properties: {
          source: {
            type: "string",
            description:
              'A source id like "S3", a full URL, a workspace file\'s address like "document://<id>", or a saved source\'s address like "saved://<id>".',
          },
          focus: {
            type: "string",
            description: 'What you want from the page, e.g. "FY25 revenue by segment".',
          },
          pages: {
            type: "string",
            description:
              'For a PDF or a long workspace file: the pages to read, e.g. "12-15". Free on a PDF or file read this turn; a link not read yet is read first.',
          },
        },
        required: ["source", "focus"],
      },
    },
  },
  calculate: {
    type: "function",
    function: {
      name: "calculate",
      description:
        "Work out a number: growth rates, CAGR, shares, sums, conversions. The result has an id (e.g. [C1]) to cite. Supports + - * / ^ ( ) % and sqrt, ln, log10, exp, abs, min, max, " +
        "round(x, digits), sum, avg. Example CAGR: (640 / 180) ^ (1 / 3) - 1. Declare the result's unit in unit and " +
        "ask for the unit you will write in as; code converts the scale and states the result, so never do scale in " +
        "the expression or the label. Example: expression 87.45 * 83, unit INR million, as INR crore.",
      parameters: {
        type: "object",
        properties: {
          expression: {
            type: "string",
            description:
              "Plain numbers and operators only: no units, no scale words. Keep scale out of it: give it in unit.",
          },
          label: {
            type: "string",
            description:
              'What the result is, with no units, e.g. "Q-commerce GOV CAGR FY22–FY25" or "India RTD coffee market 2024 in rupees".',
          },
          unit: {
            type: "string",
            description:
              'The unit the result is in, with its scale, e.g. "INR million", "USD billion", "%". Leave it out for a plain ratio.',
          },
          as: {
            type: "string",
            description:
              'The unit you want the result stated in, e.g. "INR crore". Code converts the scale (thousand, lakh, million, crore, billion, trillion); a currency change is refused, so put any rate in the expression.',
          },
        },
        required: ["expression", "label"],
      },
    },
  },
  read_help: {
    type: "function",
    function: {
      name: "read_help",
      description:
        "Read one of Simplesurface's own help pages, by its name from the list of help pages in what you can do. " +
        "It returns the page as the analyst sees it at /help/<name>. It is how this product really works, which " +
        "the web and other apps you know don't tell you. Free and instant: no web, no cost.",
      parameters: {
        type: "object",
        properties: {
          page: {
            type: "string",
            description: 'The page\'s name from the list, e.g. "paying-and-what-things-cost".',
          },
        },
        required: ["page"],
      },
    },
  },
};

/** The research tools' words (prompt:tools.SPECS), by path (spec-text.ts); the other tools' are their modules'. */
const RESEARCH_TOOLS = Object.keys(SPECS) as ResearchTool[];
const SPEC_TEXTS_KEY = "prompt:tools.SPECS";
const researchTexts = defineTable(
  SPEC_TEXTS_KEY,
  Object.assign({}, ...RESEARCH_TOOLS.map((n) => specTexts(SPECS[n]))) as Record<string, string>
);
const researchSpecs = (): Record<ResearchTool, ToolSpec> =>
  derive("tools.SPECS", [SPEC_TEXTS_KEY], () => {
    const t = researchTexts();
    return Object.fromEntries(RESEARCH_TOOLS.map((n) => [n, withSpecTexts(SPECS[n], t)])) as Record<
      ResearchTool,
      ToolSpec
    >;
  });

const specOf = (n: ToolName): ToolSpec =>
  n === "place_on_canvas"
    ? placeOnCanvasSpec()
    : n === "change_on_canvas"
      ? changeOnCanvasSpec()
      : n === "make_file"
        ? makeFileSpecNow()
        : n === "put_in_report"
          ? putInReportSpec()
          : n === "edit_simpledoc"
            ? editSimpledocSpec()
            : n === IMAGE_TOOL
              ? generateImageSpec()
              : n === "edit_file"
                ? editFileSpec()
                : n === "edit_simplesheet"
                  ? simplesheetSpec()
                  : n === "rename_file"
                    ? renameFileSpec()
                    : n === "gather"
                      ? gatherSpec()
                      : researchSpecs()[n];

/** The tools' specs as the turn's content scope words them. */
export const toolSpecs = (names: ToolName[]) => names.map(specOf);

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);
const header = (s: Source) =>
  `[${s.id}] ${s.title}${s.site ? ` — ${s.site}` : ""}${s.published ? ` — ${s.published}` : ""}`;

async function search(args: Args, ctx: ToolCtx): Promise<string> {
  const query = String(args.query || "").trim();
  if (!query) return "The query was empty.";
  if (ctx.used.searches >= ctx.budget.searches)
    return "The search budget for this question is used up. Write the answer from what you have.";
  ctx.used.searches++;
  const category = EXA_CATEGORIES.includes(args.category as ExaCategory)
    ? (args.category as ExaCategory)
    : undefined;
  const sites = Array.isArray(args.sites) ? args.sites.map(String).filter(Boolean) : undefined;
  const country =
    typeof args.country === "string" && /^[a-z]{2}$/i.test(args.country) ? args.country : undefined;
  const since =
    typeof args.since === "string" && !isNaN(Date.parse(args.since)) ? args.since : undefined;
  const sinceFilter = since ? `since ${since}` : "";
  const asked = [category, sites?.length ? `sites: ${sites.join(", ")}` : "", country, sinceFilter]
    .filter(Boolean)
    .map(String);
  const searchedAt = Date.now();
  let found: Awaited<ReturnType<typeof exaSearch>> | undefined;
  let failure: ExaError | undefined;
  /** The filters asked for that the search ran without (G3): Exa refused them, or the category does not take them. */
  let unfiltered: string[] = [];
  try {
    found = await exaSearch({ query, category, sites, country, since });
    if (found.dropped?.includes("since")) unfiltered = [sinceFilter];
  } catch (err) {
    // G3: only a sorted Exa failure is handled here; anything else is a fault of ours (runTool's failed line).
    if (!(err instanceof ExaError)) throw err;
    failure = err;
    if (failure.kind === "refused" && asked.length) {
      // A refused filter: once more with the query alone, and Moe hears the results are not filtered.
      try {
        found = await exaSearch({ query });
        unfiltered = asked;
        failure = undefined;
      } catch (again) {
        if (!(again instanceof ExaError)) throw again;
        failure = again;
      }
    }
  }
  if (failure?.kind === "down") {
    // Only a real outage (no answer, 429, 5xx, after the retries) marks the turn and puts the line under the answer.
    if (ctx.searchDown) ctx.searchDown.on = true;
    ctx.activity({ kind: "note", text: searchDownLine() });
    return searchDownPrompt();
  }
  const searchMs = Date.now() - searchedAt;
  const lines = searchLines();
  const heard = searchPrompts();
  if (!found) {
    // Refused, or our account: a note, never a search that ran (the run's search count and the chat voice read
    // search rows as searches made).
    const unavailable = failure?.kind === "account";
    const searchLine = unavailable ? "search.unavailable" : "search.refused";
    const filters = asked.join("; ");
    ctx.activity({
      kind: "note",
      text: unavailable ? lines.unavailable : lines.refused,
      line: searchLine,
      detail: `${query}${filters ? ` (${filters})` : ""}`,
      trace: {
        ms: searchMs,
        input: { query, ...(filters ? { filters } : {}) },
        output: {
          failed: failure?.kind ?? "refused",
          ...(failure?.status ? { status: failure.status } : {}),
        },
      },
    });
    return unavailable
      ? heard.unavailable
      : fill(heard.refused, { error: failure ? refusalOf(failure) : "" });
  }
  ctx.spend(found.usd, "search", { ms: searchMs, input: { query } });
  const hits = found.hits;
  const blocks: string[] = [];
  const ids: string[] = [];
  const passageChars = searchHighlightChars();
  for (const h of hits) {
    const src = webSource(ctx.ev, h);
    ids.push(src.id);
    const ps = h.highlights
      .slice(0, 2)
      .map((t) => addPassage(ctx.ev, src, clip(t, passageChars), { how: "search" }));
    blocks.push([header(src), ...ps.map((p) => `  [${p.id}] ${p.text}`)].join("\n"));
  }
  // The step and its trace name only the filters the search ran with.
  const filters = asked.filter((f) => !unfiltered.includes(f)).join("; ");
  const without = unfiltered.join("; ");
  ctx.activity({
    kind: "search",
    // The label is a plain phrase; the query goes beside it, in the step's detail, never in the label.
    text: hits.length
      ? `Searched the web · ${hits.length} result${hits.length === 1 ? "" : "s"}`
      : "Searched the web · no results",
    detail: `${query}${filters ? ` (${filters})` : ""}${without ? ` · ${fill(lines.unfiltered, { filters: without })}` : ""}`,
    ids,
    count: hits.length,
    trace: {
      ms: searchMs,
      input: {
        query,
        ...(filters ? { filters } : {}),
        ...(without ? { unfiltered: without } : {}),
      },
      output: { count: hits.length, ids },
    },
  });
  const note = without ? `${fill(heard.unfiltered, { filters: without })}\n\n` : "";
  if (!blocks.length)
    return `${note}No results for "${query}". Try other words, a broader query, or fewer filters.`;
  return `${note}Results for "${query}":\n\n${blocks.join("\n\n")}`;
}

/** Exa's own words for a refusal, short (its message, else its tag, else the status). */
const refusalOf = (e: ExaError): string =>
  clip(e.exaMessage?.trim() || e.tag || (e.status ? `Exa ${e.status}` : e.message), 200);

/** What a user pastes is not always a clean address: strip wrapping and trailing punctuation, add https:// to www. */
export function cleanUrl(raw: string): string | null {
  let u = raw.trim().replace(/^[<("'[]+/, "");
  u = u.replace(/[>"'\].,;:!?]+$/, "");
  // A closing bracket belongs to the address only when it has an opening one (Wikipedia-style links).
  while (u.endsWith(")") && (u.match(/\(/g) || []).length < (u.match(/\)/g) || []).length)
    u = u.slice(0, -1);
  if (/^www\./i.test(u)) u = `https://${u}`;
  return /^https?:\/\/\S+$/i.test(u) ? u : null;
}

const NOTHING_READ =
  "This page came back nearly empty — it may need a sign-in or block readers. Don't cite it; say you couldn't read it.";
const WALL_READ =
  "This page showed a sign-in, subscription, cookie or robot check instead of its content. Don't cite it; say you couldn't read it.";
/** What `pages` answers on a page with no page numbers (a web page): its passages are chosen by the focus. */
const PAGES_NOTE =
  "This page has no page numbers, so pages does not apply; the passages are chosen by the focus.";

/** How much of a page the model's passages are chosen from: the start of it, as it always was. The rest is the record's. */
const SHOWN_CHARS = 10_000;

/** Most passages one read of a workspace file gives back; the rest is a read with another focus away. */
const DOC_PASSAGES = 16;
/** Passages a page read shows (web or PDF). */
const PAGE_PASSAGES = 5;
/** Workspace files one turn may read (they cost nothing; this only stops a loop). */
const DOC_READS = 8;

// content/quickwins (tool.read): what a read shows and how much, and what Moe hears when it gives nothing.
const shownChars = defineNumber("setting:read.shown_chars", SHOWN_CHARS);
const docPassages = defineNumber("setting:read.doc_passages", DOC_PASSAGES);
const pagePassages = defineNumber("setting:read.page_passages", PAGE_PASSAGES);
const docReads = defineNumber("setting:read.doc_reads", DOC_READS);
/**
 * What a read of a simpledoc says first: whose words each passage is, and what it may be cited by (staging 12 Nov,
 * thread a44793f8: an answer cited the simpledoc's sentence as "the annual report" and said it had not read it).
 */
const DRAFT_NOTE =
  "a simpledoc: a passage that cites pages is given under those pages' ids, in the simpledoc's words, not the page's (to state a figure as the page states it, read the page: {{pages}}); a passage the analyst wrote is their own words, cited to the simpledoc; a passage marked no source is text you wrote without one, which backs nothing";
const READ_RESULTS = defineTable("prompt:tools.READ_RESULTS", {
  nothing_read: NOTHING_READ,
  wall_read: WALL_READ,
  pages_note: PAGES_NOTE,
  draft_note: DRAFT_NOTE,
});

/** Up to `max` passages, those sharing the most words with `focus`, in reading order. */
export function pickPassages(passages: string[], focus: string, max = docPassages()): string[] {
  return pickByWords(passages, focus, max);
}

/**
 * A simpledoc's passage as evidence: one rule for the answer, the claim check and the filing (Joshua, 12 Nov).
 *   - It cites pages (its links, filing/self-source.ts): it stands for them. It is given under their ids, marked as the
 *     simpledoc's wording (`via`), never under the simpledoc: a figure the simpledoc took from a source is cited to it.
 *   - It cites nothing and the analyst wrote it (or the record cannot tell; filing/authorship.ts): the analyst's own
 *     words, a source as their chat messages are, cited to the simpledoc itself.
 *   - It cites nothing and Moe wrote it: no evidence (citing Moe's own unsourced text is circular). Given with no id.
 * `draft` is the simpledoc's own source; `whole` its text as read, where a clipped passage's links are found; `moe` the
 * text of the blocks Moe wrote.
 */
export function draftPassages(
  ev: EvidenceStore,
  draft: Source,
  text: string,
  whole: string,
  moe: readonly string[]
): { passages: Passage[]; by: "pages" | "analyst" | "moe" } {
  const isSelf = (u: string) => !!draft.url && normUrl(u) === normUrl(draft.url);
  const urls = passageLinks(text, whole, isSelf);
  if (urls.length)
    return {
      by: "pages",
      passages: urls.map((url) =>
        addPassage(ev, webSource(ev, { url }), text, { keepLines: true, via: draft.id })
      ),
    };
  if (writtenByMoe(text, moe)) return { by: "moe", passages: [] };
  return { by: "analyst", passages: [addPassage(ev, draft, text, { keepLines: true })] };
}

/** A simpledoc's passage as Moe is shown it: under the ids it may be cited by, and whose words it is. */
export function draftLine(
  read: { passages: readonly Passage[]; by: "pages" | "analyst" | "moe" },
  text: string
): string {
  const ids = read.passages.map((p) => p.id).join(", ");
  if (read.by === "moe") return `[no source: your own text, cite nothing from it] ${text}`;
  if (read.by === "analyst") return `[${ids}] (the analyst's own words) ${read.passages[0]!.text}`;
  return `[${ids}] ${read.passages[0]!.text}`;
}

/** A workspace file, read as an attached file is: a citable source (F…) at its document:// address. */
async function readWorkspaceFile(
  ref: string,
  focus: string,
  ctx: ToolCtx,
  pages: string
): Promise<string | null> {
  if (!ctx.readDocument) return null;
  const doc = await ctx.readDocument(ref);
  if (!doc) return null;
  if ((ctx.used.docs ?? 0) >= docReads())
    return "You have read enough workspace files for this question. Write the answer from what you have.";
  ctx.used.docs = (ctx.used.docs ?? 0) + 1;
  if (!doc.reading.ok) {
    ctx.activity({ kind: "note", text: toolLines.unread(doc.name), line: "file.unread" });
    return (
      `${doc.name} could not be read. Reason: ${doc.reading.reason.trim()} Tell the user it could not be read and ` +
      "why, in those words; do not guess what it says."
    );
  }
  const src = fileSource(
    ctx.ev,
    `doc-${doc.documentId ?? doc.name}`,
    doc.name,
    doc.documentId ? documentUrl(doc.documentId) : undefined,
    doc.kind
  );
  const all = doc.reading.passages;
  // Everything the reader gave is the record's (never shown); the model is shown a pick of it.
  ctx.ev.setPage(src.id, all.join("\n\n"), {
    state: doc.reading.note ? "cut" : "full",
    how: "file",
    ...(doc.reading.note ? { note: doc.reading.note } : {}),
  });
  const asked = pages ? passagesByPages(all, pages, doc.reading.note) : null;
  const pool = asked && "passages" in asked ? asked.passages : all;
  const picked = pickPassages(pool, focus);
  // A simpledoc's passages are cited by what they rest on (draftPassages): the pages they link, the analyst's own
  // words, or nothing when Moe wrote them without a source.
  const draft = doc.kind === "simpledoc";
  const whole = all.join("\n\n");
  const linked = new Map<string, Source>();
  const lines = picked.map((text) => {
    if (!draft) {
      const p = addPassage(ctx.ev, src, text, { keepLines: true });
      return `[${p.id}] ${p.text}`;
    }
    const read = draftPassages(ctx.ev, src, text, whole, doc.moeWrote ?? []);
    if (read.by === "pages")
      for (const p of read.passages) linked.set(p.sourceId, getSource(ctx.ev, p.sourceId)!);
    return draftLine(read, text);
  });
  ctx.activity({ kind: "file", text: toolLines.read(doc.name), ids: [src.id], line: "file.read" });
  const notes = [
    doc.note ?? null,
    draft
      ? fill(READ_RESULTS().draft_note, {
          pages: [...linked.values()].map((p) => `${p.id} (${p.url})`).join(", ") || "none linked",
        })
      : null,
    asked && "passages" in asked ? asked.note : null,
    asked && "none" in asked ? asked.none : null,
    doc.reading.note,
    !asked && picked.length < all.length
      ? `These are the ${picked.length} of its ${all.length} passages closest to the focus; read it again with another focus${placeOf(all[0] ?? "") !== null ? ", or with pages," : ""} for others.`
      : null,
    asked && "passages" in asked && picked.length < pool.length
      ? `These are the ${picked.length} of ${pool.length} passages on those pages closest to the focus.`
      : null,
  ].filter(Boolean);
  return [
    `[${src.id}] ${doc.name}${notes.length ? ` (${notes.join(" ")})` : ""}. Quote and cite it with these ids:`,
    ...lines,
  ].join("\n");
}

/**
 * The passages on the pages asked for ("12-15"), with the note that says which: "pages 12–15 of 212". `none` says why
 * nothing could be given (no page numbers in the document, or none of those pages read).
 */
function passagesByPages(
  all: string[],
  spec: string,
  readNote?: string,
  /** The reading went to the end of the document (so its last page is its page count). */
  complete = !readNote
): { passages: string[]; note: string } | { none: string } {
  const wanted = parsePages(spec);
  if (!wanted) return { none: `"${spec}" is not a page range; give pages like "12-15".` };
  if (!all.some((p) => placeOf(p) !== null))
    return { none: "It has no page numbers to choose by, so these are chosen by the focus." };
  const total = lastPageOf(all, readNote, complete);
  const passages = passagesOnPages(all, wanted);
  if (!passages.length) {
    const reached = all.reduce((n, p) => Math.max(n, placeOf(p) ?? 0), 0);
    return { none: `None of those pages was read (it was read to page ${reached}).` };
  }
  return { passages, note: `Showing ${pagesNote(wanted, total)}.` };
}

/**
 * A stored page back into its passages. A reader's passages are joined by blank lines and each starts with its place
 * ("Page 12:"), so the page splits where the next place begins; a passage that holds a blank line stays one passage.
 * A page with no places splits at every blank line.
 */
function splitPassages(text: string): string[] {
  const labelled = text.split(/\n\s*\n(?=(?:Page|Slide) \d+:)/);
  return (labelled.length > 1 ? labelled : text.split(/\n\s*\n/))
    .map((t) => t.trim())
    .filter(Boolean);
}

/**
 * Pages of a PDF source this turn already fetched, chosen from the stored pages: no new fetch, no cost, no web read
 * used (it counts under the same cap as workspace files). The passages come back as citable ones of the source.
 */
function readStoredPages(
  src: Source,
  stored: StoredPage,
  spec: string,
  focus: string,
  ctx: ToolCtx
): string {
  const all = splitPassages(stored.text);
  // A source with no page numbers (a web page) cannot be asked for pages: said plainly, nothing spent.
  if (!all.some((p) => placeOf(p) !== null)) return READ_RESULTS().pages_note;
  if ((ctx.used.docs ?? 0) >= docReads())
    return "You have read enough pages for this question. Write the answer from what you have.";
  const got = passagesByPages(all, spec, stored.note, stored.state !== "cut");
  if ("none" in got) return `${header(src)}: ${got.none}`;
  ctx.used.docs = (ctx.used.docs ?? 0) + 1;
  const picked = pickPassages(got.passages, focus);
  const ps = picked.map((t) => addPassage(ctx.ev, src, t));
  ctx.activity({
    kind: "read",
    text: `Read ${src.site}: ${got.note.replace(/^Showing /, "").replace(/\.$/, "")}`,
    ids: [src.id],
  });
  const fewer =
    picked.length < got.passages.length
      ? ` These are the ${picked.length} of ${got.passages.length} passages on those pages closest to the focus.`
      : "";
  return `${header(src)} \u2014 ${got.note}${fewer} Passages about "${focus}":\n\n${ps.map((p) => `[${p.id}] ${p.text}`).join("\n\n")}`;
}

const isoDay = (iso: string): string => (/^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : "");

/**
 * A saved source's copy, read as a page: a citable web source at the page's own address (so a citation opens the saved
 * row, and its body is this copy), its passages closest to `focus`. Costs nothing and uses no web read (it counts
 * under the workspace files' cap). Null when no copy was kept: the caller reads the page.
 */
function readSavedCopy(copy: SavedCopy, focus: string, ctx: ToolCtx): string | null {
  const text = copy.text?.trim() ?? "";
  if (!text) return null;
  if ((ctx.used.docs ?? 0) >= docReads())
    return "You have read enough saved sources and files for this question. Write the answer from what you have.";
  ctx.used.docs = (ctx.used.docs ?? 0) + 1;
  const src = webSource(ctx.ev, { url: copy.url, title: copy.title, published: copy.published });
  src.saved = copy.id;
  src.depth = "page";
  if (copy.title && src.title === src.site) src.title = copy.title.slice(0, 200);
  // The saved copy is the record's page: the source's stored body is what the analyst saved, never a later fetch.
  ctx.ev.setPage(src.id, text, { state: "full", how: "read" });
  const all = toParagraphs(text).map((p) => clip(p, 1400));
  const ps = pickPassages(all, focus, pagePassages()).map((t) => addPassage(ctx.ev, src, t));
  const saved = isoDay(copy.savedAt);
  ctx.activity({
    kind: "read",
    text: `Read saved source ${src.site || src.title}: ${src.title}`,
    ids: [src.id],
    trace: { ms: 0, input: { saved: copy.id, focus }, output: { passages: ps.length } },
  });
  if (!ps.length) return `${header(src)}: its saved copy has no text to quote.`;
  return (
    `${header(src)} \u2014 from the workspace's saved sources (the copy saved${saved ? ` on ${saved}` : ""}). ` +
    `Passages about "${focus}":\n\n${ps.map((p) => `[${p.id}] ${p.text}`).join("\n\n")}`
  );
}

async function read(args: Args, ctx: ToolCtx): Promise<string> {
  const ref = String(args.source || "").trim();
  const focus = String(args.focus || "").trim() || "the main facts and figures";
  // A card or a file job of this chat (C2): Moe's own record, read whole. No source, no budget, no cost.
  const artefact = ctx.readArtefact ? await ctx.readArtefact(ref) : null;
  if (artefact !== null) return artefact;
  // A saved source by its saved:// address: the copy the analyst saved. With no copy kept, its page is read.
  const savedId = savedIdOf(ref);
  let savedPage: string | null = null;
  if (savedId !== null) {
    const copy = savedId && ctx.readSaved ? await ctx.readSaved({ id: savedId }) : null;
    if (!copy)
      return `There is no saved source "${ref}" in this workspace. Use an address from the briefing's saved sources.`;
    const fromCopy = readSavedCopy(copy, focus, ctx);
    if (fromCopy !== null) return fromCopy;
    savedPage = copy.url;
  }
  // A workspace file: by its address, id or name, or by the id of a source that is one (a file read earlier in this
  // conversation comes back as a source at its document:// address, which no web reader can open).
  const known = /^[SF]\d+$/i.test(ref) ? getSource(ctx.ev, ref.toUpperCase()) : undefined;
  const pages = String(args.pages || "").trim();
  const fromWorkspace = await readWorkspaceFile(
    known?.url?.startsWith(documentUrl("")) ? known.url : ref,
    focus,
    ctx,
    pages
  );
  if (fromWorkspace !== null) return fromWorkspace;
  const isId = /^S\d+$/i.test(ref);
  const url = isId ? null : (savedPage ?? cleanUrl(ref));
  const existing = isId ? getSource(ctx.ev, ref.toUpperCase()) : undefined;
  const noSource = `There is no web source "${ref}". Use an id from a search result, or a full URL.`;
  if (existing ? existing.kind !== "web" || !existing.url : !url) return noSource;
  // Pages of a PDF this turn already read: chosen from the stored pages, with no new fetch, no cost, no read used.
  // A link not read yet (or a source of an earlier turn) is read as any page is, and the pages asked for are chosen
  // from what the read gives (staging 12 Nov, thread a44793f8: "pages" on the annual report's link was refused, and
  // the refusal spent the turn's last round, so the answer was written from the simpledoc instead of the report).
  const stored = existing ? ctx.ev.pages[existing.id] : undefined;
  if (pages && existing && stored) return readStoredPages(existing, stored, pages, focus, ctx);
  // A page the analyst saved (a source read from its copy, or its address): its saved copy, never the live page.
  const pageUrl = existing?.url ?? url;
  if (ctx.readSaved && pageUrl && savedPage === null) {
    const copy = await ctx.readSaved(existing?.saved ? { id: existing.saved } : { url: pageUrl });
    const fromCopy = copy ? readSavedCopy(copy, focus, ctx) : null;
    if (fromCopy !== null) return fromCopy;
  }
  if (ctx.used.reads >= ctx.budget.reads)
    return "The reading budget for this question is used up. Write the answer from what you have.";
  // A link the user pasted is registered only for the read; if the page cannot be read it is dropped again, so it
  // never shows up as a source with nothing in it.
  const before = ctx.ev.sources.length;
  const src = existing ?? webSource(ctx.ev, { url: url as string });
  if (!src.url) return noSource;
  const fresh = !existing && ctx.ev.sources.length > before;
  const forget = () => {
    if (!fresh || passagesOf(ctx.ev, src.id).length) return;
    const at = ctx.ev.sources.indexOf(src);
    if (at >= 0) ctx.ev.sources.splice(at, 1);
    if (src.id === `S${ctx.ev.next.S - 1}`) ctx.ev.next.S--;
  };
  ctx.used.reads++;
  let page;
  const readAt = Date.now();
  try {
    page = await readWholePage(src.url, { focus });
  } catch (e) {
    forget();
    throw e;
  }
  const readMs = Date.now() - readAt;
  ctx.spend(page.usd, "read", { ms: readMs, input: { url: src.url } });
  const readInput = { url: src.url, focus };
  const label = src.site || src.url;
  const kind = fileLinkKind(src.url);
  const fileHint =
    kind && kind !== "PDF"
      ? ` This link points straight at a ${kind} file; if the user attaches the file to the question it can be read in full.`
      : "";
  if (!page.ok) {
    ctx.activity({
      kind: "read",
      text: `Could not read ${label} (${readErrorWords(page.error)})`,
      ids: fresh ? undefined : [src.id],
      trace: {
        ms: readMs,
        input: readInput,
        output: { ok: false, status: readErrorWords(page.error) },
      },
    });
    const id = src.id;
    const seen = passagesOf(ctx.ev, id);
    forget();
    return `${id} could not be read (${readErrorWords(page.error)}).${fileHint}${seen.length ? ` You can still cite its search passages: ${seen.map((p) => p.id).join(", ")}.` : ""} Try another source.`;
  }
  // What the model is shown comes from the start of the page, as it always did; the whole page is the record's.
  const shown = shownChars();
  const shownText = page.text.slice(0, shown);
  const verdict = judgePage(shownText);
  if (!verdict.ok) {
    // No passages are added and the page is not marked as read, so nothing from it can be cited. A source Moe found
    // by search keeps the excerpts it already has (they are real, if short); a bare link is dropped altogether.
    const id = src.id;
    const seen = passagesOf(ctx.ev, id);
    ctx.activity({
      kind: "read",
      text: `Could not read ${label} — the page came back nearly empty`,
      ids: fresh ? undefined : [id],
      trace: { ms: readMs, input: readInput, output: { ok: false, status: "nearly empty" } },
    });
    forget();
    const note = verdict.why === "wall" ? READ_RESULTS().wall_read : READ_RESULTS().nothing_read;
    return (
      `${id}: ${note}${fileHint}` +
      (seen.length
        ? ` Its search excerpts (${seen.map((p) => p.id).join(", ")}) are short extracts only; cite one only if it states the exact fact.`
        : "")
    );
  }
  src.depth = "page";
  if (page.title && src.title === src.site) src.title = page.title.slice(0, 200);
  if (!src.published && page.published) src.published = page.published.slice(0, 10);
  // Hand back whole paragraphs of the page that contain Exa's focus passages, so a citation opens real page text.
  const paras = toParagraphs(shownText);
  const chosen: string[] = [];
  // A PDF read through the PDF reader has its passages labelled by page: the ones closest to the focus are shown, from
  // the pages asked for when there are some.
  const asked = pages && page.passages ? passagesByPages(page.passages, pages, page.note) : null;
  if (page.passages)
    chosen.push(
      ...pickPassages(
        asked && "passages" in asked ? asked.passages : page.passages,
        focus,
        pagePassages()
      )
    );
  highlightParagraphs(paras, page.highlights, { max: 5, chars: 1400, into: chosen });
  if (!chosen.length) chosen.push(...paras.slice(0, 3).map((p) => clip(p, 1400)));
  const found = src;
  const ps = chosen.map((t) => addPassage(ctx.ev, found, t));
  // The whole page goes into the record, never into the prompt. Two separate facts: `cut`, the fetch hit its cap (the
  // record's page is the start of the source), and `partly`, the passages shown were chosen from the first
  // {@link SHOWN_CHARS} of a page that goes on (the model is told, whatever the record holds).
  const cut = page.cut;
  ctx.ev.setPage(found.id, page.text, {
    state: cut ? "cut" : "full",
    how: "read",
    ...(page.note ? { note: page.note } : {}),
  });
  const partly = page.how === "pdf" ? page.cut : page.text.length >= shown - 100;
  ctx.activity({
    kind: "read",
    text: `Read ${src.site}: ${src.title}${partly ? " (first part of the page)" : ""}`,
    ids: [src.id],
    trace: {
      ms: readMs,
      input: readInput,
      output: { ok: true, status: "read", title: src.title, passages: ps.length },
    },
  });
  const pdfNote = page.note ? ` (${page.note.replace(/\.$/, "")})` : "";
  const more = partly
    ? page.how === "pdf"
      ? `\nRead the first part of this PDF only${pdfNote}. Passages from further on may be missing; ask with another focus, or with pages, to look for them.`
      : "\nRead the first part of this page. Passages from further down may be missing; ask with another focus to look for them."
    : page.how === "pdf"
      ? '\nThis is a PDF: ask with pages (e.g. "12-15") to read particular pages.'
      : "";
  // What became of the pages asked for: which were shown, or why none could be (a page with no page numbers).
  const pagesLine = !pages
    ? ""
    : asked
      ? `\n${"passages" in asked ? asked.note : asked.none}`
      : `\n${READ_RESULTS().pages_note}`;
  return `${header(src)} — passages about "${focus}":\n\n${ps.map((p) => `[${p.id}] ${p.text}`).join("\n\n")}${more}${pagesLine}`;
}

function calculate(args: Args, ctx: ToolCtx): string {
  const expression = String(args.expression || "").trim();
  const label = String(args.label || "").trim();
  const unitArg = String(args.unit || "").trim();
  const asArg = String(args.as || "").trim();
  let v: number;
  let node: CalcNode;
  try {
    v = evaluate(expression);
    node = parse(expression);
  } catch (e) {
    return `Could not calculate "${expression}": ${(e as Error).message}. Use plain numbers (no units or scale words) and the listed operators.`;
  }
  const result = formatNumber(v);
  // Code states the result from its parts: the unit the model declared, and the scale asked for, converted here.
  // Where the inputs give the unit (INR crore ÷ INR/USD is USD crore), a declared unit that differs is refused, never
  // relabelled; with none declared, the inputs' unit is used.
  const fromInputs = inputsUnit(node, ctx.ev);
  const unit = unitArg ? readUnit(unitArg) : (fromInputs?.unit ?? null);
  const mislabelled = unitArg && unit && fromInputs ? unitAgainstInputs(unit, fromInputs) : null;
  if (mislabelled) return `Could not calculate "${expression}": ${mislabelled}`;
  let converted: string | undefined;
  if (asArg) {
    if (!unit)
      return `Could not convert "${expression}" to ${asArg}: say the unit its result is in ("unit"), then ask for "as".`;
    const to = convertUnit(v, unit, readUnit(asArg));
    if ("refused" in to) return `Could not convert "${expression}" to ${asArg}: ${to.refused}`;
    // The scale "as" applies, already applied in the expression ("23.28 * 1000", USD billion as USD million).
    const twice = scaledTwice(node, unit.scale / to.unit.scale, unit, to.unit);
    if (twice) return `Could not calculate "${expression}": ${twice}`;
    converted = withUnit(formatNumber(to.value), to.unit);
  }
  // A ratio declared in "%" would be stated 100 times too small ("0.4391%").
  const ratio = unit && isPercent(unit) ? ratioAsPercent(node, v, expression) : null;
  if (ratio) return `Could not calculate: ${ratio}`;
  // Numbers Moe was never shown, or a unit off its source's scale: said to the model only, the result stands.
  const warnings = operandWarnings(node, unit, ctx.ev);
  // Ratios and growth rates are usually quoted as percentages; give the model (and the figure check) both forms.
  const percent =
    !unit && Math.abs(v) < 5 && /\^|\/|-\s*1\b/.test(expression)
      ? `${formatNumber(v * 100)}%`
      : undefined;
  const src = calcSource(ctx.ev, {
    expression,
    result,
    label,
    ...(percent ? { percent } : {}),
    ...(unit ? { unit: unitText(unit) } : {}),
    ...(converted ? { converted } : {}),
  });
  ctx.activity({
    kind: "calc",
    text: calcStep(src),
    ids: [src.id],
    trace: {
      ms: 0,
      input: label ? { label } : null,
      output: { expr: expression, result: converted ?? result },
    },
  });
  return [`[${src.id}] ${calcLine(src)}${label ? `, ${label}` : ""}`, ...warnings].join("\n");
}

/** A failed step in the chat's words (the error itself goes back to the model only). */
const FAILED: Record<string, string> = {
  search: "A search",
  read: "A page read",
  calculate: "A calculation",
  place_on_canvas: "Placing on the canvas",
  change_on_canvas: "Changing the canvas",
  make_file: "The file offer",
  put_in_report: "Putting it into the simpledoc",
  edit_simpledoc: "Changing the simpledoc",
  generate_image: "Drawing an image",
  edit_file: "Changing the file",
  edit_simplesheet: "Changing the simplesheet",
  rename_file: "Renaming the file",
  read_help: "Reading a help page",
};

// --- content/quickwins: the tools' activity lines are content; each carries a stable line id (shared nodes.ts
// ACTIVITY_LINE_NODE), so the bench maps an edited line by the id, not by its words. ---
/** A tool that threw, as the whole line the analyst reads, by tool ("step" for one the table lacks). */
const failedLines = defineTable("copy:tools.FAILED", {
  ...Object.fromEntries(Object.entries(FAILED).map(([k, v]) => [k, `${v} failed`])),
  step: "A step failed",
} as Record<string, string>);
const readLines = defineTable("copy:tools.READ_LINES", {
  read: "Read {{name}}",
  unread: "Couldn't read {{name}}",
});
/** What Moe hears when a name is not a tool this turn offered (prompt:tools.UNKNOWN). */
const unknownTool = defineText("prompt:tools.UNKNOWN", 'There is no tool called "{{name}}".');
const unknownToolLine = (name: string) => fill(unknownTool(), { name });
/**
 * H3 follow-up: what Moe hears when it calls one of its own tools that this turn did not offer. Never "there is no
 * such tool" (that is how Moe came to say it had no canvas tool): the tool exists, it is just not here this turn.
 */
const notOfferedTool = defineText(
  "prompt:tools.NOT_OFFERED",
  "Nothing happened: {{name}} isn't offered on this turn. Don't call it again in this answer. If the analyst asked for what it does, say in one line that you can't do it right now; never that the tool doesn't exist."
);
/** The strip's line for a call this turn did not offer (any tool): `{{step}}` is the tool's step words. */
const notOfferedLine = defineText("copy:tools.NOT_OFFERED", "{{step}} isn't available this turn");
/** What Moe hears when Exa does not answer (prompt:tools.SEARCH_DOWN). */
const SEARCH_DOWN_PROMPT =
  "Live web search is unavailable right now. Tell the analyst honestly that search can't run at the moment. " +
  "Do not invent results. Offer to help from what you already know, or suggest trying again shortly.";
const searchDownPrompt = defineText("prompt:tools.SEARCH_DOWN", SEARCH_DOWN_PROMPT);
/**
 * G3: what Moe hears when a search did not run as asked and search is not down: `unfiltered`, Exa refused a filter (or
 * the category does not take it) and the search ran without it; `refused`, Exa refused the search itself (`{{error}}`
 * is Exa's own reason); `unavailable`, our account with Exa failed (a key, a bill), which is not an outage.
 */
const searchPrompts = defineTable("prompt:tools.SEARCH_LINES", {
  unfiltered:
    "The search service didn't accept {{filters}} for this search, so it ran without it: these results are not " +
    "filtered by it. Check each result's date and site yourself before relying on it.",
  refused:
    "The search service didn't accept this search ({{error}}). Try other words or fewer filters, or continue " +
    "without it. Search itself is working.",
  unavailable:
    "Web search isn't available right now. Tell the analyst plainly, in one line, that you couldn't search this " +
    "time; don't call it an outage. Do not invent results. Answer from what you already have, or offer to try later.",
});
/** G3: the search step's words when it did not run as asked (`{{filters}}`: the filters it ran without). */
const searchLines = defineTable("copy:tools.SEARCH_LINES", {
  unfiltered: "{{filters}} not accepted, so searched without it",
  refused: "The search service didn't accept this search",
  unavailable: "Web search isn't available right now",
});
/**
 * What Moe hears when a tool threw (H1): the retry line when nothing can have happened (a search, a read), and the
 * check-first line when the tool acts and its effect may have landed before it threw (a placement, a picture, a
 * filing, an edit), so Moe never simply calls it again. `{{name}}` is the tool, `{{error}}` the error.
 */
const failedRetry = defineText(
  "prompt:tools.FAILED_RETRY",
  "{{name}} failed: {{error}}. Try again differently or continue without it."
);
const failedCheckFirst = defineText(
  "prompt:tools.FAILED_CHECK_FIRST",
  "{{name}} failed: {{error}}. It may have gone through anyway, so don't call it again this turn: tell the analyst " +
    "plainly it may not have worked and to check before asking again, so nothing is done twice."
);
/**
 * Walk 5 Dec (N-B1, run 3b944110): make_file threw. Its card is placed once (an identical card is never made twice,
 * lib/file-jobs.ts placeOffer), so calling it again is safe: a card stored before the throw comes back as the same card,
 * and the run counts it as this turn's (orchestrator.ts). The check-first line told Moe the card "may have gone through
 * anyway" and not to try again: the card never came back, and nothing said why.
 */
const failedMakeFile = defineText(
  "prompt:tools.FAILED_MAKE_FILE",
  "{{name}} failed: {{error}}. Calling it again with the same card is safe: an identical card is never made twice, " +
    "and one stored before the failure comes back as that card. Call it once more. If that fails too, tell the analyst " +
    "plainly, in one line, that the card did not come back this turn, and never say it is back."
);
/** H4: what Moe hears when its call did not act because the turn was stopped (the analyst pressed Stop). */
const stoppedTool = defineText(
  "prompt:tools.STOPPED",
  "Nothing happened: this turn was stopped, so {{name}} did not run. Don't call any more tools; stop here."
);
/** The tools' activity lines as the content store has them. */
export const toolLines = {
  failed: (name: string): { text: string; line: string } => {
    const lines = failedLines();
    return Object.prototype.hasOwnProperty.call(FAILED, name)
      ? { text: lines[name]!, line: `failed.${name}` }
      : { text: lines.step!, line: "failed.step" };
  },
  read: (name: string) => fill(readLines().read, { name }),
  unread: (name: string) => fill(readLines().unread, { name }),
  /**
   * The canvas line (C6, H5: copy:receipt.CANVAS) for what this answer did on the canvas so far, the strip's and the
   * receipt's; "" when nothing landed.
   */
  landed: receiptLines.canvas,
  offered: receiptLines.offered,
  /** H4: a block the page did not make, by kind: placed or changed (copy:receipt.CANVAS_SKIPPED). */
  skipped: receiptLines.skipped,
};

/** One call of a round, as the round line and the chat voice read it. */
export type RoundCall = { name: string; args: Record<string, unknown> };

const SOURCE_ID = /^S\d+$/i;

/** The round's search queries, "; " between them, for the step's detail (never its label); "" when it searches none. */
export function roundDetail(calls: RoundCall[]): string {
  const queries = calls
    .filter((c) => c.name === "search" || c.name === "gather")
    .map((c) =>
      String(c.args.query ?? "")
        .replace(/\s+/g, " ")
        .trim()
    )
    .filter(Boolean);
  return [...new Set(queries)].join("; ").slice(0, 500);
}

/**
 * The round's raw fact line (LEAD-CONTRACT.md §8.3), from the calls' arguments only: that it searches (the queries go
 * in roundDetail, never here) and which hosts are read, never a tool name. "Searching the web (2 searches); reading
 * statista.com". Empty when no call is one the chat can name.
 */
/** The round line's phrases (H3: copy:tools.ROUND_PHRASES, same words as before). */
const ROUND_PHRASES = defineTable("copy:tools.ROUND_PHRASES", {
  searching: "searching the web",
  searching_many: "searching the web ({{count}} searches)",
  reading: "reading {{pages}}",
  a_page: "a page",
  working_out: "working out {{sums}}",
  placing_table: "placing a table on the canvas",
  placing_note: "placing a note on the canvas",
  placing_block: "placing a block on the canvas",
  changing_canvas: "changing a block on the canvas",
  preparing_offer: "preparing a file offer",
  filing: "putting it into the simpledoc",
  editing_simpledoc: "changing the simpledoc",
  drawing: "drawing an image",
  editing_file: "changing the file",
  editing_sheet: "working in the simplesheet",
  renaming: "renaming the file",
  reading_help: "reading our help pages",
});

export function roundLine(calls: RoundCall[], ev: EvidenceStore): string {
  const w = ROUND_PHRASES();
  const searches: string[] = [];
  const reads: string[] = [];
  const sums: string[] = [];
  const other: string[] = [];
  const add = (list: string[], item: string) => {
    const t = item.replace(/\s+/g, " ").trim();
    if (t && !list.includes(t)) list.push(t);
  };
  for (const c of calls) {
    const a = c.args;
    if (c.name === "search" || c.name === "gather") add(searches, String(a.query ?? ""));
    else if (c.name === "read") {
      const ref = String(a.source ?? "").trim();
      const host = SOURCE_ID.test(ref)
        ? getSource(ev, ref.toUpperCase())?.site
        : siteOf(cleanUrl(ref) ?? "");
      add(reads, host || w.a_page);
    } else if (c.name === "calculate") add(sums, String(a.label || a.expression || ""));
    else if (c.name === "place_on_canvas")
      add(
        other,
        a.kind === "table" ? w.placing_table : a.kind === "note" ? w.placing_note : w.placing_block
      );
    else if (c.name === "change_on_canvas") add(other, w.changing_canvas);
    else if (c.name === "make_file") add(other, w.preparing_offer);
    else if (c.name === "put_in_report") add(other, w.filing);
    else if (c.name === "edit_simpledoc") add(other, w.editing_simpledoc);
    else if (c.name === IMAGE_TOOL) add(other, w.drawing);
    else if (c.name === "edit_file") add(other, w.editing_file);
    else if (c.name === "edit_simplesheet") add(other, w.editing_sheet);
    else if (c.name === "rename_file") add(other, w.renaming);
    else if (c.name === HELP_TOOL) add(other, w.reading_help);
  }
  const and = (xs: string[]) =>
    xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}` : (xs[0] ?? "");
  const parts = [
    searches.length
      ? searches.length > 1
        ? fill(w.searching_many, { count: String(searches.length) })
        : w.searching
      : "",
    reads.length ? fill(w.reading, { pages: and(reads) }) : "",
    sums.length ? fill(w.working_out, { sums: and(sums) }) : "",
    ...other,
  ].filter(Boolean);
  if (!parts.length) return "";
  const line = clip(parts.join("; "), 240);
  return line.charAt(0).toUpperCase() + line.slice(1);
}

/** The titles of the pages a round reads that Moe has seen before (by their source id), for the chat voice. */
export function roundTitles(calls: RoundCall[], ev: EvidenceStore): string[] {
  const titles: string[] = [];
  for (const c of calls) {
    if (c.name !== "read") continue;
    const ref = String(c.args.source ?? "").trim();
    const title = SOURCE_ID.test(ref) ? getSource(ev, ref.toUpperCase())?.title : undefined;
    if (title && !titles.includes(title)) titles.push(title);
  }
  return titles;
}

/** Parses a call's arguments the way runTool does; anything unparseable is an empty object. */
export function callArgs(rawArgs: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(rawArgs || "{}");
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Runs one tool call. Returns the text Moe reads and, for a call that acted (or tried to), its ledger entry (H1): the
 * turn appends it at one place (run.ts), where every reader of the turn's actions finds it.
 */
export async function runTool(name: string, rawArgs: string, ctx: ToolCtx): Promise<ToolResult> {
  // The Moe bench's record (call-capture.ts): the arguments as the model sent them and the exact text handed back.
  // make_file and put_in_report are recorded once, by the turn's own row for each (orchestrator.ts), with the check
  // that decided.
  const on = currentCallRecord();
  if (!on || OWN_ROWS.has(name)) return runToolCall(name, rawArgs, ctx);
  const startedAt = Date.now();
  let decision: TraceDecision | null = null;
  const result = await runToolCall(name, rawArgs, ctx, (d) => (decision = d));
  recordToolCall(on.rec, name, {
    args: clipValue(rawArgs),
    result: clipValue(result.text),
    startedAt,
    ms: Date.now() - startedAt,
    decision,
  });
  return result;
}

/** Tools whose calls the turn records on its own rows (orchestrator.ts makeFile / tracePut). */
const OWN_ROWS = new Set(["make_file", "put_in_report"]);

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
/** 'table "Peers"': a block's kind and title, for the ledger's `what`. */
const blockWhat = (kind: string, title?: string) =>
  `${kind}${title ? ` ${JSON.stringify(title.slice(0, 80))}` : ""}`;
/** An entry for a call that did nothing (refused, or not possible here). */
const refusedEntry = (
  tool: string,
  what: string,
  kind?: string,
  reason?: LedgerDraft["reason"]
): LedgerDraft => ({
  tool,
  outcome: "refused",
  what,
  ...(kind ? { kind } : {}),
  ids: {},
  landed: false,
  ...(reason ? { reason } : {}),
});

/**
 * H4: a block placed or changed, as the page said (canvas.ts PageWord): applied -> done, skipped -> skipped with why,
 * held or no word yet -> pending (never claimed as done). A placement has a server row from the start (a reload replays
 * it), so a pending one has landed; a skipped one never shows.
 */
function pageEntry(
  base: Omit<LedgerDraft, "outcome" | "landed">,
  page: PageWord | undefined,
  placed: boolean
): LedgerDraft {
  const ids = page?.confirm ? { ...base.ids, confirm: page.confirm } : base.ids;
  if (page?.said === "applied") return { ...base, ids, outcome: "done", landed: true };
  if (page?.said === "skipped")
    return { ...base, ids, outcome: "skipped", landed: false, reason: page.why ?? "refused" };
  // No page channel at all (a shell without one): a placement is done once placed, as before H4.
  if (!page && placed) return { ...base, ids, outcome: "done", landed: true };
  return { ...base, ids, outcome: "pending", landed: placed };
}

async function runToolCall(
  name: string,
  rawArgs: string,
  ctx: ToolCtx,
  decided?: (d: TraceDecision) => void
): Promise<ToolResult> {
  // A tool this turn did not offer (the helper-only gather, a tool dropped for this turn) runs nothing. It is refused
  // on the record: a ledger entry and a line on the strip, so the turn shows Moe tried and nothing happened.
  if (ctx.offered && !ctx.offered.has(name)) {
    decided?.({ guard: "offeredTools", verdict: "refused", why: "not offered this turn" });
    const own = Object.prototype.hasOwnProperty.call(FAILED, name);
    ctx.activity({
      kind: "note",
      text: fill(notOfferedLine(), { step: own ? FAILED[name]! : "A step" }),
      line: "tool.refused",
    });
    return {
      text: own ? fill(notOfferedTool(), { name }) : unknownToolLine(name),
      entry: refusedEntry(name, "not offered this turn"),
    };
  }
  let args: Args;
  try {
    const parsed: unknown = JSON.parse(rawArgs || "{}");
    args = parsed && typeof parsed === "object" ? (parsed as Args) : {};
  } catch {
    decided?.({ guard: "argumentsJson", verdict: "refused", why: "not valid JSON" });
    return { text: `The arguments for ${name} were not valid JSON.` };
  }
  try {
    // H4: one guard before every acting call. A stopped turn (or a chat another turn took) acts no more.
    if (ctx.guard && (ACTING.has(name) || ctx.workflows?.has(name))) await ctx.guard();
    switch (name) {
      case "search":
        return { text: await search(args, ctx) };
      case "read":
        return { text: await read(args, ctx) };
      case "calculate":
        return { text: calculate(args, ctx) };
      case HELP_TOOL:
        return { text: readHelp(args, (ctx.helpRead ??= [])) };
      case "gather":
        return { text: await gather(args, ctx) };
      case "place_on_canvas": {
        const res = await placeOnCanvas(
          args,
          ctx.ev,
          ctx.canvas,
          ctx.canvasClosed === true,
          ctx.pictures?.()
        );
        const asked = str(args.kind);
        if (!res.placed)
          return { text: res.text, entry: refusedEntry(name, asked || "block", asked) };
        // A placement has its durable record (moe_run_spawn_artifacts) and its frame; it is done once the analyst's
        // page says it applied it (H4), skipped when the page did not, pending until then.
        const { kind, title, blockId, imageId, page } = res.placed;
        return {
          text: res.text,
          entry: pageEntry(
            {
              tool: name,
              what: blockWhat(kind, title),
              kind,
              ids: { block: blockId, ...(imageId ? { image: imageId } : {}) },
              onCanvas: true,
            },
            page,
            true
          ),
        };
      }
      case "change_on_canvas": {
        if (!ctx.canvasBoard) return { text: unknownToolLine(name) };
        const res = await changeOnCanvas(args, ctx.ev, ctx.canvasBoard);
        if (!res.changed)
          return { text: res.text, entry: refusedEntry(name, str(args.block) || "block") };
        // A change is a frame the page applies: done once the page says it applied it (H4), skipped when it did not,
        // pending until then.
        const { kind, title, action, blockId, page } = res.changed;
        return {
          text: res.text,
          entry: pageEntry(
            {
              tool: name,
              what: `${action} ${blockWhat(kind, title)}`,
              kind,
              action: action as CanvasChange["action"],
              ids: blockId ? { block: blockId } : {},
              onCanvas: true,
            },
            page ?? { confirm: "", said: null },
            false
          ),
        };
      }
      case "make_file": {
        if (!ctx.makeFile) return { text: unknownToolLine(name) };
        // Every figure read so far is in the record before the offer checks the ones Moe passes as read.
        await ctx.ev.settled();
        const res = await ctx.makeFile(args, ctx.written?.(), ctx.ev);
        const format = str(args.format);
        // The same card as the chat's open one shows no new card, and still waits on what it names.
        const awaits = res.awaits?.length ? { awaits: res.awaits } : {};
        if (!res.segment)
          return { text: res.text, entry: refusedEntry(name, format || "file", format), ...awaits };
        ctx.activity({ kind: "file", text: toolLines.offered(), line: "file.offered" });
        const offerId = (res.segment as { offerId?: unknown }).offerId;
        return {
          text: res.text,
          entry: {
            tool: name,
            outcome: "done",
            what: format || "file",
            ...(format ? { kind: format } : {}),
            ids: typeof offerId === "string" ? { offer: offerId } : {},
            landed: true,
          },
          ...awaits,
        };
      }
      case "put_in_report": {
        if (!ctx.putInReport) return { text: unknownToolLine(name) };
        // Every figure read so far is in the record before the filing checks any.
        await ctx.ev.settled();
        const res = await ctx.putInReport(args, ctx.ev);
        if (res.step) ctx.activity({ kind: "file", text: res.step, line: "report.step" });
        if (!res.filed) return { text: res.text, entry: refusedEntry(name, "simpledoc") };
        const { as, filingId } = res.filed;
        // "this" goes in when the answer is saved (that filing is then the turn's own record): the call is done, the
        // write has not landed yet.
        return {
          text: res.text,
          entry: {
            tool: name,
            outcome: "done",
            what: as,
            kind: as,
            ids: filingId ? { filing: filingId } : {},
            landed: !!filingId,
          },
        };
      }
      case "edit_simpledoc": {
        if (!ctx.editSimpledoc) return { text: unknownToolLine(name) };
        // Every figure read so far is in the record before the edit checks any.
        await ctx.ev.settled();
        const res = await ctx.editSimpledoc(args, ctx.ev);
        if (res.looked) return { text: res.text };
        if (!res.filingId) return { text: res.text, entry: refusedEntry(name, "simpledoc") };
        return {
          text: res.text,
          entry: {
            tool: name,
            outcome: "done",
            what: "simpledoc",
            ids: { filing: res.filingId },
            landed: true,
          },
        };
      }
      case IMAGE_TOOL: {
        if (!ctx.image) return { text: unknownToolLine(name) };
        const res = await generateImage(args, {
          ...ctx.image,
          activity: ctx.activity,
        });
        if (!res.drawn) return { text: res.text, entry: refusedEntry(name, "image", "image") };
        return {
          text: res.text,
          entry: {
            tool: name,
            outcome: "done",
            what: "image",
            kind: "image",
            ids: { image: res.drawn.imageId },
            onCanvas: res.drawn.onCanvas,
            landed: true,
          },
        };
      }
      case "edit_file": {
        if (!ctx.editFile) return { text: unknownToolLine(name) };
        const res = await ctx.editFile(args);
        if (!res.sent) return { text: res.text, entry: refusedEntry(name, "file") };
        // Sent to the page's editor, which applies it and reports back (POST /moe/edit/outcome): pending until then.
        return {
          text: res.text,
          entry: {
            tool: name,
            outcome: "pending",
            what: res.sent.name,
            kind: "docx",
            ids: { doc: res.sent.documentId },
            landed: false,
          },
        };
      }
      case "edit_simplesheet": {
        if (!ctx.editSimplesheet) return { text: unknownToolLine(name) };
        const res = await ctx.editSimplesheet(args);
        if (res.looked) return { text: res.text };
        if (!res.filingId) return { text: res.text, entry: refusedEntry(name, "simplesheet") };
        return {
          text: res.text,
          entry: {
            tool: name,
            outcome: "done",
            what: "simplesheet",
            ids: { filing: res.filingId },
            landed: true,
          },
        };
      }
      case "rename_file": {
        if (!ctx.renameFile) return { text: unknownToolLine(name) };
        const res = await ctx.renameFile(args);
        if (!res.renamed) return { text: res.text, entry: refusedEntry(name, "file") };
        return {
          text: res.text,
          entry: {
            tool: name,
            outcome: "done",
            what: res.renamed.title,
            kind: res.renamed.format,
            ids: { doc: res.renamed.documentId },
            landed: true,
          },
        };
      }
      default:
        // feat/workflows: a published workflow, called by its tool name. It runs (and spends) inside the call.
        if (ctx.workflows?.has(name))
          return {
            text: await ctx.workflows.call(name, args),
            entry: { tool: name, outcome: "done", what: name, ids: {}, landed: true },
          };
        return { text: unknownToolLine(name) };
    }
  } catch (e) {
    // H4: the turn was stopped before this call acted (the guard, here or at the shell's write): nothing happened.
    if (isTurnStopped(e)) {
      decided?.({ guard: "turnGuard", verdict: "refused", why: "the turn was stopped" });
      return {
        text: fill(stoppedTool(), { name }),
        entry: refusedEntry(name, "stopped", undefined, "stopped"),
      };
    }
    const msg = (e as Error).message || String(e);
    const failed = toolLines.failed(name);
    ctx.activity({ kind: "note", text: failed.text, line: failed.line });
    const words = { name, error: msg.slice(0, 300) };
    // A tool that acts may have acted before it threw: it is recorded as failed and maybe landed, and Moe is told not
    // to call it again. A search or a read that threw did nothing, so trying again is fine.
    if (!ACTING.has(name) && !ctx.workflows?.has(name)) return { text: fill(failedRetry(), words) };
    return {
      text: fill(name === "make_file" ? failedMakeFile() : failedCheckFirst(), words),
      entry: {
        tool: name,
        outcome: "failed",
        what: name,
        ids: {},
        landed: false,
        mayHaveLanded: true,
      },
    };
  }
}
