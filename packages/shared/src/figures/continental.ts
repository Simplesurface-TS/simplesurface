/**
 * A text's number style: continental ("139.500" is 139,500; "46,5" is 46.5) or English ("139,500", "46.5"). Read as
 * English, a German page's "139.500 Heizungs-Wärmepumpen" was 139.5 (18 Nov curation), and a Spanish page's "46,5 %"
 * was 5 % (F2, 18 Nov). The number reader and the figure extractor both use it.
 *
 * The rule, decided once per text, never per number (the words and marks it reads are Bench content, ./styles.ts):
 *   - the numbers lean: a shape only continental writing gives ("1.234,5", "1.234.567", "46,5", "0,125") counts one
 *     way, a shape only English writing gives ("1,234.5", "1,234,567", "46.5", "0.125") the other. "139.500" and
 *     "1,234" are either, and count for neither. A mark in square brackets ("[1,2]") is a citation, not a number;
 *   - the language hints: a style whose cue words make at least `minCues` words, and one word in `wordsPerCue`, is the
 *     text's language (the most cues win; a tie goes to the style listed first);
 *   - the numbers decide when they lean one way by `margin` or more; otherwise the language does. With no language
 *     hint and no lean, the text is English.
 *   - in a continental text a number whose dots all group exactly three digits ("139.500", "1.234.567,8") has its dots
 *     read as group marks and its comma as the decimal point, and a number with one comma and one or two digits after
 *     it ("1,2", "46,57"), or led by "0," ("0,125"), has its comma read as the decimal point;
 *   - everything else is left as written: "2.5" stays 2.5 and "1,234" stays 1,234 (either reading is possible, and the
 *     English one is what the rest of the reader assumes); an English text is never changed.
 * The view keeps the text's length, so every offset still points where it did.
 */
import { numberStyles, type NumberStyle, type NumberStyles } from "./styles.js";

const WORD = /\p{L}+/gu;
/** The most of a text the style reads: a page's opening says how it writes. */
const SAMPLE = 60_000;

/** A text whose numbers alone say it is continental, in no language the table knows: its marks, no scale words. */
export const NUMBERS_ONLY: NumberStyle = Object.freeze({
  name: "Continental",
  group: ["."],
  decimal: ",",
  cues: [],
  letters: "",
  scales: {},
}) as NumberStyle;

/** A run of digits with dots and commas in it, not glued to another digit mark. */
const NUMBER_RUN = /(?<![\d.,])\d+(?:[.,]\d+)+(?![\d]|[.,]\d)/g;
const DOT_GROUPED = /^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/;
const DECIMAL_COMMA = /^(?:\d+,\d{1,2}|0,\d+)$/;

/** Shapes only continental writing gives, and shapes only English writing gives. */
const CONTINENTAL_ONLY = /^(?:\d{1,3}(?:\.\d{3})+,\d+|\d{1,3}(?:\.\d{3}){2,}|\d+,\d{1,2}|0,\d+)$/;
const ENGLISH_ONLY = /^(?:\d{1,3}(?:,\d{3})+\.\d+|\d{1,3}(?:,\d{3}){2,}|\d+\.\d{1,2}|0\.\d+)$/;

/** How far a text's numbers lean continental (positive) or English (negative). */
function numberLean(sample: string): number {
  let lean = 0;
  for (const m of sample.matchAll(NUMBER_RUN)) {
    if (sample[m.index - 1] === "[") continue;
    if (CONTINENTAL_ONLY.test(m[0])) lean++;
    else if (ENGLISH_ONLY.test(m[0])) lean--;
  }
  return lean;
}

type Cues = { byWord: Map<string, number[]>; letters: (RegExp | null)[] };
const cuesMemo = new WeakMap<NumberStyles, Cues>();
const escapeClass = (s: string) => s.replace(/[\\\]^-]/g, "\\$&");

function cuesOf(table: NumberStyles): Cues {
  let c = cuesMemo.get(table);
  if (c) return c;
  c = { byWord: new Map(), letters: [] };
  table.styles.forEach((s, i) => {
    for (const w of s.cues) {
      const k = w.toLowerCase();
      const at = c!.byWord.get(k) ?? [];
      if (!at.includes(i)) at.push(i);
      c!.byWord.set(k, at);
    }
    c!.letters.push(s.letters ? new RegExp(`[${escapeClass(s.letters)}]`, "iu") : null);
  });
  cuesMemo.set(table, c);
  return c;
}

/** The language a text reads as, by its cue words, or null when none says enough. */
function languageOf(sample: string, table: NumberStyles): NumberStyle | null {
  if (!table.styles.length) return null;
  const { byWord, letters } = cuesOf(table);
  const counts = new Array<number>(table.styles.length).fill(0);
  let words = 0;
  for (const m of sample.matchAll(WORD)) {
    words++;
    const w = m[0].toLowerCase();
    const hit = byWord.get(w);
    for (let i = 0; i < counts.length; i++)
      if (hit?.includes(i) || letters[i]?.test(w)) counts[i] = counts[i]! + 1;
  }
  let best = -1;
  for (let i = 0; i < counts.length; i++) if (best < 0 || counts[i]! > counts[best]!) best = i;
  const n = counts[best]!;
  return n >= table.minCues && n * table.wordsPerCue >= words ? table.styles[best]! : null;
}

/**
 * The style `text` writes its numbers in, or null for English (the reader's own). Decided once per text: the caller
 * passes it on to every part it reads.
 */
export function numberStyleOf(text: string): NumberStyle | null {
  if (!/\d[.,]\d/.test(text)) return null;
  const table = numberStyles();
  const sample = text.length > SAMPLE ? text.slice(0, SAMPLE) : text;
  const lean = numberLean(sample);
  const language = languageOf(sample, table);
  if (language) return lean <= -table.margin ? null : language;
  return lean >= table.margin ? NUMBERS_ONLY : null;
}

/** Whether `text` writes its numbers the continental way. */
export function isContinental(text: string): boolean {
  return numberStyleOf(text) !== null;
}

/**
 * `text` with its continental numbers written the English way ("139.500" → "139,500", "1,2" → "1.2"); same length. A
 * style that does not group with dots (French with spaces only) keeps its dotted numbers as written.
 */
export function continentalAsEnglish(
  text: string,
  style: Pick<NumberStyle, "group"> = NUMBERS_ONLY
): string {
  const dots = style.group.includes(".");
  return text.replace(NUMBER_RUN, (n) => {
    if (dots && DOT_GROUPED.test(n)) return n.replace(/[.,]/g, (c) => (c === "." ? "," : "."));
    if (DECIMAL_COMMA.test(n)) return n.replace(",", ".");
    return n;
  });
}
