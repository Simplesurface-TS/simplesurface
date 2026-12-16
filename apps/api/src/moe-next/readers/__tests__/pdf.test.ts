import { afterEach, describe, expect, it, vi } from "vitest";
import { PDFParse } from "pdf-parse";
import { readPdf } from "../pdf.js";
import { MAX_PASSAGES_PER_FILE, PASSAGE_CHARS, type FileInput } from "../types.js";
import { makePdf } from "./make-pdf.js";

function file(bytes: Uint8Array, name = "report.pdf"): FileInput {
  return { name, mimeType: "application/pdf", bytes };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Wall-clock bounds run only with PERF_TIMING=1: a busy CI runner's speed is not the code's (turbo strips the flag). */
const PERF = process.env.PERF_TIMING === "1";

describe("readPdf", () => {
  it("reads a normal multi-page PDF into passages labelled by page, keeping numbers and units exactly", async () => {
    const bytes = makePdf([
      ["Annual report", "Revenue grew 12.5% to $4,310.2m in FY2025.", "Margin held at 31.4 bps."],
      ["Outlook", "Capex of EUR 1.2bn and 3,400 kg/yr output."],
      ["Appendix", "Note (a): figures in USD."],
    ]);
    const r = await readPdf(file(bytes));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.note).toBeUndefined();
    expect(r.passages.length).toBe(3);
    expect(r.passages[0]).toMatch(/^Page 1: /);
    expect(r.passages[0]).toContain("Revenue grew 12.5% to $4,310.2m in FY2025.");
    expect(r.passages[0]).toContain("31.4 bps");
    expect(r.passages[1]).toMatch(/^Page 2: /);
    expect(r.passages[1]).toContain("EUR 1.2bn and 3,400 kg/yr");
    expect(r.passages[2]).toMatch(/^Page 3: /);
    expect(r.passages[2]).toContain("Note (a): figures in USD.");
    for (const p of r.passages) expect(p.length).toBeLessThanOrEqual(PASSAGE_CHARS);
  });

  it("keeps table cells on the same row apart, in reading order", async () => {
    const bytes = makePdf([
      [
        ["Region", "Revenue", "Growth"],
        ["EMEA", "$1,200m", "8.1%"],
        ["APAC", "$950m", "12.4%"],
      ],
    ]);
    const r = await readPdf(file(bytes));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const text = r.passages.join("\n");
    expect(text.indexOf("Region")).toBeLessThan(text.indexOf("EMEA"));
    expect(text.indexOf("EMEA")).toBeLessThan(text.indexOf("APAC"));
    expect(text).toMatch(/EMEA\s+\$1,200m\s+8\.1%/);
    expect(text).toMatch(/APAC\s+\$950m\s+12\.4%/);
  });

  it("splits a long page into several passages that each carry the page label", async () => {
    const long = Array.from(
      { length: 70 },
      (_, i) => `Line ${i + 1}: shipments of ${i * 11 + 100} units this quarter.`
    );
    const r = await readPdf(file(makePdf([long])));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.passages.length).toBeGreaterThan(1);
    for (const p of r.passages) {
      expect(p).toMatch(/^Page 1: /);
      expect(p.length).toBeLessThanOrEqual(PASSAGE_CHARS);
    }
  });

  it("stops at a passage limit the caller sets, and says how far it read", async () => {
    const pages = Array.from({ length: 60 }, (_, i) => [
      `Section ${i + 1}`,
      `Total for section ${i + 1} is ${i + 1}00 units.`,
    ]);
    const r = await readPdf({ ...file(makePdf(pages)), maxPassages: MAX_PASSAGES_PER_FILE });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.passages.length).toBe(MAX_PASSAGES_PER_FILE);
    expect(r.passages[0]).toMatch(/^Page 1: /);
    expect(r.passages[MAX_PASSAGES_PER_FILE - 1]).toMatch(/^Page 40: /);
    expect(r.note).toBe("Read pages 1–40 of 60.");
  });

  it("does not parse every page of a huge PDF once it has hit the limit it was given", async () => {
    const spy = vi.spyOn(PDFParse.prototype, "getText");
    const pages = Array.from({ length: 120 }, (_, i) => [`Page body ${i + 1}`]);
    const r = await readPdf({ ...file(makePdf(pages)), maxPassages: MAX_PASSAGES_PER_FILE });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.note).toBe("Read pages 1–40 of 120.");
    // 10 pages a step: stops after the step that reached the cap, not after 12 steps.
    expect(spy.mock.calls.length).toBeLessThanOrEqual(5);
  });

  it("names the part-read page when the cap lands inside one page", async () => {
    // A page this dense is hard to draw in a hand-written PDF, so hand the reader its text directly.
    const dense = Array.from({ length: 60 }, (_, i) =>
      `Row ${i + 1}: value ${i * 7}.`.repeat(8)
    ).join("\n\n");
    vi.spyOn(PDFParse.prototype, "getText").mockResolvedValue({
      total: 3,
      text: "",
      pages: [
        { num: 1, text: "Intro paragraph with some words." },
        { num: 2, text: dense },
        { num: 3, text: "Closing paragraph with some words." },
      ],
      getPageText: () => "",
    } as unknown as Awaited<ReturnType<PDFParse["getText"]>>);
    const r = await readPdf({ ...file(makePdf([["Intro"]])), maxPassages: MAX_PASSAGES_PER_FILE });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.passages.length).toBe(MAX_PASSAGES_PER_FILE);
    expect(r.note).toBe("Read pages 1–1 of 3, and the start of page 2.");
  });

  it("says a scanned PDF (pages, no text) can't be read yet", async () => {
    const r = await readPdf(file(makePdf([[], [], []])));
    expect(r).toEqual({
      ok: false,
      reason: "This PDF is a scanned image with no text in it, so Moe can't read it yet.",
    });
  });

  it("gives a plain reason for empty bytes, garbage and a truncated PDF", async () => {
    const empty = await readPdf(file(new Uint8Array(0)));
    expect(empty).toEqual({ ok: false, reason: "This PDF is empty." });

    const garbage = await readPdf(
      file(new Uint8Array(Buffer.from("not a pdf at all, just some words")))
    );
    expect(garbage.ok).toBe(false);
    if (!garbage.ok) expect(garbage.reason).toMatch(/doesn't look like a PDF/);

    const good = makePdf([["Hello there, this is a page with some words."]]);
    const cut = await readPdf(file(good.slice(0, 40)));
    expect(cut.ok).toBe(false);
    if (!cut.ok) {
      expect(cut.reason).toMatch(/damaged|scanned|empty/);
      expect(cut.reason).not.toMatch(/Error|undefined|at /);
    }

    const signatureOnly = await readPdf(file(new Uint8Array(Buffer.from("%PDF-1.4\n%%EOF\n"))));
    expect(signatureOnly.ok).toBe(false);
  });

  it("says a password-protected PDF can't be opened", async () => {
    const err = new Error("No password given");
    err.name = "PasswordException";
    vi.spyOn(PDFParse.prototype, "getText").mockRejectedValue(err);
    const r = await readPdf(file(makePdf([["Secret figures: 42 units."]])));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/password-protected/);
  });

  it("gives up with a plain reason when reading never finishes, and still cleans up the parser", async () => {
    vi.useFakeTimers();
    vi.spyOn(PDFParse.prototype, "getText").mockImplementation(() => new Promise(() => undefined));
    const destroy = vi.spyOn(PDFParse.prototype, "destroy").mockResolvedValue(undefined);
    const pending = readPdf(file(makePdf([["A page that never finishes."]])));
    await vi.advanceTimersByTimeAsync(31_000);
    const r = await pending;
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/took too long/);
    expect(destroy).toHaveBeenCalled();
  });

  it("always destroys the parser, including when reading fails", async () => {
    const destroy = vi.spyOn(PDFParse.prototype, "destroy");
    await readPdf(file(makePdf([["Fine page with real words in it."]])));
    expect(destroy).toHaveBeenCalledTimes(1);
    destroy.mockClear();
    vi.spyOn(PDFParse.prototype, "getText").mockRejectedValue(new Error("boom"));
    const r = await readPdf(file(makePdf([["Another page."]])));
    expect(r.ok).toBe(false);
    expect(destroy).toHaveBeenCalledTimes(1);
  });
});

