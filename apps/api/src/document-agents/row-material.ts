/**
 * What stands behind each outline row, for the card (Phase 1, S6): its figures, tables and series, and one quiet note.
 * Computed once from the facts the rows were already read into (deck-material.ts deckMaterial): no new read, no wait.
 *
 *   figures  the distinct figures in reach (`figuresInReach`, the same count the deck measures read for rubric row 3)
 *   tables   the tables among the row's material
 *   series   the tables code would draw as a chart (cited, and `chartFromTable` accepts them)
 *   key      the row's key figure (`keyFigure`), one literal rule, no model: take the measure most of the row's figures
 *            share (its currency, per cent or other unit; ties go to the measure stated first); of that measure, the
 *            figure with the latest year (its period, else the one year its paragraph's lead sentence states); with no
 *            year among them, the first stated. Reading order is the facts' items in order, each figure as written.
 *            Only a figure that says what it counts is a key (pass 2, item 7: "4,000" alone told the analyst nothing),
 *            and it carries the unit its source writes after it ("2.0 GW").
 *   note     the row's material holds two figures or more and its title names none (years are words, as the shared
 *            figure reader reads them); and, before Make, what will change in the title the analyst signs off (sprint
 *            B, 10 Nov: nothing changes a signed-off title silently): a figure its material doesn't give, or a title
 *            too long for a slide even wrapped (slide-maker/repair.ts titleProblems, the build's own measure). A note
 *            never holds Make slides: only a row's `flag` does. It names what the row draws on as the card's From line
 *            does ("answer 3"), and each figure as the title writes it, with its unit ("790 GW").
 */
import type { DeckOutlineRow } from "@simplesurface/shared";
import { measureOf, readFigures } from "@simplesurface/shared/figures";
import { defineTable, fill } from "../moe-content/store.js";
import { readFacts, type FactFigure, type Facts, type FactsInput } from "../slide-maker/facts.js";
import { factUnitWord, titleProblems } from "../slide-maker/repair.js";
import { chartFromTable } from "../slide-maker/table-chart.js";
import { measureClash } from "../simpleslides/assemble.js";
import type { OutlineIn } from "./deck-material.js";

type RowMaterial = NonNullable<DeckOutlineRow["material"]>;

/**
 * The card's note under a row (copy:slides.OUTLINE_NOTE), in the analyst's words: never what code calls the row's
 * material ("answer 3") or a count of it (live walk 28 Nov: "names none of the 17 figures in answer 3" read as ours).
 * `missing`: a figure the title states that no fact of the row's sources states. Make then puts the figure they state in
 * its place (simpleslides/words.ts own_title, own_row) or takes it out (settledTitle), so the note promises neither
 * alone (live walk C5: it said "take it out", the deck showed the sources' 22%, and Moe had said "kept as written").
 * `unread`: a number the title writes that code never reads as a figure ("4-hour", "under 1 GW"), so no fact can state it.
 */
const OUTLINE_NOTE = {
  figures: "Its title states none of the figures its sources give.",
  missing:
    "This slide's sources don't state {{figures}}, so Make will put the figure they state in its place, or take {{it}} out.",
  unread:
    "Make can't check {{figures}} against this slide's sources, so it will take {{it}} out of the title.",
  long: "This title is too long for a slide, so it will be shortened.",
};
const outlineNote = defineTable("copy:slides.OUTLINE_NOTE", OUTLINE_NOTE);

/**
 * The card's words when research wrote a title or the one sentence other than the one the analyst signed off (23 Nov):
 * theirs stays, and Moe's is shown for them to take (copy:slides.SIGNED_OFF). `row` goes first in the row's note;
 * `thesis` is the card's note.
 */
const signedOffWords = defineTable("copy:slides.SIGNED_OFF", {
  row: "Research suggests “{{title}}”. Your signed-off title stays unless you change it.",
  thesis:
    "Research suggests the one sentence “{{thesis}}”. Your signed-off sentence stays unless you change it.",
});

/** A row's note with the title research suggests (when there is one) first; the card keeps 300 characters. */
export function withRetitled(
  note: string | null | undefined,
  retitled: string | null | undefined
): string | null {
  const said = retitled ? fill(signedOffWords().row, { title: retitled }) : "";
  const out = [said, note ?? ""].filter(Boolean).join(" ").slice(0, 300);
  return out || null;
}

