/**
 * The delivery pass (polish.ts) on workbooks written the way Moe's script writes them (fixtures/make_fixtures.py
 * delivery_model: General numbers, a two-way date format, a totals row, a wide data sheet, a formula coloured as an
 * input, the active tab on the third sheet), after the engine's stamp, as the file maker runs it. One guarantee each.
 */
import { strToU8, unzipSync, zipSync } from "fflate";
import { beforeAll, describe, expect, it } from "vitest";
import { computeValues } from "../engine.js";
import { stampValues } from "../stamp.js";
import { readCells } from "../cells.js";
import { FORMATS, MAX_CELLS, polishWorkbook, polishedSame } from "../polish.js";
import { writeSourceList } from "../sources.js";
import { cellXml, fixture, partText, partsOf } from "./helpers.js";

const SHEET = {
  Inputs: "xl/worksheets/sheet1.xml",
  Model: "xl/worksheets/sheet2.xml",
  Orders: "xl/worksheets/sheet3.xml",
} as const;

let before: Uint8Array;
let after: Uint8Array;

/** A cell's style as the pass left it: number format code, bold, font colour, alignment, borders. */
function styleOf(bytes: Uint8Array, part: string, ref: string) {
  const styles = partText(bytes, "xl/styles.xml");
  const xml = cellXml(partText(bytes, part), ref);
  if (!xml) throw new Error(`no cell ${ref}`);
  const s = Number(/\ss="(\d+)"/.exec(xml)?.[1] ?? 0);
  const xfs = [
    .../<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/
      .exec(styles)![1]!
      .matchAll(/<xf\b[^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g),
  ].map((m) => m[0]);
  const fonts = [
    .../<fonts\b[^>]*>([\s\S]*?)<\/fonts>/
      .exec(styles)![1]!
      .matchAll(/<font\b[^>]*?(?:\/>|>[\s\S]*?<\/font>)/g),
  ].map((m) => m[0]);
  const borders = [
    .../<borders\b[^>]*>([\s\S]*?)<\/borders>/
      .exec(styles)![1]!
      .matchAll(/<border\b[^>]*?(?:\/>|>[\s\S]*?<\/border>)/g),
  ].map((m) => m[0]);
  const xf = xfs[s]!;
  const id = Number(/numFmtId="(\d+)"/.exec(xf)?.[1] ?? 0);
  const custom = new Map(
    [...styles.matchAll(/<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g)].map((m) => [
      Number(m[1]),
      m[2]!.replace(/&quot;/g, '"'),
    ])
  );
  const font = fonts[Number(/fontId="(\d+)"/.exec(xf)?.[1] ?? 0)]!;
  const border = borders[Number(/borderId="(\d+)"/.exec(xf)?.[1] ?? 0)] ?? "";
  return {
    fmt: custom.get(id) ?? (id === 0 ? "General" : `builtin:${id}`),
    bold: /<b\/>|<b\s/.test(font),
    color: /<color\b[^>]*rgb="([^"]*)"/.exec(font)?.[1]?.slice(-6) ?? null,
    right: /horizontal="right"/.test(xf),
    wrap: /wrapText="1"/.test(xf),
    top: /<top\b[^>]*style=/.test(border),
    bottom: /<bottom\b[^>]*style=/.test(border),
  };
}

beforeAll(async () => {
  const raw = fixture("delivery-openpyxl.xlsx");
  const c = await computeValues(raw);
  if (!c.ok) throw new Error(c.why);
  before = stampValues(raw, c.values).bytes;
  after = polishWorkbook(before).bytes;
});

