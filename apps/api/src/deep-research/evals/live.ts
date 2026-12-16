// The live eval arms (engine-launch-scope.md §10): the six-brief stress set and the head-to-head against the old
// engine. PAID: none of this runs in tests or by default. evals/cli.ts runs it only with --live and
// --yes-spend, and prints the estimate first. What is measured per run is the scope's list: numbers per section,
// % found, % to check, not found, sources and pages per section, time, cost, failed sections.
import { extractNumbers } from "../../free-form/extract.js";
import { gradeNumbers, summarise } from "../../free-form/grade.js";
import { cutNotFound } from "../../free-form/not-found.js";
import type { PageText } from "../../free-form/reread.js";
import { loopUsd, type LoopClient, type SectionRequest } from "../../free-form/section.js";
import { newEvidence } from "../../moe-next/evidence.js";
import type { Tier } from "../../moe-next/models.js";
import { runWorkflow } from "../../workflows/runner.js";
import { DEEP_RESEARCH, DEEP_RESEARCH_ID } from "../workflow.js";
import type { StressBrief } from "./briefs.js";

// ---------------------------------------------------------------- estimates (no calls)

/**
 * Per-section cost estimates (US$ of our cost), from the hand-back's working: casual 17–22¢, serious 22–30¢ a
 * section (Exa page text about 8–12¢ of it); the old engine measured 12¢ (fixtures README). Moe's one serious deep
 * turn is held to its spend boundary (about 67¢). Replace with the stress test's measurements.
 */
export const EST_SECTION_USD = { casual: 0.22, serious: 0.3, old: 0.12 } as const;
export const EST_OUTLINE_USD = 0.01;
export const EST_MOE_TURN_USD = 0.67;
/** Sections a brief's outline is expected to have (the outline brief: usually 6 to 12). */
export const EST_SECTIONS = 10;

export type Estimate = { label: string; runs: number; usd: number };

export function estimateStress(
  briefs: readonly StressBrief[],
  tiers: readonly Tier[] = ["casual", "serious"]
): Estimate[] {
  return tiers.map((t) => ({
    label: `stress, ${t}`,
    runs: briefs.length,
    usd: round2(briefs.length * (EST_OUTLINE_USD + EST_SECTIONS * EST_SECTION_USD[t])),
  }));
}

export function estimateHeadToHead(briefs: readonly StressBrief[]): Estimate[] {
  const n = briefs.filter((b) => b.h2h).length;
  return [
    {
      label: "A old engine (preview only)",
      runs: n,
      usd: round2(n * EST_SECTIONS * EST_SECTION_USD.old),
    },
    {
      label: "B workflow, casual",
      runs: n,
      usd: round2(n * (EST_OUTLINE_USD + EST_SECTIONS * EST_SECTION_USD.casual)),
    },
    {
      label: "C workflow, serious",
      runs: n,
      usd: round2(n * (EST_OUTLINE_USD + EST_SECTIONS * EST_SECTION_USD.serious)),
    },
    {
      label: "D Moe, one serious deep turn (run by hand in the bench's docked chat)",
      runs: n,
      usd: round2(n * EST_MOE_TURN_USD),
    },
  ];
}

const round2 = (n: number) => Math.round(n * 100) / 100;

// ---------------------------------------------------------------- what a run measured

export type RunMetrics = {
  arm: string;
  brief: string;
  sections: number;
  failed: number;
  numbers: number;
  found: number;
  checkThis: number;
  notFound: number;
  sources: number;
  pages: number;
  usd: number;
  ms: number;
};

export const perSection = (m: RunMetrics) => ({
  numbers: m.sections ? m.numbers / m.sections : 0,
  foundPct: m.numbers ? (m.found / m.numbers) * 100 : 0,
  checkPct: m.numbers ? (m.checkThis / m.numbers) * 100 : 0,
  pages: m.sections ? m.pages / m.sections : 0,
  usd: m.sections ? m.usd / m.sections : 0,
});

/**
 * The scope's proposed pass bar (§10.2): the workflow within 10% of the old engine on numbers per section and % found,
 * at no more than 1.2× the cost and 1.5× the time. Joshua then reads two sections a brief blind, in separate messages.
 */
export function passBar(old: RunMetrics, wf: RunMetrics): { pass: boolean; why: string[] } {
  const a = perSection(old);
  const b = perSection(wf);
  const why: string[] = [];
  if (b.numbers < a.numbers * 0.9)
    why.push(`numbers a section ${b.numbers.toFixed(1)} < 90% of ${a.numbers.toFixed(1)}`);
  if (b.foundPct < a.foundPct - 10)
    why.push(`found ${b.foundPct.toFixed(0)}% is over 10 points under ${a.foundPct.toFixed(0)}%`);
  if (wf.usd > old.usd * 1.2) why.push(`cost $${wf.usd.toFixed(2)} > 1.2× $${old.usd.toFixed(2)}`);
  if (wf.ms > old.ms * 1.5)
    why.push(`time ${(wf.ms / 1000).toFixed(0)} s > 1.5× ${(old.ms / 1000).toFixed(0)} s`);
  return { pass: why.length === 0, why };
}

