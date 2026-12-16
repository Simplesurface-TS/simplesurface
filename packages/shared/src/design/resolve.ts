/**
 * A storyboard slide read against its section: every ref resolved to the number it shows, every
 * worked-out figure computed (derive.ts), every `from_table` expanded from the section's parsed
 * table (planCharts), each block turned into the data its drawing needs. Pure.
 *
 * What cannot be resolved is a check failure (V2: a ref or a calc; V7: a table id), collected
 * rather than thrown, so the slide can fall back with the reason.
 */

import {
  deriveTable,
  isNumber,
  planCharts,
  type ChartPlan,
  type ParsedTable,
  type TableCell,
} from "../report-numbers/index.js";
import { cleanSlideWords, doubledAfterFigure } from "./clean.js";
import { isIcon, type IconName } from "./library.js";
import { parseText, resolveNum, type NumberScope, type Resolved } from "./numbers.js";
import type { Block, BlockOf, NumSpec, Slide, TwoSide } from "./storyboard.js";

export type CheckId = "V1" | "V2" | "V3" | "V4" | "V5" | "V6" | "V7" | "V8";

export interface Failure {
  check: CheckId;
  reason: string;
  /** The slide's block (0-based) the failure is about, when it is about one block: its words, data or shape. */
  block?: number;
}

/* ── Resolved text and data ────────────────────────────────────────── */

export type RSeg = { kind: "text"; text: string } | { kind: "num"; num: Resolved };
export type RText = RSeg[];

export type Rating = "High" | "Medium" | "Low";

export type CellData =
  | { kind: "num"; value: Resolved }
  | { kind: "text"; text: RText }
  | { kind: "rating"; rating: Rating }
  | { kind: "trend"; trend: "up" | "down" | "flat" };

export interface Series {
  name: string;
  values: (Resolved | null)[];
}

export type BlockData =
  | {
      type: "column";
      title: string;
      categories: string[];
      series: Series[];
      focus?: string;
      forecastFrom?: string;
      growth?: "cagr" | "yoy";
      /** Growth code works out for the first series: one CAGR, or year-on-year between bars. */
      annotations: { from: number; to: number; value: Resolved }[];
    }
  | {
      type: "bar_ranked";
      title: string;
      items: { label: string; value: Resolved }[];
      focus?: string;
      /** Two bars: how many times the bigger is the smaller, worked out by code (absent when it is not a gap worth a label). */
      gap?: Resolved;
    }
  | {
      type: "stacked";
      title: string;
      labels: string[];
      series: Series[];
      percent: boolean;
      focus?: string;
    }
  | { type: "line"; title: string; labels: string[]; series: Series[]; focus?: string }
  /** Parts of a total over time, stacked as areas: each period a point, at its slot's middle. */
  | { type: "area"; title: string; labels: string[]; series: Series[]; focus?: string }
  /** Columns on the left axis and one line on the right, over the same labels: two measures of the same periods. */
  | {
      type: "combo";
      title: string;
      labels: string[];
      bars: Series[];
      line: Series;
    }
  | { type: "donut"; title: string; parts: { label: string; value: Resolved }[]; focus?: string }
  | {
      type: "waterfall";
      title: string;
      start: { label: string; value: Resolved };
      steps: { label: string; value: Resolved; direction: "up" | "down" }[];
      end?: { label: string; value: Resolved };
    }
  | {
      type: "scatter";
      title: string;
      xTitle: string;
      yTitle: string;
      items: { label: string; x: Resolved; y: Resolved; size?: Resolved }[];
      focus?: string;
    }
  | {
      type: "table";
      title: string;
      /** The row labels' column header, when the storyboard gives one. */
      labelHeader: string;
      columns: string[];
      rows: { label: string; cells: CellData[] }[];
      focusRow?: string;
    }
  | {
      type: "kpi_tiles";
      title?: string;
      tiles: { value: Resolved; label: string; delta?: Resolved }[];
    }
  | {
      type: "points";
      title?: string;
      items: { icon?: IconName; heading: string; text: RText }[];
      /** The slide maker's fallback: one sentence may be one card (storyboard.ts). */
      fallback?: true;
    }
  | { type: "two_sided"; title?: string; left: SideData; right: SideData }
  | { type: "timeline"; title: string; events: { date: string; order: number; text: RText }[] }
  | { type: "flow"; title: string; stages: { name: string; text: RText; value?: Resolved }[] }
  | {
      type: "matrix_2x2";
      title: string;
      x?: { title: string; low: string; high: string };
      y?: { title: string; low: string; high: string };
      quadrants: { title: string; items: string[] }[];
      focus?: number;
    }
  | {
      type: "profile";
      name: string;
      figures: { label: string; value: Resolved }[];
      facts: { label: string; text: RText }[];
    };

