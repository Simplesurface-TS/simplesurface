import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as ExaModule from "../../lib/search-providers/exa.js";

type PageRead = Awaited<ReturnType<typeof ExaModule.exaRead>>;

let explode = false;
const exaRead = vi.fn<(url: string, focus: string) => Promise<PageRead>>();
vi.mock("../../lib/search-providers/exa.js", async (importOriginal) => ({
  ...(await importOriginal<typeof ExaModule>()),
  exaRead: (url: string, focus: string) => {
    if (explode) throw new Error("Exa 500");
    return exaRead(url, focus);
  },
}));

const fetchUrlAsPdf = vi.fn();
vi.mock("../../lib/pdf-url-fetch.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/pdf-url-fetch.js")>()),
  fetchUrlAsPdf: (...a: unknown[]) => fetchUrlAsPdf(...a),
}));
const readPdf = vi.fn();
vi.mock("../readers/pdf.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../readers/pdf.js")>()),
  readPdf: (...a: unknown[]) => readPdf(...a),
}));

import { runTool, cleanUrl, type ToolCtx } from "../tools.js";
import { newEvidence, webSource, addPassage, resolveCitation } from "../evidence.js";
import { judgePage, fileLinkKind, readErrorWords } from "../page-check.js";
import { PDF_WHOLE_PASSAGES } from "../readers/page.js";

const article = (n = 6) =>
  Array.from(
    { length: n },
    (_, i) =>
      `Paragraph ${i + 1}. Data Center revenue reached $193.7 billion in fiscal 2026, up 114% from the prior year, ` +
      `driven by demand for accelerated computing across cloud providers and enterprises in many regions.`
  ).join("\n\n");

const ok = (text: string, extra: Partial<PageRead> = {}): PageRead => ({
  ok: true,
  text,
  highlights: [],
  title: "Annual report",
  usd: 0.002,
  ...extra,
});

function ctx(): ToolCtx & { notes: string[] } {
  const notes: string[] = [];
  return {
    ev: newEvidence(),
    spend: () => {},
    budget: { searches: 4, reads: 4 },
    used: { searches: 0, reads: 0 },
    activity: (a) => notes.push(a.text),
    notes,
  };
}
const read = async (c: ToolCtx, source: string) =>
  (await runTool("read", JSON.stringify({ source, focus: "revenue" }), c)).text;

beforeEach(() => {
  explode = false;
  exaRead.mockReset();
  fetchUrlAsPdf.mockReset();
  readPdf.mockReset();
});

describe("read tool — normal page", () => {
  it("registers passages that can be cited and marks the page as read", async () => {
    exaRead.mockResolvedValue(
      ok(article(), { highlights: ["Data Center revenue reached $193.7 billion in fiscal 2026"] })
    );
    const c = ctx();
    const out = await read(c, "https://example.com/report");
    expect(out).toContain("[S1.1]");
    expect(out).toContain("$193.7 billion");
    expect(out).not.toContain("Read the first part");
    expect(c.ev.sources[0].depth).toBe("page");
    expect(resolveCitation(c.ev, "S1.1")?.passages[0].text).toContain("193.7");
  });
});

