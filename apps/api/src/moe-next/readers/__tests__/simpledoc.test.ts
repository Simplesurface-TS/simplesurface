import { describe, expect, it } from "vitest";
import { docToMarkdown, type SimpleDocJSON } from "@simplesurface/simpledoc";
import { readSimpleDoc } from "../simpledoc.js";
import { MAX_PASSAGES_PER_FILE, PASSAGE_CHARS } from "../types.js";

// Real editor JSON -> docToMarkdown (what the foundation does) -> the reader.

type N = Record<string, unknown>;
const text = (t: string, marks?: N[]): N =>
  marks ? { type: "text", text: t, marks } : { type: "text", text: t };
const p = (...c: (string | N)[]): N => ({
  type: "paragraph",
  content: c.map((x) => (typeof x === "string" ? text(x) : x)),
});
const h = (level: number, t: string): N => ({
  type: "heading",
  attrs: { level },
  content: [text(t)],
});
const cell = (type: "tableHeader" | "tableCell", t: string): N => ({ type, content: [p(t)] });
const table = (rows: string[][]): N => ({
  type: "table",
  content: rows.map((r, i) => ({
    type: "tableRow",
    content: r.map((c) => cell(i === 0 ? "tableHeader" : "tableCell", c)),
  })),
});
const doc = (...content: N[]): SimpleDocJSON => ({ type: "doc", content });
const read = async (json: SimpleDocJSON) => readSimpleDoc(docToMarkdown(json), "Q3 memo");
const passagesOf = async (json: SimpleDocJSON): Promise<string[]> => {
  const r = await read(json);
  if (!r.ok) throw new Error(r.reason);
  return r.passages;
};

