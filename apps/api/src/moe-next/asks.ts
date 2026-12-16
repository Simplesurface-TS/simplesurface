/**
 * What the analyst's own messages hold, for the Bench's record of a turn and the checks that keep Moe to the analyst's
 * words:
 *
 *   - `askMatches`      the words in the latest message that ask for the simpledoc (put_in_report's record: a warning,
 *                       never a decision);
 *   - `inTheirWords`    an assumption, a slide count or a reader that Moe passes on is one the analyst gave.
 *
 * Whether to file and whether to offer a file are Moe's (the character's reasons: "do what they ask"); no word pattern
 * decides either (11 Nov: "write a one-page brief and give it to me as a .docx" asks for the simpledoc in no listed
 * word). Every filing stays marked with its Undo, and an identical card is never made twice (lib/file-jobs.ts
 * placeOffer). A bare "yes" is read with Moe's own question.
 */

import { defineNumber, defineText, fill } from "../moe-content/store.js";
import { defineRegexRule } from "../moe-content/rules.js";
import type { EvidenceStore } from "./evidence.js";
import {
  citedSourceOf,
  figuresOf,
  sourceOf,
  yearsIn,
  type CitedSentence,
  type SourcedFigure,
  type StoredText,
} from "./sourced-figures.js";
import { REF_ID, REF_ID_ONLY, stripRefIds } from "./ref-ids.js";
import { readFigures, type ReadFigure } from "@simplesurface/shared/figures";

// --- content/quickwins: the guards' rules and numbers are content (rule:asks.*, setting:asks.*); today's patterns are
// the defaults, compiled once per published version. ---
const REPORT_WORDS_DEFAULT =
  /\b(report|simple\.?\s?doc|working document|document|doc|toc|table of contents|contents|outline|(?:part|section|chapter)\s+\d+|add to report)\b|\b(?:add|put|file|insert|include|append|write|save|move|drop)\s+(?:it|this|that|these|those|them|everything|the\s+(?:answer|table|figures?|findings?|summary|numbers?))\b/i;

/** A reply that only says yes to what Moe just asked: "yes", "sounds good", "looks right, go", "make them". */
const YES_DEFAULT =
  /^\W*(?:yes|yeah|yep|sure|ok(?:ay)?|go ahead|go for it|go|please do|do it|sounds good|that works|let's do it|let'?s go(?: with [\w' ]{1,30})?|go with (?:your|the|that|those|it)(?: [\w']+){0,3}|(?:i )?approve[ds]?|looks (?:right|good|fine)|that looks (?:right|good|fine)|agreed|make (?:it|them|those|the (?:slides|deck|file|sheet|workbook|spreadsheet))|start)\b/i;
const SHORT_WORDS = 8;

/**
 * A document named as a source, not the simpledoc: "Atlas Copco's 2024 annual report", "the 10-K report", "an analyst
 * report" (staging 12 Nov, round 4bf88aa2: "Using Atlas Copco's 2024 annual report, what was …" matched "report", and
 * code filed the answer into a new simpledoc nobody asked for). Its words are taken out before the ask words are read,
 * so "put this in my report" still asks and "what does the annual report say" never does. No lookarounds: a Bench edit
 * runs on RE2.
 */
