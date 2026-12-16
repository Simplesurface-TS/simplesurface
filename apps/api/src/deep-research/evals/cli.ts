/**
 * Deep research evals: the offline replay (free), the estimates (free), and the live arms (PAID, refused unless asked
 * for twice). From apps/api:
 *
 *   pnpm exec tsx src/deep-research/evals/cli.ts replay              # recorded runs → checks + passage-pick recall, 0¢
 *   pnpm exec tsx src/deep-research/evals/cli.ts estimate            # what the live sets would cost, no calls
 *   pnpm exec tsx src/deep-research/evals/cli.ts stress --live --yes-spend [--tier casual|serious] [--brief <id>]
 *   pnpm exec tsx src/deep-research/evals/cli.ts h2h --live --yes-spend      # needs RESEARCH_LOOP_URL (preview only)
 *   pnpm exec tsx src/deep-research/evals/cli.ts exa-probe --yes-spend       # ONE Exa search, 1 result: under 1¢
 *
 * The live arms need the model and Exa keys in the environment (never printed) and write their measurements to
 * --out (default deep-research-evals.json). The stress set is evals/briefs.ts; the head-to-head runs the three
 * briefs marked h2h through the old engine (on the workflow's own outline) and both workflow tiers, and applies the
 * scope's pass bar. Arm D (Moe, one serious deep turn) is run by hand in the bench's docked chat with the same brief.
 */
import { writeFileSync } from "node:fs";

import { exaSearch } from "../../lib/search-providers/exa.js";

import { httpLoopClient } from "../../free-form/section.js";
import type { Tier } from "../../moe-next/models.js";
import { STRESS_BRIEFS } from "./briefs.js";
import {
  estimateHeadToHead,
  estimateStress,
  passBar,
  perSection,
  runOldEngineArm,
  runWorkflowArm,
  type RunMetrics,
} from "./live.js";
import { loadRecorded, oldGrade, pickRecall, RECORDED, replayChecks, tokensOf } from "./replay.js";
import "../index.js";

const args = process.argv.slice(2);
const cmd = args[0] ?? "replay";
const flag = (f: string) => args.includes(f);
const opt = (f: string) => {
  const i = args.indexOf(f);
  return i >= 0 ? args[i + 1] : undefined;
};

async function replay(): Promise<void> {
  for (const r of RECORDED) {
    const rec = loadRecorded(r.id);
    const before = oldGrade(rec);
    const now = await replayChecks(rec);
    console.log(
      `${r.id}: old ${before.found}/${before.numbers} found; workflow checks ${now.found}/${now.numbers} found, ` +
        `${now.check_this} to check, ${now.not_found} not found, ${now.backed}/${now.figure_claims} cited figures in their passages`
    );
    console.table(
      [2, 3, 4].map((per) => {
        const p = pickRecall(rec, per);
        return {
          per,
          found: p.found,
          seen: p.seen,
          recall: p.recall.toFixed(2),
          tokens: tokensOf(p.shownChars),
        };
      })
    );
  }
}

function estimate(): void {
  const rows = [...estimateStress(STRESS_BRIEFS), ...estimateHeadToHead(STRESS_BRIEFS)];
  console.table(rows);
  console.log(
    `All arms: about $${rows.reduce((n, r) => n + r.usd, 0).toFixed(2)} (estimate, before reruns).`
  );
}

function refuseUnlessAsked(): void {
  if (!flag("--live") || !flag("--yes-spend")) {
    estimate();
    console.log("This set makes paid calls. Run it again with --live --yes-spend to spend.");
    process.exit(2);
  }
}

async function stress(): Promise<RunMetrics[]> {
  refuseUnlessAsked();
  const tiers: Tier[] = opt("--tier") ? [opt("--tier") as Tier] : ["casual", "serious"];
  const briefs = STRESS_BRIEFS.filter((b) => !opt("--brief") || b.id === opt("--brief"));
  const out: RunMetrics[] = [];
  for (const b of briefs)
    for (const t of tiers) {
      const r = await runWorkflowArm(b, t, { capUsd: 6, signal: AbortSignal.timeout(30 * 60_000) });
      out.push(r.metrics);
      console.log(
        JSON.stringify({ ...r.metrics, perSection: perSection(r.metrics), error: r.error })
      );
    }
  return out;
}

async function headToHead(): Promise<RunMetrics[]> {
  refuseUnlessAsked();
  const url = process.env.RESEARCH_LOOP_URL;
  if (!url) throw new Error("RESEARCH_LOOP_URL is not set (the old engine runs on preview only).");
  const loop = httpLoopClient(url);
  const out: RunMetrics[] = [];
  for (const b of STRESS_BRIEFS.filter((x) => x.h2h)) {
    const casual = await runWorkflowArm(b, "casual", {
      capUsd: 6,
      signal: AbortSignal.timeout(30 * 60_000),
    });
    const serious = await runWorkflowArm(b, "serious", {
      capUsd: 6,
      signal: AbortSignal.timeout(30 * 60_000),
    });
    const old = await runOldEngineArm(b, casual.outline as never, loop, {
      signal: AbortSignal.timeout(30 * 60_000),
    });
    out.push(old, casual.metrics, serious.metrics);
    for (const wf of [casual.metrics, serious.metrics])
      console.log(`${b.id} ${wf.arm} vs old engine:`, JSON.stringify(passBar(old, wf)));
  }
  return out;
}

/**
 * One Exa /search, one result, asking for page text and highlights in the same call (what gather does): says whether
 * both came back, and what Exa charged. Approved once (coordinator, 22 Oct): under 1¢. Prints no key and no page text.
 */
async function exaProbe(): Promise<void> {
  if (!flag("--yes-spend")) {
    console.log("One paid Exa search (under 1 cent). Run again with --yes-spend.");
    process.exit(2);
  }
  const { hits, usd } = await exaSearch({
    query: "India electric two-wheeler sales FY2025",
    num: 1,
    text: 500,
    highlightQuery: "unit sales FY2025",
    highlightChars: 300,
  });
  const h = hits[0];
  console.log(
    JSON.stringify({
      results: hits.length,
      text: h?.text ? h.text.length : 0,
      highlights: h?.highlights.length ?? 0,
      usd,
    })
  );
}

async function main(): Promise<void> {
  if (cmd === "replay") return replay();
  if (cmd === "estimate") return estimate();
  if (cmd === "exa-probe") return exaProbe();
  const results = cmd === "stress" ? await stress() : cmd === "h2h" ? await headToHead() : null;
  if (!results) throw new Error(`Unknown command "${cmd}": replay, estimate, stress or h2h.`);
  const file = opt("--out") ?? "deep-research-evals.json";
  writeFileSync(file, JSON.stringify(results, null, 2));
  console.log(`Wrote ${file}.`);
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
