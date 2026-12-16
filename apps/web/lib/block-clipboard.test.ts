/**
 * @vitest-environment jsdom
 *
 * This test file needs a DOM because parseHtmlTable / parseHtmlToBlocks
 * use DOMParser, and the new sanitizer + plain-text walker rely on the
 * Element / Node tree. The rest of the web test suite runs in node
 * (see vitest.config.ts) — we override per-file here so we don't pay
 * jsdom startup cost for pure-function tests that don't need a DOM.
 */

/**
 * Tests for block-clipboard — the canvas ↔ OS clipboard boundary.
 *
 * Sprint 15 baseline locked TSV-out + parse-table-in. Sprint 12 expanded
 * the module to:
 *
 *   1. Per-block-type HTML serializers (text Tiptap-passthrough w/
 *      sanitization, notes MD→HTML, agentResult query+content+sources,
 *      file/image base64 inline up to 2MB).
 *   2. Async ClipboardResult discriminated union (ok / skip / unsupported)
 *      so the file/image path can fail loud with the right toast.
 *   3. parseClipboardToBlocks → multi-block paste that turns mixed HTML
 *      (paragraphs + tables + headings) into a vertical stack of blocks
 *      while silently skipping <img> (image paste-into-canvas is 12.X).
 *   4. Pass 15 plain-text leak fix — text-block plain output now strips
 *      HTML tags regardless of storage shape (HTML or Tiptap JSON).
 *
 * If these regress, the symptoms are visible — "table pasted into Word
 * has no borders", "Ctrl+C on a text block dumps `<p>` tags into the
 * terminal", "pasting a Word selection into the canvas drops the
 * heading", "Ctrl+C on a 5MB image hangs the page". The tests are the
 * guard for each.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  CanvasBlock,
  NoteBlockData,
  TableBlockData,
  TextBlockData,
} from "@simplesurface/shared";
import {
  BLITZ_BLOCK_SOURCE_MARKER_PREFIX,
  blockDataToClipboard,
  blockToClipboard,
  blocksToClipboard,
  orderBlocksForReading,
  extractImageFilesFromClipboard,
  parseClipboardToBlocks,
  parseClipboardToTable,
  parseHtmlTable,
  parseTsv,
  writeImageBlobToClipboard,
} from "./block-clipboard";

/* ── Fixtures ─────────────────────────────────────────────── */

function makeTable(
  cols: Array<[string, string]>,
  rows: Array<Record<string, string>>
): TableBlockData {
  return {
    type: "table",
    columns: cols.map(([id, name]) => ({ id, name, type: "text" as const })),
    rows: rows.map((cells, i) => ({ id: `r${i}`, cells })),
  };
}

function wrapBlock<T extends { type: string }>(data: T): CanvasBlock {
  return {
    id: "b1",
    type: data.type as CanvasBlock["type"],
    x: 0,
    y: 0,
    width: 200,
    height: 100,
    data: data as unknown as CanvasBlock["data"],
    tags: [],
    locked: false,
    createdAt: "2026-04-25T00:00:00Z",
    updatedAt: "2026-04-25T00:00:00Z",
  };
}

/* ── Serialize: table → TSV + HTML ────────────────────────── */

