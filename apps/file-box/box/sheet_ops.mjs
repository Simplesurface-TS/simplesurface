// Moe's changes to a simplesheet, applied by the sheets engine (IronCalc 0.9.1, the version packages/sheets-engine pins).
// The API cannot load the engine (its Alpine image has no musl binary), so a change runs here: one request, one batch.
//   stdin:  {"book": "/work/in/book.xlsx", "ops": [...]}
//     {"op": "write", "sheet": "Model", "cell": "B3", "input": "=B2*(1+C3)"}   a value or a formula, as typed
//     {"op": "insert_rows", "sheet": "Inputs", "before": 4, "count": 1}       rows above row 4; defined names moved
//   stdout: {"ok": true, "base64": <the changed .xlsx>, "names": [{"name", "from", "to"}], "ms"}
//           {"ok": false, "why": "...", "at": <the op's index>}
// IronCalc 0.9.1 does not move defined names when rows are inserted (study 17 Nov); every name that points at the sheet
// at or below the insert is moved here, so the model's names keep pointing at their cells.
// The values are the engine's: it evaluates after the batch and writes every formula with its value.
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

const require = createRequire(import.meta.url);
const { Model } = require("@ironcalc/nodejs");

const out = (o) => process.stdout.write(JSON.stringify(o));
const colNumber = (s) => [...s.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
const cellOf = (ref) => {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(String(ref).trim());
  return m ? { col: colNumber(m[1]), row: Number(m[2]) } : null;
};

// A defined name's references to `sheet` at or below row `at`, moved down by `count` (the same rule as
// packages/sheets-engine formula.ts insertRowsIn). Strings are skipped; a quoted or bare sheet name is required.
function moveRefs(formula, sheet, at, count) {
  const re =
    /('(?:[^']|'')+'|[A-Za-z_À-￿][A-Za-z0-9_.À-￿]*)!(\$?[A-Za-z]{1,3}\$?)(\d{1,7})(?::(\$?[A-Za-z]{1,3}\$?)(\d{1,7}))?/g;
  const parts = formula.split(/("(?:[^"]|"")*")/);
  return parts
    .map((p, i) =>
      i % 2
        ? p
        : p.replace(re, (whole, sh, c1, r1, c2, r2) => {
            const name = sh.startsWith("'") ? sh.slice(1, -1).replace(/''/g, "'") : sh;
            if (name.toLowerCase() !== sheet.toLowerCase()) return whole;
            const mv = (r) => (Number(r) >= at ? Number(r) + count : Number(r));
            return `${sh}!${c1}${mv(r1)}${c2 ? `:${c2}${mv(r2)}` : ""}`;
          })
    )
    .join("");
}

let req;
try {
  req = JSON.parse(readFileSync(0, "utf8"));
} catch (e) {
  out({ ok: false, why: `bad request: ${String(e && e.message).slice(0, 200)}` });
  process.exit(0);
}
const t0 = Date.now();
const m = Model.fromXlsx(req.book, "en", "UTC");
const sheets = m.getWorksheetsProperties().map((s) => s.name);
const sheetIndex = (name) =>
  sheets.findIndex((s) => s.toLowerCase() === String(name).toLowerCase());
const names = [];
const ops = Array.isArray(req.ops) ? req.ops : [];
for (let i = 0; i < ops.length; i++) {
  const op = ops[i];
  const s = sheetIndex(op.sheet);
  if (s < 0) {
    out({ ok: false, why: `no sheet named ${String(op.sheet).slice(0, 60)}`, at: i });
    process.exit(0);
  }
  try {
    if (op.op === "write") {
      const c = cellOf(op.cell);
      if (!c) throw new Error(`not a cell: ${String(op.cell).slice(0, 20)}`);
      m.setUserInput(s, c.row, c.col, String(op.input ?? ""));
    } else if (op.op === "insert_rows") {
      const before = Number(op.before);
      const count = Number(op.count ?? 1);
      if (
        !Number.isInteger(before) ||
        before < 1 ||
        !Number.isInteger(count) ||
        count < 1 ||
        count > 200
      )
        throw new Error("insert_rows needs a row (1 or more) and a count (1 to 200)");
      const kept = m.getDefinedNameList();
      m.insertRows(s, before, count);
      for (const n of kept) {
        const moved = moveRefs(n.formula, sheets[s], before, count);
        if (moved === n.formula) continue;
        m.updateDefinedName(n.name, n.scope ?? null, n.name, n.scope ?? null, moved);
        names.push({ name: n.name, from: n.formula, to: moved });
      }
    } else throw new Error(`unknown op: ${String(op.op).slice(0, 20)}`);
  } catch (e) {
    out({ ok: false, why: String(e && e.message ? e.message : e).slice(0, 300), at: i });
    process.exit(0);
  }
}
m.evaluate();
const dir = mkdtempSync(join(tmpdir(), "sheet-ops-"));
try {
  const file = join(dir, "book.xlsx");
  m.saveToXlsx(file);
  out({ ok: true, base64: readFileSync(file).toString("base64"), names, ms: Date.now() - t0 });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