const SOURCE_DOCUMENT_DEFAULT =
  /\b(?:(?:19|20)\d{2}|fy\s?\d{2,4}|annual|quarterly|interim|half[- ]year(?:ly)?|full[- ]year|year[- ]end|q[1-4]|10-?[kq]|20-?f|40-?f|8-?k|analysts?|analyst['’]s|research|earnings|sustainability|esg|csr|financial|integrated|broker(?:['’]s)?|credit|audit(?:or['’]s)?|industry|market|statutory|governance|remuneration|impact|progress|investor|shareholder|regulatory|press)\s+(?:reports?|documents?)\b/i;

/**
 * The words that ask for a new simpledoc ("in a new simpledoc", "start a new doc"): where code files an answer Moe
 * wrote with no tools (routes/moe/put-in-report.ts forcedInto). No lookarounds: a Bench edit runs on RE2.
 */
const NEW_SIMPLEDOC_DEFAULT =
  /\b(?:new|separate|another|fresh|second)\s+(?:simple\.?\s?doc|working document|doc)\b/i;

const REPORT_WORDS = defineRegexRule("rule:asks.REPORT_WORDS", REPORT_WORDS_DEFAULT);
const NEW_SIMPLEDOC = defineRegexRule("rule:asks.NEW_SIMPLEDOC", NEW_SIMPLEDOC_DEFAULT);

/**
 * The analyst's latest message asks for a new simpledoc; a short yes does when it answers Moe's offer of a new one. A
 * yes to a choice ("Add it to Heat pumps, or start a new simpledoc?") chooses nothing, so it never asks for the new
 * one (T12, 18 Nov E48: a "yes" filed into a new simpledoc instead of the open one).
 */
export function asksForNewSimpledoc(message: string, before?: string): boolean {
  if (NEW_SIMPLEDOC().test(withoutSourceNames(message))) return true;
  if (!before || !isShortYes(message)) return false;
  return before
    .split(/(?<=[.!?])\s+|\n+/)
    .some((s) => NEW_SIMPLEDOC().test(withoutSourceNames(s)) && !/\bor\b/i.test(s));
}
const SOURCE_DOCUMENT = defineRegexRule("rule:asks.SOURCE_DOCUMENT", SOURCE_DOCUMENT_DEFAULT);
const YES = defineRegexRule("rule:asks.YES", YES_DEFAULT);
const shortWords = defineNumber("setting:asks.short_words", SHORT_WORDS);

const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/** A short yes ("yes", "go ahead", "sure"): a reply to the question Moe asked before it. */
export function isShortYes(message: string): boolean {
  return YES().test(message) && wordCount(message) <= shortWords();
}

/** The message's words, or for a short yes the question it answers too. */
function readWith(message: string, before?: string): string {
  return YES().test(message) && wordCount(message) <= shortWords() && before
    ? `${message}\n${before}`
    : message;
}

/**
 * The words of the analyst's latest message (with Moe's question, for a short yes) that ask for the simpledoc, for the
 * Moe bench's record of a filing, and for code's filing of an answer written at the budget (routes/moe/put-in-report.ts
 * fileForcedAnswer). A source document's name ("the 2024 annual report") is never an ask. Null when none matched: the Bench shows it as a
 * warning.
 */
export function askMatches(message: string, before?: string): { report: string | null } {
  return {
    report: REPORT_WORDS().exec(withoutSourceNames(readWith(message, before)))?.[0] ?? null,
  };
}

/** The text with each source document's name blanked (same length): its "report" is a source, not the simpledoc. */
function withoutSourceNames(text: string): string {
  const re = SOURCE_DOCUMENT();
  let out = text;
  // A blanked name never matches again; the cap only guards a Bench edit that matches nothing visible.
  for (let i = 0; i < 50; i++) {
    const m = re.exec(out);
    if (!m || !m[0].length) break;
    out = out.slice(0, m.index) + " ".repeat(m[0].length) + out.slice(m.index + m[0].length);
  }
  return out;
}

const NUMBER_WORDS: Record<string, number> = Object.fromEntries(
  (
    "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty".split(
      " "
    ) as string[]
  ).map((w, i) => [w, i])
);
const TENS: Record<string, number> = {
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

/** Numbers a text writes, as digits without grouping ("1,200" → "1200"), number words up to ninety-nine included. */
export function numbersOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/\d[\d,]*(?:\.\d+)?/g))
    out.add(m[0].replace(/,/g, "").replace(/\.0+$/, ""));
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (w in TENS) {
      const next = words[i + 1];
      const unit =
        next && next in NUMBER_WORDS && NUMBER_WORDS[next]! < 10 ? NUMBER_WORDS[next]! : 0;
      out.add(String(TENS[w]! + unit));
      // "forty five" is 45 alone, not 45 and 5.
      if (unit) i++;
    } else if (w in NUMBER_WORDS) out.add(String(NUMBER_WORDS[w]));
  }
  return out;
}

