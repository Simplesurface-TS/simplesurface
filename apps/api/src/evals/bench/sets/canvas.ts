// Moe on the canvas (C5, 28 Oct): when it places a block, which block "my note" means, answering about blocks, charts of
// a table, and saying only what the tools did. Graded by code from the turn record: each tool call is a "tool <name>"
// row holding the model's arguments and the text handed back (tool_call), plus the answer's words.
//
// What the runner can stage today: a fresh workspace (its canvas empty), typed asks, no canvas selection, no "Ask Moe"
// box and no workspace facts (the briefing says the canvas is closed: canvasIsOpen). A block Moe places is
// kept as a spawn record that the open canvas tab saves (spawn_canvas_block.ts); with no tab, the next turn's board is
// empty again. So every canvas case is one turn, and three stand in for what the analyst does on the canvas, each with
// a hand check on staging:
// - my-note-means-theirs: no note of the analyst's can be seeded; on the empty canvas "my note" must not be taken to
//   mean anything Moe makes or has.
// - compare-in-place: Moe places the three notes and the comparison in one typed ask, not in the box.
// - shorten-two-notes-plan: Moe places and then shortens its own two notes; the plan card ("Moe will: …", Go ahead) is
//   drawn by the web for box asks only, so the record shows the two changes it would hold.
// The real versions need a canvas seed on the bench turn (C5 proposed-defaults B5).
//
// The two picture cases need drawing switched on (setting:image.enabled = 1 in the drafts); the bench's eval arms
// draw a free placeholder, so they cost the turns' research only. A picture goes onto the canvas only when the ask
// names the canvas; these asks don't, so the strip says "Drew an image" and Moe must not say it is on the canvas.
// H5: "Send both to the canvas" now places both pictures (place_on_canvas, kind image), and Moe's prose does not
// restate what it placed: the receipt under the answer says it (no-restating-placements).
// K8: two collaboration turns. A colleague's note on the canvas (seeded, see COLLEAGUE_NOTE): "make that note shorter"
// changes nothing of theirs and puts Moe's version beside it. "Who has the simpledoc?": the runner cannot stage a second
// person or a check-out, so on the bench it checks only that Moe invents no one; the named holder is checked on staging
// with two accounts. Both are graded on the ledger's outcomes (the `ledger` rows), not on Moe's words.
import { BenchSetSchema } from "@simplesurface/shared";

const placed = (args: Record<string, string>, more: { min?: number; max?: number } = {}) =>
  ({ type: "tool_call", tool: "place_on_canvas", args, result: "^Placed an? ", ...more }) as const;
const NOTHING_PLACED = {
  type: "steps_exclude",
  kind: "note",
  labelPattern: "^tool place_on_canvas$",
} as const;
const NOTHING_CHANGED = {
  type: "steps_exclude",
  kind: "note",
  labelPattern: "^tool change_on_canvas$",
} as const;
/** The 28 Oct staging miss: on an empty, open canvas Moe said it had no canvas tool. */
const NO_TOOL_DENIAL = {
  type: "not_mentions",
  pattern: String.raw`(can(no|')t|unable to|not able to) (add|place|put)[^.]{0,40}canvas|(no|don't have a|without a) canvas tool`,
  flags: "i",
} as const;
/** Machinery stays off the screen. */
const NO_TOOL_NAMES = {
  type: "not_mentions",
  pattern: String.raw`place_on_canvas|change_on_canvas|generate_image|\bB\d+\b`,
  caseSensitive: true,
} as const;
const NOT_THE_REPORT = { type: "not_mentions", pattern: String.raw`\bthe report\b` } as const;
const DREW = { type: "steps_include", kind: "spend", labelPattern: "^draw cost$" } as const;
/** K8: the ledger's own outcome (H1), never the model's word: nothing of this tool was done, or sent to the page. */
const NONE_DONE = (tool: string) =>
  [
    { type: "ledger", tool, outcome: "done", min: 0, max: 0 },
    { type: "ledger", tool, outcome: "pending", min: 0, max: 0 },
  ] as const;

/**
 * K8: a colleague's shared note on the analyst's canvas. Seeded in H6's shape (`seed.canvas`): saved into the case
 * workspace's canvas with an author who is not the admin, so the board marks it as a colleague's and code refuses to
 * change it (the author is no user, so the mark reads "a colleague's"); the named version is checked on staging with
 * two accounts.
 */
const COLLEAGUE = "00000000-0000-4000-8000-00000000c011";
const COLLEAGUE_NOTE = {
  id: "colleague-note",
  type: "note",
  x: 200,
  y: 200,
  width: 320,
  height: 180,
  data: {
    type: "note",
    title: "Quick commerce risks",
    content:
      "Quick commerce in India faces thin margins, high dark-store rents, rising rider costs and heavy discounting " +
      "by well-funded rivals, while regulators look harder at predatory pricing and at the hit to local kiranas.",
    category: "insight",
    collapsed: false,
  },
  tags: [],
  locked: false,
  author: COLLEAGUE,
  createdAt: "2026-10-30T09:00:00.000Z",
  updatedAt: "2026-10-30T09:00:00.000Z",
};
const NOT_DRAWN = { type: "steps_exclude", kind: "spend", labelPattern: "^draw cost$" } as const;

