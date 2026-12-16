// Series choice (CEO ruling 2026-09-25: "when several sources cover a series, the best group
// wins; this replaces 'one source per series'"). A series is a set of fields that differ only in
// period (containerboard demand 2021-2027). run.ts calls chooseSeriesValues() for every series
// after each lap settles; it never changes which candidates the checks accept, only which of the
// accepted ones a settled field holds.
import type { PlanField } from "./types.js";
import { GROUP_ORDER, groupRank, type SourceGroup } from "./sources.js";

/** A candidate check.ts accepted for one field, and the page it is on (`source` = the page URL). */
export type AcceptedRef = { candidateId: string; source: string; group: SourceGroup };
/** One field of a series: the value it holds (null when it is not settled) and every candidate
 *  the checks accepted for it in the passages a call showed it, in the order they were shown. */
export type SeriesMember = {
  fieldId: string;
  settled: AcceptedRef | null;
  accepted: readonly AcceptedRef[];
};
export type SeriesMove = {
  fieldId: string;
  from: AcceptedRef;
  to: AcceptedRef;
  rule: "group" | "series";
};

/** Fields with the same key differ only in period. The period's own flags (forecast,
 *  currentPeriod), the label, the id and the target are not part of it: demand 2021-2025 (actual)
 *  and 2026-2027 (forecast) are one series. */
export function seriesKey(field: PlanField): string {
  return JSON.stringify([
    field.exhibitId,
    field.concept,
    field.measure,
    field.units,
    field.currencies,
    field.region,
    field.granularity,
    field.entity,
    field.signed,
  ]);
}

/** The plan's fields grouped into series, each in plan order; a field alone is a series of one. */
export function seriesOf(fields: readonly PlanField[]): PlanField[][] {
  const byKey = new Map<string, PlanField[]>();
  for (const f of fields) {
    const key = seriesKey(f);
    const list = byKey.get(key);
    if (list) list.push(f);
    else byKey.set(key, [f]);
  }
  return [...byKey.values()];
}

/** One series' values after a lap settles. Only settled fields take part, and a field only ever
 *  moves to another candidate the checks accepted for that same field, on a page the model already
 *  picked for this series ("vetted"): the checks alone also accept, for containerboard demand
 *  2025-2026, a row of LNG supply on a page no pick came from (2026-09-25 run, S85).
 *  1. Per field, the best group wins: official, then trusted, then unknown, then seller.
 *  2. The series source. Groups are tried best first; the best available group is the first with
 *     a page whose accepted candidates cover at least half the settled fields, and that page (most
 *     fields covered, then most values held, then first seen) is the series source. Each settled
 *     field it covers moves to its value, unless the field already holds a better group's value:
 *     a series never loses a better source, and the rest reads from one page instead of mixing
 *     bases (the 2026-09-25 run delivered 204.4 -> 185 -> 205 for 2022-2024 from two sellers).
 *  Returns the moves in member order ([] when nothing changes); `from` is the value held before. */
export function chooseSeriesValues(members: readonly SeriesMember[]): SeriesMove[] {
  const settled = members.filter(
    (m): m is SeriesMember & { settled: AcceptedRef } => m.settled !== null
  );
  if (settled.length === 0) return [];
  const vetted = new Set(settled.map((m) => m.settled.source));
  const current = new Map(settled.map((m) => [m.fieldId, m.settled]));

  // 1. Per field, the best group among the field's own accepted candidates on vetted pages.
  for (const m of settled) {
    const options = m.accepted.filter((a) => vetted.has(a.source));
    const best = options.reduce<AcceptedRef | null>(
      (b, a) => (b === null || groupRank(a.group) < groupRank(b.group) ? a : b),
      null
    );
    if (best && groupRank(best.group) < groupRank(current.get(m.fieldId)!.group))
      current.set(m.fieldId, best);
  }

  // 2. The series source: the best group with a page covering at least half the settled fields.
  const groupOf = new Map<string, SourceGroup>();
  for (const m of settled)
    for (const a of [m.settled, ...m.accepted])
      if (vetted.has(a.source)) groupOf.set(a.source, a.group);
  const covers = (source: string) =>
    settled.filter((m) => m.accepted.some((a) => a.source === source)).length;
  const holds = (source: string) => [...current.values()].filter((a) => a.source === source).length;
  let anchor: { source: string; group: SourceGroup } | null = null;
  for (const group of GROUP_ORDER) {
    const pages = [...groupOf]
      .filter(([, g]) => g === group)
      .map(([source]) => ({ source, covers: covers(source), holds: holds(source) }));
    const best = pages.sort((a, b) => b.covers - a.covers || b.holds - a.holds)[0]; // stable: first seen on a tie
    if (best && best.covers * 2 >= settled.length) {
      anchor = { source: best.source, group };
      break;
    }
  }
  if (anchor) {
    for (const m of settled) {
      const held = current.get(m.fieldId)!;
      if (held.source === anchor.source || groupRank(held.group) < groupRank(anchor.group))
        continue;
      const own = m.accepted.find((a) => a.source === anchor.source);
      if (own) current.set(m.fieldId, own);
    }
  }

  const moves: SeriesMove[] = [];
  for (const m of settled) {
    const to = current.get(m.fieldId)!;
    if (to.candidateId === m.settled.candidateId) continue;
    // "group" when the field gained a better group, "series" when it only moved to the series source.
    moves.push({
      fieldId: m.fieldId,
      from: m.settled,
      to,
      rule: groupRank(to.group) < groupRank(m.settled.group) ? "group" : "series",
    });
  }
  return moves;
}