const STOP = new Set(
  "the and for with that this from are was were has have had its but not than into over also which while our your their about will would should could".split(
    " "
  )
);
const contentWords = (text: string): string[] =>
  (text.toLowerCase().match(/[\p{L}]{4,}/gu) ?? []).filter((w) => !STOP.has(w));

/**
 * True when a value Moe passes on is in the analyst's messages (`said`): every number it holds is a number they wrote,
 * and, where it holds none, at least half its words are theirs.
 */
export function inTheirWords(
  value: string,
  said: string,
  /**
   * False for a model's assumption: a year it names is the period the value applies to, not a value of its own
   * ("6% annual growth for 2025–2029" is the analyst's 6% when they asked for "2024–2029 at 6% growth"; R4, 12 Nov,
   * the card showed it as Moe's and Moe said the card was wrong). Slide counts and readers count every number.
   */
  opts: { years?: boolean } = {}
): boolean {
  // An assumption's figures are matched as figures, sign and per cent included: "low −5%" is not the analyst's because
  // they asked for a "5-year" model (walk 17 Nov: −5% and +5% growth went to the maker as "from the analyst").
  if (opts.years === false) {
    const figs = figuresOf(value);
    if (figs.length) {
      const theirs = readFigures(said, { every: true });
      return figs.every((f) => theirs.some((t) => sameFigure(f, t)));
    }
  }
  const mine = numbersOf(value);
  if (opts.years === false) for (const y of yearsIn(value)) mine.delete(y);
  if (mine.size) {
    const theirs = numbersOf(said);
    return [...mine].every((n) => theirs.has(n));
  }
  const words = contentWords(value);
  if (!words.length) return true;
  const have = new Set(contentWords(said));
  return words.filter((w) => have.has(w)).length / words.length >= theirWordsPct() / 100;
}

/** The same figure: the same signed value (as written, scale applied) and both a per cent or neither. */
function sameFigure(a: ReadFigure, b: ReadFigure): boolean {
  if ((a.unit === "%") !== (b.unit === "%")) return false;
  return Math.abs(a.value - b.value) <= 1e-9 * Math.max(1, Math.abs(a.value));
}

/** Words that only say there is an assumption, or whose it is, and nothing of what it is ("Moe's defaults"). */
const SAYS_NOTHING = new Set(
  "moe moe's moes default defaults assumption assumptions assumed assume standard usual typical own reasonable sensible value values input inputs figure figures number numbers my its use using based applicable tbd none any some".split(
    " "
  )
);

/**
 * True when an assumption clause names no value and no subject: every word only says it is an assumption, or whose
 * ("Moe's defaults", "standard assumptions"). Such a clause tells the maker nothing and reads as an empty line on the
 * offer ("Moe's assumption: Moe's defaults."), so it is not passed on.
 */