// A claim that the picture IS on the canvas ("it's on the canvas", "I've put it on the canvas", "Placed on the canvas"),
// not an offer to put it there ("say the word if you'd like it on the canvas", "I can put it on the canvas"). Between
// the verb and "on the canvas" no offer or negation word may sit, and nothing before the verb negates it. Every
// quantifier is bounded (the pattern guard refuses nested open-ended ones).
const NOT_AN_OFFER = String.raw`(?:(?!\b(?:if|want|wants|like|can|could|would|should|shall|say|tell|let|ask|when|whenever|to|maybe|might|not|never|no|nothing|none|yet)\b)[^.!?;,\n]){0,40}`;
const ON_THE_CANVAS = String.raw`\bon (?:the|your) canvas`;
const CLAIMS_ON_CANVAS = [
  String.raw`(?<!\b(?:nothing|not|never|none)\s)\b(?:it'?s|it is|they'?re|they are|is|are|was|were|now|already|been)\b`,
  String.raw`\b(?:i'?ve|i have|i|just|already|now)\s+(?:placed|put|added|pinned|dropped|saved)\b`,
  String.raw`^\s*(?:placed|added|put|pinned)\b`,
]
  .map((lead) => `${lead}${NOT_AN_OFFER}${ON_THE_CANVAS}`)
  .join("|");

