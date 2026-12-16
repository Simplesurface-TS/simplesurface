/**
 * Action titles (checklist row 10): a slide title that states the takeaway,
 * filled in by templates from that slide's own values and the numbers worked
 * out from them — never written by a model, so no number can drift. Pure.
 *
 *   a level over time    "E2W sales rose 21% to 14.5 lakh units in FY2026"
 *   a per cent over time "Penetration rose from 1.78% to 6.60% between FY2022 and FY2026"
 *   a stated rate        "UK QSR sales fell 2.1% to £23.7bn in 2024"
 *   a whole's parts      "TVS Motor, Bajaj Auto and Ather Energy held 62% in FY2026"
 *   a ranking            "Ola Electric led with 29.76% in FY2025"
 *
 * At most 12 words, plain words, lakh and crore where the source writes
 * Indian numbers. A template that would state a number the grader doubts, a
 * figure with a note that narrows it, a share of parts that do not add up, or
 * run long gives way to the next; when
 * none holds, the title is the fallback (the section's or part's title).
 */

import {
  cagr,
  changePoints,
  growth,
  operand,
  share,
  shareOfParts,
  total,
  type Breakdown,
  type Derived,
  type Operand,
  type TableDerivations,
} from "./derive.js";
import type { ChartPlan } from "./plan.js";
import { isNumber, type ParsedTable } from "./tables.js";

export const MAX_TITLE_WORDS = 12;

export interface TitleOptions {
  /** The section's (or part's) title, used when nothing solid can be said. */
  fallback: string;
  /** Engine field ids the grader marked "check this": a title never states them. */
  doubtful?: ReadonlySet<string>;
}

export interface ActionTitle {
  text: string;
  /** Which template made it, or "fallback". */
  template:
    | "level_growth"
    | "level_cagr"
    | "stated_rate"
    | "percent_change"
    | "parts"
    | "leader"
    | "fallback";
  /** The figures the title states or is worked out from (empty for the fallback). */
  inputs: Operand[];
  /** The numbers worked out for it. */
  derived: Derived[];
}

type Attempt = Omit<ActionTitle, "template"> & {
  template: Exclude<ActionTitle["template"], "fallback">;
};

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/* ── Numbers in words ──────────────────────────────────────────────── */

const SYMBOL: Record<string, string> = { INR: "₹", USD: "$", GBP: "£", EUR: "€" };

function sig3(n: number): string {
  if (Math.abs(n) >= 100) return Math.round(n).toLocaleString("en-US");
  return String(Number(n.toPrecision(3)));
}

/** A growth rate or share: whole per cent from 10 up, one decimal below. */
export function percentWords(n: number): string {
  const a = Math.abs(n);
  return `${a >= 10 ? Math.round(a) : Number(a.toFixed(1))}%`;
}

/**
 * A level as a title says it: "14.5 lakh units", "1.45 million units", "£23.7bn". A figure written
 * with its own scale or currency stays as written.
 */
export function levelWords(op: Operand, indian: boolean): string {
  if (op.measure.percent) return shown(op);
  const unit = op.measure.unit ? ` ${op.measure.unit}` : "";
  // Written with its own scale or unit word ("£23.7bn", "12 lakh", "500 outlets"): as written.
  if (/[a-z]$/i.test(op.written)) return op.written;
  const cur = op.measure.currency ? (SYMBOL[op.measure.currency] ?? `${op.measure.currency} `) : "";
  const v = Math.abs(op.value);
  const scales: [number, string][] = indian
    ? [
        [1e7, "crore"],
        [1e5, "lakh"],
      ]
    : [
        [1e12, "trillion"],
        [1e9, "billion"],
        [1e6, "million"],
      ];
  const hit = scales.find(([f]) => v >= f);
  return hit ? `${cur}${sig3(op.value / hit[0])} ${hit[1]}${unit}` : `${op.written}${unit}`;
}

/** A figure as written, with the per cent sign its column implies. */
function shown(op: Operand): string {
  return op.measure.percent && !/%|per ?cent/i.test(op.written) ? `${op.written}%` : op.written;
}

