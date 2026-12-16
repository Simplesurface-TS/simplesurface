/**
 * The pre-delivery checks of a simplesheet (phase 1, folded fix for the 17 Nov walk): code reads the workbook as it
 * will be handed over (the engine's values laid over its cells) and the model's declarations (inputs.json), and finds
 * what is wrong mechanically. Each finding goes back to the model for a fix round (file-maker/simplesheet.ts words
 * it). The model infers; code verifies: no finding guesses what a label means.
 *
 *   year_operand        a formula multiplies or divides by a year (a cell of a run of consecutive years), as
 *                       C4 `=B3*(1+Inputs!$B$3)` and F3 `=B3*C3*D3` did on the walk;
 *   label_operand       a formula multiplies or divides by a text cell (a label or header);
 *   scale_jump          along a run of years, a formula's value changes by more than `jumpRatio` times from one year to
 *                       the next (a warning: asked once; growth from a tiny base can be real);
 *   analyst_unsaid      an input declared "the analyst's" whose figure is in no quote of the analyst's own messages;
 *   analyst_words       a cell on an input's row says the figure is the analyst's when it is not declared so (warning);
 *   assumption_in_facts an input declared Moe's assumption whose figure the workbook's own Facts sheet holds as read;
 *   assumption_in_source an input declared Moe's assumption whose figure a source holds next to the input's words
 *                       (warning);
 *   source_unquoted     an input declared from a source whose quote is not in that source's text, or whose figure is
 *                       not in its quote;
 *   undeclared_input    a typed-in number on an input sheet (or one taken from another sheet by a lone reference)
 *                       that inputs.json does not declare;
 *   duplicate_input     two inputs with the same label, or the same figure of three or more significant digits;
 *   junk                raw extraction left in a visible cell ("####", "&amp;", an HTML tag, "**");
 *   asked_missing       a figure the request gives (its figures and assumptions) that no cell of the workbook holds
 *                       (a warning: the model may not need it; walk 18 Nov: the price was dropped with every revenue
 *                       row);
 *   no_switch           the ask names scenarios (or inputs declare one) and no input cell picks the scenario through
 *                       INDEX/CHOOSE (or another lookup) in a formula.
 */
import { readFigures, type ReadFigure } from "@simplesurface/shared/figures";
import { figuresOf } from "../moe-next/sourced-figures.js";
import {
  besideRef,
  cellName,
  cellOf,
  parseCellRef,
  refsOf,
  sheetNamed,
  type Cell,
  type CellValue,
  type Declared,
  type SheetCells,
  type WorkbookCells,
} from "@simplesurface/sheets-engine";

export type FindingKind =
  | "year_operand"
  | "label_operand"
  | "scale_jump"
  | "analyst_unsaid"
  | "analyst_words"
  | "assumption_in_facts"
  | "assumption_in_source"
  | "source_unquoted"
  | "undeclared_input"
  | "duplicate_input"
  | "junk"
  | "asked_missing"
  | "no_switch";

/** Findings the model may answer by keeping the file as it is: asked once, as questions (loop.ts feedbackFor). */
const WARNINGS: ReadonlySet<FindingKind> = new Set([
  "scale_jump",
  "analyst_words",
  "assumption_in_source",
  "asked_missing",
]);

export type Finding = {
  kind: FindingKind;
  level: "problem" | "warning";
  /** The words' placeholders: cell, ref, value, label, ratio, from, to, quote, other, text. */
  vars: Record<string, string>;
};

type CheckInput = {
  book: WorkbookCells;
  inputs: Declared[];
  /** The analyst's own messages in the chat, joined. */
  said: string;
  /** The sources' texts, by the title the model cites them by. */
  sources: { title: string; text: string }[];
  /** The ask names scenarios (rule:sheets.SCENARIO_ASK on the request). */
  scenariosAsked: boolean;
  /** Raw extraction in a visible cell. */
  junk: RegExp;
  /** Words on an input's row that say the figure is the analyst's (rule:sheets.ANALYST_WORDS). */
  analystWords: RegExp;
  /** The change from one year to the next past which a value is out of scale (setting:sheets.jump_ratio). */
  jumpRatio: number;
  /** The request's figure and assumption clauses (file-maker/simplesheet.ts SheetContext.asked). */
  asked?: string[];
  /**
   * Inputs code marked Moe's assumption because no source holds them (provenance.ts reconcileInputs): never asked to be
   * declared a source again, which would undo the mark round after round.
   */
  marked?: (d: Declared) => boolean;
};

