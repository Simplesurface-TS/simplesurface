/**
 * What the analyst receives, read by code before it is handed over (the skill says it; this checks it, like the box's
 * checks do, and its problems go back to the model the same way). Three things, all mechanical:
 *
 *   - a cell names a file or address of ours (source-2.txt, answer.md, /work/in/…, document://…), never the source as
 *     the analyst knows it;
 *   - a sheet of our own notes (Notes, Checks, QA): what we checked is kept on the job, not in the analyst's file;
 *   - an input left empty, or a formula that reads only empty cells (a sum over figures that were never found reads
 *     as 0 and ties to nothing): a figure that could not be found is left out, with every formula that uses it;
 *   - what a client would see as unfinished: a sheet still named as the app names a new one (Sheet1), a sheet with
 *     nothing on it, an error value typed into a cell as text ("#DIV/0!" written by the script, not computed).
 *     Renaming or deleting a sheet would move every formula that names it, so code finds these and the model fixes
 *     them; the formats, widths and print setup are code's own (sheets-engine polish.ts, on delivery).
 *
 * Reads the .xlsx bytes the script wrote (no recalculation needed: emptiness is in the file as written). A file it
 * cannot read gives no problems: the box's own checks speak for a broken file.
 */
import { strFromU8, unzipSync } from "fflate";
import type { BoxProblem } from "./types.js";

type Cell = { text?: string; num?: boolean; formula?: string };
/** `drawn`: a chart sheet, or a sheet with a chart, picture or shape on it (never empty, however few cells it holds). */
type Sheet = { name: string; cells: Map<string, Cell>; drawn?: boolean };

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
const unescapeXml = (s: string) =>
  s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/g, (m, e: string) => {
    if (e[0] === "#") {
      const cp = e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    }
    return ENTITIES[e] ?? m;
  });
const textOf = (xml: string) =>
  unescapeXml(
    [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)]
      .map((m) => m[1])
      .join("")
  );
const attr = (tag: string, name: string) =>
  new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag)?.[1] ?? undefined;

