// End-to-end test through executeEngineRun (STAGING-LIVE-RUNS-SCOPE-2026-09-25.md §4 Round 1
// "done when"), the no-DB variant: a real dry run of the real section-a plan (installDryWire()
// fakes only the network, exactly like probe0/__tests__/run.test.ts), driven through
// executeEngineRun with a real DbSink pointed at a fake of the tiny slice of the Drizzle query
// builder db-sink.ts/execute.ts actually call -- no Postgres needed to prove the whole path
// (guards -> runPipeline -> scorecard -> final row) agrees with itself. The DB-backed variant
// (real Postgres, CI only) lives in engine-runs-db.test.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { installDryWire, uninstallDryWire } from "../../probe0/dry/wire.js";
import type { FieldResult } from "../../probe0/types.js";
import type { Database } from "../../db/index.js";
import { DbSink } from "../db-sink.js";
import { executeEngineRun } from "../execute.js";

type Row = Record<string, unknown>;
type EventRow = { seq: number; ms: number; kind: string; detail: Record<string, unknown> };

/** A fake DB exposing only the chain shapes db-sink.ts/execute.ts actually call, backed by one
 *  in-memory `engine_runs` row (merged on every `.update().set()`) and an array standing in for
 *  `engine_run_events` (appended on every `.insert().values()`). There is only ever one row in
 *  play in this test, so the `.where()` clause's actual condition is never inspected -- every
 *  write applies to that one row, same as it would against a real single-row filter. */
function makeFakeDb(initialRow: Row) {
  let row: Row = { ...initialRow };
  const eventRows: EventRow[] = [];
  const db = {
    update: (_table: unknown) => ({
      set: (values: Row) => ({
        where: async (_cond: unknown) => {
          row = { ...row, ...values };
        },
      }),
    }),
    insert: (_table: unknown) => ({
      values: async (rows: EventRow[]) => {
        eventRows.push(...rows);
      },
    }),
    select: (_cols: unknown) => ({
      from: (_table: unknown) => ({
        where: (_cond: unknown) => ({
          limit: async (_n: number) => [row],
        }),
      }),
    }),
  };
  return { db: db as unknown as Database, getRow: () => row, getEventRows: () => eventRows };
}

const TERMINAL_OUTCOMES = new Set(["confirmed", "amber", "gap"]);

/** Folds the sink's own event rows down to one final {final, value, unit, currency} per field --
 *  the same reduction the future web page's foldRun() will do (apps/web/lib/engine-runs.ts,
 *  Round 2), done here just enough to prove the sink carries everything results.json has. Only
 *  `value_settled` events with a terminal outcome (confirmed/amber/gap) finalize a field; any
 *  other outcome (null/rejected, logged at lap1/repick/lap2a while a field is still in play) is
 *  transient and ignored, exactly as run.ts's own results.json construction does. */
function foldValueSettled(
  rows: EventRow[]
): Map<string, { final: string; value?: number; unit?: string; currency?: string }> {
  const byField = new Map<
    string,
    { final: string; value?: number; unit?: string; currency?: string }
  >();
  for (const row of rows) {
    if (row.kind !== "event") continue;
    const outer = row.detail as { kind?: string; detail?: Record<string, unknown> };
    if (outer.kind !== "value_settled" || !outer.detail) continue;
    const d = outer.detail as {
      fieldId: string;
      outcome: string;
      value?: number;
      unit?: string;
      currency?: string;
    };
    if (!TERMINAL_OUTCOMES.has(d.outcome)) continue;
    byField.set(d.fieldId, {
      final: d.outcome,
      value: d.value,
      unit: d.unit,
      currency: d.currency,
    });
  }
  return byField;
}

describe("executeEngineRun — end-to-end dry run (no DB)", () => {
  const runId = "test-run-e2e-1";
  let row: Row;
  let eventRows: EventRow[];
  let resultsFields: FieldResult[];

  beforeAll(async () => {
    installDryWire();
    const fake = makeFakeDb({
      id: runId,
      planId: "section-a",
      status: "queued",
      capUsd: "1.5000",
      spentUsd: "0.0000",
    });
    const sink = new DbSink(fake.db, runId);
    await executeEngineRun(fake.db, { runId, planId: "section-a", capUsd: 1.5, sink, mode: "dry" });
    row = fake.getRow();
    eventRows = fake.getEventRows();
    resultsFields = (row.results as { fields: FieldResult[] }).fields;
  });
  afterAll(() => {
    uninstallDryWire();
  });

  it("finishes cleanly and writes results/scorecard/status to the row", () => {
    expect(row.status).toBe("done");
    expect(row.stopReason).toBeNull();
    expect(row.error).toBeNull();
    expect(row.results).toBeTruthy();
    expect(row.scorecard).toBeTruthy();
    expect(row.finishedAt).toBeInstanceOf(Date);
  });

  it("recorded the plan's full 45 fields", () => {
    expect(resultsFields).toHaveLength(45);
  });

  it("assigns seq in order with no gaps, across every event and call the run produced", () => {
    expect(eventRows.length).toBeGreaterThan(45); // at least one value_settled per field, plus go/done/etc
    const seqs = eventRows.map((r) => r.seq);
    expect(seqs).toEqual(seqs.slice().sort((a, b) => a - b)); // already in ascending order
    expect(new Set(seqs).size).toBe(seqs.length); // no duplicates
    expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, i) => i)); // 0..n-1, no gaps
  });

  it("folding the sink's value_settled events reproduces results.json's 45 final values", () => {
    const folded = foldValueSettled(eventRows);
    for (const fr of resultsFields) {
      const f = folded.get(fr.fieldId) ?? { final: "not_researched" };
      expect(f.final, `field ${fr.fieldId}`).toBe(fr.final);
      if (fr.final === "confirmed" || fr.final === "amber") {
        expect(f.value, `field ${fr.fieldId} value`).toBe(fr.value);
        expect(f.unit, `field ${fr.fieldId} unit`).toBe(fr.unit);
        expect(f.currency, `field ${fr.fieldId} currency`).toBe(fr.currency);
      }
    }
  });

  it("persists the running total spend the sink accumulated", () => {
    expect(Number(row.spentUsd)).toBeGreaterThanOrEqual(0);
    expect(Number.isNaN(Number(row.spentUsd))).toBe(false);
  });
});

describe("executeEngineRun — a sink Stop ends the run as cancelled", () => {
  it("stops at the very next check and records status cancelled", async () => {
    installDryWire();
    try {
      const runId = "test-run-e2e-cancelled";
      const fake = makeFakeDb({
        id: runId,
        planId: "section-a",
        status: "queued",
        capUsd: "1.0000",
        spentUsd: "0",
      });
      const sink = new DbSink(fake.db, runId);
      sink.forceStop("cancelled"); // shouldStop() now returns "cancelled" from the very first check

      await executeEngineRun(fake.db, {
        runId,
        planId: "section-a",
        capUsd: 1.0,
        sink,
        mode: "dry",
      });

      const row = fake.getRow();
      expect(row.status).toBe("cancelled");
      expect(row.stopReason).toBe("cancelled");
      // A run stopped at the first check still writes real (if mostly empty/gap) results and a
      // scorecard -- the try/finally "outputs always written" fix (§2.5 seam item 5).
      expect(row.results).toBeTruthy();
      expect(row.scorecard).toBeTruthy();
    } finally {
      uninstallDryWire();
    }
  });
});
