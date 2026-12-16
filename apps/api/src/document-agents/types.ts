/**
 * The Document Engine's sub-agent contract (DOC-ENGINE.md §3, LEAD-CONTRACT.md §1 "Sub-agent").
 *
 * One agent per format. It reads a snapshot of the report (never the chat), loads its skills, plans, and hands back
 * the file's bytes with a short summary; code builds the bytes and checks every figure against the snapshot. Agents
 * never see the database or storage: the job runner (lib/file-jobs.ts) gives them `AgentDeps` and saves what they
 * return.
 */
import type { FileFormat, OfferQuestion } from "@simplesurface/shared";
import type { chatJSON } from "../moe-next/llm.js";
import type { Tier } from "../moe-next/models.js";
import type { TierFallback } from "../lib/tier-fallback.js";
import type { ReportImage } from "../moe-next/writers/index.js";
import type { OutlineIn } from "./deck-material.js";
import type { LabTemplateRecord } from "../template-reader/lab-template.js";

/** One top-level part of the report ("2 · Suppliers"), with everything under it. */
export type ReportPart = {
  /** The part heading's stable id ("" on a heading no write has touched yet). */
  sid: string;
  /** "2 · Suppliers": the heading as the analyst reads it. */
  where: string;
  title: string;
  /** The part as markdown with block ids (`docToMarkdown(…, { ids: true })`), its heading first. */
  markdown: string;
  /** Words under the heading (headings excluded). */
  words: number;
  tables: number;
  /** False when the part still says "To come" (the filing engine's placeholder) or is empty. */
  hasMaterial: boolean;
  /** Figures as written in the part, each with its sentence and that sentence's citation numbers. */
  figures: { text: string; sentence: string; citations: number[] }[];
};

export type ReportSource = {
  n: number;
  title: string;
  url: string;
  /** The pages of it the chat cited (an uploaded PDF's "Page N"), for the DOCX Sources page (3.5.19). */
  pages?: number[];
  /** The file name, when `title` is a title read from inside the file (3.5.19). */
  file?: string;
};

/** A copy of the report taken when a job starts (saved through lib/file-store.ts); files are made from it. */
export type ReportSnapshot = {
  documentId: string;
  title: string;
  /** The aim line under the title ("For the board. Should we launch, and with whom."), when the report has one. */
  aim: string | null;
  /** The title heading and the aim paragraph, as markdown with block ids. */
  headMarkdown: string;
  parts: ReportPart[];
  /** The managed Sources section as markdown ("" when none). */
  sourcesMarkdown: string;
  sources: ReportSource[];
  takenAt: string;
};

/** A figure the sub-agent may place but never retype: it refers to it by `ref`. */
export type BriefingFigure = {
  /** "F1", "F2", … in report order. */
  ref: string;
  /** "2 · Suppliers" */
  where: string;
  /** As written: "€1.9B". */
  text: string;
  value: number | null;
  unit: string | null;
  /** The year it is for, when the sentence says. */
  period: string | null;
  sentence: string;
  citations: number[];
  /** True when the sentence carries a citation. */
  confirmed: boolean;
};

/** What a sub-agent gets (DOC-ENGINE.md §3, "What the sub-agent gets"): the report, never the thread. */
export type Briefing = {
  title: string;
  aim: string | null;
  /** The parts the file is made from (parts that still say "To come" are left out when the format asks). */
  parts: ReportPart[];
  /** Parts left out because they have no material yet ("4 · Renewal rates"). */
  leftOut: string[];
  figures: BriefingFigure[];
  sources: ReportSource[];
  /** The report as markdown with block ids: title, aim, the parts, Sources (a chart finds its table by id). */
  markdown: string;
  /** The same without block ids (what a model reads). */
  plainMarkdown: string;
  /** The briefing as one text block for a model call: title, aim, parts with block ids, figures as refs, Sources. */
  text: string;
  /** Words in the parts the file is made from (and the aim). */
  words: number;
  tables: number;
};

