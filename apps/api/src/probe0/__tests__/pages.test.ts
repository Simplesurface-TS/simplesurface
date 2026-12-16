// Step 4 tests (PROBE-0-BRIEF-2026-09-24.md §12 step 4, §7 P3).
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PageStore, detectFormat, extractTextDate, choosePageDate } from "../pages.js";

describe("probe0 pages: full-URL keying", () => {
  it("two URLs differing only by a query string are two sources", () => {
    const store = new PageStore();
    const a = store.add({
      url: "https://a.example/report?id=1",
      title: "A",
      host: "a.example",
      text: "hello",
      via: "lap1",
      readMs: 10,
    });
    const b = store.add({
      url: "https://a.example/report?id=2",
      title: "A",
      host: "a.example",
      text: "hello",
      via: "lap1",
      readMs: 10,
    });
    expect(a.id).not.toBe(b.id);
    expect(store.all).toHaveLength(2);
  });

  it("re-adding the same URL is idempotent and returns the existing Source", () => {
    const store = new PageStore();
    const a = store.add({
      url: "https://a.example/x",
      title: "A",
      host: "a.example",
      text: "hello",
      via: "lap1",
      readMs: 10,
    });
    const again = store.add({
      url: "https://a.example/x",
      title: "A (different title)",
      host: "a.example",
      text: "different text",
      via: "lap2a",
      readMs: 20,
    });
    expect(again).toBe(a);
    expect(store.all).toHaveLength(1);
  });

  it("assigns sequential ids S1, S2, ... in add() order", () => {
    const store = new PageStore();
    const a = store.add({
      url: "https://a.example/1",
      title: "A",
      host: "a.example",
      text: "x",
      via: "lap1",
      readMs: 1,
    });
    const b = store.add({
      url: "https://a.example/2",
      title: "B",
      host: "a.example",
      text: "y",
      via: "lap1",
      readMs: 1,
    });
    expect([a.id, b.id]).toEqual(["S1", "S2"]);
  });
});

describe("probe0 pages: date parsing", () => {
  it("extracts 'day month year'", () => {
    expect(extractTextDate("Published 12 March 2026 by the association.")).toBe("12 March 2026");
  });

  it("extracts 'month year' when there is no day", () => {
    expect(extractTextDate("This report, March 2026, covers the quarter.")).toBe("March 2026");
  });

  it("extracts an ISO date", () => {
    expect(extractTextDate("Last updated: 2026-03-12.")).toBe("2026-03-12");
  });

  it("prefers the day-month-year form over a month-year substring inside it", () => {
    expect(extractTextDate("Data as of 12 March 2026 for the sector.")).toBe("12 March 2026");
  });

  it("only looks in the first 2,000 characters", () => {
    const text = `${"x".repeat(2000)}12 March 2026`;
    expect(extractTextDate(text)).toBeNull();
  });

  it("returns null when no pattern matches", () => {
    expect(extractTextDate("No date here at all.")).toBeNull();
  });

  it("choosePageDate: Exa's publishedDate wins over a text date", () => {
    expect(choosePageDate("2026-01-01", "12 March 2026")).toEqual({
      pageDate: "2026-01-01",
      pageDateFrom: "exa",
    });
  });

  it("choosePageDate: falls back to the text date when Exa gives none", () => {
    expect(choosePageDate(null, "12 March 2026")).toEqual({
      pageDate: "12 March 2026",
      pageDateFrom: "text",
    });
  });

  it("choosePageDate: 'none' when neither is available", () => {
    expect(choosePageDate(null, null)).toEqual({ pageDate: null, pageDateFrom: "none" });
  });

  it("Source stores both exaPublished and the text date, even when Exa wins (§7 P3 'both are stored')", () => {
    const store = new PageStore();
    const s = store.add({
      url: "https://a.example/x",
      title: "A",
      host: "a.example",
      text: "Published 12 March 2026 by the association.",
      exaPublished: "2026-01-01",
      via: "lap1",
      readMs: 1,
    });
    expect(s.exaPublished).toBe("2026-01-01");
    expect(s.textDate).toBe("12 March 2026");
    expect(s.pageDate).toBe("2026-01-01");
    expect(s.pageDateFrom).toBe("exa");
  });
});

describe("probe0 pages: format detection", () => {
  it("a .pdf URL is format pdf", () => {
    expect(detectFormat("https://a.example/report.pdf", "some html text")).toBe("pdf");
  });

  it("a .pdf URL with a query string is still format pdf", () => {
    expect(detectFormat("https://a.example/report.pdf?dl=1", "some html text")).toBe("pdf");
  });

  it("text starting with the PDF marker is format pdf, regardless of URL", () => {
    expect(detectFormat("https://a.example/report", "%PDF-1.4 rest of file")).toBe("pdf");
  });

  it("everything else is format html", () => {
    expect(detectFormat("https://a.example/report", "<html>hello</html>")).toBe("html");
  });
});

describe("probe0 pages: readInFull and chars", () => {
  it("readInFull is true under the 29,900-character cut", () => {
    const store = new PageStore();
    const s = store.add({
      url: "https://a.example/short",
      title: "A",
      host: "a.example",
      text: "x".repeat(100),
      via: "lap1",
      readMs: 1,
    });
    expect(s.chars).toBe(100);
    expect(s.readInFull).toBe(true);
  });

  it("readInFull is false at or above the cut (the page was likely truncated by Exa's 30k request)", () => {
    const store = new PageStore();
    const s = store.add({
      url: "https://a.example/long",
      title: "A",
      host: "a.example",
      text: "x".repeat(30_000),
      via: "lap1",
      readMs: 1,
    });
    expect(s.readInFull).toBe(false);
  });
});

describe("probe0 pages: writes pages/S<n>.txt when given an output directory", () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  it("saves each page's text to <outDir>/S<n>.txt", () => {
    dir = mkdtempSync(join(tmpdir(), "probe0-pages-test-"));
    const store = new PageStore(dir);
    const s = store.add({
      url: "https://a.example/x",
      title: "A",
      host: "a.example",
      text: "hello world",
      via: "lap1",
      readMs: 1,
    });
    const filePath = join(dir, `${s.id}.txt`);
    expect(existsSync(filePath)).toBe(true);
    expect(readFileSync(filePath, "utf8")).toBe("hello world");
  });

  it("in-memory only (no outDir) never touches the filesystem", () => {
    const store = new PageStore(); // no outDir
    const s = store.add({
      url: "https://a.example/x",
      title: "A",
      host: "a.example",
      text: "hello",
      via: "lap1",
      readMs: 1,
    });
    expect(s.id).toBe("S1");
    expect(store.text("https://a.example/x")).toBe("hello");
  });
});