/** "AB" → 28 (1-based). */
function colNumber(letters: string): number {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}
function colLetters(n: number): string {
  let s = "";
  for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** The workbook's sheets and their cells, or null when the bytes are not a workbook this can read. */
export function readCells(bytes: Uint8Array): Sheet[] | null {
  let zip: Record<string, Uint8Array>;
  try {
    zip = unzipSync(bytes, {
      filter: (f) =>
        f.name === "xl/workbook.xml" ||
        f.name === "xl/_rels/workbook.xml.rels" ||
        f.name === "xl/sharedStrings.xml" ||
        /^xl\/worksheets\/[^/]+\.xml$/.test(f.name),
    });
  } catch {
    return null;
  }
  const wb = zip["xl/workbook.xml"];
  const relsXml = zip["xl/_rels/workbook.xml.rels"];
  if (!wb || !relsXml) return null;
  const rels = new Map<string, string>();
  for (const m of strFromU8(relsXml).matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(m[0], "Id");
    const target = attr(m[0], "Target");
    if (id && target) rels.set(id, target);
  }
  const strings: string[] = [];
  const ss = zip["xl/sharedStrings.xml"];
  if (ss)
    for (const m of strFromU8(ss).matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g))
      strings.push(m[1] === undefined ? "" : textOf(m[1]));
  const sheets: Sheet[] = [];
  for (const m of strFromU8(wb).matchAll(/<sheet\b[^>]*>/g)) {
    const rid = /\sr:id="([^"]*)"/.exec(m[0])?.[1];
    const target = rid ? rels.get(rid) : undefined;
    if (!target) continue;
    const path = target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`;
    const xml = zip[path];
    if (!xml) continue;
    const cells = new Map<string, Cell>();
    for (const cm of strFromU8(xml).matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = attr(cm[1]!, "r");
      if (!ref) continue;
      const inner = cm[2] ?? "";
      const type = attr(cm[1]!, "t");
      const f = /<f\b[^>]*>([\s\S]*?)<\/f>/.exec(inner)?.[1];
      const v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner)?.[1];
      const cell: Cell = {};
      if (f !== undefined && f.trim()) cell.formula = unescapeXml(f);
      else if (/<f\b/.test(inner)) cell.formula = "(shared)";
      if (type === "inlineStr")
        cell.text = textOf(/<is\b[^>]*>([\s\S]*?)<\/is>/.exec(inner)?.[1] ?? "");
      else if (type === "s" && v !== undefined) cell.text = strings[Number(v)] ?? "";
      else if (type === "str" && v !== undefined) cell.text = unescapeXml(v);
      else if (v !== undefined && v.trim() !== "") cell.num = true;
      if (cell.formula || cell.num || (cell.text !== undefined && cell.text.trim() !== ""))
        cells.set(ref.replace(/\$/g, "").toUpperCase(), cell);
    }
    const drawn = /<chartsheet\b|<drawing\b|<legacyDrawing\b|<picture\b/.test(strFromU8(xml));
    sheets.push({
      name: unescapeXml(attr(m[0], "name") ?? `Sheet${sheets.length + 1}`),
      cells,
      ...(drawn ? { drawn } : {}),
    });
  }
  return sheets;
}

/** Names of ours that mean nothing to the analyst (the box's input names, its folders, our internal addresses). */
const INTERNAL =
  /\bsource-\d+\.txt\b|\banswer\.md\b|\/work\/(?:in|out)\b|\b(?:document|job|saved):\/\/\S*|\bstated_totals\.json\b|\bleft_out\.json\b/gi;

/** A sheet of our own notes: what we checked or could not find is kept on the job, never in the analyst's file. */
const NOTES_SHEET = /^\s*(?:notes?|check(?:s| notes)?|qa|issues|log|maker notes)\s*$/i;

/** A sheet named as a spreadsheet app names a new one, in the languages Excel ships in. */
const DEFAULT_SHEET =
  /^\s*(?:sheet|feuil|tabelle|hoja|foglio|blad|planilha|arkusz|лист|munka)\s*\d*\s*$/i;
/** An error value as a cell shows it. */
const ERROR_TEXT = /^\s*#(?:REF!|DIV\/0!|VALUE!|NAME\?|N\/A|NUM!|NULL!|SPILL!|CALC!)\s*$/i;

/** A sheet whose rows are inputs the model takes from the source or assumes: an empty value there is an empty input. */
const INPUT_SHEET = /^\s*(?:inputs?|facts|assumptions?|drivers)\s*$/i;
/** A header that names the column holding the figure: "Value", "Amount", "2024", "FY2025", "Revenue (MSEK)" is not. */
const VALUE_HEADER = /^\s*(?:value|amount|figure|base|high|low|(?:fy\s?)?(?:19|20)\d{2}[a-z]?)\b/i;

/** A formula's references: an optional sheet ('Quoted'! or Name!), a cell, an optional :cell. Strings blanked first. */
const REF =
  /(?<![A-Za-z0-9_.$'\]])(?:(?:'((?:[^']|'')+)'|([A-Za-z_][A-Za-z0-9_.]*))!)?\$?([A-Z]{1,3})\$?(\d{1,7})(?::\$?([A-Z]{1,3})\$?(\d{1,7}))?(?![A-Za-z0-9_(])/g;
/** A formula that tests for blanks on purpose handles an empty cell itself. */
const BLANK_AWARE = /ISBLANK|COUNTBLANK|COUNTA|""|ISNUMBER/i;
const MAX_RANGE_CELLS = 20_000;

/** The row's label: the first text left of the cell (what the analyst reads the row as). */
function rowLabel(sheet: Sheet, ref: string): string {
  const m = /^([A-Z]+)(\d+)$/.exec(ref);
  if (!m) return "";
  const col = colNumber(m[1]!);
  for (let c = 1; c < col; c++) {
    const t = sheet.cells.get(`${colLetters(c)}${m[2]}`)?.text?.trim();
    if (t) return t.slice(0, 60);
  }
  return "";
}

const isEmpty = (c: Cell | undefined) => !c || (!c.formula && !c.num && !c.text?.trim());

/** Where an empty value cell sits on an input sheet: a labelled row whose figure columns are all empty. */
function emptyInputs(sheet: Sheet): string[] {
  if (!INPUT_SHEET.test(sheet.name)) return [];
  const rows = new Map<number, Map<number, Cell>>();
  for (const [ref, cell] of sheet.cells) {
    const m = /^([A-Z]+)(\d+)$/.exec(ref);
    if (!m) continue;
    const r = Number(m[2]);
    if (!rows.has(r)) rows.set(r, new Map());
    rows.get(r)!.set(colNumber(m[1]!), cell);
  }
  // The header row: the first of the top five rows with a column that holds the figure.
  let header = 0;
  let valueCols: number[] = [];
  for (let r = 1; r <= 5 && !header; r++) {
    const cols = [...(rows.get(r) ?? new Map<number, Cell>())]
      .filter(([, c]) => c.text && VALUE_HEADER.test(c.text))
      .map(([col]) => col);
    if (cols.length) {
      header = r;
      valueCols = cols;
    }
  }
  if (!header) return [];
  const out: string[] = [];
  for (const [r, row] of [...rows].sort((a, b) => a[0] - b[0])) {
    if (r <= header) continue;
    // A labelled row (text left of the first figure column), not a title or a section heading row of one cell.
    const first = Math.min(...valueCols);
    const label = [...row].find(([col, c]) => col < first && c.text?.trim())?.[1].text?.trim();
    if (!label) continue;
    const filled = [...row].filter(([col, c]) => col !== colNumber("A") && !isEmpty(c)).length;
    if (filled === 0) continue; // a heading row: a label and nothing else
    if (valueCols.every((col) => isEmpty(row.get(col))))
      out.push(`${sheet.name}!${colLetters(valueCols[0]!)}${r} (${label.slice(0, 60)})`);
  }
  return out;
}

/** Formulas whose every reference is empty, or that point at one empty cell directly. */
function emptyReads(sheets: Sheet[]): { at: string; label: string; refs: string[] }[] {
  const byName = new Map(sheets.map((s) => [s.name.toLowerCase(), s]));
  const out: { at: string; label: string; refs: string[] }[] = [];
  for (const sheet of sheets) {
    for (const [ref, cell] of sheet.cells) {
      const f = cell.formula;
      if (!f || f === "(shared)" || BLANK_AWARE.test(f)) continue;
      const bare = f.replace(/"(?:[^"]|"")*"/g, '""');
      if (/\[\d+\]/.test(bare)) continue; // another workbook: the box's reach check speaks for it
      const empties: string[] = [];
      let refs = 0;
      for (const m of bare.matchAll(REF)) {
        const name = (m[1]?.replace(/''/g, "'") ?? m[2] ?? "").trim();
        const target = name ? byName.get(name.toLowerCase()) : sheet;
        if (!target) continue; // a defined name or a sheet we can't see: not judged
        refs++;
        const c1 = colNumber(m[3]!);
        const r1 = Number(m[4]);
        const c2 = m[5] ? colNumber(m[5]) : c1;
        const r2 = m[6] ? Number(m[6]) : r1;
        const size = (Math.abs(c2 - c1) + 1) * (Math.abs(r2 - r1) + 1);
        if (size > MAX_RANGE_CELLS) continue;
        let any = false;
        for (let c = Math.min(c1, c2); c <= Math.max(c1, c2) && !any; c++)
          for (let r = Math.min(r1, r2); r <= Math.max(r1, r2) && !any; r++)
            if (!isEmpty(target.cells.get(`${colLetters(c)}${r}`))) any = true;
        if (!any) {
          const where = `${m[3]}${m[4]}${m[5] ? `:${m[5]}${m[6]}` : ""}`;
          empties.push(target === sheet ? where : `${target.name}!${where}`);
        }
      }
      if (refs && empties.length)
        out.push({ at: `${sheet.name}!${ref}`, label: rowLabel(sheet, ref), refs: empties });
    }
  }
  return out;
}

const q = (s: string) => (/[^A-Za-z0-9_]/.test(s) ? `'${s}'` : s);

/** The problems in the analyst's file, as sentences the model can act on (rule numbers as the skill has them). */
export function lintWorkbook(bytes: Uint8Array): BoxProblem[] {
  const sheets = readCells(bytes);
  if (!sheets) return [];
  const problems: BoxProblem[] = [];
  // 1. Names of ours in a cell.
  const named = new Map<string, string[]>();
  for (const s of sheets)
    for (const [ref, c] of s.cells)
      for (const m of (c.text ?? "").matchAll(INTERNAL)) {
        const key = m[0].toLowerCase().startsWith("document://") ? "document://…" : m[0];
        named.set(key, [...(named.get(key) ?? []), `${q(s.name)}!${ref}`]);
      }
  for (const [name, at] of named) {
    const where = `${at.slice(0, 3).join(", ")}${at.length > 3 ? ` and ${at.length - 3} more` : ""}`;
    const fix = /answer\.md/i.test(name)
      ? "The chat answer is not a source: cite the source its [n] mark names, by that source's title."
      : "Name the source as the analyst knows it: its title (and page), with the link only when it is a web link.";
    problems.push({
      check: "names",
      message: `${where} name${at.length === 1 ? "s" : ""} "${name}", a name of ours the analyst never sees. ${fix} (rule 19)`,
    });
  }
  // 2. A sheet of our own notes.
  for (const s of sheets)
    if (NOTES_SHEET.test(s.name))
      problems.push({
        check: "notes_sheet",
        message: `The workbook has a sheet "${s.name}". Our own notes are not the analyst's: remove the sheet. A remark about a number goes in a Notes column beside it; what you could not find goes in /work/out/left_out.json; anything else goes in your printed summary (rule 20).`,
      });
  // 3. What a client would see as unfinished.
  const unnamed = sheets.filter((s) => DEFAULT_SHEET.test(s.name)).map((s) => `"${s.name}"`);
  if (unnamed.length)
    problems.push({
      check: "sheet_names",
      message: `${unnamed.join(", ")} ${unnamed.length === 1 ? "is a name" : "are names"} a spreadsheet app gives a new sheet. Name each sheet for what it holds ("Inputs", "Model", "Revenue by region"), short and at most 31 characters, and quote it in every formula that names it (rules 8a, 14).`,
    });
  for (const s of sheets)
    if (!s.cells.size && !s.drawn)
      problems.push({
        check: "empty_sheet",
        message: `The sheet "${s.name}" is empty. Remove it, or put on it what it was meant to hold.`,
      });
  const typed: string[] = [];
  for (const s of sheets)
    for (const [ref, c] of s.cells)
      if (!c.formula && c.text !== undefined && ERROR_TEXT.test(c.text))
        typed.push(`${q(s.name)}!${ref}`);
  if (typed.length)
    problems.push({
      check: "errors",
      message: `${typed.slice(0, 8).join(", ")}${typed.length > 8 ? ` and ${typed.length - 8} more` : ""} hold${typed.length === 1 ? "s" : ""} an error value typed in as text. Write the figure or the formula that computes it; a figure that could not be found is left out and listed in /work/out/left_out.json (rule 21).`,
    });
  // 4. Inputs left empty, and formulas that read nothing.
  const empty = sheets.flatMap(emptyInputs);
  if (empty.length)
    problems.push({
      check: "empty_inputs",
      message: `${empty.length} input row(s) have no value: ${empty.slice(0, 8).join("; ")}${empty.length > 8 ? `; and ${empty.length - 8} more` : ""}. Find each figure in the inputs (every page; numbers may be grouped by spaces, "78 259"), or leave the row out with every formula that would use it and list it in /work/out/left_out.json (rule 21).`,
    });
  for (const e of emptyReads(sheets).slice(0, 12))
    problems.push({
      check: "empty_reads",
      message: `${e.at}${e.label ? ` (${e.label})` : ""} reads ${e.refs.slice(0, 4).join(", ")}, which ${e.refs.length === 1 ? "is" : "are"} empty, so it computes from nothing. Fill what it reads from the inputs, or leave this formula out with the figures it needs and list them in /work/out/left_out.json (rule 21).`,
    });
  return problems;
}

/** What the script says it left out (/work/out/left_out.json): [{what, why}], or [] when it wrote none or bad JSON. */
export function leftOutOf(
  files: { name: string; bytes: Buffer }[]
): { what: string; why: string }[] {
  const f = files.find((x) => x.name.toLowerCase() === "left_out.json");
  if (!f) return [];
  try {
    const raw = JSON.parse(f.bytes.toString("utf8")) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(
        (x): x is { what: unknown; why?: unknown } => !!x && typeof x === "object" && "what" in x
      )
      .map((x) => ({
        what: String(x.what ?? "")
          .replace(INTERNAL, "the source")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 120),
        why: String(x.why ?? "")
          .replace(INTERNAL, "the source")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 160),
      }))
      .filter((x) => x.what)
      .slice(0, 30);
  } catch {
    return [];
  }
}
