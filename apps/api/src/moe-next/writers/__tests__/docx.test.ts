import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { strFromU8, unzipSync } from "fflate";
import mammoth from "mammoth";
import { describe, expect, it } from "vitest";
import { buildDocx, writeDocx } from "../docx.js";
import { fileNameFor, MAX_WRITE_BYTES, WRITTEN_MIME, writerFor } from "../index.js";

const REPORT = readFileSync(
  fileURLToPath(new URL("./fixtures/report.md", import.meta.url)),
  "utf8"
);

/** A tag-stack check: every element closes, in order. Enough to catch a stray "<" or an unclosed element. */
function assertWellFormed(name: string, xml: string) {
  const re =
    /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>/g;
  const stack: string[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    // Anything between tags must not contain a "<" that was not matched as a tag.
    expect(xml.slice(last, m.index), `${name}: stray "<"`).not.toContain("<");
    last = re.lastIndex;
    if (!m[2]) continue;
    if (m[4]) continue;
    if (m[1]) expect(stack.pop(), `${name}: closing ${m[2]}`).toBe(m[2]);
    else stack.push(m[2]);
  }
  expect(xml.slice(last), `${name}: trailing`).not.toContain("<");
  expect(stack, `${name}: unclosed`).toEqual([]);
}

async function make(markdown: string, title = "Test report") {
  const r = await writeDocx({ title, markdown });
  if (!r.ok) throw new Error(r.reason);
  const files = unzipSync(r.bytes);
  const text = (p: string) => strFromU8(files[p]!);
  return { r, files, text, doc: text("word/document.xml") };
}