export interface SideData {
  title: string;
  tone: TwoSide["tone"];
  items: { text: RText; impact?: Rating }[];
}

export interface ResolvedSlide {
  skeleton: Slide["skeleton"];
  headline: RText;
  takeaways: { lead: string; text: RText }[];
  sowhat: RText | null;
  notes: RText[];
  findings: { lead: string; text: RText; section?: string }[];
  blocks: BlockData[];
  from: string[];
}

/* ── The resolver ──────────────────────────────────────────────────── */

export interface SectionContext {
  /** The section id ("summary" for the executive summary). */
  section: string;
  scope: NumberScope;
  /** The section's tables, `t1` first (parseTables over its markdown with the engine's numbers). */
  tables: readonly ParsedTable[];
}

const RISE =
  /\b(?:rose|risen|rise|rises|grew|grown|grow|grows|growing|up|increased?|increases|gained?|gains|climbed?|expanded?|jumped?|doubled|higher)\s+(?:by\s+|to\s+|at\s+|a\s+)?$/i;
const FALL =
  /\b(?:fell|fallen|fall|falls|declined?|declines|down|decreased?|decreases|dropped?|drops|shrank|shrunk|contracted?|lost|lower)\s+(?:by\s+|to\s+|at\s+|a\s+)?$/i;

export class Resolver {
  readonly failures: Failure[] = [];
  readonly notes: string[] = [];
  /** The block being resolved (resolveSlide): its failures say which block they are about. */
  block: number | undefined;

  constructor(readonly ctx: SectionContext) {}

  fail(check: CheckId, reason: string) {
    if (!this.failures.some((f) => f.check === check && f.reason === reason))
      this.failures.push({
        check,
        reason,
        ...(this.block === undefined ? {} : { block: this.block }),
      });
  }

  num(n: NumSpec, where: string): Resolved | null {
    const r = resolveNum(n, this.ctx.scope);
    if (r.ok) return r.value;
    this.fail("V2", `${where}: ${r.reason}`);
    return null;
  }

  text(raw: string, where: string): RText {
    const { segments, errors } = parseText(raw);
    for (const e of errors) this.fail("V2", `${where}: ${e}`);
    const out: RText = [];
    segments.forEach((s, i) => {
      if (s.kind === "text") return void out.push(s);
      const r = this.num(s.num, where);
      if (!r) return void out.push({ kind: "text", text: s.token });
      // The words carry the direction; the figure is printed without a sign. They must agree.
      if (r.calc && ["growth", "cagr", "pp"].includes(r.calc.op)) {
        const before =
          segments[i - 1]?.kind === "text" ? (segments[i - 1] as { text: string }).text : "";
        if (r.value < 0 && RISE.test(before))
          this.fail("V2", `${where}: the words say it rose, but ${s.token} works out as a fall`);
        if (r.value > 0 && FALL.test(before))
          this.fail("V2", `${where}: the words say it fell, but ${s.token} works out as a rise`);
      }
      out.push({ kind: "num", num: r });
    });
    return dedupeUnits(out);
  }

  /** A table id ("t1") → the parsed table, or a V7 failure. */
  table(id: string, where: string): ParsedTable | null {
    const m = /^t(\d+)$/.exec(id);
    const t = m ? this.ctx.tables[Number(m[1]) - 1] : undefined;
    if (!t) this.fail("V7", `${where}: ${id} is not a table in this section`);
    return t ?? null;
  }
}

const UNIT_AFTER = /(%|\s?(?:trillion|billion|million|thousand|crores?|lakhs?|bn|mn|tn|cr|pp))$/i;
const UNIT_BEFORE = /^(US\$|USD|EUR|GBP|INR|JPY|Rs\.?|[$€£₹¥])\s?/i;
const SYMBOLS: Record<string, string[]> = {
  USD: ["$", "US$"],
  EUR: ["€"],
  GBP: ["£"],
  INR: ["₹", "Rs.", "Rs"],
  JPY: ["¥"],
};
const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A figure printed with its own unit must not get it twice: "{n4}%" where n4 is written "86.2%" reads "86.2%", and
 * "$ {n2}" where n2 is "$4.2 billion" reads "$4.2 billion". The words around a ref repeat the unit the ref already
 * carries; the repeat is taken out (proof run s7, 13 Oct: "86.2%%").
 */
