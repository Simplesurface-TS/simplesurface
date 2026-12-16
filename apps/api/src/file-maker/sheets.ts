/**
 * Phase 0 of simplesheets (study 17 Nov 2026, launch blocker m3a "Build a working model"): every workbook Moe makes
 * reaches the analyst, and every reader, with true computed values, and its Ties sheet is written by code.
 *
 *   1. Ties, written by code (before the checks): the model declares each stated total in stated_totals.json with the
 *      cell where it computed it; `finishWorkbook` writes the Ties rows from those declarations into the script's
 *      workbook, so the box's checks (recalculation, ties, errors) judge the file as it will be handed over. A Ties
 *      sheet the script filled itself is kept (a Bench skill that still asks for one).
 *   2. Values, stamped (on delivery): the box's check runs the sheets engine (IronCalc) on the file and returns every
 *      formula cell's value; `stampDelivered` writes them into the ORIGINAL file (packages/sheets-engine stamp.ts), so
 *      charts, dropdowns and notes survive. A cell where the engine and LibreOffice disagree is left as it was. When
 *      the engine has no values (it could not open the file; a box image from before phase 0) the file goes out as
 *      before and the log says why. Never fails the job.
 *
 * The values are computed in the box, not here: our API image is Alpine (musl) and IronCalc publishes no musl build of
 * the version we pin (0.9.1), so the engine cannot load in this process there.
 */
import {
  polishWorkbook,
  polishedSame,
  readParts,
  sheetsOf,
  stampValues,
  writeSourceList,
  writeTies,
  type SheetValues,
  type TieEntry,
  type TieProblem,
} from "@simplesurface/sheets-engine";
import { defineTable, fill } from "../moe-content/store.js";
import { engineValuesOn, polishOn } from "../sheets/switch.js";
import { sourcesWords } from "../sheets/words.js";
import { NAME } from "./box.js";
import type { BoxProblem, BoxRun, MakerSource } from "./types.js";

/** The Ties sheet's words: the header row, and the one line of a sheet with nothing to tie. */
const tiesWords = defineTable("copy:sheets.TIES", {
  what: "What",
  ours: "Ours",
  source: "Source",
  difference: "Difference",
  unit: "Unit",
  period: "Period",
  quote: "Quote",
  none: "The inputs state no totals, so there is nothing to tie.",
});

/** What the model is told when a declared total could not be put on a Ties row. */
const tiesProblems = defineTable("prompt:sheets.TIES_PROBLEMS", {
  no_cell:
    '"{{what}}" in stated_totals.json has no "cell". Give the cell where you computed that total from its parts ' +
    '("cell": "\'Model\'!D10"), or, only if its parts cannot be found, "cant_tie": "<reason>". We write the Ties sheet ' +
    "from these (rule 10c).",
  bad_cell:
    '"{{what}}" in stated_totals.json names the cell "{{cell}}", which is not one cell on a sheet of the workbook ' +
    "(its sheets: {{sheets}}). Give it as 'Sheet'!D10 (rule 10c).",
});

const TOTALS = "stated_totals.json";

type WireFile = { name: string; base64: string };

function problemOf(p: TieProblem): BoxProblem {
  const t = tiesProblems();
  return p.kind === "no_cell"
    ? { check: "ties", message: fill(t.no_cell, { what: p.what }) }
    : {
        check: "ties",
        message: fill(t.bad_cell, { what: p.what, cell: p.cell, sheets: p.sheets.join(", ") }),
      };
}

/** The declared totals, or null when there is no readable stated_totals.json (the box's check asks for it). */
function declared(files: WireFile[]): TieEntry[] | null {
  const f = files.find((x) => x.name === TOTALS);
  if (!f) return null;
  try {
    const v: unknown = JSON.parse(Buffer.from(f.base64, "base64").toString("utf8"));
    return Array.isArray(v) ? (v as TieEntry[]) : null;
  } catch {
    return null;
  }
}

/**
 * The script's output as the checks should see it: the Ties sheet written into the workbook the checks will read (the
 * largest .xlsx, as the box's check.py picks it) from stated_totals.json. Returns the files (that one changed) and what
 * the model must fix in its declarations. Any failure leaves the files as they were.
 */
