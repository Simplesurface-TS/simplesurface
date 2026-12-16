/**
 * Soft-deny enforcement, end to end (redesign PR-9). The load-bearing
 * invariant: a soft-denied (market-research-firm) source NEVER lands in
 * moe_citations, and the model is steered to a primary source. Runs the real
 * cite tool against a real DB (no withRLS mock).
 *
 * DB-backed (CI db-tests; skips without DATABASE_URL).
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import type { ToolExecutionContext } from "@simplesurface/registry";
import type { Database } from "../../db/index.js";
import citeTool from "../cite.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("cite — soft-deny enforcement (PR-9)", () => {
  const orgId = "00000000-0000-0000-0000-0000000009a1";
  const userId = "00000000-0000-0000-0000-0000000009a2";
  const wsId = "00000000-0000-0000-0000-0000000009a3";
  const runId = "00000000-0000-0000-0000-0000000009a4";

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;
  let db: Database;
  let priorFlag: string | undefined;

  beforeAll(async () => {
    priorFlag = process.env.MOE_SOFT_DENY;
    process.env.MOE_SOFT_DENY = "1";
    migrator = postgres(process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL!, {
      max: 1,
      idle_timeout: 5,
    });
    runtime = postgres(RUNTIME_URL!, { max: 2, idle_timeout: 5 });
    db = drizzle(runtime) as unknown as Database;

    await migrator`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_09a1', 'Org 9')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`INSERT INTO users (id, email, name, clerk_user_id) VALUES
      (${userId}, 'u09a2@rls.test', 'U9', 'clerk_u_09a2') ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
      (${wsId}, 'WS 9', ${userId}, ${orgId}) ON CONFLICT (id) DO NOTHING`;
    await migrator`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
      (${wsId}, ${userId}, 'owner') ON CONFLICT DO NOTHING`;
    await migrator`INSERT INTO moe_runs (id, workspace_id, user_id, title) VALUES
      (${runId}, ${wsId}, ${userId}, 'r') ON CONFLICT (id) DO NOTHING`;
    // s1 = a primary source (standard); s2 = a market-research aggregator.
    await migrator`INSERT INTO moe_sources (workspace_id, session_id, source_id, url, title, quality_tier) VALUES
      (${wsId}, ${runId}, 's1', 'https://sec.gov/filing', 'Filing', 'standard'),
      (${wsId}, ${runId}, 's2', 'https://grandviewresearch.com/report', 'GVR', 'soft_deny')`;
  });

  afterAll(async () => {
    if (priorFlag === undefined) delete process.env.MOE_SOFT_DENY;
    else process.env.MOE_SOFT_DENY = priorFlag;
    await migrator`DELETE FROM moe_citations WHERE session_id = ${runId}`;
    await migrator`DELETE FROM moe_sources WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM moe_runs WHERE id = ${runId}`;
    await migrator`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspaces WHERE id = ${wsId}`;
    await migrator`DELETE FROM users WHERE id = ${userId}`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await migrator.end();
    await runtime.end();
  });

  it("records the primary source but NOT the aggregator, and steers to a primary source", async () => {
    const ctx = {
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      db,
      userId,
      orgId,
      workspaceId: wsId,
      sessionId: runId,
      currentToolUseId: "tu-cite-9",
      state: { sources: { has: (id: string) => id === "s1" || id === "s2" } },
    } as unknown as ToolExecutionContext;

    const res = await citeTool.execute(
      { claim: "The market was $10B in 2024.", source_ids: ["s1", "s2"] },
      ctx
    );

    // Only the primary source is returned as cited.
    expect(res.output.cited_source_ids).toEqual(["s1"]);
    // The model is steered on the aggregator.
    expect((res.resultForClaude as { note?: string }).note).toMatch(/market-research aggregator/i);

    // The invariant: moe_citations has s1, never s2.
    const rows = await migrator`
      SELECT source_id FROM moe_citations WHERE session_id = ${runId} ORDER BY source_id`;
    expect(rows.map((r) => r.source_id)).toEqual(["s1"]);
  });
});