describe("readSimpleDoc: real editor documents", () => {
  it("labels each passage by its nearest heading and leaves the text before the first heading unlabelled", async () => {
    const out = await passagesOf(
      doc(
        p("Prepared for the board, 3 October."),
        h(1, "Market size"),
        p("The market is worth $4.2bn, up 12% on 2024."),
        h(2, "Growth drivers"),
        p("Cloud adoption and ", text("regulation", [{ type: "bold" }]), ".")
      )
    );
    expect(out).toEqual([
      "Prepared for the board, 3 October.",
      "Section: Market size: The market is worth $4.2bn, up 12% on 2024.",
      "Section: Growth drivers: Cloud adoption and **regulation**.",
    ]);
  });

  it("keeps a table as a markdown table", async () => {
    const out = await passagesOf(
      doc(
        h(2, "Revenue"),
        table([
          ["Region", "FY24", "FY25"],
          ["EMEA", "$1.20m", "$1.45m"],
          ["APAC", "$0.80m", "$1.10m"],
        ])
      )
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toBe(
      [
        "Section: Revenue: | Region | FY24 | FY25 |",
        "| --- | --- | --- |",
        "| EMEA | $1.20m | $1.45m |",
        "| APAC | $0.80m | $1.10m |",
      ].join("\n")
    );
  });

  it("repeats the table's header row in every passage that holds part of a long table", async () => {
    const rows = Array.from({ length: 80 }, (_, i) => [
      `Item ${i + 1}`,
      `${(i + 1) * 1000}`,
      "units sold in the quarter",
    ]);
    const out = await passagesOf(
      doc(h(2, "Sales"), table([["Product", "Count", "Note"], ...rows]))
    );
    expect(out.length).toBeGreaterThan(1);
    for (const passage of out) {
      expect(passage.length).toBeLessThanOrEqual(PASSAGE_CHARS);
      expect(
        passage.startsWith("Section: Sales: | Product | Count | Note |\n| --- | --- | --- |\n| ")
      ).toBe(true);
    }
    // Every row is somewhere, once, in order.
    const joined = out.join("\n");
    for (let i = 1; i <= 80; i++) expect(joined.split(`| Item ${i} |`).length).toBe(2);
    expect(joined.indexOf("| Item 1 |")).toBeLessThan(joined.indexOf("| Item 80 |"));
  });

  it("splits a long section into labelled passages that each fit", async () => {
    const paras = Array.from({ length: 12 }, (_, i) =>
      p(`Paragraph ${i + 1}. ${"The quick brown fox jumps. ".repeat(14)}`)
    );
    const out = await passagesOf(doc(h(1, "Findings"), ...paras));
    expect(out.length).toBeGreaterThan(2);
    for (const passage of out) {
      expect(passage.startsWith("Section: Findings: ")).toBe(true);
      expect(passage.length).toBeLessThanOrEqual(PASSAGE_CHARS);
    }
    // Paragraphs are packed together, not one passage each.
    expect(out.length).toBeLessThan(paras.length);
  });

  it("cuts a single paragraph longer than a passage, keeping the label on each piece", async () => {
    const long = "word ".repeat(600).trim();
    const out = await passagesOf(doc(h(1, "Appendix"), p(long)));
    expect(out.length).toBeGreaterThan(2);
    for (const passage of out) {
      expect(passage.startsWith("Section: Appendix: ")).toBe(true);
      expect(passage.length).toBeLessThanOrEqual(PASSAGE_CHARS);
    }
  });

  it("caps a big document at MAX_PASSAGES_PER_FILE with a plain note", async () => {
    const content: N[] = [];
    for (let i = 1; i <= 60; i++) content.push(h(2, `Part ${i}`), p(`Body of part ${i}.`));
    const r = await read(doc(...content));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.passages).toHaveLength(MAX_PASSAGES_PER_FILE);
    expect(r.passages[0]).toBe("Section: Part 1: Body of part 1.");
    expect(r.passages[MAX_PASSAGES_PER_FILE - 1]).toBe(
      `Section: Part ${MAX_PASSAGES_PER_FILE}: Body of part ${MAX_PASSAGES_PER_FILE}.`
    );
    expect(r.note).toBe(
      "Read the first 40 of 60 passages; the rest of this simpledoc was not read."
    );
  });

  it("says plainly when the document is empty", async () => {
    const reason = { ok: false, reason: "This simpledoc is empty." };
    expect(await read(doc({ type: "paragraph" }))).toEqual(reason);
    expect(await read(doc({ type: "paragraph" }, { type: "paragraph" }, p("   ")))).toEqual(reason);
    expect(await read({ type: "doc" })).toEqual(reason);
  });

  it("drops empty paragraphs and rules but keeps the words, links and numbers around them", async () => {
    const out = await passagesOf(
      doc(
        h(1, "Sources"),
        p(
          "Revenue was 1,234.56 EUR (",
          text("Annual report", [
            { type: "link", attrs: { href: "https://example.com/ar?y=2025" } },
          ]),
          ")."
        ),
        { type: "paragraph" },
        { type: "horizontalRule" },
        p(
          "See ",
          text("https://example.org/data", [
            { type: "link", attrs: { href: "https://example.org/data" } },
          ]),
          " for the rest."
        ),
        { type: "paragraph" }
      )
    );
    expect(out).toEqual([
      "Section: Sources: Revenue was 1,234.56 EUR ([Annual report](https://example.com/ar?y=2025)).\n\nSee <https://example.org/data> for the rest.",
    ]);
  });

  it("turns images into [image] and keeps lists, quotes and marks as text", async () => {
    const out = await passagesOf(
      doc(
        h(1, "Notes"),
        {
          type: "image",
          attrs: {
            src: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ",
            alt: "",
          },
        },
        {
          type: "image",
          attrs: { src: "https://cdn.example.com/chart.png", alt: "Revenue chart" },
        },
        {
          type: "bulletList",
          content: [
            { type: "listItem", content: [p("first point")] },
            { type: "listItem", content: [p("second ", text("point", [{ type: "underline" }]))] },
          ],
        },
        { type: "blockquote", content: [p("A quoted line.")] }
      )
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("[image]");
    expect(out[0]).toContain("[image: Revenue chart]");
    expect(out[0]).toContain("- first point\n- second point");
    expect(out[0]).toContain("> A quoted line.");
    expect(out[0]).not.toMatch(/base64|<u>|cdn\.example\.com/);
  });
});

describe("readSimpleDoc: plain markdown edge cases", () => {
  const read2 = async (md: string): Promise<string[]> => {
    const r = await readSimpleDoc(md, "x");
    if (!r.ok) throw new Error(r.reason);
    return r.passages;
  };

  it("handles blank and whitespace-only input", async () => {
    for (const md of ["", "   \n\n \t\n", "\u200B\n&nbsp;\n"]) {
      expect(await readSimpleDoc(md, "x")).toEqual({
        ok: false,
        reason: "This simpledoc is empty.",
      });
    }
  });

  it("does not treat # inside a code fence as a heading, and keeps code verbatim", async () => {
    const out = await read2("# Setup\n\n```bash\n# install\nnpm i\n```\n\nDone.");
    expect(out).toEqual(["Section: Setup: ```bash\n# install\nnpm i\n```\n\nDone."]);
  });

  it("carries a title heading forward when a deeper heading follows it directly", async () => {
    const out = await read2("# Q3 Report\n\n## Summary\n\nSales grew.\n\n## Risks\n\nFX.");
    expect(out).toEqual([
      "Section: Q3 Report > Summary: Sales grew.",
      "Section: Q3 Report > Risks: FX.",
    ]);
  });

  it("keeps a heading with nothing under it as a short entry", async () => {
    const out = await read2("# One\n\nText.\n\n# Two\n\n# Three\n\nMore.");
    expect(out).toEqual([
      "Section: One: Text.",
      "Section: Two: (nothing written under this heading)",
      "Section: Three: More.",
    ]);
  });

  it("strips marks and links from the heading label only", async () => {
    const out = await read2("## **Key** [terms](https://e.com/t) ##\n\nBody.");
    expect(out).toEqual(["Section: Key terms: Body."]);
  });

  it("strips HTML tags and comments, but keeps autolinks and a bare less-than sign", async () => {
    const out = await read2(
      'Cost <u>rose</u> <!-- id: 7f3c9a --> when x < 5 and y > 3, see <https://e.com/a>.\n\n<span data-id="abc-123">kept text</span>'
    );
    expect(out).toEqual(["Cost rose  when x < 5 and y > 3, see <https://e.com/a>.\n\nkept text"]);
  });

  it("removes data URLs and id-like image alt text, keeps a real alt", async () => {
    const out = await read2(
      '![](data:image/png;base64,AAAA)\n\n![3f2c1a9e-1111-4222-8333-444455556666](https://e.com/i.png)\n\n![Org chart](https://e.com/o.png "Title")'
    );
    expect(out).toEqual(["[image]\n\n[image]\n\n[image: Org chart]"]);
  });

  it("keeps an escaped pipe inside a table cell and drops empty table rows", async () => {
    const out = await read2(
      "| A | B |\n| --- | --- |\n| x \\| y | 1 |\n|  |  |\n| z | 2 |\n\nAfter."
    );
    expect(out).toEqual(["| A | B |\n| --- | --- |\n| x \\| y | 1 |\n| z | 2 |\n\nAfter."]);
  });

  it("does not treat a lone pipe line without a divider as a table", async () => {
    expect(await read2("| just a note |\nnext line")).toEqual(["| just a note |\nnext line"]);
  });

  it("keeps task lists and drops bare list markers", async () => {
    expect(await read2("- [x] done item\n- [ ] open item\n-\n- ")).toEqual([
      "- [x] done item\n- [ ] open item",
    ]);
  });

  it("starts a new passage rather than splitting a table row when a section fills up", async () => {
    const filler = "a".repeat(1000);
    const out = await read2(
      `# S\n\n${filler}\n\n| H1 | H2 |\n| --- | --- |\n| ${"b".repeat(200)} | 1 |\n| c | 2 |`
    );
    expect(out).toHaveLength(2);
    expect(out[1].startsWith("Section: S: | H1 | H2 |\n| --- | --- |\n| bbb")).toBe(true);
  });

  it("copes with Windows line endings, a BOM and an unclosed fence", async () => {
    const out = await read2("\uFEFF# T\r\n\r\nLine one.\r\n\r\n```\r\ncode without end");
    expect(out).toEqual(["Section: T: Line one.\n\n```\ncode without end\n```"]);
  });
});

describe("readSimpleDoc — smart-update attributes", () => {
  const withIds = doc(
    { ...h(2, "Market size"), attrs: { level: 2, sid: "sec0000001", headline: "Big market" } },
    p("Revenue grew."),
    {
      ...table([
        ["Year", "Revenue"],
        ["2024", "10"],
      ]),
      attrs: { tid: "tbl0000001" },
    },
    {
      type: "chart",
      attrs: {
        cid: "cht0000001",
        tableId: "tbl0000001",
        kind: "bar",
        title: "Revenue",
        labelCol: 0,
        valueCols: [1],
      },
    }
  );

  it("never shows ids, headlines or chart JSON, with or without { ids: true }", async () => {
    for (const markdown of [docToMarkdown(withIds), docToMarkdown(withIds, { ids: true })]) {
      const res = await readSimpleDoc(markdown, "doc");
      expect(res.ok).toBe(true);
      const all = res.ok ? res.passages.join("\n") : "";
      expect(all).not.toMatch(/sec0000001|tbl0000001|cht0000001|Big market|valueCols|<!--/);
      expect(all).toContain("[chart: Revenue]");
      expect(all).toContain("Section: Market size: Revenue grew.");
    }
  });
});
