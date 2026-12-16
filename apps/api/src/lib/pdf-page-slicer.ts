/**
 * Sprint 15 — pdf-lib helpers for region-bounded extraction.
 *
 * Two operations:
 *
 *   1. `slicePage(pdfBytes, pageNumber)` — returns a 1-page sub-PDF
 *      containing only page N. Used to bound Document AI billing
 *      (Form Parser bills per page processed; sending only the
 *      target page caps the bill at one page).
 *
 *   2. `cropPageToBbox(pdfBytes, bboxNormalized)` — returns the
 *      single-page PDF with mediabox + cropbox set to the bbox
 *      region. Used for kind="image" extraction so the rendered
 *      page image Document AI returns IS the user's region.
 *
 * pdf-lib is pure-JS (no Cairo/Pango/native deps). Designed for
 * the Cloud Run environment where the API runs.
 *
 * Coordinate convention: bbox here is NORMALIZED 0–1 with TOP-LEFT
 * origin (matches what the API route normalizes from PDF point
 * space). pdf-lib internally uses bottom-left origin in PDF point
 * space; we convert.
 */

import type { BBoxNormalized } from "@simplesurface/shared";

/**
 * Extract page N from a multi-page PDF as a 1-page sub-PDF. The
 * returned bytes are a complete, standalone PDF.
 *
 * Why we don't just send the full PDF to Document AI with
 * `individualPageSelector`: defense in depth. If the selector
 * field name is wrong (it has been renamed twice in v1) or the
 * argument is passed incorrectly, the API would still bill the
 * full document. Pre-slicing means a misconfigured call processes
 * a 1-page input regardless.
 *
 * @param pdfBytes raw PDF bytes (Buffer | Uint8Array)
 * @param pageNumber 1-indexed page number (page 1 = first page)
 * @throws Error if pageNumber is out of range or the PDF is malformed
 */
export async function slicePage(
  pdfBytes: Uint8Array | Buffer,
  pageNumber: number
): Promise<Uint8Array> {
  // Lazy import — pdf-lib is heavy (~700KB pure JS). Mirror the
  // GCS lazy-import pattern in routes/documents/index.ts.
  const { PDFDocument } = await import("pdf-lib");

  // ignoreEncryption=true so password-protected PDFs surface a
  // clear error from the page operations rather than during load.
  const sourceDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });

  const pageCount = sourceDoc.getPageCount();
  if (pageNumber < 1 || pageNumber > pageCount) {
    throw new Error(
      `pdf_page_slicer_page_out_of_range: page ${pageNumber} requested but PDF has ${pageCount} pages`
    );
  }

  const targetDoc = await PDFDocument.create();
  // copyPages takes 0-indexed page indices, returns deep-copied
  // PDFPage objects with their resources resolved.
  const [copiedPage] = await targetDoc.copyPages(sourceDoc, [pageNumber - 1]);
  targetDoc.addPage(copiedPage);

  return targetDoc.save({ useObjectStreams: false });
}

/**
 * Crop a single-page PDF to the given bbox by setting both the
 * mediabox AND the cropbox. The mediabox change ensures Document
 * AI sees only the cropped region; the cropbox change ensures
 * any downstream PDF viewer also displays only that region.
 *
 * Coordinate handling:
 *   - Input bbox is NORMALIZED 0–1 with TOP-LEFT origin.
 *   - PDF mediabox uses POINT space with BOTTOM-LEFT origin.
 *   - We compute the page's actual point dimensions, then convert.
 *
 * @param pdfBytes a single-page PDF (caller is expected to have
 *   already invoked `slicePage`).
 * @param bbox bbox in normalized 0–1 coordinates, top-left origin.
 * @throws Error if the input has more than one page (caller
 *   contract violation).
 */
export async function cropPageToBbox(
  pdfBytes: Uint8Array | Buffer,
  bbox: BBoxNormalized
): Promise<Uint8Array> {
  const { PDFDocument } = await import("pdf-lib");

  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  if (doc.getPageCount() !== 1) {
    throw new Error(
      `pdf_page_slicer_expected_single_page: cropPageToBbox requires a 1-page input but got ${doc.getPageCount()}`
    );
  }

  const page = doc.getPages()[0];
  const { width, height } = page.getSize();

  // Convert normalized top-left bbox → point-space bottom-left
  // bbox. y0_pdf = height − y1_top (top edge of region in PDF
  // bottom-left coords); y1_pdf = height − y0_top.
  const x0 = bbox.x0 * width;
  const x1 = bbox.x1 * width;
  const y0 = height - bbox.y1 * height; // bottom edge of bbox in PDF coords
  const y1 = height - bbox.y0 * height; // top edge of bbox in PDF coords

  // setMediaBox + setCropBox use (x, y, width, height) in PDF
  // bottom-left coords. The lower-left corner is (x0, y0).
  page.setMediaBox(x0, y0, x1 - x0, y1 - y0);
  page.setCropBox(x0, y0, x1 - x0, y1 - y0);

  return doc.save({ useObjectStreams: false });
}

/**
 * Convenience: slice a specific page AND crop it to a bbox in one
 * call. The output is a single-page PDF whose page contents are
 * exactly the user's region.
 */
export async function slicePageAndCrop(
  pdfBytes: Uint8Array | Buffer,
  pageNumber: number,
  bboxNormalized: BBoxNormalized
): Promise<Uint8Array> {
  const sliced = await slicePage(pdfBytes, pageNumber);
  return cropPageToBbox(sliced, bboxNormalized);
}

/**
 * Read the page count of a PDF without loading any individual
 * page contents. Used by the API route to validate that a
 * requested page number is in range BEFORE doing the heavier
 * slice + crop + Document AI work.
 */
export async function readPageCount(pdfBytes: Uint8Array | Buffer): Promise<number> {
  const { PDFDocument } = await import("pdf-lib");
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  return doc.getPageCount();
}

/**
 * Read a page's mediabox dimensions (width, height) in PDF
 * points. Used by the API route to convert client-side
 * point-space bbox to normalized 0–1 form.
 */
export async function readPageDimensions(
  pdfBytes: Uint8Array | Buffer,
  pageNumber: number
): Promise<{ widthPt: number; heightPt: number }> {
  const { PDFDocument } = await import("pdf-lib");
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const pageCount = doc.getPageCount();
  if (pageNumber < 1 || pageNumber > pageCount) {
    throw new Error(
      `pdf_page_slicer_page_out_of_range: page ${pageNumber} requested but PDF has ${pageCount} pages`
    );
  }
  const { width, height } = doc.getPages()[pageNumber - 1].getSize();
  return { widthPt: width, heightPt: height };
}
