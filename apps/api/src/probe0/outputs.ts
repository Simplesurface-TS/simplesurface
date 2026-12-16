// P9 outputs (PROBE-0-BRIEF-2026-09-24.md §7 "P9. Outputs", §12 step 9). Written even when the
// run stops early (§7 "Stops for the whole run") or a stage throws (§2.5 "The seam" item 5) --
// runPipeline calls writeResults/writeFunnel/writeLedger/writePagesIndex right after its own
// try/catch, not just on a clean finish. calls.jsonl is CallLog's own job (calllog.ts, already
// appends as it happens); pages/ is PageStore's own job (pages.ts, given an outDir); this file
// covers everything else: results.json, funnel.json, events.jsonl, ledger.jsonl.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { FieldResult, LedgerEntry, Source } from "./types.js";
import type { Ledger } from "./ledger.js";

/** One line per notable moment, an ms timestamp from Go (§7: "Go, each search/read done, each
 *  value settled (confirmed, amber, gap), each stage end, done"). */
export type EventEntry = { ms: number; at: string; kind: string; detail?: Record<string, unknown> };

export class EventLog {
  private readonly t0: number;
  private readonly filePath: string | null;
  private readonly _entries: EventEntry[] = [];

  /** `onAppend` (run.ts's sink seam, §2.5 item 2): called with every entry right after it is
   *  appended, so a caller watching a live run sees the same events in the same order this file
   *  gets. Optional and additive -- with none given, behaviour is exactly as before. */
  constructor(
    filePath: string | null = null,
    now: () => number = Date.now,
    onAppend?: (e: EventEntry) => void
  ) {
    this.now = now;
    this.t0 = now();
    this.filePath = filePath;
    this.onAppend = onAppend;
    if (filePath) {
      mkdirSync(dirname(filePath), { recursive: true });
      writeFileSync(filePath, "");
    }
  }
  private readonly now: () => number;
  private readonly onAppend?: (e: EventEntry) => void;

  log(kind: string, detail?: Record<string, unknown>): EventEntry {
    const entry: EventEntry = {
      ms: this.now() - this.t0,
      at: new Date().toISOString(),
      kind,
      ...(detail ? { detail } : {}),
    };
    this._entries.push(entry);
    if (this.filePath) appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`);
    this.onAppend?.(entry);
    return entry;
  }
  get entries(): readonly EventEntry[] {
    return this._entries;
  }
}

export type FunnelSearchLine = {
  query: string;
  target: string;
  stage: "lap1";
  results: { url: string; rank: number }[];
};
export type FunnelReadLine = {
  url: string;
  sourceId: string;
  readInFull: boolean;
  format: "html" | "pdf";
  candidates: number;
  ms: number;
};
/** One model-facing call and exactly what it showed (measurement, 2026-09-25): `passageIds` are
 *  the passages the model saw -- for "chase", the union of every read() in the batch (all of them
 *  reach the model now that the last round is point-only) -- and `fieldIds` the fields the call
 *  served. `skipped` = no call was made because nothing in the store could be accepted (rank.ts).
 *  audit.ts's M15 "shown" is read from these lines, never re-derived by re-ranking. */
export type FunnelCallLine = {
  kind: "pointer" | "repick" | "lap2a" | "chase";
  callId: string;
  passageIds: string[];
  picks: { fieldId: string; candidateId: string | null }[];
  fieldIds?: string[];
  skipped?: boolean;
};

/** chase.jsonl: one line per chase tool call (round, tool, args, and the ids it returned).
 *  `at`/`ms` (F5f, 2026-09-25): this step's own real start time and duration -- chase.jsonl
 *  carried no timing at all before. */
export type ChaseLogLine = {
  batchId: string;
  round: number;
  tool: string;
  args: unknown;
  resultIds: string[];
  result: string;
  at: string;
  ms: number;
};

export function startChaseLog(runDir: string): void {
  writeFileSync(join(runDir, "chase.jsonl"), "");
}
export function appendChaseLog(runDir: string, line: ChaseLogLine): void {
  appendFileSync(join(runDir, "chase.jsonl"), `${JSON.stringify(line)}\n`);
}
export type FunnelFieldLine = { fieldId: string; lostAt: string | null; filledAt: string | null };
export type Funnel = {
  searches: FunnelSearchLine[];
  reads: FunnelReadLine[];
  calls: FunnelCallLine[];
  fields: FunnelFieldLine[];
  stageCounts: { lap1Gaps: number; twoAFills: number; chaseFills: number; gapsLeft: number };
  ledgerRefusalsByKind: Record<string, number>;
  /** Set only by a `run --replay` run (run.ts): the chase stage's searches are model-written, so
   *  a saved run never has them to replay -- the run stops after lap 2a instead. score.ts prints
   *  this line as-is. */
  chase?: string;
  /** Set only by a `run --replay` run: the saved run folder its lap-1/2a pages came from. */
  replayOf?: string;
};

export function writeResults(
  runDir: string,
  input: {
    planId?: string;
    planAsOf: string;
    mode: "dry" | "live";
    capUsd: number;
    fields: FieldResult[];
    replayOf?: string;
  }
): void {
  const totalsByFinal: Record<string, number> = {};
  const totalsByFilledAt: Record<string, number> = {};
  for (const f of input.fields) {
    totalsByFinal[f.final] = (totalsByFinal[f.final] ?? 0) + 1;
    const key = f.filledAt ?? "none";
    totalsByFilledAt[key] = (totalsByFilledAt[key] ?? 0) + 1;
  }
  const out = {
    // Which plan ran (plan.ts): score/audit-pack/audit-merge read it back (planIdForRun).
    ...(input.planId ? { planId: input.planId } : {}),
    planVersion: input.planAsOf,
    mode: input.mode,
    capUsd: input.capUsd,
    ...(input.replayOf ? { replayOf: input.replayOf } : {}),
    fields: input.fields,
    totalsByFinal,
    totalsByFilledAt,
  };
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, "results.json"), JSON.stringify(out, null, 2));
}

export function writeFunnel(runDir: string, funnel: Funnel): void {
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, "funnel.json"), JSON.stringify(funnel, null, 2));
}

export function writeLedger(runDir: string, ledger: Ledger): void {
  mkdirSync(runDir, { recursive: true });
  const lines = ledger.entries.map((e: LedgerEntry) => JSON.stringify(e)).join("\n");
  writeFileSync(join(runDir, "ledger.jsonl"), lines ? `${lines}\n` : "");
}

/** pages/index.json: every Source's own metadata (§7 P4's "pages/index.json"), the one thing
 *  audit.ts (a later, separate CLI invocation with no in-memory PageStore) needs to look a saved
 *  page's title/url/date back up by source id. pages/S<n>.txt (the text itself) is PageStore's
 *  own job already. */
export function writePagesIndex(runDir: string, sources: readonly Source[]): void {
  const dir = join(runDir, "pages");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "index.json"), JSON.stringify(sources, null, 2));
}
