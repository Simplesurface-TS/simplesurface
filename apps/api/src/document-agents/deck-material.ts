/**
 * The material reader for a deck (decks S2): what each row of the agreed outline draws on, read by code only, with no
 * model call and no page read.
 *
 * Slide material comes from wherever it is useful to the deck, with its sources kept (5 Nov). The written material a row
 * names, Moe's answers and the simpledoc's parts alike (whoever wrote them), passes one gate, whichever way it arrived:
 *
 *   figure check  the same as "Add to simpledoc" (filing/figure-check.ts checkFigures), against the figure ledgers of
 *                 the sources it cites and the calculations the chat's answers ran: a figure no cited source bears out
 *                 goes with its clause, sentence, cell or row. A source with no ledger is not checked (and says
 *                 nothing), as when filing.
 *   cited only    then only its cited content is kept (citedOnly): a sentence with no citation mark, Moe's narration
 *                 and offers or a paragraph typed with no source among them, is never slide material.
 *
 *   answers  each named answer, source id `A<n>`, n the answer's number in the chat; a part of an answer the same way,
 *            `P<k>`. Its `[n]` are the chat's sources, whose ledgers the check reads.
 *   parts    each named simpledoc part, source id `R<k>`. Its `[n]` are the simpledoc's Sources; each one's ledger is
 *            that of this chat's source at the same page (normUrl, the key the simpledoc's Sources merge uses), else
 *            none: a simpledoc filed from another chat keeps its cited figures unchecked. A figure the simpledoc marks
 *            as having no source goes first (unsourced.ts leaveOutUnsourced, for a simpledoc filed before 22 Oct). A
 *            part with words that the gate leaves empty is flagged with that reason, for the analyst and for Moe.
 *
 *   files    each file of the workspace a row names (`from.files`, by its name as the briefing lists it), source id
 *            `F<k>`: the text stored when Moe read it (routes/moe/harness-turn.ts: a paged file in full, else the passages
 *            he was shown), never read or extracted again. A primary source, it passes nothing: every figure on a slide
 *            is a ref into the file's own text (slide-maker/facts.ts readSource), and the slide's source line names the
 *            file (its publisher). A file Moe has not read is flagged; one he read in the turn still offering the card
 *            is stored when that turn ends, so the row waits on it as on the answer to come. A name no file of the
 *            workspace has is `unresolved`. An attached image is not a file here: its text is a model's write-up.
 *
 * The web pages are not read here: they reach a deck through what Moe wrote from them, cited.
 *
 * Citations stay true: an answer's `[n]` are its sources in the answers' own numbering; a part's `[n]` are moved past
 * them to the simpledoc's Sources, so one `citations` list names the real source behind every mark.
 *
 * It runs twice: at the offer, to mark the rows with nothing usable behind them (Make slides waits for those), and at
 * the job, to build. Pure: the caller reads the chat, its sources and the simpledoc (FileServices.deckSources).
 *
 * A reference that names nothing that exists (an answer past the chat's count, a part the simpledoc does not have, a row
 * with no title) is `unresolved`: at the offer no card is made, and Moe is given the valid lists to fix it with in the
 * same round (C3). An answer or part that exists but has nothing usable stays a flag on the card. At the job the
 * unresolved rows are flagged as before, so nothing there changes.
 *
 * Write, then offer, in one turn: the answer Moe is writing is named by its number-to-be (`answerToCome`, the next
 * number). It resolves at the offer with nothing to read yet; at Start it is read from the stored message like any other
 * answer, once lib/file-jobs.ts has checked that the number is the answer the card sits under (else `answerGone`).
 *
 * A change card's new slides are read the same way, one row each (addMaterial, C3b), and so is a changed slide that
 * names what its new words are made from (4 Nov: "update slide 2 with the figures from your answer"). Either may name a
 * part of any answer in the chat by its heading, as a row does (6 Nov, decks d3 t3: the add could name only a whole
 * answer, so the earlier answer's cited part never reached it).
 */
import { captureTitles, normUrl, type MessageKind } from "@simplesurface/shared";
import {
  CITE_MARKS,
  citeNumbersIn,
  sameValue,
  type Figure,
  type SourceFigures,
} from "@simplesurface/shared/figures";
import { calcRecords, checkFigures } from "../moe-next/filing/figure-check.js";
import { analystRates, workedOut } from "../moe-next/filing/derived.js";
import { figuresInUnits, ledgerFor, readingsOf } from "../moe-next/figures-ledger.js";
import { mapUnits, sourceable, tableCitations } from "../moe-next/update/guards.js";
import {
  answerNumbers,
  analystSaid,
  answersCalcs,
  buildMaterial,
  partsOf,
  researchAnswers,
  stateOfSource,
  textOf,
  type SessionSourceRow,
  type ThreadMessage,
} from "../moe-next/update/material.js";
import { defineTable, fill } from "../moe-content/store.js";
import { matchUploads } from "../file-maker/material.js";
import { documentUrl } from "../moe-next/evidence.js";
import { factsFromBriefing, partTitle, type FactsInput } from "../slide-maker/facts.js";
import { briefingOf } from "./briefing.js";
import type { DeckChange, ReportSnapshot } from "./types.js";
import { sourceWords } from "../moe-content/sources.js";
import { isJunkName, sourceName } from "../simpleslides/assemble.js";

/** One outline row as Moe sent it (make_file `outline`), before it is read. */
export type OutlineIn = {
  title: string;
  from: {
    answers?: number[];
    parts?: string[];
    /**
     * Parts of answers, each by the answer's number and the heading Moe wrote over the part (walk 5 Nov: a slide drew
     * on the whole answer, the lines around it included). Only the part's own text is the row's material; a heading
     * the answer does not have is a flag, never another part.
     */
    answerParts?: AnswerPartRef[];
    /** The analyst's files the row draws on, by file name as the briefing lists them (Phase 1, S3). */
    files?: string[];
  };
  /** The kind of point the row makes, as Moe gave it (Phase 1; read by S5, S6). */
  message?: MessageKind;
  /** 3.5.16: the deck's section the row sits in, as Moe named it (deck-split.ts). Absent: no sections. */
  section?: string;
  /**
   * 3.5.16: a page the long deck adds (simpleslides/long-deck.ts), never one of the analyst's rows: a section's opener
   * or the deck's summary. Absent: a content slide.
   */
  extra?: "opener" | "summary";
  /** The analyst retitled this row on the card (sprint B): the build names a change to its title. */
  signed?: true;
  /**
   * Lab: template default skeleton for the planner (default, not forced unless hints.labForceLayout).
   * Valid: panel | full | two | summary. Never from make_file.
   */
  labSkeleton?: "panel" | "full" | "two" | "summary";
  /**
   * Lab: template default block type(s) for the planner. Never from make_file.
   */
  labBlocks?: string[];
  /**
   * Lab: evidence ask appended into the planner's user context for this row. Never from make_file.
   */
  labNeeds?: string;
};

/** A part of an answer, as a row names it: the answer's number and the part's heading as Moe wrote it. */
export type AnswerPartRef = { answer: number; part: string };

/** The most characters of the heading a row or a change names a part of an answer by (as the card schema holds it). */
const PART_REF_CHARS = 200;

/**
 * The parts of answers an outline row or a change names, as Moe passed them (make_file `from.answerParts`): each its
 * answer's number and the part's heading, once each, in order. The one reader of the shape, for an outline row
 * (make-file.ts) and a change's `from` (deck-edit.ts deckEditOf) alike.
 */
