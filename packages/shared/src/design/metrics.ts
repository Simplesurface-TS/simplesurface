/**
 * Measuring and wrapping slide text with Arial's advance widths (Liberation Sans, the same widths;
 * Arimo on screen is the same design). Pure and deterministic: no DOM, no font files at run time.
 *
 * A line's width is the sum of its characters' advances at the size, with no kerning (PowerPoint
 * does not kern unless asked; the screen slides turn kerning off). Wrapping is greedy, as both
 * PowerPoint and the browser wrap: a line takes words while they fit; it may break at a space or
 * after a hyphen or dash; a space at the end of a line takes no room. A run marked `keep` (a
 * number as written, "USD 106.08 billion") never breaks inside: its spaces become no-break spaces,
 * which PowerPoint also keeps together.
 *
 * The slide theme names the font (skill:design/theme/SKILL.md, DesignPalette.font). Each font the theme's guidance
 * lists has a width table here (apps/api/scripts/design-font-metrics.mjs writes them); a layout measures with its
 * font's table (`withFont`, set by the layout entry points). A font with no table is measured with Arial's widths: a
 * sizing default, not a check; the bench's sample deck shows how such a font sets.
 */

// The attribute is required by plain Node ESM (the API runs the built dist with `node`).
import arialMetrics from "./fonts/liberation-sans.json" with { type: "json" };
import calibriMetrics from "./fonts/carlito.json" with { type: "json" };
import georgiaMetrics from "./fonts/gelasio.json" with { type: "json" };
import timesMetrics from "./fonts/times-new-roman.json" with { type: "json" };
import geistMetrics from "./fonts/geist.json" with { type: "json" };
import plexMonoMetrics from "./fonts/ibm-plex-mono.json" with { type: "json" };
// G2: the other bundled fonts the slide kit may pick (simpleslides only).
import interMetrics from "./fonts/inter.json" with { type: "json" };
import plexSansMetrics from "./fonts/ibm-plex-sans.json" with { type: "json" };
import arimoMetrics from "./fonts/arimo.json" with { type: "json" };
import newsreaderMetrics from "./fonts/newsreader.json" with { type: "json" };
import jetbrainsMonoMetrics from "./fonts/jetbrains-mono.json" with { type: "json" };
// The look registry (apps/api/scripts/font-registry.mjs): serif, then sans.
import sourceSerif4Metrics from "./fonts/source-serif-4.json" with { type: "json" };
import frauncesMetrics from "./fonts/fraunces.json" with { type: "json" };
import playfairDisplayMetrics from "./fonts/playfair-display.json" with { type: "json" };
import libreCaslonTextMetrics from "./fonts/libre-caslon-text.json" with { type: "json" };
import ebGaramondMetrics from "./fonts/eb-garamond.json" with { type: "json" };
import loraMetrics from "./fonts/lora.json" with { type: "json" };
import merriweatherMetrics from "./fonts/merriweather.json" with { type: "json" };
import manropeMetrics from "./fonts/manrope.json" with { type: "json" };
import dmSansMetrics from "./fonts/dm-sans.json" with { type: "json" };
import workSansMetrics from "./fonts/work-sans.json" with { type: "json" };
import spaceGroteskMetrics from "./fonts/space-grotesk.json" with { type: "json" };
import publicSansMetrics from "./fonts/public-sans.json" with { type: "json" };
import archivoMetrics from "./fonts/archivo.json" with { type: "json" };

interface Metrics {
  unitsPerEm: number;
  regular: Record<string, number>;
  bold: Record<string, number>;
  /** A table per weight ("300", "400", "600") for a font a page embeds at several (the simpleslides house fonts). */
  weights?: Record<string, Record<string, number>>;
  /** A table per extra weight ("500", "900"): weights only a deck that asks for them embeds (font-registry.mjs `extra`). */
  extra?: Record<string, Record<string, number>>;
  missing: string[];
}

/** The font slides use when the theme names none. */
export const DEFAULT_SLIDE_FONT = "Arial";

