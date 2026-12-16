/**
 * Sprint 27.2.1 — v2 → v3 migration parity tests.
 *
 * v3 adds an optional `summary?: BlockSummary` field to oversize-prone
 * block-data variants (text, table, note, agentResult). The migration
 * step is a structural no-op (per design doc §5); these tests lock down
 * that contract:
 *
 *  - A v2 block migrated to v3 has identical fields plus
 *    `summary === undefined`.
 *  - A v3 block with `summary` set roundtrips through migration
 *    (i.e., the field is not stripped).
 *  - A v1 block migrated through v1 → v2 → v3 lands at the expected
 *    final shape.
 *  - `CURRENT_BLOCK_SCHEMA_VERSION` is 3 (sanity check).
 */

import { describe, expect, it } from "vitest";
import {
  CURRENT_BLOCK_SCHEMA_VERSION,
  type BlockSummary,
  type CanvasBlock,
  type NoteBlockData,
  type TableBlockData,
  type TextBlockData,
} from "../types/canvas";
import { migrateBlock } from "./blocks";

const FIXED_SUMMARY: BlockSummary = {
  text: "A condensed prose summary of the block's meaningful content.",
  model: "claude-haiku-4-5",
  promptVersion: "1.0.0",
  sourceHash: "deadbeef".repeat(8), // 64 hex chars (sha-256 length)
  computedAt: "2026-05-05T12:34:56Z",
};

const baseBlock = {
  id: "b1",
  x: 0,
  y: 0,
  width: 200,
  height: 100,
  tags: [] as never[],
  locked: false,
  createdAt: "2026-05-05T00:00:00Z",
  updatedAt: "2026-05-05T00:00:00Z",
};

describe("Sprint 27.2.1 — v2 → v3 migration parity", () => {
  it("CURRENT_BLOCK_SCHEMA_VERSION is 3", () => {
    expect(CURRENT_BLOCK_SCHEMA_VERSION).toBe(3);
  });

  it("v2 text block migrates to v3 with identical fields plus summary===undefined", () => {
    const data: TextBlockData = {
      type: "text",
      content: "hello world",
      caption: "Page 1",
    };
    const block: CanvasBlock = {
      ...baseBlock,
      schemaVersion: 2,
      type: "text",
      data,
    };
    const out = migrateBlock(block);
    expect(out.schemaVersion).toBe(3);
    expect(out.type).toBe("text");
    expect(out.data).toEqual(data);
    if (out.data.type === "text") {
      expect(out.data.summary).toBeUndefined();
    }
  });

  it("v2 table block migrates to v3 with identical fields plus summary===undefined", () => {
    const data: TableBlockData = {
      type: "table",
      columns: [{ id: "c1", name: "Name", type: "text" }],
      rows: [{ id: "r1", cells: { c1: "Alice" } }],
    };
    const block: CanvasBlock = {
      ...baseBlock,
      schemaVersion: 2,
      type: "table",
      data,
    };
    const out = migrateBlock(block);
    expect(out.schemaVersion).toBe(3);
    expect(out.data).toEqual(data);
    if (out.data.type === "table") {
      expect(out.data.summary).toBeUndefined();
    }
  });

  it("v2 note block migrates to v3 with identical fields plus summary===undefined", () => {
    const data: NoteBlockData = {
      type: "note",
      content: "remember to ask about Q3 numbers",
      category: "todo",
      collapsed: false,
    };
    const block: CanvasBlock = {
      ...baseBlock,
      schemaVersion: 2,
      type: "note",
      data,
    };
    const out = migrateBlock(block);
    expect(out.schemaVersion).toBe(3);
    expect(out.data).toEqual(data);
    if (out.data.type === "note") {
      expect(out.data.summary).toBeUndefined();
    }
  });

  it("v3 text block with summary set roundtrips through migration (not stripped)", () => {
    // A block already at v3 with a populated summary should pass
    // through migrateBlock unchanged. Locks down that we don't
    // accidentally drop the field on idempotent re-reads.
    const data: TextBlockData = {
      type: "text",
      content: "a long block",
      summary: FIXED_SUMMARY,
    };
    const block: CanvasBlock = {
      ...baseBlock,
      schemaVersion: 3,
      type: "text",
      data,
    };
    const out = migrateBlock(block);
    expect(out.schemaVersion).toBe(3);
    expect(out.data).toEqual(data);
    if (out.data.type === "text") {
      expect(out.data.summary).toEqual(FIXED_SUMMARY);
    }
  });

  it("v3 table block with summary set roundtrips through migration (not stripped)", () => {
    const data: TableBlockData = {
      type: "table",
      columns: [{ id: "c1", name: "Name", type: "text" }],
      rows: [{ id: "r1", cells: { c1: "Alice" } }],
      summary: FIXED_SUMMARY,
    };
    const block: CanvasBlock = {
      ...baseBlock,
      schemaVersion: 3,
      type: "table",
      data,
    };
    const out = migrateBlock(block);
    expect(out.schemaVersion).toBe(3);
    if (out.data.type === "table") {
      expect(out.data.summary).toEqual(FIXED_SUMMARY);
    }
  });

  it("v3 note block with summary set roundtrips through migration (not stripped)", () => {
    const data: NoteBlockData = {
      type: "note",
      content: "long note content",
      category: "reference",
      collapsed: false,
      summary: FIXED_SUMMARY,
    };
    const block: CanvasBlock = {
      ...baseBlock,
      schemaVersion: 3,
      type: "note",
      data,
    };
    const out = migrateBlock(block);
    expect(out.schemaVersion).toBe(3);
    if (out.data.type === "note") {
      expect(out.data.summary).toEqual(FIXED_SUMMARY);
    }
  });

  it("v1 text block migrates v1 → v2 → v3 to expected final shape", () => {
    // Missing schemaVersion is treated as v1 by migrateBlock. A
    // non-result-table v1 block sails through both v2 (no shape
    // change for non-result-table data) and v3 (no-op). Final
    // schemaVersion is 3 with summary unset.
    const data: TextBlockData = {
      type: "text",
      content: "very old block",
    };
    const block: CanvasBlock = {
      ...baseBlock,
      type: "text",
      data,
      // schemaVersion intentionally omitted → treated as v1
    };
    const out = migrateBlock(block);
    expect(out.schemaVersion).toBe(3);
    expect(out.type).toBe("text");
    expect(out.data).toEqual(data);
    if (out.data.type === "text") {
      expect(out.data.summary).toBeUndefined();
    }
  });

  it("idempotence: v3-with-summary migrated twice deep-equals migrated once", () => {
    const data: TextBlockData = {
      type: "text",
      content: "long content",
      summary: FIXED_SUMMARY,
    };
    const block: CanvasBlock = {
      ...baseBlock,
      schemaVersion: 3,
      type: "text",
      data,
    };
    const once = migrateBlock(block);
    const twice = migrateBlock(once);
    expect(twice).toEqual(once);
  });
});
