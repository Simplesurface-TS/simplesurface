/**
 * Sprint 15 — Zod schema tests for the PDF extraction surface.
 *
 * These pin the request + response shapes so the API route, the
 * frontend api helper, and the preview panel all agree on what
 * goes over the wire. A drift here surfaces as a Zod parse error
 * at runtime; pinning it as a unit test catches it at typecheck-
 * time + ci-test-time instead.
 */

import { describe, expect, it } from "vitest";
import {
  bboxNormalizedSchema,
  bboxPdfPointsSchema,
  extractRegionImageResponseSchema,
  extractRegionRequestSchema,
  extractRegionResponseSchema,
  extractRegionTableResponseSchema,
} from "./pdf-extraction.js";

describe("bboxPdfPointsSchema", () => {
  it("accepts a positive-area rectangle in PDF point space", () => {
    const result = bboxPdfPointsSchema.safeParse({ x0: 100, y0: 200, x1: 400, y1: 300 });
    expect(result.success).toBe(true);
  });

  it("rejects a zero-area selection (x1 === x0)", () => {
    const result = bboxPdfPointsSchema.safeParse({ x0: 100, y0: 200, x1: 100, y1: 300 });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0].message).toContain("positive width and height");
    }
  });

  it("rejects an inverted rectangle (x1 < x0)", () => {
    const result = bboxPdfPointsSchema.safeParse({ x0: 400, y0: 200, x1: 100, y1: 300 });
    expect(result.success).toBe(false);
  });

  it("rejects negative coordinates", () => {
    const result = bboxPdfPointsSchema.safeParse({ x0: -1, y0: 0, x1: 100, y1: 100 });
    expect(result.success).toBe(false);
  });

  it("rejects non-finite coordinates (NaN, Infinity)", () => {
    const nan = bboxPdfPointsSchema.safeParse({ x0: NaN, y0: 0, x1: 100, y1: 100 });
    const inf = bboxPdfPointsSchema.safeParse({ x0: 0, y0: 0, x1: Infinity, y1: 100 });
    expect(nan.success).toBe(false);
    expect(inf.success).toBe(false);
  });
});

describe("bboxNormalizedSchema", () => {
  it("accepts coords in [0, 1]", () => {
    const result = bboxNormalizedSchema.safeParse({ x0: 0.1, y0: 0.2, x1: 0.5, y1: 0.6 });
    expect(result.success).toBe(true);
  });

  it("rejects coords above 1", () => {
    const result = bboxNormalizedSchema.safeParse({ x0: 0, y0: 0, x1: 1.5, y1: 0.5 });
    expect(result.success).toBe(false);
  });

  it("rejects negative normalized coords", () => {
    const result = bboxNormalizedSchema.safeParse({ x0: -0.1, y0: 0, x1: 1, y1: 1 });
    expect(result.success).toBe(false);
  });
});

describe("extractRegionRequestSchema", () => {
  const validBody = {
    page: 3,
    bbox: { x0: 50, y0: 50, x1: 400, y1: 250 },
    kind: "table" as const,
  };

  it("accepts a valid table extraction request", () => {
    expect(extractRegionRequestSchema.safeParse(validBody).success).toBe(true);
  });

  it("accepts a valid image extraction request", () => {
    expect(extractRegionRequestSchema.safeParse({ ...validBody, kind: "image" }).success).toBe(
      true
    );
  });

  it("rejects page < 1", () => {
    expect(extractRegionRequestSchema.safeParse({ ...validBody, page: 0 }).success).toBe(false);
    expect(extractRegionRequestSchema.safeParse({ ...validBody, page: -1 }).success).toBe(false);
  });

  it("rejects non-integer page", () => {
    expect(extractRegionRequestSchema.safeParse({ ...validBody, page: 1.5 }).success).toBe(false);
  });

  it("rejects unknown kind", () => {
    expect(extractRegionRequestSchema.safeParse({ ...validBody, kind: "ocr" }).success).toBe(false);
  });

  it("rejects missing fields", () => {
    expect(extractRegionRequestSchema.safeParse({ page: 1, kind: "table" }).success).toBe(false);
    expect(
      extractRegionRequestSchema.safeParse({ bbox: validBody.bbox, kind: "table" }).success
    ).toBe(false);
  });

  it("rejects zero-area bbox via the refine on bboxPdfPointsSchema", () => {
    const result = extractRegionRequestSchema.safeParse({
      ...validBody,
      bbox: { x0: 50, y0: 50, x1: 50, y1: 250 },
    });
    expect(result.success).toBe(false);
  });
});