describe("blockDataToClipboard — table", () => {
  it("emits TSV with header and data rows", () => {
    const t = makeTable(
      [
        ["c1", "Company"],
        ["c2", "Revenue"],
      ],
      [
        { c1: "Acme", c2: "100" },
        { c1: "Umbrella", c2: "250" },
      ]
    );

    const payload = blockDataToClipboard(t);
    expect(payload).not.toBeNull();
    expect(payload!.plain).toBe("Company\tRevenue\nAcme\t100\nUmbrella\t250");
  });

  it("emits HTML with <thead>/<tbody> + inline borders for OOXML mapping", () => {
    // Sprint 12: borders carry as inline style="border:..." rather
    // than relying on classes, because OOXML's HTML-paste handler
    // doesn't honor classes — only inline styles survive the round-
    // trip into <w:tblBorders>.
    const t = makeTable([["c1", "Company"]], [{ c1: "Acme" }]);
    const payload = blockDataToClipboard(t);
    expect(payload!.html).toContain("<thead>");
    expect(payload!.html).toContain("<tbody>");
    expect(payload!.html).toContain("border:1px solid");
    expect(payload!.html).toContain("<th");
    expect(payload!.html).toContain("Company");
    expect(payload!.html).toContain("Acme");
    // Should still be ONE outer table.
    const tableOpens = payload!.html!.match(/<table/g);
    expect(tableOpens?.length).toBe(1);
  });

  it("sanitizes tab / newline inside a cell (TSV must not split)", () => {
    const t = makeTable(
      [
        ["c1", "Name"],
        ["c2", "Notes"],
      ],
      [{ c1: "Acme", c2: "line1\tcol2\nstill same cell" }]
    );

    const payload = blockDataToClipboard(t);
    const rows = payload!.plain.split("\n");
    expect(rows).toHaveLength(2);
    const cells = rows[1].split("\t");
    expect(cells).toHaveLength(2);
    expect(cells[1]).not.toContain("\t");
    expect(cells[1]).not.toContain("\n");
  });

  it("escapes HTML entities so cells can't break out", () => {
    const t = makeTable([["c1", "Note"]], [{ c1: '<img src=x onerror="alert(1)">' }]);
    const payload = blockDataToClipboard(t);
    expect(payload!.html).not.toContain("<img");
    expect(payload!.html).toContain("&lt;img");
    expect(payload!.html).toContain("&quot;");
  });

  it("describes as N rows × M columns in singular/plural form", () => {
    const single = blockDataToClipboard(makeTable([["c1", "x"]], [{ c1: "a" }]))!;
    expect(single.description).toBe("1 row × 1 column");

    const multi = blockDataToClipboard(
      makeTable(
        [
          ["c1", "a"],
          ["c2", "b"],
        ],
        [
          { c1: "x", c2: "y" },
          { c1: "u", c2: "v" },
        ]
      )
    )!;
    expect(multi.description).toBe("2 rows × 2 columns");
  });

  it("handles an empty table without crashing", () => {
    const t: TableBlockData = { type: "table", columns: [], rows: [] };
    const payload = blockDataToClipboard(t);
    expect(payload).not.toBeNull();
    expect(payload!.plain).toBe("");
  });

  // Sprint 3 (Item D) — citation cells previously copied out BLANK:
  // tableToPayload only ever read `row.cells[colId]`, but a citation
  // column's cell text is empty (the pill's rank/URL live in the
  // parallel `row.citations[colId]` map — see canvas.ts). This is the
  // "zero hyperlinks survive copy" defect RECON-1 §Defect-4 flagged.
  describe("citation cells (Item D)", () => {
    function makeCitedTable(): TableBlockData {
      return {
        type: "table",
        columns: [
          { id: "c1", name: "Company", type: "text" },
          { id: "c2", name: "Revenue", type: "text" },
          { id: "src", name: "Sources", type: "citation", aiLocked: true },
        ],
        rows: [
          {
            id: "r0",
            cells: { c1: "Acme", c2: "100", src: "" },
            citations: {
              src: {
                sourceId: "src-1",
                sourceUrl: "https://acme.example/10k",
                sourceTitle: "Acme 10-K",
                rank: 1,
              },
            },
          },
          {
            id: "r1",
            cells: { c1: "Umbrella", c2: "250", src: "" },
            citations: {
              src: {
                sourceId: "src-2",
                sourceUrl: "https://umbrella.example/press",
                sourceTitle: "Umbrella press release",
                rank: 2,
              },
            },
          },
        ],
      };
    }

    it("renders the cell as [rank] in plain text, not blank", () => {
      const payload = blockDataToClipboard(makeCitedTable())!;
      const rows = payload.plain.split("\n");
      expect(rows[1]).toBe("Acme\t100\t[1]");
      expect(rows[2]).toBe("Umbrella\t250\t[2]");
    });

    it("renders the cell as a real <a href> anchor in HTML, not a bare pill", () => {
      const payload = blockDataToClipboard(makeCitedTable())!;
      expect(payload.html).toContain('<a href="https://acme.example/10k"');
      expect(payload.html).toContain("[1]</a>");
      expect(payload.html).toContain('<a href="https://umbrella.example/press"');
    });

    it("appends a Sources footer, ordered by rank, deduped by sourceId", () => {
      const table = makeCitedTable();
      // Same source cited twice (e.g. two rows both drawn from the 10-K)
      // should appear once in the footer, not twice.
      table.rows.push({
        id: "r2",
        cells: { c1: "Acme (segment)", c2: "40", src: "" },
        citations: { src: table.rows[0].citations!.src },
      });
      const payload = blockDataToClipboard(table)!;

      expect(payload.plain).toContain("\n\nSources:\n[1] Acme 10-K — https://acme.example/10k");
      expect(payload.plain).toContain(
        "[2] Umbrella press release — https://umbrella.example/press"
      );
      // Deduped: exactly one "[1] Acme 10-K" line, not two.
      expect(payload.plain.match(/\[1\] Acme 10-K/g)).toHaveLength(1);

      expect(payload.html).toContain("<strong>Sources</strong>");
      expect(payload.html).toContain('<a href="https://acme.example/10k"');
      expect(payload.html).toMatch(/<ol>.*<\/ol>/);
    });

    it("adds no footer when the table has no citation cells", () => {
      const payload = blockDataToClipboard(makeTable([["c1", "x"]], [{ c1: "a" }]))!;
      expect(payload.plain).not.toContain("Sources:");
      expect(payload.html).not.toContain("<strong>Sources</strong>");
    });

    it("escapes a hostile source title/url so it can't break out of the anchor", () => {
      const table = makeCitedTable();
      table.rows[0].citations!.src.sourceTitle = "<script>alert(1)</script>";
      table.rows[0].citations!.src.sourceUrl = 'https://x.example/"><script>alert(1)</script>';
      const payload = blockDataToClipboard(table)!;
      expect(payload.html).not.toContain("<script>");
      expect(payload.html).toContain("&lt;script&gt;");
    });
  });

  // Hyperlinks sprint — `url`-type columns and markdown-link text cells
  // must paste into Word as real hyperlinks, not literal `[label](url)`
  // text. text/plain (TSV) is the interop-safe flavor and stays raw.
  describe("url column + markdown-link cells (Hyperlinks sprint)", () => {
    it("emits a real <a href> for a url-type cell in HTML; text/plain keeps the raw string", () => {
      const t: TableBlockData = {
        type: "table",
        columns: [{ id: "c1", name: "Link", type: "url" }],
        rows: [{ id: "r0", cells: { c1: "https://example.com/page" } }],
      };
      const payload = blockDataToClipboard(t)!;
      expect(payload.html).toContain(
        '<a href="https://example.com/page">https://example.com/page</a>'
      );
      expect(payload.plain).toBe("Link\nhttps://example.com/page");
    });

    it("url-type cell with non-URL text stays plain text in HTML too", () => {
      const t: TableBlockData = {
        type: "table",
        columns: [{ id: "c1", name: "Link", type: "url" }],
        rows: [{ id: "r0", cells: { c1: "N/A" } }],
      };
      const payload = blockDataToClipboard(t)!;
      expect(payload.html).not.toContain("<a href");
      expect(payload.html).toContain("N/A");
    });

    it("emits a real <a href> for a markdown [label](url) cell in a plain text column", () => {
      const t: TableBlockData = {
        type: "table",
        columns: [{ id: "c1", name: "Source", type: "text" }],
        rows: [{ id: "r0", cells: { c1: "[Amazon 10-K](https://amazon.com/10k)" } }],
      };
      const payload = blockDataToClipboard(t)!;
      expect(payload.html).toContain('<a href="https://amazon.com/10k">Amazon 10-K</a>');
      // text/plain (TSV) is untouched — the literal markdown string survives.
      expect(payload.plain).toBe("Source\n[Amazon 10-K](https://amazon.com/10k)");
    });

    it("escapes the label of a markdown-link cell so it can't break out of the anchor", () => {
      const t: TableBlockData = {
        type: "table",
        columns: [{ id: "c1", name: "Source", type: "text" }],
        rows: [
          {
            id: "r0",
            cells: { c1: "[<script>alert(1)</script>](https://example.com/x)" },
          },
        ],
      };
      const payload = blockDataToClipboard(t)!;
      expect(payload.html).not.toContain("<script>");
      expect(payload.html).toContain("&lt;script&gt;");
    });
  });
});

