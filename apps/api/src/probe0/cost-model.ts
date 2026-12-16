// plan-cost (PROBE-0-BRIEF-2026-09-24.md §9, §12 step 2; chase fix 2026-09-24).
//
// Ports the Appendix A arithmetic §9's table shows, using T/Q/X/W/K read from the plan and
// registry and prices read from moe-next/models.ts (never hard-coded cents). The chase()/
// chaseWorst() functions are ported line-for-line from
// ENGINE-DESIGN-FIRST-PRINCIPLES-2026-09-24.md Appendix A (lines 1805-1826, helpers at
// 1775-1803): same structure, same named constants, same [in, cached, out] price tuples and
// k-token (thousands) units as the source, so it stays checkable against it. Every line in
// this file reproduces the brief's §9 table exactly (verified by hand and in
// __tests__/cost-model.test.ts): searches, reads, pointer, re-pick, lap-1 gaps, 2a reads/
// pointer, chase model, chase Exa, contingency, Total, per-value and the worst-case sum.
// Since 2026-09-26 the model lines use the primary host's price (Together for DeepSeek V4, see
// primaryPrice), so the V4 lines differ from §9's Fireworks-priced figures.
import { costUsd, MODELS, type ModelInfo, type ModelKey, type Price } from "../moe-next/models.js";
import { DEFAULT_PLAN_ID, loadPlanById, loadRegistryById } from "./plan.js";
import { LABEL_MAX_TOKENS, LABELLER_MODEL } from "./labeller.js";

export type Case = "low" | "expected" | "high";
const CASES: Case[] = ["low", "expected", "high"];

const EXA_SEARCH_USD = 0.007; // dry/wire.ts costDollars.total per search; §9 "0.7¢ per attempt" at settle
const EXA_READ_USD = 0.001; // §9 "0.7 a search, 0.1 a read" in the table; ledger *reserves* 0.3c (3x, R7)
const HARD_CAP_USD = 1.5;

/** Component-wise max across a model's hosts -- "the higher host price", used for worst-case. */
function higherHostPrice(model: keyof typeof MODELS): Price {
  // OpenRouter (the last-resort host, added 2026-10-16) is left out: the probe's cap and its pinned worst cases are
  // the Fireworks/Together prices; an OpenRouter call is metered at what OpenRouter charged (llm.ts).
  const prices = Object.entries(MODELS[model].hosts)
    .filter(([host]) => host !== "openrouter")
    .map(([, h]) => h!.price);
  return {
    in: Math.max(...prices.map((p) => p.in)),
    cached: Math.max(...prices.map((p) => p.cached)),
    out: Math.max(...prices.map((p) => p.out)),
  };
}
/** The price on the host a call goes to first (llm.ts chat(): the first key of `hosts`). The
 *  estimate used Fireworks' price until 2026-09-26, when DeepSeek V4 moved to Together first
 *  (Fireworks withdrew it); the worst case keeps the higher host price, as the ledger does. */
const primaryPrice = (model: keyof typeof MODELS): Price =>
  Object.values((MODELS[model] as ModelInfo).hosts)[0]!.price;