/** What the job runner hands an agent. */
export type AgentDeps = {
  /** Moves the progress line to `steps[index]`. */
  onStep: (index: number) => void;
  /** How far the current step has got ("Drawing charts · 2 of 5"); a new step starts without a count. */
  onProgress?: (p: { done: number; total: number; label?: string }) => void;
  /**
   * What a step with no count is doing now, in the card's words ("tightening the wording"), shown after the step's name;
   * null clears it. A new step starts without one.
   */
  onDoing?: (what: string | null) => void;
  /** Hears every paid call's provider cost as it lands (the spend trace and the 1.5× cap). */
  onSpend: (usd: number) => void;
  /**
   * Slides: true once the job has spent its cost limit. The maker then makes no more calls and hands over what it has
   * (the runner's soft stop; a Stop or a runaway still aborts the signal).
   */
  overBudget?: () => boolean;
  /**
   * Slides: the job's spend so far and its cost limit (the runner's), so a maker can keep what is left for the work still
   * to do (simpleslides skips a fix round for soft findings past a share of it).
   */
  budget?: () => { spentUsd: number; limitUsd: number };
  /** Aborted by Stop and by the cap; passed into every model call. */
  signal: AbortSignal;
  /**
   * A warning for the job's log (the runner adds the jobId); at `level` "info", a note that is no fault (simpleslides
   * deck.ts RedrawLog). Absent: not logged.
   */
  warn?: (fields: Record<string, unknown>, msg: string, level?: "info") => void;
  /** The model client (tests pass a scripted one). */
  model: { chatJSON: typeof chatJSON };
  /** Draws a finished file's pages as PNGs (the Document Server), when this server has one; else left out. */
  render?: (bytes: Buffer) => Promise<{ n: number; png: Buffer }[]>;
  /** Slides: the preview's laid-out pages, as soon as the plan is checked (before the file is built). */
  onPreview?: (pages: unknown[]) => void;
  /** simpleslides: the deck's pages so far, each time one is finished (never the .pptx preview above). */
  onPages?: (deck: unknown) => void;
  /**
   * simpleslides, setting:slides.early_open (deck latency PR 2): the deck as written, with its result, the moment its
   * slides are written and before the finishing step (the editor, the look and its fix rounds) starts. The runner saves
   * it as the job's document so it opens at once; the finished deck is laid over it later (simpleslides/polish.ts).
   * Absent, or the setting off: never called, and the deck is saved once, at the end, as before.
   */
  onWritten?: (result: AgentResult) => void;
  /**
   * Lab / slides: PlannedSlide[] right after planOutline (pre-fill), for job.detail.labPlanned and slides.planned.
   */
  onPlanned?: (p: { slides: unknown[] }) => void;
  /** Lab: verify rows (match / departure±reason / thin) once the plan is filled — never overrides layout. */
  onLabVerify?: (p: { rows: unknown[]; forced?: boolean }) => void;
  /** Slides: a workspace file's bytes (a change to slides starts from the file as it is now). */
  readDocument?: (documentId: string) => Promise<Buffer | null>;
  /**
   * Slides: a workspace file's earlier versions (file_versions), newest first, each read on demand: a deck saved in the
   * editor lost its plan, which the newest earlier version that carries it still has.
   */
  readVersions?: (documentId: string) => Promise<(() => Promise<Buffer | null>)[]>;
  /** Word: a picture in the report, by its address (lib/report-images.ts); absent, pictures get a line in place. */
  readImage?: (src: string) => Promise<ReportImage | null>;
  /** A $$ job's fallback to the $ models when the $$ service does not answer (lib/tier-fallback.ts). */
  fallback?: TierFallback;
  /** The tier the job runs on (the job row's, copied from the chat): it picks the maker's model (models.ts TIERS). */
  tier?: Tier;
};

/**
 * One change to a deck made earlier (decks S4): `change` slide N (the default), `add` a new slide after slide N (its
 * point in `headline`, Moe's line, when Moe wrote one), or `remove` slide N. Slide numbers are as the file shows them.
 */
