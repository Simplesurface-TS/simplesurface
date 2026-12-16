// The plan's quote (slice 3): what a run of this outline will take, from measured figures only.
//   - Money: the free-form estimate per section (engine-runs/free-form.ts FREE_FORM_ESTIMATE_USD,
//     from staging runs: 11–26¢ a section, model plus Exa), times the sections.
//   - Time: a section took 35–55 s on staging, and a run writes MAX_SECTIONS_AT_ONCE (6) at once,
//     so about ceil(sections / 6) rounds of 35–55 s.
//   - Credits: null until the CEO sets the rate for reports. (The app's own dollars-to-credits rule
//     is lib/credits/metered-usage-math.ts estimateCreditsForCost, provider dollars plus a 20%
//     margin over $0.10 a credit, rounded up; it is not applied here.)
import { CAP_PER_RUN_USD } from "../../engine-runs/budget.js";
import { FREE_FORM_ESTIMATE_USD } from "../../engine-runs/free-form.js";
import { MAX_SECTIONS_AT_ONCE } from "../../engine-runs/report-run.js";
import { SOURCE_KIND_LABEL, type SourceKind } from "./blueprints/types.js";
import type { PlanState, Quote } from "./types.js";

/** Seconds one section took on staging (slice 2 runs). */
export const SECTION_SECONDS = { low: 35, high: 55 } as const;

const round4 = (usd: number) => Math.round(usd * 10_000) / 10_000;

export function quotePlan(state: PlanState): Quote {
  const sections = state.outline.sections.length;
  const rounds = Math.ceil(sections / MAX_SECTIONS_AT_ONCE);
  const lowMin = Math.max(1, Math.round((rounds * SECTION_SECONDS.low) / 60));
  const highMin = Math.max(lowMin, Math.ceil((rounds * SECTION_SECONDS.high) / 60));
  const usd = {
    low: round4(FREE_FORM_ESTIMATE_USD.lowUsd * sections),
    expected: round4(FREE_FORM_ESTIMATE_USD.expectedUsd * sections),
    high: round4(FREE_FORM_ESTIMATE_USD.highUsd * sections),
  };

  const bySource = new Map<SourceKind, number>();
  for (const m of state.meta) {
    for (const k of m.sources) bySource.set(k, (bySource.get(k) ?? 0) + 1);
  }
  const sourceMix = [...bySource]
    .sort((a, b) => b[1] - a[1])
    .map(([kind, n]) => ({ kind, label: SOURCE_KIND_LABEL[kind], sections: n }));

  return {
    sections,
    tables: state.outline.sections.reduce((n, s) => n + s.tables_wanted.length, 0),
    mustHaves: state.meta.reduce((n, m) => n + m.mustHaves.length, 0),
    minutes: { low: lowMin, high: highMin },
    usd,
    credits: null,
    sourceMix,
    mayHitCap: usd.high > CAP_PER_RUN_USD,
  };
}
