import { describe, expect, it } from "vitest";
import type { MessageSegment } from "@/components/workspace/moe-prompt";
import type { SessionSource } from "@/lib/sources-api";
import { DAGGER_NOTE } from "@/lib/moe-report";
import { answerToCanvasDraft, chooseOrigin, findAnswerBlocks, flowLayout } from "../moe-canvas";

function source(id: string, title: string, url = `https://example.com/${id}`): SessionSource {
  return {
    id: `row-${id}`,
    source_id: id,
    url,
    title,
    published_at: null,
    excerpt: "",
    created_at: "2026-10-01T00:00:00Z",
  };
}

describe("answerToCanvasDraft", () => {
  it("returns prose only when there is no table, and no table blocks", () => {
    const draft = answerToCanvasDraft({
      segments: [{ type: "text", text: "# Heading\n\nJust prose." }],
      sources: [],
      question: "What is it?",
    });
    expect(draft.tables).toEqual([]);
    expect(draft.text?.title).toBe("What is it?");
    expect(draft.text?.markdown).toContain("Just prose.");
  });

  it("makes a table-only answer a table block and no text block", () => {
    const draft = answerToCanvasDraft({
      segments: [{ type: "text", text: "| A | B |\n|---|---|\n| 1 | **2** |\n" }],
      sources: [],
    });
    expect(draft.text).toBeNull();
    expect(draft.tables).toHaveLength(1);
    expect(draft.tables[0]!.columns.map((c) => c.name)).toEqual(["A", "B"]);
    expect(draft.tables[0]!.rows[0]!.cells).toEqual({ c1: "1", c2: "2" });
  });

  it("takes the numbers the chat showed, links them in the prose, and lists the sources", () => {
    const segments: MessageSegment[] = [
      { type: "text", text: "Acme grew." },
      { type: "cite", toolUseId: "t1", sourceIds: ["s7"] },
      { type: "text", text: " Beta shrank." },
      { type: "cite", toolUseId: "t2", sourceIds: ["s2"] },
    ];
    const draft = answerToCanvasDraft({
      segments,
      sources: [source("s7", "Acme report"), source("s2", "Beta filing")],
    });
    const md = draft.text!.markdown;
    expect(md).toContain("Acme grew. [[1]](https://example.com/s7)");
    expect(md).toContain("Beta shrank. [[2]](https://example.com/s2)");
    expect(md).toContain("- [1] [Acme report](https://example.com/s7)");
    expect(md).toContain("- [2] [Beta filing](https://example.com/s2)");
  });

  it("marks a claim the checker could not fully support, and says what the mark means", () => {
    const draft = answerToCanvasDraft({
      segments: [
        { type: "text", text: "A shaky claim." },
        { type: "cite", toolUseId: "t1", sourceIds: ["s1"], label: "partial" },
      ],
      sources: [source("s1", "One")],
    });
    expect(draft.text!.markdown).toContain("†");
    expect(draft.text!.markdown).toContain(DAGGER_NOTE);
  });

  it("puts a cell's citation on its row, and leaves a citation under the table out of every row", () => {
    const draft = answerToCanvasDraft({
      segments: [
        { type: "text", text: "| Co | Share |\n|---|---|\n| Acme | 14% |" },
        { type: "cite", toolUseId: "t1", sourceIds: ["s1"] },
        { type: "text", text: "\n| Beta | 9% |\n" },
        { type: "cite", toolUseId: "t2", sourceIds: ["s2"] },
        { type: "text", text: "\nDone." },
      ],
      sources: [source("s1", "One"), source("s2", "Two")],
    });
    const table = draft.tables[0]!;
    expect(table.columns.at(-1)).toMatchObject({ name: "Source", type: "citation" });
    expect(table.rows[0]!.citations?.source).toMatchObject({ sourceId: "s1", rank: 1 });
    // The second chip sits on its own line under the table, so it belongs to no row.
    expect(table.rows[1]!.citations).toBeUndefined();
    // …but it is not lost: the sources list has both, and no stray marker line is left in the prose.
    expect(draft.text!.markdown).toContain("- [2] [Two]");
    expect(draft.text!.markdown.split("\n")[0]).toBe("Done.");
  });

  it("ignores a cited source that never loaded rather than inventing a pill", () => {
    const draft = answerToCanvasDraft({
      segments: [
        { type: "text", text: "| A |\n|---|\n| x |" },
        { type: "cite", toolUseId: "t1", sourceIds: ["s9"] },
      ],
      sources: [],
    });
    expect(draft.tables[0]!.columns.map((c) => c.type)).toEqual(["text"]);
    expect(draft.tables[0]!.rows[0]!.citations).toBeUndefined();
  });
});

describe("layout", () => {
  it("wraps blocks into rows at the available width", () => {
    const layout = flowLayout(
      [
        { width: 480, height: 200 },
        { width: 640, height: 300 },
        { width: 480, height: 100 },
      ],
      1200
    );
    expect(layout.offsets).toEqual([
      { x: 0, y: 0 },
      { x: 512, y: 0 },
      { x: 0, y: 332 },
    ]);
  });

  it("moves clear of blocks already on the canvas", () => {
    const visible = { x: 0, y: 0, width: 1000, height: 800 };
    const origin = chooseOrigin({ width: 400, height: 300 }, visible, [
      { x: 0, y: 0, width: 600, height: 500 },
    ]);
    expect(origin).toEqual({ x: 632, y: 40 });
  });
});

describe("findAnswerBlocks", () => {
  const block = (id: string, data: object) =>
    ({ id, type: "text", x: 0, y: 0, width: 1, height: 1, data }) as never;
  it("finds blocks by remembered id, or by run and message number after a reload", () => {
    const blocks = [
      block("a", {}),
      block("b", { sessionId: "r1", sourceMessageSequenceNum: 4 }),
      block("c", { sessionId: "r1", sourceMessageSequenceNum: 5 }),
    ];
    expect(findAnswerBlocks(blocks, { blockIds: ["a"] })).toEqual(["a"]);
    expect(findAnswerBlocks(blocks, { sessionId: "r1", sequenceNum: 4 })).toEqual(["b"]);
    expect(findAnswerBlocks(blocks, { sessionId: "r1" })).toEqual([]);
  });
});