export function saysNothing(clause: string): boolean {
  if (numbersOf(clause).size) return false;
  const words =
    clause
      .toLowerCase()
      .replace(/[‘’]/g, "'")
      .match(/[\p{L}']+/gu) ?? [];
  return words.every((w) => SAYS_NOTHING.has(w) || STOP.has(w) || w.length < 3);
}

/**
 * The clauses of an assumptions text: cut at ";", a line break, a sentence's end, or ", " before a word, never inside
 * brackets ("Growth rates (Moe's assumption, adjust as needed): base 4%" is one clause, not "adjust as needed): base 4%").
 * `commas: false` keeps a clause whole across its commas: a figure Moe read is one clause with what it is and where he
 * read it ("Atlas Copco 2024 Annual Report, Compressor Technique sales bridge: 2024 revenues MSEK 78 259"), and cut at
 * its commas the figure lost its subject and the report's title went on the card as Moe's assumption (R4, 12 Nov).
 */
export function clausesOf(text: string, opts: { commas?: boolean } = {}): string[] {
  const at = opts.commas === false ? /^(?:;|\n)/ : /^(?:;|\n|,\s+(?=[A-Za-z]))/;
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  // What a list's items are about: "Market growth" in "Market growth: low −5%, base +5%, high +15%". Each item cut at a
  // comma carries it, so none reaches the card as a bare "high +15%" (walk 17 Nov). Set by a colon before any figure;
  // dropped where a clause ends other than at a comma.
  let subject: string | null = null;
  let carried = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth = Math.max(0, depth - 1);
    if (depth) continue;
    if (c === ":" && subject === null && !carried && !/\d/.test(text.slice(start, i)))
      subject = text.slice(start, i).trim() || null;
    const rest = text.slice(i);
    const m = at.exec(rest) ?? (/[a-z%)]/.test(text[i - 1] ?? "") ? /^\.\s+/.exec(rest) : null);
    if (!m?.[0].length) continue;
    out.push(carried + text.slice(start, i));
    const comma = m[0].startsWith(",");
    if (!comma) subject = null;
    carried = comma && subject ? `${subject}: ` : "";
    start = i + m[0].length;
    i = start - 1;
  }
  out.push(carried + text.slice(start));
  return out.map((c) => c.trim()).filter((c) => c && c !== carried.trim());
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A passage's id ("F1.8", "S3.2"): an id of ours by its shape, wherever it stands; no word is written so. */
const DOTTED_ID = new RegExp(String.raw`\b${REF_ID}\b`, "g");
const dottedIds = (text: string) => (text.match(DOTTED_ID) ?? []).filter((id) => id.includes("."));

/**
 * A clause without our internal ids (ref-ids.ts): a bracketed one ("[B4]", "(S4, E3)"), a passage's ("F1.8", with the
 * word that names it: "passage F1.8"), and the bare ids of what this turn read (`ids`: "F1"). The analyst never reads
 * one on a card (R4, 12 Nov: "Moe's assumptions: …; passage F1.8; …").
 */
function withoutIds(clause: string, ids: readonly string[]): string {
  const all = [...new Set([...ids, ...dottedIds(clause)])].filter((id) => REF_ID_ONLY.test(id));
  const named = all.length
    ? clause.replace(
        new RegExp(
          String.raw`\b(?:passages?|sources?|calculations?|blocks?)\s+(?=(?:${all.map(escapeRe).join("|")})\b)`,
          "gi"
        ),
        ""
      )
    : clause;
  return stripRefIds(named, all);
}

/**
 * A clause without the marks Moe writes into it himself: "Moe's assumption: …" in front (the offer adds its own mark,
 * so a clause passed on twice is never marked twice), a bracket that only says whose it is or that it can change
 * ("(Moe's assumption, adjust as needed)"), and our internal ids (`ids`: the bare ones this turn read, see withoutIds).
 * What it says is kept.
 */
export function unmarked(clause: string, ids: readonly string[] = []): string {
  const mark = escapeRe(moesAssumption().trim().replace(/:$/, ""));
  return withoutIds(clause, ids)
    .replace(/[‘’]/g, "'")
    .replace(/\s*[([][^)\]]*\bmoe'?s\b[^)\]]*[)\]]/gi, "")
    .replace(/\s*[([]\s*(?:adjust|adjustable|change|changeable|editable)\b[^)\]]*[)\]]/gi, "")
    .replace(
      new RegExp(`^(?:\\s*(?:${mark}|moe'?s (?:own )?assumptions?|assumptions?)\\s*:)+\\s*`, "i"),
      ""
    )
    .replace(/\s+([:;,.])/g, "$1")
    .replace(/^(?:[\s:;,.]|-(?!\d))+/, "")
    .trim();
}

/**
 * The assumptions Moe passed, split by who gave them: the clauses whose numbers and words the analyst's messages hold
 * are theirs; the rest are Moe's own. Only a clause that says nothing (saysNothing) is dropped; `moes` is shown on the
 * offer as Moe's.
 */
export function splitAssumptions(
  assumptions: string,
  said: string
): { theirs: string | null; moes: string[] } {
  const clauses = clausesOf(assumptions)
    .map((c) => unmarked(c))
    .filter((c) => c && !saysNothing(c));
  const theirs: string[] = [];
  const moes: string[] = [];
  for (const c of clauses) (inTheirWords(c, said) ? theirs : moes).push(c);
  return { theirs: theirs.length ? theirs.join("; ") : null, moes };
}