/* ── Serialize: text (Tiptap HTML passthrough + plain strip) ── */

describe("blockDataToClipboard — text", () => {
  it("emits Tiptap HTML directly to text/html (allowed-tag passthrough)", () => {
    // Real text blocks store editor.getHTML() output. The serializer
    // should pass that through to text/html, sanitized — no need to
    // re-render to "improve" it, OOXML maps <p>/<strong>/<h1> cleanly.
    const t: TextBlockData = {
      type: "text",
      content: "<h1>Title</h1><p><strong>Bold</strong> normal <em>italic</em></p>",
    };
    const payload = blockDataToClipboard(t);
    expect(payload!.html).toContain("<h1>Title</h1>");
    expect(payload!.html).toContain("<strong>Bold</strong>");
    expect(payload!.html).toContain("<em>italic</em>");
  });

  it("strips <img> from text-block HTML (Sprint 12 lock — image-out is allowed only via file blocks)", () => {
    // If a text block ever stored an inline image (legacy / Tiptap
    // image extension), sanitizeHtmlForPaste should drop it so we
    // don't leak GCS-internal URLs onto the OS clipboard.
    const t: TextBlockData = {
      type: "text",
      content: '<p>Before<img src="https://internal/x.png" />After</p>',
    };
    const payload = blockDataToClipboard(t);
    expect(payload!.html).not.toContain("<img");
    expect(payload!.html).toContain("Before");
    expect(payload!.html).toContain("After");
  });

  it("Pass 15 leak fix: plain output strips HTML tags from Tiptap content", () => {
    // The latent bug: extractTiptapText only handled JSON, so HTML
    // content fell through and emitted raw `<p>...</p>` tags as
    // "plain text". Now we DOM-parse and walk text nodes.
    const t: TextBlockData = {
      type: "text",
      content: "<h1>Title</h1><p>One <strong>two</strong> three.</p>",
    };
    const payload = blockDataToClipboard(t);
    expect(payload!.plain).not.toContain("<");
    expect(payload!.plain).not.toContain(">");
    expect(payload!.plain).toContain("Title");
    expect(payload!.plain).toContain("One two three.");
  });

  it("extracts readable text from legacy Tiptap JSON content", () => {
    // Some older blocks may still hold JSON serialization. That path
    // must keep working — extractTiptapJsonText is the legacy fallback.
    const doc = JSON.stringify({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Hello" }] },
        { type: "paragraph", content: [{ type: "text", text: "world" }] },
      ],
    });
    const t: TextBlockData = { type: "text", content: doc };
    const payload = blockDataToClipboard(t);
    expect(payload!.plain).toContain("Hello");
    expect(payload!.plain).toContain("world");
    expect(payload!.plain).not.toContain('"type"');
  });

  it("plain string content (pre-Tiptap) wraps in <p> for HTML output", () => {
    const t: TextBlockData = { type: "text", content: "Just a plain string." };
    const payload = blockDataToClipboard(t);
    expect(payload!.plain).toBe("Just a plain string.");
    expect(payload!.html).toBe("<p>Just a plain string.</p>");
  });
});

/* ── Serialize: note (markdown → HTML) ────────────────────── */

