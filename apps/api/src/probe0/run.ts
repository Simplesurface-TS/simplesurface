// P1-P9 the whole pipeline (PROBE-0-BRIEF-2026-09-24.md §7, §12 step 9).
//
// Wires every already-built piece (plan.ts, exa.ts, pages.ts, cut.ts, bind.ts, check.ts,
// rank.ts, pointer.ts, lap2a.ts, chase.ts) in the fixed order the ledger rules require (§9):
// lap 1, then re-pick, then 2a, then the chase. Works identically in --dry and --live: the
// caller (cli.ts) decides whether installDryWire() ran first; this file only ever calls the
// same exa.ts/moe-next/llm.ts functions everything else does.
//
// Simplifications flagged to the CTPO (§13.8): sticky rejection (D32, check.ts's exported but
// unwired stickyBlocked()) is not enforced across stages here -- wiring it through chase.ts's
// own internal accept/reject decision would mean changing that already-committed module's
// signature, out of this step's scope. A field's near-misses and attempts are still tracked and
// capped at 2 per D32's other half, so the ledger/attempt-budget rules hold either way.
import { describeDoubts } from "./plain.js";
import type { ModelKey } from "../moe-next/models.js";
import { join } from "node:path";
import type {
  FieldResult,
  PlanField,
  Target,
  Source,
  Passage,
  Dim,
  DimState,
  CallLogEntry,
} from "./types.js";
import { DEFAULT_PLAN_ID, loadPlanById, loadRegistryById, type Registry } from "./plan.js";
import { Ledger, RESERVE_EXA_SEARCH_USD, RESERVE_EXA_READ_USD_PER_URL } from "./ledger.js";
import { CallLog } from "./calllog.js";
import { ReplyLog } from "./replylog.js";
import { PageStore } from "./pages.js";
import { exaSearch, exaReadBatch, type SearchResult } from "./exa.js";
import { findTokens } from "./bind.js";
import { inputsOfPage } from "./inputs.js";
import { checkCandidate, conceptWordsFor, type CheckOutput } from "./check.js";
import { rankPassages, acceptedCandidates, type RankInput, type RankedPassage } from "./rank.js";
import { chooseSeriesValues, seriesOf, type AcceptedRef } from "./series.js";
import { groupForHost, type SourceGroup } from "./sources.js";
import {
  runLap1Pointer,
  runRepick,
  type PointerReasoning,
  type PointerCallResult,
  type RejectedMark,
} from "./pointer.js";
import { LAP1_CONCURRENCY, limiter } from "./pool.js";
import { runLap2a } from "./lap2a.js";
import { runChaseBatch, type ChaseGap } from "./chase.js";
import { loadSavedLap1Decisions, type SavedLap1Decisions } from "./replay/decisions.js";
import {
  EventLog,
  writeResults,
  writeFunnel,
  writeLedger,
  writePagesIndex,
  startChaseLog,
  appendChaseLog,
  type Funnel,
} from "./outputs.js";
import { tierForHost } from "./pages.js";
import type { CallResult } from "../moe-next/llm.js";
import { Labeller, withLabel, type Label, type LabelItem, type LabelStage } from "./labeller.js";
import type { RunSink } from "./sink.js";

export type RunOptions = {
  mode: "dry" | "live";
  capUsd: number;
  runDir: string;
  signal?: AbortSignal;
  /** Set only by `run --replay <savedRunDir>`: Exa search/read calls are served free from that
   *  saved run (replay/wire.ts) -- their calls.jsonl lines say so (usdSource: "replay") -- and the
   *  chase stage does not run at all (its searches are model-written, never in a saved run). */
  replayOf?: string;
  /** The plan to run, by id (data/<id>.plan.json + registry); section-a when not given. */
  planId?: string;
  /** The meaning check (labeller.ts) on every value code accepts; on unless `false` (`--labeller off`). */
  labeller?: boolean;
  /** DeepSeek reasoning on the pointer and re-pick calls (pointer.ts reasoningOff); off when not given. */
  pointerReasoning?: PointerReasoning;
  /** The chase runs only when true (`--chase on`). CEO 2026-09-25: off by default -- it filled 0 of 17
   *  gaps in two fresh section-B runs for 64% of the cost; a gap goes to a suggested method instead. */
  chase?: boolean;
  /** The meaning check's model (`--labeller-model`); LABELLER_MODEL when not given. */
  labellerModel?: ModelKey;
  /** A caller outside the CLI watching this run live (sink.ts, §2.5 "The seam"): sees every
   *  event and call as they happen, and can ask the run to stop at the next step check. With
   *  none given, behaviour and output files are exactly as before this option existed. */
  sink?: RunSink;
};
/** `error` names what threw when a stage failed (stoppedReason "error"), so a job can record it. */
export type RunOutcome = { stoppedReason: string | null; fields: FieldResult[]; error?: string };

type NearMiss = { candidateId: string; reason: string };
export type FieldState = {
  field: PlanField;
  final: FieldResult["final"];
  filledAt: FieldResult["filledAt"];
  attemptsUsed: number; // D32: repick/2a/chase share a budget of 2, a null pick costs nothing
  rejectedAtLap1: boolean;
  lastReason: string;
  nearMisses: NearMiss[];
  /** True once this field was ever put in front of a pointer call (lap1/repick/2a/chase),
   *  whatever the pick was -- including a null pick, which leaves no near-miss. Distinguishes a
   *  real "researched, no candidate was ever offered" gap from "never reached" (§7 stops, a
   *  ledger refusal before this target's own turn). Without this, a field the model always
   *  answers null for (a genuine, and worth-flagging, search miss) is wrongly left
   *  "not_researched" -- excluded from q, M1 and every other researched-fields metric. */
  wasAttempted: boolean;
  value?: number;
  unit?: string;
  currency?: string;
  sourceValueText?: string;
  sourceUnit?: string;
  conversion?: string;
  passageId?: string;
  url?: string;
  ledgerRefused?: string;
  dims?: Record<Dim, DimState>;
  /** The candidate the stored value is (a pick, or the group/series rules' choice). */
  candidateId?: string;
  sourceGroup?: SourceGroup;
  needsMethod?: true;
  /** Every candidate check.ts accepted for this field in the passages a call showed it (noteShown):
   *  what the group and series rules may choose among once the field holds a value (series.ts). */
  accepted: AcceptedRef[];
  /** The meaning check's label on the stored value (labeller.ts), when it ran. */
  label?: Label;
  /** The passage and source behind the stored value (storeValue), for the sink seam's own
   *  value_settled evidence (§2.5 item 3, valueSettledDetail). Never written to results.json --
   *  fieldResultOf() does not read these two. */
  evidencePassage?: Passage;
  evidenceSource?: Source;
};

export function newFieldState(field: PlanField): FieldState {
  return {
    field,
    final: "not_researched",
    filledAt: null,
    attemptsUsed: 0,
    rejectedAtLap1: false,
    lastReason: "",
    nearMisses: [],
    wasAttempted: false,
    accepted: [],
  };
}

function pushNearMiss(fs: FieldState, m: NearMiss): void {
  fs.nearMisses.push(m);
  if (fs.nearMisses.length > 3) fs.nearMisses.shift();
}

let callSeq = 0;
/** F5e (2026-09-25): `startedAt` is the caller's own timestamp from just before it invoked the
 *  call (`await runLap1Pointer(...)` etc.) -- never computed here, which used to stamp the time
 *  the call had already FINISHED (this function only runs after `await` resolves). The gap was
 *  the call's own duration: T1:lap1 (2026-09-25T04-26-14-632Z-live) ran 44.9s, but calls.jsonl
 *  said startedAt = the moment it ended. */
