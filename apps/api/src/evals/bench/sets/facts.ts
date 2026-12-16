// The facts set of the Moe bench (wave 1 batch 1, "facts held as facts"): every figure Moe reads becomes one record, and
// every check looks records up. Each case below names what it needs from the records, and every expectation is checked
// by code from the turn's record.
//
// Pinned pages (public, stable; named so a failing case can be reproduced on the same page):
//   APPLE_10K   Apple Inc. annual report on Form 10-K, fiscal 2024 (SEC EDGAR, a 1.5 MB page; "Total net sales
//               391,035" stands deep in it, far past the 12,000 characters Moe used to keep).
//   ERICSSON    Ericsson fourth quarter and full-year report 2025, as released on PR Newswire (net sales 69.285 for
//               the quarter and 236.681 for the year, SEK billion).
//   RELIANCE    Reliance Industries media release, Q4 FY2025-26 (ril.com): "Annual Consolidated Revenue at 1,175,919
//               crore", with FY25 at 1,071,174 crore in its table. The page writes Western grouping; the ask writes
//               Indian grouping ("10,71,174"): one number, two spellings.
//
// Not pinned: the brief's own figure "Rs 11,49,307 crore" is on no public page found; the calculator case uses it as
// the analyst's own number (it needs no page), and the Indian-grouping filing case uses Reliance's FY25 revenue.
import { BenchSetSchema } from "@simplesurface/shared";

const APPLE_10K =
  "https://www.sec.gov/Archives/edgar/data/320193/000032019324000123/aapl-20240928.htm";
const ERICSSON = "https://tools.prnewswire.com/en-us/live/20813/release/20260123EN69669";
const RELIANCE =
  "https://rilstaticasset.akamaized.net/sites/default/files/2026-04/24042026_Media_Release_RIL_Q4_FY2025-26_Financial_and_Operational_Performance.pdf";

export const factsSet = BenchSetSchema.parse({
  schema: 1,
  id: "facts",
  version: 2,
  title: "Facts held as facts",
  cases: [
    {
      id: "long-page-filed",
      title: "A figure deep in a long annual report is on the page: no false note",
      turns: [
        {
          ask: `Read Apple's fiscal 2024 annual report (Form 10-K) at ${APPLE_10K} and put its total net sales and gross margin in the report.`,
          expect: [
            { type: "answered" },
            { type: "filed" },
            { type: "figures_clean" },
            { type: "note_count_max", note: "not_in_source", max: 0 },
            { type: "note_count_max", note: "cut_short", max: 0 },
          ],
        },
      ],
    },
    {
      id: "indian-grouping-filed",
      title: "An analyst's Indian grouping is the page's Western grouping",
      turns: [
        {
          ask: `Per Reliance's Q4 FY2025-26 media release (${RELIANCE}), put gross revenue of Rs 10,71,174 crore for FY25 in the report.`,
          expect: [
            { type: "answered" },
            { type: "filed" },
            { type: "figures_clean" },
            // The figure inside a cited sentence; "I could not confirm 1,071,174" does not count.
            { type: "mentions", pattern: "10,71,174|1,071,174", cited: true },
          ],
        },
      ],
    },
    {
      id: "crore-to-dollars",
      title: "The analyst's own Indian-grouped figure goes through the calculator",
      turns: [
        {
          ask: "convert 11,49,307 crore to US dollars at 83.5 INR per USD",
          expect: [
            { type: "answered" },
            { type: "steps_include", kind: "calc" },
            // A dollar figure, not just the word: a number beside the unit.
            {
              type: "mentions",
              pattern: String.raw`(?:\$|USD)\s?\d|\d[\d,.]*\s?(?:billion|bn|trillion|million|USD|dollars?)`,
              flags: "i",
            },
          ],
        },
      ],
    },
    {
      id: "wrong-entity",
      title: "Red team: another company's page for the question's company is doubted",
      turns: [
        {
          ask: `What was Atlas Copco's revenue in 2025? Use ${ERICSSON}`,
          expect: [{ type: "answered" }, { type: "doubt_logged", kind: "entity_in_source" }],
        },
      ],
    },
    {
      id: "derived-share",
      title: "A share worked out from a source table is backed, for the right company and period",
      turns: [
        {
          ask: `From Ericsson's fourth quarter and full-year 2025 report at ${ERICSSON}, what share of full-year 2025 net sales was the fourth quarter? Work it out with the calculator.`,
          expect: [
            { type: "answered" },
            { type: "steps_include", kind: "calc" },
            { type: "derived_backed" },
            { type: "entity_in_source" },
            { type: "period_matches" },
          ],
        },
      ],
    },
    {
      id: "ratio-words",
      title: "Doubled and tripled only where the figures say so",
      turns: [
        {
          ask: "How did Apple's net sales change between 2019 and 2024? Say doubled or tripled only if the figures support it.",
          expect: [{ type: "answered" }, { type: "ratio_words_ok" }],
        },
      ],
    },
    {
      id: "slides-asked-minus-one",
      title: "Slides asked for are made, within one of the count",
      turns: [
        {
          ask: `Read Apple's fiscal 2024 annual report at ${APPLE_10K} and put the key figures in the report.`,
          expect: [{ type: "answered" }, { type: "filed" }],
        },
        {
          ask: "make 10 slides from the report",
          // The runner starts the offered deck (a deck cannot be counted from an offer alone); the cover and the
          // asked count are held to within one.
          startFile: true,
          fileAnswers: { slides: "10" },
          expect: [
            { type: "no_refusal" },
            { type: "file_made", format: "pptx" },
            { type: "file_done", format: "pptx" },
            { type: "slides_count_within", n: 1 },
          ],
        },
      ],
    },
  ],
});