describe("blockDataToClipboard — note", () => {
  it("emits the title as <h3> when present", () => {
    const n: NoteBlockData = {
      type: "note",
      content: "Body text.",
      category: "insight",
      collapsed: false,
      title: "Key insight",
    };
    const payload = blockDataToClipboard(n);
    expect(payload!.html).toContain("<h3>Key insight</h3>");
    expect(payload!.plain).toContain("Key insight");
    expect(payload!.plain).toContain("Body text.");
  });

  it("converts **bold** and *italic* markdown to <strong>/<em>", () => {
    const n: NoteBlockData = {
      type: "note",
      content: "This is **bold** and *italic* and `code`.",
      category: "insight",
      collapsed: false,
    };
    const payload = blockDataToClipboard(n);
    expect(payload!.html).toContain("<strong>bold</strong>");
    expect(payload!.html).toContain("<em>italic</em>");
    expect(payload!.html).toContain("<code>code</code>");
  });

  it("does not treat space-adjacent double-asterisks as bold (Issue #13)", () => {
    const n: NoteBlockData = {
      type: "note",
      content: "Throughput scales as 10 ** 6 requests, and separately 2 ** 8 ** 4 stays untouched.",
      category: "insight",
      collapsed: false,
    };
    const payload = blockDataToClipboard(n);
    expect(payload!.html).not.toContain("<strong>");
    expect(payload!.html).toContain("10 ** 6");
  });

  it("still bolds **word** immediately adjacent to punctuation/parens", () => {
    const n: NoteBlockData = {
      type: "note",
      content: "This is **critical** (see **note** below).",
      category: "insight",
      collapsed: false,
    };
    const payload = blockDataToClipboard(n);
    expect(payload!.html).toContain("<strong>critical</strong>");
    expect(payload!.html).toContain("<strong>note</strong>");
  });

  it("converts # / ## / ### headings to <h1>/<h2>/<h3>", () => {
    const n: NoteBlockData = {
      type: "note",
      content: "# H1\n## H2\n### H3\nBody",
      category: "reference",
      collapsed: false,
    };
    const payload = blockDataToClipboard(n);
    expect(payload!.html).toContain("<h1>H1</h1>");
    expect(payload!.html).toContain("<h2>H2</h2>");
    expect(payload!.html).toContain("<h3>H3</h3>");
    expect(payload!.html).toContain("<p>Body</p>");
  });

  it("converts - bullet list and 1. ordered list to <ul>/<ol>", () => {
    const n: NoteBlockData = {
      type: "note",
      content: "- one\n- two\n\n1. first\n2. second",
      category: "todo",
      collapsed: false,
    };
    const payload = blockDataToClipboard(n);
    expect(payload!.html).toContain("<ul><li>one</li><li>two</li></ul>");
    expect(payload!.html).toContain("<ol><li>first</li><li>second</li></ol>");
  });

  it("converts [link](url) to <a href=...> and defangs javascript: URLs", () => {
    const safe: NoteBlockData = {
      type: "note",
      content: "See [docs](https://example.com/d).",
      category: "reference",
      collapsed: false,
    };
    expect(blockDataToClipboard(safe)!.html).toContain('<a href="https://example.com/d">docs</a>');
    const bad: NoteBlockData = {
      type: "note",
      content: "Click [here](javascript:alert(1)).",
      category: "reference",
      collapsed: false,
    };
    const out = blockDataToClipboard(bad)!.html!;
    expect(out).not.toContain("javascript:");
    expect(out).toContain("here");
  });
});

describe("note with a markdown table", () => {
  it("copies as a real <table> and keeps bold, links and lists", () => {
    const n: NoteBlockData = {
      type: "note",
      content:
        "Intro with **bold** and [a link](https://example.com).\n\n| Region | Sales |\n| --- | --- |\n| North | 10 |\n| South | 20 |\n\n- one\n- two",
      category: "insight",
      collapsed: false,
    };
    const html = blockDataToClipboard(n)!.html!;
    expect(html).toContain("<table");
    expect(html).toContain("<th");
    expect(html).toContain(">Region</th>");
    expect(html).toContain(">South</td>");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain('<a href="https://example.com">a link</a>');
    expect(html).toContain("<ul><li>one</li><li>two</li></ul>");
  });

  it("escapes raw HTML typed into a note", () => {
    const n: NoteBlockData = {
      type: "note",
      content: "Hello <script>alert(1)</script> there",
      category: "insight",
      collapsed: false,
    };
    const html = blockDataToClipboard(n)!.html!;
    expect(html).not.toContain("<script");
  });
});

describe("copying several blocks", () => {
  function at(id: string, x: number, y: number, data: unknown): CanvasBlock {
    return { ...wrapBlock(data as { type: string }), id, x, y };
  }
  const citedTable: TableBlockData = {
    type: "table",
    columns: [
      { id: "c1", name: "Company", type: "text" },
      { id: "src", name: "Sources", type: "citation", aiLocked: true },
    ],
    rows: [
      {
        id: "r0",
        cells: { c1: "Acme", src: "" },
        citations: {
          src: {
            sourceId: "s1",
            sourceUrl: "https://acme.example/10k",
            sourceTitle: "Acme 10-K",
            rank: 1,
          },
        },
      },
    ],
  };
  const plainTable = makeTable([["c1", "City"]], [{ c1: "Pune" }]);
  const note: NoteBlockData = {
    type: "note",
    content: "Remember the margin.",
    category: "insight",
    collapsed: false,
  };

  it("orders blocks top to bottom, then left to right, treating close tops as one row", () => {
    const a = at("a", 500, 10, note);
    const b = at("b", 0, 30, note); // within 40px of a: same row, left of a
    const c = at("c", 0, 300, note);
    const d = at("d", 700, 120, note);
    expect(orderBlocksForReading([c, a, d, b]).map((x) => x.id)).toEqual(["b", "a", "d", "c"]);
  });

  it("writes one combined payload in board order with tables, sources and note text", async () => {
    const t1 = at("t1", 0, 0, citedTable);
    const n1 = at("n1", 400, 10, note);
    const t2 = at("t2", 0, 400, plainTable);
    const result = await blocksToClipboard([t2, n1, t1]);
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.copied).toBe(3);
    const html = result.payload.html!;
    expect((html.match(/<table/g) ?? []).length).toBe(2);
    expect(html).toContain("Sources");
    expect(html).toContain("Acme 10-K");
    expect(html).toContain("<p>Remember the margin.</p>");
    // board order: cited table, then the note beside it, then the lower table
    expect(html.indexOf("Acme")).toBeLessThan(html.indexOf("Remember the margin."));
    expect(html.indexOf("Remember the margin.")).toBeLessThan(html.indexOf("Pune"));
    const plain = result.payload.plain;
    expect(plain.indexOf("Acme")).toBeLessThan(plain.indexOf("Remember the margin."));
    expect(plain).toContain("\n\nRemember the margin.\n\n");
  });

  it("keeps a blank paragraph between two tables that would touch", async () => {
    const t1 = at("t1", 0, 0, plainTable);
    const t2 = at("t2", 400, 0, makeTable([["c1", "Town"]], [{ c1: "Agra" }]));
    const result = await blocksToClipboard([t1, t2]);
    if (result.kind !== "ok") throw new Error("expected ok");
    expect(result.payload.html).toContain("</table><p>&nbsp;</p>");
  });

  it("skips images and says so", async () => {
    const img = at("i", 0, 0, { type: "image", gcsPath: "x.png", alt: "x" });
    const n1 = at("n1", 0, 200, note);
    const result = await blocksToClipboard([img, n1]);
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.copied).toBe(1);
    expect(result.skippedImages).toBe(1);
    const only = await blocksToClipboard([img]);
    expect(only).toEqual({ kind: "none", skippedImages: 1 });
  });
});

