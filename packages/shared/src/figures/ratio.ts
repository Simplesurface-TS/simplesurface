/**
 * Ratio words checked against the figures beside them: "doubled", "tripling", "halved", "3-fold", "2.5x",
 * "three times as high", "twice as large". Lifted from the slide maker's claim check (slide-maker/claims.ts) and
 * widened; the slide maker keeps its own wrapper. A word is in doubt when the figures in its sentence have no pair
 * whose ratio is within 15% of what the word says, or when the sentence has no two figures to check it against.
 * Pure: no model, no source.
 */
import { readFigures } from "./read.js";

export type RatioDoubt = {
  /** The ratio word as written ("doubled", "three times as"). */
  word: string;
  /** Its span in the text checked. */
  start: number;
  end: number;
  /** What the word says the ratio is (2 for "doubled", 3 for "tripling", 0.5 never: a fall is its inverse). */
  says: number;
  /** The ratio nearest to it among the sentence's figures, larger over smaller; null when there are no two. */
  ratio: number | null;
  why: "off" | "no_figures";
  /** The sentence the word is in. */
  sentence: string;
};

const NUMBER_WORDS: Record<string, number> = {
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  twelve: 12,
};
const NUMBER_WORD_RE = Object.keys(NUMBER_WORDS).join("|");

/** How far a ratio may be from the word's, as a share of it. */
const BAND = 0.15;

type Word = { re: RegExp; says: (m: RegExpExecArray) => number; atLeast?: true };

const WORDS: Word[] = [
  // "more than doubled" and "more than twice the" are two times or more.
  {
    re: /\b(?:more than|over|at least) (?:doubled|doubling|twice (?:as|the))\b/gi,
    says: () => 2,
    atLeast: true,
  },
  { re: /\b(?:doubled|doubling|doubles|two-?fold|twice as|twice the)\b/gi, says: () => 2 },
  {
    re: /\b(?:tripled|tripling|triples|trebled|trebling|trebles|three-?fold|thrice)\b/gi,
    says: () => 3,
  },
  { re: /\b(?:quadrupled|quadrupling|quadruples|four-?fold)\b/gi, says: () => 4 },
  { re: /\b(?:halved|halving|halves)\b/gi, says: () => 2 },
  { re: /\bhalf as (?:much|many|large|big|high|fast)\b/gi, says: () => 2 },
  // "5-fold", "2.5 fold"
  { re: /\b(\d+(?:\.\d+)?)[- ]?fold\b/gi, says: (m) => Number(m[1]) },
  // "3.5x", "10×" (glued)
  { re: /(?<![\w.])(\d+(?:\.\d+)?)\s?[x×](?![a-z\d])/gi, says: (m) => Number(m[1]) },
  // "3 times", "three times", "2.5 times as"
  { re: /\b(\d+(?:\.\d+)?)\s+times\b/gi, says: (m) => Number(m[1]) },
  {
    re: new RegExp(`\\b(${NUMBER_WORD_RE})\\s+times\\b`, "gi"),
    says: (m) => NUMBER_WORDS[m[1]!.toLowerCase()]!,
  },
];

/** Sentences of `text`: split at a stop before a capital or an opening bracket, and at line breaks. */
function sentences(text: string): { text: string; start: number }[] {
  const out: { text: string; start: number }[] = [];
  const cut = /(?<=[.!?])\s+(?=[A-Z("“])|\n+/g;
  let from = 0;
  for (const m of text.matchAll(cut)) {
    out.push({ text: text.slice(from, m.index), start: from });
    from = m.index + m[0].length;
  }
  out.push({ text: text.slice(from), start: from });
  return out.filter((s) => s.text.trim());
}

const BLANK = (s: string) => " ".repeat(s.length);

/**
 * Two figures compare only like with like: a rate with a rate ("9.5% against 4%"), a size with a size, a count with a
 * count. A size beside a rate ("a market of 9,000 crore growing 9.5%") is no pair, and neither is a bare number beside
 * a rate.
 */
function sameKind(a: string | null, b: string | null): boolean {
  if (a === b) return true;
  if (a === "%" || b === "%") return false;
  return a === null || b === null;
}

/** The ratio words in `text` that the figures beside them do not bear out. */
export function ratioWordDoubts(text: string): RatioDoubt[] {
  const out: RatioDoubt[] = [];
  for (const s of sentences(text)) {
    // Every ratio word in the sentence, longer spellings first so "more than doubled" is not also "doubled".
    const found: { word: string; start: number; end: number; says: number; atLeast: boolean }[] =
      [];
    let rest = s.text;
    for (const w of WORDS) {
      for (const m of rest.matchAll(w.re)) {
        const says = w.says(m as RegExpExecArray);
        if (!(says > 1)) continue;
        found.push({
          word: m[0],
          start: s.start + m.index,
          end: s.start + m.index + m[0].length,
          says,
          atLeast: !!w.atLeast,
        });
      }
      rest = rest.replace(w.re, BLANK);
    }
    if (!found.length) continue;
    // The figures, with the ratio words blanked out so "2.5 times" is not a figure.
    let masked = s.text;
    for (const f of found)
      masked = masked.slice(0, f.start - s.start) + BLANK(f.word) + masked.slice(f.end - s.start);
    // Every number counts here ("from 80 to 41 stores" reads as a range, both ends count), except a bare year and a multiple.
    const figs = readFigures(masked, { every: true }).filter(
      (f) =>
        f.unit !== "x" &&
        f.unit !== "pp" &&
        f.value !== 0 &&
        !(f.unit === null && f.scale === 1 && /^(?:19|20)\d{2}$/.test(String(Math.abs(f.shown))))
    );
    const ratios: number[] = [];
    for (let i = 0; i < figs.length; i++)
      for (let j = i + 1; j < figs.length; j++) {
        const a = figs[i]!;
        const b = figs[j]!;
        if (!sameKind(a.unit, b.unit)) continue;
        const [hi, lo] = Math.abs(a.value) >= Math.abs(b.value) ? [a, b] : [b, a];
        if (Math.sign(hi.value) !== Math.sign(lo.value)) continue;
        ratios.push(Math.abs(hi.value) / Math.abs(lo.value));
      }
    for (const f of found) {
      const sentence = s.text.trim();
      if (!ratios.length) {
        out.push({
          word: f.word,
          start: f.start,
          end: f.end,
          says: f.says,
          ratio: null,
          why: "no_figures",
          sentence,
        });
        continue;
      }
      const lo = f.says * (1 - BAND);
      const hi = f.atLeast ? Number.POSITIVE_INFINITY : f.says * (1 + BAND);
      const ok = ratios.some((r) => r >= lo && r <= hi);
      if (ok) continue;
      const nearest = ratios.reduce((best, r) =>
        Math.abs(r - f.says) < Math.abs(best - f.says) ? r : best
      );
      out.push({
        word: f.word,
        start: f.start,
        end: f.end,
        says: f.says,
        ratio: nearest,
        why: "off",
        sentence,
      });
    }
  }
  return out;
}
