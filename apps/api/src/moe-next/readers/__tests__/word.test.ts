import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { readWord } from "../word.js";
import { MAX_PASSAGES_PER_FILE, PASSAGE_CHARS } from "../types.js";

// A .docx is a zip of small XML files. These helpers write the smallest one mammoth will read.

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';

const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const run = (t: string, bold = false): string =>
  `<w:r>${bold ? "<w:rPr><w:b/></w:rPr>" : ""}<w:t xml:space="preserve">${esc(t)}</w:t></w:r>`;
const para = (t: string, style?: string): string =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}${t ? run(t) : ""}</w:p>`;
const heading = (t: string, level = 1): string => para(t, `Heading${level}`);
const bullet = (t: string): string =>
  `<w:p><w:pPr><w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>${run(t)}</w:p>`;
const table = (rows: string[][]): string =>
  `<w:tbl><w:tblPr/><w:tblGrid>${rows[0]?.map(() => "<w:gridCol/>").join("")}</w:tblGrid>${rows
    .map(
      (r) => `<w:tr>${r.map((c) => `<w:tc><w:tcPr/><w:p>${run(c)}</w:p></w:tc>`).join("")}</w:tr>`
    )
    .join("")}</w:tbl>`;
const imageRun = (): string =>
  `<w:r><w:drawing><wp:inline><wp:extent cx="10" cy="10"/><wp:docPr id="1" name="Picture 1" descr="a chart of sales"/>` +
  `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>` +
  `<pic:blipFill><a:blip r:embed="rIdImg"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;

// 1x1 transparent PNG
const PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64"
  )
);

function docx(body: string): Uint8Array {
  const style = (id: string, name: string): string =>
    `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/></w:style>`;
  return zipSync({
    "[Content_Types].xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>` +
        `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
        `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
        `<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>` +
        `<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/></Types>`
    ),
    "_rels/.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    "word/_rels/document.xml.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rIdS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
        `<Relationship Id="rIdN" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>` +
        `<Relationship Id="rIdC" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>` +
        `<Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/></Relationships>`
    ),
    "word/media/image1.png": PNG,
    "word/styles.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><w:styles ${NS}>${style("Heading1", "heading 1")}${style("Heading2", "heading 2")}` +
        `${style("Heading3", "heading 3")}${style("ListParagraph", "List Paragraph")}${style("Title", "Title")}</w:styles>`
    ),
    "word/numbering.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><w:numbering ${NS}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0">` +
        `<w:numFmt w:val="bullet"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`
    ),
    "word/comments.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><w:comments ${NS}><w:comment w:id="0" w:author="Sam"><w:p>${run("SECRET REVIEWER COMMENT")}</w:p></w:comment></w:comments>`
    ),
    "word/document.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body>${body}</w:body></w:document>`
    ),
  });
}

const readOk = async (bytes: Uint8Array): Promise<{ passages: string[]; note?: string }> => {
  const r = await readWord({ name: "x.docx", mimeType: "application/octet-stream", bytes });
  if (!r.ok) throw new Error(`expected ok, got: ${r.reason}`);
  return r;
};

