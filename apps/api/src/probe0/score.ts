// score (PROBE-0-BRIEF-2026-09-24.md §10, §12 step 9). Reads a run folder's own output files
// (never re-runs anything) and writes + prints scorecard.json.
//
// Simplifications flagged to the CTPO (§13.8):
// - "q ... by source class (indicator vs web)" is approximated from the registry's own tier of
//   the field's accepted URL (tier 1-2 -> indicator, 3-4 -> web) -- results.json does not carry
//   a Source's tier directly, only its url, so this re-derives it the same way pages.ts's
//   tierForHost does.
// - The readInFull/PDF/failed-read read shares cover lap-1 reads only: funnel.json's reads[] is
//   only ever appended to by run.ts's own lap-1 search-and-read step; 2a logs one batched
//   exa_read call to calls.jsonl with no per-URL detail, and the chase's own reads go through
//   the page store with no funnel entry at all.
// - M7 ("rejections by dimension and reason") is one proxy count of gap fields' own last-kept
//   near-miss reason (results.json keeps at most one per field), not a true per-dimension,
//   per-attempt breakdown across every rejected pick -- that would need CheckResult.dims
//   recorded in funnel.json, which this step does not add.
// Every other §10 line is computed as stated.
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { FieldResult, CallLogEntry, LedgerEntry, Source, Passage } from "./types.js";
import type { EventEntry, Funnel } from "./outputs.js";
import { loadRegistryById, planIdForRun, type Registry } from "./plan.js";
import { tierForHost } from "./pages.js";
import { cutPage } from "./cut.js";
import { MODELS } from "../moe-next/models.js";

export function readJsonl<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  const text = readFileSync(path, "utf8").trim();
  if (!text) return [];
  return text.split("\n").map((line) => JSON.parse(line) as T);
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)]!;
}

function exhibitOf(fieldId: string): string {
  // "market.cost_structure:energy:europe" -> "market.cost_structure" (PlanField.exhibitId's own
  // shape, §6): the field id's own colon-1 segment set, joined back with a dot -- simpler to
  // just take everything before the first ":".
  return fieldId.split(":")[0]!;
}

/** "S3-p2" -> "S3" (Passage.id's own shape, §6: "S<n>-p<k>"). Exported for audit.ts, which
 *  re-derives an accepted value's own saved passage the same way (§11's items.jsonl). */
export function sourceIdOfPassage(passageId: string): string {
  return passageId.replace(/-p\d+$/, "");
}

/** Re-derives a saved page's passages from its saved text (pages/S<n>.txt), the same pure
 *  function (cut.ts's cutPage) the run itself used -- deterministic, so this is reading the run
 *  folder's own data, not re-running the pipeline. Used for M2 ("number found in its passage")
 *  and the table-row share, neither of which results.json/funnel.json carry directly. Cached per
 *  sourceId since several fields can point at the same page. */
export function makePassageLookup(runDir: string): (passageId: string) => Passage | null {
  const cache = new Map<string, Passage[] | null>();
  return (passageId: string) => {
    const sourceId = sourceIdOfPassage(passageId);
    let passages = cache.get(sourceId);
    if (passages === undefined) {
      const path = join(runDir, "pages", `${sourceId}.txt`);
      passages = existsSync(path) ? cutPage(sourceId, readFileSync(path, "utf8")) : null;
      cache.set(sourceId, passages);
    }
    return passages?.find((p) => p.id === passageId) ?? null;
  };
}

/** A model call's declared primary host is the first key of MODELS[model].hosts (models.ts's
 *  own convention, documented at models.ts:6: "the first is primary, the next is the
 *  fallback"). A call that answered from any other host means llm.ts's chat() failed over. */
function isPrimaryHost(model: string, host: string): boolean {
  const info = (MODELS as Record<string, { hosts: Record<string, unknown> }>)[model];
  if (!info) return true; // unknown model id -- do not count as a failover we cannot explain
  const primary = Object.keys(info.hosts)[0];
  return primary === undefined || primary === host;
}

