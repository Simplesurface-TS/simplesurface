/**
 * Live walk, 2026-10-07: Moe found Gartner's $9.2B for 2025 (inference on AI-optimised cloud only); the report says
 * $29.8B (all inference compute spend). It was shown as a conflict, the analyst picked $9.2B, and the report still
 * said $29.8B. Rules: (a) a conflict is one measure, same period and scope, two values; (b) a different measure is an
 * addition, appended and named; (c) a picked incoming value must leave the old one nowhere in the section.
 */
import { describe, expect, it } from "vitest";
import { planUpdate } from "../engine.js";
import { addedBlocks, differentMeasure, keepConflicts, statesFigure, yearOf } from "../guards.js";
import { buildMaterial, type ThreadMessage } from "../material.js";
import { reportDoc, scriptedModel } from "./fixtures.js";

const DOC_ID = "00000000-0000-4000-8000-0000000000d3";
const TRACKER = "https://marketdata.example.org/inference-spend-tracker-2026";
const SPEND = `Global spending on AI inference compute reached an estimated $29.8B in 2025 [[1]](${TRACKER}).`;

const DOC = `# Inference Report <!-- ss {"sid":"title00001"} -->

## 1.1 Market size <!-- ss {"sid":"size000001"} -->

${SPEND}

| Year | Total |
| --- | --- |
| 2024 | $21.3B |

## Sources

1. [Tracker](${TRACKER}) — ${TRACKER}
`;

const GARTNER = "https://www.gartner.com/en/newsroom/ai-iaas-2025";
const THREAD: ThreadMessage[] = [
  {
    sequenceNum: 2,
    role: "assistant",
    segments: [
      {
        type: "text",
        text: "Gartner puts inference on AI-optimised cloud infrastructure at $9.2B in 2025",
      },
      { type: "cite", sourceIds: ["g1"] },
      { type: "text", text: "." },
    ],
    toolCalls: [],
  },
];
const SOURCES = [{ sourceId: "g1", url: GARTNER, title: "Gartner AI IaaS forecast" }];
const ADDED =
  "Gartner's narrower measure, inference on AI-optimised cloud infrastructure only, is $9.2B in 2025 [1].";

async function plan(writer: { markdown: string; conflicts: unknown[] }) {
  const { json, map } = reportDoc(DOC);
  return planUpdate({
    proposalId: "upd-m",
    threadId: "t1",
    documentId: DOC_ID,
    instructions: "",
    material: buildMaterial({ messages: THREAD, sources: SOURCES, documentId: DOC_ID }),
    doc: { json, map, analystEdited: [] },
    call: scriptedModel({
      planner: [
        JSON.stringify({
          changes: [
            {
              kind: "replace_section",
              targetSid: "size000001",
              label: "Update the market size",
              uses: ["A1"],
            },
          ],
        }),
      ],
      writer: () => JSON.stringify(writer),
    }),
  });
}

/** The section as the writer saw it (local numbers: the chat's Gartner is [1], the document's tracker [2]). */
const CURRENT = [
  SPEND.replace("[[1]]", "[[2]]"),
  "| Year | Total |\n| --- | --- |\n| 2024 | $21.3B |",
].join("\n\n");

describe("(a) a conflict is one measure, same period and scope", () => {
  const section = `Spend reached $29.8B in 2025 [1] and is expected to be $38.4B in 2026 [1].`;
  const material = "Gartner puts it at $9.2B in 2025 [3]. Share was 41% in 2025 [3].";

  it("reads each figure's year from its own sentence, never from a citation or link", () => {
    expect(yearOf("$29.8B", section)).toBe("2025");
    expect(yearOf("$38.4B", section)).toBe("2026");
    expect(yearOf("$29.8B in 2025", "")).toBe("2025");
    expect(yearOf("$5B", `It was $5B [2019](${TRACKER}).`)).toBeNull();
  });

  it("same unit and year, not called a different measure: a conflict", () => {
    expect(keepConflicts([{ existing: "$29.8B", incoming: "$9.2B" }], section, material)).toEqual({
      existing: { value: "$29.8B", cite: 1 },
      incoming: { value: "$9.2B", cite: 3 },
    });
  });

  it("the writer's 'different measure', another year, another unit or no year: never a conflict", () => {
    const pair = { existing: "$29.8B", incoming: "$9.2B" };
    expect(keepConflicts([{ ...pair, same: false }], section, material)).toBeNull();
    expect(
      keepConflicts([{ existing: "$38.4B", incoming: "$9.2B" }], section, material)
    ).toBeNull();
    expect(keepConflicts([{ existing: "$29.8B", incoming: "41%" }], section, material)).toBeNull();
    expect(
      keepConflicts([pair], "Spend reached $29.8B [1].", "Gartner puts it at $9.2B [3].")
    ).toBeNull();
    expect(
      differentMeasure([{ ...pair, same: false, what: "Gartner's view." }], section, material)
    ).toEqual({
      incoming: "$9.2B",
      what: "Gartner's view",
    });
  });
});

describe("(b) a different measure is an addition, appended and named", () => {
  it("a rewrite that keeps the section and adds Gartner's figure becomes an append of the new paragraph", async () => {
    const { proposal, internals } = await plan({
      markdown: `${CURRENT}\n\n${ADDED}`,
      conflicts: [
        {
          existing: "$29.8B",
          incoming: "$9.2B",
          same: false,
          what: "Gartner's narrower measure, cloud inference only",
        },
      ],
    });
    const c = proposal.changes[0]!;
    expect(c.kind).toBe("append_to_section");
    expect(c.conflict).toBeNull();
    expect(c.defaultAccept).toBe(true);
    expect(c.label).toBe("Add Gartner's narrower measure, cloud inference only ($9.2B)");
    expect(c.after).toContain("is $9.2B in 2025 [[2]](https://www.gartner.com/");
    expect(c.after).not.toContain("$29.8B");
    expect(internals.ops.c1).toMatchObject({ kind: "append_to_section", sid: "size000001" });
  });

  it("a rewrite that also changed the section's own text stays a rewrite (never a silent partial append)", () => {
    expect(addedBlocks(CURRENT, `Spend was large.\n\n${ADDED}`)).toBeNull();
    expect(addedBlocks(CURRENT, CURRENT)).toBeNull();
  });
});

describe("(c) a picked incoming value must hold", () => {
  it("checks table cells in their column's unit too", () => {
    expect(
      statesFigure(
        "Table (USD billions)\n\n| Year | Total |\n| --- | --- |\n| 2025 | 29.8 |",
        "$29.8B"
      )
    ).toBe(true);
    expect(statesFigure("Spend was $9.2B in 2025.", "$29.8B in 2025")).toBe(false);
  });
});
