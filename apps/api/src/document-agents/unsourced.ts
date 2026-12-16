/**
 * A figure a simpledoc marks as having no source ("(no source)", "(to check: …)") is left out of a file made from it
 * (CEO, 19 Oct): the smallest unit that carries it goes, a table row or a sentence. Moe no longer writes these marks
 * (a figure that fails the source check is left out of the simpledoc when it is filed, 22 Oct); this reader stays for
 * a simpledoc filed before then, or one an analyst typed. The other marks ("(estimate)", and the old "(source not
 * read)") are not "no source" cases: they are stripped from the file's words and nothing is counted.
 */

/** A "no source" mark: "(no source)" or "(to check)" / "(to check: why)". */
const UNSOURCED = /\s*\((?:no source|to check(?::[^)\n]*)?)\)/gi;
const HAS_UNSOURCED = /\((?:no source|to check(?::[^)\n]*)?)\)/i;
const SENTENCE = /(?<=[.!?])\s+(?=[A-Z0-9"“(])/;

export type LeftOut = { markdown: string; left: number };

/** The count of "no source" marks in a text. */
const marks = (text: string) => (text.match(UNSOURCED) ?? []).length;

/**
 * `markdown` without the table rows and sentences that carry a "no source" mark; `left` is how many marks (figures)
 * went with them. A line that is nothing else (a heading, a citation list) is never touched.
 */
export function leaveOutUnsourced(markdown: string): LeftOut {
  let left = 0;
  const out: string[] = [];
  for (const line of markdown.split("\n")) {
    if (!HAS_UNSOURCED.test(line)) {
      out.push(line);
      continue;
    }
    // A table row goes whole; a heading is only cleaned of the mark.
    if (/^\s*\|/.test(line)) {
      left += marks(line);
      continue;
    }
    if (/^\s*#{1,6}\s/.test(line)) {
      left += marks(line);
      out.push(line.replace(UNSOURCED, ""));
      continue;
    }
    // A paragraph or list item: the sentences that carry a mark go, the others stay.
    const lead = /^(\s*(?:[-*+]|\d+[.)])\s+)/.exec(line)?.[1] ?? "";
    const body = line.slice(lead.length);
    const kept: string[] = [];
    for (const sentence of body.split(SENTENCE)) {
      if (HAS_UNSOURCED.test(sentence)) left += marks(sentence);
      else kept.push(sentence);
    }
    if (kept.length) out.push(`${lead}${kept.join(" ")}`);
  }
  return { markdown: out.join("\n").replace(/\n{3,}/g, "\n\n"), left };
}
