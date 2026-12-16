/**
 * Suggestion chips (Home and a workspace's empty document panel): the shape the API sends and the web shows. One
 * definition for both sides (apps/api routes/moe/suggestions.ts, apps/web lib/home/suggestions.ts).
 *
 * A chip with a `workspaceId` is about one of the analyst's recent workspaces (Home only): picking it opens that
 * workspace with Moe's box holding `fill`, and sends nothing. The API sets it only to a workspace it gave the model as
 * context; the model never writes an id. A chip without one is a fresh idea: it fills the box where it is shown.
 */

/** What a chip asks for; each has its icon on the web. `continue` picks up work in a recent workspace. */
export const SUGGESTION_KINDS = [
  "continue",
  "explore",
  "compare",
  "sources",
  "slides",
  "spreadsheet",
  "document",
] as const;
export type SuggestionKind = (typeof SUGGESTION_KINDS)[number];

export interface SuggestionChip {
  kind: SuggestionKind;
  /** What the chip shows. */
  text: string;
  /** What goes into Moe's box when the chip is picked (nothing is sent until the analyst sends). */
  fill: string;
  /** The recent workspace the chip is about: picking it opens there. */
  workspaceId?: string;
}

export const isSuggestionKind = (k: unknown): k is SuggestionKind =>
  typeof k === "string" && (SUGGESTION_KINDS as readonly string[]).includes(k);

/**
 * The "turn this into something" step under Moe's answer (apps/api moe-next/chips.ts `make`): at most one per answer,
 * beside its next questions. `simpledoc` adds the answer to the simpledoc (the answer's own "Add to simpledoc");
 * `deck` and `spreadsheet` send `text` as the analyst's message, and Moe offers the file's card.
 */
export const MAKE_CHIP_KINDS = ["simpledoc", "deck", "spreadsheet"] as const;
export type MakeChipKind = (typeof MAKE_CHIP_KINDS)[number];
export interface MakeChip {
  kind: MakeChipKind;
  /** What the chip shows, and (deck, spreadsheet) the message it sends. */
  text: string;
}
