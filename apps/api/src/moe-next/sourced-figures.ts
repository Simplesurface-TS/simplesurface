/**
 * A figure Moe hands the Excel maker that he read in a source (walk 11 Nov: the 2024 business-area revenues Moe read
 * in Atlas Copco's Q4 report reached the maker as "Moe's assumptions", with no source). Moe names it; code checks it
 * against what the turn read (the evidence store: this turn's pages and passages, and the passages of the sources read
 * earlier in the chat) and gives back the source as the analyst knows it: its title and page, never an id of ours.
 *
 * The check is on the text, not the figure ledger: a Swedish or French filing groups thousands with a space
 * ("78 259"), and the number is found however it is grouped. A number alone proves little ("4%" is in any annual
 * report), so the words around it must name the same thing: one shared word for a figure of three or more digits, two
 * on the same short stretch (and the same unit) for a small number or a rate.
 */
import { readFigures, type ReadFigure } from "@simplesurface/shared/figures";
import type { EvidenceStore } from "./evidence.js";
import { normUrl } from "@simplesurface/shared";

/** A figure the file takes from a source, as the offer and the maker carry it. */
export type SourcedFigure = {
  /** The figure as Moe passed it: "Compressor Technique 2024 revenue 78,259 MSEK". */
  figure: string;
  /** The source as the analyst knows it: its title. */
  source: string;
  /** The source's address, so the maker is given its text (a web link, or a workspace file's address). */
  url?: string;
  /** The page it is on, when the text is a PDF's ("Page N:" labels). */
  page?: number;
};

/** A source the chat stored (moe_sources): its whole text, for a figure read on an earlier turn. */
export type StoredText = {
  title: string;
  url: string;
  text: string | null;
  /** The session's id of it (moe_sources.source_id): what an earlier answer's citations name. */
  sourceId?: string;
};

/** A sentence an earlier answer wrote with a citation, and the sources it cites (by session source id). */
export type CitedSentence = { text: string; sourceIds: string[] };

/**
 * The sentences the chat's answers cite: each answer's text up to a citation, from the last sentence break before it
 * (a full stop, a line break, a table bar), with the sources the citation names.
 */
export function citedSentences(
  messages: readonly { role: string; segments: readonly unknown[] }[]
): CitedSentence[] {
  const out: CitedSentence[] = [];
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    let text = "";
    for (const raw of m.segments) {
      const seg = raw as { type?: string; text?: unknown; sourceIds?: unknown };
      if (seg.type === "text" && typeof seg.text === "string") text += seg.text;
      else if (seg.type === "cite" && Array.isArray(seg.sourceIds) && seg.sourceIds.length) {
        const end = text.length;
        const from = Math.max(
          text.lastIndexOf(". ", end - 2) + 1,
          text.lastIndexOf("\n", end - 1) + 1,
          text.lastIndexOf("|", end - 1) + 1,
          end - 600,
          0
        );
        const sentence = text.slice(from, end).trim();
        if (sentence)
          out.push({
            text: sentence,
            sourceIds: seg.sourceIds.filter((x): x is string => typeof x === "string"),
          });
      }
    }
  }
  return out;
}

/** The same figure: both a per cent or neither, and the values within the rounding the first shows. */
function sameFigure(a: ReadFigure, b: ReadFigure): boolean {
  if ((a.unit === "%") !== (b.unit === "%")) return false;
  return (
    Math.abs(a.value - b.value) <= Math.max(a.tolerance ?? 0, 1e-9 * Math.max(1, Math.abs(a.value)))
  );
}

/**
 * The source of a clause's figures when an earlier answer of the chat wrote each of them with a citation, and the cited
 * source's stored text holds it (walk 18 Nov: the IEA's 13% growth, Sweden's €13,000 and the UK's £3,760 were cited in
 * the chat, yet the card listed them as Moe's assumptions: a rate needs two of the clause's words beside it, and "IEA"
 * is no word of four letters). The chat citing it is the proof; no word count is asked. Null when one is not so cited.
 */
