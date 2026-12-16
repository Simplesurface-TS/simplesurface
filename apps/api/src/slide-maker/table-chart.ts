/**
 * A chart block from a table of the facts, built by code: every value is a ref to a cell of that table and comes with
 * the fact for it (its row as the label, its period, the row's own words as the quote), so the slide maker's own
 * checks (claims.ts verifyFacts, labelFailures) pass on it by construction. The model chooses to chart a table; code
 * draws the numbers, never typing one.
 *
 *   chartFromTable(facts, "R1.t1")  →  { block, facts } | { why }
 *
 * `block` goes in a slide's `blocks`, `facts` in its `facts`. Only a block that passes those checks is returned; the
 * slide maker uses it only where it also passes the slide's block checks in that slide's skeleton (make.ts useTableChart).
 */
import type { DeclaredFact } from "./claims.js";
import { labelFailures, verifyFacts } from "./claims.js";
import { currencyUnit, scaleOf } from "@simplesurface/shared/figures";
import { partTitle, type Facts, type FactFigure } from "./facts.js";

export type TableChart =
  | { ok: true; block: Record<string, unknown>; facts: DeclaredFact[] }
  | { ok: false; why: string };

const PERIOD =
  /^(?:(?:FY|CY)\s?'?\d{2,4}[EF]?|(?:19|20)\d{2}[EF]?|Q[1-4]\s?'?\d{0,4}|H[12]\s?\d{0,4})$/i;

/**
 * The value units words name, one key each: a currency ("US$", "USD" → $), a scale ("bn", "billions" → 1e9), a per
 * cent or pp. Null when any word is none of these ("TWh", "est.", "tonnes"): no word list of other units is kept.
 */
function valueUnitKeys(text: string): string[] | null {
  const keys = unitWordKeys(text);
  return keys.length && keys.every((k) => k !== null) ? (keys as string[]) : null;
}
function unitWordKeys(text: string): (string | null)[] {
  const words = text.replace(/per ?cent/gi, "%").match(/US\$|[$€£₹¥]|[^\s,/()$€£₹¥]+/gi) ?? [];
  return words.map((w) => {
    if (w === "%" || w.toLowerCase() === "pp") return w.toLowerCase();
    const cur = currencyUnit(w);
    if (cur) return `cur:${cur}`;
    const scale = scaleOf(w.replace(/s$/i, ""));
    return scale ? `scale:${scale}` : null;
  });
}

/**
 * A column header that names a period: "2024", or a period with a bracket after it, as Moe states a table's unit in
 * each value column's header (round 2, job 5b46ad24: "2024 (US$ bn)"; "2024 (TWh)", "2024 (est.)"). `unit` is the
 * bracket when every word of it is a value unit (valueUnitKeys); a chart label drops only such a bracket.
 */
function periodOf(col: string): { period: string; bracket: string; unit: boolean } | null {
  if (PERIOD.test(col)) return { period: col, bracket: "", unit: false };
  const m = /^(.+?)\s*\(([^()]+)\)$/.exec(col);
  if (!m || !PERIOD.test(m[1]!)) return null;
  return { period: m[1]!, bracket: m[2]!.trim(), unit: !!valueUnitKeys(m[2]!) };
}

/** A table cell's record reads its context as "row · column" (facts.ts / the shared figure reader). */
function cellOf(f: FactFigure): { row: string; col: string } | null {
  const parts = f.context.split(" · ");
  if (parts.length !== 2) return null;
  const [row, col] = parts.map((p) => p.trim());
  return row && col ? { row, col } : null;
}

const uniq = (xs: string[]) => [...new Set(xs)];

/**
 * Whether a table of the facts has someone behind its values for the slide's source line to name, so code may chart it
 * (make.ts): a table that cites its sources (a cell, a row, the paragraph above it, a line under it: facts.ts
 * citesNear), or any table of a primary source with a publisher (an analyst's file names itself).
 */
export function sourcedTable(facts: Facts, itemId: string): boolean {
  const item = facts.items.find((i) => i.id === itemId);
  if (!item) return false;
  const src = facts.sources.find((s) => s.id === item.sourceId);
  return (
    (!!src?.primary && !!facts.publisher.get(item.sourceId)) ||
    item.refs.some((r) => !!facts.figures.get(r)?.cites.length)
  );
}

