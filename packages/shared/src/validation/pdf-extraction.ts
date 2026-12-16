/**
 * Sprint 15 — Zod schemas for the PDF box-select region
 * extraction surface.
 *
 * Single source of truth for:
 *   - request body (POST /workspaces/:wsid/documents/:docId/extract-region)
 *   - both response shapes (kind: "table" | "image")
 *
 * The frontend's `apiExtractRegion` helper (apps/web/lib/api.ts)
 * imports the response types so the Zustand store + preview panel
 * get fully-typed payloads. The API route validates the request
 * with `extractRegionRequestSchema.parse(body)` and validates its
 * own outgoing payload (defense in depth) before reply.
 *
 * Coordinate system: bbox is in PDF point space, top-left origin,
 * 1-indexed page numbers. The API normalizes to 0–1 relative to
 * the page mediabox before passing to Document AI; the bbox in the
 * RESPONSE is the normalized form so the client never needs to
 * re-derive it.
 */

import { z } from "zod";

/**
 * Bounding box in PDF point space, top-left origin. Used for the
 * REQUEST (client → server). Constraints:
 *   - All four coords are non-negative finite numbers.
 *   - x1 strictly greater than x0; y1 strictly greater than y0
 *     (zero-area selections are rejected with a clear error).
 *
 * Upper bounds are NOT enforced here because page sizes vary; the
 * API route validates against the actual page mediabox after PDF
 * page slicing.
 */
export const bboxPdfPointsSchema = z
  .object({
    x0: z.number().finite().min(0),
    y0: z.number().finite().min(0),
    x1: z.number().finite().min(0),
    y1: z.number().finite().min(0),
  })
  .refine((b) => b.x1 > b.x0 && b.y1 > b.y0, {
    message: "bbox must have positive width and height (x1 > x0 and y1 > y0)",
  });

export type BBoxPdfPoints = z.infer<typeof bboxPdfPointsSchema>;

/**
 * Bounding box normalized to 0–1, top-left origin. Used in the
 * RESPONSE so the client never has to know the page mediabox.
 */
export const bboxNormalizedSchema = z
  .object({
    x0: z.number().finite().min(0).max(1),
    y0: z.number().finite().min(0).max(1),
    x1: z.number().finite().min(0).max(1),
    y1: z.number().finite().min(0).max(1),
  })
  .refine((b) => b.x1 > b.x0 && b.y1 > b.y0, {
    message: "normalized bbox must have positive width and height",
  });

export type BBoxNormalized = z.infer<typeof bboxNormalizedSchema>;

/**
 * Request body for POST /extract-region.
 */
export const extractRegionRequestSchema = z.object({
  /** 1-indexed page number; page 1 is the first page of the PDF. */
  page: z.number().int().min(1),
  bbox: bboxPdfPointsSchema,
  kind: z.enum(["table", "image"]),
});

export type ExtractRegionRequest = z.infer<typeof extractRegionRequestSchema>;

/** Column type mirrors the canvas table type (kept independent so this
 * module doesn't pull in the full canvas validation surface). */
const extractedTableColumnSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.enum(["text", "number", "currency", "date", "percentage", "url"]),
  width: z.number().optional(),
});

const extractedTableRowSchema = z.object({
  id: z.string(),
  cells: z.record(z.string(), z.string()),
});

/**
 * Response when kind="table". The `columns` + `rows` map directly
 * onto a canvas TableBlockData on confirm; no further client-side
 * shaping required.
 */
export const extractRegionTableResponseSchema = z.object({
  kind: z.literal("table"),
  /** UUID of the new pdf_extractions row. */
  extractionId: z.string().uuid(),
  /** Synthesized `p\d+` id used for the canvas block's sourceIds[]. */
  sourceId: z.string().regex(/^p\d+$/),
  pageNumber: z.number().int().min(1),
  bboxNormalized: bboxNormalizedSchema,
  columns: z.array(extractedTableColumnSchema),
  rows: z.array(extractedTableRowSchema),
  /** USD cost incurred for telemetry / dashboards. */
  costUsd: z.number().finite().min(0),
});

export type ExtractRegionTableResponse = z.infer<typeof extractRegionTableResponseSchema>;

/**
 * Response when kind="image". The bytes are uploaded to GCS by the
 * server; the client renders via the signed URL until it expires,
 * then re-fetches via the documents/:docId/content endpoint pattern.
 */
export const extractRegionImageResponseSchema = z.object({
  kind: z.literal("image"),
  extractionId: z.string().uuid(),
  sourceId: z.string().regex(/^p\d+$/),
  pageNumber: z.number().int().min(1),
  bboxNormalized: bboxNormalizedSchema,
  /** GCS object path; canonical reference for re-renders. */
  gcsPath: z.string().min(1).max(1000),
  /** Signed URL valid until `signedUrlExpiresAt`. */
  signedUrl: z.string().url(),
  signedUrlExpiresAt: z.string().datetime(),
  widthPx: z.number().int().positive(),
  heightPx: z.number().int().positive(),
  costUsd: z.number().finite().min(0),
});

export type ExtractRegionImageResponse = z.infer<typeof extractRegionImageResponseSchema>;

/**
 * Discriminated union of both response shapes. Use this when the
 * caller does not pre-know the kind (e.g. preview panel that
 * branches on `response.kind`).
 */
export const extractRegionResponseSchema = z.discriminatedUnion("kind", [
  extractRegionTableResponseSchema,
  extractRegionImageResponseSchema,
]);

export type ExtractRegionResponse = z.infer<typeof extractRegionResponseSchema>;
