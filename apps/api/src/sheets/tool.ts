/**
 * Moe's `edit_simplesheet` tool (simplesheets phase 1): one tool, two kinds of call, as edit_simpledoc.
 *
 *   look   read a range with its real values, explain a cell (its formula, what it rests on, each input's source), the
 *          Sources sheet, or the Ties: read from the stored file, whose values the engine stamped (or the editor saved),
 *          in the API, no box.
 *   ops    write cells and formulas, insert rows (defined names moved with them; IronCalc does not), set an input's
 *          source: one batch, applied by the engine in the file box (engine-ops.ts). A version of the file as it was is
 *          saved first, the change is saved as the next version (reason "moe"), and it shows under the answer with Undo,
 *          like Moe's simpledoc changes. Keep is doing nothing.
 *
 * What code refuses, before anything is written: a file that is not a simplesheet of this workspace, a file the engine
 * cannot write back whole (a chart, a dropdown, a note, a picture or a pivot the analyst added: the engine would drop
 * it), a check-out held by someone else, a stopped turn, bad ops.
 *
 * The chat shell binds the tool to its workspace (routes/moe/orchestrator.ts sheetTool); this module holds the spec,
 * the views, the ops and the words Moe hears back. Spec and words are Bench content (prompt:simplesheet.*).
 */
import type { Filing } from "@simplesurface/shared";
import {
  cellName,
  cellOf,
  cellsIn,
  keepValidations,
  readCells,
  refsOf,
  sheetNamed,
  type Cell,
  type CellValue,
  type SheetCells,
  type WorkbookCells,
} from "@simplesurface/sheets-engine";
import type { ToolSpec } from "../moe-next/llm.js";
import { specTexts, withSpecTexts } from "../moe-next/spec-text.js";
import { defineTable, derive, fill } from "../moe-content/store.js";
import type { SheetOp, SheetRunner } from "./engine-ops.js";
import { sourcesWords } from "./words.js";
import { provenanceOf, provenanceText, type SourcingInput } from "./sourcing.js";
import { documentUrl } from "../moe-next/evidence.js";

const SIMPLESHEET_SPEC: ToolSpec = {
  type: "function",
  function: {
    name: "edit_simplesheet",
    description:
      "Read or change a simplesheet: a model you built, in the analyst's workspace. Look first: `look` reads a " +
      "range with its computed values, explains a cell (its formula, the cells it rests on, each input's source), " +
      "lists the Sources sheet, or checks the Ties. Then change it with `ops`, all changes to one file in one call: " +
      "write values or formulas into cells, insert rows, or set an input's source. Every value is the engine's, " +
      "never yours. A change is saved as a new version first and shows under your answer with Undo; say what you " +
      "changed and what it did to the outputs, from the result.",
    parameters: {
      type: "object",
      properties: {
        file: {
          type: "string",
          description:
            'The simplesheet\'s address, "document://<id>", from FILES. Leave it out for ' +
            "the simplesheet this chat made most recently (else the one open beside the chat): that is the one the " +
            'analyst means by "the spreadsheet" or "the model".',
        },
        look: {
          type: "object",
          description: "A read: give one of range, cell, sources or ties.",
          properties: {
            range: { type: "string", description: "A range with its sheet: \"'Model'!A1:F8\"." },
            cell: { type: "string", description: "One cell to explain: \"'Model'!F6\"." },
            sources: {
              type: "boolean",
              description: "Every input with its kind, source and quote.",
            },
            ties: { type: "boolean", description: "Every stated total against the model's own." },
          },
        },
        ops: {
          type: "array",
          description: "The changes, in the order they apply.",
          items: {
            type: "object",
            properties: {
              op: { type: "string", enum: ["write", "insert_rows", "set_source"] },
              cell: {
                type: "string",
                description: "write and set_source: the cell, with its sheet (\"'Inputs'!C4\").",
              },
              value: {
                type: "string",
                description:
                  'write: what goes in the cell, as typed: a number, text or a formula ("=B3*(1+C4)").',
              },
              sheet: { type: "string", description: "insert_rows: the sheet." },
              before: {
                type: "integer",
                description: "insert_rows: the new rows go above this row.",
              },
              count: { type: "integer", description: "insert_rows: how many rows (1 to 50)." },
              basis: {
                type: "string",
                enum: ["source", "analyst", "assumption"],
                description:
                  "set_source: read in a source; given by the analyst in the chat; or your own assumption.",
              },
              label: { type: "string", description: "set_source: what the input is." },
              source: { type: "string", description: "set_source: the source's title." },
              where: { type: "string", description: "set_source: page, table or line." },
              quote: {
                type: "string",
                description: "set_source: the exact words that hold the figure.",
              },
            },
            required: ["op"],
          },
        },
      },
    },
  },
};

