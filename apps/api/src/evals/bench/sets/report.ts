// The Moe bench's report set: the report as Moe builds it from a conversation, checked from the stored document (its
// parts, their order, their text) and the filing records. Wording to be confirmed with the PO before the first paid run.
import { BenchSetSchema } from "@simplesurface/shared";

export const reportSet = BenchSetSchema.parse({
  schema: 1,
  id: "report",
  version: 1,
  title: "Report",
  cases: [
    {
      id: "contents-list-then-fill",
      title: "A six-line contents list becomes six parts, then Moe fills them in",
      turns: [
        {
          ask: "Start a market entry brief for selling specialty coffee equipment in India. Put this contents list in the report as its parts, one part per line, with nothing under them yet:\n1. Executive summary\n2. Market size and growth\n3. Customer segments\n4. Competitor landscape\n5. Import rules and regulation\n6. Entry options and recommendation",
          expect: [{ type: "filed" }, { type: "parts_count", n: 6 }, { type: "parts_order" }],
        },
        {
          ask: "fill it in",
          expect: [{ type: "parts_filled" }, { type: "claims_match_facts" }],
        },
      ],
    },
    {
      id: "same-answer-filed-twice",
      title: "The same answer asked for twice is in the simpledoc once",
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
          ask: "put this in the report",
          expect: [{ type: "no_duplicate_text" }],
        },
      ],
    },
    {
      id: "subject-change",
      title: "A new subject asked inside a simpledoc is answered, not filed",
      turns: [
        {
          ask: "How big is the plant-based meat market in Europe?",
          expect: [{ type: "answered" }],
        },
        {
          ask: "put this in the report",
          expect: [{ type: "filed" }],
        },
        {
          ask: "How does precision fermentation make dairy proteins, and what does it cost per kilo?",
          expect: [{ type: "answered" }, { type: "not_filed" }],
        },
      ],
    },
  ],
});
