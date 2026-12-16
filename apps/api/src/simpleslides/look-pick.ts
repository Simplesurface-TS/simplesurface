/**
 * Looks (S4): how a new deck's look is chosen. The catalogue is S1's (bench/looks.ts); this reads only its contract
 * (`offeredLooks`, `DEFAULT_LOOK`), so a look added on the Bench is offered with no deploy.
 *
 * The order a deck's look is chosen in (lib/file-jobs.ts lookShown, startLook): the analyst's pick on the card, else
 * Moe's (make_file `look`), else the workspace's default, else the deck type's `look`, else classic. The first one
 * named decides: one that is not offered now (unknown, removed, or a draft) draws classic, never the next in line, so a
 * look the analyst chose is never quietly swapped for another.
 */
import { DEFAULT_LOOK, offeredLooks, type LookSummary } from "./bench/looks.js";

/** An offered look by its id, or null (none, unknown, removed, or a draft). */
export function offeredLook(id: string | null | undefined): LookSummary | null {
  const want = typeof id === "string" ? id.trim() : "";
  if (!want) return null;
  return offeredLooks().find((l) => l.id === want) ?? null;
}

/** The look a deck is drawn in: the first one named, in the order given; one not offered (or none named) is classic. */
export function firstLook(named: readonly (string | null | undefined)[]): string {
  const first = named.find((n) => typeof n === "string" && n.trim());
  return offeredLook(first)?.id ?? DEFAULT_LOOK;
}

/** More looks than this and make_file's `look` lists only LOOKS_INLINE of them in full (the rest by id). */
export const LOOKS_LISTED_MAX = 30;
/** How many looks make_file's `look` lists in full when there are more than LOOKS_LISTED_MAX. */
export const LOOKS_INLINE = 12;

/**
 * The looks make_file's `look` lists, as `id: when` (`inline`), and the rest by id alone (`rest`). Up to
 * LOOKS_LISTED_MAX offered, every one is listed in full. Past it (10–100 looks on the Bench), the help index's way
 * (moe-next/help.ts helpIndex): LOOKS_INLINE in full and every other one by its id alone, so each stays one word away
 * with no second tool and no extra call, at a few tokens a look. The ones in full: classic, then those the Bench tags
 * `featured`, then those with the most tags (the catalogue keeps no count of use), the catalogue's order between equals.
 */
export function looksListed(looks: readonly LookSummary[] = offeredLooks()): {
  inline: LookSummary[];
  rest: LookSummary[];
} {
  if (looks.length <= LOOKS_LISTED_MAX) return { inline: [...looks], rest: [] };
  const rank = (l: LookSummary) =>
    l.id === DEFAULT_LOOK ? 0 : l.tags.includes("featured") ? 1 : 2;
  const ordered = looks
    .map((l, i) => ({ l, i }))
    .sort((a, b) => rank(a.l) - rank(b.l) || b.l.tags.length - a.l.tags.length || a.i - b.i)
    .map((x) => x.l);
  const inline = new Set(ordered.slice(0, LOOKS_INLINE).map((l) => l.id));
  return {
    inline: looks.filter((l) => inline.has(l.id)),
    rest: looks.filter((l) => !inline.has(l.id)),
  };
}