export type Scorecard = {
  q: { overall: number; byExhibit: Record<string, number> };
  gapsAfterLap2: number;
  twoAFillRate: number;
  chaseFillRate: number;
  costPerFillByStage: Record<string, number>;
  cost: {
    /** F5b: from the ledger's own settled amounts (its committed spend), not calls.jsonl. */
    totalUsd: number;
    perResearchedValueUsd: number;
    byKind: Record<string, number>;
    reservedVsActual: Record<string, { reservedUsd: number; actualUsd: number }>;
    ledgerRefusalsByKind: Record<string, number>;
    /** F5b: calls.jsonl's own total, kept alongside totalUsd so the two can be compared. */
    callsJsonlTotalUsd: number;
    /** F5b: set when calls.jsonl and the ledger disagree by more than 0.1 cent -- a real gap in
     *  what calls.jsonl recorded (or, more rarely, the other way around). */
    mismatchWarning: string | null;
  };
  latency: {
    p50ByKind: Record<string, number>;
    p90ByKind: Record<string, number>;
    maxByKind: Record<string, number>;
    goToFirstValueMs: number | null;
    goToLap1DoneMs: number | null;
    goToSectionFilledMs: number | null;
    longestGapBetweenValueEventsMs: number;
  };
  quality: {
    m1: number; // confirmed / Found
    m1r: number; // accepted on retry / Found
    finishLengthCount: number;
    hostCounts: Record<string, number>;
    failoverCount: number; // a model call answered by other than its declared primary host
    repickFlagRate: number; // fields sent to re-pick (funnel.json calls[kind=repick]) / researched
    reads: { total: number; failedShare: number; pdfShare: number; readInFullShare: number }; // lap-1 reads only (funnel.json reads[]); see note in computeScorecard
    acceptedSource: {
      checked: number;
      m2Hits: number;
      m2MissFieldIds: string[];
      tableRowHits: number;
      pdfHits: number;
    }; // over confirmed/amber fields with a passageId, re-derived from pages/ (§10 M2, "PDF and table-row shares")
    gapReasonCounts: Record<string, number>; // gap fields' own nearest-candidate reason (one per field, not every rejected attempt -- see note)
  };
  qBySourceClass: { indicator: number; web: number; indicatorCount: number; webCount: number };
  /** funnel.json's own `chase` note (run.ts, replay mode only) and `replayOf`, carried straight
   *  through so `score` can print "chase: not run (replay)" without re-deriving it. */
  chaseNote?: string;
  replayOf?: string;
};

