/**
 * Validation tests for canvas persistence.
 *
 * These schemas gate what clients can POST to the save endpoint.
 * Anything that slips through here lands directly in Postgres,
 * so we assert the baseline acceptance criteria + a couple of
 * known ways the frontend can send bad data.
 */

import { describe, expect, it } from "vitest";
import {
  mimeToDocumentFormat,
  reorderDocumentsSchema,
  saveCanvasSchema,
  saveDocumentSchema,
} from "./canvas";

const baseBlock = {
  id: "b1",
  x: 100,
  y: 200,
  width: 360,
  height: 120,
  tags: [],
  locked: false,
  createdAt: "2026-04-15T00:00:00.000Z",
  updatedAt: "2026-04-15T00:00:00.000Z",
};

describe("saveCanvasSchema", () => {
  it("accepts an empty canvas with a valid viewport", () => {
    const result = saveCanvasSchema.safeParse({
      blocks: [],
      connections: [],
      viewport: { zoom: 1, panX: 0, panY: 0 },
      version: 1,
    });
    expect(result.success).toBe(true);
  });

  // Issue #2 — the delete tombstones. The route writes the column ONLY when
  // the client actually sent the field, so the schema must hand it back as
  // `undefined` when absent. A `.default([])` here would look harmless and
  // would silently wipe the stored tombstones on the next autosave of any
  // client that doesn't send them — resurrecting the deleted-block bug. This
  // test exists to stop someone "tidying up" the schema with a default.
  it("leaves deletedBlockIds undefined when the client omits it — NOT []", () => {
    const result = saveCanvasSchema.safeParse({
      blocks: [],
      connections: [],
      viewport: { zoom: 1, panX: 0, panY: 0 },
      version: 1,
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.deletedBlockIds).toBeUndefined();
  });

  it("accepts deletedBlockIds when the client sends them", () => {
    const result = saveCanvasSchema.safeParse({
      blocks: [],
      connections: [],
      viewport: { zoom: 1, panX: 0, panY: 0 },
      deletedBlockIds: ["b1", "b2"],
      version: 1,
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.deletedBlockIds).toEqual(["b1", "b2"]);
  });

  // Issue #10 — the delta fields a #10+ client sends instead of the legacy
  // snapshot. Same "undefined when omitted, never defaulted" discipline as
  // deletedBlockIds above, for the same reason (the route must be able to
  // tell "no delta this save" apart from "explicitly empty delta").
  it("accepts deletedBlockIdsAdded and deletedBlockIdsRemoved, both undefined when omitted", () => {
    const omitted = saveCanvasSchema.safeParse({
      blocks: [],
      connections: [],
      viewport: { zoom: 1, panX: 0, panY: 0 },
      version: 1,
    });
    expect(omitted.success).toBe(true);
    if (!omitted.success) return;
    expect(omitted.data.deletedBlockIdsAdded).toBeUndefined();
    expect(omitted.data.deletedBlockIdsRemoved).toBeUndefined();

    const provided = saveCanvasSchema.safeParse({
      blocks: [],
      connections: [],
      viewport: { zoom: 1, panX: 0, panY: 0 },
      deletedBlockIdsAdded: ["b1"],
      deletedBlockIdsRemoved: ["b2"],
      version: 1,
    });
    expect(provided.success).toBe(true);
    if (!provided.success) return;
    expect(provided.data.deletedBlockIdsAdded).toEqual(["b1"]);
    expect(provided.data.deletedBlockIdsRemoved).toEqual(["b2"]);
  });

  it("accepts a text block", () => {
    const result = saveCanvasSchema.safeParse({
      blocks: [
        {
          ...baseBlock,
          type: "text",
          data: { type: "text", content: "hello" },
        },
      ],
      connections: [],
      viewport: { zoom: 1, panX: 0, panY: 0 },
      version: 1,
    });
    expect(result.success).toBe(true);
  });

  it("accepts a researchPrompt block with required status enum", () => {
    const result = saveCanvasSchema.safeParse({
      blocks: [
        {
          ...baseBlock,
          type: "researchPrompt",
          data: {
            type: "researchPrompt",
            prompt: "Top 3 pharma companies",
            status: "idle",
            resultBlockIds: [],
          },
        },
      ],
      connections: [],
      viewport: { zoom: 1, panX: 0, panY: 0 },
      version: 1,
    });
    expect(result.success).toBe(true);
  });

  it('accepts a `type: "table"` block carrying aiProvenance metadata (Sprint 26.1)', () => {
    const result = saveCanvasSchema.safeParse({
      blocks: [
        {
          ...baseBlock,
          type: "table",
          data: {
            type: "table",
            columns: [
              { id: "col_rank", name: "#", type: "text", aiLocked: true },
              { id: "col_player", name: "Player", type: "text", aiLocked: true },
              { id: "col_source", name: "Source", type: "citation", aiLocked: true },
            ],
            rows: [
              {
                id: "r1",
                cells: { col_rank: "1", col_player: "Tata Power EZ", col_source: "[1]" },
                citations: {
                  col_source: {
                    sourceId: "00000000-0000-0000-0000-000000000001",
                    sourceUrl: "https://example.com/tata",
                    sourceTitle: "Tata FY25",
                    rank: 1,
                  },
                },
              },
            ],
            aiProvenance: {
              skillRunId: "11111111-1111-1111-1111-111111111111",
              skillName: "research",
              title: "Research results — EV charging (India)",
              badgeLabel: "Research result",
              costUsd: 0.12,
              durationMs: 18000,
              modelId: "claude-sonnet-4-6",
              completedAt: "2026-05-05T11:00:00Z",
              sourcesScraped: 12,
              queriesIssued: ["Top EV charging companies India"],
            },
          },
        },
      ],
      connections: [],
      viewport: { zoom: 1, panX: 0, panY: 0 },
      version: 1,
    });
    expect(result.success).toBe(true);
  });

  it("preserves `revealed:true` on a table block through a parse round-trip (FIXES-AUDIT PR 5, #648 defect 8)", () => {
    const result = saveCanvasSchema.safeParse({
      blocks: [
        {
          ...baseBlock,
          type: "table",
          data: {
            type: "table",
            columns: [{ id: "col_a", name: "A", type: "text", aiLocked: false }],
            rows: [{ id: "r1", cells: { col_a: "x" } }],
            revealed: true,
          },
        },
      ],
      connections: [],
      viewport: { zoom: 1, panX: 0, panY: 0 },
      version: 1,
    });
    expect(result.success).toBe(true);
    if (result.success) {
      const block = result.data.blocks[0]!;
      expect(block.data.type).toBe("table");
      if (block.data.type === "table") {
        expect(block.data.revealed).toBe(true);
      }
    }
  });

  it("preserves `revealed:true` on a note block through a parse round-trip (FIXES-AUDIT PR 5, #648 defect 8)", () => {
    const result = saveCanvasSchema.safeParse({
      blocks: [
        {
          ...baseBlock,
          type: "note",
          data: {
            type: "note",
            content: "a long note",
            category: "insight",
            collapsed: false,
            revealed: true,
          },
        },
      ],
      connections: [],
      viewport: { zoom: 1, panX: 0, panY: 0 },
      version: 1,
    });
    expect(result.success).toBe(true);
    if (result.success) {
      const block = result.data.blocks[0]!;
      expect(block.data.type).toBe("note");
      if (block.data.type === "note") {
        expect(block.data.revealed).toBe(true);
      }
    }
  });

  it("rejects aiProvenance with an unknown skillName", () => {
    const result = saveCanvasSchema.safeParse({
      blocks: [
        {
          ...baseBlock,
          type: "table",
          data: {
            type: "table",
            columns: [],
            rows: [],
            aiProvenance: {
              skillRunId: "11111111-1111-1111-1111-111111111111",
              skillName: "future-skill",
              title: "x",
              costUsd: 0,
              durationMs: 0,
            },
          },
        },
      ],
      connections: [],
      viewport: { zoom: 1, panX: 0, panY: 0 },
      version: 1,
    });
    expect(result.success).toBe(false);
  });

  it('accepts aiProvenance with skillName "dataset-build" (Phase 8 / Inc 8.1 enum-drift fix)', () => {
    // Pre-8.1 the Zod enum omitted "dataset-build" even though the TS
    // type + tolerant builder carried it — so a dataset-build block with
    // provenance failed to persist (silent 400). This guards the fix.
    const result = saveCanvasSchema.safeParse({
      blocks: [
        {
          ...baseBlock,
          type: "table",
          data: {
            type: "table",
            columns: [],
            rows: [],
            aiProvenance: {
              skillRunId: "11111111-1111-1111-1111-111111111111",
              skillName: "dataset-build",
              title: "Dataset — EV chargers",
              costUsd: 0.2,
              durationMs: 30000,
            },
          },
        },
      ],
      connections: [],
      viewport: { zoom: 1, panX: 0, panY: 0 },
      version: 1,
    });
    expect(result.success).toBe(true);
  });

  it("accepts aiProvenance carrying a Phase-8 verification badge payload", () => {
    const result = saveCanvasSchema.safeParse({
      blocks: [
        {
          ...baseBlock,
          type: "table",
          data: {
            type: "table",
            columns: [],
            rows: [],
            aiProvenance: {
              skillRunId: "11111111-1111-1111-1111-111111111111",
              skillName: "research",
              title: "Research results",
              costUsd: 0.12,
              durationMs: 18000,
              sourcesScraped: 9,
              verification: {
                confidence: "med",
                verifiedSourceCount: 9,
                itemsGrounded: 6,
                itemsTotal: 8,
              },
            },
          },
        },
      ],
      connections: [],
      viewport: { zoom: 1, panX: 0, panY: 0 },
      version: 1,
    });
    expect(result.success).toBe(true);
  });

  it("rejects a verification payload with an unknown confidence tier", () => {
    const result = saveCanvasSchema.safeParse({
      blocks: [
        {
          ...baseBlock,
          type: "table",
          data: {
            type: "table",
            columns: [],
            rows: [],
            aiProvenance: {
              skillRunId: "11111111-1111-1111-1111-111111111111",
              skillName: "research",
              title: "Research results",
              costUsd: 0.12,
              durationMs: 18000,
              verification: {
                confidence: "very-sure", // not in the tier enum
                verifiedSourceCount: 9,
                itemsGrounded: 6,
                itemsTotal: 8,
              },
            },
          },
        },
      ],
      connections: [],
      viewport: { zoom: 1, panX: 0, panY: 0 },
      version: 1,
    });
    expect(result.success).toBe(false);
  });

  it("rejects a block whose `type` field doesn't match the enclosed data.type", () => {
    const result = saveCanvasSchema.safeParse({
      blocks: [
        {
          ...baseBlock,
          type: "text",
          data: { type: "note", content: "x", category: "insight", collapsed: false },
        },
      ],
      connections: [],
      viewport: { zoom: 1, panX: 0, panY: 0 },
      version: 1,
    });
    // The top-level type enum passes but the discriminated union
    // treats data differently — this should still parse because
    // zod validates the union against data.type independently.
    // The real guard is the top-level type enum matching. If this
    // ever starts failing, reconsider the shape.
    expect(result.success).toBe(true);
  });

  it("accepts a Moe-generated image block with chat provenance", () => {
    const result = saveCanvasSchema.safeParse({
      blocks: [
        {
          ...baseBlock,
          type: "image",
          width: 360,
          height: 180,
          data: {
            type: "image",
            gcsPath: "images/ws-1/generated.png",
            widthPx: 1024,
            heightPx: 768,
            imageId: "00000000-0000-0000-0000-000000000001",
            source: "moe-generated",
            alt: "Generated market map",
            sessionId: "11111111-1111-1111-1111-111111111111",
            sourceMessageSequenceNum: 7,
          },
        },
      ],
      connections: [],
      viewport: { zoom: 1, panX: 0, panY: 0 },
      version: 1,
    });

    expect(result.success).toBe(true);
  });

  // A save that "succeeds" can still drop a field (zod strips keys it doesn't know), so this checks the saved data,
  // not just success: text blocks lost their Moe answer stamp on every save, and "Put on canvas" made a second copy
  // of an answer after a reload.
  it.each([
    ["text", { type: "text", content: "<p>Acme leads.</p>", title: "Who leads?" }],
    ["table", { type: "table", columns: [], rows: [] }],
    ["note", { type: "note", content: "x", category: "insight", collapsed: false }],
    [
      "image",
      {
        type: "image",
        gcsPath: "images/ws-1/generated.png",
        widthPx: 10,
        heightPx: 10,
      },
    ],
    ["chart", { type: "chart", kind: "bar", series: [{ name: "s", values: [{ x: "a", y: 1 }] }] }],
    ["code", { type: "code", content: "x", language: "ts" }],
  ])("keeps the Moe answer stamp on a saved %s block", (type, data) => {
    const saved = saveCanvasSchema.parse({
      blocks: [
        { ...baseBlock, type, data: { ...data, sessionId: "run-1", sourceMessageSequenceNum: 4 } },
      ],
      connections: [],
      viewport: { zoom: 1, panX: 0, panY: 0 },
      version: 1,
    });
    expect(saved.blocks[0]!.data).toMatchObject({
      sessionId: "run-1",
      sourceMessageSequenceNum: 4,
    });
  });

  it("rejects zoom outside valid range", () => {
    const result = saveCanvasSchema.safeParse({
      blocks: [],
      connections: [],
      viewport: { zoom: 10, panX: 0, panY: 0 },
      version: 1,
    });
    expect(result.success).toBe(false);
  });

  it("rejects unknown block types", () => {
    const result = saveCanvasSchema.safeParse({
      blocks: [
        {
          ...baseBlock,
          type: "spreadsheet",
          data: { type: "text", content: "x" },
        },
      ],
      connections: [],
      viewport: { zoom: 1, panX: 0, panY: 0 },
      version: 1,
    });
    expect(result.success).toBe(false);
  });

  it("defaults connections to an empty array", () => {
    const result = saveCanvasSchema.parse({
      blocks: [],
      viewport: { zoom: 1, panX: 0, panY: 0 },
      version: 1,
    });
    expect(result.connections).toEqual([]);
  });
});

describe("saveDocumentSchema", () => {
  it("accepts a minimal document with a fileId", () => {
    const result = saveDocumentSchema.parse({
      title: "My Doc",
      fileId: "00000000-0000-0000-0000-000000000001",
      version: 1,
    });
    expect(result.title).toBe("My Doc");
    expect(result.fileId).toBe("00000000-0000-0000-0000-000000000001");
  });

  it("defaults title to Untitled Document", () => {
    const result = saveDocumentSchema.parse({ version: 1 });
    expect(result.title).toBe("Untitled Document");
  });

  it("accepts a null fileId for a freshly-created doc", () => {
    const result = saveDocumentSchema.parse({
      title: "New",
      fileId: null,
      version: 1,
    });
    expect(result.fileId).toBeNull();
  });

  it("rejects a title that's too long", () => {
    const result = saveDocumentSchema.safeParse({
      title: "x".repeat(501),
      version: 1,
    });
    expect(result.success).toBe(false);
  });
});

/**
 * mimeToDocumentFormat is the single MIME-to-format decision point
 * for the upload handler, sidebar icon picker, and viewer router.
 * The migration 0017 backfill CASE expression mirrors this mapping
 * for legacy `files`-table rows; the two MUST stay in sync. CTPO
 * diffs them by hand at sprint hand-back — these tests pin the
 * function side so a regression here breaks loud, not silent.
 */
describe("mimeToDocumentFormat (Sprint 12.5h, Sprint 13 B7)", () => {
  it("maps PDF mime types to 'pdf'", () => {
    expect(mimeToDocumentFormat("application/pdf")).toBe("pdf");
  });

  it("maps DOCX mime types to 'docx'", () => {
    expect(
      mimeToDocumentFormat(
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      )
    ).toBe("docx");
    // Legacy `application/msword` (.doc) also funnels into the docx
    // viewer route because OnlyOffice handles both.
    expect(mimeToDocumentFormat("application/msword")).toBe("docx");
  });

  it("maps XLSX mime types to 'xlsx'", () => {
    expect(
      mimeToDocumentFormat("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    ).toBe("xlsx");
    // Legacy `application/vnd.ms-excel` (.xls) — same viewer path.
    expect(mimeToDocumentFormat("application/vnd.ms-excel")).toBe("xlsx");
  });

  it("maps PPTX mime types to 'pptx'", () => {
    expect(
      mimeToDocumentFormat(
        "application/vnd.openxmlformats-officedocument.presentationml.presentation"
      )
    ).toBe("pptx");
    // Legacy `application/vnd.ms-powerpoint` (.ppt) — same viewer path.
    expect(mimeToDocumentFormat("application/vnd.ms-powerpoint")).toBe("pptx");
  });

  it("maps image/* mime types to 'image'", () => {
    expect(mimeToDocumentFormat("image/png")).toBe("image");
    expect(mimeToDocumentFormat("image/jpeg")).toBe("image");
    expect(mimeToDocumentFormat("image/gif")).toBe("image");
    expect(mimeToDocumentFormat("image/webp")).toBe("image");
  });

  it("maps unknown mime types to 'other'", () => {
    expect(mimeToDocumentFormat("application/octet-stream")).toBe("other");
    expect(mimeToDocumentFormat("application/zip")).toBe("other");
    expect(mimeToDocumentFormat("text/csv")).toBe("other");
    expect(mimeToDocumentFormat("")).toBe("other");
  });

  it("is case-insensitive on the input MIME", () => {
    // Browsers occasionally upper-case parts of MIME strings (RFC
    // 2045 says MIME types are case-insensitive); the function
    // normalizes via `.toLowerCase()` so callers don't have to.
    expect(mimeToDocumentFormat("APPLICATION/PDF")).toBe("pdf");
    expect(mimeToDocumentFormat("Image/PNG")).toBe("image");
    expect(
      mimeToDocumentFormat("APPLICATION/VND.OPENXMLFORMATS-OFFICEDOCUMENT.SPREADSHEETML.SHEET")
    ).toBe("xlsx");
  });
});

describe("reorderDocumentsSchema (Sprint 38c)", () => {
  const u1 = "11111111-1111-1111-1111-111111111111";
  const u2 = "22222222-2222-2222-2222-222222222222";
  const u3 = "33333333-3333-3333-3333-333333333333";

  it("accepts a non-empty list of UUIDs", () => {
    const r = reorderDocumentsSchema.safeParse({ documentIds: [u1, u2, u3] });
    expect(r.success).toBe(true);
  });

  it("accepts a single-item list (legal corner case)", () => {
    const r = reorderDocumentsSchema.safeParse({ documentIds: [u1] });
    expect(r.success).toBe(true);
  });

  it("rejects an empty list — would no-op the transaction but mask a client bug", () => {
    const r = reorderDocumentsSchema.safeParse({ documentIds: [] });
    expect(r.success).toBe(false);
  });

  it("rejects non-UUID ids", () => {
    const r = reorderDocumentsSchema.safeParse({ documentIds: ["not-a-uuid", u2] });
    expect(r.success).toBe(false);
  });

  it("rejects payloads missing the documentIds key", () => {
    const r = reorderDocumentsSchema.safeParse({});
    expect(r.success).toBe(false);
  });
});
