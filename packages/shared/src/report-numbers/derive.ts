/**
 * Numbers worked out by code from a parsed table (checklist row 17): shares,
 * year-on-year growth, CAGR, change in points, totals, and a consistency check
 * of parts against their total. Pure.
 *
 * Every derived value records its inputs (the cells, as written, with their
 * citations and engine field ids) and its formula, so a screen can say
 * "worked out from …". Nothing is derived across different units, currencies,
 * per cent vs level, period bases (FY vs calendar) or periods: those come
 * back refused, with the reason.
 */

import { sameMeasure, samePeriod, type Measure, type Period } from "./read.js";
import {
  isNumber,
  type Cite,
  type NumberCell,
  type ParsedTable,
  type TableColumn,
} from "./tables.js";

/** One figure a derived value is built from. */
export interface Operand {
  row: number;
  col: number;
  /** "FY2025 · E2W sales", "Ola Electric · FY2025 share". */
  label: string;
  /** As the section writes it: "12,03,223", "29.76%". */
  written: string;
  /** Unscaled (29.76 for 29.76%). */
  value: number;
  decimals: number;
  measure: Measure;
  /** A rate of change (growth column): never summed, shared or grown again. */
  rate: boolean;
  period: Period | null;
  cites: Cite[];
  fieldIds: string[];
  /** Written with Indian digit grouping or lakh/crore. */
  indian: boolean;
  /** Words in brackets after the figure ("takeaway & fast-food restaurants"), or its second
   *  spelling ("also written as 1.149 million"). */
  note: string | null;
}

export type DerivedKind =
  | "growth"
  | "cagr"
  | "change_pp"
  | "share"
  | "ratio"
  | "total"
  | "consistency";

export interface Derived {
  kind: DerivedKind;
  /**
   * growth, cagr, share: a per cent (18.76 is 18.76%). change_pp: percentage points.
   * ratio: how many times the first is the second (66.7 is "67×"), with no unit.
   * total, consistency: the parts' sum, unscaled, in the parts' measure.
   */
  value: number;
  unit: "%" | "pp" | Measure;
  /** "12,03,223 ÷ 10,13,162 − 1 = 18.8%". */
  formula: string;
  /** "Worked out from FY2024 · E2W sales and FY2025 · E2W sales". */
  workedOutFrom: string;
  inputs: Operand[];
  /** growth, cagr, change_pp: the later period; share, total: the parts' period. */
  period: Period | null;
  /** growth, cagr, change_pp: the earlier period. */
  from?: Period | null;
  /** consistency only: the total the parts are checked against. */
  check?: {
    stated: number;
    /** "row": a Total row states it. "implied_100": shares with an "Others" row make a whole. */
    statedFrom: "row" | "implied_100";
    /** How far the parts are off it, relative (0.101 is 10.1%). */
    off: number;
    /** Off by more than 1%. */
    flagged: boolean;
  };
}

export interface Refused {
  kind: DerivedKind;
  reason: string;
  inputs: Operand[];
}

export type Derivation = { ok: true; derived: Derived } | { ok: false; refused: Refused };

/** Parts may miss their total by this much (relative) before the check flags them. */
export const CONSISTENCY_TOLERANCE = 0.01;

/* ── Formatting (formulas only; titles format for themselves) ──────── */

export function formatPlain(n: number, decimals = 1): string {
  const r = Number(n.toFixed(decimals));
  const s = Math.abs(r).toLocaleString("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals,
  });
  return r < 0 ? `−${s}` : s;
}

const pct = (n: number) => `${formatPlain(n)}%`;
const list = (xs: string[]) =>
  xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;

function done(kind: DerivedKind, d: Omit<Derived, "kind" | "workedOutFrom">): Derivation {
  return {
    ok: true,
    derived: { kind, ...d, workedOutFrom: `Worked out from ${list(d.inputs.map((i) => i.label))}` },
  };
}

const refuse = (kind: DerivedKind, reason: string, inputs: Operand[]): Derivation => ({
  ok: false,
  refused: { kind, reason, inputs },
});

function measureText(m: Measure): string {
  if (m.percent) return "a per cent";
  return [m.currency, m.unit].filter(Boolean).join(" ") || "a plain number";
}

/** Why two figures cannot be combined, or null when they can. */
function mismatch(a: Operand, b: Operand): string | null {
  if (a.rate || b.rate) return "a rate of change is not summed, shared or grown again";
  if (a.measure.percent !== b.measure.percent)
    return `different units (${measureText(a.measure)} and ${measureText(b.measure)})`;
  if (a.measure.currency !== b.measure.currency)
    return `different currencies (${a.measure.currency ?? "none"} and ${b.measure.currency ?? "none"})`;
  if (!sameMeasure(a.measure, b.measure))
    return `different units (${measureText(a.measure)} and ${measureText(b.measure)})`;
  return null;
}

