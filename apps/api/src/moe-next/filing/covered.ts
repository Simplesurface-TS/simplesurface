/**
 * A sentence that states a figure and carries no citation of its own is left out of a simpledoc (figure-check.ts,
 * put-in-report.ts prepareContent): a nearby mark never sources it on one number's say-so (PR 1073 review, M1: the
 * page's 3.88% is Brent's move, not Wipro's revenue). Two readings keep such a sentence, each on more than a single
 * coinciding number, and each writes the citation onto it so the simpledoc shows where it comes from:
 *
 *   - fingerprinted: the mark that closes its line (cite.ts coveringMark) cites a source that states every figure the
 *     sentence states (at least {@link FINGERPRINT_FIGURES} different ones, one of them an amount or a number of four
 *     or more digits, never per cents alone), all within one stretch of that source
 *     ({@link FINGERPRINT_SPAN} characters, about one sentence or table row). Staging 12 Nov, thread 152cf6dd: "Vacuum
 *     Technique's orders received rose 3% to MSEK 36,629 in 2024, from MSEK 35,723 in 2023. Organic order growth was
 *     2% … −1% [S1.7]." against the report's "Orders received 36 629 35 723 3%". One number, or numbers scattered
 *     over the page, never sources a sentence.
 *   - restated: every figure it states is one the same text states with a citation of its own, and each is a figure
 *     that does not coincide by chance: an amount in a currency or a scale, or a number of four or more digits ("MSEK
 *     78,259" above the table row that cites it). A per cent, a ratio or a small count is never carried this way.
 *
 * Either way the cited source's ledger still checks each figure in the sentence, as for any marked sentence.
 */
import { backs, sameValue, type Figure, type SourceFigures } from "../numbers.js";
import { asWritten } from "../figures-ledger.js";
import { coveringMark } from "../cite.js";
import { mapUnits, sourceable } from "../update/guards.js";

/** Different figures a sentence must state for its closing mark's source to fingerprint it. */
const FINGERPRINT_FIGURES = 2;
/** The stretch of the source (characters) that must hold them all: a sentence or a table row, about. */
export const FINGERPRINT_SPAN = 240;

/** A figure as written and, for a table cell, its bare digits. */
const readingsOf = (f: Figure): Figure[] => {
  const bare = asWritten(f);
  return bare ? [f, bare] : [f];
};

/**
 * The citations of the mark that covers a sentence with none of its own: the first run of marks after it on its line
 * (cite.ts coveringMark), read by `citesOf`. Empty when its line has none after it.
 */
export function coveringCites(
  markdown: string,
  unitEnd: number,
  marks: RegExp,
  citesOf: (text: string) => number[]
): number[] {
  const run = coveringMark(markdown, unitEnd, marks);
  return run ? [...new Set(citesOf(run))] : [];
}

/**
 * True when one of `ledgers` states every figure of `figures` worth a source (at least FINGERPRINT_FIGURES different
 * values), all within FINGERPRINT_SPAN characters of each other.
 */
export function fingerprinted(
  figures: readonly Figure[],
  ledgers: readonly SourceFigures[],
  matches: (claim: Figure, source: Figure) => boolean = backs
): boolean {
  const worth = figures.filter(sourceable);
  if (new Set(worth.map((f) => `${f.value}|${f.unit ?? ""}`)).size < FINGERPRINT_FIGURES)
    return false;
  // Per cents and small counts coincide too easily, even two at once ("Infosys cut 7% of jobs and raised pay 12%"
  // against a page that says "inflation was 12% and GDP grew 7%"): at least one figure must be distinctive.
  if (!worth.some(distinctive)) return false;
  for (const ledger of ledgers) {
    const at = worth.map((f) =>
      ledger.figures.filter((s) => readingsOf(f).some((r) => matches(r, s))).map((s) => s.at)
    );
    if (at.some((xs) => !xs.length)) continue;
    // A window that starts at one of the places and holds a place of every figure.
    for (const start of at.flat())
      if (at.every((xs) => xs.some((x) => x >= start && x <= start + FINGERPRINT_SPAN)))
        return true;
  }
  return false;
}

/** A figure that does not coincide by chance: an amount in a currency or a scale, or a number of 4+ digits. */
function distinctive(f: Figure): boolean {
  if (f.range || f.unit === "%" || f.unit === "pp" || f.unit === "x") return false;
  if (f.scale > 1 || f.unit !== null) return true;
  return String(Math.trunc(Math.abs(f.shown))).length >= 4;
}

/**
 * The citations a sentence takes when every figure it states (`figures`, each worth a source) is one the same text
 * states in a sentence or row with its own citation (`marked`: those figures with their citations): the union of
 * theirs. Empty when one is not, or one could coincide by chance (`distinctive`).
 */
export function restatedCites(
  figures: readonly Figure[],
  marked: readonly { figure: Figure; cites: number[] }[]
): number[] {
  const worth = figures.filter(sourceable);
  if (!worth.length || !worth.every(distinctive)) return [];
  const out = new Set<number>();
  for (const f of worth) {
    const hits = marked.filter((m) => m.figure.unit === f.unit && sameValue(f, m.figure));
    if (!hits.length) return [];
    for (const h of hits) for (const n of h.cites) out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

/** Where a sentence's citation goes: before its closing full stop ("… in 2023 [2]."). */
export function markAt(unit: string): number {
  const stop = /([.!?]["”’)*_]*)?\s*$/.exec(unit)!;
  return unit.slice(0, stop.index).trimEnd().length;
}

/**
 * The figures of `markdown`'s sentences and table rows that carry a citation of their own (`citesOf` reads it), each
 * with that citation: what a restated figure takes. `claims` are the text's figures as records (figuresInUnits).
 */
export function markedFigures(
  markdown: string,
  claims: readonly Figure[],
  citesOf: (text: string) => number[]
): { figure: Figure; cites: number[] }[] {
  const out: { figure: Figure; cites: number[] }[] = [];
  let cursor = 0;
  mapUnits(markdown, (unit, _kind, row) => {
    const at = markdown.indexOf(unit, cursor);
    if (at >= 0) cursor = at + unit.length;
    if (row?.header || at < 0) return undefined;
    const cites = citesOf(unit);
    if (!cites.length) return undefined;
    for (const f of claims)
      if (f.at >= at && f.end <= at + unit.length) out.push({ figure: f, cites });
    return undefined;
  });
  return out;
}