describe("read tool — thin and blocked pages", () => {
  it("tells Moe not to cite a nearly empty page and registers nothing for a pasted link", async () => {
    exaRead.mockResolvedValue(ok("Welcome"));
    const c = ctx();
    const out = await read(c, "https://example.com/thin");
    expect(out).toContain("came back nearly empty");
    expect(out).toContain("Don't cite it; say you couldn't read it.");
    expect(c.ev.sources).toHaveLength(0);
    expect(c.ev.passages).toHaveLength(0);
    expect(c.ev.next.S).toBe(1);
    expect(c.notes[0]).toContain("nearly empty");
  });

  it("treats a cookie / robot / sign-in wall as unreadable and keeps its search excerpts as they were", async () => {
    exaRead.mockResolvedValue(
      ok("Are you a robot? Please enable JavaScript and cookies to continue. Access denied.")
    );
    const c = ctx();
    const src = webSource(c.ev, { url: "https://news.example.com/story" });
    addPassage(c.ev, src, "Search excerpt about revenue of $5 million in 2025.");
    const out = await read(c, src.id);
    expect(out).toContain("Don't cite it");
    expect(out).toContain("S1.1");
    expect(src.depth).toBe("snippet");
    expect(c.ev.passages).toHaveLength(1);
    expect(c.ev.sources).toHaveLength(1);
  });

  it("does not turn a long article into a wall because its footer says 'sign in to'", () => {
    expect(judgePage(`${article(8)}\n\nSign in to comment. We use cookies.`)).toEqual({ ok: true });
  });

  it("flags short pages with tell-tale phrases", () => {
    const walls = [
      "This site requires you to enable JavaScript to run.",
      "Subscribe to continue reading this article. Already a subscriber? Log in.",
      "Sign in to continue to your account.",
      "Access denied. You don't have permission to view this page.",
      "Are you a robot? Verify you are human.",
      "Checking your browser before accessing the site. Just a moment...",
    ];
    for (const w of walls) expect(judgePage(w.repeat(2))).toMatchObject({ ok: false });
    expect(judgePage("Subscribe to continue reading. " + "x ".repeat(400))).toMatchObject({
      ok: false,
      why: "wall",
    });
  });

  it("flags a page that is mostly menus and links", () => {
    const menu = Array.from(
      { length: 80 },
      (_, i) => `Menu item ${String.fromCharCode(97 + (i % 26))}`
    ).join("\n");
    expect(judgePage(menu)).toMatchObject({ ok: false, why: "menus" });
  });

  it("keeps a short page of figures", () => {
    const table = [
      "| Year | Revenue ($m) | Profit ($m) |",
      "|---|---|---|",
      ...Array.from(
        { length: 12 },
        (_, i) => `| ${2014 + i} | ${1200 + i * 130} | ${210 + i * 17} |`
      ),
    ].join("\n");
    expect(judgePage(table)).toEqual({ ok: true });
  });

  it("flags empty and garbled text", () => {
    expect(judgePage("")).toMatchObject({ ok: false, why: "empty" });
    expect(judgePage("��\u0001 ".repeat(200))).toMatchObject({ ok: false, why: "garbled" });
  });
});

describe("read tool — long pages", () => {
  it("tells the model when the passages came from the start of a longer page, and the record when the fetch hit its cap", async () => {
    // Ten thousand characters or more: the passages shown were chosen from the first ten thousand, so Moe is told.
    exaRead.mockResolvedValue(ok(article(60).slice(0, 10_000)));
    const c = ctx();
    const out = await read(c, "https://example.com/long");
    expect(out).toContain("Read the first part of this page.");
    expect(c.notes.at(-1)).toContain("first part of the page");
    // The fetch did not hit its cap, so the record holds the whole page.
    expect(c.ev.pages["S1"]).toMatchObject({ state: "full" });
    // A short page carries no hint.
    exaRead.mockResolvedValue(ok(article(5)));
    const out2 = await read(c, "https://example.com/short");
    expect(out2).not.toContain("Read the first part");
    expect(c.notes.at(-1)).not.toContain("first part");
    // A page that hit the fetch cap is cut in the record too.
    exaRead.mockResolvedValue(
      ok("Paragraph 1. Revenue was $5 million in 2025.\n\n".repeat(5_000).slice(0, 200_000))
    );
    const out3 = await read(c, "https://example.com/huge");
    expect(out3).toContain("Read the first part of this page.");
    expect(c.ev.pages["S3"]).toMatchObject({ state: "cut" });
  });

  it("reads the page once", async () => {
    exaRead.mockResolvedValue(ok(article()));
    await read(ctx(), "https://example.com/a");
    expect(exaRead).toHaveBeenCalledTimes(1);
  });
});

