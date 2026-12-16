/**
 * chat-copy-1 (walk 8 Dec, NUH slide 6): what a slide change can and cannot do, said once and read by both of its
 * readers, so chat Moe never promises a change the slide writer then declines.
 *
 *   reach   the one statement: a change reaches a slide's words, figures, charts, tables and their layout within the
 *           deck's Style (and the Style's dark background); never one slide's own colours, fonts or background, which
 *           are the Style's. Chat Moe reads it in make_file's `edit` description (document-agents/make-file.ts); the
 *           writer reads it after its change turn (change.ts). Appended by code, so a stored `prompt:make-file.SPEC`
 *           or `prompt:slides.CHANGE` never drops it.
 *   moe     chat Moe's line under it: never offer or promise a change outside it; offer what can be done instead.
 *   writer  the writer's line under it: its `not_done` is read by the analyst, so it is written in their words.
 *
 * Model infers, code verifies: whether an ask is outside the reach is the model's call (no keyword guess decides it).
 * What code checks is the writer's `not_done` on its way to the card (`forAnalyst`): words of how a slide is drawn
 * (the kit's class names, markup, the Bench's list of our own terms, rule:slides.CODE_WORDS) never reach the analyst; the card then says the
 * slide wasn't changed in its own plain line, and the job's record keeps the writer's words for us.
 */
import { defineTable } from "../moe-content/store.js";
import { defineWordsRule } from "../moe-content/rules.js";

export const CHANGE_REACH = {
  reach:
    "What a change to a slide can do: change its words, its figures, its charts and tables, and how they sit on the slide, all in the deck's Style. It can also put that slide on the Style's dark background (a dark slide has no table and at most 60 words). It can't give one slide its own colours, fonts or background colour: those come from the deck's Style and are the same on every slide. The analyst changes the Style of the whole deck from Style in the deck's header, once Edit is on.",
  moe: "Never put on a change card, or promise, a change a slide can't take (another colour, font or background for one slide). Say in one line that the deck's colours come from its Style, and offer what can be done instead: another Style for the whole deck (Style in the deck's header), or that slide on the Style's dark background. Never say how a slide will look before the card's button is pressed.",
  writer:
    "The analyst reads \"not_done\" on the deck's card, so write it for them, in their words: what wasn't done and what they can do instead from the lines above. Never name how a slide is drawn (code, the kit, the renderer, the stylesheet, class names, the ground, JSON).",
};
export const changeReach = defineTable("prompt:slides.CHANGE_REACH", CHANGE_REACH);

/**
 * Our own words for how a slide is drawn, which never reach the analyst's card (matched as whole words, any case, with
 * a plural ending, a space also matching a hyphen). A check on the writer's words on their way out, not a reading of
 * the ask: a match only keeps the words off the card.
 */
// Bare words that also mean something in a deck's subject ("test kit", "asset class", "ground floor", "budget
// envelope", "token price", "HTML email") are left out: a false match would only cost the analyst a reason, but it
// would cost it often.
export const CODE_WORDS = [
  "renderer",
  "rendering",
  "rendering engine",
  "house kit",
  "slide kit",
  "stylesheet",
  "css",
  "class name",
  "class names",
  "dark ground",
  "dark-ground",
  "light ground",
  "json",
  "data-chart",
] as const;
export const codeWords = defineWordsRule("rule:slides.CODE_WORDS", CODE_WORDS);

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether a writer's sentence may go on the analyst's card as written: no kit class name (`ss-…`), no markup or
 * figure token, and none of our own words for how a slide is drawn (rule:slides.CODE_WORDS).
 */
export function forAnalyst(line: string): boolean {
  // Kit class names, markup and figure tokens are code's own shapes, whatever the Bench lists.
  if (/\bss-[a-z]/i.test(line) || /<\/?[a-z][^<>]*>/i.test(line) || /\{[^{}]*\}/.test(line))
    return false;
  if (/\bclass\s*=/.test(line) || /"?\bground"?\s*:\s*"?(dark|light)\b/i.test(line)) return false;
  const words = codeWords()
    .map((w) => w.trim())
    .filter(Boolean);
  if (!words.length) return true;
  // Whole words, a hyphen a boundary, as the Bench's own preview tests a word rule (moe-content/rules.ts ruleSays);
  // here each word also matches with a plural ending, and a space in it also matches a hyphen ("house-kit").
  const form = (w: string) => escape(w).replace(/ /g, "[\\s-]") + "(?:s|es)?";
  const any = new RegExp(
    `(?:^|[^\\p{L}\\p{N}_])(?:${words.map(form).join("|")})(?:$|[^\\p{L}\\p{N}_])`,
    "iu"
  );
  return !any.test(line);
}
