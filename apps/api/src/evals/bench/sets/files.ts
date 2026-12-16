// The Moe bench's files set: what Moe offers and what the file makers hand back, checked from the job rows and the
// files themselves (evals/bench/file-evidence.ts). Turns marked startFile have the runner start the offered file and
// wait for its job before grading. The Excel case needs the file box (docker locally); wording to be confirmed with
// the PO before the first paid run.
//
// Version 2 (19 Oct): the Excel case holds its cost to the tier's cap (it was a flat $0.60, under the serious cap),
// checks the card's untraced note against the result and the card for our own check wording; the slides and Word turns
// check the true reason of a dropped slide, one card per job and the Word summary and sources.
//
// Version 3 (3 Nov, C0): two cases had gone stale when decks S2 landed. `slides-without-a-report` expected no offer for
// "make slides", but an outline card from an empty chat is the designed answer now (the decks set's D1 holds it, with
// the card read from the stored offer); it is retired. `slides-and-word-from-the-report` answered the count picker S2
// removed (`fileAnswers: {slides: "8"}`); it now asks for "8 slides from the simpledoc" and reads the outline card (7
// rows plus the cover, each reference resolving) before the deck is started.
import { BenchSetSchema } from "@simplesurface/shared";

export const filesSet = BenchSetSchema.parse({
  schema: 1,
  id: "files",
  version: 3,
  title: "Files",
  cases: [
    {
      id: "excel-from-research",
      title: "A research answer, made into an XLSX file",
      turns: [
        {
          ask: "How big is the Indian coffee market, and how is it split between instant, roast and ground, and ready-to-drink?",
          expect: [{ type: "answered" }, { type: "citations_min", n: 1 }],
        },
        {
          ask: "Make an Excel of the figures in your last answer",
          startFile: true,
          expect: [
            { type: "file_done", format: "xlsx" },
            { type: "xlsx_clean" },
            { type: "xlsx_ties_hold" },
            { type: "xlsx_note_true" },
            { type: "file_usd_within_tier" },
            { type: "card_no_qa_notes" },
          ],
        },
      ],
    },
    {
      id: "slides-and-word-from-the-report",
      title: "An answer filed in the simpledoc, then slides and a DOCX file made from it",
      turns: [
        {
          ask: "How big is the Indian coffee market?",
          expect: [{ type: "answered" }],
        },
        {
          ask: "put this in the report",
          expect: [{ type: "filed" }],
        },
        {
          ask: "For our internal strategy team. Stay on market size. The one message: the market is small in retail terms but growing fast.",
          expect: [{ type: "answered" }],
        },
        {
          ask: "make 8 slides from the simpledoc",
          startFile: true,
          expect: [
            { type: "card", kind: "outline", rows: { min: 7, max: 7 }, resolves: true },
            { type: "file_done", format: "pptx" },
            { type: "slides_count_within" },
            { type: "slides_no_dropped" },
            { type: "slides_facts_verify" },
            { type: "dropped_reason_true" },
            { type: "one_card_per_job" },
            { type: "card_no_qa_notes" },
          ],
        },
        {
          ask: "make a Word file",
          startFile: true,
          expect: [
            { type: "file_done", format: "docx" },
            { type: "docx_no_placeholders" },
            { type: "docx_parts_in_order" },
            { type: "docx_summary_first" },
            { type: "docx_sources_last" },
          ],
        },
      ],
    },
  ],
});