/* ── Async: file (image) → ClipboardResult — RETIRED 12.6 (D2.9)
 *
 * The four file-image clipboard tests retired with FileBlockNode.
 * Files no longer exist as canvas blocks; the image-clipboard
 * helper they exercised was deleted from block-clipboard.ts. If
 * the image-clipboard path returns in a different shape (e.g.
 * Moe-attached screenshots), reintroduce these tests against the
 * new helper module — don't resurrect the old file-block coupling.
 */

/* ── Async dispatcher round-trip ──────────────────────────── */

describe("blockToClipboard — non-file blocks (sync passthrough)", () => {
  it("wraps a sync table payload as ClipboardResult.ok", async () => {
    const table = makeTable([["c1", "A"]], [{ c1: "x" }]);
    const block = wrapBlock(table);
    const result = await blockToClipboard(block);
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.payload.plain).toContain("A");
    expect(result.payload.plain).toContain("x");
  });

  it("returns unsupported for group / researchPrompt blocks", async () => {
    const group = wrapBlock({
      type: "group",
      label: "Section",
      collapsed: false,
      childIds: [],
    });
    expect((await blockToClipboard(group)).kind).toBe("unsupported");

    const rp = wrapBlock({
      type: "researchPrompt",
      prompt: "Test?",
      status: "idle" as const,
      resultBlockIds: [],
    });
    expect((await blockToClipboard(rp)).kind).toBe("unsupported");
  });
});

/* ── Parse: TSV ───────────────────────────────────────────── */

describe("parseTsv", () => {
  it("parses a 2-row TSV into header + body", () => {
    const input = "Company\tRevenue\nAcme\t100\nUmbrella\t250";
    const parsed = parseTsv(input);
    expect(parsed).not.toBeNull();
    expect(parsed!.columns).toEqual(["Company", "Revenue"]);
    expect(parsed!.rows).toEqual([
      ["Acme", "100"],
      ["Umbrella", "250"],
    ]);
  });

  it("rejects a single line", () => {
    expect(parseTsv("Company\tRevenue")).toBeNull();
  });

  it("rejects input with no tabs", () => {
    expect(parseTsv("Just a paragraph\nwith two lines")).toBeNull();
  });

  it("normalizes CRLF line endings", () => {
    const input = "A\tB\r\n1\t2";
    const parsed = parseTsv(input);
    expect(parsed!.rows).toEqual([["1", "2"]]);
  });

  it("pads short rows to the header column count", () => {
    const input = "A\tB\tC\n1\t2";
    const parsed = parseTsv(input);
    expect(parsed!.rows).toEqual([["1", "2", ""]]);
  });

  it("synthesizes Col N when header cells are blank", () => {
    const input = "\t\n1\t2";
    const parsed = parseTsv(input);
    expect(parsed!.columns).toEqual(["Col 1", "Col 2"]);
  });
});

/* ── Parse: HTML table ────────────────────────────────────── */

describe("parseHtmlTable", () => {
  it("parses Excel-style HTML with <th> headers", () => {
    const html =
      "<table><tr><th>Company</th><th>Revenue</th></tr><tr><td>Acme</td><td>100</td></tr></table>";
    const parsed = parseHtmlTable(html);
    expect(parsed!.columns).toEqual(["Company", "Revenue"]);
    expect(parsed!.rows).toEqual([["Acme", "100"]]);
  });

  it("synthesizes headers when first row has no <th>", () => {
    const html =
      "<table><tr><td>Acme</td><td>100</td></tr><tr><td>Umbrella</td><td>250</td></tr></table>";
    const parsed = parseHtmlTable(html);
    expect(parsed!.columns).toEqual(["Col 1", "Col 2"]);
    expect(parsed!.rows).toHaveLength(2);
  });

  it("returns null when there's no <table>", () => {
    expect(parseHtmlTable("<p>not a table</p>")).toBeNull();
  });

  it("strips cell whitespace", () => {
    const html = "<table><tr><th>  A  </th></tr><tr><td>  x  </td></tr></table>";
    const parsed = parseHtmlTable(html);
    expect(parsed!.columns).toEqual(["A"]);
    expect(parsed!.rows).toEqual([["x"]]);
  });
});

/* ── Parse: parseClipboardToTable (back-compat) ──────────── */

describe("parseClipboardToTable", () => {
  it("prefers HTML when both are provided", () => {
    const html = "<table><tr><th>Company</th></tr><tr><td>Acme</td></tr></table>";
    const plain = "Acme";
    const parsed = parseClipboardToTable(html, plain);
    expect(parsed!.columns).toEqual(["Company"]);
  });

  it("falls back to TSV when HTML has no table", () => {
    const html = "<p>prose</p>";
    const plain = "A\tB\n1\t2";
    const parsed = parseClipboardToTable(html, plain);
    expect(parsed!.columns).toEqual(["A", "B"]);
  });

  it("returns null for pure prose", () => {
    expect(parseClipboardToTable("<p>hello world</p>", "hello world")).toBeNull();
  });
});