describe("read tool — links the user pasted", () => {
  it("reads any http(s) URL straight away, with no search first, and tidies the address", async () => {
    exaRead.mockResolvedValue(ok(article()));
    const c = ctx();
    const out = await read(c, "(https://www.example.org/a/b?x=1).");
    expect(exaRead).toHaveBeenCalledWith("https://www.example.org/a/b?x=1", "revenue");
    expect(out).toContain("[S1.1]");
    expect(c.ev.sources[0].url).toBe("https://www.example.org/a/b?x=1");
  });

  it("accepts www. links and keeps a closing bracket that belongs to the address", () => {
    expect(cleanUrl("www.example.com/x")).toBe("https://www.example.com/x");
    expect(cleanUrl("https://en.wikipedia.org/wiki/Foo_(bar)")).toBe(
      "https://en.wikipedia.org/wiki/Foo_(bar)"
    );
    expect(cleanUrl("S3")).toBeNull();
    expect(cleanUrl("ftp://example.com/a")).toBeNull();
  });

  it("says plainly when a pasted link cannot be opened and leaves no empty source behind", async () => {
    exaRead.mockResolvedValue({
      ok: false,
      text: "",
      highlights: [],
      error: "CRAWL_NOT_FOUND",
      usd: 0,
    });
    const c = ctx();
    const out = await read(c, "https://example.com/gone");
    expect(out).toContain("the page was not found");
    expect(out).not.toContain("CRAWL_NOT_FOUND");
    expect(c.ev.sources).toHaveLength(0);
  });

  it("drops the empty source when the read call itself throws", async () => {
    explode = true;
    const c = ctx();
    const out = await read(c, "https://example.com/boom");
    expect(out).toContain("read failed");
    expect(c.ev.sources).toHaveLength(0);
  });

  it("does not register a link when the reading budget is already used", async () => {
    const c = ctx();
    c.used.reads = 4;
    const out = await read(c, "https://example.com/late");
    expect(out).toContain("budget");
    expect(c.ev.sources).toHaveLength(0);
    expect(exaRead).not.toHaveBeenCalled();
  });

  it("points a direct Word / PowerPoint / spreadsheet link at attaching the file", async () => {
    exaRead.mockResolvedValue(ok("PK\u0003\u0004 ��".repeat(100)));
    const c = ctx();
    const out = await read(c, "https://example.com/files/model.xlsx");
    expect(out).toContain("spreadsheet file");
    expect(out).toContain("attaches the file");
    expect(c.ev.sources).toHaveLength(0);
  });

  it("recognises file links and plain error words", () => {
    expect(fileLinkKind("https://a.com/x/report.PDF?dl=1")).toBe("PDF");
    expect(fileLinkKind("https://a.com/deck.pptx")).toBe("PPTX");
    expect(fileLinkKind("https://a.com/memo.docx#p2")).toBe("DOCX");
    expect(fileLinkKind("https://a.com/data.csv")).toBe("spreadsheet");
    expect(fileLinkKind("https://a.com/pdf-guide")).toBeNull();
    expect(readErrorWords("CRAWL_LIVECRAWL_TIMEOUT")).toContain("too long");
    expect(readErrorWords("SOMETHING_ELSE")).toContain("could not be opened");
  });
});

describe("read tool — the whole page is the record's (wave 1 batch 1, C2, C3)", () => {
  // Twelve paragraphs of about a thousand characters: the page is longer than the 10,000 characters the model's
  // passages are chosen from. Paragraph 2 holds the highlight; paragraph 11 holds a figure only the record sees.
  const filler =
    " Demand for accelerated computing grew across cloud providers and enterprises in many regions.".repeat(
      9
    );
  const twelve = () =>
    Array.from({ length: 12 }, (_, i) =>
      i === 1
        ? `Paragraph 2. Cloud revenue reached $50.2 billion in fiscal 2026.${filler}`
        : i === 10
          ? `Paragraph 11. Operating profit rose to $41.25 billion in fiscal 2026 on the new product lines.${filler}`
          : `Paragraph ${i + 1}. Notes on the year.${filler}`
    ).join("\n\n");
  const highlight = "Cloud revenue reached $50.2 billion in fiscal 2026";

  it("puts the figure in paragraph 11 in the ledger; the tool text is the golden", async () => {
    const text = twelve();
    expect(text.length).toBeGreaterThan(10_000);
    exaRead.mockResolvedValue(ok(text, { highlights: [highlight] }));
    const c = ctx();
    const out = await read(c, "https://example.com/report");
    // What the model sees: paragraph 2 whole, exactly as the read tool gave it before the
    // record existed.
    const para2 = `Paragraph 2. Cloud revenue reached $50.2 billion in fiscal 2026.${filler}`;
    expect(out).toBe(
      '[S1] Annual report — example.com — passages about "revenue":\n\n' +
        `[S1.1] ${para2}` +
        // The page runs past the 10,000 characters the passages were chosen from (as when Exa stopped there): Moe is told.
        "\nRead the first part of this page. Passages from further down may be missing; ask with another focus to look for them."
    );
    expect(out).not.toContain("41.25");
    await c.ev.settled();
    const vals = c.ev.figures.map((f) => f.value);
    expect(vals).toContain(50.2e9);
    expect(vals).toContain(41.25e9);
    // The page figure of paragraph 2 is tagged with the passage that was shown; the other is on the page only.
    expect(c.ev.figures.find((f) => f.value === 50.2e9)!.passage).toBe("S1.1");
    expect(c.ev.figures.find((f) => f.value === 41.25e9)!.passage).toBeUndefined();
    expect(c.ev.figures.filter((f) => f.value === 50.2e9)).toHaveLength(1);
    expect(c.ev.pages["S1"]!.text).toBe(text);
  });

  it("a second read of the same page leaves one record of each figure", async () => {
    exaRead.mockResolvedValue(ok(twelve(), { highlights: [highlight] }));
    const c = ctx();
    await read(c, "https://example.com/report");
    await read(c, "S1");
    await c.ev.settled();
    expect(c.ev.figures.filter((f) => f.value === 41.25e9)).toHaveLength(1);
    expect(c.ev.figures.filter((f) => f.value === 50.2e9)).toHaveLength(1);
  });
});

