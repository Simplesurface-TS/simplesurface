/**
 * Numbers grouped with plain spaces ("78 259", "1 234 567", "247 930.5"), as Swedish, French and ESEF reports write
 * them (staging 12 Nov, thread 8fbc4efa: Atlas Copco's "Revenues: MSEK 78 259" was read as "78" and "259", so no
 * filing could ever find 78,259 in the annual report). The reader already reads a no-break, narrow no-break or thin
 * space as a group mark; this turns the plain spaces that group digits into no-break spaces, the text's length kept,
 * so every offset still points where it did. No imports: the number reader and the table cell reader both use it.
 *
 * A space groups digits only where nothing else can be meant:
 *   - a run of numbers one plain space apart ("75 552 78 259") is cut into numbers at each lead of one to three
 *     digits ("75 552" and "78 259"), each group after a lead having exactly three digits; a group with decimals
 *     ends its number;
 *   - a run that holds a lone one-to-three-digit number ("5 10 100", "18 22 2 940", "85 85 1 760") is a list, and
 *     nothing in it is joined;
 *   - a number of four or more digits ("2024 2025"), or with decimals ("25.2"), is never a lead: it stands alone and
 *     breaks nothing around it ("2024 78 259" is a year, then 78,259);
 *   - a run with a number led by 0 ("020 123 456") is a code, and nothing in it is joined;
 *   - a run after a page, note, figure, table, section or item label ("p. 120 121", "Note 12 345") is references;
 *   - a run glued to a letter, a dot or a comma on either side ("A4 100", "1,234 567", "78 259m") is left alone.
 *   - a lead of three digits takes one group at most: "176 771" is 176,771, but "120 340 560" is three columns of
 *     three-digit values pasted side by side, as it always was (a seven-digit "123 456 789" is left as written too).
 */

/** A run of numbers one plain space apart, not glued to a letter, a digit mark or a dot on either side. */
const RUN =
  /(?<![\p{L}\p{N}.,_\u00a0\u202f\u2009])\d+(?:\.\d+)?(?: \d+(?:\.\d+)?)+(?![\p{L}\p{N}]|[.,]\d)/gu;

/** A label right before a run that makes its numbers references: "p.", "pp.", "page", "Note", "Fig.", "Table", "§" … */
const REFERENCE_LEAD =
  /(?:^|[^\p{L}])(?:p{1,2}|pg|pages?|nos?|notes?|figs?|figures?|tables?|ch|chapters?|sec|sections?|items?|vols?|volumes?|art|articles?|§|#)\.?\s*$/iu;

type Num = { tokens: { at: number; text: string }[]; closed: boolean; groups: number };

/** `text` with the plain spaces that group digits made no-break spaces (same length). */
export function joinSpacedGroups(text: string): string {
  if (!/\d \d/.test(text)) return text;
  let out: string[] | null = null;
  for (const m of text.matchAll(RUN)) {
    if (REFERENCE_LEAD.test(text.slice(Math.max(0, m.index - 12), m.index))) continue;
    let at = m.index;
    const nums: Num[] = [];
    let current: Num | null = null;
    let code = false;
    for (const t of m[0].split(" ")) {
      const [whole, decimals] = t.split(".") as [string, string | undefined];
      if (current && !current.closed && whole.length === 3) {
        current.tokens.push({ at, text: t });
        current.groups++;
        if (decimals !== undefined) current.closed = true;
      } else {
        // A number led by 0 ("020 123 456") makes the run a code: nothing in it is joined.
        if (/^0\d/.test(whole)) code = true;
        const lead = /^[1-9]\d{0,2}$/.test(whole) && decimals === undefined;
        current = { tokens: [{ at, text: t }], closed: !lead, groups: 0 };
        nums.push(current);
      }
      at += t.length + 1;
    }
    if (code) continue;
    // A lone short number among them: a list, not grouped digits.
    if (nums.some((n) => n.groups === 0 && !n.closed)) continue;
    // Three or more three-digit numbers in a row ("Revenue 120 340 560") are columns pasted side by side.
    if (nums.some((n) => n.tokens[0]!.text.length === 3 && n.groups >= 2)) continue;
    for (const n of nums) {
      if (!n.groups) continue;
      out ??= text.split("");
      for (const tok of n.tokens.slice(1)) out[tok.at - 1] = "\u00a0";
    }
  }
  return out ? out.join("") : text;
}