describe("extractRegionTableResponseSchema", () => {
  it("accepts a complete table response", () => {
    const body = {
      kind: "table" as const,
      extractionId: "550e8400-e29b-41d4-a716-446655440000",
      sourceId: "p1",
      pageNumber: 3,
      bboxNormalized: { x0: 0.1, y0: 0.1, x1: 0.5, y1: 0.5 },
      columns: [
        { id: "c1", name: "Region", type: "text" as const },
        { id: "c2", name: "Revenue", type: "currency" as const },
      ],
      rows: [
        { id: "r1", cells: { c1: "APAC", c2: "$1.2B" } },
        { id: "r2", cells: { c1: "EMEA", c2: "$0.8B" } },
      ],
      costUsd: 0.05,
    };
    expect(extractRegionTableResponseSchema.safeParse(body).success).toBe(true);
  });

  it("requires sourceId to match `p\\d+`", () => {
    const result = extractRegionTableResponseSchema.safeParse({
      kind: "table",
      extractionId: "550e8400-e29b-41d4-a716-446655440000",
      sourceId: "s1", // Moe-style; should be rejected
      pageNumber: 1,
      bboxNormalized: { x0: 0, y0: 0, x1: 1, y1: 1 },
      columns: [],
      rows: [],
      costUsd: 0,
    });
    expect(result.success).toBe(false);
  });
});

describe("extractRegionImageResponseSchema", () => {
  it("accepts a complete image response", () => {
    const body = {
      kind: "image" as const,
      extractionId: "550e8400-e29b-41d4-a716-446655440000",
      sourceId: "p2",
      pageNumber: 5,
      bboxNormalized: { x0: 0.2, y0: 0.3, x1: 0.7, y1: 0.6 },
      gcsPath: "workspaces/w1/extracted-regions/abc.png",
      signedUrl: "https://storage.googleapis.com/bucket/object?signed=...",
      signedUrlExpiresAt: "2026-04-28T12:00:00Z",
      widthPx: 800,
      heightPx: 480,
      costUsd: 0.05,
    };
    expect(extractRegionImageResponseSchema.safeParse(body).success).toBe(true);
  });

  it("rejects negative widthPx / heightPx", () => {
    const base = {
      kind: "image" as const,
      extractionId: "550e8400-e29b-41d4-a716-446655440000",
      sourceId: "p1",
      pageNumber: 1,
      bboxNormalized: { x0: 0, y0: 0, x1: 1, y1: 1 },
      gcsPath: "x",
      signedUrl: "https://example.com",
      signedUrlExpiresAt: "2026-04-28T12:00:00Z",
      widthPx: 100,
      heightPx: 100,
      costUsd: 0,
    };
    expect(extractRegionImageResponseSchema.safeParse({ ...base, widthPx: -1 }).success).toBe(
      false
    );
    expect(extractRegionImageResponseSchema.safeParse({ ...base, heightPx: 0 }).success).toBe(
      false
    );
  });
});

describe("extractRegionResponseSchema (discriminated union)", () => {
  it("discriminates table vs image by `kind`", () => {
    const table = {
      kind: "table" as const,
      extractionId: "550e8400-e29b-41d4-a716-446655440000",
      sourceId: "p1",
      pageNumber: 1,
      bboxNormalized: { x0: 0, y0: 0, x1: 1, y1: 1 },
      columns: [],
      rows: [],
      costUsd: 0,
    };
    const image = {
      kind: "image" as const,
      extractionId: "550e8400-e29b-41d4-a716-446655440000",
      sourceId: "p1",
      pageNumber: 1,
      bboxNormalized: { x0: 0, y0: 0, x1: 1, y1: 1 },
      gcsPath: "x",
      signedUrl: "https://example.com",
      signedUrlExpiresAt: "2026-04-28T12:00:00Z",
      widthPx: 100,
      heightPx: 100,
      costUsd: 0,
    };
    expect(extractRegionResponseSchema.safeParse(table).success).toBe(true);
    expect(extractRegionResponseSchema.safeParse(image).success).toBe(true);
  });

  it("rejects mixed shapes (table fields with image kind)", () => {
    const result = extractRegionResponseSchema.safeParse({
      kind: "image",
      extractionId: "550e8400-e29b-41d4-a716-446655440000",
      sourceId: "p1",
      pageNumber: 1,
      bboxNormalized: { x0: 0, y0: 0, x1: 1, y1: 1 },
      // image fields missing; table fields present
      columns: [],
      rows: [],
      costUsd: 0,
    });
    expect(result.success).toBe(false);
  });
});