export function citedSourceOf(
  clause: string,
  cited: readonly CitedSentence[],
  stored: readonly StoredText[]
): SourcedFigure | null {
  const figures = figuresOf(clause);
  if (!figures.length || !cited.length) return null;
  for (const s of stored) {
    if (!s.sourceId || !s.text) continue;
    const mine = cited.filter((c) => c.sourceIds.includes(s.sourceId!));
    if (!mine.length) continue;
    const inSource = readFigures(s.text, { every: true });
    let first: ReadFigure | null = null;
    const all = figures.every((f) => {
      const said = mine.some((c) => figuresOf(c.text).some((g) => sameFigure(f, g)));
      const hit = said ? inSource.find((g) => sameFigure(f, g)) : undefined;
      if (hit) first ??= hit;
      return !!hit;
    });
    if (!all || !first) continue;
    const p = pageAt(s.text, (first as ReadFigure).start);
    return {
      figure: clause,
      source: s.title,
      ...(s.url ? { url: s.url } : {}),
      ...(p ? { page: p } : {}),
    };
  }
  return null;
}

/** A year written alone ("2024"), which names a period, not a figure. */
const isYear = (f: ReadFigure) =>
  f.unit === null &&
  f.scale === 1 &&
  Number.isInteger(f.shown) &&
  f.shown >= 1900 &&
  f.shown <= 2100;

/**
 * A number written as a place in a document ("page 22", "PDF page 22", "p. 22", "pp. 20–22"): it says where a figure
 * is, not what it is (R4, 12 Nov: "printed page 20 (PDF page 22): 2024 revenues MSEK 78 259" — the page numbers were
 * read as figures no source held, and the revenue went on the card as Moe's assumption). Code finds the page itself.
 */
const PLACE_BEFORE = /\b(?:pages?|pp?\.?)\s*(?:\d+\s*[–—-]\s*)?$/i;
const isPlace = (f: ReadFigure, clause: string) =>
  f.unit === null && f.scale === 1 && PLACE_BEFORE.test(clause.slice(0, f.start));

/**
 * The numbers of a clause that are figures, years and page numbers left out. A range's ends count each ("2024 -1,073"
 * reads as a range from 2024: the year goes, the figure stays).
 */
export function figuresOf(clause: string): ReadFigure[] {
  return readFigures(clause, { every: true }).filter((f) => !isYear(f) && !isPlace(f, clause));
}

/** The years a text writes alone ("2025–2029" holds 2025 and 2029), as digits: a period, never a value. */
export function yearsIn(text: string): Set<string> {
  return new Set(
    readFigures(text, { every: true })
      .filter(isYear)
      .map((f) => String(f.shown))
  );
}

/** Group separators a filing may print between digit groups: comma, dot, space, no-break and thin spaces. */
const SEP = "[,.\\u0020\\u00a0\\u2009\\u202f']?";

/** A pattern for a number however its thousands are grouped: 78259 finds "78,259", "78 259" and "78259". */
function numberPattern(f: ReadFigure): RegExp {
  const abs = Math.abs(f.shown);
  const [int, dec] = String(abs).split(".");
  const groups: string[] = [];
  for (let i = int!.length; i > 0; i -= 3) groups.unshift(int!.slice(Math.max(0, i - 3), i));
  const body = groups.join(SEP) + (dec ? `[.,]${dec}` : "");
  return new RegExp(`(?<![\\d.,])${body}(?![\\d]|[.,]\\d)`, "g");
}

const STOP = new Set(
  "the and for with that this from are was were has have had its but not than into over also which while our your their about will would should could year years total base case high low moe's assumption assumptions msek sek usd eur inr million billion thousand crore lakh".split(
    " "
  )
);
/** A word's stem for matching: its first five letters ("revenue" and "revenues" meet). */
const stem = (w: string) => (w.length > 5 ? w.slice(0, 5) : w);
const wordsOf = (text: string): Set<string> =>
  new Set((text.toLowerCase().match(/[\p{L}]{4,}/gu) ?? []).filter((w) => !STOP.has(w)).map(stem));
