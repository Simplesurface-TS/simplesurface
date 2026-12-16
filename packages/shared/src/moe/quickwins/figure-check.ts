/**
 * The figure check (28 Nov 2026, error analysis types T5 and T4): after Make, every cited figure a deck shows is looked
 * up in the text stored for the source it cites, and what does not match is named on the deck's result line, never
 * rewritten (apps/api simpleslides/figure-source-check.ts). Its words are Bench content; what counts as a match is code's.
 * Beside it, the two lines that tell research and Make to credit whoever published a figure, not a page that quotes it.
 */
import { at, type QwKey, type QwSlot } from "./meta.js";

const CHECK = "apps/api/src/simpleslides/figure-source-check.ts";
const AGENT = "apps/api/src/moe-next/agent.ts";

export const SLOTS: readonly QwSlot[] = [
  {
    node: "job.pptx.checks",
    id: "copy:figure-check",
    kind: "copy",
    label:
      "What the figure check says on a deck's result line: a figure not in its cited source, another year, quoted",
    path: CHECK,
    anchor: "copy:slides.FIGURE_CHECK",
  },
  {
    node: "job.pptx",
    id: "prompt:write-origin",
    kind: "prompt",
    label:
      "The writer's line on a slide whose facts credit a figure to someone other than the page it was read on",
    path: CHECK,
    anchor: "prompt:slides.WRITE_ORIGIN",
  },
  {
    node: "skill.role",
    id: "prompt:cite-origin",
    kind: "prompt",
    label: "Whose figure it is: cite whoever published a figure, not a page that repeats it",
    path: AGENT,
    anchor: "prompt:agent.CITE_ORIGIN",
  },
];

export const KEYS: readonly QwKey[] = [
  at("job.pptx.checks", "copy:figure-check").copyTable(
    "slides.FIGURE_CHECK",
    "The figure check's lines on a deck's result line (a figure its cited source does not hold, gives another year, only quotes, or has no text for)",
    {
      entries: {
        absent: ["n", "figure", "source"],
        absent_many: ["n", "figure", "source"],
        year: ["n", "figure", "source_year", "source", "year"],
        quoted: ["n", "figure", "origin", "source"],
        no_text: ["n", "figure", "source"],
        more: ["n"],
        more_one: [],
      },
    }
  ),
  at("job.pptx", "prompt:write-origin").prompt(
    "slides.WRITE_ORIGIN",
    "An HTML deck's writer, on a slide whose facts credit a figure to someone else: keep whose figure it is in the words"
  ),
  at("skill.role", "prompt:cite-origin").prompt(
    "agent.CITE_ORIGIN",
    "Every research turn: a page that repeats someone else's figure is not its source; cite whoever published it"
  ),
];
