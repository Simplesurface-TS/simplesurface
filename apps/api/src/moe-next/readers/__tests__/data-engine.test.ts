/**
 * Moe's reader and formula results (simplesheets phase 0): a workbook whose formulas have no saved result (openpyxl's
 * empty <v></v>) or a stand-in (xlsxwriter's 0, in a file that asks to be recalculated on open) is computed by the
 * sheets engine and read with true values; where the engine can't run, such results read as blank with a note,
 * never as a made-up figure. Fixtures: packages/sheets-engine/src/__tests__/fixtures (built as Moe's skill builds).
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { computeValues, stampValues } from "@simplesurface/sheets-engine";
import { EMPTY_SNAPSHOT, setSnapshot } from "../../../moe-content/store.js";
import { readData } from "../data.js";
import type { FileReading } from "../types.js";

const FIXTURES = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../../packages/sheets-engine/src/__tests__/fixtures"
);
const fixture = (name: string) => new Uint8Array(readFileSync(join(FIXTURES, name)));
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const ok = (r: FileReading) => {
  if (!r.ok) throw new Error(r.reason);
  return r;
};
const read = async (bytes: Uint8Array) =>
  ok(await readData({ name: "model.xlsx", mimeType: XLSX, bytes }));
const engineOff = () =>
  setSnapshot({
    version: 1,
    values: new Map([["setting:sheets.engine_values", 0]]),
    hashes: new Map([["setting:sheets.engine_values", "0"]]),
  });
/** The fixture with a styles part the engine panics on (its child dies; the reader carries on). */
const engineCantOpen = (name: string) => {
  const parts = unzipSync(fixture(name));
  parts["xl/styles.xml"] = strToU8(
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>'
  );
  return zipSync(parts);
};
const NET_INCOME = "| Net income | 269578.125 | 287100.703125 | 305762.24882812495 |";

afterEach(() => setSnapshot(EMPTY_SNAPSHOT));

describe("readData: a workbook's formula results", () => {
  it.each(["model-openpyxl.xlsx", "model-xlsxwriter.xlsx"])(
    "%s: the engine computes what the file lacks, and Moe reads true values",
    async (name) => {
      const r = await read(fixture(name));
      expect(r.passages.join("\n")).toContain(NET_INCOME);
      expect(r.note).toBeUndefined();
    }
  );

  it("an openpyxl model with the engine off: blank cells, and the note counts them (an empty <v></v> is no result)", async () => {
    engineOff();
    const r = await read(fixture("model-openpyxl.xlsx"));
    expect(r.passages.join("\n")).toContain("| Net income |");
    expect(r.passages.join("\n")).not.toContain("269578.125");
    expect(r.note).toBe("28 formulas have no saved result in the file and show as blank.");
  });

  it("an xlsxwriter model the engine can't open: no confident 0, and the note says the results can't be trusted", async () => {
    const r = await read(engineCantOpen("model-xlsxwriter.xlsx"));
    const all = r.passages.join("\n");
    expect(all).not.toMatch(/\| Net income \| 0 \|/);
    expect(r.note).toBe(
      "28 formulas' saved results can't be trusted (the file asks to be recalculated when it is opened and saves 0 for every formula) and show as blank."
    );
  });

  it("a recalculate-on-open file with real saved results, the engine unable to open it: read as saved", async () => {
    // A file computed elsewhere (Apache POI sets the same flag) keeps its own results when the engine can't help.
    const source = fixture("model-xlsxwriter.xlsx");
    const computed = await computeValues(source);
    if (!computed.ok) throw new Error(computed.why);
    const parts = unzipSync(stampValues(source, computed.values).bytes);
    const wb = strFromU8(parts["xl/workbook.xml"]);
    parts["xl/workbook.xml"] = strToU8(wb.replace("<calcPr ", '<calcPr fullCalcOnLoad="1" '));
    parts["xl/styles.xml"] = strToU8(
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>'
    );
    const r = await read(zipSync(parts));
    expect(r.passages.join("\n")).toContain(NET_INCOME);
    expect(r.note).toBeUndefined();
  });

  it("with the engine off, an xlsxwriter file is read as saved, as before phase 0", async () => {
    engineOff();
    const r = await read(fixture("model-xlsxwriter.xlsx"));
    expect(r.passages.join("\n")).toContain("| Net income | 0 | 0 | 0 |");
  });
});