export function answerPartRefs(raw: unknown): AnswerPartRef[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  return raw.flatMap((r) => {
    const o = (r && typeof r === "object" && !Array.isArray(r) ? r : {}) as Record<string, unknown>;
    const answer = Number(o.answer);
    const part =
      typeof o.part === "string" ? o.part.replace(/\s+/g, " ").trim().slice(0, PART_REF_CHARS) : "";
    const key = `${answer} ${part}`;
    if (!Number.isInteger(answer) || answer < 1 || !part || seen.has(key)) return [];
    seen.add(key);
    return [{ answer, part }];
  });
}

/**
 * The workspace's files an outline row or a change names (make_file `from.files`), as Moe passed them: each name once
 * (one case, one space), in order. The one reader of the shape, for an outline row (make-file.ts) and a change's `from`
 * (deck-edit.ts deckEditOf) alike.
 */
export function fileRefs(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  return raw.flatMap((r) => {
    const name =
      typeof r === "string" ? r.replace(/\s+/g, " ").trim().slice(0, PART_REF_CHARS) : "";
    if (!name || seen.has(name.toLowerCase())) return [];
    seen.add(name.toLowerCase());
    return [name];
  });
}

/** The file names rows (or changes) name, once each: the stored files their read loads whole (deckSourcesOn). */
export const filesNamed = (rows: readonly { from?: OutlineIn["from"] }[]): string[] =>
  fileRefs(rows.flatMap((r) => r.from?.files ?? []));

/** Whether a row (or a change's `from`) names answer `n`, whole or by a part. */
export const namesAnswer = (from: OutlineIn["from"] | undefined, n: number): boolean =>
  !!from?.answers?.includes(n) || !!from?.answerParts?.some((p) => p.answer === n);

/** What the reader is given: the chat's messages, its sources (with their ledgers) and the simpledoc, if any. */
export type DeckSources = {
  messages: ThreadMessage[];
  sessionSources: SessionSourceRow[];
  /** The simpledoc the outline's parts are named from; null when the chat has none. */
  report: ReportSnapshot | null;
  /**
   * At the offer, during a turn whose answer is not stored yet: the number that answer takes once it is (the next
   * answer number, as `[Answer n]` will show it). A row may name it: it resolves to "the answer this card is under",
   * with nothing to read yet and no flag. Set by lib/file-jobs.ts only for a turn still writing its answer.
   */
  answerToCome?: number;
  /**
   * At Start and at the job: the number a card named as the answer it sits under, when that answer never came (its
   * turn ended with no answer text). It names nothing, whatever answer took the number since (lib/file-jobs.ts).
   */
  answerGone?: number;
  /**
   * Whether the turn that offered the card is still running (routes/moe/files.ts deckSources: the run row says running
   * and no question came after the card). Only a card read while its turn runs may wait on the answer it names; a turn
   * that crashed or was stopped before storing its card never comes back to it.
   */
  turnRunning?: boolean;
  /**
   * The workspace's files a row may name (the briefing's FILES, simpledocs aside), newest first: a name none of them
   * has is a reference to fix; one Moe has not read is a flag. Absent: no file resolves.
   */
  files?: WorkspaceFile[];
  /**
   * At the offer: the workspace files the turn offering the card read (attached with the question, or read), by
   * document id. They are stored as the chat's sources when the turn ends, so a row naming one waits on it, as on the
   * answer to come.
   */
  filesThisTurn?: readonly string[];
};

/** A file of the workspace, as a row names it: its document and its name as the briefing lists it. */
export type WorkspaceFile = { documentId: string; name: string };

/** One row as read: its slide's title, the facts' source ids it draws on, and why it can't be made yet. */
export type DeckRow = {
  title: string;
  from: OutlineIn["from"];
  /** "From: the answer “How enterprises buy” · simpledoc part “Contract terms”" */
  fromLabel: string;
  /** The facts' sources this row draws on ("A2", "R1", "P1" a part of an answer), only those with usable material. */
  sources: string[];
  /** Set when nothing usable is behind the row, in the analyst's words. */
  flag: string | null;
  /** The row names a file the turn offering the card read: stored when the turn ends, read at Start. */
  fileThisTurn?: true;
  /**
   * The card only (walk 23 Nov, 3.5.3): the id of the one headed part of a whole answer the row maps to (`Q…`, in
   * DeckMaterial.focus), when it names a whole answer with a heading per part. The card's key figure and note are read
   * from it, so rows naming the same answer each show their own. What the slide draws on (`sources`) is unchanged.
   */
  focus?: string;
};

/**
 * A row's reference that names nothing that exists. `slide` is the row's slide number (the row's place plus the cover);
 * on a change card's new slide, `change` is the change's place in Moe's list (1 = the first) and `slide` the one it
 * follows.
 */
export type Unresolved = (
  | { of: "answer"; slide: number; n: number }
  | { of: "part"; slide: number; part: string }
  | { of: "file"; slide: number; file: string }
  | { of: "untitled"; slide: number }
) & { change?: number };

/** The chat's answers as Moe names them: the number, and the first heading (else the question it answers). */
export type AnswerName = { n: number; label: string };

/** What a reference can name: the chat's answers (the newest, with how many there are) and the simpledoc's parts. */
export type ReferenceLists = {
  answers: AnswerName[];
  answerCount: number;
  /** The simpledoc's part titles, in order, empty ones included; null when the chat has no simpledoc. */
  parts: string[] | null;
  /** The number of the answer being written this turn, when a row may name it (DeckSources.answerToCome). */
  toCome?: number;
  /** The workspace's file names a row may name (DeckSources.files), the newest first. */
  files?: string[];
};

/** No card was made: what did not resolve, and what Moe can name instead (make_file NO_OFFER bad_reference). */
export type ReferenceFix = { of: "reference"; problems: Unresolved[] } & ReferenceLists;

export type DeckMaterial = {
  /** The facts the deck is made from: Moe's answers (`A…`, parts `P…`), simpledoc parts (`R…`) and files (`F…`). */
  facts: FactsInput;
  rows: DeckRow[];
  /** The references that name nothing that exists, in row order (at the offer: no card). */
  unresolved: Unresolved[];
  /** The answer still being written that a row names (DeckSources.answerToCome), else null: the card records it. */
  toCome: number | null;
  /**
   * The card only: the headed parts of whole answers that rows map to (DeckRow.focus), `Q<k>`, each through the same
   * figure check and cited-only rule as a named part. Never in `facts`: no slide is made from them.
   */
  focus: FactsInput["sources"];
};

/** The most answers (the newest) and files the valid lists name, and an answer label's length. */
const LIST_ANSWERS = 30;
const LIST_FILES = 30;
const LABEL_CHARS = 50;

/** The answers and parts a row may name, for Moe to fix a reference with. Code only, no spend. */
export function referenceLists(src: DeckSources): ReferenceLists {
  const all = researchAnswers(src.messages);
  const answers = all
    .map((a, i): AnswerName => {
      const n = i + 1;
      const label = (headingOf(`A${n}`, textOf(a.m)) ?? a.question ?? "")
        .replace(/\s+/g, " ")
        .trim();
      return {
        n,
        label: label.length > LABEL_CHARS ? `${label.slice(0, LABEL_CHARS - 1)}…` : label,
      };
    })
    .slice(-LIST_ANSWERS);
  const toCome = answerToCome(src, all.length);
  return {
    answers,
    answerCount: all.length,
    parts: src.report ? src.report.parts.map((p) => p.title) : null,
    ...(src.files ? { files: src.files.slice(0, LIST_FILES).map((f) => f.name) } : {}),
    ...(toCome ? { toCome } : {}),
  };
}

