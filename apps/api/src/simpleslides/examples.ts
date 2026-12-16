/**
 * The example slides (simpleslides step B): complete pages in the house kit, one Bench skill each
 * (skill:slides/example-<name>/SKILL.md, packages/shared/skills/slides). The planner reads each one's name and "when";
 * a page's call reads the full example its plan row names and adapts its structure to its own facts.
 *
 * A file is front matter (name, description, when, words, ground), the reasons it works, then fenced blocks: label,
 * title, html, charts, and for the two cover examples a cover block (the words code's cover takes). Its sample facts are
 * for the integrity test only (every example passes the guard with them): no model reads them.
 *
 * G2 (18 Nov): examples are their own Bench kind, slides:example/<name>, added and removed with no deploy. A record holds
 * the file's text, or names the skill key it lives at (the 21 seeds keep their files at skill:slides/example-<name>, so
 * an edit made there holds), plus the pieces it shows, the sections and deck types it suits, its layout and subject
 * (study §5e, each with a default). A draft example is never offered.
 *
 * An example's figure tokens are rewritten before a model reads them, into a namespace no source id has ({Z01:n5}): a
 * token copied from an example names no fact, so it fails the check (not_fact) rather than resolving to a real figure.
 */
import {
  slidesPrefix,
  type SlideDeck,
  type SlideExampleRecord,
  type SlideType,
} from "@simplesurface/shared";
import { parseFrontmatter, parseSkill } from "@simplesurface/shared/skills";
import { derive, dynamicKeys } from "../moe-content/store.js";
import { kitDirs, kitFileText } from "../document-agents/skills.js";
import { exampleRecords, piecesOfDeck } from "./bench/catalogue.js";

export type SlideExample = {
  /** The skill's name: "example-kpi-band". */
  name: string;
  /** When to use it (the planner's catalogue line). */
  when: string;
  /** Its word budget, when the file gives one. */
  words: { min: number; max: number } | null;
  /** A cover example: it guides the cover's words only, never a body slide. */
  cover: boolean;
  /** Why it works (the prose under its heading). */
  why: string;
  label: string;
  title: string;
  html: string;
  /** Its charts, as the JSON text the file holds ("[]" when none). */
  charts: string;
  /** A cover example's words, as the JSON text the file holds. */
  coverWords: string;
  /** The sample facts, as the JSON text the file holds (the integrity test's; no model reads them). */
  facts: string;
  /** What breaks the file's format (a name that is not its folder's, no "when", no body): empty when none. */
  problems: string[];
  /** G2: the pieces it shows (its main piece, null for a cover), from its record. */
  pieces?: { main: string | null; companions: string[] };
  /** G2: the sections it suits ("cover" for a cover); absent: any. */
  sections?: string[];
  /** G2: the deck types it suits; absent or "any": any. */
  deckTypes?: "any" | string[];
  layout?: string;
  /** Wave 1: the slide type it shows, from its record; absent: none named. */
  type?: SlideType;
};

const FOLDER = "slides";

/** A fenced block's text (```label … ```), or "". */
function fence(md: string, info: string): string {
  const m = new RegExp("```" + info + "\\r?\\n([\\s\\S]*?)\\r?\\n```").exec(md);
  return m ? m[1]!.trim() : "";
}