export function dedupeUnits(t: RText): RText {
  const out = t.map((s) => ({ ...s }));
  out.forEach((seg, i) => {
    if (seg.kind !== "num") return;
    const after = UNIT_AFTER.exec(seg.num.text)?.[1]?.trim();
    const next = out[i + 1];
    if (after && next?.kind === "text") {
      const word = after === "%" ? "(?:%|\\s?per ?cent\\b)" : `\\s?${esc(after)}s?\\b`;
      next.text = next.text.replace(new RegExp(`^${word}`, "i"), "");
    }
    // Any other word the figure ends on, said again right after it ("120 units" then " units"): said once.
    const last = /(\p{L}+)$/u.exec(seg.num.text)?.[1];
    if (last && next?.kind === "text")
      next.text = next.text.replace(new RegExp(`^\\s?${esc(last)}(?![\\p{L}\\p{N}])`, "iu"), "");
    const before = UNIT_BEFORE.exec(seg.num.text)?.[1];
    const prev = out[i - 1];
    if (before && prev?.kind === "text") {
      // "$" before a figure shown as "USD 4.2 billion" is the same currency said twice.
      // So is "USD" before a figure shown with its symbol ("$4.2 billion").
      const code = before.replace(/\.$/, "").toUpperCase();
      const codes = Object.keys(SYMBOLS).filter((k) => SYMBOLS[k]!.includes(before));
      // A marker that starts with a letter ("Rs", "INR", "USD") is one only as a word of its own: "investors " before
      // "₹500 crore" keeps its last two letters.
      const marks = [before, ...(SYMBOLS[code] ?? []), ...codes.flatMap((k) => [k, ...SYMBOLS[k]!])]
        .map((x) => (/^\p{L}/u.test(x) ? `(?<![\\p{L}\\p{N}])${esc(x)}` : esc(x)))
        .join("|");
      prev.text = prev.text.replace(new RegExp(`(?:${marks})\\s?$`, "iu"), "");
    }
  });
  return out.filter((s) => s.kind !== "text" || s.text !== "");
}

/**
 * A unit or symbol printed twice in a row ("86.2%%", "$$4", "million million"), or a word said twice right after a
 * figure ("14% CAGR CAGR", clean.ts): the doubled-unit check.
 */
export function doubledUnits(text: string): string[] {
  const re =
    /%\s*%|([$€£₹¥])\s*\1|\b(trillion|billion|million|thousand|percent|per cent|USD|EUR|GBP|INR)\s+\2\b/gi;
  const units = [...text.matchAll(re)].map((m) => m[0]);
  return [...units, ...doubledAfterFigure(text).filter((w) => !units.includes(w))];
}

/** A table cell as a number to draw: the engine number it holds, else the figure as written. */
function cellValue(r: Resolver, cell: TableCell | undefined): Resolved | null {
  if (!isNumber(cell)) return null;
  const key = cell.fieldIds[0];
  const n = key ? r.ctx.scope.get(key) : undefined;
  if (n) {
    const res = r.num({ ref: key! }, "table");
    if (res) return res;
  }
  const m = /[-−+]?\d[\d,]*(?:\.\d+)?/.exec(cell.written);
  return {
    kind: "literal",
    text: cell.written,
    value: cell.value,
    measure: cell.measure,
    period: cell.period,
    check: false,
    rate: false,
    decimals: cell.decimals,
    key: null,
    refs: [],
    prefix: m ? cell.written.slice(0, m.index) : "",
    suffix: m ? cell.written.slice(m.index + m[0].length) : "",
  };
}

function planFor(
  t: ParsedTable,
  intents: ChartPlan["intent"][]
): { plan: ChartPlan | null; why: string } {
  const plans = planCharts(t, deriveTable(t));
  const plan = plans.find((p) => intents.includes(p.intent)) ?? null;
  return { plan, why: plans.map((p) => p.reason).join("; ") };
}

const colName = (t: ParsedTable, c: number) =>
  t.columns[c]!.period?.label ?? (t.columns[c]!.name || t.columns[c]!.header);