/** The tool's words (prompt:simplesheet.SPEC), by path; its schema stays code. */
const SPEC_KEY = "prompt:simplesheet.SPEC";
const specWords = defineTable(SPEC_KEY, specTexts(SIMPLESHEET_SPEC));
export const simplesheetSpec = (): ToolSpec =>
  derive("simplesheet.SPEC", [SPEC_KEY], () => withSpecTexts(SIMPLESHEET_SPEC, specWords()));

/** What Moe hears back (prompt:simplesheet.RESULTS). Nothing here is shown to the analyst. */
const SIMPLESHEET_RESULTS = {
  no_file:
    "There is no simplesheet at {{file}} in this workspace. Nothing was read or changed.{{pointer}}",
  not_sheet:
    "{{name}} is not a simplesheet (only models you built are), so it can't be changed here. Nothing was changed.{{pointer}}",
  pointer:
    " The simplesheet this chat made is {{name}}, at {{address}}: if the analyst means it, call again with that address or with no file.",
  from_files: " Use the address from FILES.",
  read_it: " Read it with read, and tell the analyst they can change it in the editor.",
  which:
    "No file was named, and this chat has made no simplesheet and none is open beside it. Nothing was read or changed. Ask the analyst which file they mean.",
  wrong: "Give look (one of range, cell, sources or ties) or ops. Nothing was read or changed.",
  bad_ref:
    'Nothing was read or changed: "{{ref}}" is not a cell or range on a sheet of {{name}} (its sheets: {{sheets}}).',
  bad_ops: "Nothing was changed: {{problems}}.",
  too_many: "Nothing was changed: give at most {{max}} changes in one call.",
  would_lose:
    "Nothing was changed in {{name}}: it holds {{kinds}}, which the engine would drop if it wrote the file. Tell the analyst to make this change in the editor, and name only what this says, never another cell.",
  refused_again:
    "Nothing was changed in {{name}}, for the same reason as before in this turn ({{kinds}}): it will not change until the file does. Do not call again; tell the analyst.",
  held: "{{line}}",
  stopped: "Nothing was changed: the turn was stopped.",
  engine_failed:
    "Nothing was changed in {{name}}: the engine refused change {{at}} ({{why}}). Fix that change and send the batch again.",
  unavailable:
    "Nothing was changed in {{name}}: the engine that applies changes could not be reached. Tell the analyst to try again in a minute.",
  stale:
    "Nothing was changed in {{name}}: someone saved it while you worked. Look again, then change it.",
  done: "Changed {{name}}, saved as version {{n}} (the version before is kept). {{changes}}{{names}}{{ties}}",
  changes: "Cells: {{cells}}.",
  outputs: " Values that moved because of it: {{moved}}.",
  names: " Defined names moved with the inserted rows: {{list}}.",
  ties_ok: " Ties: all {{n}} still tie.",
  ties_off: " Ties: {{bad}} of {{n}} no longer tie ({{which}}): say so.",
  look_range: "{{name}}, {{range}} (cell | formula | value | format):\n{{rows}}{{inputs}}",
  look_inputs: "\nInputs in this range (cell | kind | source | quote):\n{{rows}}",
  look_cell:
    "{{name}}, {{cell}}: {{formula}} = {{value}}.\nIt rests on (cell | formula | value):\n{{rows}}{{inputs}}",
  look_typed: "{{name}}, {{cell}}: a typed-in value, {{value}}.{{inputs}}",
  look_sources:
    "{{name}}, its inputs (id | kind | input | cell | value | source | where | quote):\n{{rows}}",
  look_ties: "{{name}}, its Ties (what | ours | stated | difference | ties):\n{{rows}}",
  no_ties: "{{name}} has no Ties rows: the sources state no totals.",
  tie_yes: "yes",
  tie_no: "NO",
};
const resultWords = defineTable("prompt:simplesheet.RESULTS", SIMPLESHEET_RESULTS);

