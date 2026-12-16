// P5 rank (PROBE-0-BRIEF-2026-09-24.md §7 "P5. Point (lap 1)", §12 step 7).
//
// rankPassages() picks the passages a pointer call is shown, per field (2026-09-25 fix, see its
// own comment). scorePassage() keeps the brief's original single score ("sum over the target's
// fields of the best candidate's bound-ok dimensions, +2 concept cue, -3 confusable without the
// concept, + tier") for callers that still want one number per passage. The tier bonus reuses
// P3's scale (tier 1 +2, tier 2 +1, tier 3/4 +0, §7 P3).
import type { Passage, Source, PlanField, Candidate } from "./types.js";
import type { Registry } from "./plan.js";
import { checkCandidate, conceptWordsFor, samePeriod, type CheckOutput } from "./check.js";
import { findTokens, findConceptTokens, classifyPeriodToken } from "./bind.js";
import { conceptOf } from "./vocab.js";
import { groupForHost, groupRank } from "./sources.js";

export type RankInput = { passage: Passage; source: Source; candidates: Candidate[] };
export type RankedPassage = {
  passage: Passage;
  source: Source;
  candidates: Candidate[];
  score: number;
};

function tierBonus(tier: Source["tier"]): number {
  if (tier === 1) return 2;
  if (tier === 2) return 1;
  return 0;
}

/** +2 if any of the target's fields' concept cue words appear anywhere in the passage
 *  (text, caption, headers); else -3 if a confusable appears with no cue word at all; else 0. */
function conceptSignal(passage: Passage, fields: PlanField[], registry: Registry): number {
  const cueWords = new Set<string>();
  const confusableWords = new Set<string>();
  for (const field of fields) {
    const { cue, confusable } = conceptWordsFor(field, registry);
    cue.forEach((w) => cueWords.add(w));
    confusable.forEach((w) => confusableWords.add(w));
  }
  const text = [passage.text, passage.caption ?? "", ...(passage.headers ?? [])].join(" ");
  if (findTokens(text, [...cueWords]).length > 0) return 2;
  if (findTokens(text, [...confusableWords]).length > 0) return -3;
  return 0;
}

/** The best candidate's count of "ok" dimensions for one field (§7 P5's "best candidate's
 *  bound-ok dimensions"), reusing check.ts's own per-dimension logic rather than a second,
 *  possibly-divergent copy of it. */
function bestOkCount(
  field: PlanField,
  passage: Passage,
  source: Source,
  candidates: Candidate[],
  registry: Registry
): number {
  let best = 0;
  for (const c of candidates) {
    const draft = {
      raw: c.raw,
      value: c.value,
      start: c.start,
      end: c.end,
      qualifier: c.qualifier,
      ambiguousNumber: c.ambiguousNumber,
    };
    const result = checkCandidate(field, draft, c.bind, passage, source, registry, passage.text);
    const okCount = Object.values(result.dims).filter((d) => d.state === "ok").length;
    if (okCount > best) best = okCount;
  }
  return best;
}

export function scorePassage(input: RankInput, fields: PlanField[], registry: Registry): number {
  let score = 0;
  for (const field of fields)
    score += bestOkCount(field, input.passage, input.source, input.candidates, registry);
  score += conceptSignal(input.passage, fields, registry);
  score += tierBonus(input.source.tier);
  return score;
}

/** Cheap NECESSARY conditions for check.ts to accept `c` for `field` -- each one is a condition
 *  check.ts itself rejects on (R3: no bound period; a different period; unit absent or ambiguous;
 *  F2: a range end; R4: a bound). A candidate failing one can never be accepted, so the full
 *  check is skipped for it; one passing still gets the full check. The period test uses check.ts's
 *  own helpers (classifyPeriodToken / samePeriod), so the two cannot drift
 *  apart. Pure speed (2026-09-25: rank ran the full check on every field x candidate pair, ~5 s
 *  per target on 20 real pages). Exported for the rank test that pins it against check.ts. */
export function mayFit(field: PlanField, c: Candidate): boolean {
  if (c.bind.range || c.qualifier === "lower" || c.qualifier === "upper") return false;
  if (c.bind.unit.state !== "bound" || c.bind.period.state !== "bound") return false;
  const token = c.bind.period.token!;
  return samePeriod(field, token, classifyPeriodToken(token));
}

/** Every candidate in `inputs` that check.ts accepts (confirmed or amber) for `field`, in input
 *  order, with its check. rankPassages ranks passages by these; run.ts records them per field as
 *  the accepted candidates the group and series rules choose among (series.ts). */
