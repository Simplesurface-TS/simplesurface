// Inc 8.7-web-2 — endpoint + repository tests for the canvas-artifacts
// drain (full reload-resume / server-side canvas persistence). Uses a
// real Postgres (skipped without DATABASE_URL) so the RLS SELECT +
// WITH CHECK policies on `moe_run_spawn_artifacts` are exercised as a
// real request would exercise them, alongside the route handler.
import "dotenv/config";
import Fastify, { type FastifyInstance } from "fastify";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import clerkAuthPlugin from "../../../plugins/clerk-auth.js";
import moeRunsRoutes from "../moe-runs.js";
import { withRLS } from "../../../db/with-rls.js";
import type { Database } from "../../../db/index.js";
import { insertSpawnArtifact, listSpawnArtifactsByRun } from "../../../db/moe-spawn-artifacts.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

const FLAG = "MOE_SSE_RESUME";

/**
 * Build a Fastify with the real DB decorations + clerk auth + the
 * moe-runs routes, plus a truthy `redis` decoration so `isResumeEnabled`
 * (which only checks `!!redis && MOE_SSE_RESUME === "1"`) can flip on
 * the gate via the env var. The orchestrator isn't registered.
 */
async function startHarness(): Promise<{
  fastify: FastifyInstance;
  baseUrl: string;
  db: Database;
  close: () => Promise<void>;
  migratorClient: ReturnType<typeof postgres>;
}> {
  process.env.NODE_ENV =
    process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");

  const runtimeClient = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });
  const migratorClient = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
  const db = drizzle(runtimeClient);
  const adminDb = drizzle(migratorClient);

  const fastify = Fastify({ logger: false });
  fastify.decorate("db", db as unknown as FastifyInstance["db"]);
  fastify.decorate("adminDb", adminDb as unknown as FastifyInstance["adminDb"]);
  // A non-null placeholder is all `isResumeEnabled` inspects; the drain
  // route never issues a Redis command (it reads Postgres only).
  fastify.decorate("redis", {} as unknown as FastifyInstance["redis"]);
  await fastify.register(clerkAuthPlugin, {});
  await fastify.register(moeRunsRoutes);

  await fastify.listen({ port: 0, host: "127.0.0.1" });
  const addr = fastify.server.address() as AddressInfo;
  return {
    fastify,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    db: db as unknown as Database,
    migratorClient,
    async close() {
      await fastify.close();
      await runtimeClient.end();
      await migratorClient.end();
    },
  };
}

