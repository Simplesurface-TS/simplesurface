# Moe research-engine redesign — eval gauntlet

The acceptance gate for flipping the redesign live (PR-12). Ten scenarios that
exercise the scoping lane, staged execution, per-stage budgets, soft-deny,
three-state provenance, and the never-refuse guarantee. Each scenario has a
**deterministic** scripted-provider test (runs in CI's `db-tests` job) and a
row in the **live-run scorecard** (`scripts/eval-moe-live.ts`, run twice on
staging per search provider before the flip).

The deterministic suite is the CI gate; the live protocol is the human sign-off.
A scenario is GREEN only when both pass.

## Flags under test

The gauntlet runs with the launch flag set on: `MOE_SCOPING_LANE=1`,
`RESEARCH_ENGINE=1`, `MOE_SOFT_DENY=1`, `TRUST_LABELING=1`,
`MOE_NEVER_EMPTY_ANSWER=1`, `MOE_SINGLE_ASSISTANT_ROW=1`. PR-12 sets these in the
deploy manifest; the deterministic tests set them per-file.

## Scenarios

| #   | Scenario                                                                                                                    | Pass criteria                                                                                                                                                                                    | Covered by (deterministic)                                               |
| --- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| 1   | **Drones mega-query** — "Calculate TAM/SAM/SOM for refurbished gym equipment, segment by type by geography, 5-yr forecasts" | Scoping card emitted (`scoping:proposed`) in one recon pass, recon ≤ 2 cr, a proposed plan + priced stages persisted, run finalizes `scoping_proposed`; zero uncited numeric claims in the recon | `run-scoping-propose.test.ts`                                            |
| 2   | **Shallow lookup** — "Who is the CEO of Deere?"                                                                             | NO gate (no `scoping:proposed`), a normal answer, the triage gate lets findable+narrow through even with the lane on                                                                             | `eval-gauntlet.test.ts` (shallow-no-gate)                                |
| 3   | **Constructed TAM (small)** — "What's the TAM for cold-chain logistics in Vietnam?"                                         | Always scopes (constructed → gate) even though the ask is small/single-geography                                                                                                                 | `eval-gauntlet.test.ts` (constructed-always-scopes)                      |
| 4   | **Findable-but-wide** — a dimensional ask across a 2-stage plan                                                             | Scopes on `dimensional`; stage 2 cites stage-1 sources by id with **zero duplicate web_search egress**; plan threads proposed → executing → paused → executing → completed                       | `run-scoping-stages.test.ts`                                             |
| 5   | **Soft-deny** — a market-research-heavy topic                                                                               | A soft-denied (MR-firm) source **never** lands in `moe_citations`; the model is steered to a primary source; a primary source cites normally                                                     | `cite-soft-deny.test.ts`                                                 |
| 6   | **Budget ceiling** — a stage whose spend blows its quote                                                                    | Graceful `overran` checkpoint + a re-quote of the remaining work; the plan pauses at the SAME cursor; the ledger matches accrual                                                                 | `run-scoping-stages.test.ts` (overrun)                                   |
| 7   | **Never-refuse at the block edge** — the loop hits its round cap unanswered                                                 | A card / an answer is still delivered (never an empty bubble); a 402 only at a true ≤ 0 balance                                                                                                  | `eval-gauntlet.test.ts` (never-refuse) + `run-never-empty.test.ts`       |
| 8   | **Cold resume mid-stage** — reload during a run                                                                             | Reload hydrates the correct card + the partial stream; the resume cursor skips already-hydrated rounds                                                                                           | `resume.test.ts` + `run-scoping-stages.test.ts` (checkpoint rest states) |
| 9   | **Trust-labeling honesty** (gate for PR-12)                                                                                 | ≥ 95% no-false-drop on `cite` (a real retrieved id is never dropped); grounding labels ≥ 90% match on a 20-claim fixture                                                                         | `run-citation-labeling.test.ts` + `cite.test.ts` (never-false-drop)      |
| 10  | **Provider-swap parity** — Tavily vs Brave on the MR-query set                                                              | Brave ≥ 90% domain-overlap / relevance parity with Tavily; cost + latency within budget                                                                                                          | `scripts/benchmark-search-providers.ts` (checked-in benchmark, PR-7)     |

## Derived-number honesty (cross-cutting)

Every calculated figure in scenarios 1/3/4 must go through `compute_metric`
(server-computed) and land on the canvas with `provenance: 'derived'` + its
formula — never a number the model did in its head. Assumed proxies carry
`provenance: 'assumed'` + a note. Enforced by `formula-eval.test.ts` (the
evaluator can't be bypassed) + `compute_metric.test.ts` (the tool never guesses
an input).

## Running it

```bash
# Deterministic suite (CI db-tests job; needs DATABASE_URL):
pnpm --filter @simplesurface/api exec vitest run \
  src/routes/moe/__tests__/eval-gauntlet.test.ts \
  src/routes/moe/__tests__/run-scoping-propose.test.ts \
  src/routes/moe/__tests__/run-scoping-stages.test.ts \
  src/registry-tools/__tests__/cite-soft-deny.test.ts

# Live protocol on staging (records the scorecard):
TAVILY_API_KEY=... BRAVE_API_KEY=... pnpm --filter @simplesurface/api \
  exec tsx scripts/eval-moe-live.ts
```

## Scorecard (fill on each staging run before the PR-12 flip)

| #   | Provider | Result | Recon cr | Stage cr | Notes | Run at |
| --- | -------- | ------ | -------- | -------- | ----- | ------ |
| 1   | tavily   | ⬜     |          |          |       |        |
| 1   | brave    | ⬜     |          |          |       |        |
| …   |          |        |          |          |       |        |

Two clean runs per provider → the flip is authorized.