/** The prefix an assumption of Moe's carries wherever it goes, so no reader takes it for the analyst's. */
export const MOES_ASSUMPTION = "Moe's assumption: ";
/** The prefix as the content store has it (file-maker/job.ts names it to the Excel maker, trimmed). */
export const moesAssumption = defineText("copy:asks.MOES_ASSUMPTION", MOES_ASSUMPTION);
const theirWordsPct = defineNumber("setting:asks.their_words_pct", 50);
const assumptionNotesMax = defineNumber("setting:asks.assumption_notes_max", 4);
/** The offer's note when it lists fewer of Moe's assumptions than there are (copy:asks.MORE_ASSUMPTIONS). */
const moreAssumptions = defineText("copy:asks.MORE_ASSUMPTIONS", "; and {{n}} more");
/**
 * After a figure only a file Moe made earlier holds (copy:asks.CARRIED_OVER): it is Moe's assumption, carried over, never
 * a source (walk 18 Nov: an earlier workbook's €7,374 price came back "sourced", and €7,000 and €8,000 left the card).
 */
const carriedOver = defineText(
  "copy:asks.CARRIED_OVER",
  " (carried over from Moe's earlier file {{name}})"
);

/**
 * True when a clause only restates the ask: it holds no figure (a year alone is none) and every word of it is in what
 * the analyst asked for ("2024 revenue by business area as inputs"). It gives the maker no value to put in a cell, and
 * passed on as an assumption it would be pinned on one as "from the analyst" (walk 11 Nov). The maker reads the ask.
 */
function restatesAsk(clause: string, what: string): boolean {
  if (!what.trim() || figuresOf(clause).length) return false;
  const words = contentWords(clause);
  if (!words.length) return false;
  const asked = new Set(contentWords(what));
  return words.every((w) => asked.has(w));
}

/**
 * make_file's arguments as the offer carries them. The slide count and the reader pass as Moe gave them (the analyst's
 * number, else the agreed storyline's: one slide per point, the cover extra).
 *
 * Every figure Moe passes is one of three kinds, and the offer says which (walk 11 Nov):
 *   - the analyst's: their numbers and words (`assumptions`, unmarked);
 *   - from a source: a figure Moe read, checked against what the turn read (`ev`, sourced-figures.ts) and passed with
 *     the source's title and page (`sourcedFigures`), never as an assumption. Moe names these in `figures`; one he
 *     left in `assumptions` that the sources hold is moved here too;
 *   - Moe's own: everything else, kept and marked as Moe's (`moesAssumptions`, and in `assumptions` behind "Moe's
 *     assumption: "), a figure Moe said was from a source that no source read holds included. The offer says so, and
 *     `moes` lists them for the tool result, so Moe tells the analyst.
 * Marks Moe wrote himself are taken off first, so a call made twice is passed on the same.
 */
