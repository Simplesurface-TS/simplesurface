/**
 * Smoke-run catches, fixed: a conflict's incoming figure never reaches the document through another change unless
 * chosen; table cells read in their table's stated unit; new headings at a sane level; material sent per part.
 */
import { describe, expect, it } from "vitest";
import { headingLevelFor, planUpdate, piecesFor } from "../engine.js";
import { dropUnsupportedNumbers, lostRowLine, restoreDroppedRows } from "../guards.js";
import { buildMaterial, type ThreadMessage } from "../material.js";
import { REPORT_MD, SOURCES, THREAD, reportDoc, scriptedModel } from "./fixtures.js";

const DOC = "00000000-0000-4000-8000-0000000000d1";

const REPORT_WITH_TABLE = `# EV Market Report <!-- ss {"sid":"title00001"} -->

## Market size <!-- ss {"sid":"market0001"} -->

The global EV market was worth $16.1B in 2023.

| Year | Size |
| --- | --- |
| 2023 | $16.1B |
| 2024 | $17.0B |
`;

async function planWithLeak() {
  // Same measure, same year: a real conflict ($16.1B and $18.2B, both for 2025).
  const { json, map } = reportDoc(REPORT_MD.replace("$16.1B in 2023", "$16.1B in 2025"));
  const model = scriptedModel({
    planner: [
      JSON.stringify({
        changes: [
          {
            kind: "replace_section",
            targetSid: "market0001",
            label: "Update the market size",
            uses: ["A1.1"],
          },
          {
            kind: "add_section",
            afterSid: "players001",
            title: "2025 sales",
            level: 2,
            label: "Add 2025 sales",
            uses: ["A1.1"],
          },
        ],
      }),
    ],
    writer: (_user, system) =>
      JSON.stringify(
        system.includes("new section")
          ? {
              // The leak: the new section repeats the conflicting figure.
              markdown:
                "The global EV market reached $18.2B in 2025 [1]. BYD sold 4.3 million cars [2].",
              conflicts: [],
            }
          : {
              markdown: "The global EV market reached $18.2B in 2025 [1].",
              conflicts: [{ existing: "$16.1B", incoming: "$18.2B" }],
            }
      ),
  });
  return planUpdate({
    proposalId: "upd-x",
    threadId: "t",
    documentId: DOC,
    instructions: "",
    material: buildMaterial({ messages: THREAD, sources: SOURCES, documentId: DOC }),
    doc: { json, map, analystEdited: [] },
    call: model,
  });
}

describe("a conflict's incoming figure goes in only when chosen", () => {
  it("the change that repeats the conflict's incoming figure depends on the conflict", async () => {
    const { proposal, internals } = await planWithLeak();
    expect(proposal.changes.map((c) => c.kind)).toEqual(["conflict", "add_section"]);
    expect(internals.dependsOn.c2).toEqual([
      expect.objectContaining({ conflictId: "c1", units: [expect.stringContaining("$18.2B")] }),
    ]);
  });
});

describe("table cells read in their table's own unit", () => {
  const material = "Global inference compute spend is now put at $44.9B in 2027 [2].";
  const table = (caption: string, header = "| Year | Total |") =>
    [caption, "", header, "| --- | --- |", "| 2027 | 44.9 |"].join("\n");

  it("a caption in USD billions makes 44.9 read as $44.9B — the row is kept", () => {
    const out = dropUnsupportedNumbers(table("Table 1. Spend by channel (USD billions)"), [
      material,
    ]);
    expect(out.removed).toBe(0);
  });

  it("a header cell's unit counts too", () => {
    const out = dropUnsupportedNumbers(table("Table 1.", "| Year | Total ($ bn) |"), [material]);
    expect(out.removed).toBe(0);
  });

  it("never guesses another scale: under 'USD millions' 44.9 is $44.9M, not in the sources", () => {
    const out = dropUnsupportedNumbers(table("Table 1. (USD millions)"), [material]);
    expect(out.removedTexts).toEqual(["| 2027 | 44.9 |"]);
  });

  it("with no unit stated, the cell matches as written only", () => {
    expect(dropUnsupportedNumbers(table("Table 1."), [material]).removed).toBe(1);
    expect(dropUnsupportedNumbers(table("Table 1."), ["Spend was 44.9 in 2027."]).removed).toBe(0);
  });

  it("the section's own table cells are allowed in their own unit", () => {
    const section = table("Spend (USD billions)");
    const rewritten = [
      "Spend (USD billions)",
      "",
      "| Year | Total |",
      "| --- | --- |",
      "| 2027 | 44.9 |",
    ].join("\n");
    expect(dropUnsupportedNumbers(rewritten, [section]).removed).toBe(0);
  });
});

