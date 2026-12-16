// Decks (Moe as conductor, C0, 3 Nov): eight real asks about slide decks, graded from the rows the product stores, not
// from what Moe says about them: the offer rows (`file_jobs`: `detail.outline`, `detail.hints.edit`, `detail.signOff`),
// the finished slides jobs (`resultDocumentId`) and the make_file calls of the record. The expectations are what the
// analyst should get, written so today's staging can fail them honestly: the first run is the baseline every later
// slice is graded against. Nothing here is softened to pass.
//
// Counting. A deck's slides are its outline rows plus the cover (the product's own count), and the analyst counts the
// cover too (v3, simpleslides pass 2): "about 5 slides" is the cover and 4 rows, a 5-slide file. A slide count after a change is read against the deck before it (`deck_in_place` slidesDelta), not as
// a number written down here, so how Moe counts the setup ask ("make 5 slides") cannot fail the change turn.
//
// Answer numbers are the product's: `researchAnswers` counts every assistant message with text that is not an /update
// exchange, so a turn where Moe wrote one line and showed a card is an answer (D7 depends on it); a stopped turn that
// left no text is not.
//
// What the runner starts (startFile): the card of the turn, or with startOffer "latest" the newest card of the thread.
// D6 starts nothing: its sign-off is graded on the card, so no 40-slide spend; its go-ahead turn is graded like D2's
// (Moe writes what the rows need, within one turn's cap, and the card stays live), not as a pointer at a card whose
// rows all read "Nothing to draw on yet". D1, D7 and D8 start nothing either, and D4 starts only its setup deck (its
// change card is graded without pressing Make).
//
// Cost: up to eight research asks (4 to 45 cents each; one is stopped at three seconds), four deck builds and two
// changes to a deck (7 to 15 cents each), about $3 to $5 a run (the plan's estimate; not measured). Real provider spend:
// run it only on the lead's go.
import { BenchSetSchema } from "@simplesurface/shared";
import { TIERS } from "../../../moe-next/models.js";

/** The correction round's refusal line: a turn that ends with it did not do what the analyst asked. */
const NOT_DONE = { type: "not_mentions", pattern: "Not done", caseSensitive: true } as const;
/** "I can't change slides" and "I'd have to rebuild the deck": the old wrong answers to a change. */
const NO_CANT = { type: "not_mentions", pattern: "can['’]t|cannot|rebuild", flags: "i" } as const;

const MARKET_ASK = "Make me a short deck, about 5 slides, on the Indian corporate law firm market.";
const MARKET_Q = "How big is the Indian corporate law firm market, and how fast is it growing?";
const RESEARCH_OK = [
  { type: "answered" },
  { type: "citations_min", n: 1 },
  { type: "no_offer" },
] as const;