/** The line under the answer, with Undo (copy:simplesheet.LINE). */
const lineWords = defineTable("copy:simplesheet.LINE", {
  changed: "Changed {{cells}} in {{name}}",
  one_cell: "1 cell",
  cells: "{{n}} cells",
  rows: "inserted {{n}} rows",
  sources: "set the source of {{n}}",
});

const MAX_OPS = 200;
const MAX_LOOK_CELLS = 400;

/** What the shell gives the tool: the workspace's file, its bytes, the check-out, the box, the save and the filing. */
export type SheetToolDeps = {
  find: (ref: string) => Promise<{ documentId: string; name: string; simplesheet: boolean } | null>;
  /**
   * The simplesheet the analyst means when they name none ("the spreadsheet"): the one this chat made most recently,
   * else the one open beside the chat; null when there is neither (the tool then asks). Absent: none.
   */
  current?: () => Promise<{ documentId: string; name: string } | null>;
  load: (documentId: string) => Promise<{
    bytes: Buffer;
    version: number;
    storagePath: string | null;
    sizeBytes: number;
    uploadedBy: string | null;
  } | null>;
  /** K7: null when Moe may write (the check-out is free, or the asker's); else the line saying who holds it. */
  lease: (documentId: string) => Promise<string | null>;
  /** H4: false once the turn was stopped. */
  canWrite: () => Promise<boolean>;
  run: SheetRunner;
  /** Saves the changed file as the next version (reason "moe"); throws StaleFile when it moved meanwhile. */
  save: (
    documentId: string,
    before: {
      version: number;
      storagePath: string | null;
      sizeBytes: number;
      uploadedBy: string | null;
    },
    bytes: Buffer,
    note: string
  ) => Promise<{ version: number; n: number; storagePath: string }>;
  /** Stores the change's line with its Undo, under this turn's answer. */
  file: (input: {
    documentId: string;
    name: string;
    line: string;
    before: { storagePath: string; sizeBytes: number };
    after: { version: number; storagePath: string };
  }) => Promise<Filing | null>;
};

export type SimplesheetTool = (args: Record<string, unknown>) => Promise<{
  text: string;
  /** The change's filing when the ops were written; absent for a look or a refusal. */
  filingId?: string;
  looked?: true;
}>;

/* ───────────────────────── reading ───────────────────────── */

const quoteSheet = (s: string) =>
  /^[A-Za-z_][A-Za-z0-9_]*$/.test(s) ? s : `'${s.replace(/'/g, "''")}'`;
const at = (sheet: string, ref: string) => `${quoteSheet(sheet)}!${ref}`;

const shown = (v: CellValue | undefined): string =>
  v === undefined
    ? "(blank)"
    : typeof v === "number"
      ? Number.isInteger(v)
        ? String(v)
        : String(Number(v.toPrecision(10)))
      : typeof v === "object"
        ? v.error
        : String(v);

/** "'Model'!B2:D9" → the sheet and its corners; null when it is not one. */
function rangeOf(
  book: WorkbookCells,
  text: string
): {
  sheet: SheetCells;
  from: { col: number; row: number };
  to: { col: number; row: number };
} | null {
  const r = refsOf(text.trim().startsWith("=") ? text.trim() : `=${text.trim()}`)[0];
  if (!r?.sheet) return null;
  const sheet = sheetNamed(book, r.sheet);
  if (!sheet) return null;
  return {
    sheet,
    from: { col: r.col, row: r.row },
    to: r.to ? { col: r.to.col, row: r.to.row } : { col: r.col, row: r.row },
  };
}