export type DeckChange = {
  kind?: "change" | "add" | "remove" | "move";
  slide: number;
  /**
   * A move (3.5.12 reorder by asking): the slide's number once moved, as the deck will number it (2 is the first after
   * the cover). Code only: the slide keeps its words and figures.
   */
  to?: number;
  /** What to change or what the new slide shows, in the analyst's words; empty for a removal. */
  change: string;
  headline?: string;
  /**
   * A new slide, or a changed slide's new words: the answers and simpledoc parts it is made from, as an outline row's
   * `from` (C3b; a change since 4 Nov). A change that names none refills from the facts the deck was made from.
   */
  from?: OutlineIn["from"];
  /** On the card: what it draws on in the analyst's words, and why it waits (read by code at the offer). */
  fromLabel?: string;
  flag?: string;
  /** A change whose flag holds Start (nothing usable behind what it names; too few figures for its tiles). */
  waits?: boolean;
  /** On the card only: the slide it names as the newest saved file shows it (deck-edit.ts slidesSeen). Never stored. */
  seen?: string;
};

/** What the analyst said in the chat about the file, in their own words (make_file's `outline`, `reader`, `edit`). */
export type FileHints = {
  /** F1: a DOCX made from this simpledoc of the workspace (make_file `simpledoc`), when it is not the chat's own. */
  simpledoc?: string;
  /**
   * A new deck: the outline the analyst agreed, one row per slide after the cover, in order (make_file `outline`). The
   * count is the rows plus the cover, held to the most a set holds (setting:slides.max_slides).
   */
  outline?: OutlineIn[];
  /** Slides: the deck's one answer, the governing thought (Phase 1; carried to the offer, read by S6). */
  thesis?: string;
  /**
   * Slides (G2): the card's deck type as Moe gave it (a slides:deck id, make_file `deckType`); the card can change it.
   * On a card that replaced an open one it is the type that card showed (the analyst's pick, else Moe's first, else
   * the default), never the one Moe named on the new call (lib/file-jobs.ts carriedHints).
   */
  deckType?: string;
  /**
   * Slides: a deck type Moe named on a later call that is not the card's (20 Nov). The card shows it as a suggestion
   * the analyst can accept; it is never what the deck is made as until they do.
   */
  deckTypeSuggested?: string;
  /**
   * The analyst picked the deck type on a card this one replaces (carriedHints): it stays theirs, and Moe's other type is
   * not suggested again.
   */
  deckTypePicked?: true;
  /**
   * Slides (23 Nov): the one sentence Moe wrote on the researched card when it differs from the one the analyst signed
   * off. The card keeps theirs (`thesis`) and its note shows this as a suggestion (lib/card-kept.ts keepSignedOff).
   */
  thesisSuggested?: string;
  /** Slides: Moe's first outline, offered before any research for the analyst to sign off (S6; FileOffer.firstOutline). */
  firstOutline?: true;
  /**
   * Slides, a new deck: another deck, asked apart from the one on the chat's open deck card (make_file `another`, walk
   * 26 Nov). Its card follows no open card: it replaces none and takes nothing from one (lib/deck-line.ts).
   */
  another?: true;
  /** Who reads it. */
  reader?: string;
  /**
   * (28 Nov) The reader is the analyst's: changed on a card this one replaces, or on a card before it (carriedHints). It
   * stays through research and every later card; a reader Moe names on a later call does not replace it.
   */
  readerPicked?: true;
  /**
   * (28 Nov) The one sentence is the analyst's: changed on a card this one replaces, or on a card before it. It stays;
   * a different sentence Moe writes is shown beside it (`thesisSuggested`).
   */
  thesisPicked?: true;
  /** The count asked (rows plus the cover) when it was more than a set holds: the offer says so (copy:slides.LIMIT_NOTE). */
  slidesAsked?: number;
  /**
   * Slides, a new deck: the analyst asked for sections (make_file `sections`, CTO 5 Dec), so its section openers and
   * summary come at any length, not only from 20 slides (deck-split.ts LONG_DECK_FROM).
   */
  sectionsAsked?: true;
  /** Slides: the deck's title as Moe passed it (make_file `title`); the offer pre-fills its title field with it. */
  title?: string;
  /**
   * Slides: the look a deck is drawn in. Looks (S4): Moe's pick (make_file `look`, kept only when offered), which the
   * card shows unless the analyst picked one or the workspace has a default (then it is `lookSuggested`). On a card that
   * replaced an open one it is the look that card showed (lib/file-jobs.ts carriedHints); "Try again" copies the first
   * deck's (with `lookPicked`).
   */
  look?: string;
  /**
   * Looks (S4): a look Moe named that the card did not take: the analyst had picked one, the workspace has another
   * default, or the open card it replaces showed another. The card shows it as a suggestion the analyst can accept; the
   * deck is never drawn in it until they do.
   */
  lookSuggested?: string;
  /**
   * 3.5.5: Moe's reason for the look he named (make_file `lookWhy`, "for a LinkedIn audience"): the card shows it after
   * that look's name, where it is the card's look or its suggestion. Kept only with a look Moe named.
   */
  lookWhy?: string;
  /**
   * Looks (S4): the look was the analyst's on a card this one replaces (picked on it, or picked before it), or is the
   * look of the deck "Try again" makes again: it stays, and Moe's other look is not suggested.
   */
  lookPicked?: true;
  /**
   * Looks S7 (walk 26 Nov): `look` is the one the analyst asked for in the chat, their own template attached to the
   * message or named ("use my template"; simpleslides/template-in-chat.ts). It is the card's look over the workspace's
   * default and over the look an open card showed, never over one the analyst picked on a card.
   */
  lookAsked?: true;
  /** Word: the length the analyst asked for ("about 400 words"), read from their words; a model writes the brief. */
  words?: number;
  /** Word: the pages they asked for ("a 2-page brief"): `words` is that many pages' words, and the file must fit them. */
  pages?: number;
  /**
   * Slides of a file made earlier to change (decks S4): the file, each slide's change in the analyst's words (slide 1 is
   * the cover), and maybe a new title. An older offer or job stored one slide (`{fileId, slide, change}`): read it with
   * deck-edit.ts deckEditOf.
   */
  edit?: { fileId: string; changes: DeckChange[]; title?: string };
  /** The changes asked when more than one card holds: the change card says so (copy:slides.CHANGES_CUT). */
  changesAsked?: number;
  /**
   * Lab template-reader only: genre skill draft appended onto Classic reading-standard for this deck's Make.
   * Never from make_file's tool schema; not a Bench content-store key.
   */
  skillMarkdown?: string;
  /**
   * Lab template-reader only: OFF arm — do not inherit prior skillMarkdown in placeOffer when Research replaces the card.
   * Never from make_file's tool schema.
   */
  skillClear?: true;
  /**
   * Lab: one template record (layouts, message kinds, evidence asks, theme, house rules) carried
   * compile → seed → Research → Make. Never from make_file.
   */
  labTemplate?: LabTemplateRecord;
  /**
   * Lab third arm: force each row's labSkeleton/labBlocks after the planner (cost-of-forcing comparison).
   * Default path never forces — model infers, code verifies.
   */
  labForceLayout?: true;
  /**
   * Lab clone-make's no-template arm: the card carries no lab record and inherits none from the card it replaces (a
   * normal classic Make, the baseline). Never from make_file.
   */
  labClear?: true;
};