/** Why two figures are not two points of one time line, or null. */
function timeMismatch(a: Operand, b: Operand): string | null {
  if (!a.period || !b.period) return "a figure has no period";
  if (a.period.basis !== b.period.basis)
    return `different period bases (${a.period.label} and ${b.period.label})`;
  if (b.period.year <= a.period.year) return `${b.period.label} is not after ${a.period.label}`;
  return null;
}

/* ── The derivations ───────────────────────────────────────────────── */

/** Year-on-year growth from `a` (the earlier year) to `b` (the next). */
export function growth(a: Operand, b: Operand): Derivation {
  const why = mismatch(a, b) ?? timeMismatch(a, b);
  if (why) return refuse("growth", why, [a, b]);
  if (a.measure.percent)
    return refuse("growth", "a per cent changes in points, not per cent", [a, b]);
  if (b.period!.year - a.period!.year !== 1)
    return refuse("growth", `${a.period!.label} and ${b.period!.label} are not one year apart`, [
      a,
      b,
    ]);
  if (a.value <= 0) return refuse("growth", "the earlier figure is not above zero", [a, b]);
  const value = (b.value / a.value - 1) * 100;
  return done("growth", {
    value,
    unit: "%",
    formula: `${b.written} ÷ ${a.written} − 1 = ${pct(value)}`,
    inputs: [a, b],
    period: b.period,
    from: a.period,
  });
}

/** Compound annual growth from `a` to `b`, two or more years apart. */
export function cagr(a: Operand, b: Operand): Derivation {
  const why = mismatch(a, b) ?? timeMismatch(a, b);
  if (why) return refuse("cagr", why, [a, b]);
  if (a.measure.percent)
    return refuse("cagr", "a per cent changes in points, not per cent", [a, b]);
  const years = b.period!.year - a.period!.year;
  if (years < 2) return refuse("cagr", "fewer than two years apart", [a, b]);
  if (a.value <= 0 || b.value <= 0) return refuse("cagr", "a figure is not above zero", [a, b]);
  const value = ((b.value / a.value) ** (1 / years) - 1) * 100;
  return done("cagr", {
    value,
    unit: "%",
    formula: `(${b.written} ÷ ${a.written})^(1/${years}) − 1 = ${pct(value)}`,
    inputs: [a, b],
    period: b.period,
    from: a.period,
  });
}

/** Change in percentage points from `a` to `b` (two per cents of the same thing). */
export function changePoints(a: Operand, b: Operand): Derivation {
  const why = mismatch(a, b) ?? timeMismatch(a, b);
  if (why) return refuse("change_pp", why, [a, b]);
  if (!a.measure.percent) return refuse("change_pp", "not a per cent", [a, b]);
  const value = b.value - a.value;
  return done("change_pp", {
    value,
    unit: "pp",
    formula: `${b.written} − ${a.written} = ${formatPlain(value, 2)} pp`,
    inputs: [a, b],
    period: b.period,
    from: a.period,
  });
}

function partsProblem(parts: Operand[]): string | null {
  if (parts.length < 2) return "fewer than two parts";
  for (const p of parts.slice(1)) {
    const why = mismatch(parts[0]!, p);
    if (why) return why;
    if (!samePeriod(parts[0]!.period, p.period))
      return `different periods (${parts[0]!.period?.label ?? "none"} and ${p.period?.label ?? "none"})`;
  }
  return null;
}

/** The sum of parts (same measure, same period). */
export function total(parts: Operand[]): Derivation {
  const why = partsProblem(parts);
  if (why) return refuse("total", why, parts);
  const value = parts.reduce((s, p) => s + p.value, 0);
  const shown = parts[0]!.measure.percent ? pct(value) : formatPlain(value, 2);
  return done("total", {
    value,
    unit: parts[0]!.measure,
    formula: `${parts.map((p) => p.written).join(" + ")} = ${shown}`,
    inputs: parts,
    period: parts[0]!.period,
  });
}

