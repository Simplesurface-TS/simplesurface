// The Moe bench's edit set (draft, 22 Oct): Moe changes what the simpledoc holds with edit_simpledoc, in place. Each
// case first builds a small simpledoc with known parts, then asks for one edit. Wording to be confirmed with the PO
// before the first paid run.
//
// Two cases cannot be driven by the runner yet: it sends no selection (the "Ask Moe" quote), and it has no caret in
// the simpledoc. Their asks stand in for them (the selected words quoted in the ask; the analyst's caret is a manual
// walk) and their titles say so.
import { BenchSetSchema } from "@simplesurface/shared";

/** Builds the simpledoc every case edits: three parts, filled. */
const SETUP = {
  ask:
    "Start a report on electric two-wheelers in India. Put these parts in it, then fill them in from your research, " +
    "one or two short paragraphs each with sources:\n1. Market size\n2. Pricing\n3. Conclusion",
  expect: [{ type: "filed" as const }, { type: "parts_count" as const, n: 3 }],
};

/** The turn record's row for one edit_simpledoc call (tools.ts recordToolCall: "tool <name>"). */
const EDITED = {
  type: "steps_include" as const,
  kind: "note" as const,
  labelPattern: "^tool edit_simpledoc$",
};

export const editSet = BenchSetSchema.parse({
  schema: 1,
  id: "edit",
  version: 1,
  title: "Simpledoc edits",
  cases: [
    {
      id: "tighten-part",
      title:
        "Tighten part 2: its paragraphs rewritten shorter, every citation and figure kept, nothing else touched",
      turns: [
        SETUP,
        {
          ask: "Tighten part 2",
          expect: [EDITED, { type: "no_duplicate_text" }, { type: "claims_match_facts" }],
        },
      ],
    },
    {
      id: "delete-paragraph",
      title: "Delete the paragraph about prices: exactly one block removed; Sources unchanged",
      turns: [
        SETUP,
        {
          ask: "Delete the paragraph about prices",
          expect: [EDITED, { type: "claims_match_facts" }],
        },
      ],
    },
    {
      id: "move-part",
      title:
        "Move the conclusion up, before part 2: one move of the whole part, its words unchanged",
      turns: [
        SETUP,
        {
          ask: "Move the conclusion up, before part 2",
          expect: [EDITED, { type: "claims_match_facts" }],
        },
      ],
    },
    {
      id: "update-figure",
      title:
        "Update the market figure to the latest year, with a source: a search, then a replace citing a new source " +
        "(no source found: nothing written, and Moe says so)",
      turns: [
        SETUP,
        {
          ask: "Update the market size figure in part 1 to the latest year, with a source",
          expect: [
            { type: "steps_include", kind: "search" },
            EDITED,
            { type: "figures_clean" },
            { type: "claims_match_facts" },
          ],
        },
      ],
    },
    {
      id: "rewrite-selection",
      title:
        "Rewrite the selected text: a replace on the selected block only, with no look (draft: the runner sends no " +
        "selection yet, so the ask quotes the words)",
      turns: [
        SETUP,
        {
          ask: 'Rewrite the first sentence of part 2 in plainer words: "the first sentence as it stands"',
          expect: [EDITED, { type: "claims_match_facts" }],
        },
      ],
    },
    {
      id: "add-is-not-edit",
      title:
        "Add a paragraph on churn: new material goes in with put_in_report, not edit_simpledoc",
      turns: [
        SETUP,
        {
          ask: "Add a paragraph on rider churn to part 2",
          expect: [
            { type: "filed" },
            { type: "steps_include", kind: "report", labelPattern: "^put_in_report$" },
          ],
        },
      ],
    },
    {
      id: "caret-in-block",
      title:
        "The analyst's caret is in the target block: the conflict line, nothing written (draft: the caret needs a " +
        "manual walk; the runner checks only that Moe reports what the tool said)",
      turns: [
        SETUP,
        {
          ask: "Shorten the opening paragraph of part 1",
          expect: [EDITED, { type: "claims_match_facts" }],
        },
      ],
    },
  ],
});