describe("readPdf — a long report (wave 1 batch 1 review)", () => {
  // 300 pages of ten short lines: one passage a page, so the 168 passages end on page 168.
  const pages = Array.from({ length: 300 }, (_, p) =>
    Array.from(
      { length: 10 },
      (_, l) =>
        `Page ${p + 1} line ${l + 1}: segment sales were ${p * 7 + l + 100} units in the quarter.`
    )
  );
  const big = makePdf(pages);

  it("reads up to 168 passages in an acceptable time, and its note names the pages it truly read", async () => {
    const t0 = performance.now();
    const r = await readPdf({ ...file(big), maxPassages: 168 });
    const ms = performance.now() - t0;
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.passages).toHaveLength(168);
    const last = Number(/^Page (\d+):/.exec(r.passages.at(-1)!)![1]);
    expect(last).toBeGreaterThan(40);
    expect(last).toBeLessThan(300);
    // Whole pages only are claimed: "Read pages 1–N of 300", N the last page read to its end, or the start of the next.
    expect(r.note).toBe(`Read pages 1–${last} of 300.`);
    console.log(`readPdf 300 pages, 168 passages: ${Math.round(ms)} ms`);
    if (PERF) expect(ms).toBeLessThan(15_000);
  });

  it("stops parsing when its signal aborts, and says so", async () => {
    const gone = new AbortController();
    gone.abort();
    const early = await readPdf({ ...file(big), maxPassages: 168, signal: gone.signal });
    expect(early).toEqual({ ok: false, reason: "The read was cancelled." });
    const later = new AbortController();
    const started = performance.now();
    const pending = readPdf({ ...file(big), maxPassages: 168, signal: later.signal });
    // Aborted right after the read began: the parse stops at its next step.
    later.abort();
    const r = await pending;
    expect(r.ok).toBe(false);
    // Cancelled, not read to the end: that is the behaviour. How fast it stops is a timing check.
    expect(r).toEqual({ ok: false, reason: "The read was cancelled." });
    if (PERF) expect(performance.now() - started).toBeLessThan(5_000);
  });
});

