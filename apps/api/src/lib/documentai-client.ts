/**
 * Sprint 15 — Google Cloud Document AI client wrapper.
 *
 * The extract-region route calls these helpers after the source
 * PDF has already been sliced to a single page (and, for kind=
 * "image", cropped to the user's bbox). This file's job is to
 * wrap the Document AI Form Parser call with:
 *
 *   1. Lazy import of `@google-cloud/documentai` (client startup
 *      is non-trivial; mirror the GCS pattern in routes/documents/
 *      index.ts where the storage client is also lazy-loaded).
 *
 *   2. Explicit `individualPageSelector.pages = [1]` on every call.
 *      Defense in depth: even though the input is already 1 page,
 *      the selector ensures Document AI bills exactly 1 page even
 *      if the caller forgot to slice. Sprint 15's most-load-bearing
 *      cost guard.
 *
 *   3. Typed errors so the route can map "not configured" to 501,
 *      "call failed" to 502, etc., without inspecting the
 *      underlying gRPC error code.
 *
 *   4. Langfuse OTEL span on every call with cost + bytes attributes,
 *      so Sprint 16 (billing) has the data it needs to roll up
 *      Document AI cost per workspace without any further
 *      instrumentation.
 *
 * Region — pinned to the env var `DOCUMENT_AI_LOCATION` (default
 * `eu` per the Sprint 15 plan locks). Form Parser is NOT in
 * asia-south1; cross-region call is intentional and accepted.
 */

import type { BBoxNormalized } from "@simplesurface/shared";
import { addSpanAttributes, withSpan } from "./telemetry-helpers.js";

interface DocumentAiConfig {
  projectId: string;
  location: string;
  processorId: string;
}

/**
 * Singleton-cached client. The Document AI client opens a long-
 * lived gRPC channel to the regional endpoint; reusing the channel
 * across requests is the documented best practice.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let cachedClient: any | undefined;
let cachedConfig: DocumentAiConfig | undefined;

/**
 * Standard-tier list price per page (Google Document AI Form Parser).
 * Corrected 2026-09-02: the Sprint 15 constant said $0.05, which
 * over-recorded every extraction against the real $0.03 list price.
 * Going-forward metering only — historical
 * `metered_usage_events.provider_cost_usd` rows keep the old value.
 * We record the listed price as `cost_usd` on every span + DB row so
 * dashboards have something to roll up.
 */
const STANDARD_TIER_USD_PER_PAGE = 0.03;

/** Thrown when env vars for project/processor are missing. Route
 * maps this to HTTP 501 (Not Implemented). */
export class DocumentAiNotConfiguredError extends Error {
  readonly code = "documentai_not_configured";
  constructor(detail: string) {
    super(`documentai_not_configured: ${detail}`);
    this.name = "DocumentAiNotConfiguredError";
  }
}

/** Thrown when the Document AI call itself fails (network, quota,
 * processor offline). Route maps this to HTTP 502. */
export class DocumentAiCallError extends Error {
  readonly code = "documentai_call_failed";
  readonly cause: unknown;
  constructor(detail: string, cause: unknown) {
    super(`documentai_call_failed: ${detail}`);
    this.name = "DocumentAiCallError";
    this.cause = cause;
  }
}

function readConfig(): DocumentAiConfig {
  const projectId = process.env.GCP_PROJECT_ID || process.env.GCLOUD_PROJECT || "";
  const location = process.env.DOCUMENT_AI_LOCATION || "eu";
  const processorId = process.env.DOCUMENT_AI_PROCESSOR_ID || "";
  if (!projectId) {
    throw new DocumentAiNotConfiguredError("missing GCP_PROJECT_ID / GCLOUD_PROJECT");
  }
  if (!processorId) {
    throw new DocumentAiNotConfiguredError("missing DOCUMENT_AI_PROCESSOR_ID");
  }
  return { projectId, location, processorId };
}

async function getClient(): Promise<{
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: any;
  config: DocumentAiConfig;
}> {
  if (cachedClient && cachedConfig) {
    return { client: cachedClient, config: cachedConfig };
  }

  const config = readConfig();

  // Lazy import — the client SDK is a few MB of dependencies
  // (gRPC + protobuf), only loaded when the first extract-region
  // call lands.
  const documentai = await import("@google-cloud/documentai");
  const DocumentProcessorServiceClient =
    documentai.DocumentProcessorServiceClient || documentai.v1?.DocumentProcessorServiceClient;
  if (!DocumentProcessorServiceClient) {
    throw new DocumentAiCallError(
      "documentai_sdk_export_missing",
      new Error("DocumentProcessorServiceClient not exported")
    );
  }

  // Region-specific endpoint required for non-us regions. Without
  // this, the SDK targets us-documentai.googleapis.com which 404s
  // for processors in eu/asia/etc.
  const apiEndpoint = `${config.location}-documentai.googleapis.com`;

  cachedClient = new DocumentProcessorServiceClient({ apiEndpoint });
  cachedConfig = config;
  return { client: cachedClient, config };
}