/** `planId`: the `--plan` flag, checked against the plan the run recorded (plan.ts planIdForRun). */
export function computeScorecard(runDir: string, planId?: string | null): Scorecard {
  const results = JSON.parse(readFileSync(join(runDir, "results.json"), "utf8")) as {
    fields: FieldResult[];
  };
  const calls = readJsonl<CallLogEntry>(join(runDir, "calls.jsonl"));
  const ledger = readJsonl<LedgerEntry>(join(runDir, "ledger.jsonl"));
  const events = readJsonl<EventEntry>(join(runDir, "events.jsonl"));
  const funnelPath = join(runDir, "funnel.json");
  const funnel: Funnel | null = existsSync(funnelPath)
    ? (JSON.parse(readFileSync(funnelPath, "utf8")) as Funnel)
    : null;
  const sourcesPath = join(runDir, "pages", "index.json");
  const sourcesById = new Map<string, Source>(
    existsSync(sourcesPath)
      ? (JSON.parse(readFileSync(sourcesPath, "utf8")) as Source[]).map((s) => [s.id, s])
      : []
  );
  const registry: Registry = loadRegistryById(planIdForRun(runDir, planId));

  const fields = results.fields;
  const researched = fields.filter((f) => f.final !== "not_researched");
  const gaps = fields.filter((f) => f.final === "gap");
  const overallQ = fields.length ? gaps.length / fields.length : 0;
  const byExhibit: Record<string, { gaps: number; total: number }> = {};
  for (const f of fields) {
    const ex = exhibitOf(f.fieldId);
    byExhibit[ex] ??= { gaps: 0, total: 0 };
    byExhibit[ex]!.total += 1;
    if (f.final === "gap") byExhibit[ex]!.gaps += 1;
  }
  const qByExhibit = Object.fromEntries(
    Object.entries(byExhibit).map(([k, v]) => [k, v.total ? v.gaps / v.total : 0])
  );

  const lap1Gaps = fields
    .filter((f) => f.filledAt !== "lap1" || f.final === "gap")
    .filter((f) => f.final !== "not_researched");
  const twoAFills = fields.filter((f) => f.filledAt === "lap2a").length;
  const chaseFills = fields.filter((f) => f.filledAt === "chase").length;
  const gapsGivenToTwoA = lap1Gaps.length;
  // F5h (2026-09-25): "entered chase" is every field a chase batch was actually given -- the
  // union of funnel.json's own chase-kind call lines' fieldIds (run.ts pushes one such line per
  // batch, listing every field in it, whether or not the batch filled anything). The old proxy
  // (gap AND attemptsUsed >= 1) undercounted badly: a field the chase never even managed to
  // point() at (still attemptsUsed 0) never registered as "given to the chase" even though it sat
  // in a batch the whole time, so chaseFillRate read 100% on a run where the chase filled 1 of
  // about 33 fields it actually saw.
  const enteredChase = new Set<string>();
  for (const c of funnel?.calls ?? [])
    if (c.kind === "chase") for (const id of c.fieldIds ?? []) enteredChase.add(id);

  // F5b (2026-09-25): cost comes from the ledger, not calls.jsonl -- the ledger reserves and
  // settles EVERY paid call (search, read, model) as it happens, so it is complete even when a
  // caller forgot to also log a call to calls.jsonl (the chase's own Exa searches/reads did,
  // until F5b's chase.ts/run.ts fix; a run recorded before that fix landed still has the gap in
  // its own calls.jsonl forever, which is exactly what the mismatch warning below is for).
  //
  // F5g (2026-09-25) landed the SAME day as a run already existed whose ledger.jsonl was itself
  // written by the old, buggy settleAtReserve call (a failed call settled at its padded
  // reservation even though the provider's real usage was known -- calls.jsonl has that real
  // number). ledger.ts's fix only changes how a FUTURE run's ledger is written; it cannot rewrite
  // an already-saved run's own ledger.jsonl (this tool never does, besides scorecard.json itself).
  // So the same correction is applied here, at read time, for a "failed_settled_at_reserve" entry
  // whose callId calls.jsonl also logged with real usage: prefer that number over the ledger's own
  // (possibly stale) actualUsd, exactly what settle() vs. settleAtReserve() decides at write time.
  const callsUsdByCallId = new Map<string, number>();
  for (const c of calls)
    callsUsdByCallId.set(c.callId, (callsUsdByCallId.get(c.callId) ?? 0) + c.usd);
  function ledgerActualUsd(e: LedgerEntry): number {
    if (e.status === "settled") return e.actualUsd ?? 0;
    if (e.status === "failed_settled_at_reserve") {
      const logged = callsUsdByCallId.get(e.callId);
      return logged !== undefined && logged > 0 ? logged : (e.actualUsd ?? e.reservedUsd);
    }
    if (e.status === "reserved") return e.reservedUsd; // the run stopped before this call settled
    return 0; // "refused" -- never sent, never committed
  }

  const usdByStage: Record<string, number> = {};
  for (const e of ledger) usdByStage[e.stage] = (usdByStage[e.stage] ?? 0) + ledgerActualUsd(e);
  const costPerFillByStage: Record<string, number> = {
    lap2a: twoAFills ? (usdByStage.lap2a ?? 0) / twoAFills : 0,
    chase: chaseFills ? (usdByStage.chase ?? 0) / chaseFills : 0,
  };

  const totalUsd = ledger.reduce((s, e) => s + ledgerActualUsd(e), 0);
  const byKind: Record<string, number> = {};
  for (const e of ledger) byKind[e.kind] = (byKind[e.kind] ?? 0) + ledgerActualUsd(e);
  const callsJsonlTotalUsd = calls.reduce((s, c) => s + c.usd, 0);
  const costMismatchUsd = Math.abs(callsJsonlTotalUsd - totalUsd);
  const costMismatchWarning =
    costMismatchUsd > 0.001
      ? `calls.jsonl totals $${callsJsonlTotalUsd.toFixed(4)} but the ledger settled $${totalUsd.toFixed(4)} (off by $${costMismatchUsd.toFixed(4)}) -- some call was reserved on the ledger but never logged to calls.jsonl, or vice versa`
      : null;
  const reservedVsActual: Record<string, { reservedUsd: number; actualUsd: number }> = {};
  for (const e of ledger) {
    const k = e.kind;
    reservedVsActual[k] ??= { reservedUsd: 0, actualUsd: 0 };
    reservedVsActual[k]!.reservedUsd += e.reservedUsd;
    reservedVsActual[k]!.actualUsd += e.actualUsd ?? 0;
  }
  const ledgerRefusalsByKind: Record<string, number> = {};
  for (const e of ledger)
    if (e.status === "refused")
      ledgerRefusalsByKind[e.kind] = (ledgerRefusalsByKind[e.kind] ?? 0) + 1;

  const msByKind: Record<string, number[]> = {};
  for (const c of calls) (msByKind[c.kind] ??= []).push(c.ms);
  const p50ByKind: Record<string, number> = {};
  const p90ByKind: Record<string, number> = {};
  const maxByKind: Record<string, number> = {};
  for (const [k, arr] of Object.entries(msByKind)) {
    const sorted = [...arr].sort((a, b) => a - b);
    p50ByKind[k] = percentile(sorted, 50);
    p90ByKind[k] = percentile(sorted, 90);
    maxByKind[k] = sorted[sorted.length - 1] ?? 0;
  }
  const goEvent = events.find((e) => e.kind === "go");
  // F5h (2026-09-25): only a settlement that actually carries a number counts as "the first
  // value" -- a value_settled event also fires for outcome "null" (the pointer offered nothing)
  // and "rejected" (offered but not accepted), neither of which puts a number in front of the
  // analyst. The 2026-09-25 live run's goToFirstValueMs read 83s from a null settlement; the
  // first real number (confirmed or amber) landed at 92s.
  const firstValue = events.find(
    (e) =>
      e.kind === "value_settled" &&
      (e.detail?.outcome === "confirmed" || e.detail?.outcome === "amber")
  );
  const lap1Done = events.find((e) => e.kind === "stage_end" && e.detail?.stage === "lap1");
  const doneEvent = events.find((e) => e.kind === "done");
  // Same bug class as F5h's first value (2026-09-25): the longest silence counts only settlements
  // the analyst sees -- a number (confirmed or amber) or a field closed as a final gap (run.ts logs
  // one "gap" settlement per field when it becomes final). Intermediate null and rejected picks
  // used to split a long wait into short ones. A run from before the "gap" settlement existed
  // counts its numbers only.
  const valueEvents = events.filter(
    (e) =>
      e.kind === "value_settled" &&
      ["confirmed", "amber", "gap"].includes(String(e.detail?.outcome))
  );
  let longestGap = 0;
  for (let i = 1; i < valueEvents.length; i++)
    longestGap = Math.max(longestGap, valueEvents[i]!.ms - valueEvents[i - 1]!.ms);

  const confirmedCount = fields.filter((f) => f.final === "confirmed").length;
  const acceptedOnRetryCount = fields.filter((f) => f.acceptedOnRetry).length;
  const finishLengthCount = calls.filter((c) => c.finish === "length").length;
  const hostCounts: Record<string, number> = {};
  for (const c of calls) if (c.host) hostCounts[c.host] = (hostCounts[c.host] ?? 0) + 1;
  const failoverCount = calls.filter(
    (c) => c.kind === "model" && c.model && !isPrimaryHost(c.model, c.host)
  ).length;

  // Re-pick "flag rate": funnel.json's own calls[kind="repick"] carry exactly the fieldIds that
  // were flagged (pointer.ts/run.ts send only rejected-at-lap1 fields to that call, §7 P7) --
  // results.json/FieldResult does not persist "was flagged" once a field moves past lap 1, so
  // this is the one place that count still exists.
  const repickFieldIds = new Set<string>();
  for (const c of funnel?.calls ?? [])
    if (c.kind === "repick") for (const p of c.picks) repickFieldIds.add(p.fieldId);
  const repickFlagRate = researched.length ? repickFieldIds.size / researched.length : 0;

  // Read-level shares (§10 "the readInFull, PDF ... and failed-read shares"): funnel.json's
  // reads[] only ever gets entries from lap1SearchAndRead (run.ts) -- 2a's own reads are logged
  // to calls.jsonl only, as one batched exa_read call, not per-URL -- so this covers lap-1 reads
  // only. A failed read is recorded with sourceId "" (run.ts never resolves a Source for it).
  const lap1Reads = funnel?.reads ?? [];
  const failedReads = lap1Reads.filter((r) => r.sourceId === "");
  const okReads = lap1Reads.filter((r) => r.sourceId !== "");
  const reads = {
    total: lap1Reads.length,
    failedShare: lap1Reads.length ? failedReads.length / lap1Reads.length : 0,
    pdfShare: okReads.length
      ? okReads.filter((r) => r.format === "pdf").length / okReads.length
      : 0,
    readInFullShare: okReads.length
      ? okReads.filter((r) => r.readInFull).length / okReads.length
      : 0,
  };

  // M2 and the table-row/PDF share of ACCEPTED values (§10): re-derives each accepted field's
  // own passage from the saved page text (pages/S<n>.txt), the same pure cut as the run itself,
  // and looks its source up in pages/index.json for format. "100% by construction, a miss is a
  // bug" (§10) -- sourceValueText was copied verbatim from the candidate at that passage, so a
  // miss here means the saved page text and/or passage id do not agree with what run.ts saw.
  const passageOf = makePassageLookup(runDir);
  let acChecked = 0,
    acM2Hits = 0,
    acTableRowHits = 0,
    acPdfHits = 0;
  const acM2MissFieldIds: string[] = [];
  for (const f of fields) {
    if (
      (f.final !== "confirmed" && f.final !== "amber") ||
      !f.passageId ||
      f.sourceValueText === undefined
    )
      continue;
    acChecked += 1;
    const passage = passageOf(f.passageId);
    if (passage && passage.text.includes(f.sourceValueText)) acM2Hits += 1;
    else acM2MissFieldIds.push(f.fieldId);
    if (passage?.kind === "table_row") acTableRowHits += 1;
    if (sourcesById.get(sourceIdOfPassage(f.passageId))?.format === "pdf") acPdfHits += 1;
  }
  const acceptedSource = {
    checked: acChecked,
    m2Hits: acM2Hits,
    m2MissFieldIds: acM2MissFieldIds,
    tableRowHits: acTableRowHits,
    pdfHits: acPdfHits,
  };

  // Gap reasons (§10 M7, partial): the LAST near-miss reason kept per gap field (run.ts keeps at
  // most the 3 most recent per field, results.json only the last) -- a real per-dimension,
  // per-attempt M7 breakdown (ambiguous vs mismatch, by dimension, across every rejected pick,
  // not just the final gap) would need CheckResult.dims recorded in funnel.json, which this step
  // does not add (flagged to the CTPO, §13.8). This is one proxy count: check.ts's reason
  // strings carry no dimension label, only free text with an embedded token/number
  // (`bound region 'EU-27' is not global`), so quoted tokens and numbers are blanked out to
  // collapse near-duplicate messages into the same bucket.
  const gapReasonCounts: Record<string, number> = {};
  for (const f of fields) {
    if (f.final === "gap" && f.nearest?.reason) {
      const key = f.nearest.reason.replace(/'[^']*'/g, "'…'").replace(/\d[\d.,]*/g, "#");
      gapReasonCounts[key] = (gapReasonCounts[key] ?? 0) + 1;
    }
  }

  let indicator = 0,
    indicatorTotal = 0,
    web = 0,
    webTotal = 0;
  for (const f of fields) {
    if (f.final === "not_researched" || !f.url) continue;
    const host = (() => {
      try {
        return new URL(f.url).host;
      } catch {
        return "";
      }
    })();
    const tier = tierForHost(host, registry);
    if (tier <= 2) {
      indicatorTotal += 1;
      if (f.final === "gap") indicator += 1;
    } else {
      webTotal += 1;
      if (f.final === "gap") web += 1;
    }
  }

  return {
    q: { overall: overallQ, byExhibit: qByExhibit },
    gapsAfterLap2: gaps.length,
    twoAFillRate: gapsGivenToTwoA ? twoAFills / gapsGivenToTwoA : 0,
    chaseFillRate: enteredChase.size ? chaseFills / enteredChase.size : 0,
    costPerFillByStage,
    cost: {
      totalUsd,
      perResearchedValueUsd: researched.length ? totalUsd / researched.length : 0,
      byKind,
      reservedVsActual,
      ledgerRefusalsByKind,
      callsJsonlTotalUsd,
      mismatchWarning: costMismatchWarning,
    },
    latency: {
      p50ByKind,
      p90ByKind,
      maxByKind,
      goToFirstValueMs: goEvent && firstValue ? firstValue.ms - goEvent.ms : null,
      goToLap1DoneMs: goEvent && lap1Done ? lap1Done.ms - goEvent.ms : null,
      goToSectionFilledMs: goEvent && doneEvent ? doneEvent.ms - goEvent.ms : null,
      longestGapBetweenValueEventsMs: longestGap,
    },
    quality: {
      m1: researched.length ? confirmedCount / researched.length : 0,
      m1r: researched.length ? acceptedOnRetryCount / researched.length : 0,
      finishLengthCount,
      hostCounts,
      failoverCount,
      repickFlagRate,
      reads,
      acceptedSource,
      gapReasonCounts,
    },
    qBySourceClass: {
      indicator: indicatorTotal ? indicator / indicatorTotal : 0,
      web: webTotal ? web / webTotal : 0,
      indicatorCount: indicatorTotal,
      webCount: webTotal,
    },
    ...(funnel?.chase ? { chaseNote: funnel.chase } : {}),
    ...(funnel?.replayOf ? { replayOf: funnel.replayOf } : {}),
  };
}