export function finishWorkbook(
  files: WireFile[],
  log: (msg: string, data?: Record<string, unknown>) => void = () => {}
): { files: WireFile[]; problems: BoxProblem[] } {
  try {
    const sizes = files
      .filter((f) => NAME.test(f.name) && /\.xlsx$/i.test(f.name))
      .map((f) => ({ f, size: Buffer.byteLength(f.base64, "base64") }));
    if (!sizes.length) return { files, problems: [] };
    const main = sizes.reduce((a, b) => (b.size > a.size ? b : a)).f;
    const entries = declared(files);
    if (entries === null) return { files, problems: [] };
    const res = writeTies(Buffer.from(main.base64, "base64"), entries, tiesWords());
    if (res.action === "kept") return { files, problems: [] };
    log("file-maker: ties written", {
      action: res.action,
      rows: res.rows,
      problems: res.problems.length,
    });
    const out = files.map((f) =>
      f === main ? { name: f.name, base64: Buffer.from(res.bytes).toString("base64") } : f
    );
    return { files: out, problems: res.problems.map(problemOf) };
  } catch (e) {
    log("file-maker: ties not written", {
      error: String((e as Error)?.message ?? e).slice(0, 300),
    });
    return { files, problems: [] };
  }
}

/** The engine's findings as the box's check reports them (apps/file-box/box/engine.py). */
type EngineDetails = {
  ok?: boolean;
  why?: string;
  values?: SheetValues;
  formulas?: number;
  ms?: number;
  normalised?: string[];
  mismatches?: { cells?: { cell: string }[]; more?: boolean };
};

/** What delivery did with the values, kept on the job's details (the values themselves are not kept). */
export type EngineSummary = {
  stamped: number;
  left: number;
  errors: number;
  formulas?: number;
  mismatches: number;
  why?: string;
  normalised?: string[];
};

/**
 * The file as it is handed over: the engine's values stamped into the script's own workbook, or the workbook as it was
 * (switch off, no engine values, too many disagreements with LibreOffice, a stamp that did not read back). The details
 * lose the values map (it can be large) and keep a summary.
 */
export function stampDelivered(
  bytes: Buffer,
  details: Record<string, unknown>,
  log: (msg: string, data?: Record<string, unknown>) => void = () => {}
): { bytes: Buffer; details: Record<string, unknown> } {
  const engine = details.engine as EngineDetails | undefined;
  const rest = { ...details };
  delete rest.engine;
  const done = (b: Buffer, summary: EngineSummary) => {
    log("file-maker: values", { ...summary });
    return { bytes: b, details: { ...rest, engine: summary } };
  };
  const none = (why: string): EngineSummary => ({
    stamped: 0,
    left: 0,
    errors: 0,
    mismatches: engine?.mismatches?.cells?.length ?? 0,
    why,
    ...(engine?.formulas !== undefined ? { formulas: engine.formulas } : {}),
  });
  if (!engineValuesOn()) return done(bytes, none("off (setting:sheets.engine_values)"));
  if (!engine)
    return done(bytes, none("the box sent no engine values (an image from before phase 0)"));
  if (!engine.ok || !engine.values)
    return done(bytes, none(engine.why ?? "the engine had no values"));
  if (engine.mismatches?.more)
    return done(bytes, none("the engine and LibreOffice disagree on too many cells"));
  try {
    const skip = new Set((engine.mismatches?.cells ?? []).map((c) => c.cell));
    const s = stampValues(bytes, engine.values, skip);
    // Read back what is handed over: the same sheets, a package that opens. Anything else and the original goes out.
    if (
      s.changed.length &&
      sheetsOf(readParts(s.bytes)).length !== sheetsOf(readParts(bytes)).length
    )
      return done(bytes, none("the stamped file did not read back"));
    return done(Buffer.from(s.bytes), {
      stamped: s.stamped,
      left: s.left,
      errors: s.errors,
      mismatches: skip.size,
      ...(engine.formulas !== undefined ? { formulas: engine.formulas } : {}),
      ...(engine.normalised?.length ? { normalised: engine.normalised } : {}),
    });
  } catch (e) {
    return done(
      bytes,
      none(`the stamp failed: ${String((e as Error)?.message ?? e).slice(0, 200)}`)
    );
  }
}

/** The workbook the checks read: the largest .xlsx, as the box's check.py picks it. */
function mainWire(files: WireFile[]): WireFile | null {
  const xs = files.filter((f) => NAME.test(f.name) && /\.xlsx$/i.test(f.name));
  return xs.length
    ? xs.reduce((a, b) =>
        Buffer.byteLength(b.base64, "base64") > Buffer.byteLength(a.base64, "base64") ? b : a
      )
    : null;
}

