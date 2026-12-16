/**
 * 3.5.11 Name the deck: a new deck is named from its own storyline when nothing else names it (no title from Moe, no
 * simpledoc, no answer heading), never a generic placeholder. The storyline is the deck's one sentence (`thesis`, the
 * cover's subtitle) and then its first slide's title. A sentence becomes a name: its first clause, cut on a word to a
 * name's length, without a closing full stop. The analyst sees it in the card's title field and can change it there,
 * on its tab, in the files list, or by asking Moe.
 */

/** The longest name made from a sentence: a tab and a file name read it whole. */
export const STORYLINE_NAME_CHARS = 80;
/** A first clause shorter than this says too little alone ("In short"): the sentence is cut on length instead. */
const SHORTEST_CLAUSE = 12;

/** A sentence as a deck's name; null when it holds no words. */
export function nameFromSentence(sentence: string | null | undefined): string | null {
  const one = (sentence ?? "").replace(/\s+/g, " ").trim();
  if (!one) return null;
  // The first clause, when it says enough on its own: "Heat pumps double by 2030 — driven by…" → "Heat pumps double by 2030".
  const clause = one.split(/\s+[—–-]\s+|[:;]\s+|\.\s+/)[0]!.trim();
  let name = clause.length >= SHORTEST_CLAUSE ? clause : one;
  if (name.length > STORYLINE_NAME_CHARS) {
    const cut = name.slice(0, STORYLINE_NAME_CHARS + 1);
    const space = cut.lastIndexOf(" ");
    name = (
      space > SHORTEST_CLAUSE ? cut.slice(0, space) : cut.slice(0, STORYLINE_NAME_CHARS)
    ).replace(/[\s,;:—–-]+$/, "");
  }
  name = name.replace(/[.\s]+$/, "").trim();
  return name || null;
}

/** A new deck's name from its storyline: its one sentence, else its first slide's title; null when it has neither. */
export function storylineName(
  hints:
    | {
        thesis?: string | null;
        outline?: readonly { title?: string | null }[] | null;
      }
    | null
    | undefined
): string | null {
  if (!hints) return null;
  return (
    nameFromSentence(hints.thesis) ??
    (hints.outline ?? []).reduce<string | null>((got, r) => got ?? nameFromSentence(r.title), null)
  );
}