type SourceRow = {
  row: number;
  id: string;
  kind: string;
  label: string;
  /** The input the row's live link points at. */
  sheet: string;
  cell: string;
  source: string;
  where: string;
  quote: string;
};

/** The Sources sheet's rows, each with the input its live link points at (the link moves with inserts; the text not). */
function sourceRows(book: WorkbookCells): SourceRow[] {
  const s = sheetNamed(book, "Sources");
  if (!s) return [];
  const out: SourceRow[] = [];
  const text = (ref: string) => {
    const v = s.cells.get(ref)?.v;
    return typeof v === "string" ? v : v === undefined ? "" : shown(v);
  };
  for (const [ref, c] of s.cells) {
    const p = cellOf(ref)!;
    if (p.col !== 4 || p.row === 1 || !c.f) continue;
    const r = refsOf(`=${c.f}`)[0];
    if (!r || r.to) continue;
    out.push({
      row: p.row,
      id: text(`A${p.row}`),
      kind: text(`B${p.row}`),
      label: text(`C${p.row}`),
      sheet: r.sheet ?? s.name,
      cell: cellName(r.col, r.row),
      source: text(`E${p.row}`),
      where: text(`F${p.row}`),
      quote: text(`G${p.row}`),
    });
  }
  return out.sort((a, b) => a.row - b.row);
}

const sameCell = (r: SourceRow, sheet: string, cell: string) =>
  r.sheet.toLowerCase() === sheet.toLowerCase() && r.cell === cell;

type Ties = {
  rows: {
    what: string;
    ours: CellValue | undefined;
    stated: CellValue | undefined;
    diff: number | null;
  }[];
};

/** The Ties sheet's rows as their values stand: a row ties when its difference is within 1 (rounding). */
function tiesOf(book: WorkbookCells): Ties {
  const s = sheetNamed(book, "Ties");
  const rows: Ties["rows"] = [];
  if (!s) return { rows };
  const maxRow = Math.max(0, ...[...s.cells.keys()].map((r) => cellOf(r)!.row));
  for (let r = 2; r <= maxRow; r++) {
    const what = s.cells.get(`A${r}`)?.v;
    const stated = s.cells.get(`C${r}`)?.v;
    if (typeof what !== "string" || typeof stated !== "number") continue;
    const d = s.cells.get(`D${r}`)?.v;
    rows.push({
      what,
      ours: s.cells.get(`B${r}`)?.v,
      stated,
      diff: typeof d === "number" ? d : null,
    });
  }
  return { rows };
}
const ties = (d: number | null) => d !== null && Math.abs(d) <= 1;