// -- Case-indexed rate assumptions, cited to §9's "Arithmetic" column (verified exactly against
//    the brief's printed 19.7/33.3/55.2c for every line except chase-model; see header). --
const SEARCH_RATE: [number, number, number] = [1.2, 1.4, 1.6]; // per target, lap-1
const READ_RATE: [number, number, number] = [1.0, 1.3, 1.6]; // per target/group, lap-1, before +K
const POINTER_CALLS_FACTOR: [number, number, number] = [1.0, 1.15, 1.3]; // x T
const POINTER_IN_TOK: [number, number, number] = [4000, 6000, 8000];
// Reply-room fix (2026-09-24, pointer.ts's header has the full story): DeepSeek V4 Flash/Pro
// think 3,000-7,500 tokens even at effort "low" -- the old 800/1400/2000 output assumption (and
// the 3,000/6,000 maxTokens it was reserved against) left no room for an actual reply on 9 of 31
// calls in the first paid run. Replaced with the measured range (a T1 replay at maxTokens 12,000
// answered in 7,733 tokens, 7,429 of them thinking), used for both the lap-1 AND lap-2a Flash
// pointer call (same runLap1Pointer code path, §7 P8a: "as P5").
const POINTER_OUT_TOK: [number, number, number] = [1500, 4000, 8000];
const REPICK_RATE: [number, number, number] = [0.35, 0.55, 0.75]; // x X (flag rate)
const REPICK_IN_TOK: [number, number, number] = [4000, 5500, 7000];
const REPICK_OUT_TOK: [number, number, number] = [1500, 4000, 8000]; // reply-room fix, as above
const Q_RATE: [number, number, number] = [0.15, 0.225, 0.3]; // lap-1 gap rate
const LAP2A_READS_FACTOR: [number, number, number] = [0.5, 1.0, 1.5]; // x G
const LAP2A_POINTER_FACTOR: [number, number, number] = [0.3, 0.45, 0.6]; // x G
const LAP2A_FILL_RATE: [number, number, number] = [0.2, 0.3, 0.4]; // of G
const CONTINGENCY_RATE: [number, number, number] = [0.1, 0.175, 0.25]; // on the four model lines
const CHASE_BATCH_SIZE = 5; // A.gapsPerChase

// -- The meaning check (labeller.ts, 2026-09-25; GLM-5.3 Flash, the full model for a day on 2026-09-26): one call per (field, candidate)
//    code accepts, at any stage. Calls per field: most fields get one accepted value, a "no" sends
//    the field on to re-pick/2a/chase for another, and a series re-choice is labelled too. Tokens:
//    the system rules, the definition and look-alikes and one passage in; GLM's short "low"
//    reasoning plus a one-sentence JSON reply out. Measured on 2026-09-25 (three section-B runs, GLM-5.3
//    Flash): 0.6-0.8 calls a field, 530-550 in, 60-70 out on average (150 max); out stays widened
//    (80-600) as headroom for --labeller-model runs on a model that reasons longer. --
const LABEL_CALLS_PER_FIELD: [number, number, number] = [0.6, 0.8, 1.3]; // x W
const LABEL_IN_TOK: [number, number, number] = [500, 600, 900];
const LABEL_OUT_TOK: [number, number, number] = [80, 200, 600];
// Worst case: every field labelled 4 times (its lap-1 pick, D32's two further attempts, one series
// re-choice), each at the ledger's own reservation -- 2*I + maxTokens in, 2*maxTokens out (json).
const WORST_LABELS_PER_FIELD = 4;
const WORST_LABEL_PROMPT_TOK = 1500;

/** The meaning check's plan-cost line and its worst case at every cap. */
function labellerCost(
  W: number,
  model: ModelKey = LABELLER_MODEL
): { line: CostLine; worstUsd: number } {
  const price = primaryPrice(model);
  const usd = CASES.map(
    (c, i) => W * LABEL_CALLS_PER_FIELD[i] * costUsd(price, LABEL_IN_TOK[i], 0, LABEL_OUT_TOK[i])
  ) as [number, number, number];
  const perCallWorst = costUsd(
    higherHostPrice(model),
    2 * WORST_LABEL_PROMPT_TOK + LABEL_MAX_TOKENS,
    0,
    2 * LABEL_MAX_TOKENS
  );
  return {
    line: { label: `Meaning check (${MODELS[model].label})`, usd },
    worstUsd: W * WORST_LABELS_PER_FIELD * perCallWorst,
  };
}

// -- chase()/chaseWorst(), ported line-for-line from Appendix A (design doc lines 1775-1826).
//    Units there: tokens in THOUSANDS (k), money in CENTS, t in {0, 0.5, 1} for low/expected/
//    high. A price tuple is [in, cached, out] $/M tokens -- built from models.ts below, not
//    hard-coded, so it still tracks moe-next/models.ts if that ever changes.
type PriceK = [number, number, number]; // [in, cached, out], $ per million tokens
const T_FOR_CASE: [number, number, number] = [0, 0.5, 1]; // Appendix A's low/design/high
const SEARCH_CENTS = 0.7; // Appendix A's SEARCH (line 1778)
const READ_CENTS = 0.1; // Appendix A's READ

