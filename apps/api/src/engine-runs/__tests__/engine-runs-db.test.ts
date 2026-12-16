// DB-backed integration tests for the engine-runs Round-1 pieces that actually touch Postgres:
// DbSink's real inserts/updates against migration 0112's tables, the reap/budget I/O wrappers,
// and (Round 1b) the executeEngineRun end-to-end dry run -- the real-DB counterpart of
// execute.test.ts's fake-DB version, per scope-doc §4 Round 1 "done when a dry run's database
// rows reproduce its folder's results.json and scorecard.json". Skipped (describe.runIf) when no
// Postgres is provisioned -- same convention as
// apps/api/src/routes/admin/__tests__/plan-label-coherence-db.test.ts. The pure decision logic
// each wrapper calls (reapVerdict, computeBudgetDecision, chargedUsd, budgetLimitUsd) is already
// covered with no DB in reap.test.ts / budget.test.ts / db-sink.test.ts; this file exists to
// prove the real schema + real drizzle queries agree with that logic.
//
// Requires DATABASE_URL (+ MIGRATIONS_DATABASE_URL) pointed at a Postgres with migration 0112
// applied -- e.g. the CI job (.github/workflows/ci.yml), which runs `pnpm db:migrate` before
// `pnpm test`. No local Postgres was available while writing this file (no .env, Docker Desktop
// not running), so these were NOT run locally -- CI is the first place they execute. Per
// instructions: not faking a pass here.
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { eq } from "drizzle-orm";
import type { Database } from "../../db/index.js";
import { engineRunEvents, engineRuns } from "../../db/schema.js";
import { installDryWire, uninstallDryWire } from "../../probe0/dry/wire.js";
import type { FieldResult } from "../../probe0/types.js";
import { DbSink } from "../db-sink.js";
import { executeEngineRun } from "../execute.js";
import { HEARTBEAT_STALE_MS, QUEUED_STALE_MS, reapStaleRuns } from "../reap.js";
import { checkBudgetAtGo } from "../budget.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

const TERMINAL_OUTCOMES = new Set(["confirmed", "amber", "gap"]);

/** Mirrors execute.test.ts's own foldValueSettled -- kept as a separate small copy here rather
 *  than a shared test util, since this file's fixtures/lifecycle are otherwise independent. See
 *  that file's header for the row shape this unwraps (row.detail = {kind, detail: {fieldId,
 *  outcome, value?, unit?, currency?}}). */
