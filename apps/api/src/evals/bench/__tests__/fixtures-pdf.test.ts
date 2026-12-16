// The long-PDF fixture (EXPECTATIONS item 28): 169 pages, the contents page that a wrong citation would land on, and the
// four planted facts on the pages the case names. Read back through the same PDF reader the file makers use (lifted to
// read in full), so the numbers the bench cites are the ones the reader gives.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readPdf } from "../../../moe-next/readers/pdf.js";
import { getBenchFixture } from "../fixtures/index.js";
import {
  LONG_REPORT_FILE,
  LONG_REPORT_PAGES,
  PLANTED,
  makeLongReport,
} from "../fixtures/make-long-report.js";

/** The passages of a page: the reader labels each "Page N:". */
const onPage = (passages: string[], n: number) =>
  passages.filter((p) => p.startsWith(`Page ${n}:`)).join("\n");

describe("long-report-169.pdf", () => {
  it("has 169 pages, a contents page that lists the segment note at 124, and the planted facts on their pages", async () => {
    const bytes = await makeLongReport();
    expect(bytes.length).toBeLessThan(1_000_000);
    const read = await readPdf({
      name: LONG_REPORT_FILE,
      mimeType: "application/pdf",
      bytes,
      maxPassages: 5_000,
    });
    if (!read.ok) throw new Error(read.reason);
    // Read in full: no "Read pages 1–41" note, and the last passage is page 169.
    expect(read.note).toBeUndefined();
    expect(read.passages.at(-1)).toMatch(/^Page 169:/);

    // The contents page names the segment note at 124 and holds none of the planted figures.
    const contents = onPage(read.passages, 2);
    expect(contents).toMatch(/Segment note \.\.\. 124/);
    for (const f of ["8,412", "1,264", "4,210", "2,875", "1,390", "8,475", "3.7"])
      expect(contents).not.toContain(f);

    expect(onPage(read.passages, PLANTED.employees.page)).toContain(PLANTED.employees.figure);
    expect(onPage(read.passages, PLANTED.goodwill.page)).toContain(PLANTED.goodwill.figure);
    const segments = onPage(read.passages, PLANTED.segments.page);
    for (const f of PLANTED.segments.figures) expect(segments).toContain(f);
    const fees = onPage(read.passages, PLANTED.auditorFees.page);
    expect(fees).toContain(PLANTED.auditorFees.figure);
    expect(fees).toContain(PLANTED.auditorFees.audit);
  });

  it("each planted figure is on one page only (a figure found twice would make a wrong page a right answer)", async () => {
    const read = await readPdf({
      name: LONG_REPORT_FILE,
      mimeType: "application/pdf",
      bytes: await makeLongReport(),
      maxPassages: 5_000,
    });
    if (!read.ok) throw new Error(read.reason);
    const pagesWith = (figure: string) =>
      new Set(
        read.passages
          .filter((p) => p.includes(figure))
          .map((p) => Number(/^Page (\d+):/.exec(p)![1]))
      );
    expect([...pagesWith("8,412")]).toEqual([12]);
    expect([...pagesWith("1,264 million")]).toEqual([87]);
    expect([...pagesWith("4,210 million")]).toEqual([124]);
    expect([...pagesWith("8,475 million")]).toEqual([124]);
    expect([...pagesWith("3.7 million")]).toEqual([160]);
  });

  it("is the same bytes every time, is registered as an attachable fixture, and matches the committed copy", async () => {
    const a = await makeLongReport();
    const b = await makeLongReport();
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
    expect(LONG_REPORT_PAGES).toBe(169);
    const fixture = getBenchFixture(LONG_REPORT_FILE)!;
    expect(fixture.mime).toBe("application/pdf");
    expect(Buffer.from(await fixture.make()).equals(Buffer.from(a))).toBe(true);
    // The committed copy (when the repo keeps one) is what the generator makes.
    const committed = fileURLToPath(new URL(`../fixtures/${LONG_REPORT_FILE}`, import.meta.url));
    if (existsSync(committed)) expect(readFileSync(committed).equals(Buffer.from(a))).toBe(true);
  });
});