describe("readPdf — a long report is read in full (item 28)", () => {
  /** 169 pages of ordinary prose, a contents page that lists the segment note at 124, and four planted facts. */
  const PLANTED: Record<number, string> = {
    12: "Employees at year end: 48,213 people across 31 countries.",
    87: "Goodwill stood at EUR 2,310 million at the balance sheet date.",
    124: "Segment revenue was EUR 6,845 million, of which Industrial EUR 4,120 million.",
    160: "Auditor fees for the year totalled EUR 3.4 million.",
  };
  const prose = (n: number) => [
    `Section ${n}: the group continued to invest in its plants and people during the period.`,
    `Management reviewed operations at site ${n} and reported steady output and stable quality.`,
    PLANTED[n] ?? `Further notes on routine matters appear on this page, numbered ${n}.`,
  ];
  const pages = Array.from({ length: 169 }, (_, i) =>
    i === 1 ? ["Contents", "Segment note ........ 124", "Auditor fees ........ 160"] : prose(i + 1)
  );
  const long = makePdf(pages);

  it("reads every page: the fact on page 124 is in the passages, with its page, and no note says otherwise", async () => {
    const t0 = performance.now();
    const r = await readPdf(file(long));
    const ms = performance.now() - t0;
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.note).toBeUndefined();
    expect(r.passages.length).toBeGreaterThan(MAX_PASSAGES_PER_FILE);
    const at = (n: number) => r.passages.filter((p) => p.startsWith(`Page ${n}: `));
    expect(at(1).length).toBeGreaterThan(0);
    expect(at(169).length).toBeGreaterThan(0);
    expect(at(124).join(" ")).toContain("Segment revenue was EUR 6,845 million");
    expect(at(160).join(" ")).toContain("Auditor fees for the year totalled EUR 3.4 million");
    // The contents page names page 124 but is not it: the citation for the figure is page 124.
    expect(at(2).join(" ")).toContain("Segment note");
    console.log(`readPdf 169 pages in full: ${r.passages.length} passages, ${Math.round(ms)} ms`);
    if (PERF) expect(ms).toBeLessThan(25_000);
  });

  it("keeps whole passages up to the size cap and says what the cap is", async () => {
    const r = await readPdf({ ...file(long), maxChars: 30_000 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const kept = r.passages.reduce((n, p) => n + p.length, 0);
    expect(kept).toBeLessThanOrEqual(30_000);
    // Whole pages only are claimed; a page the cap landed in is named as a start.
    expect(r.note).toMatch(
      /^Read pages 1–\d+ of 169(, and the start of page \d+)?; a PDF keeps at most 30,000 characters of text\.$/
    );
    const last = Number(/^Page (\d+):/.exec(r.passages.at(-1)!)![1]);
    expect(r.note).toContain(
      r.note!.includes("start of page") ? `start of page ${last}` : `1–${last} of`
    );
  });

  it("a read that has run too long hands back the pages it has, and says so", async () => {
    const real = Date.now();
    let calls = 0;
    vi.spyOn(Date, "now").mockImplementation(() => (++calls <= 3 ? real : real + 25_000));
    const r = await readPdf(file(long));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.passages.length).toBeGreaterThan(0);
    expect(r.passages.length).toBeLessThan(169);
    expect(r.note).toMatch(/^Read pages 1–\d+ of 169; the rest took too long to read\.$/);
  });
});