/* ── Templates ─────────────────────────────────────────────────────── */

/** The column's figures, oldest first. */
function points(t: ParsedTable, col: number): Operand[] {
  return t.rows
    .map((r) => operand(t, r.index, col))
    .filter((p): p is Operand => !!p && !!p.period)
    .sort((a, b) => a.period!.year - b.period!.year);
}

const columnIndian = (t: ParsedTable, col: number) =>
  t.rows.some((r) => {
    const c = r.cells[col];
    return isNumber(c) && c.indian;
  });

function subjectOf(t: ParsedTable, col: number): string {
  const c = t.columns[col]!;
  return cap(c.name || t.heading || c.header);
}

/** A column over time: growth to its last value, else CAGR, else a stated rate beside it. */
function overTime(t: ParsedTable, col: number): Attempt[] {
  const ps = points(t, col);
  if (!ps.length || t.columns[col]!.rate) return [];
  const subject = subjectOf(t, col);
  const last = ps[ps.length - 1]!;
  const out: Attempt[] = [];
  if (last.measure.percent) {
    if (ps.length < 2) return [];
    const d = changePoints(ps[0]!, last);
    if (d.ok && d.derived.value !== 0) {
      const dir = d.derived.value > 0 ? "rose" : "fell";
      out.push({
        template: "percent_change",
        text: `${subject} ${dir} from ${shown(ps[0]!)} to ${shown(last)} between ${ps[0]!.period!.label} and ${last.period!.label}`,
        inputs: [ps[0]!, last],
        derived: [d.derived],
      });
    }
    return out;
  }
  const level = levelWords(last, columnIndian(t, col));
  if (ps.length >= 2) {
    const g = growth(ps[ps.length - 2]!, last);
    if (g.ok && Math.round(g.derived.value * 10) !== 0)
      out.push({
        template: "level_growth",
        text: `${subject} ${g.derived.value > 0 ? "rose" : "fell"} ${percentWords(g.derived.value)} to ${level} in ${last.period!.label}`,
        inputs: g.derived.inputs,
        derived: [g.derived],
      });
    const c = cagr(ps[0]!, last);
    if (c.ok && c.derived.value > 0)
      out.push({
        template: "level_cagr",
        text: `${subject} grew ${percentWords(c.derived.value)} a year from ${ps[0]!.period!.label} to ${last.period!.label}`,
        inputs: c.derived.inputs,
        derived: [c.derived],
      });
  }
  // A growth rate the table states beside the last figure (same row), used as written.
  for (const rc of t.columns.filter((c) => c.role === "value" && c.rate)) {
    const rate = operand(t, last.row, rc.index);
    if (!rate || !rate.measure.percent || rate.value === 0) continue;
    out.push({
      template: "stated_rate",
      text: `${subject} ${rate.value > 0 ? "rose" : "fell"} ${shown(rate).replace(/^[-−+]\s?/, "")} to ${level} in ${last.period!.label}`,
      inputs: [rate, last],
      derived: [],
    });
  }
  return out;
}