/**
 * The number of the answer a card sits under: the message carrying the card (its `file_offer` segment), when that
 * message is a numbered answer (it has text). Null when the card sits on a message with no answer text, or nowhere.
 */
export function answerUnder(messages: readonly ThreadMessage[], offerId: string): number | null {
  const sorted = [...messages].sort((a, b) => a.sequenceNum - b.sequenceNum);
  const at = sorted.findIndex((m) =>
    (m.segments ?? []).some(
      (s) => s.type === "file_offer" && (s as { offerId?: unknown }).offerId === offerId
    )
  );
  return at < 0 ? null : (answerNumbers(sorted).get(at) ?? null);
}

/**
 * Whether a card is on a stored message yet. A turn stores its cards with its answer, when it ends: until then a card it
 * offered is on none, and the answer it names by its number-to-be is still being written (walk 5 Nov: a card read while
 * its turn ran was flagged as if that answer had never come).
 */
export function cardStored(messages: readonly ThreadMessage[], offerId: string): boolean {
  return messages.some((m) =>
    (m.segments ?? []).some(
      (s) => s.type === "file_offer" && (s as { offerId?: unknown }).offerId === offerId
    )
  );
}

/** The answer being written this turn, by its number-to-be: only ever the next number after the stored answers. */
const answerToCome = (src: DeckSources, count: number): number | null =>
  src.answerToCome !== undefined && src.answerToCome === count + 1 ? src.answerToCome : null;

/**
 * The card's words for an outline row (copy:slides.OUTLINE_FROM): what it draws on. `{{heading}}` is an answer's first
 * heading, `{{n}}` its number; `{{title}}` a simpledoc part's title; `{{part}}` the heading of a part of an answer. A
 * part of an answer is named by its heading (pass 2, item 7: "answer 2, part “…”" read as the software's words); the
 * answer's number stays, as Moe reads the same line and names answers by it.
 */
const OUTLINE_FROM = {
  lead: "From: {{items}}",
  answer: "the answer “{{heading}}”",
  answer_plain: "answer {{n}}",
  answer_this: "the answer this card is under",
  answer_part: "answer {{n}}’s “{{part}}”",
  answer_part_this: "this answer’s “{{part}}”",
  part: "simpledoc part “{{title}}”",
  file: "file “{{name}}”",
  joiner: " · ",
  nothing: "Nothing named yet",
};
export const outlineFrom = defineTable("copy:slides.OUTLINE_FROM", OUTLINE_FROM);

/**
 * The flag on a row with nothing usable behind it (copy:slides.OUTLINE_FLAG). `missing` names what was asked for and
 * is not there ("answer 4", "simpledoc part “90-day decisions”"). `unsourced`: a simpledoc part with words of which
 * none passed the gate (no sentence cites a source, or no cited source bears out its figures); `missing` names it.
 * `unread`: a file of the workspace with no text Moe stored from reading it; `missing` names it.
 */
const OUTLINE_FLAG = {
  empty: "Nothing to draw on yet: remove it, or ask Moe to write it.",
  missing: "Nothing to draw on yet for {{missing}}: remove it, or ask Moe to write it.",
  unsourced:
    "No sources behind {{missing}} yet, so none of it can reach a slide: remove it, or ask Moe to source it.",
  unread: "Moe hasn't read {{missing}} yet: remove it, or ask Moe to read it.",
};
const outlineFlag = defineTable("copy:slides.OUTLINE_FLAG", OUTLINE_FLAG);

/**
 * What Moe's view of a first outline (one awaiting sign-off, before any research) says on a row that names nothing: no
 * answer, part of an answer, simpledoc part or file. It is research still to do, said to Moe only
 * (routes/moe/artefact-read.ts cardFacts); null when the row names something. On a researched card the same row is a
 * slide in words (deckMaterial): it holds nothing, and Start makes it from its title and the deck's brief.
 */
export function nothingNamedFlag(from: OutlineIn["from"] | undefined): string | null {
  if (!from) return null;
  const named =
    !!from.answers?.length ||
    !!from.answerParts?.length ||
    !!from.parts?.length ||
    !!from.files?.length;
  return named ? null : outlineFlag().empty;
}

/**
 * The flag on a change card's row with nothing usable behind it (copy:slides.CHANGE_FLAG): a new slide, or a change
 * that names what it is made from. The change card has no Remove on its rows, so the way on is Moe. `missing` as on an
 * outline row. `tiles`: a changed slide drawn as figure tiles with fewer than two figures in reach (deck-edit.ts
 * tilesAhead), said before Start instead of failing after it. `unsourced` and `unread` as on an outline row.
 */
// chat-copy-1 (walk 8 Dec): the card says what Moe does next, never tells the analyst to do Moe's step.
const CHANGE_FLAG = {
  empty: "Nothing to draw on yet: Moe writes what this slide shows first.",
  missing: "Nothing to draw on yet for {{missing}}: Moe writes it first.",
  unsourced:
    "No sources behind {{missing}} yet, so none of it can reach a slide: Moe sources it first.",
  unread: "Moe hasn't read {{missing}} yet: Moe reads it first.",
  tiles: "Slide {{slide}} shows figures as tiles: say which figures to show.",
};
export const changeFlag = defineTable("copy:slides.CHANGE_FLAG", CHANGE_FLAG);

/**
 * A "What I could not find" heading (walk 23 Nov, 3.5.3: a row was planned from one): the part under it lists what the
 * research looked for and did not get, so it holds no cited fact and is never slide material. Read as written, with
 * any number or label before it ("4. What we couldn't find", "3 · What I could not find yet") and the plain "Not found".
 */