export function printScorecard(sc: Scorecard): void {
  console.log(
    `probe0 score: q overall ${(sc.q.overall * 100).toFixed(1)}% (${sc.gapsAfterLap2} gaps)`
  );
  if (sc.replayOf) console.log(`  replay of: ${sc.replayOf}`);
  if (sc.chaseNote) console.log(`  chase: ${sc.chaseNote}`);
  console.log(`  q by exhibit: ${JSON.stringify(sc.q.byExhibit)}`);
  console.log(
    `  2a fill rate ${(sc.twoAFillRate * 100).toFixed(1)}%; chase fill rate ${(sc.chaseFillRate * 100).toFixed(1)}%`
  );
  console.log(
    `  cost total $${sc.cost.totalUsd.toFixed(4)} (ledger); calls.jsonl totals $${sc.cost.callsJsonlTotalUsd.toFixed(4)}; per researched value $${sc.cost.perResearchedValueUsd.toFixed(4)}`
  );
  if (sc.cost.mismatchWarning) console.log(`  WARNING: ${sc.cost.mismatchWarning}`);
  console.log(
    `  M1 (confirmed/Found) ${(sc.quality.m1 * 100).toFixed(1)}%; M1r (accepted on retry) ${(sc.quality.m1r * 100).toFixed(1)}%`
  );
  const ac = sc.quality.acceptedSource;
  console.log(
    `  M2 (number found in its passage) ${ac.checked ? ((ac.m2Hits / ac.checked) * 100).toFixed(1) : "n/a"}% of ${ac.checked} checked` +
      (ac.m2MissFieldIds.length ? ` -- MISS: ${ac.m2MissFieldIds.join(", ")}` : "")
  );
  console.log(
    `  re-pick flag rate ${(sc.quality.repickFlagRate * 100).toFixed(1)}%; failovers ${sc.quality.failoverCount}; finish=length ${sc.quality.finishLengthCount}`
  );
  printLatency(sc.latency);
}