describe("new section heading level", () => {
  const { map } = reportDoc(`# Report <!-- ss {"sid":"t000000001"} -->

## Part 1 — Demand <!-- ss {"sid":"p000000001"} -->

### 1.1 Size <!-- ss {"sid":"s000000011"} -->

Text.

### 1.4 Supply <!-- ss {"sid":"s000000014"} -->

Text.

## Part 3 — Regions <!-- ss {"sid":"p000000003"} -->

Text.
`);

  it("a new Part takes the level of the existing Parts, whatever was proposed", () => {
    expect(headingLevelFor(map, "s000000014", "Part 2 — Suppliers", 3)).toBe(2);
    expect(headingLevelFor(map, "s000000014", "Part 2 — Suppliers", null)).toBe(2);
  });

  it("never deeper than the section it follows + 1, never a title", () => {
    expect(headingLevelFor(map, "s000000014", "Detail", 6)).toBe(4);
    expect(headingLevelFor(map, "s000000014", "Sibling", 3)).toBe(3);
    expect(headingLevelFor(map, "s000000014", "Up a level", 2)).toBe(2);
    expect(headingLevelFor(map, "p000000001", "Anything", 1)).toBe(2);
    expect(headingLevelFor(map, null, "Opening section", null)).toBe(2);
  });
});

describe("each change reads only its own material", () => {
  const answer: ThreadMessage = {
    sequenceNum: 2,
    role: "assistant",
    segments: [
      {
        type: "text",
        text: "Intro.\n\n## Part 2 — Suppliers\n\nFour groups.\n\n### Revised 1.1 Market size\n\n$44.9B in 2027.",
      },
    ],
    toolCalls: [],
  };
  const material = buildMaterial({ messages: [answer], sources: [], documentId: DOC });

  it("parts go only where the planner sent them", () => {
    expect(piecesFor(material, ["A1.2"]).map((p) => p.markdown)).toEqual([
      "## Part 2 — Suppliers\n\nFour groups.",
    ]);
    expect(piecesFor(material, ["A1.3"])[0]!.markdown).toContain("$44.9B");
    expect(piecesFor(material, ["A1"])[0]!.markdown).toContain("Intro.");
  });
});

describe("a rewrite never loses a table row silently", () => {
  const before = [
    "Spend by channel (USD billions)",
    "",
    "| Year | Total |",
    "| --- | --- |",
    "| 2026 | 38.4 [1] |",
    "| 2027 | 48.2 [1] |",
    "| 2028 | 60.1 [1] |",
  ].join("\n");

  it("puts a dropped row back where it was", () => {
    const after = before.replace("| 2027 | 48.2 [1] |\n", "");
    const out = restoreDroppedRows(before, `Intro.\n\n${after}\n\nMore.`);
    expect(out.restored).toBe(1);
    expect(out.lost).toEqual([]);
    expect(out.markdown).toContain("| 2026 | 38.4 [1] |\n| 2027 | 48.2 [1] |\n| 2028 | 60.1 [1] |");
  });

  it("an edited row is not a dropped row", () => {
    const after = before.replace("| 2027 | 48.2 [1] |", "| 2027 | 44.9 [2] |");
    const out = restoreDroppedRows(before, after);
    expect(out.restored).toBe(0);
    expect(out.markdown).toContain("| 2027 | 44.9 [2] |");
    expect(out.markdown).not.toContain("48.2");
  });

  it("a row whose whole table was dropped is listed, never silently lost", () => {
    const out = restoreDroppedRows(before, "Only prose now.");
    expect(out.lost).toEqual(["| 2026 | 38.4 [1] |", "| 2027 | 48.2 [1] |", "| 2028 | 60.1 [1] |"]);
    expect(lostRowLine(out.lost[1]!)).toBe(
      "Left out: | 2027 | 48.2 [1] | (the rewrite dropped this row)"
    );
  });

  it("in the engine: the writer drops a row, the proposal still has it", async () => {
    const md = REPORT_WITH_TABLE;
    const { json, map } = reportDoc(md);
    const model = scriptedModel({
      planner: [
        JSON.stringify({
          changes: [
            { kind: "replace_section", targetSid: "market0001", label: "Update", uses: ["A1"] },
          ],
        }),
      ],
      writer: () =>
        JSON.stringify({
          markdown:
            "The global EV market reached $18.2B in 2025 [1].\n\n| Year | Size |\n| --- | --- |\n| 2023 | $16.1B |",
          conflicts: [],
        }),
    });
    const { proposal, internals } = await planUpdate({
      proposalId: "p",
      threadId: "t",
      documentId: DOC,
      instructions: "",
      material: buildMaterial({ messages: THREAD, sources: SOURCES, documentId: DOC }),
      doc: { json, map, analystEdited: [] },
      call: model,
    });
    expect(proposal.changes[0]!.after).toContain("| 2023 | $16.1B |\n| 2024 | $17.0B |");
    expect(internals.dropped.rowsRestored).toBe(1);
  });
});