export function acceptedCandidates(
  field: PlanField,
  inputs: readonly RankInput[],
  registry: Registry
): { input: RankInput; candidate: Candidate; result: CheckOutput }[] {
  const out: { input: RankInput; candidate: Candidate; result: CheckOutput }[] = [];
  for (const input of inputs) {
    for (const c of input.candidates) {
      if (!mayFit(field, c)) continue;
      const draft = {
        raw: c.raw,
        value: c.value,
        start: c.start,
        end: c.end,
        qualifier: c.qualifier,
        ambiguousNumber: c.ambiguousNumber,
      };
      const result = checkCandidate(
        field,
        draft,
        c.bind,
        input.passage,
        input.source,
        registry,
        input.passage.text
      );
      if (result.outcome !== "rejected") out.push({ input, candidate: c, result });
    }
  }
  return out;
}

/** One field's view of one passage: its best candidate that check.ts would NOT reject for that
 *  field (confirmed or amber), or null when it has none. `periodOk` sorts first (R3 already makes
 *  every accepted candidate period-ok; kept explicit so the order holds if R3 is ever relaxed). */
function fieldFit(
  field: PlanField,
  input: RankInput,
  registry: Registry
): { periodOk: boolean; ok: number } | null {
  let best: { periodOk: boolean; ok: number } | null = null;
  for (const { result } of acceptedCandidates(field, [input], registry)) {
    const fit = {
      periodOk: result.dims.period.state === "ok",
      ok: Object.values(result.dims).filter((d) => d.state === "ok").length,
    };
    if (
      !best ||
      Number(fit.periodOk) > Number(best.periodOk) ||
      (fit.periodOk === best.periodOk && fit.ok > best.ok)
    )
      best = fit;
  }
  return best;
}

/** The passage names the field's own product (registry ownProduct) where it says what its numbers
 *  are: a table row's label, headers or caption; a sentence's text. A customs table's "Pharmacie"
 *  row among twenty product rows, all official and all period-ok (2026-09-25), ranked 31st of 77
 *  for pharma exports: nothing told it from the "Chimie" or "Automobiles" rows. */
function namesOwnProduct(field: PlanField, passage: Passage, registry: Registry): boolean {
  const own = conceptOf(field.concept, registry)?.entry.ownProduct ?? [];
  if (!own.length) return false;
  const where =
    passage.kind === "table_row"
      ? [passage.rowLabel ?? "", passage.caption ?? "", ...(passage.headers ?? [])].join(" | ")
      : passage.text;
  return findConceptTokens(where, own).length > 0;
}

/** Picks up to `limit` passages (12 at lap 1/2a, §7 P5) PER FIELD (2026-09-25 fix): each field
 *  ranks only the passages holding a candidate check.ts would accept for it -- by the source's
 *  trust group first (official, trusted, unknown, seller: CEO ruling 2026-09-25, sources.ts), then
 *  whether it names the field's own product (namesOwnProduct), then period-ok, then most ok dimensions, then its concept cue and source tier, then input order -- and the
 *  fields take turns, each taking its best passage not already chosen, until `limit` is reached or
 *  no field has one left. Slots are NOT back-filled with passages nothing could be accepted from.
 *
 *  Why not the old single score (the sum over every field of each passage's best ok-dimension
 *  count): it rewarded passages that half-fit every year (region + unit ok, period wrong) over
 *  the one row that states exactly one year -- the 2026-09-24 run never showed Ken Research's
 *  per-year demand rows (S8) to the demand pointer. An empty result means no passage in the store
 *  can fill any of these fields; callers skip the model call then. */
export function rankPassages(
  inputs: RankInput[],
  fields: PlanField[],
  registry: Registry,
  limit = 12
): RankedPassage[] {
  const perField = fields.map((field) => {
    const tieBreak = (input: RankInput) =>
      conceptSignal(input.passage, [field], registry) + tierBonus(input.source.tier);
    const eligible: {
      i: number;
      group: number;
      own: boolean;
      periodOk: boolean;
      ok: number;
      tie: number;
    }[] = [];
    inputs.forEach((input, i) => {
      const fit = fieldFit(field, input, registry);
      if (fit)
        eligible.push({
          i,
          group: groupRank(groupForHost(input.source.host, registry)),
          own: namesOwnProduct(field, input.passage, registry),
          ...fit,
          tie: tieBreak(input),
        });
    });
    return eligible.sort(
      (a, b) =>
        a.group - b.group ||
        Number(b.own) - Number(a.own) ||
        Number(b.periodOk) - Number(a.periodOk) ||
        b.ok - a.ok ||
        b.tie - a.tie ||
        a.i - b.i
    );
  });
  const chosen: RankedPassage[] = [];
  const taken = new Set<number>();
  const cursor = fields.map(() => 0);
  for (let progress = true; progress && chosen.length < limit; ) {
    progress = false;
    for (let k = 0; k < fields.length && chosen.length < limit; k++) {
      const list = perField[k]!;
      while (cursor[k]! < list.length && taken.has(list[cursor[k]!]!.i)) cursor[k]!++;
      const next = list[cursor[k]!];
      if (!next) continue;
      taken.add(next.i);
      chosen.push({ ...inputs[next.i]!, score: next.ok + next.tie });
      progress = true;
    }
  }
  return chosen;
}
