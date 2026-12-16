// The sheets engine in the box: IronCalc (@ironcalc/nodejs 0.9.1, the version packages/sheets-engine pins; installed in
// /opt/node_modules by the Dockerfile). Loads one workbook (already normalised by engine.py), evaluates it, and writes
// every formula cell's computed value as JSON to <out.json> (a file, not stdout: the engine prints its own warnings
// there): {"formulas": 31, "values": {"<sheet>": {"B9": 269578.125, "C12": true, "D4": {"error": "#N/A"}}}}.
// The box runs this because our API image is Alpine (musl), for which IronCalc publishes no binary after 0.5.1.
//   node engine_values.mjs <book.xlsx> <out.json>
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Model } = require("@ironcalc/nodejs");
const ERROR_TYPE = 16; // IronCalc CellType.ErrorValue

const col = (c) => {
  let s = "";
  for (; c > 0; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(65 + ((c - 1) % 26)) + s;
  return s;
};

const m = Model.fromXlsx(process.argv[2], "en", "UTC");
m.evaluate();
const names = m.getWorksheetsProperties().map((s) => s.name);
const values = {};
let formulas = 0;
for (const [s, r, c] of m.getAllCells()) {
  if (!m.getCellFormula(s, r, c)) continue;
  formulas++;
  const v = m.getCellValue(s, r, c);
  const out = m.getCellType(s, r, c) === ERROR_TYPE ? { error: String(v ?? "#VALUE!") } : v;
  if (out === null || out === undefined) continue;
  (values[names[s]] ??= {})[col(c) + r] = out;
}
writeFileSync(process.argv[3], JSON.stringify({ formulas, values }));