/** Appendix A line 1779: linear interpolation of a [low, high] pair at t. */
const at = (t: number, pair: [number, number]): number => pair[0] + t * (pair[1] - pair[0]);
/** Appendix A line 1780: (in,cached,out) counts are in thousands of tokens; result is cents. */
const centsK = (p: PriceK, inK: number, outK: number, cachedK = 0): number =>
  (p[0] * (inK - cachedK) + p[1] * cachedK + p[2] * outK) / 10;

/** Appendix A A.chase (line 1794-1795) -- the section-A-relevant fields only (fallbackPtr is the
 *  out-of-scope "chase fallback pointer" line, §9 "Lines removed from probeA"). `out`'s own
 *  low/high pair (interpolated by `at(t, ...)` at t=0/1, same as everything else in this object)
 *  no longer covers a chase round's real output tokens -- reply-room fix (2026-09-24,
 *  pointer.ts's header): DeepSeek V4 Pro thinks 3,000-7,500 tokens even at effort "low", and the
 *  measured low/expected/high (1,000 / 2,000 / 6,000) is not linear in t (expected is closer to
 *  low than to high), so CHASE_OUT_K below replaces `at(t, c.out)` with a direct per-case lookup
 *  instead -- everything else in chase()/chaseWorst() is untouched. */
const CHASE = {
  S0: 6, // first user message, k tokens (P8b: "<= 6k tokens")
  sPerGap: [0.6, 1.0] as [number, number],
  rPerS: [1.0, 1.5] as [number, number],
  pPerGap: [1.2, 2.0] as [number, number],
  searchTok: [1.1, 1.3] as [number, number],
  readTok: [1.2, 1.8] as [number, number],
  pointTok: 0.05,
  hit: [0.9, 0.75] as [number, number], // affinity cache-hit share of the prior round's context
};

/** One gap-chase batch of g gaps on `model` (Appendix A line 1805-1814, verbatim except `oK`,
 *  the reply-room fix above, replacing the ported `at(t, c.out)`). Rounds follow the tool calls:
 *  search -> read -> point needs >= 3 (P8b's round cap is the upper bound, 4). */
function chase(
  g: number,
  t: number,
  oK: number,
  price: PriceK
): { modelCents: number; exaCents: number } {
  const c = CHASE;
  const O = oK;
  const s = Math.min(g * at(t, c.sPerGap), g + 1); // P8b: searches <= gaps + 1
  const r = Math.min(s * at(t, c.rPerS), 2 * g); // P8b: reads <= 2 x gaps
  const p = g * at(t, c.pPerGap);
  const tools = s + r + p;
  const R = Math.min(4, Math.max(3, Math.ceil(tools / 6))); // P8b: <= 6 tool calls a round, <= 4 rounds
  const D = (s * at(t, c.searchTok) + r * at(t, c.readTok) + p * c.pointTok) / R + O;
  const h = at(t, c.hit);
  let inT = 0,
    cT = 0,
    prev = 0;
  for (let k = 1; k <= R; k++) {
    const inp = c.S0 + (k - 1) * D;
    cT += k === 1 ? 0 : h * (prev + O);
    inT += inp;
    prev = inp;
  }
  return { modelCents: centsK(price, inT, R * O, cT), exaCents: s * SEARCH_CENTS + r * READ_CENTS };
}

/** Worst case the ledger can be asked to reserve for one chase batch: every round at its caps,
 *  nothing cached (Appendix A line 1816-1826, verbatim; `price` replaces the source's hard-coded
 *  FW -- identical result, since cachedK is always 0 here and FW/MAXP agree on v4pro's in/out
 *  price, only its cached price differs). */
function chaseWorst(
  g: number,
  rounds: number,
  perRoundOut: number,
  price: PriceK
): { modelCents: number; exaCents: number } {
  let s = g + 1,
    r = 2 * g,
    p = 2 * g,
    inT = 0,
    ctx = CHASE.S0;
  for (let k = 1; k <= rounds; k++) {
    inT += ctx;
    let slots = 6,
      add = perRoundOut;
    const rr = Math.min(r, slots);
    r -= rr;
    slots -= rr;
    add += rr * 2.1;
    const ss = Math.min(s, slots);
    s -= ss;
    slots -= ss;
    add += ss * 1.3;
    const pp = Math.min(p, slots);
    p -= pp;
    add += pp * 0.05;
    ctx += add;
  }
  return {
    modelCents: centsK(price, inT, rounds * perRoundOut),
    exaCents: (g + 1) * SEARCH_CENTS + 2 * g * READ_CENTS,
  };
}