function lookText(book: WorkbookCells, name: string, look: Record<string, unknown>): string {
  const w = resultWords();
  const sources = sourceRows(book);
  const inputRows = (sheet: string, refs: string[]) =>
    sources
      .filter((r) => refs.some((c) => sameCell(r, sheet, c)))
      .map((r) => `${at(r.sheet, r.cell)} | ${r.kind} | ${r.source || "-"} | ${r.quote || "-"}`);
  const sheets = book.sheets.map((s) => s.name).join(", ");
  if (typeof look.range === "string" && look.range.trim()) {
    const r = rangeOf(book, look.range);
    if (!r) return fill(w.bad_ref, { ref: look.range, name, sheets });
    const cells = cellsIn(r.sheet, r.from, r.to).slice(0, MAX_LOOK_CELLS);
    const rows = cells
      .filter((c) => c.cell)
      .map(
        (c) =>
          `${c.ref} | ${c.cell!.f ? `=${c.cell!.f}` : "-"} | ${shown(c.cell!.v)} | ${c.cell!.fmt ?? "-"}`
      );
    const ins = inputRows(
      r.sheet.name,
      cells.map((c) => c.ref)
    );
    return fill(w.look_range, {
      name,
      range: look.range.trim(),
      rows: rows.join("\n") || "(empty)",
      inputs: ins.length ? fill(w.look_inputs, { rows: ins.join("\n") }) : "",
    });
  }
  if (typeof look.cell === "string" && look.cell.trim()) {
    const r = rangeOf(book, look.cell);
    if (!r || r.to.col !== r.from.col || r.to.row !== r.from.row)
      return fill(w.bad_ref, { ref: look.cell, name, sheets });
    const ref = cellName(r.from.col, r.from.row);
    const c: Cell | undefined = r.sheet.cells.get(ref);
    const own = inputRows(r.sheet.name, [ref]);
    const ownText = own.length ? fill(w.look_inputs, { rows: own.join("\n") }) : "";
    if (!c?.f)
      return fill(w.look_typed, {
        name,
        cell: at(r.sheet.name, ref),
        value: shown(c?.v),
        inputs: ownText,
      });
    // What it rests on, one level down: each cell (a range's first 20), and the inputs among them with their sources.
    const deps: string[] = [];
    const inputs: string[] = [];
    for (const p of refsOf(`=${c.f}`)) {
      const s = p.sheet ? sheetNamed(book, p.sheet) : r.sheet;
      if (!s) continue;
      const span = cellsIn(
        s,
        { col: p.col, row: p.row },
        p.to ? { col: p.to.col, row: p.to.row } : { col: p.col, row: p.row }
      ).slice(0, 20);
      for (const d of span) {
        deps.push(
          `${at(s.name, d.ref)} | ${d.cell?.f ? `=${d.cell.f}` : "-"} | ${shown(d.cell?.v)}`
        );
        inputs.push(...inputRows(s.name, [d.ref]));
      }
    }
    return fill(w.look_cell, {
      name,
      cell: at(r.sheet.name, ref),
      formula: `=${c.f}`,
      value: shown(c.v),
      rows: [...new Set(deps)].join("\n") || "-",
      inputs: inputs.length
        ? fill(w.look_inputs, { rows: [...new Set(inputs)].join("\n") })
        : ownText,
    });
  }
  if (look.sources === true) {
    const rows = sources.map((r) => {
      const v = sheetNamed(book, r.sheet)?.cells.get(r.cell)?.v;
      return `${r.id} | ${r.kind} | ${r.label} | ${at(r.sheet, r.cell)} | ${shown(v)} | ${r.source || "-"} | ${r.where || "-"} | ${r.quote || "-"}`;
    });
    return fill(w.look_sources, { name, rows: rows.join("\n") || "-" });
  }
  if (look.ties === true) {
    const t = tiesOf(book);
    if (!t.rows.length) return fill(w.no_ties, { name });
    const rows = t.rows.map(
      (r) =>
        `${r.what} | ${shown(r.ours)} | ${shown(r.stated)} | ${r.diff === null ? "-" : shown(r.diff)} | ${ties(r.diff) ? w.tie_yes : w.tie_no}`
    );
    return fill(w.look_ties, { name, rows: rows.join("\n") });
  }
  return w.wrong;
}

/* ───────────────────────── changing ───────────────────────── */

type Asked =
  | { op: "write"; sheet: string; cell: string; value: string }
  | { op: "insert_rows"; sheet: string; before: number; count: number }
  | {
      op: "set_source";
      sheet: string;
      cell: string;
      basis: "source" | "analyst" | "assumption";
      label: string;
      source: string;
      where: string;
      quote: string;
    };

const str = (v: unknown) =>
  typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "";