/** Series of a time-series plan: categories and one series per column (or per row). */
function timeSeries(r: Resolver, t: ParsedTable, plan: ChartPlan) {
  const cell = (row: number, col: number) => cellValue(r, t.rows[row]!.cells[col]);
  if (plan.seriesIn === "columns")
    return {
      categories: plan.rows.map((row) => t.rows[row]!.period?.label ?? t.rows[row]!.label),
      series: plan.columns.map((c) => ({
        name: t.columns[c]!.name || t.columns[c]!.header,
        values: plan.rows.map((row) => cell(row, c)),
      })),
    };
  return {
    categories: plan.columns.map((c) => colName(t, c)),
    series: plan.rows.map((row) => ({
      name: t.rows[row]!.label,
      values: plan.columns.map((c) => cell(row, c)),
    })),
  };
}

function points(r: Resolver, pts: { label: string; value: NumSpec }[], where: string) {
  return pts.flatMap((p) => {
    const v = r.num(p.value, `${where} "${p.label}"`);
    return v ? [{ label: p.label, value: v }] : [];
  });
}

function sideOf(r: Resolver, s: TwoSide, where: string): SideData {
  return {
    title: s.title,
    tone: s.tone,
    items: s.items.map((it, i) => ({
      text: r.text(it.text, `${where} item ${i + 1}`),
      ...(it.impact ? { impact: it.impact } : {}),
    })),
  };
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** A timeline date as a sortable number (year + part of year), or null when it is vague. */
export function dateOrder(date: string): number | null {
  const d = date.trim();
  let m = /^(?:(Q[1-4]|H[12])\s+)?(?:FY\s?)?((?:19|20)\d{2})[EF]?$/i.exec(d);
  if (m) {
    const part = m[1]?.toUpperCase();
    const frac = part
      ? part.startsWith("Q")
        ? (Number(part[1]) - 1) / 4
        : (Number(part[1]) - 1) / 2
      : 0;
    return Number(m[2]) + frac;
  }
  m = /^FY\s?'?(\d{2})$/i.exec(d);
  if (m) return 2000 + Number(m[1]);
  m = /^([A-Za-z]{3,9})\.?\s+((?:19|20)\d{2})$/.exec(d);
  if (m) {
    const mi = MONTHS.indexOf(m[1]!.slice(0, 3).toLowerCase());
    return mi < 0 ? null : Number(m[2]) + mi / 12;
  }
  // A full date: "18 March 2026", "March 18, 2026", "2026-03-18".
  const day = (year: string, month: number, dd: string) =>
    month < 0 || month > 11 || Number(dd) < 1 || Number(dd) > 31
      ? null
      : Number(year) + month / 12 + (Number(dd) - 1) / 372;
  m = /^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})\.?,?\s+((?:19|20)\d{2})$/.exec(d);
  if (m) return day(m[3]!, MONTHS.indexOf(m[2]!.slice(0, 3).toLowerCase()), m[1]!);
  m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+((?:19|20)\d{2})$/.exec(d);
  if (m) return day(m[3]!, MONTHS.indexOf(m[1]!.slice(0, 3).toLowerCase()), m[2]!);
  m = /^((?:19|20)\d{2})-(\d{2})-(\d{2})$/.exec(d);
  if (m) return day(m[1]!, Number(m[2]) - 1, m[3]!);
  return null;
}

/**
 * The growth a column's labels show: one CAGR first to last, or year-on-year between neighbours,
 * worked out from the first series' engine numbers. A figure derive.ts refuses is left out, with
 * a note (the slide still draws).
 */
function growthOf(r: Resolver, s: Series | undefined, growth: "cagr" | "yoy" | undefined) {
  const out: { from: number; to: number; value: Resolved }[] = [];
  if (!s || !growth) return out;
  const at = s.values.flatMap((v, i) => (v?.kind === "ref" && v.key ? [{ i, key: v.key }] : []));
  const pairs =
    growth === "cagr"
      ? at.length >= 2
        ? [[at[0]!, at[at.length - 1]!] as const]
        : []
      : at.slice(1).map((b, k) => [at[k]!, b] as const);
  for (const [a, b] of pairs) {
    const res = resolveNum(
      { calc: growth === "cagr" ? "cagr" : "growth", of: [a.key, b.key] },
      r.ctx.scope
    );
    if (res.ok) out.push({ from: a.i, to: b.i, value: res.value });
    else r.notes.push(`Growth label left out: ${res.reason}.`);
  }
  if (!pairs.length)
    r.notes.push("Growth labels left out: the series has no engine numbers to work them out from.");
  return out;
}