/**
 * A plain workbook (not a simplesheet) whose build wrote no Sources sheet gets one, written by code, listing the
 * sources the chat read (a file Moe made earlier among them): where its figures came from, beside them. Before the checks,
 * like the Ties sheet, so the file checked is the file delivered. Any failure leaves the files as they were.
 */
export function finishSources(
  files: WireFile[],
  sources: MakerSource[],
  log: (msg: string, data?: Record<string, unknown>) => void = () => {}
): WireFile[] {
  try {
    const main = mainWire(files);
    if (!main || !sources.length) return files;
    const w = sourcesWords();
    const res = writeSourceList(
      Buffer.from(main.base64, "base64"),
      sources.map((s) => ({ n: s.n, title: s.title, url: s.url })),
      { id: w.id, source: w.source, link: w.link }
    );
    if (!res.rows) return files;
    log("file-maker: sources listed", { rows: res.rows });
    return files.map((f) =>
      f === main ? { name: f.name, base64: Buffer.from(res.bytes).toString("base64") } : f
    );
  } catch (e) {
    log("file-maker: sources not listed", {
      error: String((e as Error)?.message ?? e).slice(0, 300),
    });
    return files;
  }
}

/**
 * The cells whose computed value is an error (#REF!, #DIV/0!, #NAME?...) in the engine's values for a round's file:
 * the values the analyst would receive. Each goes back for a fix round like the box's own "errors" problems; a cell the
 * box already named is not named twice. Nothing when the engine had no values for the round.
 */
export function engineErrorProblems(run: BoxRun): BoxProblem[] {
  const engine = run.checks.details?.engine as EngineDetails | undefined;
  const values = engine?.ok === false ? undefined : engine?.values;
  // Two engines that disagree widely: neither is trusted and nothing is stamped (stampDelivered), so nothing is named.
  if (!values || engine?.mismatches?.more) return [];
  // A cell where the engine and LibreOffice disagree is never stamped: the analyst does not receive the engine's error
  // there (often a function the engine lacks), so it is not the model's to fix.
  const disputed = new Set((engine?.mismatches?.cells ?? []).map((c) => c.cell));
  const named = run.checks.problems.map((p) => p.message).join("\n");
  const cells: string[] = [];
  for (const [sheet, byCell] of Object.entries(values))
    for (const [cell, v] of Object.entries(byCell)) {
      if (!v || typeof v !== "object" || !("error" in v)) continue;
      if (disputed.has(`${sheet}!${cell}`)) continue;
      const at = `${/^[A-Za-z_][A-Za-z0-9_.]*$/.test(sheet) ? sheet : `'${sheet}'`}!${cell}`;
      if (named.includes(`${sheet}!${cell}`) || named.includes(at)) continue;
      cells.push(`${at} shows ${v.error}`);
    }
  if (!cells.length) return [];
  return [
    {
      check: "errors",
      message: `${cells.length} formula cell(s) compute to an error, and the analyst would receive them: ${cells.slice(0, 12).join("; ")}${cells.length > 12 ? `; and ${cells.length - 12} more` : ""}. Fix each formula (a reference to a cell or sheet that exists, a division guarded with IF where its divisor can be 0); never type a value over it.`,
    },
  ];
}

/**
 * The file as it is sent: the delivery pass (packages/sheets-engine polish.ts) over the stamped workbook, read back to
 * prove every figure and formula is unchanged. Off (setting:sheets.polish), a pass that failed, or one that did not read
 * back the same: the workbook goes out as it was. Never fails the job.
 */
export function polishDelivered(
  bytes: Buffer,
  inputs: { sheet: string; cell: string }[] = [],
  log: (msg: string, data?: Record<string, unknown>) => void = () => {}
): Buffer {
  if (!polishOn()) return bytes;
  try {
    const p = polishWorkbook(bytes, { inputs });
    if (p.skipped) {
      log("file-maker: delivery pass skipped", { why: p.skipped });
      return bytes;
    }
    if (!polishedSame(bytes, p.bytes)) {
      log("file-maker: delivery pass not kept (a figure read back different)", {});
      return bytes;
    }
    log("file-maker: delivery pass", {
      sheets: p.sheets.map((s) => ({
        name: s.name,
        header: s.header,
        frozen: s.frozen,
        landscape: s.landscape,
        styled: s.styled,
      })),
    });
    return Buffer.from(p.bytes);
  } catch (e) {
    log("file-maker: delivery pass failed", {
      error: String((e as Error)?.message ?? e).slice(0, 300),
    });
    return bytes;
  }
}