const NOT_FOUND_HEADING =
  /^(?:\d+(?:\.\d+)*\s*[.):·-]?\s*)?(?:what\s+(?:i|we|moe)\s+(?:could\s*not|couldn['’]?t|did\s*not|didn['’]?t|cannot|can['’]?t|was\s+unable\s+to|were\s+unable\s+to)\s+(?:yet\s+)?find|not\s+found)\b/i;

/** Whether a heading (an answer's, a part of an answer's or a simpledoc part's title) heads a "could not find" part. */
export const notFoundHeading = (heading: string | null | undefined): boolean =>
  NOT_FOUND_HEADING.test(plainHeading(heading ?? "") ?? "");

/**
 * A text without its "could not find" parts: each such heading and everything under it, up to the next heading of the
 * same level or higher (code fences kept whole). Every other line stays as written.
 */
export function withoutNotFound(markdown: string): string {
  const out: string[] = [];
  let fenced = false;
  let skipping: number | null = null;
  for (const line of markdown.split("\n")) {
    const fence = /^\s*(```|~~~)/.test(line);
    const h = !fenced && !fence ? /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line) : null;
    if (fence) fenced = !fenced;
    if (h) {
      const level = h[1]!.length;
      if (skipping !== null && level <= skipping) skipping = null;
      if (skipping === null && notFoundHeading(h[2]!)) {
        skipping = level;
        continue;
      }
    }
    if (skipping === null) out.push(line);
  }
  return out.join("\n");
}

/** A heading as plain words: "**The market** [3]" → "The market"; null when nothing is left. */
const plainHeading = (heading: string | null): string | null =>
  (heading ?? "")
    .replace(CITE_MARKS, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`]+/g, "")
    .replace(/\s+/g, " ")
    .trim() || null;

/** An answer's first heading as plain words: "## **The market** [3]" → "The market"; null when it has none. */
export function headingOf(answerId: string, markdown: string): string | null {
  return plainHeading(partsOf(answerId, markdown).find((p) => p.heading)?.heading ?? null);
}

/** Words too common to say which part of an answer a row is about. */
const COMMON = new Set(["the", "and", "for", "with", "from", "that", "this", "are", "was", "its"]);
const rowWords = (text: string) =>
  new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length > 2 && !COMMON.has(w))
  );

/**
 * The heading a row names an answer by (walk 5 Nov, step 1: every row named an answer with a heading per slide by its
 * first heading): the part of the answer whose words the row's title shares most, else the answer's first heading.
 */
function headingFor(
  parts: readonly { heading: string | null; markdown: string }[],
  title: string,
  first: string | null
): string | null {
  const best = partFor(parts, title);
  return (best && plainHeading(best.heading)) ?? first;
}

/**
 * The headed part of an answer a row maps to: the one whose words the row's title shares most (the first such on a tie),
 * else null when it shares none with any. A "could not find" part is never one (the caller's parts leave it out).
 */
function partFor<P extends { heading: string | null; markdown: string }>(
  parts: readonly P[],
  title: string
): P | null {
  const want = rowWords(title);
  let best: P | null = null;
  let score = 0;
  for (const p of parts) {
    if (!p.heading) continue;
    const has = rowWords(`${p.heading} ${p.markdown}`);
    const n = [...want].filter((w) => has.has(w)).length;
    if (n > score) {
      score = n;
      best = p;
    }
  }
  return best;
}

/** A part title as matched: no label (facts.ts partTitle), no quotes or marks, one case, one space. */
export const partKey = (s: string): string =>
  partTitle(s)
    .replace(/[“”"'‘’*_`]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** The first break between a label and the rest of a heading: " — ", " – ", " - " or ": ". */
const LABEL_BREAK = / [—–-] |: /;

/**
 * The one place an answer-part reference is resolved against the headings an answer holds (`keys`, each a partKey).
 * The heading keyed exactly as the reference wins. Failing that, the one heading whose words before its first dash
 * separator or colon key exactly to the reference ("Market size" for "1. Market size — India's corporate legal market
 * is large"): only when exactly one heading does; with none or several the reference is unmatched. Null: no part.
 */
export function resolvePartKey(ref: string, keys: Iterable<string>): string | null {
  const want = partKey(ref);
  if (!want) return null;
  const all = [...keys];
  if (all.includes(want)) return want;
  const labelled = [
    ...new Set(
      all.filter((k) => {
        const at = LABEL_BREAK.exec(k);
        return at !== null && k.slice(0, at.index).trim() === want;
      })
    ),
  ];
  return labelled.length === 1 ? labelled[0]! : null;
}

/** A part of an answer as matched: the answer's number and the heading as a part title is matched (partKey). */
const partRefKey = (ref: AnswerPartRef): string => `${ref.answer} | ${partKey(ref.part)}`;

/** A passage id mark as Moe writes it before it is stored ("[S3.1]", "[S1, C2]"): stored, it is a `[n]` CITE_MARKS takes. */
const PASSAGE_MARKS = /\[\s*[SFCI]\d+(?:\.\d+)?(?:\s*[,;–—-]\s*[SFCI]?\d+(?:\.\d+)?)*\s*\]/g;

/**
 * The parts a text Moe is still writing holds, each keyed as Start matches a named part once it is stored
 * (partRefKey's heading half), the first of each.
 */
function headedParts(markdown: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const p of partsOf("draft", markdown)) {
    const key = p.heading ? partKey(plainHeading(p.heading.replace(PASSAGE_MARKS, "")) ?? "") : "";
    if (key && !out.has(key)) out.set(key, p.markdown);
  }
  return out;
}

/**
 * The parts the turn's cards wait on, kept in its answer (6 Nov, add a slide on staging; decks d3 t3). Moe can write a
 * part in the same message as the make_file call that names it, and then, after the card, only lines about the work as
 * his last message: the answer is that last message alone (run.ts), so the part he wrote was never stored, Start found
 * no part under the heading, and Moe, who could see it "above", said the slide was built from it.
 *
 * `parts` are the headings the cards name from this answer (make_file's `awaits`), `beside` what Moe wrote this turn
 * beside his tool calls, in order. Each named part the answer has no heading for is taken from the latest text beside a
 * call that has it, matched as Start matches it, and put before the answer's own words, in the order named. A part the
 * answer already has, or that Moe wrote nowhere, is left as it is: the card is read as Start reads it when the turn ends.
 * Code only.
 */
export function keepAwaitedParts(
  answer: string,
  parts: readonly string[],
  beside: readonly string[]
): { answer: string; kept: string[] } {
  const has = headedParts(answer);
  const drafts = beside.map(headedParts).reverse();
  const kept: string[] = [];
  const texts: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    const key = partKey(part);
    if (!key || seen.has(key) || resolvePartKey(part, has.keys())) continue;
    seen.add(key);
    let text: string | undefined;
    for (const d of drafts) {
      const hit = resolvePartKey(part, d.keys());
      if (hit !== null) {
        text = d.get(hit);
        break;
      }
    }
    if (!text) continue;
    kept.push(part);
    texts.push(text);
  }
  return kept.length ? { answer: [...texts, answer].join("\n\n"), kept } : { answer, kept };
}

/**
 * At the offer: which parts of the answer still being written a card names are already written this turn under a
 * heading Start will find, read exactly as keepAwaitedParts and Start read them (headedParts, resolvePartKey: one
 * matcher, no other). `written` is what Moe has written beside his calls so far this turn, the call's own message
 * included. Walk 10 Nov (round 23865b54, offer d33ee65d): Moe wrote the part under a bold line, "**Growth drivers**
 * (for slide 6)", beside the make_file call naming the part "Growth drivers"; no heading held it, nothing said so, and
 * the card came back with Make slides held. `headings` are the heading lines written so far, as plain words, once each,
 * for Moe to name or rewrite. Advice only: a part not yet written may still come in his last message. Code only.
 */
export function awaitedWritten(
  parts: readonly string[],
  written: readonly string[]
): { found: string[]; missing: string[]; headings: string[] } {
  const keys = new Set<string>();
  const headings: string[] = [];
  for (const text of written)
    for (const p of partsOf("draft", text)) {
      const plain = p.heading ? plainHeading(p.heading.replace(PASSAGE_MARKS, "")) : null;
      if (!plain) continue;
      keys.add(partKey(plain));
      if (!headings.includes(plain)) headings.push(plain);
    }
  const found: string[] = [];
  const missing: string[] = [];
  for (const part of parts) (resolvePartKey(part, keys) !== null ? found : missing).push(part);
  return { found, missing, headings };
}

/**
 * An answer's cited content, the only part of it a slide may draw on (walk 5 Nov b, Check 1): a slide's words must
 * trace to a source, so Moe's lines around its findings ("The card is up…", "Sign it off and I'll research…") are never
 * slide material, wherever they sit. Kept, unit by unit as the figure check reads them (guards.ts mapUnits):
 *
 *   a sentence    that carries a citation mark, or states a figure one of Moe's calculations backs (figure-check.ts
 *                 accepts it with no mark), or a figure worked out from a cited one at a growth rate the analyst
 *                 wrote (`said`, filing/derived.ts);
 *   a table       whole, when the figure check finds citations behind it (its rows, the paragraph above it, a line of
 *                 citations right after it: guards.ts tableCitations); else none of it, its header included;
 *   a heading     as written (it is never material on its own: materialWords leaves it out).
 *
 * Every other sentence goes, whole. What is left may be empty: the row is then flagged, as for an answer that isn't
 * there, and Moe is asked to write it. Run after the figure check, so a figure an earlier answer cited (material.ts
 * carryOver) counts as cited here too. Code only.
 */
export function citedOnly(
  raw: string,
  calcs: readonly Figure[] = [],
  said: readonly string[] = []
): string {
  // A citation written after its sentence's full stop ("… the market. [1]") is that sentence's: it goes before the
  // stop (material.ts citeLine), so the sentence and its mark are one unit.
  const markdown = raw.replace(
    /([.!?]["”’)]*)[ \t]+(\[\d{1,3}(?:\s*,\s*\d{1,3})*\])(?!\()/g,
    " $2$1"
  );
  const cites = (unit: string) => citeNumbersIn(unit).length > 0;
  const tables = tableCitations(markdown, citeNumbersIn);
  const rates = analystRates(said);
  const lines = markdown.split("\n");
  // Figures on a line that cites a source: what a forecast, a share or a sum may be worked out from.
  let cited: Figure[] | null = null;
  const citedOf = () =>
    (cited ??= lines.filter((l) => cites(l)).flatMap((l) => figuresInUnits(l).filter(sourceable)));
  // A unit stays when a figure in it needs no page of its own (derived.ts workedOut, the one rule of every check).
  const worked = (unit: string) => {
    const inUnit = figuresInUnits(unit).filter(sourceable);
    return inUnit.some(
      (f) =>
        !!workedOut(f, {
          calc: calcs.find((c) => readingsOf(f).some((r) => sameValue(r, c))),
          context: unit,
          rates,
          bases: citedOf,
          beside: inUnit,
          backed: (o) => citedOf().some((b) => b.unit === o.unit && sameValue(o, b)),
        })
    );
  };
  let table = -1;
  const kept = mapUnits(markdown, (unit, kind, row) => {
    if (kind === "row") {
      if (row?.header) table++;
      return (tables[table] ?? []).length || cites(unit) ? undefined : "";
    }
    return cites(unit) || worked(unit) ? undefined : "";
  });
  // A table that went leaves its separator line behind; a run of blank lines is one.
  return kept
    .split("\n")
    .filter((l, i, all) => !(/^\s*\|?\s*:?-{2,}/.test(l) && !/^\s*\|/.test(all[i - 1] ?? "")))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Words of material in a text: headings and citation marks do not count. */
const materialWords = (md: string): number =>
  md
    .split("\n")
    .filter((l) => !/^\s{0,3}#{1,6}\s/.test(l))
    .join(" ")
    .replace(CITE_MARKS, " ")
    .match(/[\p{L}\p{N}]+/gu)?.length ?? 0;

/** The highest citation mark in a text (0 when it has none). */
export const maxCite = (md: string): number => Math.max(0, ...citeNumbersIn(md));

/** A text's citation marks moved up by `by`: a simpledoc part's [2] becomes [2 + the answers' source count]. */
export const shiftCites = (md: string, by: number): string =>
  by
    ? md.replace(
        CITE_MARKS,
        (_m, ns: string) =>
          `[${ns
            .split(",")
            .map((n) => Number(n.trim()) + by)
            .join(", ")}]`
      )
    : md;

/**
 * A simpledoc chart block as the part's markdown writes it (simpledoc serialize.ts: a ```chart fence holding its
 * attributes as JSON). It draws a table of the part, which is the material; the fence is not words, and the cited-only
 * rule leaves fenced lines as they are, so it goes before the gate (else a part whose sentences all went would still
 * have "words" and no flag).
 */
const CHART_FENCE = /^[ \t]*```chart[^\n]*\n[\s\S]*?^[ \t]*```[ \t]*$/gm;

/**
 * A simpledoc Source's figure ledger, by its number in the simpledoc's Sources: the ledger of this chat's source at the
 * same page (normUrl), as buildMaterial reads an answer's (its stored records, else rebuilt from the body Moe kept).
 * Null when the chat has no source at that page, or none with text: the figure check then leaves its figures as they
 * are. A page the chat holds twice is read as one.
 */
function reportLedgers(
  report: ReportSnapshot,
  rows: readonly SessionSourceRow[]
): (n: number) => SourceFigures | null {
  const byPage = new Map<string, SessionSourceRow[]>();
  for (const r of rows) {
    if (!r.url) continue;
    const key = normUrl(r.url);
    byPage.set(key, [...(byPage.get(key) ?? []), r]);
  }
  const read = new Map<number, SourceFigures | null>();
  return (n) => {
    if (read.has(n)) return read.get(n)!;
    const url = report.sources.find((s) => s.n === n)?.url;
    const ledgers = (url ? (byPage.get(normUrl(url)) ?? []) : []).flatMap((r) => {
      const ledger = ledgerFor(r, stateOfSource(r));
      return ledger ? [ledger] : [];
    });
    const ledger =
      ledgers.length > 1
        ? { ...ledgers[0]!, figures: ledgers.flatMap((l) => l.figures) }
        : (ledgers[0] ?? null);
    read.set(n, ledger);
    return ledger;
  };
}

/** A file name as a row names it, matched once per spelling. */
const fileKey = (name: string): string => name.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * The text stored when Moe read a workspace file: this chat's source at the file's `document://` address with a body,
 * the longest when the chat holds it twice. Null when Moe has not read it (or kept nothing of it).
 */
function storedFile(
  rows: readonly SessionSourceRow[],
  documentId: string
): SessionSourceRow | null {
  const at = normUrl(documentUrl(documentId));
  let best: SessionSourceRow | null = null;
  for (const r of rows)
    if (r.url && normUrl(r.url) === at && r.bodyText?.trim())
      if (!best || r.bodyText.length > best.bodyText!.length) best = r;
  return best;
}

/**
 * When a source says it was published, as a deck's Sources slide and foot may show it: "2025-03-12", or "2025" when only
 * the year is sure (a date at midnight on 1 January, which is how a page giving only its year comes back). Null when the
 * row has none, or the date is doubtful: before 1900, or on or after the day Moe fetched the page (a date that late is
 * most likely the crawl's, not the page's), or a row with no fetch day to check it against. Never a guess. Days in UTC.
 */
export function citationDate(
  row: Pick<SessionSourceRow, "publishedAt" | "fetchedAt"> | null | undefined
): string | null {
  const at = row?.publishedAt ? new Date(row.publishedAt) : null;
  const fetched = row?.fetchedAt ? new Date(row.fetchedAt) : null;
  if (!at || !fetched || Number.isNaN(at.getTime()) || Number.isNaN(fetched.getTime())) return null;
  const day = at.toISOString().slice(0, 10);
  if (at.getUTCFullYear() <= 1900 || day >= fetched.toISOString().slice(0, 10)) return null;
  return at.toISOString().endsWith("-01-01T00:00:00.000Z") ? day.slice(0, 4) : day;
}

/** A year at the end of a name, in brackets, as a file's name carries it ("… (EHPA 2025)"): assemble.ts withFull's. */
const NAME_YEAR = /\((?:[^()]*\s)?((?:19|20)\d{2})\)\s*$/;
/** The first `#` or `##` heading of a stored text. */
const FIRST_HEADING = /^#{1,2}[ \t]+(.+?)[ \t#]*$/m;
/** How much of a stored text its title heading is looked for in. */
const HEADING_CHARS = 600;
/**
 * A heading that is no document's title: a contents page ("Contents", "Table of Contents"), a marking ("Confidential …",
 * "Draft …"), or one that leads with a date ("12 March 2025 board update", "2025-03-12 notes", "March 2025: …").
 */
const NOT_A_TITLE = new RegExp(
  [
    String.raw`^(?:table\s+of\s+)?contents\b`,
    String.raw`^(?:confidential|draft)\b`,
    String.raw`^\d{1,2}(?:st|nd|rd|th)?[\s./-]+(?:\d{1,2}\b|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b)`,
    String.raw`^\d{4}[-./]\d{1,2}\b`,
    String.raw`^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,4}\b`,
  ].join("|"),
  "i"
);

/**
 * A workspace file as its deck names it: the title its stored text opens with (its first `#` or `##` heading in the
 * first 600 characters, of 3 to 20 words, that names a document: isJunkName), else its name as before. A year its name
 * carried ("… (EHPA 2025)") is kept after a heading that has none. A PDF's stored text is its pages ("Page 1: …"), with
 * no headings, so a PDF keeps its name. Display only: the file's id, figures and primary flag are untouched.
 */
export function fileTitle(name: string, stored: string | null | undefined): string {
  const head = FIRST_HEADING.exec((stored ?? "").slice(0, HEADING_CHARS))?.[1]
    ?.replace(/[*_`]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const words = head ? head.split(" ").length : 0;
  if (!head || words < 3 || words > 20 || isJunkName(head) || NOT_A_TITLE.test(head)) return name;
  const year = NAME_YEAR.exec(sourceName(name, null, false, true))?.[1];
  return year && !/\b(?:19|20)\d{2}\b/.test(head) ? `${head} (${year})` : head;
}

/** The outline's rows, read: which answers, simpledoc parts and files each draws on, and the facts the deck is made from. */
export function deckMaterial(
  src: DeckSources,
  outline: OutlineIn[],
  title: string,
  /** Whose flag words a row with nothing behind it carries: an outline card's (it has Remove) or a change card's. */
  card: "outline" | "change" = "outline"
): DeckMaterial {
  const all = researchAnswers(src.messages);
  // An answer the card was to sit under that never came names nothing, whatever answer took its number since.
  const inChat = (n: number) =>
    Number.isInteger(n) && n >= 1 && n <= all.length && n !== src.answerGone;
  // The answer this turn is writing, named by its number-to-be: it resolves, and has nothing to read yet.
  const toCome = answerToCome(src, all.length);
  let namedToCome = false;
  const named = [
    ...new Set(
      outline
        .flatMap((r) => [
          ...(r.from.answers ?? []),
          ...(r.from.answerParts ?? []).map((p) => p.answer),
        ])
        .filter((n) => Number.isInteger(n))
    ),
  ]
    .filter(inChat)
    .sort((a, b) => a - b);
  // The calculations the chat's answers ran: a figure that is one of them is backed, in an answer or a simpledoc part.
  // Read once, and only when an answer or a part is to be checked.
  let worked: Figure[] | null = null;
  const chatCalcs = (): Figure[] => {
    if (!worked) {
      const c = answersCalcs(all);
      worked = [...c.calcRecords, ...calcRecords(c.calcText)];
    }
    return worked;
  };

  // The named answers, with their sources in one numbering, each through the filing's figure check.
  const answerText = new Map<number, string>();
  const answerHeading = new Map<number, string | null>();
  const answerParts = new Map<number, { heading: string | null; markdown: string }[]>();
  // The parts of answers the rows name, by answer and heading (partRefKey): each part's own text, through the same check.
  const namedParts = outline.flatMap((r) => r.from.answerParts ?? []);
  const wantedParts = new Set(namedParts.map(partRefKey));
  const partText = new Map<string, { heading: string; text: string }>();
  // The card only: the headed part of a whole answer each row maps to (by row index), and each such part's own text.
  const focusOf = new Map<number, string>();
  const focusText = new Map<string, { heading: string; text: string }>();
  let citations: NonNullable<FactsInput["citations"]> = [];
  const rowOf = new Map(src.sessionSources.map((r) => [r.sourceId, r]));
  if (named.length) {
    const seqOf = new Map(named.map((n) => [all[n - 1]!.m.sequenceNum, n]));
    const m = buildMaterial({
      messages: src.messages,
      sources: src.sessionSources,
      documentId: null,
      onlySeqs: new Set(seqOf.keys()),
    });
    const calcs = chatCalcs();
    const said = m.said ?? [];
    for (const a of m.answers) {
      const n = seqOf.get(a.seq);
      if (n === undefined) continue;
      // A "could not find" part holds no cited fact: it is never material, and no row maps to it (3.5.3).
      const written = withoutNotFound(a.markdown);
      // Only its cited content is material, once the figure check has run (citedOnly).
      const checked = checkFigures(written, (k) => m.sourceFigures?.[k] ?? null, calcs, {
        said,
      });
      answerText.set(n, citedOnly(checked.markdown, calcs, said));
      answerHeading.set(n, headingOf(`A${n}`, written));
      const parts = partsOf(`A${n}`, written).filter((p) => p.heading);
      if (parts.length > 1) {
        answerParts.set(n, parts);
        // The card only: each row naming this whole answer maps to its own headed part, read through the same check.
        outline.forEach((r, i) => {
          if (!(r.from.answers ?? []).includes(n) || focusOf.has(i)) return;
          const p = partFor(parts, r.title);
          if (!p) return;
          const key = `${n}:${parts.indexOf(p)}`;
          if (!focusText.has(key)) {
            const own = checkFigures(p.markdown, (k) => m.sourceFigures?.[k] ?? null, calcs, {
              said,
            });
            focusText.set(key, {
              heading: plainHeading(p.heading) ?? "",
              text: citedOnly(own.markdown, calcs, said),
            });
          }
          focusOf.set(i, key);
        });
      }
      // A part named by its heading (or by the label before its dash: resolvePartKey): only its own text, the first
      // part with that heading.
      const headKeys = parts.map((p) => partKey(plainHeading(p.heading) ?? ""));
      for (const ref of namedParts) {
        const key = partRefKey(ref);
        if (ref.answer !== n || partText.has(key)) continue;
        const hit = resolvePartKey(ref.part, headKeys);
        const p = hit === null ? undefined : parts[headKeys.indexOf(hit)];
        if (!p) continue;
        const own = checkFigures(p.markdown, (k) => m.sourceFigures?.[k] ?? null, calcs, { said });
        partText.set(key, {
          heading: plainHeading(p.heading) ?? "",
          text: citedOnly(own.markdown, calcs, said),
        });
      }
    }
    // Each source's session row (by the id the material numbered it from): its published date, and a workspace file's
    // title heading in place of its file name (fileTitle).
    citations = m.sources.map((s) => {
      const row = rowOf.get(m.sourceIds?.[s.localN] ?? "");
      const date = citationDate(row);
      const title = /^document:\/\//i.test(s.url ?? "")
        ? fileTitle(s.title, row?.bodyText)
        : s.title;
      return { n: s.localN, title, url: s.url, ...(date ? { date } : {}) };
    });
  }

  // The simpledoc's parts the outline names, in the simpledoc's order, each through the same figure check and cited-only
  // rule as an answer, with their sources moved past the answers'.
  const report = src.report;
  const wanted = new Set(outline.flatMap((r) => r.from.parts ?? []).map(partKey));
  const byKey = new Map<string, string>();
  // The parts with words of which nothing passed the gate, by the same keys: flagged with that reason.
  const unsourced = new Set<string>();
  let partSources: FactsInput["sources"] = [];
  let checkNotes = 0;
  if (report && wanted.size) {
    const briefing = briefingOf(report, { skipEmptyParts: true });
    const listed = briefing.parts.filter(
      (p) => wanted.has(partKey(p.title)) || wanted.has(partKey(p.where))
    );
    // A "could not find" part holds no cited fact: never a slide's source (3.5.3). A row naming it is flagged as one
    // with nothing sourced behind it.
    for (const p of listed)
      if (notFoundHeading(p.title))
        for (const k of [partKey(p.title), partKey(p.where)]) unsourced.add(k);
    const parts = listed.filter((p) => !notFoundHeading(p.title));
    const asFacts = factsFromBriefing({ ...briefing, parts });
    const ledgerOf = reportLedgers(report, src.sessionSources);
    const calcs = chatCalcs();
    const said = analystSaid(src.messages);
    const offset = citations.length ? Math.max(...citations.map((c) => c.n)) : 0;
    const gated = asFacts.sources.map((s) => {
      // In the simpledoc's own numbering, which its ledgers are looked up by; then moved past the answers'.
      const own = withoutNotFound(s.text.replace(CHART_FENCE, ""));
      const checked = checkFigures(own, ledgerOf, calcs, { said });
      const text = shiftCites(citedOnly(checked.markdown, calcs, said), offset);
      return { source: { ...s, text }, written: materialWords(own) > 0 };
    });
    partSources = gated.map((g) => g.source).filter((s) => materialWords(s.text) > 0);
    checkNotes = asFacts.checkNotes ?? 0;
    // A Source's date from the session row at its address (the first such row with one): none found, no date.
    const dateAt = new Map<string, string>();
    for (const r of src.sessionSources) {
      const date = r.url ? citationDate(r) : null;
      if (date && !dateAt.has(normUrl(r.url))) dateAt.set(normUrl(r.url), date);
    }
    citations = [
      ...citations,
      ...(asFacts.citations ?? []).map((c) => {
        const date = c.url ? dateAt.get(normUrl(c.url)) : undefined;
        return { ...c, n: c.n + offset, ...(date ? { date } : {}) };
      }),
    ];
    parts.forEach((p, i) => {
      const id = `R${i + 1}`;
      const keys = [partKey(p.title), partKey(p.where)];
      if (partSources.some((s) => s.id === id)) for (const k of keys) byKey.set(k, id);
      else if (gated[i]?.written) for (const k of keys) unsourced.add(k);
    });
  }

  // The workspace's files the outline names, `F<k>` in the order first named: each the text stored when Moe read it, a
  // primary source that passes no gate (its figures are refs into its own text) and names itself on the slide.
  // A file named twice, by different spellings, is one source.
  const fileOf = new Map<string, WorkspaceFile | null>();
  const fileIdOf = new Map<string, string>();
  const fileSources: FactsInput["sources"] = [];
  const thisTurn = new Set(src.filesThisTurn ?? []);
  for (const name of outline.flatMap((r) => r.from.files ?? [])) {
    const key = fileKey(name);
    if (fileOf.has(key)) continue;
    const file = matchUploads(src.files ?? [], [name]).found[0] ?? null;
    fileOf.set(key, file);
    if (!file || fileIdOf.has(file.documentId)) continue;
    const stored = storedFile(src.sessionSources, file.documentId);
    if (!stored) continue;
    const id = `F${fileSources.length + 1}`;
    fileIdOf.set(file.documentId, id);
    const named = fileTitle(file.name, stored.bodyText);
    fileSources.push({
      id,
      title: named,
      text: stored.bodyText!,
      publisher: named,
      primary: true,
      ...(stored.figures ? { figures: stored.figures } : {}),
    });
  }
  const from = outlineFrom();
  const flags = card === "change" ? changeFlag() : outlineFlag();
  const answerSources: FactsInput["sources"] = [];
  for (const n of named) {
    const text = answerText.get(n) ?? "";
    if (materialWords(text) === 0) continue;
    answerSources.push({
      id: `A${n}`,
      title: answerHeading.get(n) ?? fill(from.answer_plain, { n: String(n) }),
      text,
      // A figure with no citation mark has no source to name: no source line, never the deck's title or "answer 2".
      publisher: "",
    });
  }
  // The parts of answers, `P<k>` in the order the rows first name them, each only when it has words to draw on.
  const answerPartSources: FactsInput["sources"] = [];
  const partIdOf = new Map<string, string>();
  for (const key of wantedParts) {
    const p = partText.get(key);
    if (!p || materialWords(p.text) === 0) continue;
    const id = `P${answerPartSources.length + 1}`;
    partIdOf.set(key, id);
    answerPartSources.push({ id, title: p.heading, text: p.text, publisher: "" });
  }
  const usable = new Set(
    [...answerSources, ...answerPartSources, ...partSources, ...fileSources].map((s) => s.id)
  );
  // The card only: the headed parts of whole answers that rows map to, `Q<k>` in the order first mapped. A part whose
  // cited text is empty is still the row's own: its row shows no key figure, never one from elsewhere in the answer.
  const focusSources: FactsInput["sources"] = [];
  const focusIds = new Map<string, string>();
  const focusId = (key: string): string | null => {
    const p = focusText.get(key);
    if (!p) return null;
    let id = focusIds.get(key);
    if (!id) {
      id = `Q${focusSources.length + 1}`;
      focusIds.set(key, id);
      focusSources.push({
        id,
        title: fill(from.answer_part, { n: key.split(":")[0]!, part: p.heading }),
        text: p.text,
        publisher: "",
      });
    }
    return id;
  };

  // A part exists when the simpledoc has it, written or not (an empty part is a flag, never an unknown name).
  const known = new Set((report?.parts ?? []).flatMap((p) => [partKey(p.title), partKey(p.where)]));
  const unresolved: Unresolved[] = [];
  const rows: DeckRow[] = outline.map((r, i) => {
    const slide = i + 2;
    if (!r.title.trim()) unresolved.push({ of: "untitled", slide });
    const items: string[] = [];
    const missing: string[] = [];
    // The simpledoc parts it names that are written with nothing sourced in them (the gate left them empty).
    const gone: string[] = [];
    // The files it names that Moe has not read (no text stored from reading them).
    const unread: string[] = [];
    let fileWaits = false;
    const sources: string[] = [];
    let waits = false;
    for (const n of r.from.answers ?? []) {
      if (n === toCome) {
        items.push(from.answer_this);
        namedToCome = true;
        waits = true;
        continue;
      }
      // An answer with a heading per part is named by the part this row is about (each row its own).
      const parts = answerParts.get(n);
      const heading = parts
        ? headingFor(parts, r.title, answerHeading.get(n) ?? null)
        : answerHeading.get(n);
      const said =
        n === src.answerGone
          ? from.answer_this
          : heading
            ? fill(from.answer, { heading, n: String(n) })
            : fill(from.answer_plain, { n: String(n) });
      items.push(said);
      if (!inChat(n)) unresolved.push({ of: "answer", slide, n });
      if (usable.has(`A${n}`)) sources.push(`A${n}`);
      else missing.push(said);
    }
    for (const ref of r.from.answerParts ?? []) {
      const n = ref.answer;
      const part = ref.part.trim();
      if (n === toCome) {
        // Its part is read once the answer is stored (the card read again, Start): a heading it lacks is flagged there.
        items.push(fill(from.answer_part_this, { part }));
        namedToCome = true;
        waits = true;
        continue;
      }
      const said =
        n === src.answerGone
          ? fill(from.answer_part_this, { part })
          : fill(from.answer_part, { n: String(n), part });
      items.push(said);
      if (!inChat(n)) unresolved.push({ of: "answer", slide, n });
      const id = partIdOf.get(partRefKey(ref));
      if (id) sources.push(id);
      // A "could not find" part has nothing sourced in it (3.5.3): said so, as a part the gate left empty.
      else if (notFoundHeading(part)) gone.push(said);
      else missing.push(said);
    }
    for (const t of r.from.parts ?? []) {
      const said = fill(from.part, { title: t.trim() });
      items.push(said);
      if (!known.has(partKey(t))) unresolved.push({ of: "part", slide, part: t.trim() });
      const id = byKey.get(partKey(t));
      if (id) sources.push(id);
      else if (unsourced.has(partKey(t))) gone.push(said);
      else missing.push(said);
    }
    for (const name of r.from.files ?? []) {
      const file = fileOf.get(fileKey(name));
      const said = fill(from.file, { name: (file?.name ?? name).trim() });
      items.push(said);
      if (!file) {
        unresolved.push({ of: "file", slide, file: name.trim() });
        continue;
      }
      const id = fileIdOf.get(file.documentId);
      if (id) sources.push(id);
      // Read in the turn still offering the card: stored when it ends, read at Start.
      else if (thisTurn.has(file.documentId)) waits = fileWaits = true;
      else unread.push(said);
    }
    // What is not there, then what is there with nothing sourced in it, then the files not read: each said, in one flag.
    const why = [
      missing.length ? fill(flags.missing, { missing: missing.join(from.joiner) }) : "",
      gone.length ? fill(flags.unsourced, { missing: gone.join(from.joiner) }) : "",
      unread.length ? fill(flags.unread, { missing: unread.join(from.joiner) }) : "",
    ]
      .filter(Boolean)
      .join(" ");
    // A row of an outline that names nothing is a slide in words ("What we'd do next", a close): it is written from its
    // title, its message and the deck's brief, with no figures (simpleslides/words.ts row_none; the page's guard still
    // refuses any figure that is not a ref into the row's own sources, and it has none). Only what a row names and
    // can't be read holds it. A change card's new slide keeps its flag: it is made by the change path, not the outline's.
    const wordsOnly = card === "outline" && !items.length && !r.from.files?.length;
    const flag = why || (sources.length || waits || wordsOnly ? null : flags.empty);
    const own = [...new Set(sources)];
    // The card only: a row whose one source is a whole answer is shown by the part of it the row maps to (3.5.3).
    const focusKey = focusOf.get(i);
    const focus =
      focusKey && own.length === 1 && own[0] === `A${focusKey.split(":")[0]}`
        ? focusId(focusKey)
        : null;
    return {
      title: r.title,
      from: r.from,
      fromLabel: items.length ? fill(from.lead, { items: items.join(from.joiner) }) : from.nothing,
      sources: own,
      flag,
      ...(fileWaits ? { fileThisTurn: true as const } : {}),
      ...(focus ? { focus } : {}),
    };
  });

  // Only what a row draws on is material: an answer or part the outline names on a row that is not kept is not read.
  const drawn = new Set(rows.flatMap((r) => r.sources));
  return {
    facts: {
      title,
      sources: [...answerSources, ...answerPartSources, ...partSources, ...fileSources].filter(
        (s) => drawn.has(s.id)
      ),
      // Each citation's title without its capture noise (a date stamp or list number before it; an acronym alone gets
      // its publisher and page title): the rules the stored labels are captured with (shared source-label.ts), read
      // here because the deck names its sources from the answers' citations, not from the stored rows.
      ...(citations.length ? { citations: captureTitles(citations, sourceWords()) } : {}),
      ...(checkNotes ? { checkNotes } : {}),
      // A new deck's kit reads a bare cell in the scale its row's bracket states ("Hotel overnight stays (m)"); a change
      // joined onto an old kit keeps that kit's reader (deck-edit.ts withAddedFacts spreads the base's input).
      figureReader: 2 as const,
      // fact-library (10 Dec): a points difference cites its operands' marks (slide-maker/facts.ts carryCites).
      workedCites: true as const,
    },
    rows,
    unresolved,
    toCome: namedToCome ? toCome : null,
    focus: focusSources,
  };
}

/**
 * The change card's rows that read material (C3b; a change since 4 Nov), as outline rows: by the change's place in the
 * edit, what each draws on.
 */
export type AddMaterial = {
  /**
   * Each row that reads material, by its index in the edit's changes: its From label, its flag, and the facts' source
   * ids it draws on.
   */
  rows: Map<number, DeckRow>;
  /** The facts those rows are made from (answers `A…`, simpledoc parts `R…`, files `F…`), in their own numbering. */
  facts: FactsInput;
  /** The references that name nothing that exists, by change (at the offer: no card). */
  unresolved: Unresolved[];
  /** The answer still being written that a row names, else null (DeckMaterial.toCome). */
  toCome: number | null;
  /**
   * The source text each row draws on, in characters, by its index in the changes (what its price is read from:
   * pptx.ts editQuote). A row that names the answer still being written, whole or by a part, or a file the turn read,
   * has none here: its material is not known.
   */
  chars: Map<number, number>;
};

/**
 * Whether a change reads material: every new slide (one that names nothing is flagged), and a change to a slide that
 * names what its new words are made from. A change that names nothing refills from the facts the deck was made from,
 * as it always did: no row, no label, no flag.
 */
export const readsMaterial = (c: DeckChange): boolean =>
  c.kind === "add" ||
  ((c.kind ?? "change") === "change" &&
    !!(
      c.from?.answers?.length ||
      c.from?.parts?.length ||
      c.from?.answerParts?.length ||
      c.from?.files?.length
    ));

/**
 * The rows of a change to a deck that read material, read exactly as outline rows are (deckMaterial): each new slide,
 * and each change that names what it is made from, is one row; its title the new slide's headline (else the analyst's
 * words) and its `from` what it names. An add that names nothing is a row that names nothing: flagged, never filled
 * from the whole chat or the deck. Pure, code only.
 */
export function addMaterial(
  src: DeckSources,
  changes: readonly DeckChange[],
  title: string
): AddMaterial {
  const at: number[] = [];
  const rows: OutlineIn[] = [];
  changes.forEach((c, i) => {
    if (!readsMaterial(c)) return;
    at.push(i);
    rows.push({ title: (c.headline || c.change).trim(), from: c.from ?? {} });
  });
  const read = deckMaterial(src, rows, title, "change");
  const textOf = new Map(read.facts.sources.map((s) => [s.id, s.text.length]));
  const chars = new Map<number, number>();
  read.rows.forEach((r, k) => {
    // A file the turn read is stored when it ends: its length is not known here either.
    if ((read.toCome !== null && namesAnswer(r.from, read.toCome)) || r.fileThisTurn) return;
    chars.set(
      at[k]!,
      r.sources.reduce((n, id) => n + (textOf.get(id) ?? 0), 0)
    );
  });
  return {
    rows: new Map(read.rows.map((r, k) => [at[k]!, r])),
    facts: read.facts,
    unresolved: read.unresolved.map((u) => {
      const i = at[u.slide - 2]!;
      return { ...u, slide: changes[i]!.slide, change: i + 1 };
    }),
    toCome: read.toCome,
    chars,
  };
}
