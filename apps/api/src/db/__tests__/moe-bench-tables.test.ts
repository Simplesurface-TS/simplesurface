// Migration 0119 — moe_run_steps + moe_bench_results (the Moe bench's turn record and results).
//
// Admin-only tables (same posture as engine_runs, 0112): RLS enabled + forced, no policy, so the
// runtime role (blitz_api_app, NOBYPASSRLS) sees and writes nothing; the migrator (BYPASSRLS, what
// adminDb connects as) reads and writes. DB-backed: skipped without DATABASE_URL, runs in CI's
// db-tests job. Two connections: migrator (max 1) seeds and asserts, runtime (max 2) is the
// attacker.
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { TRACE_STEP_KINDS } from "@simplesurface/shared";
import { pgErrorCode } from "../pg-error.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("moe_run_steps + moe_bench_results — admin-only tables (0119)", () => {
  const orgId = "00000000-0000-0000-bbbb-000000000001";
  const userId = "00000000-0000-0000-bbbb-000000000002";
  const wsId = "00000000-0000-0000-bbbb-000000000003";
  const runId = "00000000-0000-0000-bbbb-000000000004";
  const roundId = "00000000-0000-0000-bbbb-000000000005";

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;

  const insertStep = (seq: number, kind = "note") =>
    migrator`
      INSERT INTO moe_run_steps (run_id, round_id, workspace_id, seq, kind, label, started_at)
      VALUES (${runId}, ${roundId}, ${wsId}, ${seq}, ${kind}, 'x', now())`;

  async function codeOf(fn: () => PromiseLike<unknown>): Promise<string | undefined> {
    try {
      await fn();
    } catch (err) {
      return pgErrorCode(err);
    }
    return undefined;
  }

  beforeAll(async () => {
    migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
    runtime = postgres(RUNTIME_URL!, { max: 2, idle_timeout: 5 });
    await migrator`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_bbbb1', 'Org bench')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${userId}, 'bench@rls.test', 'Bench', 'clerk_u_bbbb2')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'bench x', ${userId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO moe_runs (id, workspace_id, user_id, title) VALUES (${runId}, ${wsId}, ${userId}, 'bench run')
      ON CONFLICT (id) DO NOTHING`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM moe_bench_results WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM moe_runs WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspaces WHERE id = ${wsId}`;
    await migrator`DELETE FROM users WHERE id = ${userId}`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await migrator.end();
    await runtime.end();
  });

  it("the admin (migrator) role inserts and selects a step", async () => {
    await insertStep(1, "gate");
    const rows = await migrator`
      SELECT seq, kind, usd::text AS usd FROM moe_run_steps WHERE run_id = ${runId}`;
    expect(rows.map((r) => [r.seq, r.kind, r.usd])).toEqual([[1, "gate", "0.000000"]]);
  });

  it("a duplicate (run_id, round_id, seq) is ignored by ON CONFLICT DO NOTHING and rejected without it", async () => {
    await migrator`
      INSERT INTO moe_run_steps (run_id, round_id, workspace_id, seq, kind, label, started_at)
      VALUES (${runId}, ${roundId}, ${wsId}, 1, 'gate', 'again', now())
      ON CONFLICT DO NOTHING`;
    const [counted] = await migrator`
      SELECT count(*)::int AS n FROM moe_run_steps WHERE run_id = ${runId} AND seq = 1`;
    expect(counted!.n).toBe(1);
    expect(await codeOf(() => insertStep(1, "gate"))).toBe("23505");
  });

  it("rejects a kind outside the trace-step list, and accepts every listed kind", async () => {
    expect(await codeOf(() => insertStep(900, "nonsense"))).toBe("23514");
    for (const [i, kind] of TRACE_STEP_KINDS.entries()) {
      await insertStep(1000 + i, kind);
    }
    const [counted] = await migrator`
      SELECT count(*)::int AS n FROM moe_run_steps WHERE run_id = ${runId} AND seq >= 1000`;
    expect(counted!.n).toBe(TRACE_STEP_KINDS.length);
  });

  it("the runtime role sees nothing and can write nothing on either table", async () => {
    const steps = (await runtime`
      SELECT count(*)::int AS n FROM moe_run_steps`) as unknown as Array<{ n: number }>;
    expect(steps[0]!.n).toBe(0);
    const results = (await runtime`
      SELECT count(*)::int AS n FROM moe_bench_results`) as unknown as Array<{ n: number }>;
    expect(results[0]!.n).toBe(0);

    const stepsCode = await codeOf(
      () => runtime`
        INSERT INTO moe_run_steps (run_id, round_id, workspace_id, seq, kind, label, started_at)
        VALUES (${runId}, ${roundId}, ${wsId}, 5000, 'note', 'x', now())`
    );
    // 42501 = insufficient privilege / RLS WITH CHECK violation.
    expect(stepsCode).toBe("42501");

    const resultsCode = await codeOf(
      () => runtime`
        INSERT INTO moe_bench_results
          (batch_id, set_id, set_version, case_id, turn_index, run_id, round_id, workspace_id, passed)
        VALUES (${roundId}, 'core', 1, 'c', 0, ${runId}, ${roundId}, ${wsId}, true)`
    );
    expect(resultsCode).toBe("42501");
  });

  it("steps cascade away with their run; results do not (no FK to runs)", async () => {
    const runId2 = "00000000-0000-0000-bbbb-000000000014";
    const round2 = "00000000-0000-0000-bbbb-000000000015";
    await migrator`
      INSERT INTO moe_runs (id, workspace_id, user_id, title)
      VALUES (${runId2}, ${wsId}, ${userId}, 'bench run 2')`;
    await migrator`
      INSERT INTO moe_run_steps (run_id, round_id, workspace_id, seq, kind, label, started_at)
      VALUES (${runId2}, ${round2}, ${wsId}, 1, 'note', 'x', now())`;
    await migrator`
      INSERT INTO moe_bench_results
        (batch_id, set_id, set_version, case_id, turn_index, run_id, round_id, workspace_id, passed)
      VALUES (${round2}, 'core', 1, 'c', 0, ${runId2}, ${round2}, ${wsId}, true)`;

    await migrator`DELETE FROM moe_runs WHERE id = ${runId2}`;

    const [steps] = await migrator`
      SELECT count(*)::int AS n FROM moe_run_steps WHERE run_id = ${runId2}`;
    const [results] = await migrator`
      SELECT count(*)::int AS n FROM moe_bench_results WHERE run_id = ${runId2}`;
    expect(steps!.n).toBe(0);
    expect(results!.n).toBe(1);
  });

  it("a re-grade of the same turn is one row (UNIQUE run_id, round_id, case_id, turn_index)", async () => {
    const upsert = () => migrator`
      INSERT INTO moe_bench_results
        (batch_id, set_id, set_version, case_id, turn_index, run_id, round_id, workspace_id, passed)
      VALUES (${roundId}, 'core', 1, 'dup', 0, ${runId}, ${roundId}, ${wsId}, false)
      ON CONFLICT (run_id, round_id, case_id, turn_index) DO UPDATE SET passed = EXCLUDED.passed`;
    await upsert();
    await upsert();
    const [counted] = await migrator`
      SELECT count(*)::int AS n FROM moe_bench_results WHERE case_id = 'dup' AND run_id = ${runId}`;
    expect(counted!.n).toBe(1);
  });
});