describe("figures and formulas", () => {
  it("reads back the same: every cell's formula and value, every sheet", () => {
    expect(polishedSame(before, after)).toBe(true);
  });

  it("leaves a chart, a dropdown and a note byte for byte (the model fixture)", () => {
    const model = fixture("model-openpyxl.xlsx");
    const out = polishWorkbook(model).bytes;
    expect(polishedSame(model, out)).toBe(true);
    const a = partsOf(model);
    const b = partsOf(out);
    for (const name of Object.keys(a).filter((n) => /charts\/|comments|drawings\//.test(n)))
      expect(b[name], name).toEqual(a[name]);
    expect(partText(out, "xl/worksheets/sheet1.xml")).toContain("<dataValidation");
  });

  it("a different figure is caught by polishedSame", () => {
    const parts = partsOf(after);
    const xml = partText(after, SHEET.Inputs).replace("<v>1250000</v>", "<v>1250001</v>");
    parts[SHEET.Inputs] = strToU8(xml);
    expect(polishedSame(before, zipSync(parts))).toBe(false);
  });

  it("does nothing more on a second pass (no styles pile up)", () => {
    const twice = polishWorkbook(after).bytes;
    expect(partText(twice, "xl/styles.xml")).toBe(partText(after, "xl/styles.xml"));
    expect(polishedSame(after, twice)).toBe(true);
  });
});

describe("the header row", () => {
  it("is bold with a rule under it, right-aligned over figures, on every table", () => {
    expect(styleOf(after, SHEET.Orders, "C1")).toMatchObject({
      bold: true,
      bottom: true,
      right: false,
    });
    expect(styleOf(after, SHEET.Orders, "I1")).toMatchObject({
      bold: true,
      bottom: true,
      right: true,
    });
    expect(styleOf(after, SHEET.Model, "B1")).toMatchObject({ bold: true, right: true });
    expect(styleOf(after, SHEET.Model, "A1")).toMatchObject({ bold: true, right: false });
  });

  it("is frozen, and printed on every page", () => {
    for (const part of Object.values(SHEET))
      expect(partText(after, part)).toMatch(
        /<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"\/>/
      );
    const wb = partText(after, "xl/workbook.xml");
    for (const [i, name] of ["Inputs", "Model", "Orders"].entries())
      expect(wb).toContain(
        `<definedName name="_xlnm.Print_Titles" localSheetId="${i}">'${name}'!$1:$1</definedName>`
      );
  });

  it("keeps a pane the build froze itself", () => {
    const parts = partsOf(before);
    parts[SHEET.Model] = strToU8(
      partText(before, SHEET.Model).replace(
        /<sheetView\b[^>]*?\/>|<sheetView\b[^>]*>[\s\S]*?<\/sheetView>/,
        '<sheetView workbookViewId="0"><pane xSplit="1" ySplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"/></sheetView>'
      )
    );
    const out = polishWorkbook(zipSync(parts)).bytes;
    const xml = partText(out, SHEET.Model);
    expect(xml).toContain('<pane xSplit="1" ySplit="1" topLeftCell="B2"');
    expect(xml.match(/<pane\b/g)).toHaveLength(1);
  });
});

describe("numbers", () => {
  it("amounts: thousands separators and negatives in brackets, on the line or column they belong to", () => {
    expect(styleOf(after, SHEET.Model, "B2").fmt).toBe(FORMATS.whole); // revenue, computed
    expect(styleOf(after, SHEET.Model, "D3").fmt).toBe(FORMATS.whole); // opex, negative
    expect(styleOf(after, SHEET.Orders, "J2").fmt).toBe(FORMATS.whole); // discount, -1200
    expect(styleOf(after, SHEET.Inputs, "B2").fmt).toBe(FORMATS.whole);
  });

  it("rates: a % format where the line, header or unit says %", () => {
    expect(styleOf(after, SHEET.Model, "C5").fmt).toBe(FORMATS.percent); // "Operating margin %"
    expect(styleOf(after, SHEET.Inputs, "B3").fmt).toBe(FORMATS.percent); // unit "%"
    expect(styleOf(after, SHEET.Inputs, "B4").fmt).toBe(FORMATS.percent); // "Opex as % of revenue"
  });

  it("typed-in decimals keep two places; identifiers and years stay as they are", () => {
    expect(styleOf(after, SHEET.Orders, "H2").fmt).toBe(FORMATS.decimals); // 18,450.50
    expect(styleOf(after, SHEET.Orders, "A2").fmt).toBe("General"); // order number 1001, not 1,001
  });

  it("a date that reads two ways (mm/dd/yyyy) shows the month's name", () => {
    expect(styleOf(before, SHEET.Orders, "B2").fmt).toBe("mm/dd/yyyy");
    expect(styleOf(after, SHEET.Orders, "B2").fmt).toBe(FORMATS.date);
  });

  it("a format the build chose is kept", () => {
    const model = fixture("model-openpyxl.xlsx");
    const out = polishWorkbook(model).bytes;
    expect(styleOf(out, "xl/worksheets/sheet1.xml", "B3").fmt).toBe("0.0%");
    expect(styleOf(out, "xl/worksheets/sheet1.xml", "B2").fmt).toBe("builtin:3");
  });
});

describe("inputs and formulas", () => {
  it("typed-in inputs are blue, a formula coloured as an input is black", () => {
    expect(styleOf(after, SHEET.Inputs, "B2").color).toBe("0000FF");
    expect(styleOf(after, SHEET.Inputs, "B3").color).toBe("0000FF");
    expect(styleOf(before, SHEET.Model, "B2").color).toBe("0000FF");
    expect(styleOf(after, SHEET.Model, "B2").color).toBe("000000");
    expect(styleOf(after, SHEET.Model, "C2").color).toBe(null);
  });

  it("a declared input cell is blue on any sheet", () => {
    const out = polishWorkbook(before, { inputs: [{ sheet: "Orders", cell: "G2" }] }).bytes;
    expect(styleOf(out, SHEET.Orders, "G2").color).toBe("0000FF");
    expect(styleOf(out, SHEET.Orders, "G3").color).toBe(null);
  });
});

describe("totals", () => {
  it("a Total row with formulas is bold with a rule over its figures", () => {
    expect(styleOf(after, SHEET.Model, "A4")).toMatchObject({ bold: true, top: false });
    expect(styleOf(after, SHEET.Model, "C4")).toMatchObject({ bold: true, top: true });
    expect(styleOf(after, SHEET.Orders, "K5")).toMatchObject({ bold: true, top: true });
    expect(styleOf(after, SHEET.Orders, "K4")).toMatchObject({ bold: false, top: false });
  });
});

describe("columns, print and opening", () => {
  const widths = (bytes: Uint8Array, part: string) =>
    new Map(
      [...partText(bytes, part).matchAll(/<col\b[^>]*min="(\d+)"[^>]*>/g)].map((m) => [
        Number(m[1]),
        Number(/width="([\d.]+)"/.exec(m[0])?.[1] ?? 0),
      ])
    );

  it("every used column gets a width that fits it; long text stops at 50 and wraps", () => {
    const w = widths(after, SHEET.Orders);
    expect([...w.keys()]).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(w.get(2)).toBeGreaterThanOrEqual(13); // 04-Mar-2025
    expect(w.get(6)).toBeGreaterThanOrEqual(16); // "Compressor GA 37"
    expect(w.get(12)).toBeLessThanOrEqual(52);
    expect(styleOf(after, SHEET.Orders, "L2").wrap).toBe(true);
  });

  it("never narrows a width the build set", () => {
    const parts = partsOf(before);
    parts[SHEET.Inputs] = strToU8(
      partText(before, SHEET.Inputs).replace(
        "<sheetData>",
        '<cols><col min="1" max="1" width="70" customWidth="1"/></cols><sheetData>'
      )
    );
    const out = polishWorkbook(zipSync(parts)).bytes;
    expect(widths(out, SHEET.Inputs).get(1)).toBe(70);
    expect(widths(out, SHEET.Inputs).get(4)).toBeGreaterThan(8);
  });

  it("fits one page wide; landscape only where the columns are wider than a portrait page", () => {
    const orders = partText(after, SHEET.Orders);
    expect(orders).toMatch(
      /<sheetPr><pageSetUpPr fitToPage="1"\/><\/sheetPr>|<pageSetUpPr fitToPage="1"\/>/
    );
    expect(orders).toMatch(
      /<pageSetup\b[^>]*orientation="landscape"[^>]*fitToWidth="1" fitToHeight="0"\/>/
    );
    const inputs = partText(after, SHEET.Inputs);
    expect(inputs).toMatch(/<pageSetup\b[^>]*fitToWidth="1" fitToHeight="0"\/>/);
    expect(inputs).not.toContain('orientation="landscape"');
    // CT_Worksheet order: pageMargins before pageSetup, sheetPr first.
    expect(orders.indexOf("<pageMargins")).toBeLessThan(orders.indexOf("<pageSetup"));
    expect(orders.indexOf("<sheetPr")).toBeLessThan(orders.indexOf("<dimension"));
  });

  it("opens on the first sheet, every sheet at its top-left cell", () => {
    expect(partText(before, "xl/workbook.xml")).toMatch(/activeTab="2"/);
    expect(partText(after, "xl/workbook.xml")).toMatch(/<workbookView\b[^>]*activeTab="0"/);
    expect(partText(after, SHEET.Inputs)).toMatch(/<sheetView\b[^>]*tabSelected="1"/);
    const orders = partText(after, SHEET.Orders);
    expect(partText(before, SHEET.Orders)).toContain('activeCell="D20"');
    expect(orders).not.toContain("D20");
    expect(orders).not.toMatch(/tabSelected/);
  });

  it("the package still reads: every sheet, every cell", () => {
    const a = readCells(before);
    const b = readCells(after);
    expect(b.sheets.map((s) => s.name)).toEqual(a.sheets.map((s) => s.name));
    expect(Object.keys(unzipSync(after)).sort()).toEqual(Object.keys(unzipSync(before)).sort());
  });
});

describe("the sources the chat read, as a sheet", () => {
  const read = [
    { n: 1, title: "Company annual report 2025", url: "https://example.com/ar25.pdf" },
    { n: 2, title: "IDC market tracker", url: "document://abc" },
    { n: 3, title: "Moe's earlier model", url: null, moeMade: true },
  ];
  const header = { id: "Id", source: "Source", link: "Link" };

  it("is added when the build wrote none: number, title, web link only, a file Moe made included", () => {
    const res = writeSourceList(before, read, header);
    expect(res.rows).toBe(3);
    const sources = readCells(res.bytes).sheets.find((s) => s.name === "Sources")!;
    expect(sources.cells.get("A2")?.v).toBe("[1]");
    expect(sources.cells.get("B2")?.v).toBe("Company annual report 2025");
    expect(sources.cells.get("C2")?.v).toBe("https://example.com/ar25.pdf");
    expect(sources.cells.get("C3")).toBeUndefined(); // an address of ours never reaches a cell
    expect(sources.cells.get("B4")?.v).toBe("Moe's earlier model");
    expect(polishedSame(before, res.bytes)).toBe(false); // a sheet more
  });

  it("is not added over the build's own, or with nothing to list", () => {
    const once = writeSourceList(before, read, header).bytes;
    expect(writeSourceList(once, read, header).rows).toBe(0);
    expect(writeSourceList(before, [], header).bytes).toBe(before);
  });
});

describe("fonts the pass touches", () => {
  it("a font with no typeface or size takes the workbook default's", () => {
    const styles = partText(after, "xl/styles.xml");
    const fonts = [...styles.matchAll(/<font\b[^>]*?(?:\/>|>[\s\S]*?<\/font>)/g)].map((m) => m[0]);
    const xml = cellXml(partText(after, SHEET.Model), "B2")!;
    const s = Number(/\ss="(\d+)"/.exec(xml)![1]);
    const xf = [...styles.matchAll(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/g)][0]![1]!.match(
      /<xf\b[^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g
    )![s]!;
    const font = fonts[Number(/fontId="(\d+)"/.exec(xf)![1])]!;
    expect(font).toMatch(/<name val="Calibri"\/>/);
    expect(font).toMatch(/<sz val="11"\/>/);
  });
});

/** A one-sheet package: styles 0 General, 1 "0.0%", 2 "#,##0"; `rows` as sheetData XML. */
function book(sheet: string, rows: string): Uint8Array {
  const ct =
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>';
  const rels =
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>';
  const wbRels =
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>';
  const wb = `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${sheet}" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const styles =
    '<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="0.0%"/></numFmts><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>';
  const ws = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`;
  return zipSync({
    "[Content_Types].xml": strToU8(ct),
    "_rels/.rels": strToU8(rels),
    "xl/workbook.xml": strToU8(wb),
    "xl/_rels/workbook.xml.rels": strToU8(wbRels),
    "xl/styles.xml": strToU8(styles),
    "xl/worksheets/sheet1.xml": strToU8(ws),
  });
}
const str = (ref: string, t: string) => `<c r="${ref}" t="inlineStr"><is><t>${t}</t></is></c>`;
const num = (ref: string, v: number, s = 0) =>
  `<c r="${ref}"${s ? ` s="${s}"` : ""}><v>${v}</v></c>`;
const ONE = "xl/worksheets/sheet1.xml";

describe("a format is never one that shows a figure as something else (review, 21 Nov)", () => {
  it("a column of an amount and a rate the build formatted 0.0%: the amount is not shown as a %", () => {
    const bytes = book(
      "Inputs",
      `<row r="1">${str("A1", "Input")}${str("B1", "Value")}${str("C1", "Unit")}</row>` +
        `<row r="2">${str("A2", "Base revenue")}${num("B2", 1250000)}${str("C2", "USD")}</row>` +
        `<row r="3">${str("A3", "Growth")}${num("B3", 0.065, 1)}${str("C3", "%")}</row>` +
        `<row r="4">${str("A4", "Tax rate")}${num("B4", 0.25)}${str("C4", "%")}</row>`
    );
    const out = polishWorkbook(bytes).bytes;
    expect(polishedSame(bytes, out)).toBe(true);
    expect(styleOf(out, ONE, "B2").fmt).toBe(FORMATS.whole);
    expect(styleOf(out, ONE, "B3").fmt).toBe("0.0%");
    expect(styleOf(out, ONE, "B4").fmt).toBe("0.0%");
  });

  it("a rate under a column of whole amounts (#,##0) is not shown as 0", () => {
    const bytes = book(
      "Model",
      `<row r="1">${str("A1", "Line")}${str("B1", "Value")}</row>` +
        `<row r="2">${str("A2", "Revenue")}${num("B2", 1250000, 2)}</row>` +
        `<row r="3">${str("A3", "Cost")}${num("B3", 450000, 2)}</row>` +
        `<row r="4">${str("A4", "Margin")}${num("B4", 0.64)}</row>`
    );
    const out = polishWorkbook(bytes).bytes;
    expect(styleOf(out, ONE, "B4").fmt).toBe("General");
  });

  it('percentage points under "Growth (%)" (2, 7, 3) are not shown as 200%, 700%, 300%', () => {
    const bytes = book(
      "Rates",
      `<row r="1">${str("A1", "Country")}${str("B1", "Growth (%)")}</row>` +
        `<row r="2">${str("A2", "Sweden")}${num("B2", 2)}</row>` +
        `<row r="3">${str("A3", "India")}${num("B3", 7.5)}</row>` +
        `<row r="4">${str("A4", "US")}${num("B4", 3)}</row>`
    );
    const out = polishWorkbook(bytes).bytes;
    for (const ref of ["B2", "B3", "B4"]) expect(styleOf(out, ONE, ref).fmt).not.toMatch(/%/);
  });

  it("years in an Inputs header row are a header, not inputs: never blue", () => {
    const bytes = book(
      "Inputs",
      `<row r="1">${str("A1", "Input")}${num("B1", 2025)}${num("C1", 2026)}</row>` +
        `<row r="2">${str("A2", "Price")}${num("B2", 12.5)}${num("C2", 13)}</row>`
    );
    const out = polishWorkbook(bytes).bytes;
    expect(styleOf(out, ONE, "B1")).toMatchObject({ bold: true, color: null });
    expect(styleOf(out, ONE, "B2").color).toBe("0000FF");
  });
});

describe("what the pass may change, read as raw XML (review, 21 Nov)", () => {
  /** A sheet's cells with every style index taken out: what must be byte-identical before and after. */
  const bare = (xml: string) =>
    (/<sheetData\b[\s\S]*<\/sheetData>|<sheetData\/>/.exec(xml)?.[0] ?? "").replace(
      /<c\b[^>]*>/g,
      (t) => t.replace(/\ss="\d+"/, "")
    );

  it.each([
    "delivery-openpyxl.xlsx",
    "model-openpyxl.xlsx",
    "model-openpyxl-ties.xlsx",
    "model-xlsxwriter.xlsx",
    "model-xlsxwriter-ties.xlsx",
  ])("%s: every cell's formula, value and type, and the shared strings, byte for byte", (name) => {
    const raw = fixture(name);
    const out = polishWorkbook(raw).bytes;
    const a = partsOf(raw);
    const b = partsOf(out);
    const sheets = Object.keys(a).filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
    expect(sheets.length).toBeGreaterThan(0);
    for (const n of sheets) expect(bare(partText(out, n)), n).toBe(bare(partText(raw, n)));
    if (a["xl/sharedStrings.xml"])
      expect(b["xl/sharedStrings.xml"]).toEqual(a["xl/sharedStrings.xml"]);
    expect(polishedSame(raw, out)).toBe(true);
  });
});

describe("a workbook too big for the pass (review, 21 Nov)", () => {
  it("is left exactly as it was, and says why", () => {
    const p = polishWorkbook(before, { maxCells: 10 });
    expect(p.bytes).toBe(before);
    expect(p.skipped).toMatch(/cells/);
    expect(MAX_CELLS).toBeGreaterThanOrEqual(100_000);
  });
});
