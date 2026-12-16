/**
 * Cell references in a formula, read by a small tokenizer (IronCalc exposes no precedents API): where each reference
 * is, which sheet and cells it names, and what stands either side of it. Strings ("…") and quoted sheet names are
 * skipped whole, so a reference is never read inside a text. Used to expand shared formulas, to move references when
 * rows are inserted (defined names; IronCalc 0.9.1 leaves them where they were), to explain a cell and by the
 * pre-delivery checks.
 */
import { colLetters } from "./xlsx-package.js";

export type Ref = {
  /** The sheet as written (unquoted), or null for the formula's own sheet. */
  sheet: string | null;
  col: number;
  row: number;
  colAbs: boolean;
  rowAbs: boolean;
  /** The far corner of a range ("B2:D9"); absent for one cell. */
  to?: { col: number; row: number; colAbs: boolean; rowAbs: boolean };
  /** Where the reference (sheet prefix included) starts and ends in the formula. */
  start: number;
  end: number;
};

/** "AB" → 28. */
function colNumber(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

/** "B12" → { col: 2, row: 12 }; null when it is not one cell. */
export function cellOf(ref: string): { col: number; row: number } | null {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(ref.trim());
  return m ? { col: colNumber(m[1]!), row: Number(m[2]) } : null;
}

export const cellName = (col: number, row: number) => `${colLetters(col)}${row}`;

const CORNER = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})(?![A-Za-z0-9_(])/;
const SHEET_BARE = /^([A-Za-z_À-￿][A-Za-z0-9_.À-￿]*)!/;

/** Every cell or range reference in a formula ("=" first or not), in order. */
export function refsOf(formula: string): Ref[] {
  const out: Ref[] = [];
  const s = formula;
  let i = 0;
  while (i < s.length) {
    const c = s[i]!;
    if (c === '"') {
      // A text: skip to its closing quote ("" is a quote inside it).
      i++;
      while (i < s.length) {
        if (s[i] === '"' && s[i + 1] === '"') i += 2;
        else if (s[i] === '"') break;
        else i++;
      }
      i++;
      continue;
    }
    const prev = i > 0 ? s[i - 1]! : "";
    // A token starts only after an operator, a bracket, a comma, a space or the start: never inside a name.
    if (prev && /[A-Za-z0-9_.$'\]]/.test(prev)) {
      i++;
      continue;
    }
    const start = i;
    let sheet: string | null = null;
    let at = i;
    if (c === "'") {
      let j = i + 1;
      let name = "";
      while (j < s.length) {
        if (s[j] === "'" && s[j + 1] === "'") {
          name += "'";
          j += 2;
        } else if (s[j] === "'") break;
        else name += s[j++];
      }
      if (s[j + 1] !== "!") {
        i = j + 1;
        continue;
      }
      sheet = name;
      at = j + 2;
    } else {
      const m = SHEET_BARE.exec(s.slice(i));
      if (m) {
        sheet = m[1]!;
        at = i + m[0].length;
      }
    }
    const a = CORNER.exec(s.slice(at));
    if (!a) {
      i = sheet ? at : i + 1;
      continue;
    }
    const ref: Ref = {
      sheet,
      colAbs: a[1] === "$",
      col: colNumber(a[2]!),
      rowAbs: a[3] === "$",
      row: Number(a[4]),
      start,
      end: at + a[0].length,
    };
    if (s[ref.end] === ":") {
      const b = CORNER.exec(s.slice(ref.end + 1));
      if (b) {
        ref.to = {
          colAbs: b[1] === "$",
          col: colNumber(b[2]!),
          rowAbs: b[3] === "$",
          row: Number(b[4]),
        };
        ref.end = ref.end + 1 + b[0].length;
      }
    }
    out.push(ref);
    i = ref.end;
  }
  return out;
}

const corner = (col: number, row: number, colAbs: boolean, rowAbs: boolean) =>
  `${colAbs ? "$" : ""}${colLetters(col)}${rowAbs ? "$" : ""}${row}`;

const quoteSheet = (name: string) =>
  /^[A-Za-z_][A-Za-z0-9_.]*$/.test(name) ? name : `'${name.replace(/'/g, "''")}'`;

/** A reference written back as text, its sheet quoted when it needs it. */
function refText(r: Omit<Ref, "start" | "end">): string {
  const head = r.sheet !== null ? `${quoteSheet(r.sheet)}!` : "";
  const a = corner(r.col, r.row, r.colAbs, r.rowAbs);
  return r.to
    ? `${head}${a}:${corner(r.to.col, r.to.row, r.to.colAbs, r.to.rowAbs)}`
    : `${head}${a}`;
}

/** A formula with each reference replaced by what `map` gives for it (null leaves it as written). */
function mapRefs(formula: string, map: (r: Ref) => Omit<Ref, "start" | "end"> | null): string {
  let out = "";
  let last = 0;
  for (const r of refsOf(formula)) {
    const next = map(r);
    if (!next) continue;
    out += formula.slice(last, r.start) + refText(next);
    last = r.end;
  }
  return out + formula.slice(last);
}

/** A shared formula's text as one of its cells holds it: relative parts moved by (dRow, dCol), absolute ones kept. */
export function shiftFormula(formula: string, dRow: number, dCol: number): string {
  if (!dRow && !dCol) return formula;
  const move = (col: number, row: number, colAbs: boolean, rowAbs: boolean) => ({
    col: colAbs ? col : col + dCol,
    row: rowAbs ? row : row + dRow,
  });
  return mapRefs(formula, (r) => {
    const a = move(r.col, r.row, r.colAbs, r.rowAbs);
    const b = r.to ? move(r.to.col, r.to.row, r.to.colAbs, r.to.rowAbs) : null;
    return {
      ...r,
      ...a,
      ...(r.to && b ? { to: { ...r.to, ...b } } : {}),
    };
  });
}

/**
 * The references after `count` rows are inserted above row `at` of `sheet` (a defined name's formula: every reference
 * names its sheet). A row at or below `at` moves down; a range that spans `at` grows. Others are kept.
 */
export function insertRowsIn(formula: string, sheet: string, at: number, count: number): string {
  const same = (s: string | null) => s !== null && s.toLowerCase() === sheet.toLowerCase();
  return mapRefs(formula, (r) => {
    if (!same(r.sheet)) return null;
    const row = r.row >= at ? r.row + count : r.row;
    const to = r.to ? { ...r.to, row: r.to.row >= at ? r.to.row + count : r.to.row } : undefined;
    if (row === r.row && to?.row === r.to?.row) return null;
    return { ...r, row, ...(to ? { to } : {}) };
  });
}

/** The operator (or bracket, comma) next to a reference on each side, spaces skipped; "" at either end. */
export function besideRef(formula: string, r: Ref): { before: string; after: string } {
  let i = r.start - 1;
  while (i >= 0 && formula[i] === " ") i--;
  let j = r.end;
  while (j < formula.length && formula[j] === " ") j++;
  return { before: i >= 0 ? formula[i]! : "", after: j < formula.length ? formula[j]! : "" };
}