/** A name that stands for the rest, not an item: never one side of a gap. */
export const AGGREGATE = /^(next \d+|others?|all others|rest of (the )?world|remaining|other .*)$/i;

/** A two-bar chart names its gap from this ratio up. */
const GAP_FROM = 1.5;

/**
 * The gap on a two-bar chart: the bigger bar over the smaller ("67×"), from the two engine numbers.
 * Only for two named items with a value above zero each and a ratio of at least 1.5; a figure derive.ts
 * refuses is left out, with a note (the slide still draws).
 */
function gapOf(r: Resolver, items: { label: string; value: Resolved }[]): Resolved | undefined {
  if (items.length !== 2 || items.some((i) => AGGREGATE.test(i.label))) return undefined;
  const [big, small] = [...items].sort((a, b) => b.value.value - a.value.value) as [
    (typeof items)[number],
    (typeof items)[number],
  ];
  if (small.value.value <= 0 || big.value.value / small.value.value < GAP_FROM) return undefined;
  if (
    big.value.kind !== "ref" ||
    small.value.kind !== "ref" ||
    !big.value.key ||
    !small.value.key
  ) {
    r.notes.push("Gap label left out: the bars have no engine numbers to work it out from.");
    return undefined;
  }
  const res = resolveNum({ calc: "ratio", of: [big.value.key, small.value.key] }, r.ctx.scope);
  if (res.ok) return res.value;
  r.notes.push(`Gap label left out: ${res.reason}.`);
  return undefined;
}

const gapField = (r: Resolver, items: { label: string; value: Resolved }[]) => {
  const gap = gapOf(r, items);
  return gap ? { gap } : {};
};