const ARIAL = arialMetrics as Metrics;
/** Width tables by font name as the theme writes it, matched without regard to case. */
const TABLES: ReadonlyMap<string, Metrics> = new Map([
  ["arial", ARIAL],
  ["calibri", calibriMetrics as Metrics],
  ["georgia", georgiaMetrics as Metrics],
  ["times new roman", timesMetrics as Metrics],
]);
/**
 * The simpleslides house fonts, embedded in its frame: measured by measureIn only. They are not in TABLES, so a .pptx
 * (a template naming Geist, say) measures exactly as before: hasWidthTable and withFont never see them (review).
 */
const HOUSE: ReadonlyMap<string, Metrics> = new Map([
  ["geist", geistMetrics as Metrics],
  ["ibm plex mono", plexMonoMetrics as Metrics],
  ["inter", interMetrics as Metrics],
  ["ibm plex sans", plexSansMetrics as Metrics],
  ["arimo", arimoMetrics as Metrics],
  ["newsreader", newsreaderMetrics as Metrics],
  ["jetbrains mono", jetbrainsMonoMetrics as Metrics],
  ["source serif 4", sourceSerif4Metrics as Metrics],
  ["fraunces", frauncesMetrics as Metrics],
  ["playfair display", playfairDisplayMetrics as Metrics],
  ["libre caslon text", libreCaslonTextMetrics as Metrics],
  ["eb garamond", ebGaramondMetrics as Metrics],
  ["lora", loraMetrics as Metrics],
  ["merriweather", merriweatherMetrics as Metrics],
  ["manrope", manropeMetrics as Metrics],
  ["dm sans", dmSansMetrics as Metrics],
  ["work sans", workSansMetrics as Metrics],
  ["space grotesk", spaceGroteskMetrics as Metrics],
  ["public sans", publicSansMetrics as Metrics],
  ["archivo", archivoMetrics as Metrics],
]);
/** The simpleslides house fonts by name, as written: the font registry the slide kit and the looks pick from. */
export const HOUSE_FONTS: readonly string[] = [
  "Geist",
  "IBM Plex Mono",
  "Inter",
  "IBM Plex Sans",
  "Arimo",
  "Newsreader",
  "JetBrains Mono",
  "Source Serif 4",
  "Fraunces",
  "Playfair Display",
  "Libre Caslon Text",
  "EB Garamond",
  "Lora",
  "Merriweather",
  "Manrope",
  "DM Sans",
  "Work Sans",
  "Space Grotesk",
  "Public Sans",
  "Archivo",
];
/** The fonts that have a width table (the theme's guidance lists these). */
export const MEASURED_FONTS: readonly string[] = ["Arial", "Calibri", "Georgia", "Times New Roman"];

/** True when `font` has a width table of its own (else it is measured with Arial's). */
export function hasWidthTable(font: string | undefined): boolean {
  return TABLES.has((font ?? DEFAULT_SLIDE_FONT).trim().toLowerCase());
}

/** The table text is measured with now: Arial's, or the layout's font's inside `withFont`. */
let M: Metrics = ARIAL;

/**
 * Runs `fn` measuring with `font`'s widths (Arial's when it has no table), then puts the table before back. Layout is
 * synchronous, so one layout's measuring never mixes with another's.
 */
export function withFont<T>(font: string | undefined, fn: () => T): T {
  const before = M;
  M = TABLES.get((font ?? DEFAULT_SLIDE_FONT).trim().toLowerCase()) ?? ARIAL;
  try {
    return fn();
  } finally {
    M = before;
  }
}

const NBSP = " ";

function advance(ch: string, bold: boolean): number {
  const table = bold ? M.bold : M.regular;
  const w = table[ch];
  if (w !== undefined) return w;
  // A character the font lacks: a digit's width (₹ is a digit's width in Arial); anything else an M's.
  const digit = M.regular["0"]!;
  if (ch === "₹" || /\p{Nd}/u.test(ch)) return digit;
  return table.M ?? digit;
}