// F5h (2026-09-25): the CLI printed p50/p90/max per call kind and the three go-to-X figures
// nowhere at all -- score.ts computed them but only ever wrote them to scorecard.json. Prints
// each go-to-X figure against its own §10 bar (first value <= 2 min, section filled <= 10 min,
// longest silence between value events <= 60 s), then p50/p90/max per call kind.
const FIRST_VALUE_BAR_MS = 2 * 60_000;
const SECTION_FILLED_BAR_MS = 10 * 60_000;
const LONGEST_GAP_BAR_MS = 60_000;
function fmtMs(ms: number | null): string {
  return ms === null ? "n/a" : `${(ms / 1000).toFixed(1)}s`;
}
function withinBar(ms: number | null, barMs: number): string {
  return ms === null ? "" : ms <= barMs ? " (within bar)" : " (OVER BAR)";
}
function printLatency(latency: Scorecard["latency"]): void {
  console.log(
    `  latency: first value ${fmtMs(latency.goToFirstValueMs)}${withinBar(latency.goToFirstValueMs, FIRST_VALUE_BAR_MS)} (bar <= 2 min); ` +
      `section filled ${fmtMs(latency.goToSectionFilledMs)}${withinBar(latency.goToSectionFilledMs, SECTION_FILLED_BAR_MS)} (bar <= 10 min); ` +
      `longest silence between values ${fmtMs(latency.longestGapBetweenValueEventsMs)}${withinBar(latency.longestGapBetweenValueEventsMs, LONGEST_GAP_BAR_MS)} (bar <= 60 s)`
  );
  console.log(`  go -> lap 1 done ${fmtMs(latency.goToLap1DoneMs)}`);
  const kinds = new Set([
    ...Object.keys(latency.p50ByKind),
    ...Object.keys(latency.p90ByKind),
    ...Object.keys(latency.maxByKind),
  ]);
  for (const kind of kinds) {
    console.log(
      `  ${kind}: p50 ${fmtMs(latency.p50ByKind[kind] ?? null)}, p90 ${fmtMs(latency.p90ByKind[kind] ?? null)}, max ${fmtMs(latency.maxByKind[kind] ?? null)}`
    );
  }
}
