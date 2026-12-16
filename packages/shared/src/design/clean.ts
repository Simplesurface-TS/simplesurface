/**
 * Slide words as a reader sees them: no markdown link syntax, no citation-mark debris, no word said twice beside a
 * figure. Pure.
 *
 * The material a slide is written from is markdown: a simpledoc cites as "[[10]](https://…)" (filing/engine.ts
 * citeLink), and a sentence cut at the full stop in "www." leaves "[[10]](https://www." (live, 5 Nov). A slide never
 * shows a link or a mark: a figure's source is named by its ref ({R1:n4}, the facts' own citation), never by the words
 * around it. So a link keeps its words (and a ref inside it), a citation link or mark goes whole, and an internal id
 * ("[R1:n4]", "R1.p3") or a year in brackets ("[2024]") is never touched here: ids are the checks' to catch.
 *
 * A text with nothing to clean comes back as it was, byte for byte.
 */

/** A citation link, its address possibly cut off: "[[10]](https://…)", "[\[10\]](…)", "[10](https://…)". */
const CITE_LINK =
  /\[\s*\\?\[\d{1,3}(?:\s*[,–-]\s*\d{1,3})*\\?\]\s*\]\([^()\s]*\)?|\[\d{1,3}(?:\s*[,–-]\s*\d{1,3})*\]\((?:https?:|www\.)[^()\s]*\)?/gi;
/** A link: its words stay ("[IBEF](https://…)" → "IBEF"); an address cut off still ends it ("[IBEF](https://www."). */
const LINK = /\[([^[\]]*)\]\((?:[^()\s]|\([^()\s]*\))*\)?/g;
/** What half a link leaves: "](https://www." after a mark the link pattern could not take whole. */
const LINK_TAIL = /\]\((?:[^()\s]|\([^()\s]*\))*\)?/g;
/** A bare address. */
const ADDRESS = /(?:\bhttps?:\/\/|\bwww\.)[^\s()[\]]*/gi;
/** A citation mark: "[10]", "[1, 2]", "[[10]]", "[10]]", "[^3]". Up to three digits: "[2024]" is a year. */
const MARK = /\\?\[\\?\[?\^?\d{1,3}(?:\s*[,–-]\s*\d{1,3})*\\?\]?\\?\]/g;
/** Brackets a link or a mark left empty: "[]", "[](", "()". */
const EMPTY = /\[\s*\]\(?\)?|\(\s*\)/g;

/**
 * A word said twice right after a figure, with or without a unit between: "14% CAGR CAGR", "USD 5 bn bn",
 * "{R1:n4} CAGR CAGR". The figure is a numeral (typed, or as printed) or a ref token. A repeat anywhere else is the
 * writer's ("had had") and stays. One pattern for the collapse and the check (doubledUnits), so the check never flags
 * what code would not mend.
 */
const DOUBLED_AFTER_FIGURE =
  /((?:\d[\d.,]*\s?%?|\{[^{}]*\})(?:\s?[\p{L}$€£₹¥]+)?\s+)(\p{L}+)\s+\2(?![\p{L}\p{N}])/giu;

/** The words said twice right after a figure in `text` ("CAGR CAGR"), for the doubled-unit check. */
export function doubledAfterFigure(text: string): string[] {
  return [...text.matchAll(DOUBLED_AFTER_FIGURE)].map((m) => m[0].slice(m[1]!.length));
}

/** `text` without link syntax and citation debris, and with a word doubled after a figure said once. */
export function cleanWords(text: string): string {
  const out = text
    .replace(CITE_LINK, "")
    .replace(LINK, "$1")
    .replace(LINK_TAIL, "]")
    .replace(ADDRESS, "")
    .replace(MARK, "")
    .replace(EMPTY, "")
    .replace(DOUBLED_AFTER_FIGURE, "$1$2");
  if (out === text) return text;
  return out
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+([,.;:!?)])/g, "$1")
    .trim();
}

/** Strings of a slide that are data, not words: ids, refs, enums. */
const NOT_WORDS = new Set([
  "from",
  "from_table",
  "facts",
  "ref",
  "calc",
  "of",
  "type",
  "icon",
  "skeleton",
  "tone",
  "growth",
  "impact",
  "rating",
  "trend",
  "direction",
  "picture",
]);

/**
 * Every word of a slide cleaned (cleanWords): headline, takeaways, so-what, notes, findings, and each block's titles,
 * labels, headings, cells and items. Refs, ids and enums are left as they are. A slide with nothing to clean comes back
 * as the same object.
 */
export function cleanSlideWords<T>(slide: T): T {
  let changed = false;
  const walk = (v: unknown, key: string): unknown => {
    if (typeof v === "string") {
      if (NOT_WORDS.has(key)) return v;
      const c = cleanWords(v);
      if (c !== v) changed = true;
      return c;
    }
    if (Array.isArray(v)) return v.map((x) => walk(x, key));
    if (v && typeof v === "object")
      return Object.fromEntries(
        Object.entries(v).map(([k, x]) => [k, NOT_WORDS.has(k) ? x : walk(x, k)])
      );
    return v;
  };
  const out = walk(slide, "") as T;
  return changed ? out : slide;
}
