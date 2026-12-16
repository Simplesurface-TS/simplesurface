/**
 * A sheet's data validation through the engine's re-write (walk 18 Nov, round 2: the maker put "whole number 1 to 3" on
 * the scenario cell Inputs!B2, and Moe could then change nothing in the file), and where the Inputs sheet's provenance
 * column puts its header and the scenario switch's line.
 */
import { strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  declaredInputs,
  keepValidations,
  readCells,
  readParts,
  sheetsOf,
  writeSources,
} from "../index.js";
import { fixture, partText } from "./helpers.js";

const RULE =
  '<dataValidations count="1"><dataValidation type="whole" allowBlank="1" showErrorMessage="1" sqref="B2">' +
  "<formula1>1</formula1><formula2>3</formula2></dataValidation></dataValidations>";

/** A two-sheet workbook; Inputs holds `rule` (or none) after its sheetData. */
function book(rule: string, inputsTail = ""): Uint8Array {
  const sheet = (data: string, tail = "") =>
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${data}</sheetData>${tail}</worksheet>`;
  return zipSync({
    "[Content_Types].xml": strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>'
    ),
    "xl/workbook.xml": strToU8(
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
        '<sheet name="Inputs" sheetId="1" r:id="rId1"/><sheet name="Model" sheetId="2" r:id="rId2"/></sheets></workbook>'
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>' +
        "</Relationships>"
    ),
    "xl/worksheets/sheet1.xml": strToU8(
      sheet(
        '<row r="1"><c r="A1" t="inlineStr"><is><t>Input</t></is></c><c r="B1" t="inlineStr"><is><t>Low</t></is></c><c r="C1" t="inlineStr"><is><t>Base</t></is></c></row>' +
          '<row r="2"><c r="A2" t="inlineStr"><is><t>Scenario (1 Low, 2 Base, 3 High)</t></is></c><c r="B2"><v>2</v></c></row>' +
          '<row r="3"><c r="A3" t="inlineStr"><is><t>Growth</t></is></c><c r="B3"><v>0.05</v></c><c r="C3"><v>0.1</v></c></row>',
        `${rule}${inputsTail}`
      )
    ),
    "xl/worksheets/sheet2.xml": strToU8(sheet('<row r="1"><c r="A1"><v>1</v></c></row>')),
  });
}

const inputsXml = (bytes: Uint8Array) => partText(bytes, "xl/worksheets/sheet1.xml");

describe("keepValidations: a sheet's rules kept through the engine's re-write", () => {
  it("puts the rule back on the sheet the engine wrote without it, in its place before pageMargins", () => {
    const before = book(
      RULE,
      '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>'
    );
    // The engine's output: the same sheets, no rule (IronCalc does not write dataValidations back).
    const after = book(
      "",
      '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>'
    );
    const kept = inputsXml(keepValidations(before, after));
    expect(kept).toContain('sqref="B2"');
    expect(kept.indexOf("<dataValidations")).toBeGreaterThan(kept.indexOf("</sheetData>"));
    expect(kept.indexOf("<dataValidations")).toBeLessThan(kept.indexOf("<pageMargins"));
    // A data validation is no longer something a re-write would lose.
    expect(readCells(before).wouldLose).toEqual([]);
  });

  it("moves the rule down with rows inserted above it, and leaves a file with no rules as it is", () => {
    const before = book(RULE);
    const after = book("");
    const moved = inputsXml(
      keepValidations(before, after, [{ sheet: "Inputs", before: 2, count: 2 }])
    );
    expect(moved).toContain('sqref="B4"');
    // Rows inserted on another sheet move nothing.
    expect(
      inputsXml(keepValidations(before, after, [{ sheet: "Model", before: 1, count: 3 }]))
    ).toContain('sqref="B2"');
    const none = book("");
    expect(keepValidations(none, after)).toBe(after);
  });

  it("names the cells of a rule it cannot keep (one in the sheet's extension list)", () => {
    const ext =
      '<extLst><ext uri="{CCE6A557-97BC-4b89-ADB6-D9C93CAAB3DF}" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main">' +
      '<x14:dataValidations count="1" xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main"><x14:dataValidation type="list">' +
      "<x14:formula1><xm:f>Model!$A$1:$A$3</xm:f></x14:formula1><xm:sqref>C3</xm:sqref></x14:dataValidation></x14:dataValidations></ext></extLst>";
    expect(readCells(book("", ext)).wouldLose).toEqual(["a dropdown on Inputs!C3"]);
  });
});

describe("the Inputs sheet's provenance column", () => {
  it("puts its header on row 1 (not on the switch's row), and gives the switch its own line", () => {
    const bytes = book(RULE);
    const names = sheetsOf(readParts(bytes)).map((s) => s.name);
    const { inputs } = declaredInputs(
      [
        { cell: "'Inputs'!B2", label: "Scenario", basis: "assumption", switch: true },
        { cell: "'Inputs'!B3", label: "Growth, low", basis: "assumption" },
        { cell: "'Inputs'!C3", label: "Growth, base", basis: "assumption" },
      ],
      names
    );
    const out = writeSources(bytes, inputs, {
      id: "Id",
      kind: "Kind",
      input: "Input",
      value: "Value",
      source: "Source",
      where: "Where",
      quote: "Quote",
      kind_source: "Source",
      kind_analyst: "Your assumption",
      kind_assumption: "Moe's assumption",
      kind_switch: "Your scenario switch",
      none: "none",
      link: "Link",
      read: "Sources read",
      provenance: "Whose / source",
    });
    const book2 = readCells(out.bytes);
    const inputsSheet = book2.sheets.find((s) => s.name === "Inputs")!;
    expect(inputsSheet.cells.get("D1")?.v).toBe("Whose / source");
    expect(inputsSheet.cells.get("D2")?.f).toContain("'Sources'!$B$2");
    const src = book2.sheets.find((s) => s.name === "Sources")!;
    expect(src.cells.get("B2")?.v).toBe("Your scenario switch");
    expect(src.cells.get("B3")?.v).toBe("Moe's assumption");
    // The rule the file held is untouched by code's own writes.
    expect(Object.keys(unzipSync(out.bytes))).toContain("xl/worksheets/sheet1.xml");
    expect(inputsXml(out.bytes)).toContain('sqref="B2"');
  });

  it("reads the phase 0 fixture's rule as kept, not lost", () => {
    expect(readCells(fixture("model-openpyxl.xlsx")).wouldLose).not.toContain("dropdown");
  });
});