/** A part's share of a stated total (a Total row). */
export function share(part: Operand, whole: Operand): Derivation {
  const why = mismatch(part, whole);
  if (why) return refuse("share", why, [part, whole]);
  if (part.measure.percent) return refuse("share", "already a per cent", [part, whole]);
  if (!samePeriod(part.period, whole.period))
    return refuse(
      "share",
      `different periods (${part.period?.label ?? "none"} and ${whole.period?.label ?? "none"})`,
      [part, whole]
    );
  if (whole.value <= 0) return refuse("share", "the total is not above zero", [part, whole]);
  const value = (part.value / whole.value) * 100;
  return done("share", {
    value,
    unit: "%",
    formula: `${part.written} ÷ ${whole.written} = ${pct(value)}`,
    inputs: [part, whole],
    period: part.period,
  });
}

/** How many times `a` is `b` ("600,000 ÷ 9,000 = 67×"): two levels of one measure, both above zero. */
export function ratio(a: Operand, b: Operand): Derivation {
  const why = mismatch(a, b);
  if (why) return refuse("ratio", why, [a, b]);
  if (a.value <= 0 || b.value <= 0) return refuse("ratio", "a figure is not above zero", [a, b]);
  const value = a.value / b.value;
  return done("ratio", {
    value,
    unit: { unit: null, currency: null, percent: false, scale: null },
    formula: `${a.written} ÷ ${b.written} = ${formatPlain(value, value >= 10 ? 0 : 1)}×`,
    inputs: [a, b],
    period: samePeriod(a.period, b.period) ? a.period : null,
  });
}

/** A part's share of the sum of all parts (a complete breakdown with no Total row). */
export function shareOfParts(part: Operand, parts: Operand[]): Derivation {
  const sum = total(parts);
  if (!sum.ok) return refuse("share", sum.refused.reason, sum.refused.inputs);
  if (part.measure.percent) return refuse("share", "already a per cent", parts);
  if (sum.derived.value <= 0) return refuse("share", "the parts do not sum above zero", parts);
  const value = (part.value / sum.derived.value) * 100;
  return done("share", {
    value,
    unit: "%",
    formula: `${part.written} ÷ (${parts.map((p) => p.written).join(" + ")}) = ${pct(value)}`,
    inputs: [part, ...parts.filter((p) => p !== part)],
    period: part.period,
  });
}

/** Parts against their total: a Total row, or 100% for shares that include an "Others" row. */
export function consistency(parts: Operand[], stated: Operand | "implied_100"): Derivation {
  const sum = total(parts);
  if (!sum.ok) return refuse("consistency", sum.refused.reason, sum.refused.inputs);
  let target: number;
  let inputs = parts;
  if (stated === "implied_100") {
    if (!parts[0]!.measure.percent)
      return refuse("consistency", "only shares in per cent make an implied 100%", parts);
    target = 100;
  } else {
    const why = mismatch(parts[0]!, stated);
    if (why) return refuse("consistency", why, [...parts, stated]);
    if (!samePeriod(parts[0]!.period, stated.period))
      return refuse("consistency", "the total is for a different period", [...parts, stated]);
    target = stated.value;
    inputs = [...parts, stated];
  }
  if (target === 0) return refuse("consistency", "the total is zero", inputs);
  const off = Math.abs(sum.derived.value - target) / Math.abs(target);
  const flagged = off > CONSISTENCY_TOLERANCE;
  const pctParts = parts[0]!.measure.percent;
  const sumText = pctParts ? pct(sum.derived.value) : formatPlain(sum.derived.value, 2);
  const targetText = stated === "implied_100" ? "100%" : stated.written;
  return done("consistency", {
    value: sum.derived.value,
    unit: parts[0]!.measure,
    formula: `${parts.map((p) => p.written).join(" + ")} = ${sumText}, against ${targetText}: off by ${pct(off * 100)}`,
    inputs,
    period: parts[0]!.period,
    check: {
      stated: target,
      statedFrom: stated === "implied_100" ? "implied_100" : "row",
      off,
      flagged,
    },
  });
}

/* ── A whole table ─────────────────────────────────────────────────── */

const TOTAL_ROW = /^(total|grand total|overall|all|market total|industry total)\b/i;
const OTHERS_ROW =
  /^(others?|all others|rest( of .*)?|remaining|other (oems|players|companies|brands))$/i;

export function operand(t: ParsedTable, row: number, col: number): Operand | null {
  const cell = t.rows[row]?.cells[col];
  if (!isNumber(cell)) return null;
  return operandOf(t, cell);
}

function operandOf(t: ParsedTable, cell: NumberCell): Operand {
  const column = t.columns[cell.col]!;
  const r = t.rows[cell.row]!;
  const colName = column.name || column.header;
  return {
    row: cell.row,
    col: cell.col,
    label: r.period ? `${r.label} · ${colName}` : `${r.label} · ${column.header}`,
    written: cell.written,
    value: cell.value,
    decimals: cell.decimals,
    measure: cell.measure,
    rate: column.rate,
    period: cell.period,
    cites: cell.cites,
    fieldIds: cell.fieldIds,
    indian: cell.indian,
    note: cell.note,
  };
}

