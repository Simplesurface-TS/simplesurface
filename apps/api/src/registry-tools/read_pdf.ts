import { eq, and } from "drizzle-orm";
import {
  readPdfInputSchema,
  MOE_TOOL_DESCRIPTIONS,
  type ReadPdfInput,
} from "@simplesurface/shared";
import type { ToolExecutionContext } from "@simplesurface/registry";
import { documents as documentsTable } from "../db/schema.js";
import { withRLS } from "../db/with-rls.js";
import type { Database } from "../db/index.js";
import { addSpanAttributes } from "../lib/telemetry-helpers.js";
import { READ_RESULT_CHAR_CAP, READ_TRUNCATION_MARKER } from "../lib/context-budget.js";

/**
 * Moe's `read_pdf` tool.
 *
 * Sprint 12.5h: re-pointed from the (now-dropped) `files` table to
 * the unified `documents` table. The tool's wire signature is
 * unchanged — input still has `file_id`, output still has
 * `file_id`/`file_name` — because changing it would force a Moe
 * prompt rewrite and risk a behavioral regression. We look up the
 * document by `file_id` (the GCS object identifier kept on
 * documents.file_id post-unification) and read its bytes from the
 * row's `storage_path`.
 *
 * Looks up the document record, confirms format='pdf' (or MIME
 * substring 'pdf' as a defensive belt), downloads from GCS,
 * extracts text page-by-page via pdf-parse v2 (class API), and
 * returns at most 30 pages filtered by the caller's start/end_page
 * range.
 */
async function execute(
  input: ReadPdfInput,
  context: ToolExecutionContext
): Promise<{
  output: {
    file_id: string;
    file_name: string;
    total_pages: number;
    pages: Array<{ page_number: number; text: string }>;
  };
  resultForClaude: {
    file_id: string;
    file_name: string;
    total_pages: number;
    pages: Array<{ page_number: number; text: string }>;
  };
}> {
  const db = context.db as Database | undefined;
  if (!db) throw new Error("read_pdf_requires_db_in_context");
  if (!context.userId) throw new Error("read_pdf_requires_userId_in_context");
  if (!context.workspaceId) throw new Error("read_pdf_requires_workspaceId_in_context");
  const userId = context.userId;
  const workspaceId = context.workspaceId;
  const orgId = context.orgId ?? null;

  // Sprint 12.5h: lookup pivots from `files.id` to `documents.file_id`.
  // The Moe-facing arg is still called `file_id` so the prompt
  // contract is unchanged; internally it identifies a documents row.
  const [docRecord] = await withRLS(db, { userId, orgId }, (tx) =>
    tx
      .select()
      .from(documentsTable)
      .where(
        and(eq(documentsTable.fileId, input.file_id), eq(documentsTable.workspaceId, workspaceId))
      )
      .limit(1)
  );

  if (!docRecord) {
    throw new Error(`file_not_found: ${input.file_id}`);
  }

  if (docRecord.format !== "pdf" && !docRecord.mimeType.includes("pdf")) {
    throw new Error(`not_a_pdf: ${docRecord.title} (${docRecord.mimeType})`);
  }

  if (!docRecord.storagePath) {
    throw new Error(`file_not_in_storage: ${input.file_id}`);
  }

  // Download the file from GCS
  const isGCS = !!process.env.GCS_BUCKET_NAME || !!process.env.K_SERVICE;
  if (!isGCS) {
    throw new Error("pdf_reading_requires_gcs");
  }

  const { Storage } = await import("@google-cloud/storage");
  const storage = new Storage();
  const bucketName = process.env.GCS_BUCKET_NAME || "GCS_BUCKET_NAME_NOT_SET";
  const gcsFile = storage.bucket(bucketName).file(docRecord.storagePath);

  const [exists] = await gcsFile.exists();
  if (!exists) {
    throw new Error(`file_not_in_storage: ${input.file_id}`);
  }

  const [fileBuffer] = await gcsFile.download();

  // Extract text using pdf-parse v2 (class-based API)
  const { PDFParse } = await import("pdf-parse");
  const parser = new PDFParse({ data: new Uint8Array(fileBuffer) });
  const textResult = await parser.getText();

  const totalPages = textResult.total || 1;

  // Apply page range filter
  const startPage = input.start_page || 1;
  const endPage = Math.min(input.end_page || totalPages, totalPages);

  const rawPages = textResult.pages
    .filter((p: { num: number; text: string }) => p.num >= startPage && p.num <= endPage)
    .slice(0, 30) // Cap at 30 pages to avoid context overflow
    .map((p: { num: number; text: string }) => ({ page_number: p.num, text: p.text.trim() }));

  await parser.destroy();

  // Inc 8.6b — the 30-page cap does NOT bound per-page text, so a dense
  // PDF still overflows the window. Cap TOTAL characters for the MODEL's
  // copy: keep whole pages until the budget, truncate the page that
  // crosses it (with a marker), and drop the rest so the model knows to
  // ask for a narrower page range rather than 400ing the run.
  const cappedPages: Array<{ page_number: number; text: string }> = [];
  let accChars = 0;
  let truncated = false;
  for (const pg of rawPages) {
    const remaining = READ_RESULT_CHAR_CAP - accChars;
    if (remaining <= 0) break;
    if (pg.text.length <= remaining) {
      cappedPages.push(pg);
      accChars += pg.text.length;
    } else {
      cappedPages.push({
        page_number: pg.page_number,
        text: pg.text.slice(0, remaining) + READ_TRUNCATION_MARKER,
      });
      truncated = true; // the crossing page's text was shortened
      break;
    }
  }
  const pagesDropped = rawPages.length - cappedPages.length;
  // Capped if any page was dropped OR the crossing page was sliced (the
  // latter can happen with pagesDropped === 0 when it's the last page).
  const wasCapped = truncated || pagesDropped > 0;

  addSpanAttributes({
    "moe.read_pdf.file_name": docRecord.title,
    "moe.read_pdf.total_pages": totalPages,
    // pages_returned / text_length describe what the MODEL receives
    // (the capped copy); pages_dropped_for_budget is how many of the
    // (post-30-page-cap) pages the context budget then dropped.
    "moe.read_pdf.pages_returned": cappedPages.length,
    "moe.read_pdf.pages_dropped_for_budget": pagesDropped,
    "moe.read_pdf.text_length": cappedPages.reduce(
      (sum: number, p: { text: string }) => sum + p.text.length,
      0
    ),
  });

  // `output` keeps the FULL extracted pages (what the analyst's
  // copy / send-to-canvas consumes, consistent with read_block /
  // read_document); `resultForClaude` carries the budget-capped pages.
  const output = {
    file_id: input.file_id,
    file_name: docRecord.title,
    total_pages: totalPages,
    pages: rawPages,
  };
  const resultForClaude = wasCapped ? { ...output, pages: cappedPages } : output;

  return { output, resultForClaude };
}

export default {
  name: "read_pdf",
  description: MOE_TOOL_DESCRIPTIONS.read_pdf,
  schema: readPdfInputSchema,
  execute,
  metadata: {
    requires_network: false,
    idempotent: true,
  },
};