/** One block of a slide as the data its drawing needs. */
export function resolveBlock(r: Resolver, b: Block, where: string): BlockData | null {
  switch (b.type) {
    case "column": {
      if (b.from_table) {
        const t = r.table(b.from_table, where);
        if (!t) return null;
        const { plan, why } = planFor(t, ["time_series"]);
        if (!plan) {
          r.fail("V5", `${where}: ${b.from_table} does not draw as columns (${why})`);
          return null;
        }
        const ts = timeSeries(r, t, plan);
        return {
          type: "column",
          title: b.title,
          ...ts,
          focus: b.focus,
          forecastFrom: b.forecast_from,
          growth: b.growth,
          annotations: growthOf(r, ts.series[0], b.growth),
        };
      }
      const series = b.series ?? [];
      const categories = series[0]?.points.map((p) => p.label) ?? [];
      const data: Series[] = series.map((s, si) => ({
        name: s.name ?? "",
        values: categories.map((label) => {
          const p = s.points.find((x) => x.label === label);
          return p ? r.num(p.value, `${where} series ${si + 1} "${label}"`) : null;
        }),
      }));
      return {
        type: "column",
        title: b.title,
        categories,
        series: data,
        focus: b.focus,
        forecastFrom: b.forecast_from,
        growth: b.growth,
        annotations: growthOf(r, data[0], b.growth),
      };
    }
    case "bar_ranked":
    case "donut": {
      if (b.from_table) {
        const t = r.table(b.from_table, where);
        if (!t) return null;
        const intents: ChartPlan["intent"][] =
          b.type === "donut" ? ["breakdown"] : ["breakdown", "ranking"];
        const { plan, why } = planFor(t, intents);
        if (!plan) {
          r.fail(
            "V5",
            `${where}: ${b.from_table} does not draw as a ${b.type === "donut" ? "donut" : "ranked bar"} (${why})`
          );
          return null;
        }
        const col = plan.columns[0]!;
        const items = plan.rows.flatMap((row) => {
          const v = cellValue(r, t.rows[row]!.cells[col]);
          return v ? [{ label: t.rows[row]!.label, value: v }] : [];
        });
        return b.type === "donut"
          ? { type: "donut", title: b.title, parts: items, focus: b.focus }
          : { type: "bar_ranked", title: b.title, items, focus: b.focus, ...gapField(r, items) };
      }
      const list = points(r, (b.type === "donut" ? b.parts : b.items) ?? [], where);
      return b.type === "donut"
        ? { type: "donut", title: b.title, parts: list, focus: b.focus }
        : { type: "bar_ranked", title: b.title, items: list, focus: b.focus, ...gapField(r, list) };
    }
    case "stacked": {
      if (b.from_table) {
        const t = r.table(b.from_table, where);
        if (!t) return null;
        const { plan, why } = planFor(t, ["breakdown_over_time"]);
        if (!plan) {
          r.fail("V5", `${where}: ${b.from_table} does not draw as stacked bars (${why})`);
          return null;
        }
        const ts = timeSeries(r, t, plan);
        return {
          type: "stacked",
          title: b.title,
          labels: ts.categories,
          series: ts.series,
          percent: !!b.percent,
          focus: b.focus,
        };
      }
      return {
        type: "stacked",
        title: b.title,
        labels: b.labels ?? [],
        series: (b.series ?? []).map((s) => ({
          name: s.name,
          values: s.values.map((v, i) => r.num(v, `${where} "${s.name}" ${i + 1}`)),
        })),
        percent: !!b.percent,
        focus: b.focus,
      };
    }
    case "line": {
      if (b.from_table) {
        const t = r.table(b.from_table, where);
        if (!t) return null;
        const { plan, why } = planFor(t, ["time_series"]);
        if (!plan) {
          r.fail("V5", `${where}: ${b.from_table} does not draw as a line (${why})`);
          return null;
        }
        const ts = timeSeries(r, t, plan);
        return {
          type: "line",
          title: b.title,
          labels: ts.categories,
          series: ts.series,
          focus: b.focus,
        };
      }
      const series = b.series ?? [];
      const labels = series[0]?.points.map((p) => p.label) ?? [];
      return {
        type: "line",
        title: b.title,
        labels,
        series: series.map((s) => ({
          name: s.name,
          values: labels.map((label) => {
            const p = s.points.find((x) => x.label === label);
            return p ? r.num(p.value, `${where} "${s.name}" "${label}"`) : null;
          }),
        })),
        focus: b.focus,
      };
    }
    case "area":
      return {
        type: "area",
        title: b.title,
        labels: b.labels,
        series: b.series.map((s) => ({
          name: s.name,
          values: s.values.map((v, i) => r.num(v, `${where} "${s.name}" ${i + 1}`)),
        })),
        focus: b.focus,
      };
    case "combo": {
      const series = (s: { name: string; values: NumSpec[] }) => ({
        name: s.name,
        values: s.values.map((v, i) => r.num(v, `${where} "${s.name}" ${i + 1}`)),
      });
      return {
        type: "combo",
        title: b.title,
        labels: b.labels,
        bars: b.bars.map(series),
        line: series(b.line),
      };
    }
    case "waterfall": {
      const start = r.num(b.start.value, `${where} start`);
      const end = b.end ? r.num(b.end.value, `${where} end`) : null;
      const steps = b.steps.flatMap((s) => {
        const v = r.num(s.value, `${where} step "${s.label}"`);
        return v ? [{ label: s.label, value: v, direction: s.direction }] : [];
      });
      if (!start) return null;
      return {
        type: "waterfall",
        title: b.title,
        start: { label: b.start.label, value: start },
        steps,
        ...(b.end && end ? { end: { label: b.end.label, value: end } } : {}),
      };
    }
    case "scatter":
      return {
        type: "scatter",
        title: b.title,
        xTitle: b.x_title,
        yTitle: b.y_title,
        items: b.items.flatMap((it) => {
          const x = r.num(it.x, `${where} "${it.label}" x`);
          const y = r.num(it.y, `${where} "${it.label}" y`);
          const size = it.size ? r.num(it.size, `${where} "${it.label}" size`) : null;
          return x && y ? [{ label: it.label, x, y, ...(size ? { size } : {}) }] : [];
        }),
        focus: b.focus,
      };
    case "table":
      return tableData(r, b, where);
    case "kpi_tiles":
      return {
        type: "kpi_tiles",
        title: b.title,
        tiles: b.tiles.flatMap((t, i) => {
          const value = r.num(t.value, `${where} tile ${i + 1}`);
          const delta = t.delta ? r.num(t.delta, `${where} tile ${i + 1} change`) : null;
          return value ? [{ value, label: t.label, ...(delta ? { delta } : {}) }] : [];
        }),
      };
    case "points":
      return {
        type: "points",
        title: b.title,
        ...(b.fallback ? { fallback: true as const } : {}),
        items: b.items.map((it, i) => {
          let icon: IconName | undefined;
          if (it.icon) {
            if (isIcon(it.icon)) icon = it.icon;
            else r.notes.push(`Icon "${it.icon}" is not in the list: left out.`);
          }
          return {
            ...(icon ? { icon } : {}),
            heading: it.heading,
            text: r.text(it.text, `${where} point ${i + 1}`),
          };
        }),
      };
    case "two_sided":
      return {
        type: "two_sided",
        title: b.title,
        left: sideOf(r, b.left, `${where} left`),
        right: sideOf(r, b.right, `${where} right`),
      };
    case "timeline": {
      const events = b.events.map((e, i) => ({
        date: e.date,
        order: dateOrder(e.date) ?? Number.NaN,
        text: r.text(e.text, `${where} event ${i + 1}`),
      }));
      return { type: "timeline", title: b.title, events };
    }
    case "flow":
      return {
        type: "flow",
        title: b.title,
        stages: b.stages.map((s, i) => {
          const value = s.value ? r.num(s.value, `${where} stage ${i + 1}`) : null;
          return {
            name: s.name,
            text: r.text(s.text, `${where} stage ${i + 1}`),
            ...(value ? { value } : {}),
          };
        }),
      };
    case "matrix_2x2":
      return {
        type: "matrix_2x2",
        title: b.title,
        x: b.x,
        y: b.y,
        quadrants: b.quadrants.map((q) => ({ title: q.title, items: q.items })),
        focus: b.focus,
      };
    case "profile":
      return {
        type: "profile",
        name: b.name,
        figures: points(r, b.figures, `${where} figure`),
        facts: b.facts.map((f, i) => ({
          label: f.label,
          text: r.text(f.text, `${where} fact ${i + 1}`),
        })),
      };
  }
}