function foldValueSettled(
  rows: { kind: string; detail: Record<string, unknown> }[]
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

describe.runIf(RUN)("engine-runs — DB-backed (CI Postgres only)", () => {
  // Fixture ids namespaced 'eeee' (engine-runs) so they sort distinctly and never collide with
  // other suites' fixtures.
  const runA = "00000000-0000-0000-eeee-00000000000a"; // stale-heartbeat running run
  const runB = "00000000-0000-0000-eeee-00000000000b"; // stale-queued run
  const runC = "00000000-0000-0000-eeee-00000000000c"; // healthy running run, untouched by reap
  const runD = "00000000-0000-0000-eeee-00000000000d"; // db-sink target
  const runE = "00000000-0000-0000-eeee-00000000000e"; // budget: done, clean spend
  const runF = "00000000-0000-0000-eeee-00000000000f"; // budget: failed, charged at full cap
  const runG = "00000000-0000-0000-eeee-000000000010"; // executeEngineRun end-to-end dry run
  const allIds = [runA, runB, runC, runD, runE, runF, runG];

  let migrator: ReturnType<typeof postgres>;
  let lockConn: ReturnType<typeof postgres>;
  let db: Database;
  let staleHeartbeatAt: string;
  let staleCreatedAt: string;

  beforeAll(async () => {
    // Migration 0112 allows one queued/running engine run at a time, and vitest runs test files in
    // parallel: both engine-runs DB suites hold this advisory lock for their whole run, on a
    // connection of its own (the fixture pool closes when idle, which would drop a session lock).
    lockConn = postgres(MIGRATOR_URL!, { max: 1 });
    await lockConn`SELECT pg_advisory_lock(8112)`;
    migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
    db = drizzle(migrator) as unknown as Database;

    const now = Date.now();
    const staleHeartbeat = new Date(now - HEARTBEAT_STALE_MS - 5_000);
    const staleCreated = new Date(now - QUEUED_STALE_MS - 5_000);

    // Only finished runs up front; each test that needs a queued or running row adds its own and
    // leaves it finished or deleted, since 0112 allows one active run at a time.
    await migrator`
      INSERT INTO engine_runs (id, plan_id, status, cap_usd, spent_usd, created_at, heartbeat_at) VALUES
        (${runE}, 'section-a', 'done', 1.0000, 0.3850, now(), now()),
        (${runF}, 'section-a', 'failed', 1.0000, 0.0200, now(), now())
    `;
    // ISO strings: drizzle(migrator) swaps this client's timestamp serializer for a pass-through, so a raw Date fails.
    staleHeartbeatAt = staleHeartbeat.toISOString();
    staleCreatedAt = staleCreated.toISOString();
  });

  afterAll(async () => {
    await migrator`DELETE FROM engine_runs WHERE id = ANY(${allIds})`;
    await migrator.end();
    await lockConn`SELECT pg_advisory_unlock(8112)`;
    await lockConn.end();
  });

  it("reapStaleRuns interrupts a running run with a stale heartbeat", async () => {
    await migrator`INSERT INTO engine_runs (id, plan_id, status, cap_usd, spent_usd, created_at, heartbeat_at) VALUES (${runA}, 'section-a', 'running', 1.0000, 0.1000, now(), ${staleHeartbeatAt})`;
    await reapStaleRuns(db);
    const [row] = await db.select().from(engineRuns).where(eq(engineRuns.id, runA));
    expect(row.status).toBe("interrupted");
    expect(row.stopReason).toMatch(/heartbeat stale/);
  });

  it("reapStaleRuns fails a run queued past QUEUED_STALE_MS with no job claim", async () => {
    await migrator`INSERT INTO engine_runs (id, plan_id, status, cap_usd, spent_usd, created_at, heartbeat_at) VALUES (${runB}, 'section-a', 'queued', 1.0000, 0, ${staleCreatedAt}, NULL)`;
    await reapStaleRuns(db);
    const [row] = await db.select().from(engineRuns).where(eq(engineRuns.id, runB));
    expect(row.status).toBe("failed");
    expect(row.stopReason).toBe("job did not start");
  });

  it("reapStaleRuns leaves a healthy running run alone", async () => {
    await migrator`INSERT INTO engine_runs (id, plan_id, status, cap_usd, spent_usd, created_at, heartbeat_at) VALUES (${runC}, 'section-a', 'running', 1.0000, 0.2000, now(), now())`;
    await reapStaleRuns(db);
    const [row] = await db.select().from(engineRuns).where(eq(engineRuns.id, runC));
    expect(row.status).toBe("running");
    await migrator`DELETE FROM engine_runs WHERE id = ${runC}`;
  });

  it("DbSink writes events and calls to engine_run_events in order, and persists spent_usd", async () => {
    await migrator`INSERT INTO engine_runs (id, plan_id, status, cap_usd, spent_usd, created_at, heartbeat_at) VALUES (${runD}, 'section-a', 'running', 1.0000, 0, now(), now())`;
    const sink = new DbSink(db, runD);
    sink.event({ ms: 0, at: new Date().toISOString(), kind: "go" });
    sink.call({
      callId: "t:search:1",
      seq: 1,
      mode: "dry",
      stage: "lap1",
      kind: "exa_search",
      host: "example.com",
      startedAt: new Date().toISOString(),
      ms: 20,
      usd: 0.015,
      usdSource: "exa_costDollars",
      attempts: 1,
      reservedUsd: 0.015,
    });
    await sink.flushOnce();

    const rows = await db.select().from(engineRunEvents).where(eq(engineRunEvents.runId, runD));
    expect(rows).toHaveLength(2);
    const bySeq = [...rows].sort((a, b) => a.seq - b.seq);
    expect(bySeq.map((r) => r.kind)).toEqual(["event", "call"]);

    const [run] = await db.select().from(engineRuns).where(eq(engineRuns.id, runD));
    expect(Number(run.spentUsd)).toBeCloseTo(0.015);

    await sink.heartbeatOnce();
    const [afterBeat] = await db.select().from(engineRuns).where(eq(engineRuns.id, runD));
    expect(afterBeat.heartbeatAt).not.toBeNull();
  });

  it("DbSink.shouldStop() sees a Stop request written directly to the row", async () => {
    const sink = new DbSink(db, runD);
    await migrator`UPDATE engine_runs SET stop_requested_at = now() WHERE id = ${runD}`;
    expect(sink.shouldStop()).toBeNull(); // not polled yet
    await sink.heartbeatOnce();
    expect(sink.shouldStop()).toBe("cancelled");
    await migrator`UPDATE engine_runs SET status = 'cancelled', finished_at = now() WHERE id = ${runD}`;
  });

  it("checkBudgetAtGo charges a done run at its recorded spend and a failed run at its full cap", async () => {
    const decision = await checkBudgetAtGo(db, { ENGINE_RUNS_BUDGET_USD: "5" });
    // runE (done, 0.385) + runF (failed, charged at cap 1.0) are guaranteed to be counted;
    // other fixture rows may also land in "this month" depending on wall-clock timing, so assert
    // a lower bound rather than an exact total.
    expect(decision.spentThisMonthUsd).toBeGreaterThanOrEqual(0.385 + 1.0 - 1e-9);
    expect(decision.budgetUsd).toBe(5);
  });

  it("executeEngineRun (dry, real DB): engine_runs + engine_run_events reproduce results.json and scorecard.json", async () => {
    await migrator`INSERT INTO engine_runs (id, plan_id, status, cap_usd, spent_usd, created_at, heartbeat_at) VALUES (${runG}, 'section-a', 'queued', 1.5000, 0, now(), NULL)`;
    installDryWire();
    try {
      const sink = new DbSink(db, runG);
      await executeEngineRun(db, {
        runId: runG,
        planId: "section-a",
        capUsd: 1.5,
        sink,
        mode: "dry",
      });
    } finally {
      uninstallDryWire();
    }

    const [row] = await db.select().from(engineRuns).where(eq(engineRuns.id, runG));
    expect(row.status).toBe("done");
    expect(row.error).toBeNull();
    const results = row.results as { fields: FieldResult[] };
    expect(results.fields).toHaveLength(45);
    expect(row.scorecard).toBeTruthy();

    const eventRows = await db
      .select()
      .from(engineRunEvents)
      .where(eq(engineRunEvents.runId, runG));
    const seqs = eventRows.map((r) => r.seq).sort((a, b) => a - b);
    expect(new Set(seqs).size).toBe(seqs.length); // no duplicate seq
    expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, i) => i)); // 0..n-1, no gaps

    const folded = foldValueSettled(
      eventRows.map((r) => ({ kind: r.kind, detail: r.detail as Record<string, unknown> }))
    );
    for (const fr of results.fields) {
      const f = folded.get(fr.fieldId) ?? { final: "not_researched" };
      expect(f.final, `field ${fr.fieldId}`).toBe(fr.final);
      if (fr.final === "confirmed" || fr.final === "amber") {
        expect(f.value, `field ${fr.fieldId} value`).toBe(fr.value);
      }
    }
  }, 30_000);
});