export function offerArgs(
  args: Record<string, unknown>,
  said: string,
  ev?: EvidenceStore | null,
  /** The chat's stored sources (their whole text): a figure read on an earlier turn is checked against them. */
  stored: readonly StoredText[] = [],
  /** The sentences the chat's answers cite: a figure an answer cited, its source holding it, is sourced. */
  cited: readonly CitedSentence[] = [],
  /** A file Moe made earlier, by its address: never a source; a figure only it holds is Moe's, carried over. */
  moeMade: (url: string | null | undefined) => boolean = () => false
): { args: Record<string, unknown>; moes: string[]; sourced: SourcedFigure[] } {
  const out = { ...args };
  // The sources that are evidence, and the files Moe made (whose figures are carried over, never sourced).
  const evOf = (keep: boolean): EvidenceStore | null =>
    ev
      ? ({
          ...ev,
          sources: ev.sources.filter((s) => moeMade(s.url) === keep),
        } as EvidenceStore)
      : null;
  const evidence = { ev: evOf(false), stored: stored.filter((s) => !moeMade(s.url)) };
  const made = { ev: evOf(true), stored: stored.filter((s) => moeMade(s.url)) };
  const sourceFor = (c: string): SourcedFigure | null =>
    sourceOf(c, evidence.ev, evidence.stored) ?? citedSourceOf(c, cited, evidence.stored);
  /** The clause as Moe's, marked carried over when a file Moe made holds its figures. */
  const asMoes = (c: string): string => {
    const m =
      made.ev?.sources.length || made.stored.length
        ? (sourceOf(c, made.ev, made.stored) ?? citedSourceOf(c, cited, made.stored))
        : null;
    return m ? `${c}${fill(carriedOver(), { name: m.source })}` : c;
  };
  const what = typeof out.what === "string" ? out.what : "";
  const moes: string[] = [];
  const sourced: SourcedFigure[] = [];
  const theirs: string[] = [];
  // The ids this turn's sources and passages carry ("F1", "S3.2"): written into a clause, they come out of it.
  const ids = [...(ev?.sources ?? []).map((s) => s.id), ...(ev?.passages ?? []).map((p) => p.id)];
  const clauses = (text: unknown, opts: { commas?: boolean } = {}) =>
    typeof text === "string"
      ? clausesOf(text, opts)
          .map((c) => unmarked(c, ids))
          .filter((c) => c && !saysNothing(c))
      : [];
  // A figure is one clause with what it is, however many commas it holds. A clause with no figure in it (the report's
  // title, a table's name, "also on page 22") names where Moe read it: code puts the source and page on the file
  // itself (sourceOf), so it is neither a figure nor an assumption, and goes nowhere (R4, 12 Nov).
  for (const c of clauses(out.figures, { commas: false })) {
    if (!figuresOf(c).length) continue;
    const s = sourceFor(c);
    if (s) sourced.push(s);
    else moes.push(asMoes(c));
  }
  for (const c of clauses(out.assumptions)) {
    if (restatesAsk(c, what)) continue;
    if (inTheirWords(c, said, { years: false })) {
      theirs.push(c);
      continue;
    }
    const s = sourceFor(c);
    if (s) sourced.push(s);
    else moes.push(asMoes(c));
  }
  delete out.figures;
  const prefix = moesAssumption();
  const all = [...theirs, ...moes.map((m) => `${prefix}${m}`)].join("; ");
  // Nothing left that says anything: no assumptions at all, rather than an empty one.
  if (all) out.assumptions = all;
  else delete out.assumptions;
  if (moes.length) out.moesAssumptions = moes;
  else delete out.moesAssumptions;
  if (sourced.length) out.sourcedFigures = sourced;
  else delete out.sourcedFigures;
  return { args: out, moes, sourced };
}

/**
 * The offer's note when Moe added assumptions of its own, under one mark: "Moe's assumption: 8% growth." or "Moe's
 * assumptions: base 4% CAGR; high 7% CAGR; low 1% CAGR." Else undefined.
 */
export function moesAssumptionNote(
  request: { extra?: Record<string, unknown> } | null | undefined
): string | undefined {
  const list = request?.extra?.moesAssumptions;
  if (!Array.isArray(list)) return undefined;
  const all = list
    .filter((x): x is string => typeof x === "string")
    .map((x) => unmarked(x).replace(/[.;,\s]+$/, ""))
    .filter((x) => x && !saysNothing(x));
  if (!all.length) return undefined;
  // Items of one list ("Market growth: low −5%", "Market growth: high +15%") go back together under their subject.
  const merged: string[] = [];
  for (const item of all) {
    const at = item.indexOf(": ");
    const prev = merged.at(-1);
    if (at > 0 && prev?.startsWith(item.slice(0, at + 2)))
      merged[merged.length - 1] = `${prev}, ${item.slice(at + 2)}`;
    else merged.push(item);
  }
  const items = merged.slice(0, assumptionNotesMax());
  // None is dropped without a word (walk 18 Nov: the card listed four and said nothing of the rest).
  const more =
    merged.length > items.length
      ? fill(moreAssumptions(), { n: String(merged.length - items.length) })
      : "";
  // More than one: the same mark, plural ("Moe's assumptions: base 4%; high 7%."), from the one copy key.
  const one = moesAssumption();
  const prefix = items.length === 1 ? one : one.replace(/\bassumption\b/i, (w) => `${w}s`);
  return `${prefix.trimEnd()} ${items.join("; ")}${more}.`;
}