describe("writeDocx", () => {
  it("is the writer for docx and names the file from the title", async () => {
    expect(writerFor("docx")).toBe(writeDocx);
    const { r } = await make(REPORT, "Harbor: 2025?");
    expect(r.fileName).toBe(fileNameFor("Harbor: 2025?", "docx"));
    expect(r.mimeType).toBe(WRITTEN_MIME.docx);
  });

  it("is a valid zip with every part well-formed and listed in the content types", async () => {
    const { files, text } = await make(REPORT);
    for (const p of [
      "[Content_Types].xml",
      "_rels/.rels",
      "word/document.xml",
      "word/_rels/document.xml.rels",
      "word/styles.xml",
      "word/numbering.xml",
      "word/settings.xml",
      "word/footer1.xml",
      "docProps/core.xml",
    ]) {
      expect(files[p], p).toBeDefined();
      assertWellFormed(p, text(p));
    }
    const types = text("[Content_Types].xml");
    expect(types).toContain("/word/document.xml");
    // Every relationship target in the document rels that is internal exists in the package.
    for (const m of text("word/_rels/document.xml.rels").matchAll(
      /Target="([^"]+)"(?! TargetMode)/g
    )) {
      expect(files[`word/${m[1]}`], m[1]).toBeDefined();
    }
  });

  it("writes the title, headings in Heading styles, and keeps the heading text", async () => {
    const { doc } = await make("# Report title\n\n## 1. Market size\n\n### 1.1 Detail\n\nBody.\n");
    expect(doc).toContain('<w:pStyle w:val="Title"/>');
    expect(doc).toContain('<w:pStyle w:val="Heading2"/>');
    expect(doc).toContain('<w:pStyle w:val="Heading3"/>');
    expect(doc).toContain("1. Market size");
    expect(doc).toContain("1.1 Detail");
  });

  it("adds the title when the text has no top heading", async () => {
    const { doc } = await make("Just a paragraph.\n", "My title");
    expect(doc).toMatch(/<w:pStyle w:val="Title"\/><\/w:pPr><w:r><w:t[^>]*>My title</);
  });

  it("writes bold, italic, links and lists", async () => {
    const { doc, text } = await make(
      "# T\n\nSome **bold** and _italic_ and [a link](https://example.com/x?a=1&b=2).\n\n- one\n  - nested\n- two\n\n1. first\n2. second\n"
    );
    expect(doc).toContain("<w:b/>");
    expect(doc).toContain("<w:i/>");
    expect(text("word/_rels/document.xml.rels")).toContain(
      'Target="https://example.com/x?a=1&amp;b=2" TargetMode="External"'
    );
    expect(doc).toContain('<w:numId w:val="1"/>');
    expect(doc).toContain('<w:ilvl w:val="1"/>');
    // The ordered list has its own list definition (numId 2).
    expect(doc).toContain('<w:numId w:val="2"/>');
    expect(text("word/numbering.xml")).toContain('<w:num w:numId="2">');
  });

  it("refuses links that are not web, mail or phone addresses", async () => {
    const { doc, text } = await make(
      "# T\n\n[click](javascript:alert(1)) and [file](file:///etc/passwd)\n"
    );
    expect(text("word/_rels/document.xml.rels")).not.toContain("javascript");
    expect(text("word/_rels/document.xml.rels")).not.toContain("file:");
    expect(doc).toContain("click");
  });

  it("writes tables with a header row, borders style and every cell's text", async () => {
    const { doc, text } = await make(REPORT);
    expect((doc.match(/<w:tbl>/g) ?? []).length).toBe(2);
    expect(doc).toContain('<w:tblStyle w:val="ReportTable"/>');
    expect(doc).toContain("<w:tblHeader/>");
    expect(doc).toContain('w:fill="F1E9DA"');
    expect(text("word/styles.xml")).toContain('w:styleId="ReportTable"');
    expect(text("word/styles.xml")).toContain('<w:top w:val="single"');
    for (const cell of ["North", "1,840", "+14.9%", "Orbit Mini", "Low stock"]) {
      expect(doc).toContain(cell);
    }
    // Numbers sit on the right.
    expect(doc).toContain('<w:jc w:val="right"/>');
    // Each table is followed by a paragraph, and rows have as many cells as the grid.
    const grid = [...doc.matchAll(/<w:tblGrid>((?:<w:gridCol[^>]*\/>)+)<\/w:tblGrid>/g)];
    expect(grid).toHaveLength(2);
    expect((grid[0]![1]!.match(/gridCol/g) ?? []).length).toBe(4);
  });

  it("makes citations superscript links to numbered Sources entries with clickable URLs", async () => {
    const { doc, text } = await make(REPORT);
    // [[1]] is a citation: a superscript-styled run inside an internal link to the bookmark of source 1.
    expect(doc).toMatch(
      /<w:hyperlink w:anchor="src_1" w:history="1"><w:r><w:rPr><w:rStyle w:val="Citation"\/><\/w:rPr><w:t[^>]*>1<\/w:t>/
    );
    expect(text("word/styles.xml")).toContain('<w:vertAlign w:val="superscript"/>');
    // Two citations in a row are separated by a comma.
    expect(doc).toMatch(/src_1[\s\S]{0,200}<w:t[^>]*>,<\/w:t>[\s\S]{0,200}src_2/);
    // The Sources entries: bookmarks src_1..src_5, numbered, with external links.
    for (let n = 1; n <= 5; n++) expect(doc).toContain(`w:name="src_${n}"`);
    expect(doc).toContain("Sources");
    expect(text("word/_rels/document.xml.rels")).toContain("https://example.com/pinecrest-memo");
    // The cell citation in the table is a link too.
    expect(doc).toContain('w:anchor="src_4"');
    // Every anchor has a bookmark.
    for (const m of doc.matchAll(/w:anchor="([^"]+)"/g)) expect(doc).toContain(`w:name="${m[1]}"`);
  });

  it("links a citation to its address when there is no Sources list", async () => {
    const { doc, text } = await make("# T\n\nA claim [[1]](https://example.com/a).\n");
    expect(doc).not.toContain("w:anchor");
    expect(text("word/_rels/document.xml.rels")).toContain("https://example.com/a");
  });

  it("keeps the dagger note, ₹, Zürich and 東京", async () => {
    const { doc } = await make(REPORT);
    for (const s of ["†", "₹1,200", "Zürich", "東京"]) expect(doc).toContain(s);
  });

  it("drops characters XML cannot hold and escapes the rest", async () => {
    const { doc, text } = await make('# T <&>\n\nA\u0000B \u0001 x & y < z > w "q"\n');
    assertWellFormed("document.xml", doc);
    expect(doc).not.toContain("\u0000");
    expect(doc).toMatch(/A.?B/);
    expect(doc).toContain("x &amp; y &lt; z &gt; w");
    expect(text("docProps/core.xml")).toContain("Test report");
  });

  it("keeps quotes, rules and code", async () => {
    const { doc } = await make("# T\n\n> quoted words\n\n---\n\n```\nline one\nline two\n```\n");
    expect(doc).toContain('<w:pStyle w:val="Quote"/>');
    expect(doc).toContain("<w:pBdr><w:bottom");
    expect((doc.match(/<w:pStyle w:val="Code"\/>/g) ?? []).length).toBe(2);
  });

  it("refuses rather than exceed the size limit", async () => {
    const r = await buildDocx({ title: "T", markdown: REPORT }, { maxBytes: 500 });
    expect(r).toEqual({ ok: false, reason: "This simpledoc is too large to make as a DOCX file." });
    const ok = await buildDocx({ title: "T", markdown: REPORT }, { maxBytes: MAX_WRITE_BYTES });
    expect(ok.ok).toBe(true);
  });

  it("opens in a Word reader: headings, lists, tables and links come back out", async () => {
    const { r } = await make(REPORT);
    if (!r.ok) throw new Error("unreachable");
    const out = await mammoth.convertToHtml({ buffer: Buffer.from(r.bytes) });
    expect(out.value).toContain("Harbor Freight Co and Pinecrest Foods: 2025 summary");
    expect(out.value).toContain("<h2>Regional sales</h2>");
    expect(out.value).toContain("<table>");
    expect(out.value).toContain("<ul>");
    expect(out.value).toContain("<ol>");
    expect(out.value).toContain('href="https://example.com/orbit-prices"');
    expect(out.value).toContain("Zürich");
    expect(out.value).toContain("東京");
  });
});