/** A breakdown that adds up: parts holding what together. */
function parts(t: ParsedTable, b: Breakdown): Attempt[] {
  if (!b.complete || b.missingRows.length || b.consistent === false) return [];
  const named = b.partRows
    .filter((r) => r !== b.othersRow)
    .map((r) => operand(t, r, b.col))
    .filter((p): p is Operand => !!p);
  const all = b.partRows.map((r) => operand(t, r, b.col)).filter((p): p is Operand => !!p);
  if (named.length < 2) return [];
  const byValue = [...named].sort((x, y) => y.value - x.value);
  const col = t.columns[b.col]!;
  const when = b.period ? ` in ${b.period.label}` : "";
  const of =
    /^share$/i.test(col.name) || !col.name ? "" : ` of ${col.name.replace(/^share of /i, "")}`;
  const out: Attempt[] = [];
  for (const n of [3, 2]) {
    const top = byValue.slice(0, n);
    if (top.length < n) continue;
    let value: number;
    const derived: Derived[] = [];
    if (top[0]!.measure.percent) {
      const s = total(top);
      if (!s.ok) continue;
      value = s.derived.value;
      derived.push(s.derived);
    } else {
      const stated = b.totalRow !== null ? operand(t, b.totalRow, b.col) : null;
      const shares = top.map((p) => (stated ? share(p, stated) : shareOfParts(p, all)));
      if (shares.some((s) => !s.ok)) continue;
      for (const s of shares) if (s.ok) derived.push(s.derived);
      value = derived.reduce((a, d) => a + d.value, 0);
    }
    const names = top.map((p) => t.rows[p.row]!.label);
    const who =
      names.length === 3 ? `${names[0]}, ${names[1]} and ${names[2]}` : names.join(" and ");
    out.push({
      template: "parts",
      text: `${who} held ${percentWords(value)}${of}${when}`,
      inputs: top[0]!.measure.percent ? top : all,
      derived,
    });
  }
  return out;
}

/** The largest entry of a list. */
function leader(t: ParsedTable, b: Breakdown | undefined, col: number): Attempt[] {
  if (b && b.complete && (b.missingRows.length || b.consistent === false)) return [];
  const ps = t.rows
    .filter((r) => !b || r.index !== b.othersRow)
    .filter((r) => !b || r.index !== b.totalRow)
    .map((r) => operand(t, r.index, col))
    .filter((p): p is Operand => !!p);
  if (ps.length < 2) return [];
  const top = [...ps].sort((x, y) => y.value - x.value);
  if (top[0]!.value === top[1]!.value) return [];
  const p = top[0]!;
  const when = p.period ? ` in ${p.period.label}` : "";
  return [
    {
      template: "leader",
      text: `${t.rows[p.row]!.label} led with ${levelWords(p, columnIndian(t, col))}${when}`,
      inputs: [p],
      derived: [],
    },
  ];
}

/** The title for one plan of one table. */
export function actionTitle(
  t: ParsedTable,
  d: TableDerivations,
  plan: ChartPlan,
  opts: TitleOptions
): ActionTitle {
  const bd = (col: number) => d.breakdowns.find((b) => b.col === col);
  const latestCol = (cols: number[]) =>
    [...cols].sort(
      (a, b) => (t.columns[b]!.period?.year ?? 0) - (t.columns[a]!.period?.year ?? 0)
    )[0];
  const attempts: Attempt[] = [];
  const byShape = (cols: number[]) => {
    if (t.shape === "time_rows") {
      for (const c of cols) attempts.push(...overTime(t, c));
    } else {
      const c = t.shape === "time_cols" ? latestCol(cols) : cols.find((x) => !t.columns[x]!.rate);
      if (c === undefined) return;
      const b = bd(c);
      if (b) attempts.push(...parts(t, b));
      attempts.push(...leader(t, b, c));
    }
  };
  switch (plan.intent) {
    case "time_series":
      if (plan.seriesIn === "columns")
        for (const c of plan.columns) attempts.push(...overTime(t, c));
      else attempts.push(...leader(t, bd(latestCol(plan.columns)!), latestCol(plan.columns)!));
      break;
    case "breakdown":
    case "breakdown_over_time":
    case "ranking":
    case "table":
      byShape(plan.columns);
      break;
  }
  const doubtful = opts.doubtful ?? new Set<string>();
  // A figure whose note narrows what it counts ("£23.7bn (takeaway & fast-food restaurants)")
  // would lose the note in a title: never stated. A second spelling of it is no such note.
  const qualified = (i: Operand) => !!i.note && !i.note.startsWith("also written as");
  const ok = attempts.find(
    (a) =>
      words(a.text) <= MAX_TITLE_WORDS &&
      !a.inputs.some((i) => qualified(i) || i.fieldIds.some((id) => doubtful.has(id)))
  );
  return ok ?? { text: opts.fallback, template: "fallback", inputs: [], derived: [] };
}