const SKIP_SHEETS = /^(ties|sources?)$/i;
const INPUT_SHEET = /input|assumption/i;
const LOOKUPS =
  /\b(?:CHOOSE|INDEX|SWITCH|IF|IFS|MATCH|VLOOKUP|HLOOKUP|LOOKUP|OFFSET|XLOOKUP)\s*\(/i;

const num = (v: CellValue | undefined): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

const fmtNum = (n: number) =>
  Math.abs(n) >= 1000 || Number.isInteger(n)
    ? n.toLocaleString("en-US", { maximumFractionDigits: 2 })
    : String(Number(n.toPrecision(6)));

const at = (sheet: string, ref: string) =>
  /^[A-Za-z_][A-Za-z0-9_]*$/.test(sheet) ? `${sheet}!${ref}` : `'${sheet}'!${ref}`;

const isYearValue = (v: number | null): v is number =>
  v !== null && Number.isInteger(v) && v >= 1900 && v <= 2100;

/** A cell of a run of consecutive years: a year with the year before or after it in a cell beside it. */
function yearCells(sheet: SheetCells): Set<string> {
  const out = new Set<string>();
  for (const [ref, c] of sheet.cells) {
    const y = num(c.v);
    if (!isYearValue(y)) continue;
    const p = cellOf(ref)!;
    const near = [
      [p.col, p.row - 1],
      [p.col, p.row + 1],
      [p.col - 1, p.row],
      [p.col + 1, p.row],
    ];
    if (
      near.some(([col, row]) => {
        const n = col! > 0 && row! > 0 ? num(sheet.cells.get(cellName(col!, row!))?.v) : null;
        return n !== null && Math.abs(n - y) === 1;
      })
    )
      out.add(ref);
  }
  return out;
}

/** Runs of 3+ consecutive years down a column or across a row: each the cells along it, in order. */
function yearRuns(
  sheet: SheetCells,
  years: Set<string>
): { down: boolean; cells: { col: number; row: number }[] }[] {
  const runs: { down: boolean; cells: { col: number; row: number }[] }[] = [];
  for (const down of [true, false]) {
    const seen = new Set<string>();
    for (const ref of years) {
      if (seen.has(ref)) continue;
      const p = cellOf(ref)!;
      const prev = down ? cellName(p.col, p.row - 1) : cellName(p.col - 1, p.row);
      const pv = num(sheet.cells.get(prev)?.v);
      if (years.has(prev) && pv !== null && pv + 1 === num(sheet.cells.get(ref)?.v)) continue;
      const cells = [p];
      for (;;) {
        const last = cells.at(-1)!;
        const next = down
          ? { col: last.col, row: last.row + 1 }
          : { col: last.col + 1, row: last.row };
        const nr = cellName(next.col, next.row);
        const lv = num(sheet.cells.get(cellName(last.col, last.row))?.v)!;
        if (!years.has(nr) || num(sheet.cells.get(nr)?.v) !== lv + 1) break;
        cells.push(next);
        seen.add(nr);
      }
      if (cells.length >= 3) runs.push({ down, cells });
    }
  }
  return runs;
}

/** The text of the row a cell sits on, for a finding's label: the first text cell left of it. */
function rowLabel(sheet: SheetCells, col: number, row: number): string {
  for (let c = col - 1; c >= 1; c--) {
    const v = sheet.cells.get(cellName(c, row))?.v;
    if (typeof v === "string" && v.trim()) return v.trim().slice(0, 80);
  }
  return "";
}

/** Whether a figure written in a text is the number `v` (as written, scale applied, or a per cent of it). */
function figureIs(f: ReadFigure, v: number): boolean {
  const near = (a: number, b: number) =>
    Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
  const tries = [f.value, f.shown];
  if (f.unit === "%") tries.push(f.value / 100, f.shown / 100);
  return tries.some((t) => near(t, v));
}

const squash = (s: string) =>
  s
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‒-―−]/g, "-")
    .replace(/\s+/g, " ")
    .trim();