/* ── Parse: parseClipboardToBlocks (Sprint 12 multi-block) ── */

describe("parseClipboardToBlocks", () => {
  it("returns a single text block for HTML with one <p>", () => {
    const blocks = parseClipboardToBlocks("<p>Hello world</p>", "Hello world");
    expect(blocks).toHaveLength(1);
    expect(blocks[0].kind).toBe("text");
    if (blocks[0].kind === "text") expect(blocks[0].html).toContain("Hello world");
  });

  it("preserves heading levels for <h1>/<h2>/<h3> as text blocks", () => {
    const blocks = parseClipboardToBlocks("<h1>Big</h1><h2>Medium</h2>", "Big\nMedium");
    expect(blocks).toHaveLength(1); // headings group into one text block
    if (blocks[0].kind === "text") {
      expect(blocks[0].html).toContain("<h1>");
      expect(blocks[0].html).toContain("<h2>");
    }
  });

  it("returns a table block for <table> markup", () => {
    const html = "<table><tr><th>Name</th></tr><tr><td>Acme</td></tr></table>";
    const blocks = parseClipboardToBlocks(html, "Name\nAcme");
    expect(blocks).toHaveLength(1);
    expect(blocks[0].kind).toBe("table");
  });

  it("produces a mixed list when the source has heading + table + paragraph", () => {
    const html = `
      <h2>Q1 Revenue</h2>
      <p>Best quarter on record.</p>
      <table><tr><th>Co</th><th>Rev</th></tr><tr><td>Acme</td><td>100</td></tr></table>
      <p>Source: 10-K filing.</p>
    `;
    const blocks = parseClipboardToBlocks(html, "");
    // [h2 + p] grouped as one text block, then the table, then the
    // trailing <p> as its own text block. Three items, table sandwiched.
    expect(blocks.length).toBeGreaterThanOrEqual(3);
    expect(blocks.some((b) => b.kind === "table")).toBe(true);
    expect(blocks.filter((b) => b.kind === "text").length).toBeGreaterThanOrEqual(2);
  });

  it("silently skips <img> tags (Sprint 12 lock)", () => {
    const html = '<p>Before</p><img src="https://x/y.png" /><p>After</p>';
    const blocks = parseClipboardToBlocks(html, "");
    // Both paragraphs land as one text block; the <img> is dropped.
    const texts = blocks.filter((b) => b.kind === "text");
    expect(texts.length).toBe(1);
    if (texts[0].kind === "text") {
      expect(texts[0].html).toContain("Before");
      expect(texts[0].html).toContain("After");
      expect(texts[0].html).not.toContain("<img");
    }
  });

  it("recurses into <div> wrappers (MS-Word-style nested HTML)", () => {
    // Word/OnlyOffice often wrap content in <div class=WordSection1>
    // or similar. We need to find paragraphs inside the wrapper, not
    // bail out because the top-level isn't a recognized text tag.
    const html = "<div><p>First</p><p>Second</p></div>";
    const blocks = parseClipboardToBlocks(html, "");
    expect(blocks.length).toBeGreaterThanOrEqual(1);
    if (blocks[0].kind === "text") {
      expect(blocks[0].html).toContain("First");
      expect(blocks[0].html).toContain("Second");
    }
  });

  it("strips MS-Word noise (<o:p>, font tags, mso- styles) on paste", () => {
    // Word output typically contains namespaced tags + font markup
    // that have no meaning outside Word. We allow-list the useful
    // tags and drop the rest, keeping content text intact.
    const html =
      '<p class="MsoNormal" style="mso-margin-top-alt:auto"><font face="Calibri">Hello</font> <o:p></o:p>world</p>';
    const blocks = parseClipboardToBlocks(html, "");
    expect(blocks.length).toBe(1);
    if (blocks[0].kind === "text") {
      expect(blocks[0].html).not.toContain("<o:p");
      expect(blocks[0].html).not.toContain("<font");
      expect(blocks[0].html).not.toContain("class=");
      expect(blocks[0].html).toContain("Hello");
      expect(blocks[0].html).toContain("world");
    }
  });

  it("returns empty array for pure prose with no markup or tabs", () => {
    expect(parseClipboardToBlocks("hello world", "hello world")).toEqual([]);
  });

  it("falls back to TSV when HTML has nothing recognizable", () => {
    const blocks = parseClipboardToBlocks("<div></div>", "A\tB\n1\t2");
    expect(blocks).toHaveLength(1);
    expect(blocks[0].kind).toBe("table");
  });
});

/* ── Self-paste dedupe marker (2026-05 bug fix) ───────────── */