export type CostLine = { label: string; usd: [number, number, number] };
export type PlanCostResult = {
  lines: CostLine[];
  totalUsd: [number, number, number];
  perValueUsd: [number, number, number];
  gapsAfter2aCount: [number, number, number];
  worstUsd: number;
  worstBreakdown: {
    lap1: number;
    lap2a: number;
    chasePerBatch: number;
    batches: number;
    chaseTotal: number;
    // Exposed (rather than left as computePlanCost()'s own local consts) so
    // computeReplayPlanCost() can build a chase-free worst case from the same numbers instead of
    // re-deriving them.
    lap1Pointer: number;
    repick: number;
    lap2aPointer: number;
    /** The meaning check's worst case (0 with the labeller off). */
    label: number;
  };
  capUsd: number;
};

/** `--labeller off` drops the meaning check's line and worst case; the chase's lines and worst case
 *  count only with `--chase on` (off by default, CEO 2026-09-25); `capUsd` is the run's own cap. */
export type PlanCostOpts = {
  labeller?: boolean;
  chase?: boolean;
  capUsd?: number;
  labellerModel?: ModelKey;
};

export function computePlanCost(
  planId: string = DEFAULT_PLAN_ID,
  opts: PlanCostOpts = {}
): PlanCostResult {
  const plan = loadPlanById(planId);
  const registry = loadRegistryById(planId);
  void registry; // knownUrls read for a future K override; the printed test keeps §9's own K range (CTPO ruling §15.2)

  const T = plan.targets.length;
  const Q = T; // one search group per target
  const X = plan.exhibits.length;
  const W = plan.fields.length;
  const K: [number, number, number] = [0, 2.5, 5]; // §9 Plan counts; kept as written per CTPO ruling §15.2

  const flashPrice = primaryPrice("deepseek-v4-flash");
  const proPrice = primaryPrice("deepseek-v4-pro");

  const searches = CASES.map((c, i) => T * SEARCH_RATE[i]) as [number, number, number];
  const lap1SearchUsd = searches.map((n) => n * EXA_SEARCH_USD) as [number, number, number];

  const reads = CASES.map((c, i) => Q * READ_RATE[i] + K[i]) as [number, number, number];
  const lap1ReadUsd = reads.map((n) => n * EXA_READ_USD) as [number, number, number];

  const pointerCallPrice = CASES.map((c, i) =>
    costUsd(flashPrice, POINTER_IN_TOK[i], 0, POINTER_OUT_TOK[i])
  ) as [number, number, number];
  const pointerCalls = CASES.map((c, i) => T * POINTER_CALLS_FACTOR[i]) as [number, number, number];
  const pointerUsd = CASES.map((c, i) => pointerCalls[i] * pointerCallPrice[i]) as [
    number,
    number,
    number,
  ];

  const repickCallPrice = CASES.map((c, i) =>
    costUsd(proPrice, REPICK_IN_TOK[i], 0, REPICK_OUT_TOK[i])
  ) as [number, number, number];
  const repickCalls = CASES.map((c, i) => X * REPICK_RATE[i]) as [number, number, number];
  const repickUsd = CASES.map((c, i) => repickCalls[i] * repickCallPrice[i]) as [
    number,
    number,
    number,
  ];

  const G = CASES.map((c, i) => W * Q_RATE[i]) as [number, number, number]; // lap-1 gaps

  const lap2aReadsUsd = CASES.map((c, i) => G[i] * LAP2A_READS_FACTOR[i] * EXA_READ_USD) as [
    number,
    number,
    number,
  ];
  const lap2aPointerUsd = CASES.map(
    (c, i) => G[i] * LAP2A_POINTER_FACTOR[i] * pointerCallPrice[i]
  ) as [number, number, number];

  const gapsAfter2a = CASES.map((c, i) => G[i] * (1 - LAP2A_FILL_RATE[i])) as [
    number,
    number,
    number,
  ];

  // Reply-room fix (2026-09-24): measured low/expected/high chase-round output tokens, k-tokens
  // -- replaces the ported at(t, c.out) interpolation (CHASE's own comment above has the story).
  const CHASE_OUT_K: [number, number, number] = [1.0, 2.0, 6.0];

  // Appendix A run() line 1867-1871: nc batches, each of g = G2/nc gaps (which equals exactly
  // CHASE_BATCH_SIZE whenever G2 >= it, and G2 itself for a single partial batch otherwise).
  const proPriceK: PriceK = [proPrice.in, proPrice.cached, proPrice.out]; // the primary host's (Appendix A used Fireworks', FW.v4pro)
  const chaseByCase = CASES.map((c, i) => {
    const G2 = gapsAfter2a[i];
    const nc = Math.max(1, G2 / CHASE_BATCH_SIZE);
    const gPerBatch = G2 / nc;
    const { modelCents, exaCents } = chase(gPerBatch, T_FOR_CASE[i], CHASE_OUT_K[i], proPriceK);
    return { nc, modelUsd: (nc * modelCents) / 100, exaUsd: (nc * exaCents) / 100 };
  });
  const chaseModelUsd = chaseByCase.map((r) => r.modelUsd) as [number, number, number];
  const chaseExaUsd = chaseByCase.map((r) => r.exaUsd) as [number, number, number];

  const modelLines = CASES.map(
    (c, i) =>
      pointerUsd[i] +
      repickUsd[i] +
      lap2aPointerUsd[i] +
      (opts.chase === true ? chaseModelUsd[i] : 0)
  ) as [number, number, number];
  const contingencyUsd = CASES.map((c, i) => modelLines[i] * CONTINGENCY_RATE[i]) as [
    number,
    number,
    number,
  ];

  const lines: CostLine[] = [
    { label: "Lap-1 searches", usd: lap1SearchUsd },
    { label: "Lap-1 reads", usd: lap1ReadUsd },
    { label: "Pointer (V4 Flash)", usd: pointerUsd },
    { label: "Re-pick (V4 Pro)", usd: repickUsd },
    { label: "Lap 2a reads", usd: lap2aReadsUsd },
    { label: "Lap 2a pointer", usd: lap2aPointerUsd },
    ...(opts.chase === true
      ? [
          { label: "Chase, model (V4 Pro)", usd: chaseModelUsd },
          { label: "Chase, Exa", usd: chaseExaUsd },
        ]
      : []),
    { label: "Contingency on model lines", usd: contingencyUsd },
  ];
  const labeller = opts.labeller === false ? null : labellerCost(W, opts.labellerModel);
  if (labeller) lines.push(labeller.line);

  const totalUsd = CASES.map((c, i) => lines.reduce((sum, l) => sum + l.usd[i], 0)) as [
    number,
    number,
    number,
  ];
  const perValueUsd = totalUsd.map((v) => v / W) as [number, number, number];

  // -- Worst-at-caps (§9 "Worst case at every cap"): every value a gap at every stage, every
  //    call at its token cap, the higher of the two hosts' prices, nothing cached. --
  // Reply-room fix (2026-09-24): every chatJSON call's maxTokens is now 12,000 (pointer.ts's
  // header has the full story); the worst case still assumes the SAME worst-case prompt size as
  // before (I = ceil(chars/3) input tokens -- 8,000 for a pointer call, 7,000 for re-pick,
  // unchanged), only the token cap the ledger reserves against changed. inTok/outTok below are
  // ledger.ts's own reserveModelUsd() formula for a json:true call, `2*I + maxTokens` in and
  // `2*maxTokens` out (one retry, doubled) -- reproduced here rather than imported, same as the
  // rest of this file's deliberate independence from ledger.ts (this file's header).
  const MAX_TOKENS_WITH_THINKING = 12_000; // matches pointer.ts's POINTER_MAX_TOKENS and REPICK_MAX_TOKENS (both 12,000)
  const WORST_POINTER_PROMPT_TOK = 8000; // I, unchanged: 19,000 = 2*8,000 + 3,000 (the old cap)
  const WORST_REPICK_PROMPT_TOK = 7000; // I, unchanged: 20,000 = 2*7,000 + 6,000 (the old cap)
  const flashWorst = higherHostPrice("deepseek-v4-flash");
  const proWorst = higherHostPrice("deepseek-v4-pro");
  const worstPointerInTok = 2 * WORST_POINTER_PROMPT_TOK + MAX_TOKENS_WITH_THINKING;
  const worstPointerOutTok = 2 * MAX_TOKENS_WITH_THINKING; // one JSON retry: 2x maxTokens out
  const worstRepickInTok = 2 * WORST_REPICK_PROMPT_TOK + MAX_TOKENS_WITH_THINKING;
  const worstRepickOutTok = 2 * MAX_TOKENS_WITH_THINKING;
  const worstLap1Search = 2 * T * EXA_SEARCH_USD; // template A + B on every target
  const worstLap1Read = (2 * Q + 5) * EXA_READ_USD; // 2 reads/group + the max known-URL count
  const worstLap1Pointer = T * costUsd(flashWorst, worstPointerInTok, 0, worstPointerOutTok);
  const worstRepick = X * costUsd(proWorst, worstRepickInTok, 0, worstRepickOutTok);
  const worstLap1 = worstLap1Search + worstLap1Read + worstLap1Pointer + worstRepick;

  const worstLap2aReads = 90 * EXA_READ_USD; // every gap, LAP2A_READS_FACTOR high-case reads at cap
  const worstLap2aPointer = T * costUsd(flashWorst, worstPointerInTok, 0, worstPointerOutTok); // one pointer call per target
  const worstLap2a = worstLap2aReads + worstLap2aPointer;

  // Appendix A line 1957: chaseWorst(5, 4) -- a full batch (5 gaps), 4 rounds, each at its caps.
  // perRoundOut = 12 (k tokens = 12,000), matching chase.ts's CHASE_ROUND_MAX_TOKENS (reply-room
  // fix, was 3 / 3,000).
  const proWorstK: PriceK = [proWorst.in, proWorst.cached, proWorst.out];
  const worstBatches = Math.ceil(W / CHASE_BATCH_SIZE); // every value reaches the chase, 9 batches of <=5
  const wChase = chaseWorst(CHASE_BATCH_SIZE, 4, 12, proWorstK);
  const worstChasePerBatch = (wChase.modelCents + wChase.exaCents) / 100;
  const worstChaseTotal = worstBatches * worstChasePerBatch;

  const worstLabel = labeller?.worstUsd ?? 0;
  const worstUsd =
    worstLap1 + worstLap2a + (opts.chase === true ? worstChaseTotal : 0) + worstLabel;

  return {
    lines,
    totalUsd,
    perValueUsd,
    gapsAfter2aCount: gapsAfter2a,
    worstUsd,
    worstBreakdown: {
      lap1: worstLap1,
      lap2a: worstLap2a,
      chasePerBatch: worstChasePerBatch,
      batches: worstBatches,
      chaseTotal: worstChaseTotal,
      lap1Pointer: worstLap1Pointer,
      repick: worstRepick,
      lap2aPointer: worstLap2aPointer,
      label: worstLabel,
    },
    capUsd: opts.capUsd ?? HARD_CAP_USD,
  };
}