// ---------------------------------------------------------------- arm B / C: the workflow

/** The definition as an eval runs it: no workspace, so the result goes back as text instead of into a new document. */
export const EVAL_DEFINITION = {
  ...DEEP_RESEARCH,
  steps: DEEP_RESEARCH.steps.map((s) =>
    s.block === "handoff" ? { ...s, to: "moe" as const, then: undefined } : s
  ),
};

export const briefInput = (b: StressBrief) => ({
  text: b.question,
  ...(b.region ? { region: b.region } : {}),
  ...(b.period ? { period: b.period } : {}),
  ...(b.currency ? { currency: b.currency } : {}),
  ...(b.mustHaves.length ? { must_haves: b.mustHaves } : {}),
});

/** One brief through the workflow (offer, then Start), measured. PAID. */
export async function runWorkflowArm(
  b: StressBrief,
  tier: Tier,
  o: { capUsd: number; signal: AbortSignal }
): Promise<{ metrics: RunMetrics; outline: unknown; error?: string }> {
  const t0 = Date.now();
  const evidence = newEvidence();
  const base = {
    workflowId: DEEP_RESEARCH_ID,
    definition: EVAL_DEFINITION,
    input: briefInput(b),
    tier,
    capUsd: o.capUsd,
    signal: o.signal,
    evidence,
  };
  const offer = await runWorkflow(base);
  const done =
    offer.status === "waiting"
      ? await runWorkflow({ ...base, state: offer.state, phase: "run" })
      : offer;
  const merged = done.state.steps.merged?.output as
    | { items: unknown[]; totals: Record<string, number>; failed: unknown[] }
    | undefined;
  const t = merged?.totals ?? {};
  return {
    metrics: {
      arm: `workflow ${tier}`,
      brief: b.id,
      sections: merged?.items.length ?? 0,
      failed: merged?.failed.length ?? 0,
      numbers: t.numbers ?? 0,
      found: t.found ?? 0,
      checkThis: t.check_this ?? 0,
      notFound: t.not_found ?? 0,
      sources: t.sources ?? 0,
      pages: Object.keys(evidence.pages).length,
      usd: done.state.spentUsd,
      ms: Date.now() - t0,
    },
    outline: offer.state.steps.outline?.output,
    ...(done.error ? { error: done.error } : {}),
  };
}

// ---------------------------------------------------------------- arm A: the old engine, on the same outline

type OutlineValue = {
  title: string;
  sections: { id: string; title: string; covers?: string; tables?: string[]; figures?: string[] }[];
};

/** The workflow's outline, section by section, as the research loop's request (so both arms write the same sections). */
export function loopRequests(b: StressBrief, outline: OutlineValue): SectionRequest[] {
  return outline.sections.map((s) => ({
    brief: b.question,
    section_title: s.title,
    section_spec: {
      covers: s.covers ?? s.title,
      tables_wanted: s.tables ?? [],
      must_include: s.figures ?? [],
    },
    report_title: outline.title,
    ...(b.region ? { region: b.region } : {}),
    ...(b.period ? { period: b.period } : {}),
    ...(b.currency ? { currency: b.currency } : {}),
    include_pages: true,
  }));
}

/** One brief through the old engine (services/research-loop on preview), section by section, graded as it was. PAID. */
export async function runOldEngineArm(
  b: StressBrief,
  outline: OutlineValue,
  loop: LoopClient,
  o: { signal: AbortSignal; atOnce?: number }
): Promise<RunMetrics> {
  const t0 = Date.now();
  const reqs = loopRequests(b, outline);
  const m: RunMetrics = {
    arm: "old engine",
    brief: b.id,
    sections: reqs.length,
    failed: 0,
    numbers: 0,
    found: 0,
    checkThis: 0,
    notFound: 0,
    sources: 0,
    pages: 0,
    usd: 0,
    ms: 0,
  };
  const atOnce = o.atOnce ?? 6;
  for (let i = 0; i < reqs.length; i += atOnce) {
    const batch = await Promise.allSettled(
      reqs.slice(i, i + atOnce).map((r) => loop.writeSection(r, { signal: o.signal }))
    );
    for (const res of batch) {
      if (res.status !== "fulfilled") {
        m.failed++;
        continue;
      }
      const r = res.value;
      m.usd += loopUsd(r);
      const pages = new Map<string, PageText | null>(
        (r.pages ?? []).map((p) => [
          p.url,
          { url: p.url, title: p.title ?? undefined, text: p.text },
        ])
      );
      const cut = cutNotFound(r.markdown);
      const s = summarise(gradeNumbers(extractNumbers(cut.markdown, r.sources), pages, r.sources));
      m.numbers += s.numbers;
      m.found += s.found;
      m.checkThis += s.checkThis;
      m.notFound += cut.notFound.length;
      m.sources += r.sources.length;
      m.pages += pages.size;
    }
  }
  m.ms = Date.now() - t0;
  return m;
}
