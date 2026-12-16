import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { readData } from "../data.js";
import { MAX_PASSAGES_PER_FILE, PASSAGE_CHARS } from "../types.js";
import type { FileReading } from "../types.js";

const bytes = (s: string) => strToU8(s);
const file = (name: string, data: Uint8Array | string, mimeType = "application/octet-stream") => ({
  name,
  mimeType,
  bytes: typeof data === "string" ? bytes(data) : data,
});
const ok = (r: FileReading) => {
  if (!r.ok) throw new Error(`expected a reading, got: ${r.reason}`);
  return r;
};

// ── xlsx fixtures: an .xlsx is a zip of small XML parts ──

type SheetSpec = { name: string; xml: string };
const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

const sheetXml = (rows: string) =>
  `<?xml version="1.0"?><worksheet ${NS}><sheetData>${rows}</sheetData></worksheet>`;
/** `cells` per row as [ref, attrs, inner] kept short: `c("A1", "s", 0)` style helpers below. */
const str = (ref: string, index: number) => `<c r="${ref}" t="s"><v>${index}</v></c>`;
const n = (ref: string, v: string | number, style?: number) =>
  `<c r="${ref}"${style === undefined ? "" : ` s="${style}"`}><v>${v}</v></c>`;
const row = (r: number, ...cells: string[]) => `<row r="${r}">${cells.join("")}</row>`;

