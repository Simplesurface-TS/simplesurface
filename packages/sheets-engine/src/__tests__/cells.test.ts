import { strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  besideRef,
  declaredInputs,
  insertRowsIn,
  readCells,
  refsOf,
  sheetsOf,
  readParts,
  writeSources,
} from "../index.js";
import { shiftFormula } from "../formula.js";
import { fixture } from "./helpers.js";

describe("refsOf: the references in a formula", () => {
  it("reads cells, ranges, quoted and bare sheets, and never inside a text", () => {
    const f = `=SUM('P&L'!$B$2:B9)*Inputs!C3+"A1"&D4`;
    const refs = refsOf(f);
    expect(refs.map((r) => [r.sheet, r.col, r.row, r.to?.row ?? null])).toEqual([
      ["P&L", 2, 2, 9],
      ["Inputs", 3, 3, null],
      [null, 4, 4, null],
    ]);
    expect(besideRef(f, refs[1]!)).toEqual({ before: "*", after: "+" });
  });

  it("does not take a function or a name for a cell", () => {
    expect(refsOf("=LOG10(B2)+Growth").map((r) => r.col)).toEqual([2]);
  });

  it("moves a shared formula's relative parts and keeps the absolute ones", () => {
    expect(shiftFormula("B3*(1+Inputs!$B$3)", 1, 0)).toBe("B4*(1+Inputs!$B$3)");
    expect(shiftFormula("SUM(B2:B4)", 0, 2)).toBe("SUM(D2:D4)");
  });

  it("moves a defined name's rows when rows are inserted above them, and grows a range across", () => {
    expect(insertRowsIn("Inputs!$B$4", "Inputs", 2, 1)).toBe("Inputs!$B$5");
    expect(insertRowsIn("Inputs!$B$1", "Inputs", 2, 1)).toBe("Inputs!$B$1");
    expect(insertRowsIn("Inputs!$B$1:$B$9", "Inputs", 2, 3)).toBe("Inputs!$B$1:$B$12");
    expect(insertRowsIn("Model!$B$4", "Inputs", 2, 1)).toBe("Model!$B$4");
  });
});

describe("readCells and writeSources", () => {
  it("reads formulas, saved values and what an engine re-write would drop", () => {
    const book = readCells(fixture("model-openpyxl.xlsx"));
    const model = book.sheets.find((s) => s.name === "Model")!;
    expect(model.cells.get("B3")?.f).toMatch(/Inputs!/);
    expect(book.names.length).toBeGreaterThan(0);
    expect(book.wouldLose).toEqual(expect.arrayContaining(["chart", "note"]));
    // A sheet's data validation is kept through a re-write (validations.ts), so it is not among them.
    expect(book.wouldLose.some((k) => /dropdown/.test(k))).toBe(false);
  });

  it("expands a shared formula to each cell's own text", () => {
    const parts = unzipSync(fixture("model-openpyxl.xlsx"));
    const sheet = sheetsOf(readParts(fixture("model-openpyxl.xlsx"))).find(
      (s) => s.name === "Model"
    )!;
    parts[sheet.part] = strToU8(
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
        `<row r="1"><c r="A1"><v>1</v></c><c r="B1"><f t="shared" ref="B1:B3" si="0">A1*2</f><v>2</v></c></row>` +
        `<row r="2"><c r="A2"><v>2</v></c><c r="B2"><f t="shared" si="0"/><v>4</v></c></row>` +
        `</sheetData></worksheet>`
    );
    const model = readCells(zipSync(parts)).sheets.find((s) => s.name === "Model")!;
    expect(model.cells.get("B2")).toMatchObject({ f: "A2*2", v: 4 });
  });

  it("writes a Sources row per declared input, its value a live link to the cell", () => {
    const bytes = fixture("model-openpyxl.xlsx");
    const names = sheetsOf(readParts(bytes)).map((s) => s.name);
    const { inputs, problems } = declaredInputs(
      [
        {
          cell: "'Inputs'!B2",
          label: "Base revenue",
          basis: "source",
          source: "Annual report",
          quote: "Revenue 1,250,000",
        },
        { cell: "Inputs!B5", label: "Opex", basis: "assumption" },
        { cell: "Nowhere!B2", label: "Lost", basis: "source" },
        { cell: "Inputs!B6", label: "Mystery", basis: "guess" },
      ],
      names
    );
    expect(problems.map((p) => p.kind)).toEqual(["bad_cell", "bad_basis"]);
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
      none: "none",
      link: "Link",
      read: "Sources read",
      provenance: "Whose",
    });
    const src = readCells(out.bytes).sheets.find((s) => s.name === "Sources")!;
    expect(src.cells.get("D2")?.f).toBe("'Inputs'!B2");
    expect(src.cells.get("A3")?.v).toBe("A1");
    expect(src.cells.get("B3")?.v).toBe("Moe's assumption");
  });
});