function processorPath(config: DocumentAiConfig): string {
  return `projects/${config.projectId}/locations/${config.location}/processors/${config.processorId}`;
}

export interface ExtractedTableShape {
  columns: Array<{ id: string; name: string; type: "text" }>;
  rows: Array<{ id: string; cells: Record<string, string> }>;
}

export interface ExtractTablesResult {
  kind: "table";
  tables: ExtractedTableShape[];
  costUsd: number;
}

export interface ExtractImageResult {
  kind: "image";
  /** Raw image bytes (PNG or JPEG; check content type via the SDK
   * response if you need to disambiguate). Document AI returns the
   * full rendered page image. Sprint 15 callers pre-crop the input
   * PDF to the user's bbox, so this IS the bbox region. */
  bytes: Uint8Array;
  widthPx: number;
  heightPx: number;
  costUsd: number;
}

/**
 * Run Document AI Form Parser against a 1-page PDF buffer; return
 * the structured tables found on that page.
 *
 * Caller responsibility:
 *   - The input MUST be a 1-page PDF (the route uses
 *     `slicePage(...)` first).
 *   - The bbox-filter step (which tables intersect the user's
 *     selection rectangle) happens in the route, NOT here. This
 *     function returns ALL tables on the page.
 *
 * Cost: 1 page billed at Standard tier per call (~$0.03 USD).
 */
export async function extractTablesFromSinglePage(
  singlePagePdfBytes: Uint8Array
): Promise<ExtractTablesResult> {
  return withSpan(
    "documentai.process_document",
    {
      "documentai.kind": "table",
      "documentai.bytes_in": singlePagePdfBytes.byteLength,
      "documentai.tier": "standard",
    },
    async () => {
      const { client, config } = await getClient();
      const name = processorPath(config);

      let response: unknown;
      try {
        const [resp] = await client.processDocument({
          name,
          rawDocument: {
            content: singlePagePdfBytes,
            mimeType: "application/pdf",
          },
          processOptions: {
            // The v1 schema field is `individualPageSelector.pages`
            // (1-indexed integer array). Verified against the v1
            // proto at Phase 2 start. If this name drifts again the
            // integration test will surface it as a 400 from the API.
            individualPageSelector: { pages: [1] },
          },
        });
        response = resp;
      } catch (err) {
        throw new DocumentAiCallError("processDocument failed (tables)", err);
      }

      const document = (response as { document?: unknown })?.document as
        | undefined
        | { text?: string; pages?: Array<{ tables?: unknown[] }> };
      if (!document) {
        throw new DocumentAiCallError("no document in response (tables)", null);
      }

      const docText = document.text ?? "";
      const tables: ExtractedTableShape[] = [];
      for (const page of document.pages ?? []) {
        for (const rawTable of page.tables ?? []) {
          const t = rawTable as {
            headerRows?: Array<{ cells?: unknown[] }>;
            bodyRows?: Array<{ cells?: unknown[] }>;
          };
          const headerRow = t.headerRows?.[0] ?? null;
          const bodyRows = t.bodyRows ?? [];

          const colCount = Math.max(
            headerRow?.cells?.length ?? 0,
            ...bodyRows.map((r) => r.cells?.length ?? 0)
          );
          if (colCount === 0) continue;

          const columns = Array.from({ length: colCount }, (_, i) => ({
            id: `c${i + 1}`,
            name: headerRow
              ? cellText(headerRow.cells?.[i], docText) || `Column ${i + 1}`
              : `Column ${i + 1}`,
            type: "text" as const,
          }));

          const rows = bodyRows.map((r, ri) => {
            const cells: Record<string, string> = {};
            columns.forEach((col, ci) => {
              cells[col.id] = cellText(r.cells?.[ci], docText);
            });
            return { id: `r${ri + 1}`, cells };
          });

          tables.push({ columns, rows });
        }
      }

      addSpanAttributes({
        "documentai.tables_returned": tables.length,
        "documentai.cost_usd": STANDARD_TIER_USD_PER_PAGE,
      });

      return { kind: "table", tables, costUsd: STANDARD_TIER_USD_PER_PAGE };
    }
  );
}