function xlsx(
  sheets: SheetSpec[],
  opts: {
    strings?: string[];
    withStyles?: boolean;
    date1904?: boolean;
    extraSheetRel?: boolean;
  } = {}
): Uint8Array {
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": bytes(
      '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'
    ),
    "xl/workbook.xml": bytes(
      `<?xml version="1.0"?><workbook ${NS} xmlns:r="${REL_NS}">${opts.date1904 ? '<workbookPr date1904="1"/>' : ""}<sheets>${sheets
        .map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
        .join("")}</sheets></workbook>`
    ),
    "xl/_rels/workbook.xml.rels": bytes(
      `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
        .map(
          (_s, i) =>
            `<Relationship Id="rId${i + 1}" Type="${REL_NS}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
        )
        .join("")}</Relationships>`
    ),
  };
  sheets.forEach((s, i) => (files[`xl/worksheets/sheet${i + 1}.xml`] = bytes(s.xml)));
  if (opts.strings) {
    files["xl/sharedStrings.xml"] = bytes(
      `<?xml version="1.0"?><sst ${NS}>${opts.strings.map((t) => `<si><t>${t}</t></si>`).join("")}</sst>`
    );
  }
  if (opts.withStyles) {
    // style 0 general, 1 built-in date (14), 2 month-year (custom), 3 date and time (custom), 4 percent (not a date)
    files["xl/styles.xml"] = bytes(
      `<?xml version="1.0"?><styleSheet ${NS}><numFmts count="2"><numFmt numFmtId="164" formatCode="mmm\\-yy"/><numFmt numFmtId="165" formatCode="yyyy\\-mm\\-dd\\ hh:mm"/></numFmts><cellXfs count="5"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/><xf numFmtId="9"/></cellXfs></styleSheet>`
    );
  }
  return zipSync(files);
}

describe("readData: Excel", () => {
  const workbook = () =>
    xlsx(
      [
        {
          name: "Revenue",
          xml: sheetXml(
            [
              row(1, str("A1", 0), str("B1", 1), str("C1", 2), str("E1", 3)),
              row(2, str("A2", 4), n("B2", "1234567.891"), n("C2", 45382, 1), n("E2", 0.1, 4)),
              row(3), // blank row: skipped
              row(
                4,
                str("A4", 5),
                n("B4", "0.1"),
                n("C4", 45292, 2),
                `<c r="E4" t="b"><v>1</v></c>`
              ),
              row(
                5,
                str("A5", 6),
                `<c r="B5"><f>SUM(B2:B4)</f><v>1234568.0</v></c>`,
                n("C5", 45382.5, 3)
              ),
              row(
                6,
                str("A6", 7),
                `<c r="B6"><f>NOW()</f></c>`,
                `<c r="C6" t="inlineStr"><is><r><t>in</t></r><r><t>line</t></r></is></c>`
              ),
            ].join("")
          ),
        },
        {
          name: "Q&amp;A Notes",
          xml: sheetXml(
            [row(1, str("A1", 8), str("B1", 9)), row(2, str("A2", 10), str("B2", 11))].join("")
          ),
        },
      ],
      {
        strings: [
          "Region",
          "Revenue",
          "Closed",
          "Flag",
          "North",
          "South | East",
          "Total",
          "Pending",
          "Question",
          "Answer",
          "Why",
          "Because",
        ],
        withStyles: true,
      }
    );

  it("reads every sheet in tab order as markdown tables with exact numbers, dates and no blank rows or columns", async () => {
    const r = ok(await readData(file("Revenue 2024.xlsx", workbook())));
    expect(r.passages).toHaveLength(2);
    const [rev, qa] = r.passages;
    expect(rev.startsWith("Sheet Revenue, rows 1–6:\n")).toBe(true);
    const lines = rev.split("\n");
    expect(lines[1]).toBe("| Region | Revenue | Closed | Flag |"); // column D is empty throughout, so it is left out
    expect(lines[2]).toBe("| --- | --- | --- | --- |");
    expect(lines).toContain("| North | 1234567.891 | 2024-03-31 | 0.1 |"); // percent style is not a date; number as stored
    expect(lines).toContain("| South \\| East | 0.1 | 2024-01 | TRUE |"); // month-year format, pipe escaped
    expect(lines).toContain("| Total | 1234568.0 | 2024-03-31 12:00 |  |"); // formula: the saved result, never evaluated
    expect(lines).toContain("| Pending |  | inline |  |"); // formula with no saved result stays blank; inline string
    expect(lines.filter((l) => l.startsWith("|"))).toHaveLength(2 + 4); // header + separator + 4 data rows
    expect(qa).toBe(
      "Sheet Q&A Notes, rows 1–2:\n| Question | Answer |\n| --- | --- |\n| Why | Because |"
    );
    expect(r.note).toBe("1 formula has no saved result in the file and shows as blank.");
  });

  it("reads the same workbook when the name has no extension but the type says spreadsheet", async () => {
    const r = ok(
      await readData(
        file(
          "export",
          workbook(),
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        )
      )
    );
    expect(r.passages).toHaveLength(2);
  });

  it("counts dates from 1904 when the workbook says so", async () => {
    const r = ok(
      await readData(
        file(
          "d.xlsx",
          xlsx([{ name: "S", xml: sheetXml(row(1, str("A1", 0)) + row(2, n("A2", 0, 1))) }], {
            strings: ["When"],
            withStyles: true,
            date1904: true,
          })
        )
      )
    );
    expect(r.passages[0]).toContain("| 1904-01-01 |");
  });

  it("keeps every sheet's first rows when a big sheet comes first, and says what was not read", async () => {
    const big = Array.from({ length: 5000 }, (_, i) =>
      row(i + 2, n(`A${i + 2}`, i), n(`B${i + 2}`, i * 3))
    ).join("");
    const small = () => sheetXml(row(1, str("A1", 0)) + row(2, str("A2", 1)));
    const wb = xlsx(
      [
        { name: "Big", xml: sheetXml(row(1, str("A1", 2), str("B1", 3)) + big) },
        { name: "Summary", xml: small() },
        { name: "Notes", xml: small() },
      ],
      { strings: ["Total", "42", "ID", "Triple"] }
    );
    const r = ok(await readData(file("big.xlsx", wb)));
    expect(r.passages.length).toBe(MAX_PASSAGES_PER_FILE);
    expect(r.passages.filter((p) => p.startsWith("Sheet Summary, row")).length).toBe(1);
    expect(r.passages.filter((p) => p.startsWith("Sheet Notes, row")).length).toBe(1);
    const bigPassages = r.passages.filter((p) => p.startsWith("Sheet Big,"));
    expect(bigPassages).toHaveLength(MAX_PASSAGES_PER_FILE - 2);
    for (const p of bigPassages) {
      expect(p.length).toBeLessThanOrEqual(PASSAGE_CHARS);
      expect(p.split("\n")[1]).toBe("| ID | Triple |"); // header repeated in every passage
    }
    expect(r.note).toMatch(/^Read rows 1–[\d,]+ of 5,001 in sheet Big\.$/);
  });

  it("says how many sheets were left out when a workbook has more than the budget can hold", async () => {
    const sheets = Array.from({ length: MAX_PASSAGES_PER_FILE + 5 }, (_, i) => ({
      name: `S${i + 1}`,
      xml: sheetXml(row(1, str("A1", 0)) + row(2, n("A2", i))),
    }));
    const r = ok(await readData(file("many.xlsx", xlsx(sheets, { strings: ["Value"] }))));
    expect(r.passages).toHaveLength(MAX_PASSAGES_PER_FILE);
    expect(r.passages[0].startsWith("Sheet S1, rows 1–2:")).toBe(true);
    expect(r.note).toBe("5 more sheets not read.");
  });

  it(
    "reads a sheet in part when it is far bigger than Moe will unpack, and says so",
    { timeout: 60_000 },
    async () => {
      // ~200,000 rows of XML is well over the 8 MB cap but zips small.
      const rows = Array.from({ length: 200_000 }, (_, i) => row(i + 1, n(`A${i + 1}`, i))).join(
        ""
      );
      const r = ok(
        await readData(file("huge.xlsx", xlsx([{ name: "Huge", xml: sheetXml(rows) }])))
      );
      expect(r.passages).toHaveLength(MAX_PASSAGES_PER_FILE);
      expect(r.passages[0].startsWith("Sheet Huge, rows 1–")).toBe(true);
      expect(r.note).toMatch(/^Read rows 1–[\d,]+ of more than [\d,]+ in sheet Huge\.$/);
    }
  );

  it("writes a row too long for a table passage as Column: value pairs, split under the limit", async () => {
    const long = "word ".repeat(600).trim();
    const wb = xlsx(
      [
        {
          name: "Comments",
          xml: sheetXml(row(1, str("A1", 0), str("B1", 1)) + row(2, n("A2", 7), str("B2", 2))),
        },
      ],
      { strings: ["Id", "Comment", long] }
    );
    const r = ok(await readData(file("c.xlsx", wb)));
    expect(r.passages.length).toBeGreaterThan(1);
    for (const p of r.passages) expect(p.length).toBeLessThanOrEqual(PASSAGE_CHARS);
    expect(r.passages[0].startsWith("Sheet Comments, row 2: Id: 7; Comment: word word")).toBe(true);
  });

  it("explains a password-protected, old-format, damaged or empty workbook in plain words", async () => {
    const ole = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]);
    const locked = await readData(file("locked.xlsx", ole));
    expect(locked).toEqual({ ok: false, reason: expect.stringContaining("password-protected") });
    const old = await readData(file("old.xls", ole));
    expect(old).toEqual({ ok: false, reason: expect.stringContaining("old .xls file") });
    const garbage = await readData(
      file(
        "junk.xlsx",
        Uint8Array.from({ length: 300 }, (_, i) => (i * 37 + 11) % 251)
      )
    );
    expect(garbage).toEqual({ ok: false, reason: expect.stringContaining("damaged") });
    const notExcel = await readData(file("zip.xlsx", zipSync({ "a.txt": bytes("hi") })));
    expect(notExcel).toEqual({
      ok: false,
      reason: expect.stringContaining("doesn't look like an XLSX workbook"),
    });
    const empty = await readData(file("empty.xlsx", xlsx([{ name: "S", xml: sheetXml(row(1)) }])));
    expect(empty).toEqual({ ok: false, reason: "This workbook has no data in it." });
    expect(await readData(file("zero.xlsx", new Uint8Array()))).toEqual({
      ok: false,
      reason: "This file is empty.",
    });
  });
});

describe("readData: CSV and TSV", () => {
  it("reads quoted commas, doubled quotes and line breaks inside quotes, a BOM and Windows line endings", async () => {
    const csv =
      '﻿Name,Note,Amount\r\n"Acme, Inc.","She said ""hello""\nand left",1500.50\r\n\r\nBeta,plain,007\r\n';
    const r = ok(await readData(file("deals.csv", csv, "text/csv")));
    expect(r.passages).toEqual([
      [
        "Rows 1–4:",
        "| Name | Note | Amount |",
        "| --- | --- | --- |",
        '| Acme, Inc. | She said "hello" and left | 1500.50 |',
        "| Beta | plain | 007 |",
      ].join("\n"),
    ]);
    expect(r.note).toBeUndefined();
  });

  it("reads a TSV, a semicolon CSV and an empty column or row once", async () => {
    const tsv = ok(await readData(file("t.tsv", "a\t\tc\n1\t\t3\n\t\t\n4\t\t6\n")));
    expect(tsv.passages).toEqual(["Rows 1–4:\n| a | c |\n| --- | --- |\n| 1 | 3 |\n| 4 | 6 |"]);
    const semi = ok(await readData(file("eu.csv", "Land;Umsatz\nDeutschland;1.234,5\n")));
    expect(semi.passages[0]).toContain("| Deutschland | 1.234,5 |");
  });

  it("reads a Windows-1252 file with accents", async () => {
    const r = ok(
      await readData(
        file("cafe.csv", new Uint8Array([0x4e, 0x61, 0x6d, 0x65, 0x0a, 0x43, 0x61, 0x66, 0xe9]))
      )
    );
    expect(r.passages[0]).toContain("| Café |");
  });

  it("caps a big file at the passage limit, repeats the header in each passage and says what was read", async () => {
    const lines = ["id,customer,amount"];
    for (let i = 1; i <= 12_000; i++) lines.push(`${i},Customer ${i},${(i * 1.1).toFixed(2)}`);
    const r = ok(await readData(file("big.csv", lines.join("\n"))));
    expect(r.passages).toHaveLength(MAX_PASSAGES_PER_FILE);
    let previousLast = 0;
    for (const p of r.passages) {
      expect(p.length).toBeLessThanOrEqual(PASSAGE_CHARS);
      const [label, header, sep] = p.split("\n");
      expect(header).toBe("| id | customer | amount |");
      expect(sep).toBe("| --- | --- | --- |");
      const m = /^Rows (\d+)–(\d+):$/.exec(label);
      expect(m).not.toBeNull();
      if (previousLast) expect(Number(m![1])).toBe(previousLast + 1); // no row skipped or repeated
      previousLast = Number(m![2]);
    }
    expect(r.note).toBe(`Read rows 1–${previousLast.toLocaleString("en-US")} of 12,001.`);
  });

  it("reports an empty file and a file with only blank lines in plain words", async () => {
    expect(await readData(file("e.csv", ""))).toEqual({ ok: false, reason: "This file is empty." });
    expect(await readData(file("b.csv", "\n\n  \n"))).toEqual({
      ok: false,
      reason: "This file is empty.",
    });
    expect(await readData(file("c.csv", ",,\n,,\n"))).toEqual({
      ok: false,
      reason: "This file has no data in it.",
    });
  });
});

describe("readData: JSON", () => {
  it("turns an array of flat objects into a table, keeping numbers as written", async () => {
    const json =
      '[{"id":1,"name":"Acme","price":0.10,"big":12345678901234567890},{"id":2,"name":"Beta","active":true,"note":null}]';
    const r = ok(await readData(file("items.json", json, "application/json")));
    expect(r.passages).toEqual([
      [
        "Rows 1–2:",
        "| id | name | price | big | active | note |",
        "| --- | --- | --- | --- | --- | --- |",
        "| 1 | Acme | 0.10 | 12345678901234567890 |  |  |",
        "| 2 | Beta |  |  | true |  |",
      ].join("\n"),
    ]);
  });

  it("pretty-prints anything else and splits it into passages", async () => {
    const r = ok(await readData(file("cfg.json", '{"a":{"b":[1,2.50,{"c":"d"}]},"e":"f"}')));
    expect(r.passages).toHaveLength(1);
    expect(r.passages[0]).toContain('"b": [\n      1,\n      2.50,');
    const nested = ok(await readData(file("nested.json", '[{"id":1,"tags":["x"]}]')));
    expect(nested.passages[0]).toContain('"tags": [');
  });

  it("caps a very long JSON text and says how much was read", async () => {
    const json = JSON.stringify({
      rows: Array.from({ length: 5000 }, (_, i) => ({ i, v: [i, i * 2] })),
    });
    const r = ok(await readData(file("long.json", json)));
    expect(r.passages).toHaveLength(MAX_PASSAGES_PER_FILE);
    expect(r.note).toMatch(/^Read the first [\d,]+ of [\d,]+ characters of this JSON file\.$/);
  });

  it("says plainly when the JSON is broken or empty", async () => {
    expect(await readData(file("bad.json", '{"a": '))).toEqual({
      ok: false,
      reason: "This file isn't valid JSON, so Moe couldn't read it.",
    });
    expect(await readData(file("none.json", "[]"))).toEqual({
      ok: false,
      reason: "This JSON file is empty.",
    });
  });
});

describe("readData: other", () => {
  it("never throws on bytes that are not a data file", async () => {
    const noise = Uint8Array.from({ length: 2000 }, (_, i) => (i * 131 + 7) % 256);
    for (const name of ["noise.xlsx", "noise.json", "noise.bin"]) {
      const r = await readData(file(name, noise));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).not.toMatch(/Error|undefined|stack/);
    }
  });
});