const shared = (a: Set<string>, b: Set<string>) => [...a].filter((w) => b.has(w)).length;

/** The page a place in a PDF's text is on: the last "Page N:" label before it. */
function pageAt(text: string, at: number): number | undefined {
  let page: number | undefined;
  for (const m of text.slice(0, at).matchAll(/(?:^|\n)\s*Page (\d{1,4}):/g)) page = Number(m[1]);
  return page;
}

type Hit = { at: number; text: string };

/** Where `f` is written in `text` with the clause's words around it, or null. */
function find(text: string, f: ReadFigure, words: Set<string>): Hit | null {
  const small = Math.abs(f.shown) < 100 || f.unit === "%";
  for (const m of text.matchAll(numberPattern(f))) {
    const at = m.index!;
    const after = text.slice(at + m[0].length, at + m[0].length + 4);
    // A rate is the same rate only with its per cent sign.
    if (f.unit === "%" && !/^\s?(?:%|per ?cent)/i.test(after)) continue;
    const around = small
      ? text.slice(Math.max(0, at - 120), at + m[0].length + 40)
      : text.slice(Math.max(0, at - 300), at + m[0].length + 60);
    if (shared(words, wordsOf(around)) >= (small ? 2 : 1)) return { at, text };
  }
  return null;
}

/**
 * The source of a clause's figures, when every figure in it is written in one source the turn read, with the clause's
 * words around it. Null when the clause holds no figure (years alone are none), or one is not found: it is then not a
 * sourced figure, and stays an assumption.
 */
export function sourceOf(
  clause: string,
  ev: EvidenceStore | null | undefined,
  /** The chat's stored sources: a source read on an earlier turn has only a few passages in this turn's store. */
  stored: readonly StoredText[] = []
): SourcedFigure | null {
  const figures = figuresOf(clause);
  if (!figures.length) return null;
  const words = wordsOf(clause);
  if (!words.size) return null;
  const storedOf = (url?: string) =>
    url ? stored.find((t) => normUrl(t.url) === normUrl(url))?.text : undefined;
  // This turn's sources (their pages, else their stored text, and their passages), then the chat's stored ones.
  const candidates: { title: string; url?: string; page: string; passages: string[] }[] = [
    ...(ev?.sources ?? [])
      .filter((s) => s.kind !== "calc" && s.kind !== "image")
      .map((s) => ({
        title: s.title,
        ...(s.url ? { url: s.url } : {}),
        page: ev!.pages[s.id]?.text ?? storedOf(s.url) ?? "",
        passages: ev!.passages.filter((p) => p.sourceId === s.id).map((p) => p.text),
      })),
    ...stored.map((t) => ({ title: t.title, url: t.url, page: t.text ?? "", passages: [] })),
  ];
  for (const s of candidates) {
    const page = s.page;
    const texts = [page, ...s.passages].filter(Boolean);
    let first: Hit | null = null;
    let all = true;
    for (const f of figures) {
      const hit = texts.map((t) => find(t, f, words)).find(Boolean) ?? null;
      if (!hit) {
        all = false;
        break;
      }
      first ??= hit;
    }
    if (!all || !first) continue;
    // A passage's page: where it sits in the whole page, else a label inside it.
    let at = first.at;
    let text = first.text;
    if (text !== page && page) {
      const i = page.indexOf(text.slice(0, 80));
      if (i >= 0) {
        at += i;
        text = page;
      }
    }
    const p = pageAt(text, at);
    return {
      figure: clause,
      source: s.title,
      ...(s.url ? { url: s.url } : {}),
      ...(p ? { page: p } : {}),
    };
  }
  return null;
}

/** "Compressor Technique 78,259 MSEK (Atlas Copco Q4 2024 report, page 3)": how the request names one to the maker. */
export const sourcedLine = (f: SourcedFigure): string =>
  `${f.figure} (${f.source}${f.page ? `, page ${f.page}` : ""})`;