describe("self-paste dedupe marker", () => {
  it("blockToClipboard prepends the source marker to HTML output", async () => {
    const block = wrapBlock(makeTable([["c1", "A"]], [{ c1: "x" }]));
    const result = await blockToClipboard(block, { workspaceId: "ws-42" });
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.payload.html).toBeDefined();
    expect(result.payload.html!.startsWith(BLITZ_BLOCK_SOURCE_MARKER_PREFIX)).toBe(true);
    expect(result.payload.html).toContain("blitz:block-source=b1:ws-42");
  });

  it("plain text/plain output does NOT carry the marker (interop safe)", async () => {
    // The marker is HTML-only on purpose — text/plain pastes into
    // terminals and notepads, where a leading comment would be visible.
    const block = wrapBlock(makeTable([["c1", "A"]], [{ c1: "x" }]));
    const result = await blockToClipboard(block, { workspaceId: "ws-42" });
    if (result.kind !== "ok") return;
    expect(result.payload.plain).not.toContain("blitz:block-source");
    expect(result.payload.plain).not.toContain("<!--");
  });

  it("stamps blockId with empty workspace segment when workspaceId is absent", async () => {
    const block = wrapBlock(makeTable([["c1", "A"]], [{ c1: "x" }]));
    const result = await blockToClipboard(block);
    if (result.kind !== "ok") return;
    expect(result.payload.html).toContain("blitz:block-source=b1:");
  });

  it("parseClipboardToBlocks surfaces sourceBlockId + sourceWorkspaceId when marker present", () => {
    const html = `<!-- blitz:block-source=src-abc:ws-99 -->\n<table><tr><th>A</th></tr><tr><td>x</td></tr></table>`;
    const blocks = parseClipboardToBlocks(html, "");
    expect(blocks).toHaveLength(1);
    expect(blocks[0].sourceBlockId).toBe("src-abc");
    expect(blocks[0].sourceWorkspaceId).toBe("ws-99");
  });

  it("parseClipboardToBlocks tolerates a marker without workspace segment", () => {
    const html = `<!-- blitz:block-source=src-abc: -->\n<p>Hello</p>`;
    const blocks = parseClipboardToBlocks(html, "");
    expect(blocks.length).toBeGreaterThan(0);
    expect(blocks[0].sourceBlockId).toBe("src-abc");
    expect(blocks[0].sourceWorkspaceId).toBeUndefined();
  });

  it("falls through to normal parse with no source metadata when marker is absent", () => {
    const html = `<table><tr><th>A</th></tr><tr><td>x</td></tr></table>`;
    const blocks = parseClipboardToBlocks(html, "");
    expect(blocks).toHaveLength(1);
    expect(blocks[0].sourceBlockId).toBeUndefined();
    expect(blocks[0].sourceWorkspaceId).toBeUndefined();
  });

  it("round-trip: blockToClipboard → parseClipboardToBlocks identifies same source block", async () => {
    const block = wrapBlock(makeTable([["c1", "Company"]], [{ c1: "Acme" }]));
    const result = await blockToClipboard(block, { workspaceId: "ws-42" });
    if (result.kind !== "ok") return;
    const parsed = parseClipboardToBlocks(result.payload.html!, result.payload.plain);
    expect(parsed.length).toBeGreaterThan(0);
    expect(parsed[0].sourceBlockId).toBe("b1");
    expect(parsed[0].sourceWorkspaceId).toBe("ws-42");
  });

  it("marker propagates onto every item of a multi-block paste", () => {
    // If a block ever serializes to multiple ParsedBlock items (e.g.
    // an agentResult that produced query + sources as a stack), the
    // marker should land on each one so dedupe is consistent. We
    // simulate that here with a heading + table at the top of a
    // marker-stamped HTML payload.
    const html = `<!-- blitz:block-source=src-multi:ws-1 -->\n<h2>Header</h2><p>Para</p><table><tr><th>A</th></tr><tr><td>x</td></tr></table>`;
    const blocks = parseClipboardToBlocks(html, "");
    expect(blocks.length).toBeGreaterThanOrEqual(2);
    for (const b of blocks) {
      expect(b.sourceBlockId).toBe("src-multi");
      expect(b.sourceWorkspaceId).toBe("ws-1");
    }
  });
});

/**
 * Sprint 37C — image-paste branch helper.
 *
 * `extractImageFilesFromClipboard` is the load-bearing filter that
 * decides whether canvas-area's window paste handler routes through
 * the image-block creation pipeline (createImageBlock → addBlock with
 * `type: "image"`) or falls through to the existing text/HTML parser.
 * Pre-37C the handler only read `text/html` + `text/plain` and silently
 * dropped image bytes — Snipping Tool screenshots, browser "Copy
 * image" out of an article, and Word inline images all evaporated on
 * Ctrl+V.
 *
 * The downstream pipeline (createImageBlock spawning the block with
 * source=user-upload, taking a snapshot, picking a viewport-center
 * coord) is covered by the Sprint 37A test in
 * `components/workspace/__tests__/canvas-area.test.tsx`.
 */