/** Significant digits of a number as stored: 7374 has 4, 2.31 has 3, 0.05 and 20 have 1. */
function significant(v: number): number {
  const s = Math.abs(v)
    .toPrecision(12)
    .replace(/e.*$/, "")
    .replace(".", "")
    .replace(/^0+/, "")
    .replace(/0+$/, "");
  return s.length;
}

const STOP = new Set(
  "the and for with from that this year years per unit units total base case high low million billion share price annual".split(
    " "
  )
);
const labelWords = (label: string) =>
  (label.toLowerCase().match(/[\p{L}]{4,}/gu) ?? []).filter((w) => !STOP.has(w));

/** Every finding, in the order the model should read them. */
export function checkSimplesheet(input: CheckInput): Finding[] {
  const { book } = input;
  const out: Finding[] = [];
  const add = (kind: FindingKind, vars: Record<string, string>) =>
    out.push({ kind, level: WARNINGS.has(kind) ? "warning" : "problem", vars });
  const sheetOf = (name: string | null, own: SheetCells) =>
    name === null ? own : sheetNamed(book, name);
  const years = new Map(book.sheets.map((s) => [s.name, yearCells(s)]));

  // Formulas over a year or a label: one finding per column of like formulas, with how many more it covers.
  const like = new Map<string, Finding>();
  const once = (kind: FindingKind, key: string, vars: Record<string, string>) => {
    const had = like.get(key);
    if (had) {
      had.vars.n = String(Number(had.vars.n) + 1);
      return;
    }
    const f: Finding = { kind, level: "problem", vars: { ...vars, n: "0" } };
    like.set(key, f);
    out.push(f);
  };
  for (const sheet of book.sheets) {
    if (SKIP_SHEETS.test(sheet.name)) continue;
    for (const [ref, c] of sheet.cells) {
      if (!c.f) continue;
      for (const r of refsOf(c.f)) {
        if (r.to) continue;
        const { before, after } = besideRef(c.f, r);
        if (!/[*/^]/.test(before + after)) continue;
        const target = sheetOf(r.sheet, sheet);
        if (!target) continue;
        const tref = cellName(r.col, r.row);
        const tv = target.cells.get(tref)?.v;
        const where = at(sheet.name, ref);
        const what = target === sheet ? tref : at(target.name, tref);
        const key = `${sheet.name}|${cellOf(ref)!.col}|${target.name}|${r.col}`;
        if (years.get(target.name)?.has(tref))
          once("year_operand", key, {
            cell: where,
            ref: what,
            value: String(tv),
            formula: `=${c.f}`,
          });
        else if (typeof tv === "string" && tv.trim())
          once("label_operand", key, {
            cell: where,
            ref: what,
            text: tv.trim().slice(0, 60),
            formula: `=${c.f}`,
          });
      }
    }
  }

  // Out of scale along a run of years.
  for (const sheet of book.sheets) {
    if (SKIP_SHEETS.test(sheet.name)) continue;
    const ys = years.get(sheet.name)!;
    // One finding per line of the sheet (a column down a run of years, a row across one), whatever runs it crosses.
    const lines = new Set<string>();
    for (const run of yearRuns(sheet, ys)) {
      for (const [ref, c] of sheet.cells) {
        if (!c.f) continue;
        const p = cellOf(ref)!;
        const line = run.down ? p.col : p.row;
        const along = run.down ? p.row : p.col;
        const first = run.down ? run.cells[0]!.row : run.cells[0]!.col;
        const last = run.down ? run.cells.at(-1)!.row : run.cells.at(-1)!.col;
        if (
          lines.has(`${run.down}|${line}`) ||
          along < first ||
          along >= last ||
          line === (run.down ? run.cells[0]!.col : run.cells[0]!.row)
        )
          continue;
        const nextRef = run.down ? cellName(p.col, p.row + 1) : cellName(p.col + 1, p.row);
        const next = sheet.cells.get(nextRef);
        const a = num(c.v);
        const b = num(next?.v);
        if (!next?.f || a === null || b === null || !a || !b) continue;
        const ratio = Math.abs(b / a);
        if (ratio <= input.jumpRatio && ratio >= 1 / input.jumpRatio) continue;
        lines.add(`${run.down}|${line}`);
        add("scale_jump", {
          from: at(sheet.name, ref),
          to: at(sheet.name, nextRef),
          before: fmtNum(a),
          after: fmtNum(b),
          ratio:
            ratio >= 1 ? `${fmtNum(Math.round(ratio))}×` : `1/${fmtNum(Math.round(1 / ratio))}`,
          label:
            rowLabel(sheet, p.col, p.row) ||
            (run.down
              ? String(sheet.cells.get(cellName(p.col, run.cells[0]!.row - 1))?.v ?? "")
              : ""),
          limit: String(input.jumpRatio),
        });
      }
    }
  }

  // The inputs' labels against what the analyst said, the sources and the Facts sheet.
  const saidFigures = readFigures(input.said, { every: true });
  const facts = book.sheets.filter((s) => /^facts?$/i.test(s.name));
  const valueOf = (d: Declared) => num(sheetNamed(book, d.sheet)?.cells.get(d.cell)?.v);
  for (const d of input.inputs) {
    const v = valueOf(d);
    const where = at(d.sheet, d.cell);
    const vars = { cell: where, label: d.label, value: v === null ? "" : fmtNum(v) };
    if (d.basis === "analyst" && v !== null) {
      const quoted = d.quote && squash(input.said).includes(squash(d.quote));
      const inQuote = quoted && readFigures(d.quote, { every: true }).some((f) => figureIs(f, v));
      if (!inQuote && !saidFigures.some((f) => figureIs(f, v))) add("analyst_unsaid", vars);
    }
    if (d.basis === "assumption" && v !== null && !isYearValue(v) && !input.marked?.(d)) {
      const fact = facts
        .flatMap((s) => [...s.cells].map(([ref, c]) => ({ s, ref, c })))
        .find(
          ({ c }) =>
            !c.f &&
            num(c.v) !== null &&
            significant(v) >= 2 &&
            Math.abs(num(c.v)! - v) <= 1e-9 * Math.max(1, Math.abs(v))
        );
      if (fact) add("assumption_in_facts", { ...vars, other: at(fact.s.name, fact.ref) });
      else {
        // A precise figure needs one of the input's words beside it in the source; a round one (20, 5%) needs two.
        const words = labelWords(d.label);
        const need = significant(v) >= 2 ? 1 : 2;
        for (const s of input.sources) {
          const hit = readFigures(s.text, { every: true }).find((f) => {
            if (!figureIs(f, v)) return false;
            const near = s.text.slice(Math.max(0, f.start - 150), f.end + 150).toLowerCase();
            return words.filter((w) => near.includes(w)).length >= need;
          });
          if (hit) {
            add("assumption_in_source", {
              ...vars,
              source: s.title,
              quote: s.text
                .slice(Math.max(0, hit.start - 60), hit.end + 40)
                .replace(/\s+/g, " ")
                .trim(),
            });
            break;
          }
        }
      }
    }
    if (d.basis === "source" && v !== null) {
      const text = input.sources.map((s) => s.text).join("\n");
      const quoted = !!d.quote && squash(text).includes(squash(d.quote));
      const inQuote = quoted && readFigures(d.quote, { every: true }).some((f) => figureIs(f, v));
      if (!inQuote) add("source_unquoted", { ...vars, quote: d.quote.slice(0, 160) });
    }
    // A cell on the input's own row that says the figure is the analyst's, when it is not declared so.
    if (d.basis !== "analyst") {
      const sheet = sheetNamed(book, d.sheet);
      const p = cellOf(d.cell)!;
      for (const [ref, c] of sheet?.cells ?? []) {
        if (cellOf(ref)!.row !== p.row || typeof c.v !== "string" || c.f) continue;
        if (input.analystWords.test(c.v)) {
          add("analyst_words", { ...vars, text: c.v.slice(0, 120), other: at(d.sheet, ref) });
          break;
        }
      }
    }
  }

  // Typed-in numbers on an input sheet that no declaration names.
  const declared = new Set(input.inputs.map((d) => `${d.sheet.toLowerCase()}!${d.cell}`));
  for (const sheet of book.sheets) {
    if (!INPUT_SHEET.test(sheet.name)) continue;
    const ys = years.get(sheet.name)!;
    for (const [ref, c] of sheet.cells) {
      // A typed-in number, or one taken from another sheet by a lone reference (`='Facts'!C3`, walk 18 Nov: the one
      // sourced input had no Sources row): either is an input the model must declare.
      const ref1 = c.f ? parseCellRef(c.f.trim()) : null;
      const linked = !!ref1 && ref1.sheet.toLowerCase() !== sheet.name.toLowerCase();
      if ((c.f && !linked) || num(c.v) === null || ys.has(ref) || cellOf(ref)!.row === 1) continue;
      if (declared.has(`${sheet.name.toLowerCase()}!${ref}`)) continue;
      const p = cellOf(ref)!;
      add("undeclared_input", {
        cell: at(sheet.name, ref),
        label: rowLabel(sheet, p.col, p.row),
        value: fmtNum(num(c.v)!),
      });
    }
  }

  // Duplicates: the same label twice, or the same precise figure twice.
  for (let i = 0; i < input.inputs.length; i++)
    for (let j = i + 1; j < input.inputs.length; j++) {
      const a = input.inputs[i]!;
      const b = input.inputs[j]!;
      const va = valueOf(a);
      const vb = valueOf(b);
      const sameLabel = squash(a.label) === squash(b.label);
      const sameFigure = va !== null && vb !== null && va === vb && significant(va) >= 3;
      if (sameLabel || sameFigure)
        add("duplicate_input", {
          cell: at(a.sheet, a.cell),
          other: at(b.sheet, b.cell),
          label: a.label,
          value: va === null ? "" : fmtNum(va),
        });
    }

  // Raw extraction in a visible cell.
  for (const sheet of book.sheets)
    for (const [ref, c] of sheet.cells) {
      if (typeof c.v !== "string" || !c.v) continue;
      const m = input.junk.exec(c.v);
      if (m) add("junk", { cell: at(sheet.name, ref), text: m[0].slice(0, 40) });
    }

  // A figure the request gives that no cell holds (typed in or computed; the Sources and Ties sheets aside).
  const held: number[] = [];
  for (const sheet of book.sheets)
    if (!SKIP_SHEETS.test(sheet.name))
      for (const c of sheet.cells.values()) {
        const v = num(c.v);
        if (v !== null) held.push(v);
      }
  const missing = new Set<string>();
  for (const clause of input.asked ?? []) {
    for (const f of figuresOf(clause)) {
      if (held.some((v) => figureIs(f, v))) continue;
      const figure = clause.slice(f.start, f.end).trim();
      if (missing.has(figure)) continue;
      missing.add(figure);
      add("asked_missing", { figure, clause: clause.slice(0, 160) });
      if (missing.size >= 8) break;
    }
  }

  // The scenario switch.
  const scenarioInputs = input.inputs.some((d) => d.switch);
  if (input.scenariosAsked || scenarioInputs) {
    const sw = input.inputs.find((d) => d.switch);
    const used =
      (!!sw &&
        book.sheets.some((s) =>
          [...s.cells.values()].some(
            (c: Cell) =>
              !!c.f &&
              LOOKUPS.test(c.f) &&
              refsOf(c.f).some((r) => {
                const t = r.sheet === null ? s : sheetNamed(book, r.sheet);
                return t?.name === sw.sheet && cellName(r.col, r.row) === sw.cell;
              })
          )
        )) ||
      // Through a defined name ("Scenario") the formulas use.
      (!!sw &&
        book.names.some(
          (n) =>
            refsOf(n.formula).some(
              (r) =>
                r.sheet?.toLowerCase() === sw.sheet.toLowerCase() &&
                cellName(r.col, r.row) === sw.cell
            ) &&
            book.sheets.some((s) =>
              [...s.cells.values()].some(
                (c) => !!c.f && LOOKUPS.test(c.f) && new RegExp(`\\b${n.name}\\b`, "i").test(c.f)
              )
            )
        ));
    if (!used) add("no_switch", { cell: sw ? at(sw.sheet, sw.cell) : "" });
  }
  // Problems first, then the questions: a capped list never loses a problem to a question.
  return [...out.filter((f) => f.level === "problem"), ...out.filter((f) => f.level === "warning")];
}
