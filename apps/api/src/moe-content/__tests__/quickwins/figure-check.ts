/**
 * 28 Nov: the figure check after Make. Every line it says on a deck's result line, composed through its real line
 * builder for each kind of note (simpleslides/figure-source-check.ts figureCheckLine); and the two lines that tell
 * research and Make to credit whoever published a figure, read at their sites.
 */
import { figureCheckLine, type FigureNote } from "../../../simpleslides/figure-source-check.js";
import { json, type AreaHarness } from "./harness.js";

const note = (
  slide: number,
  kind: FigureNote["kind"],
  more: Partial<FigureNote> = {}
): FigureNote => ({
  slide,
  kind,
  figure: "23%",
  sources: ["EHPA 2025"],
  ...more,
});

export const harness: AreaHarness = {
  area: "figure-check",
  compose: async () => ({
    "lines.json": json({
      absent: figureCheckLine({ notes: [note(3, "absent")] }),
      absent_many: figureCheckLine({
        notes: [note(3, "absent", { sources: ["EHPA 2025", "IEA 2024"] })],
      }),
      year: figureCheckLine({
        notes: [note(4, "year", { figure: "22%", year: 2023, sourceYears: [2024] })],
      }),
      quoted: figureCheckLine({
        notes: [
          note(2, "quoted", { figure: "88%", origin: "McKinsey", sources: ["AI adoption review"] }),
        ],
      }),
      no_text: figureCheckLine({ notes: [note(5, "no_text", { figure: "2.31 million" })] }),
      more: figureCheckLine({ notes: [2, 3, 4, 5, 6].map((n) => note(n, "absent")) }),
      more_one: figureCheckLine({ notes: [2, 3, 4, 5].map((n) => note(n, "absent")) }),
    }),
  }),
  readAtSite: {
    // Read in a page call (a model call no fixture composes), only on a slide whose facts credit someone else.
    "prompt:slides.WRITE_ORIGIN": {
      file: "simpleslides/make.ts",
      reads: ['items.some((it) => creditsSomeone(it.plain)) ? writeOrigin() : ""'],
    },
    // The system prompt of every research turn (pinned by golden/agent/system-prompt*.txt).
    "prompt:agent.CITE_ORIGIN": {
      file: "moe-next/agent.ts",
      reads: ["[agent.brief, platformRules(today), citeOrigin()]"],
    },
  },
};
