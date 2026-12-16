/**
 * One unit on a chart (DESIGN-LIBRARY §2.5). Pure.
 *
 * Code prints a chart's unit line from its numbers ("USD million, 2025–2031"). The model often
 * writes the unit into the block's title as well ("India EV charging market value, USD million"),
 * so the chart stated it twice; and where the numbers' own unit was incomplete, the title was the
 * only place a currency or a unit word stood ("Latest-year revenue, PKR billion" over "billion").
 *
 * `reconcileHeader` leaves the title naming what is plotted and states the unit once, on the unit
 * line. It only moves words the title already ends with; it never changes a number, and a title
 * it cannot read for certain is left exactly as written.
 */

import { CURRENCY_ISO } from "../report-numbers/index.js";
import { dateOrder } from "./resolve.js";

const SCALES: Record<string, string> = {
  thousand: "thousand",
  lakh: "lakh",
  lakhs: "lakh",
  million: "million",
  mn: "million",
  crore: "crore",
  crores: "crore",
  billion: "billion",
  bn: "billion",
  trillion: "trillion",
};
/** Words that name what is counted and nothing else. */
const MEASURE = /^(?:units?|tons?|tonnes?|kg|kt|mt|mw|gw|kwh|mwh|gwh|twh)$/i;
const PERCENT = /^(?:%|percent)$/i;

interface UnitLine {
  currency: string | null;
  scale: string | null;
  /** "tons", "%", "% of total", "percentage points". */
  unit: string;
  when: string;
}

const isPeriod = (text: string): boolean => {
  const t = text.trim();
  if (dateOrder(t) !== null) return true;
  const range = /^(.+?)\s?[–-]\s?(.+)$/.exec(t);
  return !!range && dateOrder(range[1]!) !== null && dateOrder(range[2]!) !== null;
};

function readUnitLine(line: string): UnitLine {
  const at = line.lastIndexOf(", ");
  const tail = at >= 0 ? line.slice(at + 2) : "";
  const when = tail && isPeriod(tail) ? tail : "";
  const words = (when ? line.slice(0, at) : line).split(/\s+/).filter(Boolean);
  const out: UnitLine = { currency: null, scale: null, unit: "", when };
  if (words[0] && Object.values(CURRENCY_ISO).includes(words[0])) out.currency = words.shift()!;
  if (words[0] && SCALES[words[0].toLowerCase()]) out.scale = words.shift()!;
  out.unit = words.join(" ");
  return out;
}

const percentLine = (u: UnitLine) => /^(?:%|percentage points)/.test(u.unit);
const sameWord = (a: string, b: string) =>
  a.toLowerCase().replace(/s$/, "") === b.toLowerCase().replace(/s$/, "");

/**
 * The title's trailing unit segment taken into the unit line. Returns false when the segment is
 * not only a unit (another word in it), or says something the line contradicts.
 */
function take(segment: string, u: UnitLine): boolean {
  if (isPeriod(segment)) {
    const when = segment.trim();
    const norm = (s: string) => s.replace(/\s?[–-]\s?/g, "–");
    if (u.when && norm(u.when) !== norm(when)) return false;
    if (!u.when) u.when = when;
    return true;
  }
  const next: UnitLine = { ...u };
  const words = segment
    .replace(/\bper ?cent\b/gi, "%")
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return false;
  for (const w of words) {
    const currency = CURRENCY_ISO[w.toLowerCase()];
    const scale = SCALES[w.toLowerCase()];
    if (PERCENT.test(w)) {
      // A per cent is the whole unit: nothing else may already stand on the line.
      if (!percentLine(next) && (next.currency || next.scale || next.unit)) return false;
      if (!next.unit) next.unit = "%";
    } else if (percentLine(next)) return false;
    else if (currency) {
      // Money is not also a count of something: a line that names what is counted is not money.
      if ((next.currency && next.currency !== currency) || next.unit) return false;
      next.currency = currency;
    } else if (scale) {
      // The labels are in the line's scale when it has one (code scaled them): it stands. With
      // none on the line the labels are the numbers as written, and the title's scale is theirs
      // ("Market Size (US$ M)" read as plain USD: the title alone said "million").
      if (!next.scale) next.scale = scale;
    } else if (MEASURE.test(w)) {
      if ((next.unit && !sameWord(next.unit, w)) || next.currency) return false;
      if (!next.unit) next.unit = w;
    } else return false;
  }
  Object.assign(u, next);
  return true;
}

/** A chart's title and unit line with the unit stated once, on the unit line. */
export function reconcileHeader(title: string, unit: string): { title: string; unit: string } {
  const u = readUnitLine(unit);
  let kept = title.trimEnd();
  for (;;) {
    // The last segment: after the last comma, or a closing bracket group ("… (USD million)").
    const bracket = /\s*\(([^()]*)\)$/.exec(kept);
    const comma = kept.lastIndexOf(",");
    const at = bracket ? bracket.index : comma;
    if (at <= 0) break;
    const segment = bracket ? bracket[1]! : kept.slice(comma + 1);
    const rest = kept.slice(0, at).trimEnd();
    if (rest.split(/\s+/).filter(Boolean).length < 2) break;
    if (!take(segment, u)) break;
    kept = rest;
  }
  if (kept === title.trimEnd()) return { title, unit };
  const head = [u.currency, u.scale, u.unit].filter(Boolean).join(" ");
  return { title: kept, unit: [head, u.when].filter(Boolean).join(", ") };
}
