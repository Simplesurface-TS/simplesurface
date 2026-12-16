/**
 * The engine: IronCalc (@ironcalc/nodejs, pinned to 0.9.1, MIT OR Apache-2.0), run headless.
 *
 * It runs in a child Node process, never in the caller's: on some malformed files (a styles part it does not expect)
 * the native engine panics, and a panic aborts the whole process rather than throwing. A child that dies, hangs past
 * the time limit or finds no binary comes back as `{ ok: false, why }`; the caller carries on.
 *
 * No binary, no engine: IronCalc publishes no linux-x64-musl build after 0.5.1, so on our Alpine API image this is
 * always `{ ok: false }`. The file box (Debian) runs the same engine version through its own small script
 * (apps/file-box/box/engine_values.mjs) for every workbook Moe makes.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { normaliseForEngine } from "./normalise.js";
import type { Computed, SheetValues } from "./types.js";

/** A workbook bigger than this is not computed. */
const MAX_BYTES = 30 * 1024 * 1024;
/** The child is killed after this long. */
const TIMEOUT_MS = 30_000;
/** Most the child may print (the engine's own warnings); its values go to a file. */
const MAX_OUTPUT = 8 * 1024 * 1024;

/**
 * The child's program: load the binding from this package's own node_modules (argv[1] is this module's path), open the
 * workbook (argv[2]), evaluate, and write every formula cell's value as JSON to argv[3]: a file, not stdout, because
 * the engine prints its own warnings there ("Unexpected type (empty) in Ties!B2"). IronCalc's CellType.ErrorValue is 16.
 */
const CHILD = `
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
const require = createRequire(process.argv[1]);
let Model;
try { ({ Model } = require("@ironcalc/nodejs")); }
catch (e) { process.stderr.write("UNAVAILABLE " + String(e && e.message || e).slice(0, 300)); process.exit(3); }
if (!process.argv[2]) process.exit(0);
const col = (c) => { let s = ""; for (; c > 0; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(65 + ((c - 1) % 26)) + s; return s; };
const m = Model.fromXlsx(process.argv[2], "en", "UTC");
m.evaluate();
const names = m.getWorksheetsProperties().map((s) => s.name);
const values = {};
let formulas = 0;
for (const [s, r, c] of m.getAllCells()) {
  if (!m.getCellFormula(s, r, c)) continue;
  formulas++;
  const v = m.getCellValue(s, r, c);
  const out = m.getCellType(s, r, c) === 16 ? { error: String(v ?? "#VALUE!") } : v;
  if (out === null || out === undefined) continue;
  (values[names[s]] ??= {})[col(c) + r] = out;
}
writeFileSync(process.argv[3], JSON.stringify({ formulas, values }));
`;

/**
 * Whether the binding loads on this host, asked once of a child that opens no file (null: it does). Asked before any
 * workbook is unpacked, so a host with no engine (our Alpine API) never spends memory on one.
 */
let available: Promise<string | null> | null = null;

type ChildOut = { code: number | null; stderr: string; killed: boolean };

function runChild(...args: string[]): Promise<ChildOut> {
  const self = fileURLToPath(import.meta.url);
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ["--input-type=module", "-e", CHILD, self, ...args],
      { timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT, windowsHide: true },
      (err, _stdout, stderr) => {
        const e = err as (Error & { code?: number | string; killed?: boolean }) | null;
        resolve({
          code: e ? (typeof e.code === "number" ? e.code : null) : 0,
          stderr: String(stderr),
          killed: !!e?.killed,
        });
      }
    );
  });
}

/**
 * Every formula cell's computed value. The workbook is loaded from a private, normalised copy (normalise.ts) written to
 * a temporary file (the binding reads .xlsx from a path only), evaluated once, and read. Never throws.
 */
export async function computeValues(bytes: Uint8Array): Promise<Computed> {
  if (bytes.length > MAX_BYTES)
    return { ok: false, why: `the workbook is over ${MAX_BYTES / 1024 / 1024} MB` };
  available ??= runChild().then((o) =>
    o.code === 0
      ? null
      : `the engine is not available on this host (${process.platform}-${process.arch}): ${o.stderr
          .replace(/^UNAVAILABLE /, "")
          .slice(0, 240)}`
  );
  const why = await available;
  if (why) return { ok: false, why };
  let dir: string | null = null;
  try {
    const t0 = performance.now();
    const copy = normaliseForEngine(bytes);
    dir = await mkdtemp(join(tmpdir(), "sheets-engine-"));
    const path = join(dir, "book.xlsx");
    await writeFile(path, copy.bytes);
    const result = join(dir, "values.json");
    const out = await runChild(path, result);
    if (out.killed) return { ok: false, why: `the engine took over ${TIMEOUT_MS / 1000} s` };
    if (out.code !== 0)
      return {
        ok: false,
        why: `the engine could not open the workbook: ${out.stderr.trim().slice(-300) || `exit ${out.code}`}`,
      };
    const got = JSON.parse(await readFile(result, "utf8")) as {
      formulas: number;
      values: SheetValues;
    };
    return {
      ok: true,
      values: got.values ?? {},
      formulas: got.formulas ?? 0,
      ms: Math.round(performance.now() - t0),
      normalised: copy.changes,
    };
  } catch (e) {
    return {
      ok: false,
      why: `the engine failed: ${String((e as Error)?.message ?? e).slice(0, 300)}`,
    };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