/** Plan-cost for `run --replay` (2026-09-24 reply-room fix, batch 3): replay only re-runs the
 *  lap-1 pointer, re-pick and lap-2a pointer stages against a saved run's own pages -- the chase
 *  never runs (its searches are model-written, so a saved run never has them), and every Exa call
 *  is served free from the saved run (replay/wire.ts), never actually billed. This is the same
 *  computePlanCost() output with the Exa lines zeroed and the chase/contingency lines dropped
 *  rather than a separate estimate, so it can never drift from the real one. */
export type ReplayPlanCostResult = {
  lines: CostLine[];
  totalUsd: [number, number, number];
  perValueUsd: [number, number, number];
  worstUsd: number;
  capUsd: number;
};

export function computeReplayPlanCost(
  planId: string = DEFAULT_PLAN_ID,
  opts: PlanCostOpts = {}
): ReplayPlanCostResult {
  const full = computePlanCost(planId, opts);
  const byLabel = new Map(full.lines.map((l) => [l.label, l.usd]));
  const zero: [number, number, number] = [0, 0, 0];
  const lines: CostLine[] = [
    { label: "Lap-1 searches (replayed, free)", usd: zero },
    { label: "Lap-1 reads (replayed, free)", usd: zero },
    { label: "Pointer (V4 Flash)", usd: byLabel.get("Pointer (V4 Flash)")! },
    { label: "Re-pick (V4 Pro)", usd: byLabel.get("Re-pick (V4 Pro)")! },
    { label: "Lap 2a reads (replayed, free)", usd: zero },
    { label: "Lap 2a pointer", usd: byLabel.get("Lap 2a pointer")! },
  ];
  // The meaning check runs on replay's lap-1, re-pick and 2a values: the full run's line, which
  // also counts chase fills -- a slight overestimate, never an under.
  const labelLine = full.lines.find((l) => l.label.startsWith("Meaning check"));
  if (labelLine) lines.push(labelLine);
  const totalUsd = [0, 1, 2].map((i) => lines.reduce((sum, l) => sum + l.usd[i], 0)) as [
    number,
    number,
    number,
  ];
  const plan = loadPlanById(planId);
  const W = plan.fields.length;
  const perValueUsd = totalUsd.map((v) => v / W) as [number, number, number];
  const worstUsd =
    full.worstBreakdown.lap1Pointer +
    full.worstBreakdown.repick +
    full.worstBreakdown.lap2aPointer +
    full.worstBreakdown.label;
  return { lines, totalUsd, perValueUsd, worstUsd, capUsd: full.capUsd };
}