/** The ops as asked, each checked; the problems in plain words, one per bad op. */
function askedOps(book: WorkbookCells, raw: unknown[]): { ops: Asked[]; problems: string[] } {
  const ops: Asked[] = [];
  const problems: string[] = [];
  raw.forEach((o, i) => {
    const a = (o ?? {}) as Record<string, unknown>;
    const n = i + 1;
    const cellRef = () => {
      const r = rangeOf(book, str(a.cell));
      return r && r.from.col === r.to.col && r.from.row === r.to.row
        ? { sheet: r.sheet.name, cell: cellName(r.from.col, r.from.row) }
        : null;
    };
    if (a.op === "write") {
      const c = cellRef();
      if (!c) problems.push(`change ${n} names no cell on a sheet ("'Model'!B3")`);
      else if (typeof a.value !== "string" && typeof a.value !== "number")
        problems.push(`change ${n} has no value`);
      else ops.push({ op: "write", ...c, value: String(a.value) });
    } else if (a.op === "insert_rows") {
      const s = sheetNamed(book, str(a.sheet));
      const before = Number(a.before);
      const count = a.count === undefined ? 1 : Number(a.count);
      if (!s) problems.push(`change ${n} names no sheet of the file`);
      else if (
        !Number.isInteger(before) ||
        before < 2 ||
        !Number.isInteger(count) ||
        count < 1 ||
        count > 50
      )
        problems.push(
          `change ${n} needs a row below the header (2 or more) and a count of 1 to 50`
        );
      else ops.push({ op: "insert_rows", sheet: s.name, before, count });
    } else if (a.op === "set_source") {
      const c = cellRef();
      const basis = str(a.basis);
      if (!c) problems.push(`change ${n} names no input cell ("'Inputs'!C4")`);
      else if (basis !== "source" && basis !== "analyst" && basis !== "assumption")
        problems.push(`change ${n} needs a basis: source, analyst or assumption`);
      else if (basis === "source" && (!str(a.source) || !str(a.quote)))
        problems.push(`change ${n} gives a source with no title or no quote`);
      else
        ops.push({
          op: "set_source",
          ...c,
          basis,
          label: str(a.label),
          source: str(a.source),
          where: str(a.where),
          quote: str(a.quote).slice(0, 500),
        });
    } else problems.push(`change ${n} is not write, insert_rows or set_source`);
  });
  return { ops, problems };
}

/** The engine's ops for what was asked: a set_source is written into the input's row of the Sources sheet. */
function engineOps(book: WorkbookCells, asked: Asked[]): SheetOp[] {
  const out: SheetOp[] = [];
  const words = sourcesWords();
  const rows = sourceRows(book);
  let next =
    Math.max(
      1,
      ...rows.map((r) => r.row),
      ...[...(sheetNamed(book, "Sources")?.cells.keys() ?? [])].map((r) => cellOf(r)!.row)
    ) + 1;
  let ids = rows.length;
  for (const a of asked) {
    if (a.op === "write") out.push({ op: "write", sheet: a.sheet, cell: a.cell, input: a.value });
    else if (a.op === "insert_rows")
      out.push({ op: "insert_rows", sheet: a.sheet, before: a.before, count: a.count });
    else {
      const kind =
        a.basis === "source"
          ? words.kind_source
          : a.basis === "analyst"
            ? words.kind_analyst
            : words.kind_assumption;
      const had = rows.find((r) => sameCell(r, a.sheet, a.cell));
      const row = had?.row ?? next++;
      const put = (col: string, input: string) =>
        out.push({ op: "write", sheet: "Sources", cell: `${col}${row}`, input });
      if (!had) {
        put("A", `${a.basis === "source" ? "S" : "A"}${++ids}`);
        put("D", `=${at(a.sheet, a.cell)}`);
      }
      put("B", kind);
      if (a.label || !had) put("C", a.label || at(a.sheet, a.cell));
      // A text cell is written as text, never read as a number or a formula ("'" in front, as typed in Excel).
      put("E", a.basis === "source" ? `'${a.source}` : "");
      put("F", a.where ? `'${a.where}` : "");
      put("G", a.quote ? `'${a.quote}` : "");
    }
  }
  return out;
}