/** One column of an entities table (or one period of a time_cols table) read as a breakdown. */
export interface Breakdown {
  col: number;
  period: Period | null;
  /** Rows that are parts (not the Total row), in table order. */
  partRows: number[];
  othersRow: number | null;
  totalRow: number | null;
  /** Parts with no figure (an empty "Others" cell): no sum or share is worked out. */
  missingRows: number[];
  /** The parts make a whole: a Total row states it, or an "Others" row closes it. */
  complete: boolean;
  /** The consistency check: true passed, false flagged, null not checkable. */
  consistent: boolean | null;
}

export interface TableDerivations {
  derived: Derived[];
  refused: Refused[];
  breakdowns: Breakdown[];
}

function breakdownOf(t: ParsedTable, col: TableColumn, out: TableDerivations): Breakdown {
  const totalRow = t.rows.find((r) => TOTAL_ROW.test(r.label))?.index ?? null;
  const othersRow = t.rows.find((r) => OTHERS_ROW.test(r.label))?.index ?? null;
  const partRows = t.rows.filter((r) => r.index !== totalRow).map((r) => r.index);
  const parts = partRows.map((r) => operand(t, r, col.index));
  const missingRows = partRows.filter((_, i) => !parts[i]);
  const complete = totalRow !== null || othersRow !== null;
  const b: Breakdown = {
    col: col.index,
    period: col.period,
    partRows,
    othersRow,
    totalRow,
    missingRows,
    complete,
    consistent: null,
  };
  if (!complete || col.rate) return b;
  const got = parts.filter((p): p is Operand => !!p);
  // Per cents by the cells' own signs ("21%" under "FY2025 share"), not only the header's.
  const percent = got.length > 0 && got.every((p) => p.measure.percent);
  const push = (d: Derivation) =>
    d.ok ? out.derived.push(d.derived) : out.refused.push(d.refused);
  if (missingRows.length) {
    const names = missingRows.map((r) => t.rows[r]!.label).join(", ");
    out.refused.push({ kind: "consistency", reason: `no figure for ${names}`, inputs: got });
    return b;
  }
  const stated = totalRow !== null ? operand(t, totalRow, col.index) : null;
  const check =
    stated !== null
      ? consistency(got, stated)
      : othersRow !== null && percent
        ? consistency(got, "implied_100")
        : null;
  if (check) {
    push(check);
    b.consistent = check.ok ? !check.derived.check!.flagged : null;
  }
  if (!percent) {
    if (stated === null) push(total(got));
    for (const p of got) push(stated ? share(p, stated) : shareOfParts(p, got));
  }
  return b;
}

/** Everything code can work out from one table. */
export function deriveTable(t: ParsedTable): TableDerivations {
  const out: TableDerivations = { derived: [], refused: [], breakdowns: [] };
  const push = (d: Derivation) =>
    d.ok ? out.derived.push(d.derived) : out.refused.push(d.refused);
  const valueCols = t.columns.filter((c) => c.role === "value");
  /** Consecutive points of a series: growth (or points), and CAGR first to last. */
  const overTime = (points: Operand[]) => {
    if (points.length < 2 || points[0]!.rate) return;
    const pctSeries = points[0]!.measure.percent;
    for (let i = 1; i < points.length; i++)
      push(
        pctSeries ? changePoints(points[i - 1]!, points[i]!) : growth(points[i - 1]!, points[i]!)
      );
    if (points.length > 2)
      push(
        pctSeries
          ? changePoints(points[0]!, points[points.length - 1]!)
          : cagr(points[0]!, points[points.length - 1]!)
      );
  };
  const byYear = (a: Operand, b: Operand) => (a.period?.year ?? 0) - (b.period?.year ?? 0);

  if (t.shape === "time_rows") {
    for (const col of valueCols) {
      const points = t.rows
        .map((r) => operand(t, r.index, col.index))
        .filter((p): p is Operand => !!p)
        .sort(byYear);
      overTime(points);
    }
    return out;
  }
  const periodCols = valueCols
    .filter((c) => c.period)
    .sort((a, b) => a.period!.year - b.period!.year);
  if (t.shape === "time_cols") {
    for (const r of t.rows) {
      const points = periodCols
        .map((c) => operand(t, r.index, c.index))
        .filter((p): p is Operand => !!p);
      overTime(points);
    }
  }
  for (const col of valueCols) out.breakdowns.push(breakdownOf(t, col, out));
  return out;
}