const cents2 = (usd: number) => `${(usd * 100).toFixed(2)}¢`;
const cents1 = (usd: number) => `${(usd * 100).toFixed(1)}¢`;

/** "section-a" -> "section A" for the printed header; any other id prints as is. */
function planLabel(planId: string): string {
  return planId.replace(/^section-([a-z0-9]+)$/, (_, s: string) => `section ${s.toUpperCase()}`);
}

export function printPlanCost(
  planId: string = DEFAULT_PLAN_ID,
  opts: PlanCostOpts = {}
): PlanCostResult {
  const r = computePlanCost(planId, opts);
  const W = loadPlanById(planId).fields.length;
  console.log(`probe0 plan-cost (${planLabel(planId)}, ${W} values) -- low / expected / high:`);
  for (const line of r.lines) {
    console.log(`  ${line.label.padEnd(30)} ${line.usd.map(cents2).join(" / ")}`);
  }
  console.log(`  ${"Total".padEnd(30)} ${r.totalUsd.map(cents1).join(" / ")}`);
  console.log(`  ${"Per researched value".padEnd(30)} ${r.perValueUsd.map(cents2).join(" / ")}`);
  console.log(`  Worst case at every cap: ${cents1(r.worstUsd)}`);
  console.log(`  Hard cap: $${r.capUsd.toFixed(2)}`);
  return r;
}