describe("extractImageFilesFromClipboard (Sprint 37C paste image branch)", () => {
  // Minimal DataTransferItem stand-in: jsdom doesn't ship a real
  // DataTransferItemList, and the paste handler only touches
  // `kind`, `type`, and `getAsFile()` so a plain-object shape is
  // enough. We cast through unknown to satisfy the helper's typed
  // parameter without bringing in a fake DOM polyfill.
  function makeItem(kind: "file" | "string", type: string, file: File | null) {
    return {
      kind,
      type,
      getAsFile: () => file,
      // String-kind would carry getAsString; the helper only ever
      // calls getAsFile, but stubbing it keeps the shape honest.
      getAsString: () => {},
    };
  }
  function makeItems(items: ReturnType<typeof makeItem>[]) {
    const list: ReturnType<typeof makeItem>[] & { length: number } = Object.assign([...items], {
      length: items.length,
    });
    return list as unknown as DataTransferItemList;
  }

  it("returns a single image File when the clipboard holds one image entry", () => {
    // The Snipping Tool path: one image/png item, no HTML / plain-
    // text siblings. Returning length 1 is what tells the paste
    // handler to preventDefault + invoke createImageBlock.
    const png = new File([new Uint8Array([0x89, 0x50])], "screenshot.png", { type: "image/png" });
    const items = makeItems([makeItem("file", "image/png", png)]);
    const out = extractImageFilesFromClipboard(items);
    expect(out).toHaveLength(1);
    expect(out[0]).toBe(png);
  });

  it("returns [] for an HTML-only clipboard so the handler falls through to the text path", () => {
    // Word / Google Docs / OnlyOffice pastes deliver kind="string"
    // entries (text/html + text/plain). No file-kind images; the
    // image branch must yield empty so the existing
    // parseClipboardToBlocks path runs unchanged.
    const items = makeItems([
      makeItem("string", "text/html", null),
      makeItem("string", "text/plain", null),
    ]);
    expect(extractImageFilesFromClipboard(items)).toHaveLength(0);
  });

  it("preserves clipboard order across multiple image Files (left-to-right stagger)", () => {
    // Rare but real: multi-select copy from Drive, or some image
    // tools that export both a full-size + thumbnail. The paste
    // handler stages each image with a +320 px X offset; this
    // assertion locks the input order so the staggered layout
    // reads left-to-right matching what the user copied.
    const a = new File([new Uint8Array([0x89])], "a.png", { type: "image/png" });
    const b = new File([new Uint8Array([0xff])], "b.jpg", { type: "image/jpeg" });
    const items = makeItems([makeItem("file", "image/png", a), makeItem("file", "image/jpeg", b)]);
    expect(extractImageFilesFromClipboard(items)).toEqual([a, b]);
  });

  it("extracts only the image File from a mixed clipboard (image bytes + Word HTML wrapper)", () => {
    // Browsers occasionally deliver both: a screenshot copied from
    // a Word inline image ships with the bitmap AND a "text/html"
    // wrapper around an `<img>`. The helper only collects the
    // file-kind entries; the paste handler's preventDefault() after
    // a non-empty result suppresses the redundant HTML-paste path
    // so the user gets one image block, not block + dead `<img>`.
    const png = new File([new Uint8Array([0x89])], "inline.png", { type: "image/png" });
    const items = makeItems([
      makeItem("string", "text/html", null),
      makeItem("string", "text/plain", null),
      makeItem("file", "image/png", png),
    ]);
    expect(extractImageFilesFromClipboard(items)).toEqual([png]);
  });

  it("treats null / undefined / empty items list as no images (no throw)", () => {
    // Safari historically delivered `null` for `clipboardData.items`
    // on some keyboard-only pastes; the handler must not throw on
    // that path or every Ctrl+V on canvas would crash the page.
    expect(extractImageFilesFromClipboard(null)).toEqual([]);
    expect(extractImageFilesFromClipboard(undefined)).toEqual([]);
    expect(extractImageFilesFromClipboard(makeItems([]))).toEqual([]);
  });

  it("ignores non-image file entries (e.g. application/pdf drag-source pastes)", () => {
    // The drag-drop path (handleFileDrop) routes PDFs through
    // apiUploadFile to the doc panel. On the paste path we just
    // skip non-image files entirely rather than try to mirror that
    // — PDF paste isn't a recognised OS workflow; users drag-drop
    // or use the upload button for those.
    const pdf = new File([new Uint8Array([0x25, 0x50])], "doc.pdf", { type: "application/pdf" });
    const items = makeItems([makeItem("file", "application/pdf", pdf)]);
    expect(extractImageFilesFromClipboard(items)).toEqual([]);
  });

  it("filters one image out of a clipboard that mixes image + non-image files", () => {
    // Belt-and-braces: a single paste delivering one image + one
    // non-image file is implausible from any current OS, but the
    // helper's contract is "filter, don't accept-or-reject the
    // whole batch" so we lock that here.
    const png = new File([new Uint8Array([0x89])], "ok.png", { type: "image/png" });
    const pdf = new File([new Uint8Array([0x25])], "doc.pdf", { type: "application/pdf" });
    const items = makeItems([
      makeItem("file", "application/pdf", pdf),
      makeItem("file", "image/png", png),
    ]);
    expect(extractImageFilesFromClipboard(items)).toEqual([png]);
  });
});

/* ── writeImageBlobToClipboard (image bytes → OS clipboard) ── */

describe("writeImageBlobToClipboard", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("writes a PNG blob as a single image/png ClipboardItem (no transcode)", async () => {
    const written: Array<Record<string, Blob>> = [];
    // Minimal ClipboardItem stand-in that records the MIME→Blob map it
    // was constructed with, so we can assert the write payload.
    class FakeClipboardItem {
      items: Record<string, Blob>;
      constructor(items: Record<string, Blob>) {
        this.items = items;
      }
    }
    const write = vi.fn(async (items: FakeClipboardItem[]) => {
      written.push(items[0]!.items);
    });
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);
    vi.stubGlobal("navigator", { clipboard: { write } });

    const png = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" });
    await writeImageBlobToClipboard(png);

    expect(write).toHaveBeenCalledTimes(1);
    expect(Object.keys(written[0]!)).toEqual(["image/png"]);
    // PNG input passes through untouched (same Blob reference).
    expect(written[0]!["image/png"]).toBe(png);
  });

  it("throws when the async clipboard write API is unavailable", async () => {
    // navigator.clipboard.write missing → callers catch + toast.
    vi.stubGlobal("ClipboardItem", class {});
    vi.stubGlobal("navigator", { clipboard: {} });
    const png = new Blob([new Uint8Array([0x89])], { type: "image/png" });
    await expect(writeImageBlobToClipboard(png)).rejects.toThrow(/not supported/i);
  });

  it("throws when ClipboardItem is undefined (older browser / insecure context)", async () => {
    vi.stubGlobal("ClipboardItem", undefined);
    vi.stubGlobal("navigator", { clipboard: { write: vi.fn() } });
    const png = new Blob([new Uint8Array([0x89])], { type: "image/png" });
    await expect(writeImageBlobToClipboard(png)).rejects.toThrow(/not supported/i);
  });
});