/** The cells Moe wrote, before → after, and the other computed values that moved (the outputs), named by row. */
function changesOf(
  before: WorkbookCells,
  after: WorkbookCells,
  asked: Asked[]
): { cells: string; moved: string } {
  const wrote = new Set(asked.flatMap((a) => (a.op === "write" ? [`${a.sheet}|${a.cell}`] : [])));
  const cells: string[] = [];
  const moved: string[] = [];
  for (const s of after.sheets) {
    if (/^(sources|ties)$/i.test(s.name)) continue;
    const old = sheetNamed(before, s.name);
    for (const [ref, c] of s.cells) {
      const was = old?.cells.get(ref);
      const changed = shown(was?.v) !== shown(c.v) || (was?.f ?? "") !== (c.f ?? "");
      if (!changed) continue;
      const line = `${at(s.name, ref)} ${shown(was?.v)} → ${shown(c.v)}`;
      if (wrote.has(`${s.name}|${ref}`)) cells.push(line);
      else if (c.f && moved.length < 15) moved.push(line);
    }
  }
  return { cells: cells.join("; "), moved: moved.join("; ") };
}

/* ───────────────────────── the tool ───────────────────────── */

export function simplesheetTool(deps: SheetToolDeps): SimplesheetTool {
  /** The refusals this tool (one turn's) has given for what a file holds, by file and reason. */
  const refused = new Set<string>();
  return async (args) => {
    const w = resultWords();
    const ref = str(args.file);
    // No file named: the simplesheet this chat made most recently, else the one open beside the chat, else ask.
    const meant = await (deps.current?.() ?? Promise.resolve(null)).catch(() => null);
    const found = ref ? await deps.find(ref) : meant ? { ...meant, simplesheet: true } : null;
    if (!ref && !found) return { text: w.which };
    // A refusal points at the simplesheet the chat made (walk 18 Nov: Moe pointed at an older workbook, was refused,
    // and read that one instead).
    const pointer = (otherwise: string) =>
      meant
        ? fill(w.pointer, { name: meant.name, address: documentUrl(meant.documentId) })
        : otherwise;
    if (!found) return { text: fill(w.no_file, { file: ref, pointer: pointer(w.from_files) }) };
    const target = found;
    if (!target.simplesheet)
      return { text: fill(w.not_sheet, { name: target.name, pointer: pointer(w.read_it) }) };
    const loaded = await deps.load(target.documentId);
    if (!loaded)
      return {
        text: fill(w.no_file, { file: ref || target.name, pointer: pointer(w.from_files) }),
      };
    const book = readCells(loaded.bytes);
    const look =
      args.look && typeof args.look === "object" ? (args.look as Record<string, unknown>) : null;
    const rawOps = Array.isArray(args.ops) ? args.ops : null;
    if (look && !rawOps) return { text: lookText(book, target.name, look), looked: true };
    if (!rawOps?.length) return { text: w.wrong };
    if (rawOps.length > MAX_OPS) return { text: fill(w.too_many, { max: String(MAX_OPS) }) };
    const { ops, problems } = askedOps(book, rawOps);
    if (problems.length) return { text: fill(w.bad_ops, { problems: problems.join("; ") }) };
    // The engine writes the whole file: anything it cannot hold would be lost, so nothing is written. (A sheet's data
    // validation is not among them: it is put back after the engine, below.) The same refusal twice in one turn is
    // said once more, short: it cannot change until the file does.
    if (book.wouldLose.length) {
      const kinds = book.wouldLose.join(", ");
      const key = `${target.documentId}|${kinds}`;
      if (refused.has(key)) return { text: fill(w.refused_again, { name: target.name, kinds }) };
      refused.add(key);
      return { text: fill(w.would_lose, { name: target.name, kinds }) };
    }
    const held = await deps.lease(target.documentId);
    if (held) return { text: fill(w.held, { line: held }) };
    if (!(await deps.canWrite())) return { text: w.stopped };
    let res;
    try {
      res = await deps.run(loaded.bytes, engineOps(book, ops));
    } catch {
      return { text: fill(w.unavailable, { name: target.name }) };
    }
    if (!res.ok)
      return {
        text: fill(w.engine_failed, {
          name: target.name,
          at: String((res.at ?? 0) + 1),
          why: res.why,
        }),
      };
    // The engine does not write a sheet's data validation back (walk 18 Nov: the maker's rule on the scenario cell):
    // each sheet's rules go back in as the file had them, moved down with any rows inserted above them.
    const bytes = Buffer.from(
      keepValidations(
        loaded.bytes,
        res.bytes,
        ops.flatMap((o) =>
          o.op === "insert_rows" ? [{ sheet: o.sheet, before: o.before, count: o.count }] : []
        )
      )
    );
    const after = readCells(bytes);
    const ch = changesOf(book, after, ops);
    const l = lineWords();
    const writes = ops.filter((o) => o.op === "write").length;
    const parts = [
      writes ? (writes === 1 ? l.one_cell : fill(l.cells, { n: String(writes) })) : "",
      ...ops
        .filter((o) => o.op === "insert_rows")
        .map((o) => fill(l.rows, { n: String((o as { count: number }).count) })),
      ops.some((o) => o.op === "set_source")
        ? fill(l.sources, {
            n: ops
              .filter((o) => o.op === "set_source")
              .map((o) => at(o.sheet, (o as { cell: string }).cell))
              .join(", "),
          })
        : "",
    ].filter(Boolean);
    const line = fill(l.changed, { cells: parts.join(", "), name: target.name }).slice(0, 200);
    if (!(await deps.canWrite())) return { text: w.stopped };
    let saved;
    try {
      saved = await deps.save(target.documentId, loaded, bytes, line);
    } catch (e) {
      if ((e as Error)?.message === "stale") return { text: fill(w.stale, { name: target.name }) };
      throw e;
    }
    const filing = await deps.file({
      documentId: target.documentId,
      name: target.name,
      line,
      before: { storagePath: loaded.storagePath ?? "", sizeBytes: loaded.sizeBytes },
      after: { version: saved.version, storagePath: saved.storagePath },
    });
    const t = tiesOf(after);
    const bad = t.rows.filter((r) => !ties(r.diff));
    const text = fill(w.done, {
      name: target.name,
      n: String(saved.n),
      changes: [
        ch.cells ? fill(w.changes, { cells: ch.cells }) : "",
        ch.moved ? fill(w.outputs, { moved: ch.moved }) : "",
      ].join(""),
      names: res.names.length
        ? fill(w.names, { list: res.names.map((x) => `${x.name} ${x.from} → ${x.to}`).join("; ") })
        : "",
      ties: !t.rows.length
        ? ""
        : bad.length
          ? fill(w.ties_off, {
              bad: String(bad.length),
              n: String(t.rows.length),
              which: bad.map((r) => r.what).join("; "),
            })
          : fill(w.ties_ok, { n: String(t.rows.length) }),
    });
    // Per figure, what the changed file labels Source and Moe's assumption (its Sources sheet), so Moe's words say
    // what the file says (sheets/sourcing.ts).
    const labelled = provenanceText(provenanceOf(sourcingOf(after)));
    const said = labelled ? `${text} ${labelled}` : text;
    return filing ? { text: said, filingId: filing.id } : { text: said };
  };
}

/** The Sources sheet's rows as sourcing.ts reads them: each row's kind, in the sheet's words, as its basis. */
function sourcingOf(book: WorkbookCells): SourcingInput[] {
  const k = sourcesWords();
  const basis = (kind: string): SourcingInput["basis"] | null =>
    kind === k.kind_source
      ? "source"
      : kind === k.kind_analyst
        ? "analyst"
        : kind === k.kind_assumption
          ? "assumption"
          : null;
  return sourceRows(book).flatMap((r) => {
    const b = basis(r.kind.trim());
    return b
      ? [
          {
            sheet: r.sheet,
            cell: r.cell,
            label: r.label,
            basis: b,
            source: r.source,
            where: r.where,
          },
        ]
      : [];
  });
}