function logModelCall(
  callLog: CallLog,
  replyLog: ReplyLog,
  mode: "dry" | "live",
  stage: string,
  callId: string,
  calls: CallResult[],
  reservedUsd: number,
  startedAt: string,
  fieldIds?: string[]
): void {
  if (calls.length === 0) return; // ledger refused -- nothing was sent, nothing to log (§13.1)
  const last = calls[calls.length - 1]!;
  callSeq += 1;
  callLog.append({
    callId,
    seq: callSeq,
    mode,
    stage,
    kind: "model",
    host: last.host,
    model: last.model,
    startedAt,
    ms: calls.reduce((s, c) => s + c.ms, 0),
    inTok: calls.reduce((s, c) => s + c.inTok, 0),
    cachedTok: calls.reduce((s, c) => s + c.cachedTok, 0),
    outTok: calls.reduce((s, c) => s + c.outTok, 0),
    thinkTok: calls.reduce((s, c) => s + c.thinkTok, 0),
    usd: calls.reduce((s, c) => s + c.usd, 0),
    usdSource: "tokens_x_models.ts",
    finish: last.finish,
    attempts: calls.length,
    reservedUsd,
    ...(fieldIds ? { fieldIds } : {}),
  });
  // Reply-room fix, batch 2 (types.ts's ReplyLogEntry has the full rationale): one line per raw
  // attempt (success AND the JSONReplyError path -- `calls` here is exactly `e.calls` in that
  // case, per pointer.ts/chase.ts's own catch blocks), all sharing this call's calls.jsonl seq.
  for (const c of calls) {
    const reasoning = c.message.reasoning_content ?? "";
    replyLog.append({
      callId,
      seq: callSeq,
      stage,
      model: c.model,
      host: c.host,
      finish: c.finish,
      content: c.message.content ?? "",
      reasoningChars: reasoning.length,
      reasoning,
      ...(c.message.tool_calls?.length ? { toolCalls: c.message.tool_calls } : {}),
    });
  }
}

/** F5f (2026-09-25): the chase's own model calls, one calls.jsonl line PER ROUND -- unlike
 *  logModelCall's lap1/repick/2a callers, where every element of `calls` is a retry of the SAME
 *  logical call (summed into one line, attempts > 1 meaning a JSON repair retry), each element
 *  here is a DIFFERENT round of the same batch's conversation, with its own real start time
 *  (chase.ts's own `callStartedAts`, captured just before that round's chat() call). The
 *  2026-09-25 live run's market.energy:chase:2 line (one line summing all 4 rounds, ms 162s) is
 *  exactly what this avoids. */
function logChaseRoundCalls(
  callLog: CallLog,
  replyLog: ReplyLog,
  mode: "dry" | "live",
  batchId: string,
  calls: CallResult[],
  startedAts: string[],
  fieldIds: string[]
): void {
  calls.forEach((c, i) => {
    const callId = `${batchId}:r${i + 1}`;
    callSeq += 1;
    callLog.append({
      callId,
      seq: callSeq,
      mode,
      stage: "chase",
      kind: "model",
      host: c.host,
      model: c.model,
      startedAt: startedAts[i] ?? new Date().toISOString(),
      ms: c.ms,
      inTok: c.inTok,
      cachedTok: c.cachedTok,
      outTok: c.outTok,
      thinkTok: c.thinkTok,
      usd: c.usd,
      usdSource: "tokens_x_models.ts",
      finish: c.finish,
      attempts: 1,
      reservedUsd: 0,
      fieldIds,
    });
    const reasoning = c.message.reasoning_content ?? "";
    replyLog.append({
      callId,
      seq: callSeq,
      stage: "chase",
      model: c.model,
      host: c.host,
      finish: c.finish,
      content: c.message.content ?? "",
      reasoningChars: reasoning.length,
      reasoning,
      ...(c.message.tool_calls?.length ? { toolCalls: c.message.tool_calls } : {}),
    });
  });
}

/** Every passage currently in the page store with its bound candidates -- pages.ts only keeps raw
 *  text, so each page is cut and bound once and memoised (inputs.ts); lap2a.ts's rankableInputs
 *  reads the same memo. */
function allPassages(pageStore: PageStore, registry: Registry): RankInput[] {
  const inputs: RankInput[] = [];
  for (const source of pageStore.all) {
    const text = pageStore.text(source.url);
    if (text === undefined) continue;
    inputs.push(...inputsOfPage(source, text, registry));
  }
  return inputs;
}

/** Resolves a pick's candidateId back to its passage/source/candidate within a ranked (or
 *  unranked) set -- only .passage/.source/.candidates are read, so a plain RankInput[] (every
 *  passage currently in the page store, untruncated) works exactly like a top-N RankedPassage[]
 *  does for lap1/repick/2a. The chase's own refill (below) deliberately passes the untruncated
 *  form: rankPassages()'s top-N cutoff could otherwise miss a page the chase itself just read. */
function locate(
  ranked: RankInput[],
  candidateId: string
): {
  passage: RankedPassage["passage"];
  source: Source;
  candidate: RankedPassage["candidates"][number];
} | null {
  for (const { passage, source, candidates } of ranked) {
    const c = candidates.find((x) => x.id === candidateId);
    if (c) return { passage, source, candidate: c };
  }
  return null;
}

/** Runs check.ts on one pick and folds the outcome into the field's running state. Returns true
 *  when this pick reached a terminal state (confirmed or amber) so the caller can stop chasing
 *  it further. */
// Exported for tests: every stage (lap1, re-pick, lap2a, the chase refill) stores a value through here.
export function applyPick(
  fs: FieldState,
  candidateId: string | null,
  ranked: RankInput[],
  registry: Registry,
  stage: "lap1" | "repick" | "lap2a" | "chase",
  /** The meaning check's label on this pick (labelPick), when it ran: "no" rejects, "unclear" ambers. */
  label?: Label
): boolean {
  if (stage === "lap1") fs.rejectedAtLap1 = false; // reset; set true below only on an actual rejection
  if (candidateId === null) return false; // a null pick is not an attempt (D32) and not a gap resolution
  const located = locate(ranked, candidateId);
  if (!located) return false; // §7 P5: an id not shown this call -- pointer.ts already made this null+invalid
  if (stage !== "lap1") fs.attemptsUsed += 1; // the lap-1 pick itself is never an attempt (D32)
  const result = withLabel(checkLocated(fs.field, located, registry), label);
  if (result.outcome === "confirmed" || result.outcome === "amber") {
    fs.filledAt = stage;
    storeValue(fs, located, result, registry, label);
    return true;
  }
  const reason = result.reasons[0] ?? result.outcome;
  fs.lastReason = reason;
  if (stage === "lap1") fs.rejectedAtLap1 = true;
  pushNearMiss(fs, { candidateId, reason });
  return false;
}

type Located = NonNullable<ReturnType<typeof locate>>;

function checkLocated(
  field: PlanField,
  { passage, source, candidate }: Located,
  registry: Registry
): CheckOutput {
  const draft = {
    raw: candidate.raw,
    value: candidate.value,
    start: candidate.start,
    end: candidate.end,
    qualifier: candidate.qualifier,
    ambiguousNumber: candidate.ambiguousNumber,
  };
  return checkCandidate(field, draft, candidate.bind, passage, source, registry, passage.text);
}

/** Stores an accepted candidate as the field's value (every stage's pick, and the group/series
 *  rules' choice). `filledAt` is the caller's: a value the series rule re-chose keeps its stage. */
function storeValue(
  fs: FieldState,
  { passage, source, candidate }: Located,
  result: CheckOutput,
  registry: Registry,
  label?: Label
): void {
  fs.final = result.outcome === "confirmed" ? "confirmed" : "amber";
  fs.value = result.convertedValue ?? candidate.value;
  // F1: the unit/currency the check actually matched, in the source's own terms -- never the
  // field's first unit (the paid replay recorded FocusEconomics' USD/MMBtu values as "EUR/MWh").
  fs.unit = result.valueUnit;
  fs.currency = result.valueCurrency;
  fs.sourceUnit = result.statedUnit;
  fs.conversion = result.conversionText;
  fs.sourceValueText = candidate.raw;
  fs.passageId = passage.id;
  fs.url = source.url;
  fs.candidateId = candidate.id;
  // §2.5 item 3: the accepted passage/source themselves, for value_settled's own evidence detail.
  fs.evidencePassage = passage;
  fs.evidenceSource = source;
  // CEO ruling 2026-09-25: every value carries its source's trust group; a seller's is flagged.
  fs.sourceGroup = groupForHost(source.host, registry);
  if (fs.sourceGroup === "seller") fs.needsMethod = true;
  else delete fs.needsMethod;
  // check.ts's own CheckOutput.dims is Record<Dim, DimCheck> (state + a per-dimension reason,
  // for check.test.ts's own use) -- FieldResult.dims (§6) wants only the state per dimension.
  fs.dims = Object.fromEntries(Object.entries(result.dims).map(([d, c]) => [d, c.state])) as Record<
    Dim,
    DimState
  >;
  if (label) fs.label = label;
  else delete fs.label;
}