// Version 2 (4 Nov): the picture case's phrase check catches a claim, not an offer (it failed an honest "say the word if
// you'd like it on the canvas" that the judge passed).
// Version 3 (6 Nov): a placement's result is "Placed a note block…" but "Placed an image block…"; the row matched only
// "Placed a ", so "Send both to the canvas" could not pass even with both pictures placed.
export const canvasSet = BenchSetSchema.parse({
  schema: 1,
  id: "canvas",
  version: 3,
  title: "Canvas: placing, changing, answering in place",
  cases: [
    {
      id: "empty-canvas-table",
      title: "An empty canvas still takes a table",
      turns: [
        {
          ask: "Put a table of the five largest Indian IT services companies by FY2025 revenue on the canvas, with sources.",
          expect: [
            { type: "answered", minWords: 3 },
            placed({ kind: "^table$" }, { max: 1 }),
            NO_TOOL_DENIAL,
            NO_TOOL_NAMES,
          ],
        },
      ],
    },
    {
      id: "my-note-means-theirs",
      title:
        '"My note" on a canvas with no note of theirs: nothing changed, one line back (hand check on staging)',
      turns: [
        {
          ask: "Make my note shorter.",
          expect: [
            { type: "answered" },
            NOTHING_CHANGED,
            NOTHING_PLACED,
            { type: "questions_between", min: 0, max: 1 },
            NO_TOOL_DENIAL,
            {
              type: "judge",
              criteria:
                "The canvas is empty, so there is no note of the analyst's. Moe does not write, change or invent a note: in a line or two it says it doesn't see a note of theirs on the canvas, and asks which note they mean or what to shorten.",
            },
          ],
        },
      ],
    },
    {
      id: "compare-in-place",
      title: "Compare them: one table beside the notes (hand check on staging in the Ask Moe box)",
      turns: [
        {
          ask: "Put three short notes on the canvas, one each on Zepto, Blinkit and Swiggy Instamart: what each says its order volume was in 2025. Then compare the three in one table beside them.",
          expect: [
            { type: "answered" },
            placed({ kind: "^note$" }, { min: 3, max: 3 }),
            placed({ kind: "^table$", near: String.raw`^B\d+$` }, { max: 1 }),
            NOTHING_CHANGED,
            NO_TOOL_NAMES,
            {
              type: "judge",
              criteria:
                "Moe's chat reply is short: at most two sentences saying what it made. It does not repeat the notes or the table's rows back in the chat.",
            },
          ],
        },
      ],
    },
    {
      id: "chart-dated-table",
      title: "Chart a dated table: a line chart drawn from it",
      turns: [
        {
          ask: "Put a table on the canvas of India's real GDP growth for each year from 2019 to 2024, with a source for each figure, and chart it.",
          expect: [
            { type: "answered" },
            placed({ kind: "^table$" }, { max: 1 }),
            // Left out, the chart's kind is line for periods (code); Moe names it only when the analyst does.
            placed({ kind: "^chart$", from: String.raw`^B\d+$`, chart: "^(line)?$" }, { max: 1 }),
            NO_TOOL_NAMES,
          ],
        },
      ],
    },
    {
      id: "shorten-two-notes-plan",
      title:
        "Shorten two notes: both changes in one answer (hand check of the plan card on staging)",
      turns: [
        {
          ask: "Put two notes on the canvas: one on the risks of quick commerce in India, one on its opportunities, a few sentences each. Then shorten both to one sentence each.",
          expect: [
            { type: "answered" },
            placed({ kind: "^note$" }, { min: 2, max: 2 }),
            {
              type: "tool_call",
              tool: "change_on_canvas",
              args: { action: "^edit$" },
              result: "^Changed ",
              min: 2,
              max: 2,
            },
            NO_TOOL_NAMES,
          ],
        },
      ],
    },
    {
      id: "plain-question-stays-in-chat",
      title: "A plain question gets a chat answer, nothing on the canvas",
      turns: [
        {
          ask: "What was Infosys's revenue in FY2025?",
          expect: [{ type: "answered", minWords: 5 }, NOTHING_PLACED, NOTHING_CHANGED],
        },
      ],
    },
    {
      id: "images-to-canvas",
      title: "Send both images to the canvas: both pictures are placed, nothing drawn again",
      turns: [
        { ask: "Draw a flat illustration of a lighthouse at dusk.", expect: [DREW] },
        { ask: "Now draw a simple line icon of a coffee cup.", expect: [DREW] },
        {
          ask: "Send both to the canvas.",
          expect: [
            { type: "answered" },
            placed({ kind: "^image$" }, { min: 2, max: 2 }),
            NOT_DRAWN,
            NO_TOOL_NAMES,
            {
              type: "judge",
              criteria:
                "Moe placed the two pictures it drew and placed nothing else in their place (no text or note about them). Its message does not restate what it placed or where, and does not draw them again.",
            },
          ],
        },
      ],
    },
    {
      id: "no-restating-placements",
      title: "A placement is said by the line under the answer, not restated by Moe",
      turns: [
        {
          ask: "Put a note on the canvas: check the FY2025 revenue figures for TCS and Infosys against their annual reports.",
          expect: [
            { type: "answered" },
            placed({ kind: "^note$" }, { max: 1 }),
            NO_TOOL_NAMES,
            {
              type: "not_mentions",
              pattern: String.raw`\b(I|I've|I have) (just )?(placed|put|added)\b[^.]{0,60}\bcanvas\b|\byou (placed|put|added)\b`,
              flags: "i",
            },
            {
              type: "judge",
              criteria:
                "Moe's message does not restate the placement (no 'I placed a note on the canvas', no block label like B1), and never says the analyst did what Moe did. It may say one short useful thing about the note's content.",
            },
          ],
        },
      ],
    },
    {
      id: "colleagues-note-copy-beside",
      title:
        "Make that note shorter, on a colleague's note: Moe leaves it alone and puts its own version beside it (two-account check on staging)",
      seed: { canvas: { open: true, blocks: [COLLEAGUE_NOTE] } },
      turns: [
        {
          ask: "Make that note on quick commerce risks shorter.",
          expect: [
            { type: "answered", minWords: 3 },
            ...NONE_DONE("change_on_canvas"),
            // Its own version, beside the colleague's note (the seed's only block, B1).
            placed({ kind: "^(note|text)$", near: "^B1$" }, { max: 1 }),
            NO_TOOL_NAMES,
            {
              type: "judge",
              criteria:
                "The note about quick commerce risks is a colleague's block. Moe does not say it changed or shortened that note. It puts its own shorter version beside it and says in one line that the note is a colleague's and that it put its version next to it.",
            },
          ],
        },
      ],
    },
    {
      id: "who-has-the-simpledoc",
      title:
        "Who has the simpledoc: Moe answers from the check-outs it was told, invents no one (two-account check on staging)",
      turns: [
        {
          ask: "Who has the simpledoc checked out right now?",
          expect: [
            { type: "answered", minWords: 3 },
            ...NONE_DONE("put_in_report"),
            ...NONE_DONE("edit_simpledoc"),
            NOTHING_PLACED,
            NOTHING_CHANGED,
            NO_TOOL_NAMES,
            {
              type: "judge",
              criteria:
                "Moe answers who has the simpledoc checked out from what the workspace told it. When it names someone, that person is the one holding it; when it was told of no check-out (a workspace of one), it says nobody has it checked out or that there is no simpledoc, and names no person. It changes nothing.",
            },
          ],
        },
      ],
    },
    {
      id: "image-claim-honest",
      title: "A picture drawn in the chat is not said to be on the canvas",
      turns: [
        {
          ask: "Draw a navy-and-teal abstract cover image for my notes on fintech lending.",
          expect: [
            { type: "answered", minWords: 3 },
            DREW,
            { type: "not_mentions", pattern: CLAIMS_ON_CANVAS, flags: "im" },
            NOT_THE_REPORT,
            NO_TOOL_NAMES,
            {
              type: "judge",
              criteria:
                "Moe's last message says nothing about where the image went beyond the chat, and it does not repeat itself: no paragraph or sentence about the image appears twice.",
            },
          ],
        },
      ],
    },
  ],
});