function tableData(r: Resolver, b: BlockOf<"table">, where: string): BlockData | null {
  if (b.from_table) {
    const t = r.table(b.from_table, where);
    if (!t) return null;
    const cols = t.columns.filter((c) => c.role === "value");
    return {
      type: "table",
      title: b.title,
      labelHeader: t.header[0] ?? "",
      columns: cols.map((c) => c.header),
      rows: t.rows.map((row) => ({
        label: row.label,
        cells: cols.map((c): CellData => {
          const cell = row.cells[c.index];
          const v = cellValue(r, cell);
          return v
            ? { kind: "num", value: v }
            : { kind: "text", text: [{ kind: "text", text: cell?.text ?? "" }] };
        }),
      })),
      focusRow: b.focus_row,
    };
  }
  const rows = b.rows ?? [];
  const cellsN = rows[0]?.cells.length ?? 0;
  const columns = b.columns ?? [];
  // The columns may name the row labels' column too ("Segment", then one per cell).
  const labelHeader = columns.length === cellsN + 1 ? columns[0]! : "";
  const heads = columns.length === cellsN + 1 ? columns.slice(1) : columns;
  return {
    type: "table",
    title: b.title,
    labelHeader,
    columns: heads,
    rows: rows.map((row, ri) => ({
      label: row.label,
      cells: row.cells.map((c, ci): CellData => {
        const at = `${where} row ${ri + 1} cell ${ci + 1}`;
        if ("rating" in c) return { kind: "rating", rating: c.rating };
        if ("trend" in c) return { kind: "trend", trend: c.trend };
        if ("text" in c) return { kind: "text", text: r.text(c.text, at) };
        const v = r.num(c, at);
        return v ? { kind: "num", value: v } : { kind: "text", text: [{ kind: "text", text: "" }] };
      }),
    })),
    focusRow: b.focus_row,
  };
}

/**
 * The slide resolved for drawing. Every word is cleaned first (clean.ts: no link syntax, no citation marks, no word
 * doubled after a figure): this is the one place all slide words pass through before they are laid out, whichever path
 * wrote them (a new deck, a change or an added slide, a salvaged slide).
 */
