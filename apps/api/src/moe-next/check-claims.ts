/**
 * Code's reading of an item said done or missing against what a turn did, matched on the kind of thing it names (a
 * file by its format; a table, paragraph or part by the shapes a filing holds; a part number by the part the filing went
 * into; the canvas or a picture by what the ledger shows done there; the report itself by any report there is). A
 * refused or failed action is never a fact that shows anything done.
 *
 * It served the chat voice's after-answer check until 12 Nov, when that check and its correction round went (69% of
 * their corrections on staging were the check wrong). The Bench's claim-mismatch grader (evals/bench/claim-mismatch.ts)
 * still reads Moe's own "I placed / I filed" lines against the ledger with it.
 */

import { defineRegexRule } from "../moe-content/rules.js";
import type { FilingShape } from "@simplesurface/shared";

/** What a filing holds, as the claim test names shapes: its block kinds, "text" for prose, "parts" for headings. */
export type FactShape = FilingShape | "text" | "parts";

/** One fact that can show an item done, typed, with its line. */
export type DoneFact =
  /** A filing or a simpledoc edit that put something in: the shapes it holds and the parts it went into. */
  | { of: "filing"; line: string; shapes: ReadonlySet<FactShape>; parts: readonly string[] }
  /** A simpledoc started this turn. */
  | { of: "report_made"; line: string }
  /** The simpledoc there is (started this turn or before). */
  | { of: "report"; line: string }
  /** A new file's card offered this turn or still open in the chat, by format (null: one the line cannot name). */
  | { of: "file"; line: string; format: string | null }
  /** A change card for a deck made here: it answers an ask to change the deck, never an ask for a new deck. */
  | { of: "deck_change"; line: string }
  /** An edit edit_file sent this turn, by the files it names. */
  | { of: "file_edit"; line: string; files: readonly string[] }
  /** Blocks placed or changed on the canvas this turn, by kind (a picture drawn onto it is "image"). */
  | { of: "canvas"; line: string; kinds: readonly string[] }
  /** Pictures drawn this turn: whether one went onto the canvas. */
  | { of: "image"; line: string; onCanvas: boolean };

/** A turn's facts: each with its line (`lines` for a reader that shows them), typed in `done`. */
export type TurnFacts = { lines: string[]; done: DoneFact[] };

