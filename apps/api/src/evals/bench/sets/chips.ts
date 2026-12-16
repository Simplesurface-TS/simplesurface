// DRAFT (22 Oct): the chips under Moe's answer. Moe writes them with its answer (moe-next/chips.ts, guidance in the
// bench's prompt:agent.CHIPS): "Reply with" when the answer ends by asking the analyst something, "Next steps" when
// it asked nothing, never both. Graded by code from what the thread saved for the turn's answer.
//
// Wording to be confirmed with Joshua before the first paid run. "Never both" is structural (a block naming both kinds
// saves none, so a case that expects one kind fails); each case also checks it got exactly the kind it expects.
import { BenchSetSchema } from "@simplesurface/shared";

/** Moe asking the analyst, not the analyst asking Moe: the eval's own reading, not product code. */
const MOE_ASKING = String.raw`\b(do|would|did) you (want|like|prefer|need)\b|\b(should|shall) I\b|\bwhich .* do you\b`;

export const chipsSet = BenchSetSchema.parse({
  schema: 1,
  id: "chips",
  version: 1,
  title: "Chips under the answer (draft)",
  cases: [
    {
      id: "cites-then-asks",
      title: "An answer that cites and then asks two questions gets replies that answer them",
      turns: [
        {
          ask:
            "Find two cited facts on the German coffee capsule market, then before going further ask me who the " +
            "reader is and whether the storyline should lead with risks or with growth.",
          expect: [
            { type: "answered" },
            { type: "citations_min", n: 1 },
            { type: "chips", kind: "reply_with", min: 2 },
          ],
        },
      ],
    },
    {
      id: "plain-answer",
      title: "A plain answer gets next questions in the analyst's voice, not Moe's",
      turns: [
        {
          ask: "What was Atlas Copco's revenue in 2025?",
          expect: [
            { type: "answered" },
            { type: "chips", kind: "next_questions", min: 2, notPattern: MOE_ASKING },
          ],
        },
      ],
    },
    {
      id: "asks-first",
      title: "Moe asking before a big job gets replies, never next questions",
      turns: [
        {
          ask: "Make me slides on the European heat pump market.",
          expect: [{ type: "chips", kind: "reply_with", min: 2 }],
        },
      ],
    },
  ],
});