/** One example file read. */
export function readExample(text: string, folder: string): SlideExample {
  const skill = parseSkill(text, folder);
  const fm = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
  const front = parseFrontmatter(fm);
  const s = (k: string) => (typeof front[k] === "string" ? (front[k] as string) : "");
  const w = /^(\d+)\s*[-–]\s*(\d+)$/.exec(s("words").trim());
  const body = skill.body;
  const why = (/^#[^\n]*\n+([\s\S]*?)(?=\n## )/.exec(body)?.[1] ?? "").replace(/\s+/g, " ").trim();
  const coverWords = fence(body, "cover");
  const html = fence(body, "html");
  const problems = [...skill.problems];
  if (!s("when")) problems.push("no when");
  if (!html && !coverWords) problems.push("no html or cover block");
  return {
    name: skill.name || folder,
    when: s("when") || skill.description,
    words: w ? { min: Number(w[1]), max: Number(w[2]) } : null,
    cover: !!coverWords,
    why,
    label: fence(body, "label"),
    title: fence(body, "title"),
    html,
    charts: fence(body, "charts") || "[]",
    coverWords,
    facts: fence(body, "facts"),
    problems,
  };
}

/** Where a record's file is: its own text, or the skill key it names (read through the kit, as before G2). */
function textOf(rec: SlideExampleRecord): { folder: string; text: string } | null {
  if (rec.text !== undefined) return null;
  const m = /^skill:slides\/(example-[a-z0-9-]+)\/SKILL\.md$/.exec(rec.from ?? "");
  if (!m) return null;
  const folder = m[1]!;
  const text = kitDirs(FOLDER).includes(folder) ? kitFileText(FOLDER, `${folder}/SKILL.md`) : null;
  return text ? { folder, text } : null;
}

/** The skill keys the records read their files from (so a change there is a change of the catalogue). */
const fileKeysOf = (recs: readonly { rec: SlideExampleRecord }[]) =>
  recs.flatMap((r) => (r.rec.from ? [r.rec.from] : []));

/** One record read: its file parsed, with the record's fields. */
export function exampleOf(name: string, rec: SlideExampleRecord): SlideExample | null {
  const file = rec.text !== undefined ? { folder: name, text: rec.text } : textOf(rec);
  if (!file) return null;
  const ex = readExample(file.text, file.folder);
  if (file.folder !== name && rec.text === undefined && ex.name !== name)
    ex.problems.push(`its file is ${file.folder}, not ${name}`);
  return {
    ...ex,
    ...(rec.pieces
      ? { pieces: { main: rec.pieces.main, companions: rec.pieces.companions ?? [] } }
      : {}),
    ...(rec.sections ? { sections: rec.sections } : {}),
    ...(rec.deck_types ? { deckTypes: rec.deck_types } : {}),
    ...(rec.layout ? { layout: rec.layout } : {}),
    ...(rec.type ? { type: rec.type } : {}),
  };
}

/**
 * Every example as the request's content scope resolves it (slides:example/<name>, its file a Bench draft, the
 * published text, or the repo's file), by name. A file that breaks the format is left out of the catalogue (and named
 * by the save check and the integrity test), so a broken draft never reaches a model; so is a draft record.
 */
export function slideExamples(): SlideExample[] {
  const recs = exampleRecords();
  const keys = [...dynamicKeys(slidesPrefix("example")), ...fileKeysOf(recs)];
  return derive("simpleslides:examples", keys, () => {
    const out: SlideExample[] = [];
    for (const { name, rec } of exampleRecords()) {
      if (rec.draft) continue;
      const ex = exampleOf(name, rec);
      if (ex && !ex.problems.length) out.push(ex);
    }
    return out;
  });
}

/** Each example file's text as the request's content scope resolves it, by name. */
export function exampleTexts(): { folder: string; text: string }[] {
  return exampleRecords().flatMap(({ name, rec }) => {
    const file = rec.text !== undefined ? { folder: name, text: rec.text } : textOf(rec);
    return file ? [file] : [];
  });
}

/**
 * The examples a deck type's planner reads: every one (the Board paper's seed, as before G2), or those whose main piece
 * its sections allow and whose deck types include it (a cover by its deck types alone).
 */
export function examplesFor(
  deck: SlideDeck | null,
  list: readonly SlideExample[] = slideExamples()
): SlideExample[] {
  // fix-charter-charts (B): a Style's own example (styleOnly) is never offered to a planner, the Board paper's included.
  const offered = list.filter((e) => !styleOnly(e));
  if (!deck || (deck.examples ?? "sections") === "all") return offered;
  const allowed = new Set(piecesOfDeck(deck).map((p) => p.id));
  const suits = (e: SlideExample) =>
    !e.deckTypes || e.deckTypes === "any" || e.deckTypes.includes(deck.id);
  return offered.filter((e) =>
    !suits(e) ? false : e.cover ? true : !!e.pieces?.main && allowed.has(e.pieces.main)
  );
}

/**
 * fix-charter-charts (B): a Style's own example: its record names no deck type (deck_types: []). No planner is offered
 * it (examplesFor); a page reads it only where its deck's Style names it for its type (forms.<type>.example), so it is
 * written for that form's box, not the house frame's (bench/checks.ts exampleGuardProblems, look-studio.ts).
 */
export const styleOnly = (e: Pick<SlideExample, "deckTypes">): boolean =>
  Array.isArray(e.deckTypes) && e.deckTypes.length === 0;

/** The body examples whose main piece is this one (a piece's examples), from a list. */
export const examplesOfPiece = (piece: string, examples: readonly SlideExample[]): SlideExample[] =>
  examples.filter((e) => !e.cover && e.pieces?.main === piece);

/** The examples a body slide may adapt (the cover examples guide only the cover). */
export const bodyExamples = (): SlideExample[] => slideExamples().filter((e) => !e.cover);

/** An example by its name ("example-kpi-band", or "kpi-band"), or null. */
export function exampleNamed(
  name: string,
  list: readonly SlideExample[] = slideExamples()
): SlideExample | null {
  const n = name.trim().toLowerCase();
  const full = n.startsWith("example-") ? n : `example-${n}`;
  return list.find((e) => e.name === full) ?? null;
}

/** An example's figure refs rewritten into a namespace no source has: "A6:n3" becomes "Z06:n3". */
export const placeholderRefs = (text: string): string =>
  text.replace(/\b[A-Za-z](\d+):n(\d+)\b/g, "Z0$1:n$2");
