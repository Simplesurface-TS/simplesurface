/**
 * A simpledoc is never its own source (staging 12 Nov, thread 152cf6dd: a table filed into a simpledoc cited that
 * simpledoc as its source [2]). When Moe cites a passage it read from the simpledoc a filing writes into, the passage
 * stands for the sources it cites: the links the simpledoc writes after its sentences ("[[1]](https://…)").
 *
 * The passage a citation carries is often clipped at both ends (a chat chip keeps an excerpt that opens mid-link and
 * stops before the link closes), so its links are read in the simpledoc's own text as Moe read it: the part of it that
 * holds the passage (its "Section: …" piece, else a stretch around it). Nothing found: the citation stands for nothing,
 * and its figures are left out as having no source.
 */

/** A link in a simpledoc's text: "[[1]](https://…)" or "[1](https://…)". */
const LINK = /\]\((https?:\/\/[^\s)]+)\)/g;
/** Where the reader starts a piece of a simpledoc (readers/simpledoc.ts): "Section: Market size: …". */
const SECTION = "Section: ";
/** How far around a passage its links are read when the text has no sections. */
const AROUND = 400;
/** The shortest stretch of a passage looked up in the whole text. */
const PROBE = 40;

const squash = (s: string): string => s.replace(/\s+/g, " ").trim();
const linksIn = (text: string): string[] => [...text.matchAll(LINK)].map((m) => m[1]!);

/**
 * The addresses a passage of a simpledoc cites, in order, once each. `whole`: the simpledoc's text as Moe read it, when
 * at hand. `self`: tells the simpledoc's own address, never returned.
 */
export function passageLinks(
  passage: string,
  whole: string | null | undefined,
  self: (url: string) => boolean
): string[] {
  const found = linksIn(passage);
  const text = whole ? squash(whole) : "";
  if (text) {
    // The longest whole piece of the passage (an excerpt joins pieces with "…"), less its clipped ends.
    const piece = squash(passage)
      .split(/\s*(?:\.\.\.|…)\s*/)
      .sort((a, b) => b.length - a.length)[0];
    if (piece && piece.length >= PROBE) {
      const cut = Math.min(40, Math.floor((piece.length - PROBE) / 2));
      const probe = piece.slice(cut, piece.length - cut);
      const at = text.indexOf(probe);
      if (at >= 0) {
        const head = text.lastIndexOf(SECTION, at);
        const next = text.indexOf(SECTION, at + probe.length);
        const start = head >= 0 ? head : Math.max(0, at - AROUND);
        const end = next >= 0 ? next : Math.min(text.length, at + probe.length + AROUND);
        found.push(...linksIn(text.slice(start, end)));
      }
    }
  }
  return [...new Set(found)].filter((u) => !self(u));
}
