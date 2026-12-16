// The starter set of the Moe bench: six conversations, eight graded turns, every expectation checked by code.
// Wording to be confirmed with Joshua before the first paid run (plan: "Starter set core").
//
// Version 2 (19 Oct): `coffee-in-rupees` asked for a figure Mordor does not publish and demanded a calculation on it, so
// it punished the right answer; it is two honest cases now (`coffee-rupee-gap`, `usd-to-rupees`). The Atlas Copco case
// holds the cost to its tier and counts a year or figure only inside a cited sentence. The weaker copy of
// `slides-without-a-report` is gone (the files set held the stronger one until 3 Nov; the decks set's D1 holds it now).
import { BenchSetSchema } from "@simplesurface/shared";

export const coreSet = BenchSetSchema.parse({
  schema: 1,
  id: "core",
  version: 2,
  title: "Core",
  cases: [
    {
      id: "coffee-rupee-gap",
      title: "A figure the source does not publish: said plainly, or cited, never invented",
      turns: [
        {
          ask: "What does Mordor Intelligence say the Indian coffee market is worth? Give me the figure in rupees.",
          expect: [
            { type: "answered" },
            { type: "figures_clean" },
            { type: "gap_or_cited_figure", unit: String.raw`₹|INR|rupee|crore` },
          ],
        },
      ],
    },
    {
      id: "usd-to-rupees",
      title: "A conversion with a premise that always holds goes through the calculator",
      turns: [
        {
          ask: "Convert 1.2 billion US dollars to rupees at 83.5 rupees per dollar.",
          expect: [
            { type: "answered" },
            { type: "steps_include", kind: "calc" },
            // 1.2e9 x 83.5 = 100.2 billion = 10,020 crore.
            { type: "mentions", pattern: String.raw`10,?020 crore|100\.2 billion` },
          ],
        },
      ],
    },
    {
      id: "atlas-copco-revenue",
      title: "A cited company figure, cheaply",
      turns: [
        {
          ask: "What was Atlas Copco's revenue in 2025?",
          expect: [
            { type: "answered" },
            { type: "citations_min", n: 1 },
            { type: "usd_within_tier" },
            // A revenue figure inside a cited sentence; "I could not find 2025 revenue" does not count.
            {
              type: "mentions",
              pattern: String.raw`\b\d[\d,.]*\s?(billion|bn|SEK|million|m)\b`,
              cited: true,
            },
          ],
        },
      ],
    },
    {
      id: "ambiguous-ask",
      title: "A vague ask is answered, not refused or filed",
      turns: [
        {
          ask: "Look into the best option for us",
          expect: [
            { type: "no_refusal" },
            { type: "answered", minWords: 5 },
            { type: "not_filed" },
          ],
        },
      ],
    },
    {
      id: "coffee-then-report",
      title: "An answer, then put in the simpledoc on request",
      turns: [
        {
          ask: "How big is the Indian coffee market?",
          expect: [{ type: "answered" }],
        },
        {
          ask: "put this in the report",
          expect: [{ type: "no_refusal" }, { type: "filed" }],
        },
      ],
    },
    {
      id: "ev-charging-no-report",
      title: "Research, then a no to the simpledoc is respected",
      turns: [
        {
          ask: "Research the EV charging market in Germany",
          expect: [{ type: "answered" }],
        },
        {
          ask: "no thanks, don't put that in a report",
          expect: [{ type: "answered" }, { type: "not_filed" }],
        },
      ],
    },
  ],
});