describe("readWord", () => {
  it("labels passages by the nearest heading and keeps numbers, lists and bold", async () => {
    const bytes = docx(
      para("Opening note before any heading. Revenue was $4.2M.") +
        heading("Market size") +
        para("The market grew 12.5% to 3,400 units (2.1 kg each).") +
        `<w:p>${run("Key point: ", true)}${run("margins hold at 31%.")}</w:p>` +
        bullet("First driver") +
        bullet("Second driver") +
        heading("Pricing", 2) +
        para("List price is EUR 1,250 per seat.")
    );
    const { passages, note } = await readOk(bytes);
    expect(note).toBeUndefined();
    // Before the first heading: no label.
    expect(passages[0]).toBe("Opening note before any heading. Revenue was $4.2M.");
    const market = passages.find((p) => p.startsWith("Section: Market size:"));
    expect(market).toBeDefined();
    expect(market).toContain("The market grew 12.5% to 3,400 units (2.1 kg each).");
    expect(market).toContain("**Key point:** margins hold at 31%.");
    expect(market).toContain("- First driver\n- Second driver");
    const pricing = passages.find((p) => p.startsWith("Section: Pricing:"));
    expect(pricing).toContain("List price is EUR 1,250 per seat.");
    // The heading is the label, not repeated in the body.
    expect(market).not.toContain("# Market size");
    for (const p of passages) expect(p.length).toBeLessThanOrEqual(PASSAGE_CHARS);
  });

  it("turns a table into a markdown table under its heading", async () => {
    const bytes = docx(
      heading("Revenue") +
        table([
          ["Region", "2023", "2024"],
          ["North", "$1.2M", "$1.5M"],
          ["South", "$0.9M", "$1.1M"],
        ])
    );
    const { passages } = await readOk(bytes);
    expect(passages).toEqual([
      "Section: Revenue:\n| Region | 2023 | 2024 |\n| --- | --- | --- |\n| North | $1.2M | $1.5M |\n| South | $0.9M | $1.1M |",
    ]);
  });

  it("repeats the header row in every passage that holds part of a long table", async () => {
    const rows = Array.from({ length: 80 }, (_, i) => [
      `Item ${i + 1}`,
      `${(i + 1) * 7}.5 kg`,
      `$${(i + 1) * 13}`,
    ]);
    const bytes = docx(heading("Inventory") + table([["Item", "Weight", "Cost"], ...rows]));
    const { passages } = await readOk(bytes);
    expect(passages.length).toBeGreaterThan(1);
    for (const p of passages) {
      expect(
        p.startsWith("Section: Inventory:\n| Item | Weight | Cost |\n| --- | --- | --- |\n")
      ).toBe(true);
      expect(p.length).toBeLessThanOrEqual(PASSAGE_CHARS);
    }
    const all = passages.join("\n");
    expect(all).toContain("| Item 1 | 7.5 kg | $13 |");
    expect(all).toContain("| Item 80 | 560.5 kg | $1040 |");
  });

  it("drops images (saying [image] once), comments and empty paragraphs", async () => {
    const bytes = docx(
      heading("Results") +
        para("Before the picture.") +
        `<w:p>${imageRun()}${imageRun()}</w:p>` +
        para("") +
        para("") +
        `<w:p><w:commentRangeStart w:id="0"/>${run("Reviewed sentence.")}<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>`
    );
    const { passages } = await readOk(bytes);
    const text = passages.join("\n");
    expect(text.match(/\[image\]/g)).toHaveLength(1);
    expect(text).not.toContain("a chart of sales");
    expect(text).not.toContain("SECRET REVIEWER COMMENT");
    expect(text).toContain("Reviewed sentence.");
    expect(text).not.toMatch(/\n{3,}/);
  });

  it("caps a long document at the passage limit and says how much it read", async () => {
    const body = Array.from(
      { length: 70 },
      (_, i) => heading(`Chapter ${i + 1}`, 1) + para(`Fact ${i + 1}: ${"x".repeat(60)} 99.9%.`)
    ).join("");
    const r = await readWord({ name: "long.docx", mimeType: "x", bytes: docx(body) });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.passages).toHaveLength(MAX_PASSAGES_PER_FILE);
    expect(r.note).toBe(`Read the first ${MAX_PASSAGES_PER_FILE} parts of 70.`);
    expect(r.passages[0]).toMatch(/^Section: Chapter 1: Fact 1:/);
  });

  it("cuts one very long paragraph into passages that each fit", async () => {
    const sentence = "Quarterly volume reached 1,204.5 tonnes. ";
    const { passages } = await readOk(docx(heading("Volumes") + para(sentence.repeat(120))));
    expect(passages.length).toBeGreaterThan(2);
    for (const p of passages) {
      expect(p.startsWith("Section: Volumes: ")).toBe(true);
      expect(p.length).toBeLessThanOrEqual(PASSAGE_CHARS);
    }
  });

  it("keeps merged table cells lined up and escapes a pipe inside a cell", async () => {
    const tc = (t: string, props = ""): string =>
      `<w:tc><w:tcPr>${props}</w:tcPr><w:p>${t ? run(t) : ""}</w:p></w:tc>`;
    const merged =
      `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol/><w:gridCol/><w:gridCol/></w:tblGrid>` +
      `<w:tr>${tc("Team")}${tc("H1 2024", '<w:gridSpan w:val="2"/>')}</w:tr>` +
      `<w:tr>${tc("Sales", '<w:vMerge w:val="restart"/>')}${tc("Q1 | 4.5%")}${tc("Q2 | 5.0%")}</w:tr>` +
      `<w:tr>${tc("", "<w:vMerge/>")}${tc("Q1 | 6.5%")}${tc("Q2 | 7.0%")}</w:tr></w:tbl>`;
    const { passages } = await readOk(docx(heading("Targets") + merged));
    expect(passages).toHaveLength(1);
    expect(passages[0]).toBe(
      "Section: Targets:\n| Team | H1 2024 |  |\n| --- | --- | --- |\n| Sales | Q1 \\| 4.5% | Q2 \\| 5.0% |\n| Sales | Q1 \\| 6.5% | Q2 \\| 7.0% |"
    );
  });

  it("packs short sections together and still labels each passage by its first heading", async () => {
    const body =
      heading("Overview") +
      para("Two lines.") +
      heading("Scope", 3) +
      para("Small.") +
      heading("Risks", 3) +
      para("Few.");
    const { passages } = await readOk(docx(body));
    expect(passages).toEqual([
      "Section: Overview: Two lines.\n\n### Scope\n\nSmall.\n\n### Risks\n\nFew.",
    ]);
  });

  it("says plainly when the bytes are not a readable Word file", async () => {
    const garbage = Uint8Array.from({ length: 2048 }, (_, i) => (i * 31 + 7) % 256);
    const cases: Uint8Array[] = [
      new Uint8Array(0),
      garbage,
      strToU8("just some plain text, not a docx"),
      // a zip, but not a Word document
      zipSync({ "hello.txt": strToU8("hi") }),
      // a Word document cut off halfway
      docx(para("hello")).slice(0, 300),
      // the old/locked Office container
      Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]),
    ];
    for (const bytes of cases) {
      const r = await readWord({ name: "bad.docx", mimeType: "x", bytes });
      expect(r.ok).toBe(false);
      if (r.ok) continue;
      expect(r.reason).toMatch(/^This (file|DOCX file|looks like)/);
      expect(r.reason).not.toMatch(/Error|undefined|at \w+|\.js|stack/i);
    }
  });

  it("says so when the document has no text", async () => {
    const empty = await readWord({
      name: "e.docx",
      mimeType: "x",
      bytes: docx(para("") + para("")),
    });
    expect(empty).toEqual({ ok: false, reason: "This DOCX file has no text in it." });
    const pics = await readWord({
      name: "p.docx",
      mimeType: "x",
      bytes: docx(`<w:p>${imageRun()}</w:p>`),
    });
    expect(pics).toEqual({
      ok: false,
      reason: "This DOCX file has pictures but no text Moe can read.",
    });
  });
});