/** Printed before a `run --replay` run in place of printPlanCost() (§ replay, cli.ts): only the
 *  stages replay actually runs (lap-1 pointer, re-pick, lap-2a pointer), Exa at 0. */
export function printReplayPlanCost(
  planId: string = DEFAULT_PLAN_ID,
  opts: PlanCostOpts = {}
): ReplayPlanCostResult {
  const r = computeReplayPlanCost(planId, opts);
  const stages =
    opts.labeller === false
      ? "lap-1 pointer, re-pick, lap-2a pointer only"
      : "lap-1 pointer, re-pick, lap-2a pointer and their meaning checks only";
  console.log(
    `probe0 plan-cost -- replay (${stages}; chase not run; Exa replayed at $0) -- low / expected / high:`
  );
  for (const line of r.lines) {
    console.log(`  ${line.label.padEnd(32)} ${line.usd.map(cents2).join(" / ")}`);
  }
  console.log(`  ${"Total".padEnd(32)} ${r.totalUsd.map(cents1).join(" / ")}`);
  console.log(`  ${"Per researched value".padEnd(32)} ${r.perValueUsd.map(cents2).join(" / ")}`);
  console.log(`  Worst case at every cap: ${cents1(r.worstUsd)}`);
  console.log(`  Hard cap: $${r.capUsd.toFixed(2)}`);
  return r;
}