/** Width in points of `text` at `size`, regular or bold. */
export function measure(text: string, size: number, bold = false): number {
  let units = 0;
  for (const ch of text) units += advance(ch, bold);
  return (units * size) / M.unitsPerEm;
}

/**
 * The weight the browser draws `weight` at, of those a page embeds (CSS Fonts 4 §5.2): from 400 to 500, up to 500 then
 * down then up; below 400, down then up; above 500, up then down.
 */
function cssMatch(weight: number, have: readonly number[]): number | undefined {
  if (have.includes(weight)) return weight;
  const up = have.filter((w) => w > weight).sort((a, z) => a - z);
  const down = have.filter((w) => w < weight).sort((a, z) => z - a);
  if (weight >= 400 && weight <= 500) return up.find((w) => w <= 500) ?? down[0] ?? up[0];
  return weight < 400 ? (down[0] ?? up[0]) : (up[0] ?? down[0]);
}

/**
 * Width of `text` in `font` at `size` and CSS `weight`, with no state (a page mixes fonts run by run): the font's table
 * for the nearest weight it has, else its bold from 600 up and its regular below. A font with no table is Arial.
 * `embedded`: the weights the page embeds the font at. When it holds any weight the font has a table for, the table is
 * the one the browser picks from exactly those weights (cssMatch: a 500 on a face embedded at 300/400/600 is drawn at
 * 400). Unknown, or none of them: the nearest house weight (a tie: the heavier), and the extra weights don't count.
 */
export function measureIn(
  font: string | undefined,
  text: string,
  size: number,
  weight = 400,
  embedded?: ReadonlySet<number>
): number {
  const name = (font ?? DEFAULT_SLIDE_FONT).trim().toLowerCase();
  const m = HOUSE.get(name) ?? TABLES.get(name) ?? ARIAL;
  let table = weight >= 600 ? m.bold : m.regular;
  if (m.weights) {
    const tables: Record<string, Record<string, number>> = { ...m.weights, ...m.extra };
    const have = Object.keys(tables)
      .map(Number)
      .filter((w) => embedded?.has(w));
    const near = have.length
      ? cssMatch(weight, have)
      : Object.keys(m.weights)
          .map(Number)
          .sort((a, z) => Math.abs(a - weight) - Math.abs(z - weight) || z - a)[0];
    if (near !== undefined) table = tables[String(near)]!;
  }
  const digit = m.regular["0"]!;
  let units = 0;
  for (const ch of text) {
    const w = table[ch];
    units += w !== undefined ? w : ch === "₹" || /\p{Nd}/u.test(ch) ? digit : (table.M ?? digit);
  }
  return (units * size) / m.unitsPerEm;
}

/** A piece of styled text: bold or not, and the rest carried through untouched (colour, a number). */
export interface RunIn<T = unknown> {
  text: string;
  bold?: boolean;
  /** Never break inside (a number as written). */
  keep?: boolean;
  data?: T;
}

export interface RunOut<T = unknown> {
  text: string;
  bold: boolean;
  data?: T;
}

export interface WrappedLine<T = unknown> {
  runs: RunOut<T>[];
  /** Width in points, trailing space excluded. */
  width: number;
}

interface Atom<T> {
  text: string;
  bold: boolean;
  data?: T;
  /** Index of the run it came from (atoms of one run merge back into one run on a line). */
  run: number;
}

/** A word: atoms with no break between them, and whether a space follows it. */
interface Word<T> {
  atoms: Atom<T>[];
  width: number;
  spaceAfter: boolean;
  /** The space's width (the style of the character that made it). */
  spaceWidth: number;
}

/** Break after a hyphen or dash that sits between two word characters ("mid-market", "2026–31"). */
const BREAK_AFTER = /[-–—]/;