/** A file that could not be made, with the reason in plain words for the card ("The Word file couldn't be made."). */
export class AgentError extends Error {}

/** One step of the agent's work, for the job's trace (time and provider cost). */
export type SpendStep = { step: string; usd: number; ms: number; model?: string; note?: string };

export type AgentResult = {
  bytes: Buffer;
  fileName: string;
  mime: string;
  /** "12 slides", "6 parts, 1,100 words" */
  units: string;
  /** Things worth checking, in plain words ("2 slides are worth checking: 7 and 9."). */
  flags: string[];
  /** One line for the card and for Moe. */
  summary: string;
  trace: SpendStep[];
  /** What the file's checks found, written by code from the result (never by a model): count made against count
   *  asked and why, figures that trace to no source, what is still worth a look. Shown on the card. */
  resultLine?: string;
  /**
   * 28 Nov (live walk C5): what the made deck changed in a title the analyst signed off, in code's words (titleNote).
   * The card shows it under the file's name: `resultLine` is the bench's, and nothing else tells them.
   */
  titlesLine?: string;
  /** Not read for the charge any more (lib/file-jobs.ts chargeableUsd: every file is charged its spend, capped);
   *  kept until the slide maker drops it. */
  billedUsd?: number;
  /** The checks' record, kept on the job (slides: the plan's outcome). */
  outcome?: Record<string, unknown>;
  /**
   * simpleslides deck v2: the material the deck was made from, frozen (simpleslides/deck.ts SlideKit). The runner stores
   * it beside the new document (deck.ts kitPath), under the name the deck holds (`deck.kit.sha`).
   */
  kit?: { sha: string; bytes: Buffer };
  /**
   * fact-library (10 Dec): the deck's fact sheet (simpleslides/fact-sheet.ts), stored once by the runner under its
   * workspace by the sha of its own bytes, which the deck's kit names (fact-sheet.ts sheetPath). Frozen with the deck;
   * best effort: the deck never reads it, and nothing reads it across decks.
   */
  sheet?: { sha: string; bytes: Buffer };
  /**
   * simpleslides pictures (23 Nov): the pictures Moe drew for the deck, re-encoded, each stored by the job beside the
   * new document (simpleslides/pictures.ts picturePath) under the name the deck holds (`deck.pictures[id].sha`).
   */
  pictures?: { sha: string; mime: "image/jpeg" | "image/png"; bytes: Buffer }[];
  /**
   * Slides changed in place (decks S4): the file this replaces (the runner saves over it, keeping the earlier version)
   * and the card's line, by code from what was done.
   */
  /**
   * The documents row's format when it is not the job's own: a simpleslides deck is a "pptx" job (its card, cap and
   * running check are a deck's) whose file is a "simpleslides" document.
   */
  documentFormat?: "simpleslides";
  /** A workbook made as a simplesheet (phase 1): its document is marked one (the simplesheets table). */
  simplesheet?: true;
  replaces?: {
    documentId: string;
    line: string;
    rename?: string;
    /** Every change was declined (walk 5 Nov, Check B): nothing is saved over the file, and the job ends done. */
    unchanged?: true;
    /** Nothing landed because the change reached its cost or time limit: the card offers Try again. */
    retry?: true;
    /**
     * A simpleslides deck: the SHA-256 of the deck as the change read it. The save refuses when the deck stored now is
     * another (it moved while Moe worked), so nothing is written over a version the change never saw.
     */
    basedOn?: string;
  };
};