/** A row's note without the suggested title withRetitled put first (once the analyst has retitled the row). */
export function withoutRetitled(
  note: string | null | undefined,
  retitled: string | null | undefined
): string | null {
  const said = retitled ? fill(signedOffWords().row, { title: retitled }) : "";
  const rest = (said && note?.startsWith(said) ? note.slice(said.length) : (note ?? "")).trim();
  return rest || null;
}

/** The card's line for the one sentence research suggests in place of the one signed off; "" when none. */
export function thesisSuggestedNote(thesis: string | null | undefined): string {
  return thesis ? fill(signedOffWords().thesis, { thesis }) : "";
}

/** A note's threshold: the row's material holds this many distinct figures or more. */
const NOTE_FIGURES = 2;

/**
 * The distinct figures a slide has in reach: every figure ref of the fact items it draws on. One count for the card's
 * row and the deck measures' figure-bearing slide (slide-maker/measures.ts), so they never disagree on ranges or calcs.
 */
export function figuresInReach(facts: Facts, itemIds: ReadonlySet<string>): number {
  const keys = new Set<string>();
  for (const f of facts.figures.values()) if (itemIds.has(f.itemId)) keys.add(f.key);
  return keys.size;
}

/** A figure's year, for "the latest": "2025", "FY25", "Q3 2024", "2024-25" (its last year); else its one lead year. */
function yearOf(f: FactFigure): number | null {
  const read = (t: string | null | undefined): number | null => {
    if (!t) return null;
    const four = [...t.matchAll(/(?:19|20)\d{2}/g)].map((m) => Number(m[0]));
    // "2024-25": the second year, written short.
    const split = /\b((?:19|20)\d{2})\s*[-–/]\s*(\d{2})(?!\d)/.exec(t);
    if (split) return Math.floor(Number(split[1]) / 100) * 100 + Number(split[2]);
    if (four.length) return Math.max(...four);
    const fy = /\b(?:FY|CY)\s?'?(\d{2})\b/i.exec(t);
    return fy ? 2000 + Number(fy[1]) : null;
  };
  return read(f.period) ?? (f.leadYears.length === 1 ? read(f.leadYears[0]) : null);
}

/** What a figure counts, as one key: its currency, per cent or other unit (the scale is not a different measure). */
function measureKey(f: FactFigure): string {
  const m = measureOf({ unit: f.unit, scale: f.scale });
  return [m.currency ?? "", m.percent ? "%" : "", m.unit ?? ""].join("|");
}

/** A figure ref's number in its source ("A1:n7" → 7). */
const refNumber = (ref: string): number =>
  Number(/:n(\d+)$/.exec(ref)?.[1] ?? Number.MAX_SAFE_INTEGER);

/**
 * A table header that names no thing counted ("Value", "Total"): its cells are figures, not counts of a thing (review of
 * #1141).
 */
const GENERIC_COLUMN =
  /^(?:values?|totals?|amounts?|figures?|numbers?|counts?|estimates?|data|metrics?|levels?|results?|sizes?|shares?|change|growth|notes?|n)$/i;

/**
 * What a plain count in a table counts: its column's header, when it is a few words ("Chargers" → "chargers"). Empty
 * outside a table, for a header that is more than a name, or for one that names no thing (GENERIC_COLUMN).
 */
