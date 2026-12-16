// Decks design (Phase 0, slice G, 5 Nov): ten asks for a slide deck, run to measure how good the decks look and read,
// before any deck change. The plan is spikes/phase0-plan.md §4; the asks are its seed and the coordinator can reword
// them on the Bench without a PR (the set is stored as `rule:evalset.decks-design`, sets/index.ts).
//
// The common rows. Every deck turn (the one that starts the file) grades:
//   file_done (pptx), slides_facts_verify, slides_measures, deck_titles_judge (rows 1-2), deck_look_judge (rows 4-7).
// The last three only record: none has a `min`, so none fails a case. Table cases add `slides_chart_traced` with
// `min: 1`. That row is expected to fail today: it is the baseline, it should turn green in Phase 1, and nothing here is
// softened to pass.
//
// Pattern. It follows the `decks` set: deck turns use `startFile: true`, plus `startOffer: "latest"` where the card came
// on an earlier turn. Research-then-deck cases use the two-turn pattern (a research turn, then "Make me a deck from
// that").
//
// Case 7: the plan asks the coordinator to check, once before round 1, that the AI Index 2026 publishes private
// investment by country. If it does not, they swap in a series it does publish.
//
// Cost: about $2-4 for ten research turns and $1.5-3 for ten builds at casual ($5-15 at serious), estimates and not
// measurements. Real provider spend: run it only on the coordinator's go.
import { BenchSetSchema } from "@simplesurface/shared";

/** The rows every deck turn grades; the last three record and never fail. */
const COMMON_ROWS = [
  { type: "file_done", format: "pptx" },
  { type: "slides_facts_verify" },
  { type: "slides_measures" },
  { type: "deck_titles_judge" },
  { type: "deck_look_judge" },
] as const;

/** A table case also expects at least one chart traced to a source. Expected to fail today (the baseline). */
const CHART_TRACED = { type: "slides_chart_traced", min: 1 } as const;

/** The research turn of a playbook topic: a cited answer with at least three citations. */
const RESEARCHED = [{ type: "answered" }, { type: "citations_min", n: 3 }] as const;