/** A report with a chart block and the table it draws (ids on, as the export route writes them). */
const CHART_DOC = [
  "# Sales",
  "",
  "## Revenue by year",
  "",
  "Revenue by year, from the annual report [[1]](https://example.com/annual).",
  "",
  '<!-- ss {"tid":"tbl1"} -->',
  "",
  "| Year | Revenue ($M) | Profit ($M) |",
  "| ---- | ------------ | ----------- |",
  "| 2023 | 120          | 12          |",
  "| 2024 | 150          | n/a         |",
  "| 2025 | 1,200        | 31          |",
  "",
  "```chart",
  '{"cid":"c1","tableId":"tbl1","kind":"KIND","title":"Revenue & profit <by> year","labelCol":0,"valueCols":[1,2]}',
  "```",
  "",
  "## Sources",
  "",
  "1. [Annual report](https://example.com/annual)",
  "",
].join("\n");

describe("charts in Word", () => {
  for (const kind of ["bar", "line", "pie"] as const) {
    it(`writes a native ${kind} chart with cached values and a workbook behind it`, async () => {
      const { files, text, doc } = await make(CHART_DOC.replace("KIND", kind));
      const xml = text("word/charts/chart1.xml");
      assertWellFormed("chart1.xml", xml);
      const plot = { bar: "<c:barChart>", line: "<c:lineChart>", pie: "<c:pieChart>" }[kind];
      expect(xml).toContain(plot);
      expect(xml).toContain("Revenue &amp; profit &lt;by&gt; year");
      expect(xml).toContain("<c:v>2024</c:v>");
      expect(xml).toContain("<c:v>1200</c:v>");
      // A gap is a missing point, not a zero.
      if (kind !== "pie") {
        const profit = xml.slice(xml.indexOf('<c:idx val="1"/>'));
        expect(profit).toContain('<c:ptCount val="3"/>');
        expect(profit).not.toContain('<c:pt idx="1"><c:v>0</c:v>');
      }
      expect(xml).toContain('<c:externalData r:id="rId1">');
      assertWellFormed("chart rels", text("word/charts/_rels/chart1.xml.rels"));
      expect(text("[Content_Types].xml")).toContain("/word/charts/chart1.xml");
      expect(text("[Content_Types].xml")).toContain('Extension="xlsx"');

      // The workbook is a zip with the same numbers.
      const wb = unzipSync(files["word/embeddings/Microsoft_Excel_Sheet1.xlsx"]!);
      const sheet = strFromU8(wb["xl/worksheets/sheet1.xml"]!);
      assertWellFormed("sheet1.xml", sheet);
      expect(sheet).toContain("<v>1200</v>");
      assertWellFormed("sharedStrings", strFromU8(wb["xl/sharedStrings.xml"]!));
      expect(strFromU8(wb["xl/sharedStrings.xml"]!)).toContain("Revenue ($M)");

      // The chart sits in the body, and cites its source under it.
      expect(doc).toContain("<w:drawing>");
      expect(doc).toContain(
        '<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="'
      );
      const rid = /<c:chart [^>]*r:id="([^"]+)"/.exec(doc)![1]!;
      expect(text("word/_rels/document.xml.rels")).toContain(`Id="${rid}"`);
      expect(doc).toContain("Source: ");
      // The table itself is still there.
      expect(doc).toContain("<w:tbl>");
    });
  }

  it("shows billions with a scaled number format, not twelve digits", async () => {
    const md = CHART_DOC.replace("KIND", "bar")
      .replace("| 2025 | 1,200        | 31          |", "| 2025 | $16.1B       | 31          |")
      .replace('"valueCols":[1,2]', '"valueCols":[1]');
    const { text } = await make(md);
    expect(text("word/charts/chart1.xml")).toContain("0.0,,,&quot;B&quot;");
  });

  it("leaves out a chart whose table is gone, and says so", async () => {
    const md = CHART_DOC.replace("KIND", "bar").replace('"tableId":"tbl1"', '"tableId":"zzz"');
    const r = await writeDocx({ title: "T", markdown: md });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.note).toMatch(/chart was left out/);
      expect(strFromU8(unzipSync(r.bytes)["word/document.xml"]!)).not.toContain("<w:drawing>");
    }
  });

  it("writes a pie with negative values as a captioned table", async () => {
    const md = CHART_DOC.replace("KIND", "pie").replace("| 2024 | 150 ", "| 2024 | -150");
    const { doc, files, r } = await make(md);
    expect(files["word/charts/chart1.xml"]).toBeUndefined();
    expect(doc).toContain("Chart data: ");
    expect(r.ok && r.note).toMatch(/table/);
  });

  it("reads back through a Word reader without errors", async () => {
    const { r } = await make(CHART_DOC.replace("KIND", "bar"));
    if (!r.ok) throw new Error("unreachable");
    const out = await mammoth.convertToHtml({ buffer: Buffer.from(r.bytes) });
    expect(out.value).toContain("<h2>Revenue by year</h2>");
    expect(out.value).toContain("<table>");
  });
});

describe("the figure check's notes in Word", () => {
  it("leaves both kinds of note out of the file and counts them", async () => {
    const md = [
      "# Notes report",
      "",
      "Revenue was $5m (to check: not in the cited source). Margins hold at 40% (no source).",
      "",
      "| Brand | Share |",
      "| --- | --- |",
      "| Nespresso | 38% (to check: source says 38%+) |",
      "",
      "(no source)",
    ].join("\n");
    const { r, doc } = await make(md);
    expect(doc).not.toContain("to check");
    expect(doc).not.toContain("no source");
    expect(doc).toContain("Revenue was $5m.");
    expect(doc).toContain("Margins hold at 40%.");
    expect(doc).toContain("38%");
    expect(r.ok && r.checkNotes).toBe(4);
  });

  it("says nothing about notes when the report has none", async () => {
    const { r } = await make("# Clean\n\nRevenue was $5m [1].");
    expect(r.ok && r.checkNotes).toBeUndefined();
  });
});