function columnWord(f: FactFigure): string {
  if (!f.context.includes(" · ")) return "";
  const col = f.context.split(" · ").at(-1)!.trim();
  if (!/^[\p{L}][\p{L} '-]{1,30}$/u.test(col) || col.split(/\s+/).length > 3) return "";
  if (GENERIC_COLUMN.test(col)) return "";
  return /^\p{Lu}[\p{Ll} '-]*$/u.test(col) ? col.toLowerCase() : col;
}

/**
 * A unit the card can show after a figure: one its source writes after it ("2.0 [A2:n4] GW", "USD 334 [A2:n5]/kWh"),
 * known by name (repair.ts UNIT_WORDS: "4,000 US jobs" has none, review of #1141), else what its table column counts.
 */
const unitWords = (facts: Facts, f: FactFigure): string =>
  factUnitWord(facts, f) || (!f.unit && f.scale === 1 ? columnWord(f) : "");

/** A figure that says what it counts: a currency, a per cent, a scale word, pp or ×, or a unit the card can show. */
const counted = (facts: Facts, f: FactFigure): boolean =>
  !!f.unit || f.scale !== 1 || !!unitWords(facts, f);

/** A key figure as the card shows it, for telling one row's from another's: its words and its period. */
const shownAs = (k: NonNullable<RowMaterial["key"]>): string =>
  `${k.written}\u0000${k.period ?? ""}`;

/**
 * The row's key figure from the fact items it draws on, by the rule in the header. Null with no figure. `taken`: the
 * key figures earlier rows show (shownAs): a figure shown so is never this row's key (walk 23 Nov, 3.5.3: every row
 * showed the same one), so the rule runs on the row's other figures, and a row with none left shows none.
 */
export function keyFigure(
  facts: Facts,
  itemIds: ReadonlySet<string>,
  taken: ReadonlySet<string> = new Set()
): RowMaterial["key"] | null {
  const seen = new Set<string>();
  const all: FactFigure[] = [];
  for (const item of facts.items) {
    if (!itemIds.has(item.id)) continue;
    // An item lists its refs in no set order; a ref's number ("A1:n2") is its place in the source's reading order.
    for (const ref of [...item.refs].sort((a, b) => refNumber(a) - refNumber(b))) {
      const f = facts.figures.get(ref);
      if (f && !seen.has(f.key)) {
        seen.add(f.key);
        all.push(f);
      }
    }
  }
  // A plain count is a number the analyst cannot use on the card ("4,000", pass 2 item 7): the key is a figure that
  // says what it counts, or none.
  const inOrder = all.filter((f) => counted(facts, f) && !taken.has(shownAs(keyOf(facts, f))));
  if (!inOrder.length) return null;
  const counts = new Map<string, number>();
  for (const f of inOrder) counts.set(measureKey(f), (counts.get(measureKey(f)) ?? 0) + 1);
  // The measure most figures share; a tie goes to the measure stated first (Map keeps first-seen order).
  const main = [...counts.entries()].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
  const ofMain = inOrder.filter((f) => measureKey(f) === main);
  let pick = ofMain[0]!;
  let best = yearOf(pick);
  for (const f of ofMain.slice(1)) {
    const y = yearOf(f);
    if (y !== null && (best === null || y > best)) {
      pick = f;
      best = y;
    }
  }
  return keyOf(facts, pick);
}

/**
 * A figure as the card's key shows it: as its source wrote it, with the unit written after it, and its period (else the
 * one year its paragraph's lead sentence states).
 */
function keyOf(facts: Facts, f: FactFigure): NonNullable<RowMaterial["key"]> {
  const year = yearOf(f);
  const period = f.period ?? (year !== null && f.leadYears.length === 1 ? f.leadYears[0]! : null);
  const after = unitWords(facts, f);
  return {
    written: `${f.written}${after ? (after.startsWith("/") ? after : ` ${after}`) : ""}`.slice(
      0,
      60
    ),
    unit: f.unit ? f.unit.slice(0, 16) : null,
    period: period ? period.slice(0, 40) : null,
  };
}

/** A table item's id ("A2.t1"). */
const TABLE = /\.t\d+$/;

/**
 * A table code would chart: a cell carries a citation, or its source names a publisher, and `chartFromTable` builds a
 * chart from it that passes the slide maker's own checks.
 */
function charted(facts: Facts, itemId: string): boolean {
  const item = facts.items.find((i) => i.id === itemId);
  if (!item) return false;
  const sourced =
    item.refs.some((r) => facts.figures.get(r)?.cites.length) ||
    !!facts.publisher.get(item.sourceId)?.trim();
  return sourced && chartFromTable(facts, itemId).ok;
}

/**
 * A table of a row's facts that code would chart (`charted`), as the planner reads it (fix-chart-density-2, item 1): what
 * it measures, how many values code would draw, and their period. Facts only: whether to chart it is the planner's call
 * (prompt:slides.PLAN), never code's.
 *   measure  the chart's title as chartFromTable names it (the table's part heading), else the table's first column
 *            header; "" when neither names it
 *   points   the values code would draw from it (every cell of every series)
 *   period   by period ("2019–2024", its first and last column), else the one period its cells share; "" when neither
 */
export type ChartableTable = { itemId: string; measure: string; points: number; period: string };

/** The tables of a row's sources that code would chart (`charted`), in the facts' order. */
export function chartableTables(facts: Facts, sources: readonly string[]): ChartableTable[] {
  const from = new Set(sources);
  const out: ChartableTable[] = [];
  for (const item of facts.items) {
    if (!from.has(item.sourceId) || !TABLE.test(item.id) || !charted(facts, item.id)) continue;
    const t = chartFromTable(facts, item.id);
    if (!t.ok) continue;
    const b = t.block as {
      type: string;
      title?: string;
      items?: unknown[];
      parts?: unknown[];
      series?: { name?: string; points: { label: string }[] }[];
    };
    const series = b.series ?? [];
    // A table of two measures code can prove ("GW" beside "%", measureClash) is never told as one (review-1417 M1): its
    // fullest series of one measure is (most values; a tie, the first column), else nothing is.
    if (
      measureClash(
        t.facts.map((f) => f.ref),
        facts
      ).length
    ) {
      const refsOf = (s: (typeof series)[number]) =>
        s.points.map((p) => (p as { value?: { ref?: string } }).value?.ref ?? "").filter(Boolean);
      let best: (typeof series)[number] | null = null;
      for (const s of series) {
        const refs = refsOf(s);
        if (refs.length && !measureClash(refs, facts).length)
          if (!best || refs.length > refsOf(best).length) best = s;
      }
      if (!best) continue;
      const refs = new Set(refsOf(best));
      const cells = t.facts.filter((f) => refs.has(f.ref));
      const periods = [...new Set(cells.map((f) => f.period ?? ""))];
      const labels = best.points.map((p) => p.label);
      const period =
        labels.length > 1 && labels.every((l) => periods.includes(l))
          ? `${labels[0]}–${labels.at(-1)}`
          : periods.length === 1
            ? periods[0]!
            : "";
      out.push({
        itemId: item.id,
        measure: (best.name ?? "").trim().slice(0, 80),
        points: refs.size,
        period,
      });
      continue;
    }
    const points =
      b.items?.length ?? b.parts?.length ?? series.reduce((n, s) => n + s.points.length, 0);
    // What is measured: a table of one value column, that column's header ("Market (EUR bn)"); else the chart's title
    // (the part's heading); else one series' name, its row's label when the columns are periods ("Average wait
    // (weeks)"); else the first value column's header when it is no period. Unnamed: "".
    const columns = [
      ...new Set(
        t.facts.map((f) => {
          const at = facts.figures.get(f.ref)?.context ?? "";
          return at.includes(" · ") ? at.split(" · ").at(-1)!.trim() : "";
        })
      ),
    ];
    const title = (b.title ?? "").trim();
    const declared = new Set(t.facts.map((f) => f.period ?? ""));
    const periodCols =
      columns.length > 0 && columns.every((c) => declared.has(c) || /^(?:19|20)\d{2}\b/.test(c));
    const named = series.length === 1 ? ((series[0] as { name?: string }).name ?? "").trim() : "";
    const measure =
      columns.length === 1 && !periodCols
        ? columns[0]! || title
        : title || named || (periodCols ? "" : columns[0] || "");
    // Values by period name their first and last ("2019–2024"); else the one period every cell gives.
    const labels =
      (b.items as { label: string }[] | undefined)?.map((i) => i.label) ??
      (b.parts as { label: string }[] | undefined)?.map((p) => p.label) ??
      series[0]?.points.map((p) => p.label) ??
      [];
    const periods = [...new Set(t.facts.map((f) => f.period ?? ""))];
    const byPeriod =
      labels.length > 1 && labels.every((l) => periods.includes(l))
        ? `${labels[0]}–${labels.at(-1)}`
        : "";
    const period = byPeriod || (periods.length === 1 ? periods[0]! : "");
    out.push({ itemId: item.id, measure: measure.slice(0, 80), points, period });
  }
  return out;
}

/** What one row's sources hold (`sources`: the facts' source ids the row draws on, deck-material.ts DeckRow). */
export function rowMaterial(
  facts: Facts,
  sources: readonly string[],
  /** The key figures earlier rows show (keyFigure): never this row's. */
  taken?: ReadonlySet<string>
): RowMaterial {
  const from = new Set(sources);
  const items = facts.items.filter((i) => from.has(i.sourceId));
  const tables = items.filter((i) => TABLE.test(i.id));
  const ids = new Set(items.map((i) => i.id));
  const key = keyFigure(facts, ids, taken);
  return {
    figures: figuresInReach(facts, ids),
    tables: tables.length,
    series: tables.filter((t) => charted(facts, t.id)).length,
    ...(key ? { key } : {}),
  };
}

/** A word right after a figure: a unit when it has a capital after its first letter ("GW", "GWh", "kWh"). */
const UNIT_AFTER = /^\s?(\p{L}{1,4})(?![\p{L}\p{N}])/u;

/**
 * A title's figure as the note quotes it: as the title writes it, with what is glued to it ("4-hour",
 * "600,000-a-year") or a unit the figure reader does not know right after it ("790 GW"), so no number stands bare.
 */
function quoted(title: string, written: string): string {
  // The figure itself, never the digits of another number ("4" in "2024").
  const escaped = written.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const at = new RegExp(`(?<![\\p{N}.,])${escaped}(?![\\p{N}])`, "u").exec(title)?.index;
  if (at === undefined) return written;
  const rest = title.slice(at + written.length);
  const glued = /^(?:-[\p{L}\p{N}]+)+/u.exec(rest)?.[0];
  if (glued) return `${written}${glued}`;
  const unit = UNIT_AFTER.exec(rest)?.[1];
  return unit && /^\p{L}+\p{Lu}/u.test(unit) ? `${written} ${unit}` : written;
}

/**
 * The row's note: its material has figures and its title names none; a figure the title states that its material
 * doesn't give; a title too long for a slide. Null when none applies. `facts` and `own` (the row's item ids): the title
 * is read against the row's own material, as the build reads it.
 */
export function rowNote(
  title: string,
  material: RowMaterial,
  facts?: Facts,
  own?: ReadonlySet<string>
): string | null {
  const t = outlineNote();
  const out: string[] = [];
  if (material.figures >= NOTE_FIGURES && !readFigures(title, { limit: 1 }).length)
    out.push(outlineNote().figures);
  if (facts && own) {
    const p = titleProblems(title, facts, own);
    const say = (figures: string[]) => {
      const q = figures.map((f) => `"${quoted(title, f)}"`);
      const list = q.length > 1 ? `${q.slice(0, -1).join(", ")} and ${q.at(-1)}` : q[0]!;
      return { figures: list, it: q.length > 1 ? "them" : "it" };
    };
    const missing = p.figures.filter((f) => !p.unread.includes(f));
    if (missing.length) out.push(fill(t.missing, say(missing)));
    if (p.unread.length) out.push(fill(t.unread, say(p.unread)));
    if (p.long) out.push(t.long);
  }
  return out.length ? out.join(" ").slice(0, 300) : null;
}

/**
 * Every row's material and note, from the facts the rows were read into. A row with nothing to draw on gets neither
 * (its flag says so). No row with material: nothing is read at all.
 *
 * Walk 23 Nov, 3.5.3: each row shows its own. A row that names one whole answer with a heading per part is shown by the
 * part it maps to (`focus`, one of `focus` sources: deck-material.ts DeckRow.focus): its figures, key figure and the
 * note's count are that part's, while a title figure is still checked against all the row draws on, as the build
 * checks it. A key figure an earlier row shows is never a later row's (keyFigure `taken`).
 */
export function rowsMaterial(
  facts: FactsInput,
  rows: readonly {
    title: string;
    sources: readonly string[];
    from?: OutlineIn["from"];
    focus?: string;
  }[],
  focus: FactsInput["sources"] = []
): { material?: RowMaterial; note?: string }[] {
  if (!rows.some((r) => r.sources.length)) return rows.map(() => ({}));
  const shown = new Map(focus.map((s) => [s.id, s]));
  const used = focus.filter((s) => rows.some((r) => r.sources.length && r.focus === s.id));
  const read = readFacts(used.length ? { ...facts, sources: [...facts.sources, ...used] } : facts);
  const taken = new Set<string>();
  return rows.map((r) => {
    if (!r.sources.length) return {};
    const part = r.focus ? shown.get(r.focus) : undefined;
    const material = rowMaterial(read, part ? [part.id] : r.sources, taken);
    if (material.key) taken.add(shownAs(material.key));
    const own = new Set(read.items.filter((i) => r.sources.includes(i.sourceId)).map((i) => i.id));
    const note = rowNote(r.title, material, read, own);
    return { material, ...(note ? { note } : {}) };
  });
}