/** The meaning check on a pick code accepts (labeller.ts); undefined when code rejects it, the id
 *  was not shown, or the labeller is off. One call per (field, candidate), whatever stage asks. */
export async function labelPick(
  labeller: Labeller | null,
  field: PlanField,
  candidateId: string | null,
  ranked: RankInput[],
  registry: Registry,
  stage: LabelStage
): Promise<Label | undefined> {
  if (!labeller || candidateId === null) return undefined;
  const located = locate(ranked, candidateId);
  if (!located) return undefined;
  const result = checkLocated(field, located, registry);
  if (result.outcome === "rejected") return undefined;
  return labeller.label(
    field,
    { ...located, value: result.convertedValue ?? located.candidate.value, unit: result.valueUnit },
    stage
  );
}

/** Every pick's label, in parallel (a call's picks are for different fields). */
function labelPicks(
  labeller: Labeller | null,
  picks: { fieldId: string; candidateId: string | null }[],
  byId: Map<string, FieldState>,
  ranked: RankInput[],
  registry: Registry,
  stage: LabelStage
): Promise<(Label | undefined)[]> {
  return Promise.all(
    picks.map((p) =>
      labelPick(labeller, byId.get(p.fieldId)!.field, p.candidateId, ranked, registry, stage)
    )
  );
}

/** Records, for each field a call served, every candidate check.ts accepts for it in the passages
 *  that call showed -- the accepted candidates the group and series rules choose among. */
export function noteShown(
  states: readonly FieldState[],
  shown: readonly RankInput[],
  registry: Registry
): void {
  for (const fs of states) {
    for (const { input, candidate } of acceptedCandidates(fs.field, shown, registry)) {
      if (fs.accepted.some((a) => a.candidateId === candidate.id)) continue;
      fs.accepted.push({
        candidateId: candidate.id,
        source: input.source.url,
        group: groupForHost(input.source.host, registry),
      });
    }
  }
}

/** After a lap settles: every series' settled values through series.ts's group and series rules;
 *  a field they move is re-checked and stored like a pick, and the move is logged. */
export async function settleSeries(
  states: readonly FieldState[],
  everyPassage: RankInput[],
  registry: Registry,
  events: EventLog,
  stage: string,
  labeller: Labeller | null = null
): Promise<void> {
  const byId = new Map(states.map((fs) => [fs.field.id, fs]));
  for (const series of seriesOf(states.map((fs) => fs.field))) {
    const members = series.map((f) => {
      const fs = byId.get(f.id)!;
      const held =
        (fs.final === "confirmed" || fs.final === "amber") &&
        fs.candidateId &&
        fs.url &&
        fs.sourceGroup;
      return {
        fieldId: f.id,
        settled: held
          ? { candidateId: fs.candidateId!, source: fs.url!, group: fs.sourceGroup! }
          : null,
        accepted: fs.accepted,
      };
    });
    for (const move of chooseSeriesValues(members)) {
      const fs = byId.get(move.fieldId)!;
      const located = locate(everyPassage, move.to.candidateId);
      if (!located) continue; // cannot happen: `accepted` holds candidates of passages in the store
      // The value the rules chose is a newly accepted value: it goes through the meaning check too.
      const label = await labelPick(
        labeller,
        fs.field,
        move.to.candidateId,
        everyPassage,
        registry,
        "series"
      );
      const result = withLabel(checkLocated(fs.field, located, registry), label);
      if (result.outcome === "rejected") {
        events.log("value_rechoice_refused", {
          fieldId: move.fieldId,
          stage,
          rule: move.rule,
          to: move.to.candidateId,
          reason: result.reasons[0],
        });
        continue; // `accepted` holds code-accepted candidates only, so only the meaning check refuses one
      }
      storeValue(fs, located, result, registry, label);
      events.log("value_rechosen", {
        fieldId: move.fieldId,
        stage,
        rule: move.rule,
        from: move.from.candidateId,
        fromGroup: move.from.group,
        to: move.to.candidateId,
        toGroup: move.to.group,
      });
    }
  }
}

const CHASE_BATCH_SIZE = 5;
function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** §7 P2's template-B rule: "only when search 1 gives fewer than 2 results whose highlight has
 *  a number and a concept cue word". */
export function needsTemplateB(
  results: SearchResult[],
  fields: PlanField[],
  registry: Registry
): boolean {
  const cue = fields.flatMap((f) => conceptWordsFor(f, registry).cue);
  const qualifying = results.filter(
    (r) => /\d/.test(r.highlight) && findTokens(r.highlight, cue).length > 0
  );
  return qualifying.length < 2;
}

/** §7 P3's per-result score, before anything is read: highlight has a number (+1), a concept
 *  cue word (+2), the field's region or period token (+1 each), tier (tier 1 +2, tier 2 +1). */
export function scoreSearchResult(
  result: SearchResult,
  fields: PlanField[],
  registry: Registry
): number {
  let score = 0;
  const highlight = result.highlight;
  if (/\d/.test(highlight)) score += 1;
  const cue = fields.flatMap((f) => conceptWordsFor(f, registry).cue);
  if (findTokens(highlight, cue).length > 0) score += 2;
  for (const f of fields) {
    const regionWords = registry.regions[f.region] ?? [];
    if (findTokens(highlight, regionWords).length > 0) score += 1;
    if (highlight.includes(f.period)) score += 1;
  }
  const host = (() => {
    try {
      return new URL(result.url).host;
    } catch {
      return "";
    }
  })();
  const tier = tierForHost(host, registry);
  score += tier === 1 ? 2 : tier === 2 ? 1 : 0;
  return score;
}

/** Lap 1's logging for one target, kept in order and written later: targets search and read side by
 *  side, and run.ts writes each one's calls/funnel/events (and adds its pages to the store) in plan
 *  order, so calls.jsonl seqs, events and source ids are the same whatever finishes first. */
type Deferred = (() => void)[];

/** P2 for one target: template A (and B under §5's rule), each search reserved on the ledger before
 *  it is sent. Its logging goes to `later` (see Deferred). */
export async function lap1Search(
  target: Target,
  fields: PlanField[],
  ledger: Ledger,
  registry: Registry,
  callLog: CallLog,
  events: EventLog,
  funnel: Funnel,
  mode: "dry" | "live",
  usdSource: CallLogEntry["usdSource"],
  later: Deferred,
  /** Replay only (replay/decisions.ts): the saved run's own queries and lap-1 reads for this
   *  target -- decided there on Exa highlights a saved run never kept, so replayed, not redecided. */
  pinned?: SavedLap1Decisions
): Promise<{ queries: string[]; allResults: SearchResult[] }> {
  const queries: string[] = [];
  const allResults: SearchResult[] = [];
  for (const [i, query] of (pinned ? pinned.queries : target.queries).entries()) {
    if (!pinned && i === 1 && !needsTemplateB(allResults, fields, registry)) break;
    const callId = `${target.id}:search:${i + 1}`;
    const reservation = ledger.reserve("exa_search", "lap1", callId, RESERVE_EXA_SEARCH_USD);
    if (!reservation.ok) {
      funnel.ledgerRefusalsByKind.exa_search = (funnel.ledgerRefusalsByKind.exa_search ?? 0) + 1;
      continue;
    }
    queries.push(query);
    const searchStartedAt = new Date().toISOString(); // F5e: before the call, not after
    const res = await exaSearch({ query, highlightQuery: target.highlightQuery });
    ledger.settle(reservation.entry.seq, res.costUsd);
    later.push(() => {
      callSeq += 1;
      callLog.append({
        callId,
        seq: callSeq,
        mode,
        stage: "lap1",
        kind: "exa_search",
        host: "api.exa.ai",
        startedAt: searchStartedAt,
        ms: res.ms,
        usd: res.costUsd,
        usdSource,
        attempts: 1,
        query,
        resultCount: res.results.length,
        reservedUsd: RESERVE_EXA_SEARCH_USD,
      });
      funnel.searches.push({
        query,
        target: target.id,
        stage: "lap1",
        results: res.funnel.results,
      });
      events.log("search_done", { target: target.id, query, resultCount: res.results.length });
    });
    for (const r of res.results) if (!allResults.some((x) => x.url === r.url)) allResults.push(r);
  }
  return { queries, allResults };
}

