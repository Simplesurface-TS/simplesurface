/**
 * Tests for buildNodeContext and buildWorkspaceSummary.
 *
 * These helpers feed the Moe orchestrator's prompt. A wrong
 * shape here quietly degrades research quality — the agent
 * just sees less context without any visible error. So we
 * pin the exact shapes here and fail loudly if they drift.
 */

import { describe, expect, it } from "vitest";
import { buildNodeContext, buildWorkspaceSummary, type CanvasBlock } from "./canvas";

const baseBlock = {
  id: "b1",
  x: 0,
  y: 0,
  width: 300,
  height: 100,
  tags: [],
  locked: false,
  createdAt: "2026-04-15T00:00:00Z",
  updatedAt: "2026-04-15T00:00:00Z",
};

describe("buildNodeContext", () => {
  it("serializes a text block's content directly", () => {
    const block: CanvasBlock = {
      ...baseBlock,
      type: "text",
      data: { type: "text", content: "hello world" },
    };
    const ctx = buildNodeContext(block, []);
    expect(ctx.content).toBe("hello world");
    expect(ctx.blockType).toBe("text");
    expect(ctx.connections).toEqual([]);
  });

  it("pipes a table into markdown-ish rows", () => {
    const block: CanvasBlock = {
      ...baseBlock,
      type: "table",
      data: {
        type: "table",
        columns: [
          { id: "c1", name: "Company", type: "text" },
          { id: "c2", name: "Revenue", type: "currency" },
        ],
        rows: [
          { id: "r1", cells: { c1: "Sun Pharma", c2: "$5.4B" } },
          { id: "r2", cells: { c1: "Cipla", c2: "$3.1B" } },
        ],
      },
    };
    const ctx = buildNodeContext(block, []);
    expect(ctx.content).toContain("Company | Revenue");
    expect(ctx.content).toContain("Sun Pharma | $5.4B");
    expect(ctx.content).toContain("Cipla | $3.1B");
  });

  it("fills missing cells with empty strings (doesn't crash)", () => {
    const block: CanvasBlock = {
      ...baseBlock,
      type: "table",
      data: {
        type: "table",
        columns: [
          { id: "c1", name: "A", type: "text" },
          { id: "c2", name: "B", type: "text" },
        ],
        rows: [{ id: "r1", cells: { c1: "x" } }],
      },
    };
    const ctx = buildNodeContext(block, []);
    expect(ctx.content).toContain("x | ");
  });

  it("prefixes a note with its category", () => {
    const block: CanvasBlock = {
      ...baseBlock,
      type: "note",
      data: {
        type: "note",
        category: "insight",
        content: "Market consolidation accelerating",
        collapsed: false,
      },
    };
    const ctx = buildNodeContext(block, []);
    expect(ctx.content).toBe("[insight] Market consolidation accelerating");
  });

  // Sprint 12.6 (D2.9): the "describes a file block" test case
  // here was retired with FileBlockNode. Files now live in the
  // sidebar, never on the canvas.

  it("describes an image block as an alt-text marker", () => {
    // Sprint 15 — image blocks carry alt text (set at extraction
    // time, e.g. "Extracted from sample-with-table.pdf p.3"); Moe
    // reads it as `[Image: <alt>]`. Without alt, falls back to a
    // generic marker. Provenance lives on block.sourceIds which is
    // unrelated to nodeContext.content.
    const withAlt: CanvasBlock = {
      ...baseBlock,
      type: "image",
      data: {
        type: "image",
        gcsPath: "workspaces/w1/extracted-regions/abc.png",
        widthPx: 800,
        heightPx: 600,
        alt: "Q3 revenue table from acme-10k.pdf",
      },
    };
    expect(buildNodeContext(withAlt, []).content).toBe(
      "[Image: Q3 revenue table from acme-10k.pdf]"
    );

    const withoutAlt: CanvasBlock = {
      ...baseBlock,
      type: "image",
      data: {
        type: "image",
        gcsPath: "workspaces/w1/extracted-regions/def.png",
        widthPx: 400,
        heightPx: 300,
      },
    };
    expect(buildNodeContext(withoutAlt, []).content).toBe("[Image extracted from PDF]");
  });

  it("includes researchPrompt status in its content string", () => {
    const block: CanvasBlock = {
      ...baseBlock,
      type: "researchPrompt",
      data: {
        type: "researchPrompt",
        prompt: "Analyse X",
        status: "running",
        resultBlockIds: [],
      },
    };
    const ctx = buildNodeContext(block, []);
    expect(ctx.content).toBe("Research prompt (running): Analyse X");
  });

  it("walks connections in both directions", () => {
    const block: CanvasBlock = {
      ...baseBlock,
      type: "text",
      data: { type: "text", content: "" },
    };
    const connections = [
      { id: "e1", fromBlockId: "b1", toBlockId: "b2" },
      { id: "e2", fromBlockId: "b3", toBlockId: "b1" },
      // Unrelated connection should be ignored.
      { id: "e3", fromBlockId: "b4", toBlockId: "b5" },
    ];
    const ctx = buildNodeContext(block, connections);
    expect(ctx.connections.sort()).toEqual(["b2", "b3"].sort());
  });
});

describe("buildWorkspaceSummary", () => {
  it("returns an empty-summary sentence when there are no blocks", () => {
    expect(buildWorkspaceSummary([], [])).toContain("0 blocks");
  });

  it("counts blocks by type", () => {
    const blocks: CanvasBlock[] = [
      { ...baseBlock, id: "a", type: "text", data: { type: "text", content: "" } },
      { ...baseBlock, id: "b", type: "text", data: { type: "text", content: "" } },
      {
        ...baseBlock,
        id: "c",
        type: "note",
        data: { type: "note", content: "", category: "insight", collapsed: false },
      },
    ];
    const summary = buildWorkspaceSummary(blocks, []);
    expect(summary).toContain("text");
    expect(summary).toContain("note");
  });

  it("includes each block's id so Moe can form a valid read_block call (2026-06-04)", () => {
    const blocks: CanvasBlock[] = [
      {
        ...baseBlock,
        id: "11111111-1111-1111-1111-111111111111",
        type: "text",
        data: { type: "text", content: "Executive summary draft" },
      },
    ];
    const summary = buildWorkspaceSummary(blocks, []);
    // The id must be present in a parseable `id: <uuid>` form — without
    // it, read_block from free-form chat always failed block_not_found
    // ("the block wasn't accessible").
    expect(summary).toContain("id: 11111111-1111-1111-1111-111111111111");
  });
});