describe("read tool — a PDF link", () => {
  const pdfPassages = Array.from(
    { length: 30 },
    (_, i) =>
      `Page ${i + 1}: ${i + 1 === 22 ? "Segment revenue was $41.25 billion in the year." : "Notes on the year follow."} ` +
      "The group continued to invest in its operations across all of its regions during the period under review, " +
      "and the directors considered the position of the business at the end of the year to be satisfactory."
  );
  const spent: number[] = [];
  const pdfCtx = () => ({ ...ctx(), spend: (usd: number) => void spent.push(usd) });

  beforeEach(() => {
    spent.length = 0;
    fetchUrlAsPdf.mockResolvedValue({
      bytes: new Uint8Array([37, 80, 68, 70]),
      filename: "a.pdf",
      contentType: "application/pdf",
    });
    readPdf.mockResolvedValue({ ok: true, passages: pdfPassages, note: "Read pages 1–30 of 212." });
  });

  it("goes through the guarded fetch and the PDF reader: no Exa call, no cost, the reading in the record", async () => {
    const c = pdfCtx();
    const out = await read(c, "https://example.com/files/annual.pdf");
    expect(exaRead).not.toHaveBeenCalled();
    expect(fetchUrlAsPdf).toHaveBeenCalledWith(
      "https://example.com/files/annual.pdf",
      expect.objectContaining({ maxBytes: 40 * 1024 * 1024 })
    );
    expect(readPdf).toHaveBeenCalledWith(
      expect.objectContaining({ maxPassages: PDF_WHOLE_PASSAGES })
    );
    expect(spent).toEqual([0]);
    expect(out).toContain("Page 22: Segment revenue was $41.25 billion in the year.");
    expect(out).toContain("Read the first part of this PDF only (Read pages 1–30 of 212)");
    expect(c.ev.pages["S1"]).toMatchObject({ state: "cut" });
    await c.ev.settled();
    expect(c.ev.figures.find((f) => f.value === 41.25e9)).toMatchObject({ page: 22, how: "read" });
  });

  it("gives pages of it from the stored reading: free, no fetch, no web read used", async () => {
    const c = pdfCtx();
    await read(c, "https://example.com/files/annual.pdf");
    const usedBefore = c.used.reads;
    const out = (
      await runTool("read", JSON.stringify({ source: "S1", focus: "revenue", pages: "21-23" }), c)
    ).text;
    expect(fetchUrlAsPdf).toHaveBeenCalledTimes(1);
    expect(exaRead).not.toHaveBeenCalled();
    expect(c.used.reads).toBe(usedBefore);
    expect(c.used.docs).toBe(1);
    expect(out).toContain("pages 21–23 of 212");
    expect(out).toContain("Page 22: Segment revenue was $41.25 billion in the year.");
    expect(out).not.toContain("Page 5:");
  });

  it("reads a link not read yet when pages are asked, and shows those pages (staging 12 Nov, a44793f8)", async () => {
    const c = pdfCtx();
    const before = { ...c.used };
    // The record: read {"source": <the annual report's link>, "pages": …} as the first read of it. It was refused, and
    // the refusal spent the turn's last round. Now it is read, as any link is, and the pages asked for are shown.
    const fresh = (
      await runTool(
        "read",
        JSON.stringify({
          source: "https://example.com/files/annual.pdf",
          focus: "revenue",
          pages: "21-23",
        }),
        c
      )
    ).text;
    expect(fetchUrlAsPdf).toHaveBeenCalledTimes(1);
    expect(c.used.reads).toBe(before.reads + 1);
    expect(fresh).toContain("Page 22: Segment revenue was $41.25 billion in the year.");
    expect(fresh).not.toContain("Page 5:");
    expect(fresh).toContain("pages 21–23 of 212");
    expect(fresh).not.toContain("already read this turn");
    // A web page has no page numbers: it is read by the focus, and says so.
    exaRead.mockResolvedValue(ok(article()));
    const plain = (
      await runTool(
        "read",
        JSON.stringify({ source: "https://example.com/plain", focus: "revenue", pages: "3-4" }),
        c
      )
    ).text;
    expect(plain).toContain("This page has no page numbers, so pages does not apply");
    // Asked again of the web page just read: no page numbers, nothing spent.
    const spentBefore = c.used.docs ?? 0;
    const again = (
      await runTool("read", JSON.stringify({ source: "S2", focus: "revenue", pages: "3-4" }), c)
    ).text;
    expect(again).toBe(
      "This page has no page numbers, so pages does not apply; the passages are chosen by the focus."
    );
    expect(c.used.docs ?? 0).toBe(spentBefore);
  });

  it("keeps a passage whole when it holds a blank line, and its Page label with it", async () => {
    const c = pdfCtx();
    const src = webSource(c.ev, { url: "https://example.com/files/b.pdf" });
    c.ev.setPage(
      src.id,
      "Page 1: Opening words about the year.\n\nPage 2: Segment revenue was $41.25 billion.\n\nA table row on the same page follows after a blank line.\n\nPage 3: Closing remarks.",
      { state: "full" }
    );
    const out = (
      await runTool("read", JSON.stringify({ source: src.id, focus: "revenue", pages: "2" }), c)
    ).text;
    expect(out).toContain(
      "[S1.1] Page 2: Segment revenue was $41.25 billion. A table row on the same page follows after a blank line."
    );
    expect(out).not.toContain("Page 3");
  });

  it("stops downloading and parsing a PDF when the 12 s race is lost, and falls back to the page reader", async () => {
    vi.useFakeTimers();
    try {
      const signals: (AbortSignal | undefined)[] = [];
      fetchUrlAsPdf.mockImplementation((_url: string, opts: { signal?: AbortSignal }) => {
        signals.push(opts.signal);
        return new Promise(() => {});
      });
      exaRead.mockResolvedValue(ok(article()));
      const c = pdfCtx();
      const pending = read(c, "https://example.com/files/slow.pdf");
      await vi.advanceTimersByTimeAsync(12_100);
      const out = await pending;
      expect(signals[0]!.aborted).toBe(true);
      expect(exaRead).toHaveBeenCalledTimes(1);
      expect(out).toContain("[S1.1]");
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to the page reader when the PDF cannot be fetched here", async () => {
    fetchUrlAsPdf.mockRejectedValue(new Error("egress refused"));
    exaRead.mockResolvedValue(ok(article()));
    const c = pdfCtx();
    const out = await read(c, "https://example.com/files/annual.pdf");
    expect(exaRead).toHaveBeenCalledTimes(1);
    expect(out).toContain("[S1.1]");
    expect(spent).toEqual([0.002]);
  });
});

describe("read tool — a short page is pinned byte for byte", () => {
  it("shows the highlight's paragraph and no hint", async () => {
    exaRead.mockResolvedValue(
      ok(article(3), { highlights: ["Data Center revenue reached $193.7 billion in fiscal 2026"] })
    );
    const out = await read(ctx(), "https://example.com/short-report");
    expect(out).toBe(
      '[S1] Annual report — example.com — passages about "revenue":\n\n' +
        "[S1.1] Paragraph 1. Data Center revenue reached $193.7 billion in fiscal 2026, up 114% from the prior year, " +
        "driven by demand for accelerated computing across cloud providers and enterprises in many regions."
    );
  });
});