/** P3's choice for one target: known URLs first, score, the top 2 not yet read this run. `taken`
 *  holds every URL an earlier target (in plan order) already chose to read this lap, so no two
 *  targets pay for the same page, even while both reads are in flight. */
export function lap1ChooseReads(
  fields: PlanField[],
  allResults: SearchResult[],
  registry: Registry,
  taken: (url: string) => boolean,
  pinned?: SavedLap1Decisions
): string[] {
  if (pinned) return pinned.reads.filter((u) => !taken(u));
  const knownUrls = registry.knownUrls.filter((u) => !allResults.some((r) => r.url === u));
  const known: SearchResult[] = knownUrls.map((url) => ({
    url,
    title: "",
    highlight: "",
    rank: 0,
  }));
  const unread = [...known, ...allResults].filter((r) => !taken(r.url));
  return unread
    .map((r, i) => ({
      r,
      score: known.includes(r) ? Number.POSITIVE_INFINITY : scoreSearchResult(r, fields, registry),
      i,
    }))
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, 2)
    .map((x) => x.r.url);
}

/** P3's read for one target: the caller has already reserved it on the ledger (in plan order). The
 *  pages go into the store, and the logging out, through `later` (see Deferred). */
export async function lap1Read(
  target: Target,
  wantToRead: string[],
  reservation: { seq: number; reservedUsd: number },
  ledger: Ledger,
  pageStore: PageStore,
  callLog: CallLog,
  events: EventLog,
  funnel: Funnel,
  mode: "dry" | "live",
  usdSource: CallLogEntry["usdSource"],
  later: Deferred
): Promise<void> {
  const readStartedAt = new Date().toISOString(); // F5e: before the call, not after
  const batch = await exaReadBatch(wantToRead);
  ledger.settle(reservation.seq, batch.costUsd);
  later.push(() => {
    callSeq += 1;
    callLog.append({
      callId: `${target.id}:read`,
      seq: callSeq,
      mode,
      stage: "lap1",
      kind: "exa_read",
      host: "api.exa.ai",
      startedAt: readStartedAt,
      ms: batch.ms,
      usd: batch.costUsd,
      usdSource,
      attempts: 1,
      urls: wantToRead,
      resultCount: batch.results.filter((r) => r.ok).length,
      reservedUsd: reservation.reservedUsd,
    });
    for (const r of batch.results) {
      const host = (() => {
        try {
          return new URL(r.url).host;
        } catch {
          return "";
        }
      })();
      if (!r.ok) {
        funnel.reads.push({
          url: r.url,
          sourceId: "",
          readInFull: false,
          format: "html",
          candidates: 0,
          ms: batch.ms,
        });
        events.log("read_failed", { target: target.id, url: r.url, error: r.error });
        continue;
      }
      const source = pageStore.add({
        url: r.url,
        title: r.title ?? "",
        host,
        text: r.text,
        exaPublished: r.publishedDate ?? null,
        via: "lap1",
        readMs: batch.ms,
      });
      funnel.reads.push({
        url: r.url,
        sourceId: source.id,
        readInFull: source.readInFull,
        format: source.format,
        candidates: 0,
        ms: batch.ms,
      });
      events.log("read_done", {
        target: target.id,
        url: r.url,
        sourceId: source.id,
        format: source.format,
      });
    }
  });
}

export function fieldResultOf(fs: FieldState): FieldResult {
  const nearest = fs.nearMisses[fs.nearMisses.length - 1];
  return {
    fieldId: fs.field.id,
    final: fs.final,
    filledAt: fs.filledAt,
    acceptedOnRetry: fs.final === "confirmed" && fs.filledAt !== "lap1",
    attemptsUsed: fs.attemptsUsed,
    ...(fs.value !== undefined ? { value: fs.value } : {}),
    ...(fs.unit !== undefined ? { unit: fs.unit } : {}),
    ...(fs.currency !== undefined ? { currency: fs.currency } : {}),
    ...(fs.sourceValueText !== undefined ? { sourceValueText: fs.sourceValueText } : {}),
    ...(fs.sourceUnit !== undefined ? { sourceUnit: fs.sourceUnit } : {}),
    ...(fs.conversion !== undefined ? { conversion: fs.conversion } : {}),
    ...(fs.passageId !== undefined ? { passageId: fs.passageId } : {}),
    ...(fs.url !== undefined ? { url: fs.url } : {}),
    ...(fs.final !== "confirmed" && fs.final !== "amber" && nearest ? { nearest } : {}),
    ...(fs.ledgerRefused ? { ledgerRefused: fs.ledgerRefused } : {}),
    ...(fs.dims ? { dims: fs.dims } : {}),
    ...(fs.sourceGroup && (fs.final === "confirmed" || fs.final === "amber")
      ? { sourceGroup: fs.sourceGroup }
      : {}),
    ...(fs.needsMethod && (fs.final === "confirmed" || fs.final === "amber")
      ? { needsMethod: fs.needsMethod }
      : {}),
    ...(fs.label && (fs.final === "confirmed" || fs.final === "amber")
      ? { label: { verdict: fs.label.verdict, reason: fs.label.reason } }
      : {}),
  };
}

/** §2.5 item 3 "Values carry their evidence": one place every value_settled call builds its
 *  detail, so a passage/source's shape is never copied at each call site. When `outcome` is
 *  confirmed or amber AND storeValue() has already run for this pick (fs.evidencePassage/
 *  evidenceSource set), the detail also carries the value as stored and the accepted passage and
 *  source -- everything an analyst (or a live-watching sink) needs to judge the value without
 *  re-opening the page. A gap/null/rejected outcome, or a chase refill that never called
 *  storeValue (chase_refill_mismatch's own fallback), logs just fieldId/stage/outcome, as before. */
function logValueSettled(events: EventLog, fs: FieldState, stage: string, outcome: string): void {
  const detail: Record<string, unknown> = { fieldId: fs.field.id, stage, outcome };
  const p = fs.evidencePassage;
  const s = fs.evidenceSource;
  if ((outcome === "confirmed" || outcome === "amber") && p && s) {
    detail.value = fs.value;
    if (fs.unit !== undefined) detail.unit = fs.unit;
    if (fs.currency !== undefined) detail.currency = fs.currency;
    // The number exactly as the page writes it ("11,50,790", "$1,670.3 Mill"), so a viewer can mark it.
    if (fs.sourceValueText !== undefined) detail.sourceValueText = fs.sourceValueText;
    detail.passage = {
      kind: p.kind,
      text: p.text,
      locator: p.locator,
      ...(p.heading !== undefined ? { heading: p.heading } : {}),
      ...(p.caption !== undefined ? { caption: p.caption } : {}),
      ...(p.headers !== undefined ? { headers: p.headers } : {}),
      ...(p.rowLabel !== undefined ? { rowLabel: p.rowLabel } : {}),
    };
    detail.source = { url: s.url, title: s.title, host: s.host, pageDate: s.pageDate };
    // Why a value is flagged, in plain words: what code could not settle from its own passage, and
    // the meaning check's doubt when it answered "unclear" (CEO 2026-09-26: every flag names its doubt).
    const doubts = describeDoubts(fs.dims, fs.field);
    if (fs.label?.verdict === "unclear") doubts.push(`meaning check: ${fs.label.reason}`);
    if (doubts.length) detail.doubts = doubts;
  }
  events.log("value_settled", detail);
}