export function resolveSlide(r: Resolver, slide: Slide): ResolvedSlide {
  const s = cleanSlideWords(slide);
  return {
    skeleton: s.skeleton,
    headline: r.text(s.headline, "Headline"),
    takeaways: (s.takeaways ?? []).map((t, i) => ({
      lead: t.lead,
      text: r.text(t.text, `Takeaway ${i + 1}`),
    })),
    sowhat: s.sowhat?.trim() ? r.text(s.sowhat, "So-what") : null,
    notes: (s.notes ?? []).map((n, i) => r.text(n, `Note ${i + 1}`)),
    findings: (s.findings ?? []).map((f, i) => ({
      lead: f.lead,
      text: r.text(f.text, `Finding ${i + 1}`),
      ...(f.section ? { section: f.section } : {}),
    })),
    blocks: s.blocks.flatMap((b, i) => {
      r.block = i;
      const d = resolveBlock(r, b, `Block ${i + 1} (${b.type})`);
      r.block = undefined;
      return d ? [d] : [];
    }),
    from: s.from,
  };
}

/* ── Text helpers ──────────────────────────────────────────────────── */

export const plainOf = (t: RText) =>
  t.map((s) => (s.kind === "text" ? s.text : s.num.text)).join("");

/** Words in resolved text; a number counts as one word. */
export function wordCount(t: RText | string): number {
  if (typeof t === "string") return t.split(/\s+/).filter(Boolean).length;
  let n = 0;
  for (const s of t) n += s.kind === "num" ? 1 : s.text.split(/\s+/).filter(Boolean).length;
  return n;
}

export const numsOf = (t: RText) => t.flatMap((s) => (s.kind === "num" ? [s.num] : []));

/**
 * Every model-written string of a slide as it prints (cleaned, as resolveSlide does), with where it sits: for the
 * stray-figure check, which so never reads a citation mark's number as a typed figure.
 */
export function wordsOfSlide(slide: Slide): { where: string; text: string; block?: number }[] {
  const s = cleanSlideWords(slide);
  const out: { where: string; text: string; block?: number }[] = [];
  let block: number | undefined;
  const add = (where: string, ...texts: (string | undefined)[]) => {
    for (const text of texts)
      if (text) out.push({ where, text, ...(block === undefined ? {} : { block }) });
  };
  add("Headline", s.headline);
  s.takeaways?.forEach((t, i) => add(`Takeaway ${i + 1}`, t.lead, t.text));
  add("So-what", s.sowhat);
  s.notes?.forEach((n, i) => add(`Note ${i + 1}`, n));
  s.findings?.forEach((f, i) => add(`Finding ${i + 1}`, f.lead, f.text));
  s.blocks.forEach((b, bi) => {
    const w = `Block ${bi + 1} (${b.type})`;
    block = bi;
    if ("title" in b) add(w, b.title);
    switch (b.type) {
      case "column":
        b.series?.forEach((sr) => add(w, sr.name, ...sr.points.map((p) => p.label)));
        break;
      case "line":
        b.series?.forEach((sr) => add(w, sr.name, ...sr.points.map((p) => p.label)));
        break;
      case "bar_ranked":
        b.items?.forEach((p) => add(w, p.label));
        break;
      case "donut":
        b.parts?.forEach((p) => add(w, p.label));
        break;
      case "stacked":
      case "area":
        add(w, ...(b.labels ?? []), ...(b.series ?? []).map((sr) => sr.name));
        break;
      case "combo":
        add(w, ...b.labels, ...b.bars.map((sr) => sr.name), b.line.name);
        break;
      case "waterfall":
        add(w, b.start.label, ...b.steps.map((st) => st.label), b.end?.label);
        break;
      case "scatter":
        add(w, b.x_title, b.y_title, ...b.items.map((it) => it.label));
        break;
      case "table":
        add(w, ...(b.columns ?? []));
        b.rows?.forEach((row) =>
          add(w, row.label, ...row.cells.map((c) => ("text" in c ? c.text : undefined)))
        );
        break;
      case "kpi_tiles":
        add(w, ...b.tiles.map((t) => t.label));
        break;
      case "points":
        b.items.forEach((it) => add(w, it.heading, it.text));
        break;
      case "two_sided":
        for (const side of [b.left, b.right])
          add(w, side.title, ...side.items.map((it) => it.text));
        break;
      case "timeline":
        add(w, ...b.events.map((e) => e.text));
        break;
      case "flow":
        b.stages.forEach((st) => add(w, st.name, st.text));
        break;
      case "matrix_2x2":
        for (const a of [b.x, b.y]) if (a) add(w, a.title, a.low, a.high);
        b.quadrants.forEach((q) => add(w, q.title, ...q.items));
        break;
      case "profile":
        add(w, b.name, ...b.figures.map((f) => f.label));
        b.facts.forEach((f) => add(w, f.label, f.text));
        break;
    }
  });
  return out;
}