describe.runIf(RUN)("moe canvas-artifacts drain", () => {
  const orgId = "00000000-0000-0000-0000-0000000008e0";
  const userId = "00000000-0000-0000-0000-0000000008e1";
  const otherUserId = "00000000-0000-0000-0000-0000000008e2";
  const clerkOrgId = "clerk_8e0";
  const clerkUserId = "clerk_u_8e1";
  const clerkOtherUserId = "clerk_u_8e2";
  const wsId = "00000000-0000-0000-0000-0000000008e3";
  const otherOrgId = "00000000-0000-0000-0000-0000000008e4";
  const otherWsId = "00000000-0000-0000-0000-0000000008e5";
  const runId = "00000000-0000-0000-0000-0000000008e6";
  const skillRunNarration = "00000000-0000-0000-0000-0000000008e7";
  const skillRunFallback = "00000000-0000-0000-0000-0000000008e8";
  const spawnBlockId = "11111111-1111-1111-1111-000000000001";

  let harness: Awaited<ReturnType<typeof startHarness>>;
  let priorFlag: string | undefined;

  beforeAll(async () => {
    harness = await startHarness();
    const m = harness.migratorClient;

    await m`
      INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES
        (${orgId}, ${clerkOrgId}, 'Org 8E', true),
        (${otherOrgId}, 'clerk_8e_other', 'Org 8E Other', true)
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userId}, 'u8e1@rls.test', 'U 8E1', ${clerkUserId}),
        (${otherUserId}, 'u8e2@rls.test', 'U 8E2', ${clerkOtherUserId})
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${wsId}, 'WS 8E', ${userId}, ${orgId}),
        (${otherWsId}, 'WS 8E Other', ${otherUserId}, ${otherOrgId})
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${wsId}, ${userId}, 'owner'),
        (${otherWsId}, ${otherUserId}, 'owner')
      ON CONFLICT DO NOTHING`;
    await m`
      INSERT INTO moe_runs (id, workspace_id, user_id, title)
      VALUES (${runId}, ${wsId}, ${userId}, 'Run 8E')`;

    // Skill run #1 — full skill:completed event in narration_log (the
    // preferred drain source: verification + modelId survive reload).
    const narration = JSON.stringify([
      { type: "skill:started", skillRunId: skillRunNarration, skillName: "research" },
      {
        type: "skill:completed",
        skillRunId: skillRunNarration,
        skillName: "research",
        output: { kind: "research", body: "from-narration" },
        costUsd: 0.21,
        durationMs: 4200,
        completedAt: "2026-06-14T12:00:00.000Z",
        modelId: "claude-sonnet-4-6",
        verification: { level: "supported", verifiedDistinctSourceCount: 3 },
        sessionId: runId,
        sourceMessageSequenceNum: 2,
      },
    ]);
    await m`
      INSERT INTO skill_runs
        (id, workspace_id, user_id, moe_run_id, skill_name, skill_version,
         status, output_json, cost_usd, duration_ms, completed_at, narration_log)
      VALUES
        (${skillRunNarration}, ${wsId}, ${userId}, ${runId}, 'research', '1.0.0',
         'completed', ${`{"kind":"research","body":"from-output-json"}`}::jsonb,
         0.21, 4200, '2026-06-14T12:00:00.000Z'::timestamptz, ${narration}::jsonb)`;

    // Skill run #2 — completed but narration append never landed (empty
    // log). Exercises the column-synthesized fallback.
    await m`
      INSERT INTO skill_runs
        (id, workspace_id, user_id, moe_run_id, skill_name, skill_version,
         status, output_json, cost_usd, duration_ms, completed_at, narration_log)
      VALUES
        (${skillRunFallback}, ${wsId}, ${userId}, ${runId}, 'swot', '1.0.0',
         'completed', ${`{"kind":"swot","body":"fallback"}`}::jsonb,
         0.05, 1500, '2026-06-14T12:05:00.000Z'::timestamptz, '[]'::jsonb)`;

    // A spawn artifact for the run.
    await m`
      INSERT INTO moe_run_spawn_artifacts
        (workspace_id, user_id, moe_run_id, block_id, block_type, title,
         content, geometry, source_message_sequence_num)
      VALUES
        (${wsId}, ${userId}, ${runId}, ${spawnBlockId}, 'text', 'Essay',
         ${`{"text":"hello"}`}::jsonb, ${`{"x":220,"y":220,"width":480,"height":240}`}::jsonb, 2)`;

    priorFlag = process.env[FLAG];
    process.env[FLAG] = "1";
  });

  afterEach(() => {
    // Default each test to flag-on; the 503 test toggles + restores.
    process.env[FLAG] = "1";
  });

  afterAll(async () => {
    if (!harness) return;
    if (priorFlag === undefined) delete process.env[FLAG];
    else process.env[FLAG] = priorFlag;
    const m = harness.migratorClient;
    await m`DELETE FROM moe_run_spawn_artifacts WHERE workspace_id IN (${wsId}, ${otherWsId})`;
    await m`DELETE FROM skill_runs WHERE workspace_id IN (${wsId}, ${otherWsId})`;
    await m`DELETE FROM moe_runs WHERE workspace_id IN (${wsId}, ${otherWsId})`;
    await m`DELETE FROM workspace_members WHERE workspace_id IN (${wsId}, ${otherWsId})`;
    await m`DELETE FROM workspaces WHERE id IN (${wsId}, ${otherWsId})`;
    await m`DELETE FROM users WHERE id IN (${userId}, ${otherUserId})`;
    await m`DELETE FROM orgs WHERE id IN (${orgId}, ${otherOrgId})`;
    await harness.close();
  });

  const headers = (asUser = clerkUserId, asOrg = clerkOrgId) => ({
    "x-test-user-id": asUser === clerkUserId ? userId : otherUserId,
    "x-test-clerk-org-id": asOrg,
    "Content-Type": "application/json",
  });

  const drainUrl = (ws: string, run: string) =>
    `${harness.baseUrl}/workspaces/${ws}/moe/runs/${run}/canvas-artifacts`;

  it("503s when MOE_SSE_RESUME is off (inert until the flip)", async () => {
    process.env[FLAG] = "0";
    const resp = await fetch(drainUrl(wsId, runId), { headers: headers() });
    expect(resp.status).toBe(503);
    expect(await resp.json()).toMatchObject({ error: "resume_unavailable" });
  });

  it("drains spawn artifacts as reshaped SSE payloads (skills removed in PR-DEL)", async () => {
    const resp = await fetch(drainUrl(wsId, runId), { headers: headers() });
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as {
      spawns: Array<Record<string, unknown>>;
    };

    // PR-DEL — the drain returns ONLY spawn artifacts now; the skills system
    // (and skill-run replay) was removed. The seeded skill_runs rows are
    // ignored by the route.
    expect(body.spawns).toHaveLength(1);

    // Spawn artifact reshaped into the canvas:block-spawned shape.
    const spawn = body.spawns[0];
    expect(spawn).toMatchObject({
      type: "canvas:block-spawned",
      blockId: spawnBlockId,
      blockType: "text",
      title: "Essay",
      sessionId: runId,
      sourceMessageSequenceNum: 2,
    });
    expect(spawn.content).toMatchObject({ text: "hello" });
    expect(spawn.geometry).toMatchObject({ x: 220, width: 480 });
  });

  it("404s when a non-member of the run's workspace drains it (RLS isolation)", async () => {
    // otherUser is NOT a member of wsId and their org doesn't own it, so
    // requireWorkspaceAccess denies → 404 (never 403 — opaque to probers).
    const resp = await fetch(drainUrl(wsId, runId), {
      headers: headers(clerkOtherUserId, "clerk_8e_other"),
    });
    expect(resp.status).toBe(404);
  });

  it("repository insertSpawnArtifact is idempotent on (workspace_id, block_id)", async () => {
    const dupBlockId = "11111111-1111-1111-1111-000000000002";
    const args = {
      workspaceId: wsId,
      userId,
      moeRunId: runId,
      blockId: dupBlockId,
      blockType: "note",
      title: "dup",
      content: { text: "n", category: "insight" },
      geometry: { x: 0, y: 0, width: 10, height: 10 },
      sourceMessageSequenceNum: null,
    };
    await withRLS(harness.db, { userId, orgId }, (tx) => insertSpawnArtifact(tx, args));
    await withRLS(harness.db, { userId, orgId }, (tx) => insertSpawnArtifact(tx, args));
    const rows = await withRLS(harness.db, { userId, orgId }, (tx) =>
      listSpawnArtifactsByRun(tx, runId)
    );
    expect(rows.filter((r) => r.blockId === dupBlockId)).toHaveLength(1);
    // cleanup this row so the drain count test above stays stable on rerun
    await harness.migratorClient`DELETE FROM moe_run_spawn_artifacts WHERE block_id = ${dupBlockId}`;
  });

  it("RLS WITH CHECK blocks a non-member writing a spawn artifact for the workspace", async () => {
    await expect(
      withRLS(harness.db, { userId: otherUserId, orgId: otherOrgId }, (tx) =>
        insertSpawnArtifact(tx, {
          workspaceId: wsId,
          userId: otherUserId,
          moeRunId: runId,
          blockId: "11111111-1111-1111-1111-000000000003",
          blockType: "text",
          content: { text: "x" },
          geometry: { x: 0, y: 0, width: 10, height: 10 },
        })
      )
    ).rejects.toThrow();
  });
});