/** Lowercase words and numbers only, single-spaced: "Add a *table*,  please" → "add a table please". */
export function plainText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Files by what the analyst calls them (rule:check-claims.*_NAMES, tested on plainText's lowercase words), and the
 * format a file fact has for each (DoneFact, typed).
 */
const XLSX_NAMES = defineRegexRule(
  "rule:check-claims.XLSX_NAMES",
  /\b(spreadsheet|excel|workbook|xlsx|model)\b/
);
const SLIDES_NAMES = defineRegexRule(
  "rule:check-claims.SLIDES_NAMES",
  /\b(slides?|deck|presentation|pptx|powerpoint)\b/
);
const DOCX_NAMES = defineRegexRule(
  "rule:check-claims.DOCX_NAMES",
  /\b(word file|word document|docx)\b/
);
const fileKinds = (): { names: RegExp; format: string }[] => [
  { names: XLSX_NAMES(), format: "xlsx" },
  { names: SLIDES_NAMES(), format: "pptx" },
  { names: DOCX_NAMES(), format: "docx" },
];

/**
 * A change asked of a deck made here, as an item names it beside a slide or deck word ("slide 2 takeaway line not
 * changed", "add one more slide to the deck"): a change card covers it (deck_change). "Make", "build" and
 * "create" are not here: "make me a deck" asks for a new deck, which only a new deck's card covers.
 */
const DECK_CHANGE_WORDS = defineRegexRule(
  "rule:check-claims.DECK_CHANGE_WORDS",
  /\b(?:slides? \d+|chang(?:e|ed|es|ing)|edit(?:ed|s|ing)?|updat(?:e|ed|es|ing)|rewr(?:ite|itten|ote)|rewor(?:d|ded|ding)|replac(?:e|ed|ing)|add(?:ed|s|ing)?|remov(?:e|ed|ing)|delet(?:e|ed|ing)|retitl(?:e|ed|ing)|renam(?:e|ed|ing)|headline|takeaway)\b/
);

/** What a filing can hold or make, as the item names it → the shape a filing fact holds (FactShape). */
const TABLE_NAMES = defineRegexRule("rule:check-claims.TABLE_NAMES", /\b(table|rows?)\b/);
const TEXT_NAMES = defineRegexRule(
  "rule:check-claims.TEXT_NAMES",
  /\b(paragraphs?|sentences?|text|line|note|summary)\b/
);
const LIST_NAMES = defineRegexRule("rule:check-claims.LIST_NAMES", /\b(list|bullets?)\b/);
const PARTS_NAMES = defineRegexRule(
  "rule:check-claims.PARTS_NAMES",
  /\b(toc|contents|outline|parts|headings)\b/
);
const shapesOf = (): { names: RegExp; shape: FactShape }[] => [
  { names: TABLE_NAMES(), shape: "table" },
  { names: TEXT_NAMES(), shape: "text" },
  { names: LIST_NAMES(), shape: "list" },
  { names: PARTS_NAMES(), shape: "parts" },
];

/** The canvas named as the place (H1): an item with it is covered only by something put on the canvas this turn. */
const CANVAS_NAMES = defineRegexRule("rule:check-claims.CANVAS_NAMES", /\bcanvas\b/);
/** A picture named (H1): an item with it is covered only by a picture drawn this turn. */
const IMAGE_NAMES = defineRegexRule(
  "rule:check-claims.IMAGE_NAMES",
  /\b(images?|pictures?|illustrations?|drawings?|photos?)\b/
);

/**
 * Words that ask for something to go into the report, or to change in it: an item with one needs a filing this turn,
 * so a report that only exists does not cover it ("answer added to the report"). "file" alone is the noun ("report
 * file"); as a verb it takes an object.
 */
const FILING_WORDS = defineRegexRule(
  "rule:check-claims.FILING_WORDS",
  /\b(put|puts|putting|add|adds|added|adding|filed|filing|insert|inserted|inserting|include|included|update|updated|updating|write|writes|written|writing|append|appended|change|changed|edit|edited|revise|revised)\b|\bfile (?:it|this|that|these|them|the|in|into|under)\b/
);

/** The report named as a thing ("the report", "a simple doc", "report file"), never the verb ("report the size"). */
const REPORT_NOUN = defineRegexRule(
  "rule:check-claims.REPORT_NOUN",
  /\b(?:the|a|an|my|our|your|this|its|no|new|working)\s+(?:report|simple ?doc|document)\b|\b(?:report|simple ?doc|document)\s+(?:file|itself)\b/
);

/** Words that make an item about the report rather than a file. */
const REPORT_WORDS = defineRegexRule(
  "rule:check-claims.REPORT_WORDS",
  /\b(report|simple ?doc|working document|document|part|section|table|rows?|paragraphs?|sentences?|text|toc|contents|outline|headings|filed|added|put)\b/
);

/** The typed facts of one kind (DoneFact). */
const factsOf = <K extends DoneFact["of"]>(facts: TurnFacts, of: K) =>
  facts.done.filter((f): f is Extract<DoneFact, { of: K }> => f.of === of);

/** Whether the item (plainText) names a file an edit was sent to ("Q3 plan.docx", or "Q3 plan"). */
function namesFile(files: readonly string[], item: string): boolean {
  return files
    .map((f) => plainText(f))
    .some((n) => n && (item.includes(n) || item.includes(n.replace(/ docx$/, ""))));
}

/** A part the item names ("part 3") is a part the filing went into ("3", or "3.1" under it). */
const inPart = (parts: readonly string[], part: string) =>
  parts.some((p) => p === part || p.startsWith(`${part}.`));

/**
 * The line of the fact that shows the item done, or null when none does. Every fact it reads is typed (DoneFact): a
 * refused or failed action is not among them, and no fact's words are read back.
 */
export function coveringFact(item: string, facts: TurnFacts): string | null {
  const it = plainText(item);
  // A picture or the canvas named: only something drawn or put on the canvas this turn covers it.
  const onCanvas = CANVAS_NAMES().test(it);
  if (IMAGE_NAMES().test(it))
    return factsOf(facts, "image").find((f) => !onCanvas || f.onCanvas)?.line ?? null;
  if (onCanvas) {
    const table = TABLE_NAMES().test(it);
    return factsOf(facts, "canvas").find((f) => !table || f.kinds.includes("table"))?.line ?? null;
  }
  // An edit Moe sent to a DOCX (edit-file.ts): the page applies it when the answer arrives and a code line says what
  // changed, so an item about that file's words is covered by the edit sent.
  const edits = factsOf(facts, "file_edit");
  const edit =
    edits.length && !/\b(report|simple doc)\b/.test(it)
      ? edits.find(
          (f) => namesFile(f.files, it) || /\b(paragraphs?|sentences?|wording|intro)\b/.test(it)
        )
      : undefined;
  if (edit) return edit.line;
  // A change asked of a deck (a slide's words, a new slide, the title): a change card offered this turn, or still open,
  // covers it (edit walk, 4 Nov: "Slide 2 takeaway line not changed" beside the change card the turn offered). Otherwise
  // it falls through to the slides kind below, where a new deck's card covers it, as before.
  const change = factsOf(facts, "deck_change")[0];
  if (change && SLIDES_NAMES().test(it) && DECK_CHANGE_WORDS().test(it)) return change.line;
  const fileKind = fileKinds().find((k) => k.names.test(it));
  if (fileKind)
    return factsOf(facts, "file").find((f) => f.format === fileKind.format)?.line ?? null;
  if (!REPORT_WORDS().test(it)) return null;
  // Filings in this turn: every shape the item names must be in one of them, and a part number it names too.
  const filed = factsOf(facts, "filing");
  const shapes = shapesOf().filter((s) => s.names.test(it));
  const part = /\b(?:part|section)\s+(\d{1,3})\b/.exec(it)?.[1];
  const hit = filed.find(
    (f) => shapes.every((s) => f.shapes.has(s.shape)) && (!part || inPart(f.parts, part))
  );
  if (hit) return hit.line;
  // An item that names only the report ("no report was made", "share the report", "report file"): a report started or
  // filed into this turn shows it done, and so does a report made before, unless the item asks for something to go
  // into it (cold chain, 15 Oct: "share the report" ran a correction while the report sat filed in the workspace).
  if (!shapes.length && !part && /\b(report|simple ?doc|document)\b/.test(it))
    return (
      factsOf(facts, "report_made")[0]?.line ??
      filed[0]?.line ??
      (REPORT_NOUN().test(it) && !FILING_WORDS().test(it)
        ? (factsOf(facts, "report")[0]?.line ?? null)
        : null)
    );
  return null;
}