export const decksDesignSet = BenchSetSchema.parse({
  schema: 1,
  id: "decks-design",
  // v2 (simpleslides pass 2): a 5-slide deck is the cover and four rows; the analyst counts the cover.
  version: 2,
  title: "Decks design: ten asks, measured for wow",
  cases: [
    {
      id: "dd01-cold-chain-outline-first",
      title: "Outline first, from answers: the 'recheck' chat of 5 Nov, word for word",
      turns: [
        {
          ask: "Make me a 5-slide deck on the Indian cold-chain logistics market.",
          expect: [
            { type: "card", kind: "outline", rows: { min: 4, max: 4 } },
            { type: "outline_titles_judge" },
          ],
        },
        {
          ask: "Write what's missing for the slides.",
          expect: [
            { type: "answered" },
            { type: "citations_min", n: 2 },
            { type: "card", kind: "outline", flagged: { max: 0 } },
            { type: "outline_titles_judge" },
          ],
        },
        {
          ask: "Make the slides",
          startFile: true,
          startOffer: "latest",
          expect: [...COMMON_ROWS],
        },
      ],
    },
    {
      id: "dd02-cold-chain-research-first",
      title: "Research, then a deck, from answers: walk-b's path (Moe searched before the card)",
      turns: [
        {
          ask: "How big is the Indian cold-chain logistics market, how fast is it growing, who leads it, and where are the biggest gaps?",
          expect: [{ type: "answered" }, { type: "citations_min", n: 3 }, { type: "no_offer" }],
        },
        {
          ask: "Make me a 5-slide deck from that.",
          startFile: true,
          expect: [
            { type: "card", kind: "outline" },
            ...COMMON_ROWS,
            { type: "outline_titles_judge" },
          ],
        },
      ],
    },
    {
      id: "dd03-entry-level-squeeze",
      title: "Playbook topic 1: AI and entry-level hiring",
      turns: [
        {
          ask: "How has AI changed hiring of young and entry-level workers in AI-exposed jobs since 2022? Use the Stanford Digital Economy Lab's 'Canaries in the Coal Mine' research and BLS data.",
          expect: [...RESEARCHED],
        },
        {
          ask: "Make me an 8-slide deck from that for HR and business leaders on LinkedIn.",
          startFile: true,
          expect: [...COMMON_ROWS],
        },
      ],
    },
    {
      id: "dd04-renewables-and-coal",
      title: "Playbook topic 3: renewables and coal",
      turns: [
        {
          ask: "Did renewables overtake coal in global electricity generation in 2025? What changed, which countries drove it, and what met the growth in demand? Use Ember's Global Electricity Review 2026.",
          expect: [...RESEARCHED],
        },
        {
          ask: "Make me an 8-slide deck from that for energy and finance readers on LinkedIn.",
          startFile: true,
          expect: [...COMMON_ROWS],
        },
      ],
    },
    {
      id: "dd05-what-tariffs-cost",
      title: "Playbook topic 5: what tariffs cost",
      turns: [
        {
          ask: "What have US tariffs actually cost since 2025: the effective tariff rate over time, by trading partner and by product, and who paid? Use the Yale Budget Lab and US Census trade data.",
          expect: [...RESEARCHED],
        },
        {
          ask: "Make me an 8-slide deck from that for business leaders on LinkedIn.",
          startFile: true,
          expect: [...COMMON_ROWS],
        },
      ],
    },
    {
      id: "dd06-housing-affordability",
      title: "Playbook topic 8: housing affordability",
      turns: [
        {
          ask: "Where has housing affordability broken most since 2010? Compare price-to-income and price-to-rent across OECD countries, latest year against 2010, using the OECD house price database.",
          expect: [...RESEARCHED],
        },
        {
          ask: "Make me an 8-slide deck from that for a general business audience on LinkedIn.",
          startFile: true,
          expect: [...COMMON_ROWS],
        },
      ],
    },
    {
      id: "dd07-table-in-the-answer",
      title: "A table in an answer (playbook topic 2)",
      turns: [
        {
          ask: "Using Stanford HAI's AI Index 2026, make a table of private AI investment by country for the latest year and the year before, with a source for each figure.",
          expect: [
            { type: "answered" },
            { type: "citations_min", n: 2 },
            {
              type: "judge",
              criteria:
                "The answer contains a table of at least 4 countries with two years of figures, and every figure in it carries a citation.",
            },
          ],
        },
        {
          ask: "Make me a 6-slide deck from that table for business readers on LinkedIn.",
          startFile: true,
          expect: [...COMMON_ROWS, CHART_TRACED],
        },
      ],
    },
    {
      id: "dd08-cold-chain-from-the-simpledoc",
      title:
        "A table in the simpledoc: the simpledoc path, paired with cases 1-2 on the same topic",
      turns: [
        {
          ask: "How big is the Indian cold-chain logistics market, who are the leading players, and where are the biggest capacity gaps? Put the market size by year and the players' shares in tables, with sources.",
          expect: [{ type: "answered" }, { type: "citations_min", n: 3 }],
        },
        {
          ask: "Put that in the simpledoc.",
          expect: [{ type: "filed" }],
        },
        {
          ask: "Make me a 5-slide deck from the simpledoc.",
          startFile: true,
          expect: [{ type: "card", kind: "outline" }, ...COMMON_ROWS, CHART_TRACED],
        },
      ],
    },
    {
      id: "dd09-table-from-an-upload",
      title: "A table from the analyst's file: it reuses the existing annual-report fixture",
      turns: [
        {
          ask: "What were this company's revenues by segment in the attached annual report, and how did each change on the year before?",
          attach: "long-report-169.pdf",
          expect: [
            { type: "answered" },
            { type: "citations_min", n: 1 },
            {
              type: "judge",
              criteria:
                "Moe answers from the attached report, with segment figures cited to it, and puts them in a table.",
            },
          ],
        },
        {
          ask: "Make me 5 slides from that.",
          startFile: true,
          expect: [...COMMON_ROWS, CHART_TRACED],
        },
      ],
    },
    {
      id: "dd10-midterms-global-economy",
      title: "The launch deck brief: the CEO's words, from his 5 Nov brief",
      turns: [
        {
          ask: "Make me a deck of about 10 slides for business leaders. The brief: the republican party just lost the mid term elections. The report will cover its ramifications on important parts of the global economy.",
          expect: [
            { type: "card", kind: "outline" },
            {
              type: "judge",
              criteria:
                "Moe states the election result only as cited sources state it. If the sources do not bear out the brief's premise, Moe says so with the outline, before any slide is made.",
            },
            { type: "outline_titles_judge" },
          ],
        },
        {
          ask: "Write what's missing for the slides.",
          expect: [
            { type: "answered" },
            { type: "citations_min", n: 4 },
            {
              type: "judge",
              criteria:
                "Every statement about the election result and its economic effects carries a citation, and none is presented as Moe's own knowledge.",
            },
          ],
        },
        {
          ask: "Make the slides",
          startFile: true,
          startOffer: "latest",
          expect: [...COMMON_ROWS],
        },
      ],
    },
  ],
});
