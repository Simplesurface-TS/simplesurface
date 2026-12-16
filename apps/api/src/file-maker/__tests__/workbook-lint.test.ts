/**
 * The analyst's workbook read by code before it is handed over (walk 11 Nov, Atlas Copco 5-year model): empty inputs,
 * a sum over nothing, our file names in the Source column, a Notes sheet. Real .xlsx parts, built here.
 */
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { leftOutOf, lintWorkbook, readCells } from "../workbook-lint.js";
import { xlsx } from "./xlsx-fixture.js";

/** The walk's workbook, as it came out. */
const ATLAS = xlsx([
  {
    name: "Inputs",
    rows: [
      ["Item", "Value", "Unit", "Source", "Notes"],
      ["Revenue 2024", 176771, "MSEK", "source-1.txt", "Atlas Copco Annual Report 2024, page 3"],
      ["Compressor Technique revenue 2024", null, "MSEK", "source-1.txt", "page 20"],
      ["Vacuum Technique revenue 2024", null, "MSEK", "source-1.txt", "page 23"],
      ["Total revenue (sum of segments)", { f: "=SUM(B3:B4)" }, "MSEK", null, null],
      ["Growth, base", 0.05, "%", "Assumption", "Moe's own"],
    ],
  },
  {
    name: "Model",
    rows: [
      ["Year", "Revenue"],
      [2025, { f: "=Inputs!B2*(1+Inputs!B6)" }],
    ],
  },
  {
    name: "Ties",
    rows: [
      ["What", "Ours", "Source", "Difference"],
      ["Revenue 2024", { f: "=Inputs!B5" }, { f: "=Inputs!B2" }, { f: "=B2-C2" }],
    ],
  },
  {
    name: "Sources",
    rows: [
      ["#", "Title", "Link"],
      [1, "Atlas_Copco_Annual_Report_2024.pdf", "document://bf4d48a9-0000-4000-8000-000000000000"],
      [2, "answer.md", "/work/in/answer.md"],
    ],
  },
  { name: "Notes", rows: [["Some segment revenues not found; check source."]] },
]);

describe("lintWorkbook", () => {
  it("finds every fault the walk's workbook had", () => {
    const ps = lintWorkbook(ATLAS);
    const by = (check: string) => ps.filter((p) => p.check === check).map((p) => p.message);
    // Our names in cells: the box's input name, the chat answer, its path and our document address.
    const names = by("names").join("\n");
    expect(names).toContain('"source-1.txt"');
    expect(names).toContain('"answer.md"');
    expect(names).toContain('"/work/in"');
    expect(names).toContain('"document://…"');
    expect(names).not.toContain("bf4d48a9");
    expect(names).toMatch(/cite the source its \[n\] mark names/);
    // Our notes sheet.
    expect(by("notes_sheet")).toHaveLength(1);
    expect(by("notes_sheet")[0]).toContain('"Notes"');
    // The two empty inputs, by row label.
    expect(by("empty_inputs")[0]).toMatch(/2 input row\(s\) have no value/);
    expect(by("empty_inputs")[0]).toContain("Inputs!B3 (Compressor Technique revenue 2024)");
    // The sum over nothing, said where it is and what it reads.
    expect(by("empty_reads").join("\n")).toContain(
      "Inputs!B5 (Total revenue (sum of segments)) reads B3:B4, which is empty"
    );
    // The Ties row reads a formula (not empty): the fault is said once, at the sum.
    expect(by("empty_reads").some((m) => m.startsWith("Ties!"))).toBe(false);
  });

  it("passes a workbook with every figure found and its sources named as the analyst knows them", () => {
    const ok = xlsx([
      {
        name: "Inputs",
        rows: [
          ["Item", "Value", "Unit", "Source"],
          ["Compressor Technique revenue 2024", 78259, "MSEK", "Annual Report 2024.pdf, page 20"],
          ["Vacuum Technique revenue 2024", 40123, "MSEK", "Annual Report 2024.pdf, page 23"],
          ["Total", { f: "=SUM(B2:B3)" }, "MSEK", null],
          ["Section: growth", null, null, null],
          ["Growth", { f: '=IFERROR(B4/B2-1,"")' }, "%", null],
          ["Log", { f: "=LOG10(B2)" }, null, null],
        ],
      },
      {
        name: "Sources",
        rows: [
          ["#", "Title", "Link"],
          [1, "Annual Report 2024.pdf (pages 20, 23)", null],
          [2, "Q3 results", "https://example.com/q3"],
        ],
      },
    ]);
    expect(lintWorkbook(ok)).toEqual([]);
  });

  it("reads quoted sheet names and ranges on other sheets", () => {
    const wb = xlsx([
      {
        name: "P&L",
        rows: [
          ["Item", "2024"],
          ["Sales", null],
          ["Costs", null],
        ],
      },
      { name: "Calc", rows: [["Total", { f: "=SUM('P&L'!B2:B3)" }]] },
    ]);
    const ps = lintWorkbook(wb);
    expect(ps.map((p) => p.message).join("\n")).toContain("Calc!B1 (Total) reads P&L!B2:B3");
  });

  it("says nothing about bytes that are not a workbook (the box's checks speak for a broken file)", () => {
    expect(lintWorkbook(Buffer.from("PK fake"))).toEqual([]);
    expect(readCells(Buffer.from("not a zip"))).toBeNull();
  });
});

