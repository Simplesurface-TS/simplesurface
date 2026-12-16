/**
 * The look of what sits under an answer (release #73, contract §8.1): text first, no boxes, no pills. Every choice
 * is a text link; the picked one is ink-dark, not underlined, with a ✓.
 */

/** A text link: "Show", "Undo", "Open", "Stop", an answer to a question Moe asks. */
export const LINK =
  "inline text-left text-accent-amber-dark underline underline-offset-2 hover:text-ink-dark disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30 rounded-sm";

/** The choice already picked: ink-dark, no underline (the ✓ goes before it). */
export const LINK_PICKED =
  "inline text-left font-medium text-ink-dark no-underline disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30 rounded-sm";

/** The lead line: one quiet column under the answer with a thin amber rule on its left. */
export const LEAD =
  "mt-2 grid gap-1.5 border-l-2 border-accent-amber/40 pl-2 text-[12.5px] text-ink-medium [&_b]:font-medium [&_b]:text-ink-dark";

/** A question Moe asks: plain 13px words, then its answers as links. */
export const ASK = "mt-2 grid gap-2 text-[13px] text-ink-dark";

/** A quiet line of plain words. */
export const QUIET = "mt-2 text-[12.5px] text-ink-medium";

/** The separator between links on one line. */
export const DOT_CLASS = "mx-1.5 text-ink-light";