export type AgentQuote = {
  /** What the model calls should cost, in provider USD (0 when no model runs). */
  usd: number;
  /** "about 12 slides" */
  units: string;
};

export interface DocumentAgent {
  format: FileFormat;
  /** "slides", "Word file": how the chat names what it makes. */
  noun: string;
  /** The progress steps, in plain words; `AgentDeps.onStep` points at one. */
  steps: string[];
  /** Fewer words than this and the offer says the report is too short (1: only an empty report is refused). */
  minWords: number;
  /** True when parts that still say "To come" are left out of the file (slides); false keeps the whole report. */
  skipsEmptyParts: boolean;
  /** Not read any more: every file is charged its spend, capped at its hard budget (lib/file-jobs.ts
   *  chargeableUsd). Kept until the slide maker drops it. */
  chargesQuote?: boolean;
  /** `tier`: the tier the job runs on (the serious model costs more per slide, so its estimate and cap are larger). */
  quote(snapshot: ReportSnapshot, hints?: FileHints, tier?: Tier): AgentQuote;
  /** At most two, each with an answer picked (the analyst's own words when the chat gave them). */
  questions(snapshot: ReportSnapshot, hints?: FileHints): OfferQuestion[];
  /** `answers`: question id → the chosen option or the analyst's own words. */
  make(briefing: Briefing, answers: Record<string, string>, deps: AgentDeps): Promise<AgentResult>;
}