/**
 * Run Document AI against a 1-page PDF buffer (already cropped to
 * the user's bbox by the caller) and return the rendered page
 * image. Because the input is pre-cropped, the returned image IS
 * the bbox region.
 *
 * Caller responsibility:
 *   - Input MUST be a 1-page PDF cropped to the bbox region (the
 *     route uses `slicePageAndCrop(...)` first).
 *
 * Cost: 1 page billed at Standard tier per call (~$0.03 USD).
 */
export async function extractImageFromSinglePage(
  singlePagePdfBytes: Uint8Array
): Promise<ExtractImageResult> {
  return withSpan(
    "documentai.process_document",
    {
      "documentai.kind": "image",
      "documentai.bytes_in": singlePagePdfBytes.byteLength,
      "documentai.tier": "standard",
    },
    async () => {
      const { client, config } = await getClient();
      const name = processorPath(config);

      let response: unknown;
      try {
        const [resp] = await client.processDocument({
          name,
          rawDocument: {
            content: singlePagePdfBytes,
            mimeType: "application/pdf",
          },
          processOptions: {
            individualPageSelector: { pages: [1] },
          },
        });
        response = resp;
      } catch (err) {
        throw new DocumentAiCallError("processDocument failed (image)", err);
      }

      const document = (response as { document?: unknown })?.document as
        | undefined
        | { pages?: Array<{ image?: unknown }> };
      const img = document?.pages?.[0]?.image as
        | undefined
        | { content?: Uint8Array; width?: number | string; height?: number | string };
      if (!img?.content || img.content.byteLength === 0) {
        throw new DocumentAiCallError("no image in response (image)", null);
      }

      const widthPx = Number(img.width ?? 0);
      const heightPx = Number(img.height ?? 0);

      addSpanAttributes({
        "documentai.image_bytes_out": img.content.byteLength,
        "documentai.image_width_px": widthPx,
        "documentai.image_height_px": heightPx,
        "documentai.cost_usd": STANDARD_TIER_USD_PER_PAGE,
      });

      return {
        kind: "image",
        bytes: img.content,
        widthPx,
        heightPx,
        costUsd: STANDARD_TIER_USD_PER_PAGE,
      };
    }
  );
}

/**
 * Convert a bbox in PDF point space (top-left origin) to the
 * normalized 0–1 form Document AI uses internally + the route
 * persists in `pdf_extractions.bbox`. Caller passes the page
 * dimensions read via `readPageDimensions`.
 *
 * Note: this is a pure helper. It's exported here (rather than in
 * pdf-page-slicer) because it's part of the Document AI contract
 * shape, not the PDF manipulation surface.
 */
export function normalizeBbox(
  bboxPoints: { x0: number; y0: number; x1: number; y1: number },
  pageDimensions: { widthPt: number; heightPt: number }
): BBoxNormalized {
  return {
    x0: clamp01(bboxPoints.x0 / pageDimensions.widthPt),
    y0: clamp01(bboxPoints.y0 / pageDimensions.heightPt),
    x1: clamp01(bboxPoints.x1 / pageDimensions.widthPt),
    y1: clamp01(bboxPoints.y1 / pageDimensions.heightPt),
  };
}

function clamp01(n: number): number {
  // NaN → 0 (defensive: a NaN bbox coord is meaningless and we'd
  // rather collapse to a zero-area selection that the route's
  // refine() check rejects, than propagate NaN into Document AI's
  // request payload).
  if (Number.isNaN(n)) return 0;
  // -Infinity → 0; +Infinity → 1. Clamp by direction.
  if (n === Number.POSITIVE_INFINITY) return 1;
  if (n === Number.NEGATIVE_INFINITY) return 0;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

function cellText(cell: unknown, fullText: string): string {
  const c = cell as
    | undefined
    | {
        layout?: {
          textAnchor?: {
            textSegments?: Array<{ startIndex?: number | string; endIndex?: number | string }>;
          };
        };
      };
  const segments = c?.layout?.textAnchor?.textSegments;
  if (!segments) return "";
  let out = "";
  for (const seg of segments) {
    const start = Number(seg.startIndex ?? 0);
    const end = Number(seg.endIndex ?? 0);
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
      out += fullText.slice(start, end);
    }
  }
  return out.trim();
}

/**
 * Test hook — unit tests inject a mock client + config so they
 * don't reach the real Document AI service. Production code never
 * calls these.
 */
export const __testing = {
  resetClient(): void {
    cachedClient = undefined;
    cachedConfig = undefined;
  },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  setClient(mockClient: any, mockConfig: DocumentAiConfig): void {
    cachedClient = mockClient;
    cachedConfig = mockConfig;
  },
  STANDARD_TIER_USD_PER_PAGE,
};
