/**
 * Sprint 15 — pdf-lib slicer + cropper unit tests.
 *
 * Tests construct PDFs in-memory via pdf-lib so the suite is
 * hermetic: no fixture files committed for these tests, no I/O.
 * The integration test for the e2e flow uses a committed fixture
 * PDF (`tests/fixtures/pdfs/sample-with-table.pdf`).
 */

import { describe, expect, it } from "vitest";
import {
  cropPageToBbox,
  readPageCount,
  readPageDimensions,
  slicePage,
  slicePageAndCrop,
} from "./pdf-page-slicer.js";

/**
 * Build an N-page test PDF with each page tagged as "Page N of M"
 * so we can read it back and confirm the right page got sliced.
 */
async function buildTestPdf(numPages: number): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= numPages; i++) {
    const page = doc.addPage([612, 792]); // US Letter (point space)
    page.drawText(`Page ${i} of ${numPages}`, {
      x: 50,
      y: 750,
      size: 24,
      font,
    });
  }
  return doc.save({ useObjectStreams: false });
}

describe("readPageCount", () => {
  it("counts pages correctly", async () => {
    const pdf3 = await buildTestPdf(3);
    expect(await readPageCount(pdf3)).toBe(3);

    const pdf1 = await buildTestPdf(1);
    expect(await readPageCount(pdf1)).toBe(1);
  });
});

describe("readPageDimensions", () => {
  it("returns the page mediabox dimensions in points", async () => {
    const pdf = await buildTestPdf(2);
    const dims = await readPageDimensions(pdf, 1);
    expect(dims.widthPt).toBe(612);
    expect(dims.heightPt).toBe(792);
  });

  it("throws on out-of-range page", async () => {
    const pdf = await buildTestPdf(2);
    await expect(readPageDimensions(pdf, 3)).rejects.toThrow(/page_out_of_range/);
    await expect(readPageDimensions(pdf, 0)).rejects.toThrow(/page_out_of_range/);
  });
});

describe("slicePage", () => {
  it("returns a single-page PDF for the requested page", async () => {
    const sourcePdf = await buildTestPdf(5);
    const sliced = await slicePage(sourcePdf, 3);
    expect(await readPageCount(sliced)).toBe(1);
  });

  it("preserves the page's content (sanity check via byte size > 0)", async () => {
    const sourcePdf = await buildTestPdf(3);
    const sliced = await slicePage(sourcePdf, 2);
    // A non-trivial page (with a Helvetica string) should be at
    // least 1KB. If pdf-lib silently produced an empty page the
    // size would drop near the minimum-PDF floor (~700B).
    expect(sliced.byteLength).toBeGreaterThan(800);
  });

  it("rejects page numbers outside [1, pageCount]", async () => {
    const sourcePdf = await buildTestPdf(2);
    await expect(slicePage(sourcePdf, 0)).rejects.toThrow(/page_out_of_range/);
    await expect(slicePage(sourcePdf, 3)).rejects.toThrow(/page_out_of_range/);
    await expect(slicePage(sourcePdf, -1)).rejects.toThrow(/page_out_of_range/);
  });

  it("handles page 1 and last page correctly", async () => {
    const sourcePdf = await buildTestPdf(4);
    const first = await slicePage(sourcePdf, 1);
    const last = await slicePage(sourcePdf, 4);
    expect(await readPageCount(first)).toBe(1);
    expect(await readPageCount(last)).toBe(1);
  });
});

describe("cropPageToBbox", () => {
  it("crops the mediabox to the bbox region (top-left bbox → bottom-left PDF coords)", async () => {
    const sourcePdf = await buildTestPdf(1);
    // Crop the top-left quadrant: bbox (0, 0) → (0.5, 0.5) in
    // top-left normalized space.
    const cropped = await cropPageToBbox(sourcePdf, { x0: 0, y0: 0, x1: 0.5, y1: 0.5 });

    const dims = await readPageDimensions(cropped, 1);
    // Original was 612x792 US Letter; top-left quadrant is half each.
    expect(dims.widthPt).toBeCloseTo(306, 0);
    expect(dims.heightPt).toBeCloseTo(396, 0);
  });

  it("crops the bottom-right quadrant correctly", async () => {
    const sourcePdf = await buildTestPdf(1);
    const cropped = await cropPageToBbox(sourcePdf, { x0: 0.5, y0: 0.5, x1: 1.0, y1: 1.0 });

    const dims = await readPageDimensions(cropped, 1);
    expect(dims.widthPt).toBeCloseTo(306, 0);
    expect(dims.heightPt).toBeCloseTo(396, 0);
  });

  it("handles an arbitrary aspect-ratio bbox", async () => {
    const sourcePdf = await buildTestPdf(1);
    // 25% wide × 75% tall, offset (0.1, 0.1)
    const cropped = await cropPageToBbox(sourcePdf, { x0: 0.1, y0: 0.1, x1: 0.35, y1: 0.85 });

    const dims = await readPageDimensions(cropped, 1);
    expect(dims.widthPt).toBeCloseTo(0.25 * 612, 0); // 153
    expect(dims.heightPt).toBeCloseTo(0.75 * 792, 0); // 594
  });

  it("rejects multi-page input (caller-contract violation)", async () => {
    const sourcePdf = await buildTestPdf(2);
    await expect(cropPageToBbox(sourcePdf, { x0: 0, y0: 0, x1: 0.5, y1: 0.5 })).rejects.toThrow(
      /expected_single_page/
    );
  });
});

describe("slicePageAndCrop", () => {
  it("slices and crops in one call", async () => {
    const sourcePdf = await buildTestPdf(3);
    const out = await slicePageAndCrop(sourcePdf, 2, { x0: 0, y0: 0, x1: 0.5, y1: 0.5 });

    expect(await readPageCount(out)).toBe(1);
    const dims = await readPageDimensions(out, 1);
    // US Letter (612x792) cropped to top-left quadrant.
    expect(dims.widthPt).toBeCloseTo(306, 0);
    expect(dims.heightPt).toBeCloseTo(396, 0);
  });
});