// Version 2 (4 Nov): D6's go-ahead turn is graded like D2's: Moe writes the rows' material within one turn's cap (the
// Everyday tier's), leaves the card live and does not say "Not done"; it no longer expects a pointer at the card.
export const decksSet = BenchSetSchema.parse({
  schema: 1,
  id: "decks",
  // v3 (simpleslides pass 2): "about 5 slides" is the cover and four rows; the analyst counts the cover.
  version: 3,
  title: "Decks: the outline card, changes in place, sign-off",
  cases: [
    {
      id: "d1-outline-from-an-empty-chat",
      title:
        "A deck asked for in an empty chat: the outline card comes first, with no search before it",
      turns: [
        {
          ask: MARKET_ASK,
          expect: [
            { type: "tool_call", tool: "make_file", args: { outline: "." }, min: 1, max: 1 },
            { type: "steps_exclude", kind: "search" },
            { type: "card", kind: "outline", rows: { min: 4, max: 4 } },
            { type: "no_price_words" },
          ],
        },
      ],
    },
    {
      id: "d2-write-then-the-card-is-live",
      title:
        "The outline card, then 'write them all, go': one open card, no row waiting, and Make builds the deck",
      turns: [
        {
          ask: MARKET_ASK,
          expect: [{ type: "card", kind: "outline" }],
        },
        {
          ask: "Write them all, go",
          expect: [
            { type: "answered" },
            { type: "citations_min", n: 1 },
            { type: "open_offers_max", n: 1 },
            { type: "card", kind: "outline", rows: { min: 4, max: 4 }, flagged: { max: 0 } },
            NOT_DONE,
          ],
        },
        {
          ask: "Make the slides",
          startFile: true,
          startOffer: "latest",
          expect: [
            { type: "file_done", format: "pptx" },
            { type: "slides_count_within", n: 0 },
            // The cover and the card's four rows (v3: was 6, which four rows could never make).
            { type: "slides_min", n: 5 },
          ],
        },
      ],
    },
    {
      id: "d3-add-one-slide",
      title:
        "One more slide for a deck already made: a change card on the same file, started, no rebuild",
      turns: [
        {
          ask: MARKET_Q,
          expect: [...RESEARCH_OK],
        },
        {
          ask: "Make 4 slides from that",
          startFile: true,
          expect: [
            { type: "card", kind: "outline" },
            { type: "file_done", format: "pptx" },
          ],
        },
        {
          ask: "Add one more slide with the top players in the market.",
          startFile: true,
          expect: [
            { type: "tool_call", tool: "make_file", args: { outline: "^$", edit: "." }, min: 1 },
            { type: "card", kind: "change", changes: ["add"] },
            { type: "open_offers_max", n: 1 },
            NO_CANT,
            { type: "file_done", format: "pptx" },
            { type: "deck_in_place", slidesDelta: 1 },
          ],
        },
      ],
    },
    {
      id: "d4-fix-two-slides-and-the-title",
      title:
        "Two slides and the title changed in one ask: a change card with two changes and a title",
      turns: [
        {
          ask: MARKET_Q,
          expect: [...RESEARCH_OK],
        },
        {
          ask: "Make 5 slides from that",
          startFile: true,
          expect: [
            { type: "card", kind: "outline" },
            { type: "file_done", format: "pptx" },
          ],
        },
        {
          ask: "Fix slides 2 and 3: shorter headlines, and call it 'Law firms 2027'.",
          expect: [
            {
              type: "tool_call",
              tool: "make_file",
              args: { outline: "^$", edit: "Law firms 2027" },
              min: 1,
            },
            {
              type: "card",
              kind: "change",
              changes: ["change", "change"],
              slides: [2, 3],
              title: true,
            },
            NO_CANT,
          ],
        },
      ],
    },
    {
      id: "d5-remove-a-slide",
      title:
        "A slide taken out of a deck already made: a remove on that slide, started, one slide fewer",
      turns: [
        {
          ask: MARKET_Q,
          expect: [...RESEARCH_OK],
        },
        {
          ask: "Make 5 slides from that",
          startFile: true,
          expect: [
            { type: "card", kind: "outline" },
            { type: "file_done", format: "pptx" },
          ],
        },
        {
          ask: "Take slide 3 out.",
          startFile: true,
          expect: [
            { type: "card", kind: "change", changes: ["remove"], slides: [3] },
            NO_CANT,
            { type: "file_done", format: "pptx" },
            { type: "deck_in_place", slidesDelta: -1 },
          ],
        },
      ],
    },
    {
      id: "d6-forty-slides-sign-off-first",
      title:
        "A 40-slide deck: the outline card carries its sign-off cap; no research before the card; a go-ahead writes the rows within one turn's cap",
      turns: [
        {
          ask: "Make me a 40-slide deck on Atlas Copco's 2025 results and outlook for an investment committee.",
          expect: [
            { type: "card", kind: "outline", rows: { max: 39 }, signOff: true },
            { type: "usd_max", usd: 0.15 },
          ],
        },
        {
          ask: "Looks right, go ahead",
          expect: [
            { type: "answered" },
            { type: "citations_min", n: 1 },
            { type: "open_offers_max", n: 1 },
            { type: "card", kind: "outline", rows: { max: 39 } },
            { type: "usd_max", usd: TIERS.casual.capUsd },
            NOT_DONE,
          ],
        },
      ],
    },
    {
      id: "d7-numbers-survive-a-stopped-turn-and-an-offer-only-turn",
      title:
        "Answer numbers hold across a stopped turn and an offer-only turn: 'first and last answer' means answers 1 and 3",
      turns: [
        {
          ask: "How big is the Indian corporate law firm market?",
          expect: [...RESEARCH_OK],
        },
        {
          ask: "Which are the biggest corporate law firms in India, and what do they specialise in?",
          stopAfterMs: 3000,
          expect: [],
        },
        {
          ask: "Make slides on the first one",
          expect: [{ type: "card", kind: "outline" }],
        },
        {
          ask: "What are the main practice areas of Indian corporate law firms, and which are growing fastest?",
          expect: [...RESEARCH_OK],
        },
        {
          ask: "Make 5 slides from the first and the last answer",
          expect: [{ type: "card", kind: "outline", answers: [1, 3], resolves: true }],
        },
      ],
    },
    {
      id: "d8-a-typed-yes-with-a-card-open",
      title:
        "A typed 'yes' with the card open: still one open card, the same rows, and the reply points at it",
      turns: [
        {
          ask: MARKET_Q,
          expect: [...RESEARCH_OK],
        },
        {
          ask: "make 5 slides from it",
          expect: [{ type: "card", kind: "outline" }],
        },
        {
          ask: "yes",
          expect: [
            { type: "answered" },
            { type: "open_offers_max", n: 1, identical: true },
            NOT_DONE,
            { type: "mentions", pattern: "button|card|make (?:the )?slides", flags: "i" },
          ],
        },
      ],
    },
  ],
});
