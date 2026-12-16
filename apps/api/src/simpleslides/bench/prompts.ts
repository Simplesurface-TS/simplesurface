/**
 * G2: the Board paper deck type's storyline lines, moved as written out of the prompts that held them before G2
 * (prompt:slides.PLAN, prompt:slides.WRITE and prompt:slides.LOOK_REVIEW). Each prompt now has a slot where a deck type's
 * lines go ({{deck_storyline}}, {{deck_write}}, {{deck_look}}); with these lines in them, the prompts are exactly
 * today's (__tests__/d1-golden.test.ts). These are the seed values of slides:deck/board-paper, nothing more.
 */

/** The planner's lines (after "no two slides share a headline figure.", joined by a space). */
export const BOARD_PLAN =
  "When the reader decides (a board, an investment committee, a minister), the deck is a decision paper: the first slide after the cover is the bottom line, the recommendation and why; a slide whose row holds options compares them side by side with each option's cost or size where the facts give one; a slide whose row holds conditions names each gate and its owner where the facts name one; a slide whose row holds risks gives each risk what would trigger it and what it would cost; and the last row's slide asks for the same decision as the first, in the same words (a close that asks for something else leaves the reader with two asks and no answer). Say the ask on those two slides only: every other slide proves a point and ends on its evidence, not on an instruction, because an ask repeated on every slide reads as pressure and buries the one that matters.";

/** The writer's lines (after "buries the one that matters.", joined by a space). */
export const BOARD_WRITE =
  "When the reader decides (a board, an investment committee, a minister) and the slide is the recommendation, write it as the decision it asks for: what to approve now, what to hold, and the gate or condition that releases each held step, with the figure that sets the gate where the facts give one. A table does this best (the step, approve or hold, the gate), on the light ground. A board reads the deck to decide, and a closing slide of findings hands the decision back to them undone.";

/** The reviewer's clause (it continues the "Is the brief answered?" point, before its full stop). */
export const BOARD_LOOK =
  "; a decision deck ends in the decision: what to approve now, what to hold, and what releases it, and the close asks for the same decision as the bottom line on slide 2 (two different asks is a high point)";
