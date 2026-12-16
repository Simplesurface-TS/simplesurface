import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  computeValues,
  parseCellRef,
  sheetsOf,
  readParts,
  stampValues,
  writeTies,
  type TieEntry,
  type TiesWords,
} from "../index.js";
import { cellXml, fixture, partText, partsOf } from "./helpers.js";

const WORDS: TiesWords = {
  what: "What",
  ours: "Ours",
  source: "Source",
  difference: "Difference",
  unit: "Unit",
  period: "Period",
  quote: "Quote",
  none: "The inputs state no totals, so there is nothing to tie.",
};

/** The model's stated_totals.json for the fixture model: base revenue, tied to the model's own copy of it. */
const DECLARED: TieEntry[] = [
  {
    what: "Base revenue FY2025",
    value: 1250000,
    unit: "USD",
    period: "FY2025",
    quote: "Revenue 1,250,000",
    cell: "'Model'!$B$11",
  },
];

const tiesPart = (bytes: Uint8Array) => {
  const s = sheetsOf(readParts(bytes)).find((x) => x.name === "Ties");
  if (!s) throw new Error("no Ties sheet");
  return partText(bytes, s.part);
};

describe("writeTies: the Ties sheet, written by code from the declared totals", () => {
  it("adds a Ties sheet whose rows tie to the engine's values once computed and stamped", async () => {
    const original = fixture("model-openpyxl.xlsx");
    const t = writeTies(original, DECLARED, WORDS);
    expect(t.action).toBe("added");
    expect(t.rows).toBe(1);
    expect(t.problems).toEqual([]);
    // The last tab, so no sheet index a defined name holds moves.
    expect(sheetsOf(readParts(t.bytes)).map((s) => s.name)).toEqual([
      "Inputs",
      "Scenarios",
      "Model",
      "Facts",
      "Sources",
      "Ties",
    ]);
    const xml = tiesPart(t.bytes);
    expect(cellXml(xml, "B2")).toMatch(/<f>'Model'!B11<\/f>/);
    expect(cellXml(xml, "C2")).toMatch(/<v>1250000<\/v>/);
    expect(cellXml(xml, "D2")).toMatch(/<f>B2-C2<\/f>/);
    expect(xml).toContain("Revenue 1,250,000");
    // Computed by the engine and stamped like every other formula: Ours = Source, Difference 0.
    const computed = await computeValues(t.bytes);
    expect(computed.ok).toBe(true);
    if (!computed.ok) return;
    expect(computed.values.Ties).toEqual({ B2: 1250000, D2: 0 });
    const stamped = tiesPart(stampValues(t.bytes, computed.values).bytes);
    expect(cellXml(stamped, "B2")).toMatch(/<v>1250000<\/v>/);
    expect(cellXml(stamped, "D2")).toMatch(/<v>0<\/v>/);
  });

  it("changes only the workbook's sheet list, its relationships and content types; every other part stays", () => {
    const original = fixture("model-openpyxl.xlsx");
    const t = writeTies(original, DECLARED, WORDS);
    const a = partsOf(original);
    const b = partsOf(t.bytes);
    const changed = Object.keys(a).filter(
      (n) => Buffer.compare(Buffer.from(a[n]), Buffer.from(b[n])) !== 0
    );
    expect(changed.sort()).toEqual(
      ["[Content_Types].xml", "xl/_rels/workbook.xml.rels", "xl/workbook.xml"].sort()
    );
    expect(Object.keys(b).filter((n) => !a[n])).toEqual(["xl/worksheets/sheet6.xml"]);
  });

  it("writes a can't-tie row, and tells the model about a total with no cell or a cell not in the workbook", () => {
    const t = writeTies(
      fixture("model-openpyxl.xlsx"),
      [
        { what: "Total income", value: 393276, cant_tie: "the PDF text is garbled around it" },
        { what: "Opex FY2025", value: 387500 },
        { what: "EBIT FY2026", value: 359437.5, cell: "Income!B7" },
        { what: "no figure", value: "n/a" },
      ],
      WORDS
    );
    expect(t.rows).toBe(3);
    const xml = tiesPart(t.bytes);
    expect(cellXml(xml, "B2")).toContain("can't tie: the PDF text is garbled around it");
    expect(cellXml(xml, "C2")).toMatch(/<v>393276<\/v>/);
    expect(cellXml(xml, "D2")).toBeNull();
    // A total with no usable cell still stands in Source, so the checks see it was declared.
    expect(cellXml(xml, "B3")).toBeNull();
    expect(cellXml(xml, "C3")).toMatch(/<v>387500<\/v>/);
    expect(t.problems).toEqual([
      { kind: "no_cell", what: "Opex FY2025" },
      {
        kind: "bad_cell",
        what: "EBIT FY2026",
        cell: "Income!B7",
        sheets: ["Inputs", "Scenarios", "Model", "Facts", "Sources"],
      },
    ]);
  });

  it("says in one line that nothing is stated when the inputs state no totals", () => {
    const t = writeTies(fixture("model-openpyxl.xlsx"), [], WORDS);
    expect(t.action).toBe("added");
    expect(t.rows).toBe(0);
    expect(tiesPart(t.bytes)).toContain(WORDS.none);
  });

  it("writes nothing without a declaration (the box's check asks for stated_totals.json)", () => {
    const original = fixture("model-openpyxl.xlsx");
    const t = writeTies(original, null, WORDS);
    expect(t.action).toBe("kept");
    expect(t.bytes).toBe(original);
  });

  it("keeps a Ties sheet the script filled itself, byte for byte", () => {
    const original = fixture("model-openpyxl-ties.xlsx");
    const t = writeTies(original, DECLARED, WORDS);
    expect(t.action).toBe("kept");
    expect(t.bytes).toBe(original);
  });

  it("fills a Ties sheet the script left with only its header", () => {
    const withTies = fixture("model-xlsxwriter-ties.xlsx");
    // Strip the model's rows below the header, as a script that wrote the header and nothing else would leave it.
    const parts = readParts(withTies);
    const ties = sheetsOf(parts).find((s) => s.name === "Ties")!;
    const xml = new TextDecoder().decode(parts.get(ties.part)!);
    const headerOnly = xml.replace(/<row r="2"[\s\S]*?<\/row>/, "");
    parts.set(ties.part, new TextEncoder().encode(headerOnly));
    const t = writeTies(zipSync(Object.fromEntries(parts)), DECLARED, WORDS);
    expect(t.action).toBe("replaced");
    expect(sheetsOf(readParts(t.bytes)).filter((s) => s.name === "Ties")).toHaveLength(1);
    expect(cellXml(tiesPart(t.bytes), "B2")).toMatch(/<f>'Model'!B11<\/f>/);
  });
});

describe("parseCellRef", () => {
  it("reads one cell on one sheet, quoted or not, with or without $", () => {
    expect(parseCellRef("Model!D10")).toEqual({ sheet: "Model", cell: "D10" });
    expect(parseCellRef("='P&L'!$c$12")).toEqual({ sheet: "P&L", cell: "C12" });
    expect(parseCellRef("'Analyst''s view'!B2")).toEqual({ sheet: "Analyst's view", cell: "B2" });
    expect(parseCellRef("Model!D10:D12")).toBeNull();
    expect(parseCellRef("D10")).toBeNull();
    expect(parseCellRef("Model!")).toBeNull();
  });
});