function wordsOf<T>(runs: readonly RunIn<T>[], size: number): Word<T>[] {
  const words: Word<T>[] = [];
  let cur: Word<T> = { atoms: [], width: 0, spaceAfter: false, spaceWidth: 0 };
  const flush = (spaceAfter: boolean, spaceWidth: number) => {
    if (cur.atoms.length) {
      cur.spaceAfter = spaceAfter;
      cur.spaceWidth = spaceWidth;
      words.push(cur);
    } else if (spaceAfter && words.length) {
      // Two spaces in a row count once.
      words[words.length - 1]!.spaceAfter = true;
    }
    cur = { atoms: [], width: 0, spaceAfter: false, spaceWidth: 0 };
  };
  const push = (text: string, run: number, r: RunIn<T>) => {
    if (!text) return;
    const bold = !!r.bold;
    const last = cur.atoms[cur.atoms.length - 1];
    if (last && last.run === run) last.text += text;
    else cur.atoms.push({ text, bold, data: r.data, run });
    cur.width += measure(text, size, bold);
  };
  runs.forEach((r, ri) => {
    const text = (r.keep ? r.text.replace(/ /g, NBSP) : r.text).replace(/\s*\n\s*/g, " ");
    let buf = "";
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]!;
      if (ch === " " || ch === "\t") {
        push(buf, ri, r);
        buf = "";
        flush(true, measure(" ", size, !!r.bold));
        continue;
      }
      buf += ch;
      const next = text[i + 1];
      if (!r.keep && BREAK_AFTER.test(ch) && next && /[\p{L}\p{N}]/u.test(next) && buf.length > 1) {
        push(buf, ri, r);
        buf = "";
        flush(false, 0);
      }
    }
    push(buf, ri, r);
  });
  flush(false, 0);
  return words;
}

function lineOf<T>(words: Word<T>[]): WrappedLine<T> {
  const runs: RunOut<T>[] = [];
  let width = 0;
  words.forEach((w, wi) => {
    const last = wi === words.length - 1;
    w.atoms.forEach((a, ai) => {
      const space = !last && w.spaceAfter && ai === w.atoms.length - 1 ? " " : "";
      const prev = runs[runs.length - 1];
      if (prev && prev.bold === a.bold && prev.data === a.data) prev.text += a.text + space;
      else
        runs.push({
          text: a.text + space,
          bold: a.bold,
          ...(a.data !== undefined ? { data: a.data } : {}),
        });
    });
    width += w.width + (!last && w.spaceAfter ? w.spaceWidth : 0);
  });
  return { runs, width: +width.toFixed(2) };
}

/** Greedy wrap of styled runs into lines no wider than `maxWidth` points. */
export function wrapRuns<T>(
  runs: readonly RunIn<T>[],
  maxWidth: number,
  size: number
): WrappedLine<T>[] {
  const words = wordsOf(runs, size);
  const lines: Word<T>[][] = [];
  let cur: Word<T>[] = [];
  let width = 0;
  for (const w of words) {
    if (!cur.length) {
      cur.push(w);
      width = w.width;
      continue;
    }
    const prev = cur[cur.length - 1]!;
    const add = (prev.spaceAfter ? prev.spaceWidth : 0) + w.width;
    // A little tolerance: both renderers lay text out in fractional units.
    if (width + add <= maxWidth + 0.01) {
      cur.push(w);
      width += add;
    } else {
      lines.push(cur);
      cur = [w];
      width = w.width;
    }
  }
  if (cur.length) lines.push(cur);
  return lines.map(lineOf);
}

/** Plain text wrapped at one style. */
export function wrapText(text: string, maxWidth: number, size: number, bold = false): string[] {
  return wrapRuns([{ text, bold }], maxWidth, size).map((l) => l.runs.map((r) => r.text).join(""));
}

/** How many lines `text` takes. */
export function lineCount(text: string, maxWidth: number, size: number, bold = false): number {
  return wrapRuns([{ text, bold }], maxWidth, size).length;
}

/** The characters code measures as a digit because Arial has no glyph for them. */
export const MEASURED_AS_DIGIT: readonly string[] = ARIAL.missing;