describe("leftOutOf", () => {
  it("reads what the script left out, without our names", () => {
    const files = [
      {
        name: "left_out.json",
        bytes: Buffer.from(
          JSON.stringify([
            { what: "Compressor Technique revenue 2023", why: "not found in source-1.txt" },
            { what: "" },
            "junk",
          ])
        ),
      },
    ];
    expect(leftOutOf(files)).toEqual([
      { what: "Compressor Technique revenue 2023", why: "not found in the source" },
    ]);
    expect(leftOutOf([{ name: "left_out.json", bytes: Buffer.from("{bad") }])).toEqual([]);
    expect(leftOutOf([])).toEqual([]);
  });
});

describe("lintWorkbook: what a client would see as unfinished", () => {
  it("a sheet still named Sheet1 (in any language Excel ships in) goes back to be named for what it holds", () => {
    const p = lintWorkbook(
      xlsx([
        {
          name: "Sheet1",
          rows: [
            ["Line", "FY2026"],
            ["Revenue", 10],
          ],
        },
        {
          name: "Feuil2",
          rows: [
            ["Line", "FY2026"],
            ["Cost", 4],
          ],
        },
        {
          name: "Revenue by region",
          rows: [
            ["Region", "Revenue"],
            ["EMEA", 1],
          ],
        },
      ])
    ).filter((x) => x.check === "sheet_names");
    expect(p).toHaveLength(1);
    expect(p[0]!.message).toMatch(
      /^"Sheet1", "Feuil2" are names a spreadsheet app gives a new sheet/
    );
    expect(p[0]!.message.split(" are names")[0]).toBe('"Sheet1", "Feuil2"');
  });

  it("an empty sheet goes back", () => {
    const p = lintWorkbook(
      xlsx([
        {
          name: "Model",
          rows: [
            ["Line", "FY2026"],
            ["Revenue", 10],
          ],
        },
        { name: "Charts", rows: [] },
      ])
    );
    expect(p.map((x) => x.check)).toEqual(["empty_sheet"]);
    expect(p[0]!.message).toContain('"Charts"');
  });

  it("a sheet that holds only a chart is not empty (review, 21 Nov)", () => {
    const parts = unzipSync(
      xlsx([
        {
          name: "Model",
          rows: [
            ["Line", "FY2026"],
            ["Revenue", 10],
          ],
        },
        { name: "Charts", rows: [] },
      ])
    );
    parts["xl/worksheets/sheet2.xml"] = strToU8(
      strFromU8(parts["xl/worksheets/sheet2.xml"]!).replace(
        "</worksheet>",
        '<drawing r:id="rId1"/></worksheet>'
      )
    );
    expect(lintWorkbook(zipSync(parts)).map((x) => x.check)).not.toContain("empty_sheet");
  });

  it("an error value typed in as text goes back; a computed one is the engine's to report", () => {
    const p = lintWorkbook(
      xlsx([
        {
          name: "P&L",
          rows: [
            ["Line", "FY2026"],
            ["Margin", "#DIV/0!"],
            ["Growth", { f: "=B2/0" }],
            ["Note", "#1 product line"],
          ],
        },
      ])
    ).filter((x) => x.check === "errors");
    expect(p).toHaveLength(1);
    expect(p[0]!.message).toMatch(/^'P&L'!B2 holds an error value typed in as text/);
  });

  it("a finished workbook raises none of these", () => {
    expect(
      lintWorkbook(
        xlsx([
          {
            name: "Model",
            rows: [
              ["Line", "FY2026"],
              ["Revenue", 10],
            ],
          },
        ])
      )
    ).toEqual([]);
  });
});