/** The whole run's own stop conditions (§7 "Stops for the whole run"): the ledger already tracks
 *  wall clock and 3-in-a-row provider errors (ledger.checkStop()); the cap falls out of every
 *  reserve() refusing on its own, nothing extra to check here. A sink (§2.5 "The seam" item 4)
 *  gets the same say: a non-null shouldStop() stops the run at this check, its string the reason,
 *  exactly like the cap and wall-clock stops. */
function checkWholeRunStop(ledger: Ledger, events: EventLog, sink?: RunSink): string | null {
  const stop = ledger.checkStop();
  if (stop.stop) {
    events.log("stopped", { reason: stop.reason, detail: stop.detail });
    return stop.reason;
  }
  const sinkReason = sink?.shouldStop() ?? null;
  if (sinkReason) {
    events.log("stopped", { reason: sinkReason, detail: "sink requested stop" });
    return sinkReason;
  }
  return null;
}

export async function runPipeline(opts: RunOptions): Promise<RunOutcome> {
  const planId = opts.planId ?? DEFAULT_PLAN_ID;
  const plan = loadPlanById(planId);
  const registry = loadRegistryById(planId);
  const ledger = new Ledger({ capUsd: opts.capUsd });
  const sink = opts.sink;
  const callLog = new CallLog(
    join(opts.runDir, "calls.jsonl"),
    sink ? (c) => sink.call(c) : undefined
  );
  const replyLog = new ReplyLog(join(opts.runDir, "replies.jsonl"));
  const pageStore = new PageStore(join(opts.runDir, "pages"), registry);
  const events = new EventLog(
    join(opts.runDir, "events.jsonl"),
    Date.now,
    sink ? (e) => sink.event(e) : undefined
  );
  startChaseLog(opts.runDir);
  callSeq = 0;
  // A replayed Exa call is never actually billed (replay/wire.ts always returns costDollars.total
  // 0) -- usdSource says so rather than the usual "exa_costDollars", so calls.jsonl still
  // explains where a $0 line came from.
  const exaUsdSource: CallLogEntry["usdSource"] = opts.replayOf ? "replay" : "exa_costDollars";
  const funnel: Funnel = {
    searches: [],
    reads: [],
    calls: [],
    fields: [],
    stageCounts: { lap1Gaps: 0, twoAFills: 0, chaseFills: 0, gapsLeft: 0 },
    ledgerRefusalsByKind: {},
    ...(opts.replayOf ? { replayOf: opts.replayOf } : {}),
  };
  const fieldById = new Map(plan.fields.map((f) => [f.id, newFieldState(f)]));
  // Fields whose final "gap" settlement is already in events.jsonl (score.ts's longest silence).
  const finalGapLogged = new Set<string>();
  const fieldsOf = (targetId: string) =>
    plan.fields.filter((f) => f.targetId === targetId).map((f) => fieldById.get(f.id)!);
  // While lap 1's targets run side by side, a field's label logging waits here (by field id) and
  // is written with its target's, in plan order and label-call order; otherwise it is written at once.
  const heldLabelLogs = new Map<string, { seq: number; write: () => void }[]>();
  const labelLog = (fieldId: string, callId: string, write: () => void) => {
    const held = heldLabelLogs.get(fieldId);
    if (held) held.push({ seq: Number(callId.slice(callId.lastIndexOf(":") + 1)), write });
    else write();
  };
  // The meaning check (labeller.ts): its calls reserve on the same ledger and log like every call.
  const labeller =
    opts.labeller === false
      ? null
      : new Labeller(
          ledger,
          (c) =>
            labelLog(c.fieldId, c.callId, () =>
              logModelCall(
                callLog,
                replyLog,
                opts.mode,
                "label",
                c.callId,
                c.calls,
                c.reservedUsd,
                c.startedAt,
                [c.fieldId]
              )
            ),
          (d) => labelLog(d.fieldId, d.callId, () => events.log("meaning_checked", d)),
          opts.labellerModel
        );

  const reasoning: PointerReasoning = opts.pointerReasoning ?? "off";
  events.log("go", {
    planId,
    labeller: opts.labeller === false ? "off" : "on",
    pointerReasoning: reasoning,
  });
  let stoppedReason: string | null = null;

  let runError: Error | null = null;
  try {
    // ── Lap 1 ──────────────────────────────────────────────────────────────────────────────────
    const targetSearchResults = new Map<string, SearchResult[]>();
    const targetQueries = new Map<string, string[]>();
    // F3: a replay replays the saved run's own lap-1 search/read decisions (replay/decisions.ts).
    const savedLap1 = opts.replayOf ? loadSavedLap1Decisions(opts.replayOf) : null;
    // Every target's lap-1 searches and reads run FIRST, before any lap-1 pointer call (2026-09-25
    // fix): a target's pointer ranks the whole page store, so it should see every lap-1 page, not
    // only those read by targets that happened to come before it (the 2026-09-24 run's T1 saw only
    // its own two pages at lap 1; the S8 demand table was read by T4 afterwards). Same calls, same
    // pages, same cost -- only the order changes.
    // Side by side (2026-09-26, latency): up to LAP1_CONCURRENCY targets search at once; each
    // target's reads are chosen in plan order (so no two targets read the same page, and the choice
    // is the one the one-at-a-time loop made) and then read side by side; the logging and the page
    // store are written in plan order afterwards.
    const exaSlot = limiter(LAP1_CONCURRENCY);
    const quiet = <T>(p: Promise<T>): Promise<T> => {
      p.catch(() => {}); // awaited below, in plan order; this only keeps a rejection from going unhandled
      return p;
    };
    let lap1Failed = false; // a thrown Exa error: no new lap-1 work starts, the error surfaces below
    const lap1Log = new Map<string, Deferred>(plan.targets.map((t) => [t.id, []]));
    const searchJobs = plan.targets.map((target) =>
      quiet(
        exaSlot(async () => {
          if (lap1Failed || stoppedReason) return null;
          if ((stoppedReason = checkWholeRunStop(ledger, events, sink))) return null;
          const later = lap1Log.get(target.id)!;
          const pinned = savedLap1?.get(target.id);
          if (pinned)
            later.push(() =>
              events.log("replay_lap1_pinned", {
                target: target.id,
                queries: pinned.queries.length,
                reads: pinned.reads.length,
              })
            );
          const fields = plan.fields.filter((f) => f.targetId === target.id);
          const args = [
            ledger,
            registry,
            callLog,
            events,
            funnel,
            opts.mode,
            exaUsdSource,
          ] as const;
          return lap1Search(target, fields, ...args, later, pinned).catch((e: unknown) => {
            lap1Failed = true;
            throw e;
          });
        })
      )
    );
    const taken = new Set<string>();
    const readJobs: Promise<void>[] = [];
    const searched: Target[] = [];
    for (const [i, target] of plan.targets.entries()) {
      const found = await searchJobs[i]!;
      if (!found) break; // the whole-run stop: this target and every later one never searched
      searched.push(target);
      targetSearchResults.set(target.id, found.allResults);
      targetQueries.set(target.id, found.queries);
      const fields = plan.fields.filter((f) => f.targetId === target.id);
      const pinned = savedLap1?.get(target.id);
      const isTaken = (u: string) => taken.has(u) || pageStore.has(u);
      const want = lap1ChooseReads(fields, found.allResults, registry, isTaken, pinned);
      if (want.length === 0) continue;
      const reservedUsd = RESERVE_EXA_READ_USD_PER_URL * want.length;
      const reservation = ledger.reserve("exa_read", "lap1", `${target.id}:read`, reservedUsd);
      if (!reservation.ok) {
        funnel.ledgerRefusalsByKind.exa_read = (funnel.ledgerRefusalsByKind.exa_read ?? 0) + 1;
        continue;
      }
      for (const u of want) taken.add(u);
      const later = lap1Log.get(target.id)!;
      const read = { seq: reservation.entry.seq, reservedUsd };
      const args = [pageStore, callLog, events, funnel, opts.mode, exaUsdSource, later] as const;
      readJobs.push(
        quiet(
          exaSlot(() =>
            lap1Read(target, want, read, ledger, ...args).catch((e: unknown) => {
              lap1Failed = true;
              throw e;
            })
          )
        )
      );
    }
    await Promise.all(readJobs);
    for (const target of searched) for (const write of lap1Log.get(target.id)!) write();
    const lap1Inputs: RankInput[] = allPassages(pageStore, registry);
    // Side by side (2026-09-26, latency): up to LAP1_CONCURRENCY pointer calls at once. A field has
    // one target, so each call's picks, labels and field states are its own; the ledger is the only
    // thing they share. Results are applied, and logged, in plan order below.
    type PointerJob =
      | { kind: "skipped" }
      | { kind: "error"; message: string }
      | { kind: "done"; ranked: RankedPassage[]; result: PointerCallResult; startedAt: string };
    const pointerSlot = limiter(LAP1_CONCURRENCY);
    const lap1Targets = stoppedReason ? [] : searched;
    const fieldsOfTarget = (t: Target) => plan.fields.filter((f) => f.targetId === t.id);
    const pointerJobs = lap1Targets.map((target) =>
      quiet(
        pointerSlot(async (): Promise<PointerJob | null> => {
          if (stoppedReason) return null;
          if ((stoppedReason = checkWholeRunStop(ledger, events, sink))) return null;
          const fields = fieldsOfTarget(target);
          const ranked = rankPassages(lap1Inputs, fields, registry, 12);
          if (ranked.length === 0) return { kind: "skipped" };
          const startedAt = new Date().toISOString(); // F5e: before the call, not after
          try {
            const result = await runLap1Pointer(target, fields, ranked, ledger, {
              stage: "lap1",
              reasoning,
            });
            return { kind: "done", ranked, result, startedAt };
          } catch (e) {
            return { kind: "error", message: (e as Error).message };
          }
        })
      )
    );
    // Each target's meaning checks start as soon as its pick is back and every earlier target's
    // checks have started (so their call ids number in plan order); their logs wait for its turn.
    for (const t of lap1Targets) for (const f of fieldsOfTarget(t)) heldLabelLogs.set(f.id, []);
    const pointerDone: (PointerJob | null)[] = [];
    const labelJobs: (Promise<(Label | undefined)[]> | null)[] = [];
    for (const i of lap1Targets.keys()) {
      const job = await pointerJobs[i]!;
      pointerDone.push(job);
      if (!job) break; // the whole-run stop: this target and every later one never called
      const labelling = job.kind === "done" && !job.result.ledgerRefused;
      labelJobs.push(
        labelling
          ? quiet(labelPicks(labeller, job.result.picks, fieldById, job.ranked, registry, "lap1"))
          : null
      );
    }
    for (const [i, target] of lap1Targets.entries()) {
      const job = pointerDone[i];
      if (!job) break;
      const fields = fieldsOfTarget(target);
      const lap1Labels = (await labelJobs[i]) ?? [];
      const held = fields.flatMap((f) => heldLabelLogs.get(f.id) ?? []);
      for (const f of fields) heldLabelLogs.delete(f.id);
      if (job.kind === "skipped") {
        // No passage in the store holds a number check.ts would accept for any of these fields, so
        // no pick could fill one: the call is skipped (no cost) and every field is a researched
        // lap-1 gap, exactly as if the model had answered null for each.
        events.log("pointer_skipped", {
          target: target.id,
          stage: "lap1",
          reason: "no acceptable candidate in the page store",
        });
        for (const f of fields) fieldById.get(f.id)!.wasAttempted = true;
        funnel.calls.push({
          kind: "pointer",
          callId: `${target.id}:lap1`,
          passageIds: [],
          picks: fields.map((f) => ({ fieldId: f.id, candidateId: null })),
          fieldIds: fields.map((f) => f.id),
          skipped: true,
        });
        continue;
      }
      if (job.kind === "error") {
        events.log("pointer_error", { target: target.id, stage: "lap1", error: job.message });
        continue;
      }
      const { ranked, result: pointerResult, startedAt } = job;
      const ids = fields.map((f) => f.id);
      const callId = `${target.id}:lap1`;
      logModelCall(
        callLog,
        replyLog,
        opts.mode,
        "lap1",
        callId,
        pointerResult.calls,
        0,
        startedAt,
        ids
      );
      funnel.calls.push({
        kind: "pointer",
        callId,
        passageIds: ranked.map((r) => r.passage.id),
        picks: pointerResult.picks.map((p) => ({ fieldId: p.fieldId, candidateId: p.candidateId })),
        fieldIds: ids,
      });
      if (pointerResult.ledgerRefused) {
        for (const f of fields) fieldById.get(f.id)!.ledgerRefused = pointerResult.ledgerRefused;
        continue;
      }
      noteShown(
        fields.map((f) => fieldById.get(f.id)!),
        ranked,
        registry
      );
      for (const h of held.sort((a, b) => a.seq - b.seq)) h.write(); // stable: a call before its verdict
      for (const [j, pick] of pointerResult.picks.entries()) {
        const fs = fieldById.get(pick.fieldId)!;
        fs.wasAttempted = true;
        const done = applyPick(fs, pick.candidateId, ranked, registry, "lap1", lap1Labels[j]);
        logValueSettled(
          events,
          fs,
          "lap1",
          done ? fs.final : pick.candidateId === null ? "null" : "rejected"
        );
      }
    }
    // Any held label log still here (a target after a stop) is written now; later stages log at once.
    for (const held of heldLabelLogs.values()) for (const h of held) h.write();
    heldLabelLogs.clear();
    // CEO ruling 2026-09-25: after each lap settles, the best group wins and a series reads from one
    // source where one covers half of it (series.ts).
    await settleSeries(
      [...fieldById.values()],
      allPassages(pageStore, registry),
      registry,
      events,
      "lap1",
      labeller
    );
    events.log("stage_end", { stage: "lap1" });

    // ── Re-pick (one call per exhibit with rejected picks) ───────────────────────────────────────
    for (const exhibitId of plan.exhibits) {
      if (stoppedReason) break;
      if ((stoppedReason = checkWholeRunStop(ledger, events, sink))) break;
      const flagged = plan.fields
        .filter((f) => f.exhibitId === exhibitId)
        .map((f) => fieldById.get(f.id)!)
        .filter((fs) => fs.rejectedAtLap1);
      if (flagged.length === 0) continue;
      const ranked = rankPassages(
        allPassages(pageStore, registry),
        flagged.map((fs) => fs.field),
        registry,
        16
      );
      if (ranked.length === 0) {
        events.log("pointer_skipped", {
          exhibitId,
          stage: "repick",
          reason: "no acceptable candidate in the page store",
        });
        funnel.calls.push({
          kind: "repick",
          callId: `${exhibitId}:repick`,
          passageIds: [],
          picks: [],
          fieldIds: flagged.map((fs) => fs.field.id),
          skipped: true,
        });
        continue; // the flagged fields stay lap-1 gaps; nothing a re-pick could accept
      }
      const rejected: RejectedMark[] = flagged.flatMap((fs) => fs.nearMisses);
      let repickResult;
      const repickStartedAt = new Date().toISOString(); // F5e: before the call, not after
      try {
        repickResult = await runRepick(
          exhibitId,
          flagged.map((fs) => ({ field: fs.field, reason: fs.lastReason })),
          ranked,
          rejected,
          ledger,
          { reasoning }
        );
      } catch (e) {
        events.log("pointer_error", { exhibitId, stage: "repick", error: (e as Error).message });
        continue;
      }
      logModelCall(
        callLog,
        replyLog,
        opts.mode,
        "repick",
        `${exhibitId}:repick`,
        repickResult.calls,
        0,
        repickStartedAt,
        flagged.map((fs) => fs.field.id)
      );
      funnel.calls.push({
        kind: "repick",
        callId: `${exhibitId}:repick`,
        passageIds: ranked.map((r) => r.passage.id),
        picks: repickResult.picks.map((p) => ({ fieldId: p.fieldId, candidateId: p.candidateId })),
        fieldIds: flagged.map((fs) => fs.field.id),
      });
      if (repickResult.ledgerRefused) {
        for (const fs of flagged) fs.ledgerRefused = repickResult.ledgerRefused;
        continue;
      }
      noteShown(flagged, ranked, registry);
      const repickLabels = await labelPicks(
        labeller,
        repickResult.picks,
        fieldById,
        ranked,
        registry,
        "repick"
      );
      for (const [i, pick] of repickResult.picks.entries()) {
        const fs = fieldById.get(pick.fieldId)!;
        fs.wasAttempted = true;
        const done = applyPick(fs, pick.candidateId, ranked, registry, "repick", repickLabels[i]);
        logValueSettled(
          events,
          fs,
          "repick",
          done ? fs.final : pick.candidateId === null ? "null" : "rejected"
        );
      }
    }
    await settleSeries(
      [...fieldById.values()],
      allPassages(pageStore, registry),
      registry,
      events,
      "repick",
      labeller
    );
    events.log("stage_end", { stage: "repick" });

    // q (§7 P7): lap-1 gaps = every field not confirmed/amber after lap1+repick (still null or
    // still rejected). Measured here, before 2a/chase can fill any of them.
    const lap1Gaps = plan.fields
      .map((f) => fieldById.get(f.id)!)
      .filter((fs) => fs.final !== "confirmed" && fs.final !== "amber");
    funnel.stageCounts.lap1Gaps = lap1Gaps.length;

    // ── Lap 2a (per target with lap-1 gaps) ──────────────────────────────────────────────────────
    for (const target of plan.targets) {
      if (stoppedReason) break;
      if ((stoppedReason = checkWholeRunStop(ledger, events, sink))) break;
      const gaps = fieldsOf(target.id).filter(
        (fs) => fs.final !== "confirmed" && fs.final !== "amber"
      );
      if (gaps.length === 0) continue;
      const rejected: RejectedMark[] = gaps.flatMap((fs) => fs.nearMisses);
      let lap2a;
      // F5e: one timestamp before runLap2a's own read-then-pointer sequence -- exact for the read
      // (its first step), an honest upper bound for the pointer (its second); either way, before
      // the call, never after it like the old `new Date()` at the log site below did.
      const lap2aStartedAt = new Date().toISOString();
      try {
        lap2a = await runLap2a({
          target,
          gapFields: gaps.map((fs) => ({ field: fs.field, reason: fs.lastReason })),
          pageStore,
          searchResults: (targetSearchResults.get(target.id) ?? []).map((r) => ({ url: r.url })),
          registry,
          rejected,
          ledger,
          reasoning,
        });
      } catch (e) {
        events.log("pointer_error", {
          target: target.id,
          stage: "lap2a",
          error: (e as Error).message,
        });
        continue;
      }
      logModelCall(
        callLog,
        replyLog,
        opts.mode,
        "lap2a",
        `${target.id}:lap2a`,
        lap2a.pointerCalls,
        0,
        lap2aStartedAt,
        gaps.map((fs) => fs.field.id)
      );
      if (lap2a.readUrls.length > 0) {
        callSeq += 1;
        callLog.append({
          callId: `${target.id}:lap2a-read`,
          seq: callSeq,
          mode: opts.mode,
          stage: "lap2a",
          kind: "exa_read",
          host: "api.exa.ai",
          startedAt: lap2aStartedAt,
          ms: lap2a.readMs,
          usd: lap2a.readCostUsd,
          usdSource: exaUsdSource,
          attempts: 1,
          urls: lap2a.readUrls,
          resultCount: lap2a.newSources.length,
          reservedUsd: RESERVE_EXA_READ_USD_PER_URL * lap2a.readUrls.length,
        });
      }
      if (lap2a.readLedgerRefused)
        funnel.ledgerRefusalsByKind.exa_read = (funnel.ledgerRefusalsByKind.exa_read ?? 0) + 1;
      // Measurement: what the 2a pointer was shown (the 2026-09-24 run never logged it).
      funnel.calls.push({
        kind: "lap2a",
        callId: `${target.id}:lap2a`,
        passageIds: lap2a.shownPassageIds,
        picks: lap2a.picks.map((p) => ({ fieldId: p.fieldId, candidateId: p.candidateId })),
        fieldIds: gaps.map((fs) => fs.field.id),
        ...(lap2a.shownPassageIds.length === 0 && !lap2a.pointerLedgerRefused
          ? { skipped: true }
          : {}),
      });
      if (lap2a.pointerLedgerRefused) {
        for (const fs of gaps) fs.ledgerRefused = lap2a.pointerLedgerRefused;
        continue;
      }
      const shown2a = new Set(lap2a.shownPassageIds);
      noteShown(
        gaps,
        allPassages(pageStore, registry).filter((i) => shown2a.has(i.passage.id)),
        registry
      );
      const rankedAfterRead = rankPassages(
        allPassages(pageStore, registry),
        gaps.map((fs) => fs.field),
        registry,
        12
      );
      const lap2aLabels = await labelPicks(
        labeller,
        lap2a.picks,
        fieldById,
        rankedAfterRead,
        registry,
        "lap2a"
      );
      for (const [i, pick] of lap2a.picks.entries()) {
        const fs = fieldById.get(pick.fieldId)!;
        fs.wasAttempted = true;
        const before = fs.final;
        const done = applyPick(
          fs,
          pick.candidateId,
          rankedAfterRead,
          registry,
          "lap2a",
          lap2aLabels[i]
        );
        if (done && before !== "confirmed" && before !== "amber") funnel.stageCounts.twoAFills += 1;
        logValueSettled(
          events,
          fs,
          "lap2a",
          done ? fs.final : pick.candidateId === null ? "null" : "rejected"
        );
      }
    }
    await settleSeries(
      [...fieldById.values()],
      allPassages(pageStore, registry),
      registry,
      events,
      "lap2a",
      labeller
    );
    events.log("stage_end", { stage: "lap2a" });

    // ── The chase (batches of up to 5 gaps, one exhibit's fields together where possible) ────────
    // Skipped entirely in replay (opts.replayOf): the chase's own search()/read() tool calls are
    // model-written, so a saved run never has them to serve back -- there is nothing to replay.
    // Whatever is still a lap-1/2a gap at this point stays a gap (the finalize step below).
    const chaseReason = opts.replayOf ? "replay" : opts.chase === true ? null : "off";
    if (chaseReason) {
      funnel.chase = `not run (${chaseReason})`;
      events.log("chase_skipped", { reason: chaseReason });
    }
    for (const exhibitId of chaseReason ? [] : plan.exhibits) {
      if (stoppedReason) break;
      const exhibitTargets = plan.targets.filter((t) =>
        plan.fields.some((f) => f.targetId === t.id && f.exhibitId === exhibitId)
      );
      const queriesAlreadyRun = exhibitTargets.flatMap((t) => targetQueries.get(t.id) ?? []);
      const runResultUrls = exhibitTargets.flatMap((t) =>
        (targetSearchResults.get(t.id) ?? []).map((r) => r.url)
      );
      const remaining = plan.fields
        .filter((f) => f.exhibitId === exhibitId)
        .map((f) => fieldById.get(f.id)!)
        .filter((fs) => fs.final !== "confirmed" && fs.final !== "amber");
      let batchIndex = 0;
      for (const batch of chunk(remaining, CHASE_BATCH_SIZE)) {
        if ((stoppedReason = checkWholeRunStop(ledger, events, sink))) break;
        batchIndex += 1;
        for (const fs of batch) fs.wasAttempted = true;
        const gaps: ChaseGap[] = batch.map((fs) => ({
          field: fs.field,
          attemptsLeft: Math.max(0, 2 - fs.attemptsUsed),
          nearMisses: fs.nearMisses,
        }));
        let chaseResult;
        try {
          chaseResult = await runChaseBatch({
            exhibitId,
            gaps,
            queriesAlreadyRun,
            runResultUrls,
            knownUrls: registry.knownUrls,
            pageStore,
            registry,
            ledger,
            affinity: `${exhibitId}:chase:${batchIndex}`,
            ...(labeller
              ? {
                  meaningCheck: (field: PlanField, item: LabelItem) =>
                    labeller.label(field, item, "chase"),
                }
              : {}),
          });
        } catch (e) {
          events.log("chase_error", { exhibitId, batch: batchIndex, error: (e as Error).message });
          continue;
        }
        const batchId = `${exhibitId}:chase:${batchIndex}`;
        logChaseRoundCalls(
          callLog,
          replyLog,
          opts.mode,
          batchId,
          chaseResult.calls,
          chaseResult.callStartedAts,
          batch.map((fs) => fs.field.id)
        );
        // F5b (2026-09-25): the chase's own Exa searches/reads, logged to calls.jsonl exactly like
        // lap 1's -- chase.ts already reserved and settled every one of them on the ledger, but had
        // no way to hand them to run.ts to log until F5b's ChaseExaCallLog (chase.ts).
        chaseResult.exaCalls.forEach((c, i) => {
          callSeq += 1;
          callLog.append({
            callId: `${batchId}:${c.kind}:${i + 1}`,
            seq: callSeq,
            mode: opts.mode,
            stage: "chase",
            kind: c.kind,
            host: "api.exa.ai",
            startedAt: c.startedAt,
            ms: c.ms,
            usd: c.usd,
            usdSource: exaUsdSource,
            attempts: 1,
            ...(c.query ? { query: c.query } : {}),
            ...(c.urls ? { urls: c.urls } : {}),
            ...(c.resultCount !== undefined ? { resultCount: c.resultCount } : {}),
            reservedUsd: 0,
          });
        });
        // Measurement: every chase tool call to chase.jsonl, and the batch's shown passages/picks
        // to funnel.json (read() results all reach the model: the last round is point-only).
        for (const t of chaseResult.toolLog) {
          const firstLine = t.output.split("\n")[0] ?? "";
          appendChaseLog(opts.runDir, {
            batchId,
            round: t.round,
            tool: t.kind,
            args: t.input,
            resultIds: t.resultIds,
            result: firstLine.slice(0, 200),
            at: t.at,
            ms: t.ms,
          });
        }
        const shownChase = [
          ...new Set(
            chaseResult.toolLog.filter((t) => t.kind === "read").flatMap((t) => t.resultIds)
          ),
        ];
        noteShown(
          batch,
          allPassages(pageStore, registry).filter((i) => shownChase.includes(i.passage.id)),
          registry
        );
        funnel.calls.push({
          kind: "chase",
          callId: batchId,
          passageIds: shownChase,
          picks: chaseResult.toolLog
            .filter((t) => t.kind === "point")
            .map((t) => ({
              fieldId: String((t.input as { fieldId?: string }).fieldId ?? ""),
              candidateId: t.resultIds[0] ?? null,
            })),
          fieldIds: batch.map((fs) => fs.field.id),
        });
        events.log("chase_batch_done", {
          exhibitId,
          batch: batchIndex,
          rounds: chaseResult.rounds,
          stopReason: chaseResult.stopReason,
          fills: chaseResult.fills.length,
          toolCalls: chaseResult.toolLog.map((t) => t.kind),
        });
        // chase.ts's own handlePoint already ran check.ts and only pushes to fills on outcome
        // "confirmed" or "amber" (R2) -- it returns just {fieldId, candidateId} though (§4 "the chase
        // needs a point tool ... probe-0 writes a small loop over chat() instead", not a full
        // FieldResult). Re-running applyPick() here (same pure checkCandidate() over the same
        // pageStore) fills in value/unit/sourceValueText/passageId/url/dims the same way lap1/
        // repick/2a do, so a chase-filled field's own results.json/review.html card is not empty.
        if (chaseResult.fills.length > 0) {
          // Untruncated on purpose (see locate()'s own comment): the chase may have just read a
          // page via its own read() tool that a top-N rank cutoff would drop.
          const everyPassage = allPassages(pageStore, registry);
          for (const fill of chaseResult.fills) {
            const fs = fieldById.get(fill.fieldId)!;
            const done = applyPick(
              fs,
              fill.candidateId,
              everyPassage,
              registry,
              "chase",
              labeller?.labelled(fill.fieldId, fill.candidateId)
            );
            if (!done) {
              // Should not happen: chase.ts already accepted this exact candidate. Surface it
              // loudly rather than silently drop the value's own detail.
              events.log("chase_refill_mismatch", {
                fieldId: fill.fieldId,
                candidateId: fill.candidateId,
              });
              fs.final = "confirmed";
              fs.filledAt = "chase";
            }
            funnel.stageCounts.chaseFills += 1;
            logValueSettled(events, fs, "chase", fs.final);
          }
        }
        // A batch field the chase did not fill is final now (it is in no later batch): one "gap"
        // settlement, so score.ts's longest silence sees when the analyst learned it.
        for (const fs of batch) {
          if (fs.final === "confirmed" || fs.final === "amber") continue;
          logValueSettled(events, fs, "chase", "gap");
          finalGapLogged.add(fs.field.id);
        }
      }
    }
    await settleSeries(
      [...fieldById.values()],
      allPassages(pageStore, registry),
      registry,
      events,
      "chase",
      labeller
    );
    events.log("stage_end", { stage: "chase" });
  } catch (e) {
    // §2.5 item 5 "Outputs always written": a stage that throws (a lap-1 Exa search/read
    // still failing after its own retry, exa.ts's postJSON) no longer loses the run -- the
    // finalize step below still runs, and results/funnel/the done event are still written,
    // with the error named there. Fields the run looked for are gaps; fields it never reached stay
    // not_researched, exactly as after a cap, wall-clock or Stop (a gap means "looked, not found").
    runError = e instanceof Error ? e : new Error(String(e));
    stoppedReason = stoppedReason ?? "error";
  }

  // ── Finalize: anything still not confirmed/amber is a gap, with the nearest candidate ────────
  for (const fs of fieldById.values()) {
    if (fs.final === "not_researched" && !fs.wasAttempted && !fs.ledgerRefused) continue; // never even put in front of a pointer call -- stays not_researched
    if (fs.final !== "confirmed" && fs.final !== "amber") {
      fs.final = "gap";
      // Its final settlement, unless the chase already logged it (a replay, a stopped run, a
      // chase batch that threw): the moment the run closed it.
      if (!finalGapLogged.has(fs.field.id)) logValueSettled(events, fs, "final", "gap");
    }
  }
  funnel.stageCounts.gapsLeft = [...fieldById.values()].filter((fs) => fs.final === "gap").length;
  funnel.fields = plan.fields.map((f) => {
    const fs = fieldById.get(f.id)!;
    return { fieldId: f.id, lostAt: fs.final === "gap" ? "chase" : null, filledAt: fs.filledAt };
  });

  const fields = plan.fields.map((f) => fieldResultOf(fieldById.get(f.id)!));
  writeResults(opts.runDir, {
    planId,
    planAsOf: plan.asOf,
    mode: opts.mode,
    capUsd: opts.capUsd,
    fields,
    ...(opts.replayOf ? { replayOf: opts.replayOf } : {}),
  });
  writeFunnel(opts.runDir, funnel);
  writeLedger(opts.runDir, ledger);
  writePagesIndex(opts.runDir, pageStore.all);
  events.log("done", { stoppedReason, ...(runError ? { error: runError.message } : {}) });
  return { stoppedReason, fields, ...(runError ? { error: runError.message } : {}) };
}