export function chartFromTable(
  facts: Facts,
  itemId: string,
  opts: { title?: string } = {}
): TableChart {
  const item = facts.items.find((i) => i.id === itemId);
  if (!item) return { ok: false, why: `The facts hold no table ${itemId}.` };
  const cells = item.refs.flatMap((ref) => {
    const f = facts.figures.get(ref);
    const at = f ? cellOf(f) : null;
    return f && at ? [{ f, ...at }] : [];
  });
  if (cells.length < 2) return { ok: false, why: `The table ${itemId} has no figures to chart.` };

  const rows = uniq(cells.map((c) => c.row));
  const cols = uniq(cells.map((c) => c.col));
  const at = (row: string, col: string) => cells.find((c) => c.row === row && c.col === col);
  const ref = (c: { f: FactFigure }) => ({ ref: c.f.key });
  // A part's heading names what is plotted; its number ("1. Market size by year") is not a figure of the chart.
  const named = opts.title?.trim() || partTitle(item.heading ?? "").trim();
  const read = cols.map(periodOf);
  // The value unit of a column's bracket ("US$ bn" → "cur:$ scale:1e9"); "" for no bracket or one that is not a unit.
  const unitOf = (p: ReturnType<typeof periodOf>) =>
    p?.unit ? valueUnitKeys(p.bracket)!.slice().sort().join(" ") : "";
  const units = uniq(read.map(unitOf).filter(Boolean));
  // Every column in one value unit, which a chart label no longer shows. Its home is the chart's unit line, drawn from
  // the cells' own measure ("USD billion, 2024–2025"); only when no cell carries one does the title say it, unless it
  // already does (a heading "… (US$ billions)").
  const shared = read.every((p) => p?.unit) && units.length === 1 ? read[0]!.bracket : "";
  const unitLined = cells.every((c) => {
    const m = facts.book.get(c.f.key)?.measure;
    return !!m && !!(m.currency || m.percent || m.scale || m.unit);
  });
  const titleKeys = unitWordKeys(named);
  const title =
    shared && !unitLined && !valueUnitKeys(shared)!.every((k) => titleKeys.includes(k))
      ? named
        ? `${named} (${shared})`
        : shared
      : named;

  // A point's period as shown: a value-unit bracket goes (the title says it); any other bracket stays, word for word.
  const shownPeriod = (col: string) => {
    const p = periodOf(col)!;
    return p.unit ? p.period : col;
  };

  let block: Record<string, unknown>;
  let byPeriod = false;
  if (cols.length === 1) {
    const items = rows.flatMap((row) => {
      const c = at(row, cols[0]!);
      return c ? [{ label: row, value: ref(c), v: c.f.value }] : [];
    });
    const percent = cells.every((c) => c.f.unit === "%");
    const sum = items.reduce((a, i) => a + i.v, 0);
    const shares = percent && items.length >= 2 && items.length <= 8 && sum >= 98 && sum <= 102;
    const shown = items.map(({ label, value }) => ({ label, value }));
    block = shares
      ? { type: "donut", title, parts: shown }
      : { type: "bar_ranked", title, items: shown };
  } else {
    // Periods, each once, in at most one value unit: "2024 (US$ bn)" beside "2025 (EUR bn)" or "2025 (%)" is two
    // measures, not a time series.
    byPeriod =
      read.every(Boolean) &&
      units.length <= 1 &&
      uniq(read.map((p) => p!.period)).length === cols.length;
    const series = (byPeriod ? rows : cols).map((name) => ({
      name,
      points: (byPeriod ? cols : rows).flatMap((label) => {
        const c = byPeriod ? at(name, label) : at(label, name);
        return c ? [{ label: byPeriod ? shownPeriod(label) : label, value: ref(c) }] : [];
      }),
    }));
    block = { type: "column", title, series };
  }

  const declared: DeclaredFact[] = cells.map((c) => {
    const p = periodOf(c.col);
    const period = p?.period ?? c.f.period;
    // A point label keeps a bracket that is not a value unit ("2024 (est.)"), so the fact's label names it too: the
    // label check reads the point's words beside its period as the fact's own.
    const label = byPeriod && p?.bracket && !p.unit ? `${c.row} (${p.bracket})` : c.row;
    return { ref: c.f.key, label, ...(period ? { period } : {}), quote: c.f.sentence };
  });
  // The slide maker's own checks, run on exactly what would go in the slide.
  const slide = { blocks: [block], facts: declared };
  const failures = [...verifyFacts(slide, facts).failures, ...labelFailures(slide, facts)];
  if (failures.length) return { ok: false, why: failures[0]! };
  return { ok: true, block, facts: declared };
}
