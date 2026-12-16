import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { strFromU8, unzipSync } from "fflate";

const HERE = dirname(fileURLToPath(import.meta.url));

/** A fixture built by fixtures/make_fixtures.py, the way Moe's xlsx skill builds a model. */
export const fixture = (name: string): Uint8Array =>
  new Uint8Array(readFileSync(join(HERE, "fixtures", name)));

export const partsOf = (bytes: Uint8Array): Record<string, Uint8Array> => unzipSync(bytes);
export const partText = (bytes: Uint8Array, name: string): string => {
  const p = partsOf(bytes)[name];
  if (!p) throw new Error(`no part ${name}`);
  return strFromU8(p);
};

/** One cell's XML in a sheet part ("B9"), or null. */
export function cellXml(sheetXml: string, ref: string): string | null {
  const m = new RegExp(`<c\\b[^>]*\\sr="${ref}"[^>]*?(?:/>|>[\\s\\S]*?</c>)`).exec(sheetXml);
  return m ? m[0] : null;
}

/** Every formula cell of a sheet part and its stored <v> (undefined when there is none). */
export function formulaCells(sheetXml: string): { ref: string; v: string | undefined }[] {
  const out: { ref: string; v: string | undefined }[] = [];
  for (const m of sheetXml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    if (!m[2] || !/<f\b/.test(m[2])) continue;
    out.push({
      ref: /\sr="([A-Z]+\d+)"/.exec(m[1])![1],
      v: /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(m[2])?.[1],
    });
  }
  return out;
}

/** The sheet parts of the fixtures (make_fixtures.py adds the sheets in this order). */
export const SHEET = {
  Inputs: "xl/worksheets/sheet1.xml",
  Scenarios: "xl/worksheets/sheet2.xml",
  Model: "xl/worksheets/sheet3.xml",
  Facts: "xl/worksheets/sheet4.xml",
} as const;

/**
 * Excel's own values for the model (study spike: 02-excel-groundtruth.json, Excel via COM, CalculateFull), for the
 * cells the study probed.
 */
export const EXCEL = {
  "Model!B2": 0.065,
  "Model!B3": 1331250,
  "Model!D3": 1509937.03125,
  "Model!B7": 359437.5,
  "Model!B9": 269578.125,
  "Model!D9": 305762.24882812495,
  "Model!B10": 4258968.28125,
} as const;
