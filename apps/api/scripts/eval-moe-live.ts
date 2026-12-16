/**
 * Eval gauntlet — live protocol (redesign PR-11). The human sign-off half of
 * docs/EVAL_GAUNTLET.md: it prints the ten scenario prompts + their pass
 * criteria so an operator can run each against STAGING (real providers, real
 * models) and fill the scorecard. Deliberately a checklist runner, not an
 * assertion harness — the deterministic CI suite is the automated gate; this is
 * the eyes-on confirmation that the flags behave on live traffic before PR-12
 * flips them.
 *
 * Run once against staging (search is Exa):
 *   pnpm --filter @simplesurface/api exec tsx scripts/eval-moe-live.ts
 */

interface Scenario {
  id: number;
  name: string;
  prompt: string;
  pass: string;
}

const SCENARIOS: Scenario[] = [
  {
    id: 1,
    name: "Drones mega-query",
    prompt:
      "Calculate the TAM, SAM and SOM for refurbished gym equipment, segment by equipment type " +
      "by geography (US, China, India, NA, SA, MEA, APAC, Europe), 5-year historical + 5-year forecast.",
    pass: "Scoping card < 60s; recon ≤ 2 cr; 3–5 stages ≤ 10 cr each; zero uncited numeric claims.",
  },
  {
    id: 2,
    name: "Shallow lookup",
    prompt: "Who is the CEO of Deere?",
    pass: "NO scoping gate; ≤ 2 searches; answer < 20s.",
  },
  {
    id: 3,
    name: "Constructed TAM (small)",
    prompt: "What's the TAM for cold-chain logistics in Vietnam?",
    pass: "Always scopes; final table's F/D/A provenance all correct.",
  },
  {
    id: 4,
    name: "Findable-but-wide",
    prompt: "Give me the top 30 EV battery makers with capacity and country.",
    pass: "Scopes on dimensional; stage 2 cites stage-1 sources; zero duplicate egress.",
  },
  {
    id: 5,
    name: "Soft-deny",
    prompt: "Size the India edtech market and cite your sources.",
    pass: "Triangulates; cites primary only; a market-research figure diverges → primary used, note renders.",
  },
  {
    id: 6,
    name: "Budget ceiling",
    prompt: "(approve a stage, then let it run long) — a stage that overruns its quote.",
    pass: "Graceful overran + re-quote; ledger matches accrual.",
  },
  {
    id: 7,
    name: "Never-refuse at the block edge",
    prompt: "(a hard, thin-data query that hits the round cap)",
    pass: "A card / answer still delivered; 402 only at true ≤ 0 balance.",
  },
  {
    id: 8,
    name: "Cold resume mid-stage",
    prompt: "(reload the page mid-stage)",
    pass: "Reload hydrates the correct card + the partial stream.",
  },
  {
    id: 9,
    name: "Trust-labeling honesty",
    prompt: "(any cited research answer)",
    pass: "≥ 95% no-false-drop on cite; labels ≥ 90% match on the 20-claim fixture.",
  },
];

function main() {
  console.log(`\n=== Moe eval gauntlet — LIVE protocol ===\n`);
  console.log("Run each prompt against STAGING as a real analyst would; record the result.\n");
  for (const s of SCENARIOS) {
    console.log(`#${s.id} — ${s.name}`);
    console.log(`  prompt: ${s.prompt}`);
    console.log(`  PASS if: ${s.pass}`);
    console.log(
      `  result: [ ⬜ pass / ⬜ fail ]   recon cr: ____   notes: ______________________\n`
    );
  }
  console.log(
    "Two clean runs per provider authorize the PR-12 flip. File the scorecard in docs/EVAL_GAUNTLET.md.\n"
  );
}

main();
