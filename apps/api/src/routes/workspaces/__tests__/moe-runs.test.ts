// Sprint 8 — endpoint tests for GET /moe/runs, GET /moe/runs/:id,
// DELETE /moe/runs/:id. Uses a real Postgres (skipped without
// DATABASE_URL) so we exercise both the route handler AND the RLS
// policies as a real request would.
import "dotenv/config";
import Fastify, { type FastifyInstance } from "fastify";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import clerkAuthPlugin from "../../../plugins/clerk-auth.js";
import moeRunsRoutes from "../moe-runs.js";
import { appendMessage } from "../../moe/persistence.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
// Sprint 12.5c: SKIP_DB_TESTS=1 opt-out for local devs whose .env
// points at a Postgres they aren't running. CI behaviour unchanged.
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

/**
 * Build a minimal Fastify with the real DB decorations + clerk
 * auth plugin + the moe-runs routes. The moe orchestrator isn't
 * registered — these tests only exercise the runs endpoints.
 */
async function startHarness(): Promise<{
  fastify: FastifyInstance;
  baseUrl: string;
  close: () => Promise<void>;
  runtimeClient: ReturnType<typeof postgres>;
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
  await fastify.register(clerkAuthPlugin, {});
  await fastify.register(moeRunsRoutes);

  await fastify.listen({ port: 0, host: "127.0.0.1" });
  const addr = fastify.server.address() as AddressInfo;
  return {
    fastify,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    runtimeClient,
    migratorClient,
    async close() {
      await fastify.close();
      await runtimeClient.end();
      await migratorClient.end();
    },
  };
}

describe.runIf(RUN)("moe-runs endpoints", () => {
  const orgId = "00000000-0000-0000-0000-0000000008c1";
  const userId = "00000000-0000-0000-0000-0000000008c2";
  const otherUserId = "00000000-0000-0000-0000-0000000008c3";
  const clerkOrgId = "clerk_8c1";
  const clerkUserId = "clerk_u_8c2";
  const wsId = "00000000-0000-0000-0000-0000000008c4";
  const otherWsId = "00000000-0000-0000-0000-0000000008c5";
  const otherOrgId = "00000000-0000-0000-0000-0000000008c6";
  const runIds: string[] = [];
  for (let i = 0; i < 3; i += 1) {
    runIds.push(`00000000-0000-0000-0000-000000008d0${i}`);
  }
  const otherRunId = "00000000-0000-0000-0000-000000008d0a";

  let harness: Awaited<ReturnType<typeof startHarness>>;

  beforeAll(async () => {
    harness = await startHarness();
    const m = harness.migratorClient;

    await m`
      INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES
        (${orgId}, ${clerkOrgId}, 'Org 8C', true),
        (${otherOrgId}, 'clerk_8c_other', 'Org 8C Other', true)
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userId}, 'u8c2@rls.test', 'U 8C2', ${clerkUserId}),
        (${otherUserId}, 'u8c3@rls.test', 'U 8C3', 'clerk_u_8c3')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${wsId}, 'WS 8C', ${userId}, ${orgId}),
        (${otherWsId}, 'WS 8C Other', ${otherUserId}, ${otherOrgId})
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${wsId}, ${userId}, 'owner'),
        (${otherWsId}, ${otherUserId}, 'owner')
      ON CONFLICT DO NOTHING`;

    // Three runs for the target workspace, different last_message_at
    // so sort order is deterministic. Runs are inserted oldest→newest.
    // ISO-string the timestamps — the `postgres` template literal
    // binds Dates as JS objects, which the wire protocol rejects.
    for (let i = 0; i < runIds.length; i += 1) {
      const ts = new Date(Date.UTC(2026, 0, 1 + i, 12, 0, 0)).toISOString();
      await m`
        INSERT INTO moe_runs (id, workspace_id, user_id, title, last_message_at)
        VALUES (${runIds[i]}, ${wsId}, ${userId}, ${`Run ${i}`}, ${ts}::timestamptz)`;
      await m`
        INSERT INTO moe_messages (run_id, role, segments, sequence_num) VALUES
          (${runIds[i]}, 'user', ${`[{"type":"text","text":"q${i}"}]`}::jsonb, 1),
          (${runIds[i]}, 'assistant', ${`[{"type":"text","text":"a${i}"}]`}::jsonb, 2)`;
    }

    // A run in the other workspace (for cross-workspace isolation).
    await m`
      INSERT INTO moe_runs (id, workspace_id, user_id, title)
      VALUES (${otherRunId}, ${otherWsId}, ${otherUserId}, 'other ws run')`;
  });

  afterAll(async () => {
    if (!harness) return;
    const m = harness.migratorClient;
    await m`DELETE FROM moe_runs WHERE workspace_id IN (${wsId}, ${otherWsId})`;
    await m`DELETE FROM workspace_members WHERE workspace_id IN (${wsId}, ${otherWsId})`;
    await m`DELETE FROM workspaces WHERE id IN (${wsId}, ${otherWsId})`;
    await m`DELETE FROM users WHERE id IN (${userId}, ${otherUserId})`;
    await m`DELETE FROM orgs WHERE id IN (${orgId}, ${otherOrgId})`;
    await harness.close();
  });

  const headers = () => ({
    "x-test-user-id": userId,
    "x-test-clerk-org-id": clerkOrgId,
    "Content-Type": "application/json",
  });
  // DELETE requests don't carry a body; including Content-Type:
  // application/json with no body trips Fastify's JSON body-parser.
  const deleteHeaders = () => ({
    "x-test-user-id": userId,
    "x-test-clerk-org-id": clerkOrgId,
  });

  it("GET /moe/runs lists runs sorted by last_message_at desc with message_count", async () => {
    const resp = await fetch(`${harness.baseUrl}/workspaces/${wsId}/moe/runs?limit=10&offset=0`, {
      headers: headers(),
    });
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as {
      runs: Array<{ id: string; title: string; message_count: number; last_message_at: string }>;
      limit: number;
      offset: number;
    };
    expect(body.limit).toBe(10);
    expect(body.offset).toBe(0);
    expect(body.runs.length).toBeGreaterThanOrEqual(3);
    // Most recent first.
    const ids = body.runs.map((r) => r.id);
    expect(ids.indexOf(runIds[2])).toBeLessThan(ids.indexOf(runIds[0]));
    const r2 = body.runs.find((r) => r.id === runIds[2]);
    expect(r2?.message_count).toBe(2);
  });

  // Issue #29 — the list previously undersold a Plan Mode run gathering
  // dozens of sources as indistinguishable from any two-message chat.
  // source_count and has_plan are cheap, index-backed list additions
  // (same GROUP BY/EXISTS shape as message_count above).
  it("GET /moe/runs surfaces source_count + has_plan (0/false when neither exists)", async () => {
    const planId = "00000000-0000-0000-0000-0000000008e1";
    const m = harness.migratorClient;
    await m`
      INSERT INTO moe_sources (workspace_id, session_id, source_id, url, title) VALUES
        (${wsId}, ${runIds[0]}, 's1', 'https://example.com/1', 'Source 1'),
        (${wsId}, ${runIds[0]}, 's2', 'https://example.com/2', 'Source 2'),
        (${wsId}, ${runIds[0]}, 's3', 'https://example.com/3', 'Source 3')`;
    await m`
      INSERT INTO moe_run_plans (id, run_id, workspace_id, user_id, status, proposal, current_stage_index)
      VALUES (${planId}, ${runIds[0]}, ${wsId}, ${userId}, 'proposed', '{}'::jsonb, 0)`;
    try {
      const resp = await fetch(`${harness.baseUrl}/workspaces/${wsId}/moe/runs?limit=10`, {
        headers: headers(),
      });
      expect(resp.status).toBe(200);
      const body = (await resp.json()) as {
        runs: Array<{ id: string; source_count: number; has_plan: boolean }>;
      };
      const withSourcesAndPlan = body.runs.find((r) => r.id === runIds[0]);
      expect(withSourcesAndPlan?.source_count).toBe(3);
      expect(withSourcesAndPlan?.has_plan).toBe(true);

      // runIds[2] has neither a source nor a plan — must read as 0/false,
      // not undefined/missing from the Map lookup.
      const plain = body.runs.find((r) => r.id === runIds[2]);
      expect(plain?.source_count).toBe(0);
      expect(plain?.has_plan).toBe(false);
    } finally {
      await m`DELETE FROM moe_run_plans WHERE id = ${planId}`;
      await m`DELETE FROM moe_sources WHERE session_id = ${runIds[0]}`;
    }
  });

  // Issue #35 — a trial account with 7 credits total rendered "80987 credits
  // this chat": moe_runs.total_credits_billed is a Sprint 8 token-total
  // accumulator (orchestrator.ts sums raw input+output+cache-creation
  // tokens into it), never converted to credits, and #710/#711 both read it
  // directly as if it were real credits. total_credits_settled — net of
  // this run's credit_ledger rows, the same settlement source the live
  // per-turn spend chip reads — is the real figure. This pins both the
  // list AND detail endpoints to expose the real one, independent of
  // whatever total_credits_billed happens to hold.
  it("GET /moe/runs and /moe/runs/:id surface total_credits_settled from credit_ledger, independent of the token-total total_credits_billed", async () => {
    const m = harness.migratorClient;
    const accountId = "00000000-0000-0000-0000-0000000008f1";
    await m`
      INSERT INTO credit_accounts (id, owner_type, owner_id, balance_credits)
      VALUES (${accountId}, 'user', ${userId}, 7)`;
    // Simulates the bug precondition directly: a token-scale value sitting
    // in total_credits_billed, far larger than any real credit spend.
    await m`UPDATE moe_runs SET total_credits_billed = 80987 WHERE id = ${runIds[0]}`;
    // Two real ledger debits (a two-round chat) netting to 7 credits —
    // the settled real spend for this run.
    await m`
      INSERT INTO credit_ledger (account_id, kind, credits, balance_after, moe_run_id) VALUES
        (${accountId}, 'debit', -4, 3, ${runIds[0]}),
        (${accountId}, 'debit', -3, 0, ${runIds[0]})`;
    try {
      const listResp = await fetch(`${harness.baseUrl}/workspaces/${wsId}/moe/runs?limit=10`, {
        headers: headers(),
      });
      expect(listResp.status).toBe(200);
      const listBody = (await listResp.json()) as {
        runs: Array<{ id: string; total_credits_billed: number; total_credits_settled: number }>;
      };
      const listed = listBody.runs.find((r) => r.id === runIds[0]);
      expect(listed?.total_credits_billed).toBe(80987);
      expect(listed?.total_credits_settled).toBe(7);

      const detailResp = await fetch(
        `${harness.baseUrl}/workspaces/${wsId}/moe/runs/${runIds[0]}`,
        { headers: headers() }
      );
      expect(detailResp.status).toBe(200);
      const detailBody = (await detailResp.json()) as {
        run: { total_credits_billed: number; total_credits_settled: number };
      };
      expect(detailBody.run.total_credits_billed).toBe(80987);
      expect(detailBody.run.total_credits_settled).toBe(7);

      // A run with no ledger activity reads 0, not undefined/missing.
      const untouched = listBody.runs.find((r) => r.id === runIds[2]);
      expect(untouched?.total_credits_settled).toBe(0);
    } finally {
      await m`DELETE FROM credit_ledger WHERE moe_run_id = ${runIds[0]}`;
      await m`DELETE FROM credit_accounts WHERE id = ${accountId}`;
      await m`UPDATE moe_runs SET total_credits_billed = 0 WHERE id = ${runIds[0]}`;
    }
  });

  it("GET /moe/runs returns the run detail + messages in sequence order", async () => {
    const resp = await fetch(`${harness.baseUrl}/workspaces/${wsId}/moe/runs/${runIds[1]}`, {
      headers: headers(),
    });
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as {
      run: { id: string; title: string };
      messages: Array<{
        role: string;
        sequence_num: number;
        segments: unknown;
        round_id: string | null;
      }>;
      plans: unknown[];
    };
    expect(body.run.id).toBe(runIds[1]);
    expect(body.messages).toHaveLength(2);
    expect(body.messages[0].role).toBe("user");
    expect(body.messages[0].sequence_num).toBe(1);
    expect(body.messages[1].role).toBe("assistant");
    expect(body.messages[1].sequence_num).toBe(2);
    // Issue #3 — these fixture rows predate round_id; a fixture that never
    // set it must surface null (not undefined, not throw), which is exactly
    // the "identity unavailable, fall back" signal the client already
    // handles for pre-migration data.
    expect(body.messages[1].round_id).toBeNull();
    // A run with no scoping plan returns an empty array, not null/undefined
    // — the client's attachPlanCardsToMessages relies on `plans` always
    // being iterable.
    expect(body.plans).toEqual([]);
  });

  // Issue #3 — the explicit round identity a cold-resume compares against a
  // resumed stream's frames.
  it("GET /moe/runs/:id surfaces moe_messages.round_id when set", async () => {
    const m = harness.migratorClient;
    await m`
      UPDATE moe_messages SET round_id = '00000000-0000-0000-0000-0000000008f0'
      WHERE run_id = ${runIds[1]} AND role = 'assistant'`;
    try {
      const resp = await fetch(`${harness.baseUrl}/workspaces/${wsId}/moe/runs/${runIds[1]}`, {
        headers: headers(),
      });
      const body = (await resp.json()) as {
        messages: Array<{ role: string; round_id: string | null }>;
      };
      const assistantMsg = body.messages.find((msg) => msg.role === "assistant");
      expect(assistantMsg?.round_id).toBe("00000000-0000-0000-0000-0000000008f0");
    } finally {
      await m`UPDATE moe_messages SET round_id = NULL WHERE run_id = ${runIds[1]}`;
    }
  });

  // Issue #7 — the durable plan/stage source the client cards rehydrate
  // from, replacing a scrape of a synthetic tool_call that an interrupted
  // round would never have written.
  it("GET /moe/runs/:id surfaces moe_run_plans + moe_run_plan_stages as `plans`", async () => {
    const planId = "00000000-0000-0000-0000-0000000008e0";
    const m = harness.migratorClient;
    await m`
      INSERT INTO moe_run_plans (id, run_id, workspace_id, user_id, status, proposal, current_stage_index)
      VALUES (
        ${planId}, ${runIds[0]}, ${wsId}, ${userId}, 'executing',
        ${'{"findings":[{"text":"f","sourceIds":["s1"]}],"gaps":[],"stages":[{"stageIndex":0,"title":"S0","objective":"o","quoteCredits":4}],"reconCredits":2}'}::jsonb,
        0
      )`;
    await m`
      INSERT INTO moe_run_plan_stages
        (plan_id, stage_index, title, objective, status, quote_credits, spent_credits, max_rounds, search_budget, result_summary, ended_at)
      VALUES (
        ${planId}, 0, 'S0', 'o', 'completed', 4, 3, 10, 12,
        ${'{"findings":[{"text":"found","sourceIds":["s2"]}],"sourceIds":["s2"],"artifactIds":[],"overran":false}'}::jsonb,
        now()
      )`;
    try {
      const resp = await fetch(`${harness.baseUrl}/workspaces/${wsId}/moe/runs/${runIds[0]}`, {
        headers: headers(),
      });
      expect(resp.status).toBe(200);
      const body = (await resp.json()) as {
        plans: Array<{
          id: string;
          status: string;
          current_stage_index: number;
          proposal: { reconCredits: number };
          stages: Array<{ stage_index: number; status: string; quote_credits: number }>;
        }>;
      };
      expect(body.plans).toHaveLength(1);
      expect(body.plans[0]).toMatchObject({ id: planId, status: "executing" });
      expect(body.plans[0]!.proposal.reconCredits).toBe(2);
      expect(body.plans[0]!.stages).toHaveLength(1);
      expect(body.plans[0]!.stages[0]).toMatchObject({ stage_index: 0, status: "completed" });
    } finally {
      await m`DELETE FROM moe_run_plans WHERE id = ${planId}`;
    }
  });

  // Item G — the run's model surfaces on the list + detail so a card can show
  // which model a conversation used. Null model_id (platform default) → null
  // label (no chip); a set model_id → its catalog display name.
  it("GET /moe/runs surfaces model_id + model_label (default = null; set = catalog label)", async () => {
    // runIds[2] had no model_id inserted → platform default.
    const listResp = await fetch(`${harness.baseUrl}/workspaces/${wsId}/moe/runs?limit=10`, {
      headers: headers(),
    });
    const list = (await listResp.json()) as {
      runs: Array<{ id: string; model_id: string | null; model_label: string | null }>;
    };
    const defaultRun = list.runs.find((r) => r.id === runIds[2]);
    expect(defaultRun?.model_id).toBeNull();
    expect(defaultRun?.model_label).toBeNull();

    // Pin a known wired model on runIds[0], then re-read the detail.
    await harness.migratorClient`
      UPDATE moe_runs SET model_id = 'claude-sonnet-4-6' WHERE id = ${runIds[0]}`;
    const detailResp = await fetch(`${harness.baseUrl}/workspaces/${wsId}/moe/runs/${runIds[0]}`, {
      headers: headers(),
    });
    const detail = (await detailResp.json()) as {
      run: { model_id: string | null; model_label: string | null };
    };
    expect(detail.run.model_id).toBe("claude-sonnet-4-6");
    expect(detail.run.model_label).toBe("Claude Sonnet 4.6");
  });

  it("GET /moe/runs/:id from a workspace the user isn't a member of returns 404 (RLS)", async () => {
    const resp = await fetch(`${harness.baseUrl}/workspaces/${otherWsId}/moe/runs/${otherRunId}`, {
      headers: headers(),
    });
    // The authz check in requireWorkspaceAccess turns the policy
    // denial into a 404 (never 403 — keeps workspace existence
    // opaque to probers).
    expect(resp.status).toBe(404);
  });

  it("DELETE /moe/runs/:id soft-deletes: filtered from list, messages remain", async () => {
    const resp = await fetch(`${harness.baseUrl}/workspaces/${wsId}/moe/runs/${runIds[0]}`, {
      method: "DELETE",
      headers: deleteHeaders(),
    });
    expect(resp.status).toBe(200);
    expect(await resp.json()).toMatchObject({ deleted: true });

    const listResp = await fetch(`${harness.baseUrl}/workspaces/${wsId}/moe/runs?limit=10`, {
      headers: headers(),
    });
    const listBody = (await listResp.json()) as { runs: Array<{ id: string }> };
    expect(listBody.runs.map((r) => r.id)).not.toContain(runIds[0]);

    // Messages for the deleted run still exist in the DB (soft-
    // delete is restore-friendly).
    const m = harness.migratorClient;
    const [{ count }] = (await m`
      SELECT count(*)::int AS count FROM moe_messages WHERE run_id = ${runIds[0]}
    `) as unknown as Array<{ count: number }>;
    expect(count).toBe(2);
  });

  it("DELETE /moe/runs/:id for a workspace the user can't access returns 404", async () => {
    const resp = await fetch(`${harness.baseUrl}/workspaces/${otherWsId}/moe/runs/${otherRunId}`, {
      method: "DELETE",
      headers: deleteHeaders(),
    });
    expect(resp.status).toBe(404);
  });

  it("GET /moe/runs paginates: offset=2 drops the two most recent rows", async () => {
    // At this point runIds[0] is soft-deleted; sorted-by-newest the
    // visible ones are runIds[2], runIds[1]. offset=2 yields no
    // rows in this workspace.
    const resp = await fetch(`${harness.baseUrl}/workspaces/${wsId}/moe/runs?limit=10&offset=2`, {
      headers: headers(),
    });
    const body = (await resp.json()) as { runs: Array<{ id: string }> };
    expect(body.runs).toHaveLength(0);
  });

  // Inc 8.7-web-2 / PR3 — cold-resume seam cursor.
  it("appendMessage snapshots last_persisted_frame_id; the detail endpoint surfaces it (null by default)", async () => {
    const seamRunId = "00000000-0000-0000-0000-000000008d0b";
    const m = harness.migratorClient;
    await m`INSERT INTO moe_runs (id, workspace_id, user_id, title)
            VALUES (${seamRunId}, ${wsId}, ${userId}, 'Seam run')`;

    // Before any assistant append carrying the seam, it serializes null.
    const before = await fetch(`${harness.baseUrl}/workspaces/${wsId}/moe/runs/${seamRunId}`, {
      headers: headers(),
    });
    expect(before.status).toBe(200);
    expect(
      ((await before.json()) as { run: { last_persisted_frame_id: number | null } }).run
        .last_persisted_frame_id
    ).toBeNull();

    // An assistant append WITH the seam snapshots it in the same tx.
    await appendMessage(
      harness.fastify.db,
      { userId, orgId },
      {
        runId: seamRunId,
        role: "assistant",
        segments: [{ type: "text", text: "hi" }],
        lastPersistedFrameId: 4242,
      }
    );
    const after = await fetch(`${harness.baseUrl}/workspaces/${wsId}/moe/runs/${seamRunId}`, {
      headers: headers(),
    });
    expect(after.status).toBe(200);
    expect(
      ((await after.json()) as { run: { last_persisted_frame_id: number | null } }).run
        .last_persisted_frame_id
    ).toBe(4242);

    // A user append (no seam arg) must NOT clobber it back to null.
    await appendMessage(
      harness.fastify.db,
      { userId, orgId },
      { runId: seamRunId, role: "user", segments: [{ type: "text", text: "next" }] }
    );
    const stable = await fetch(`${harness.baseUrl}/workspaces/${wsId}/moe/runs/${seamRunId}`, {
      headers: headers(),
    });
    expect(
      ((await stable.json()) as { run: { last_persisted_frame_id: number | null } }).run
        .last_persisted_frame_id
    ).toBe(4242);

    await m`DELETE FROM moe_messages WHERE run_id = ${seamRunId}`;
    await m`DELETE FROM moe_runs WHERE id = ${seamRunId}`;
  });

  // ── PR1 (migration 0108) — fork + promote HTTP surface + nesting ──────
  describe("fork / promote", () => {
    const forkParentId = "00000000-0000-0000-0000-00000000fd01";

    /** Every run in wsId that isn't one of the 3 seeded fixtures — covers the
     * fork parent, its side threads, AND a promoted fork (whose
     * `forked_from_run_id` is now NULL). */
    async function purgeForkRuns() {
      const m = harness.migratorClient;
      const extra = (await m`
        SELECT id FROM moe_runs WHERE workspace_id = ${wsId} AND id != ALL(${runIds})`) as unknown as Array<{
        id: string;
      }>;
      const ids = extra.map((r) => r.id);
      if (ids.length === 0) return;
      await m`DELETE FROM moe_runs WHERE id = ANY(${ids})`;
      await m`DELETE FROM moe_sources WHERE session_id = ANY(${ids})`;
      await m`DELETE FROM moe_citations WHERE session_id = ANY(${ids})`;
    }

    beforeEach(async () => {
      await purgeForkRuns();
      const m = harness.migratorClient;
      await m`
        INSERT INTO moe_runs (id, workspace_id, user_id, title, model_id, status)
        VALUES (${forkParentId}, ${wsId}, ${userId}, 'Fork parent', 'claude-sonnet-5', 'completed')`;
      await m`
        INSERT INTO moe_messages (run_id, role, segments, sequence_num) VALUES
          (${forkParentId}, 'user', ${`[{"type":"text","text":"q"}]`}::jsonb, 1),
          (${forkParentId}, 'assistant', ${`[{"type":"text","text":"a"}]`}::jsonb, 2)`;
    });

    afterEach(purgeForkRuns);

    it("POST .../fork creates a nested side thread that the list groups under its parent", async () => {
      const resp = await fetch(
        `${harness.baseUrl}/workspaces/${wsId}/moe/runs/${forkParentId}/fork`,
        { method: "POST", headers: headers(), body: JSON.stringify({ atSequenceNum: 2 }) }
      );
      expect(resp.status).toBe(201);
      const body = (await resp.json()) as {
        run: { id: string; forked_from_run_id: string | null };
        copied_message_count: number;
        promoted: boolean;
      };
      expect(body.copied_message_count).toBe(2);
      expect(body.promoted).toBe(false);
      expect(body.run.forked_from_run_id).toBe(forkParentId);

      const list = (await (
        await fetch(`${harness.baseUrl}/workspaces/${wsId}/moe/runs?limit=50`, {
          headers: headers(),
        })
      ).json()) as {
        runs: Array<{ id: string }>;
        side_threads: Record<string, Array<{ id: string }>>;
      };
      // The fork is NOT a top-level row…
      expect(list.runs.map((r) => r.id)).not.toContain(body.run.id);
      // …it hangs off its parent.
      expect(list.side_threads[forkParentId]?.map((s) => s.id)).toContain(body.run.id);
    });

    it("POST .../fork with a cross-provider model is rejected 422 (server-side, not just the UI)", async () => {
      const resp = await fetch(
        `${harness.baseUrl}/workspaces/${wsId}/moe/runs/${forkParentId}/fork`,
        {
          method: "POST",
          headers: headers(),
          body: JSON.stringify({ atSequenceNum: 2, modelId: "gpt-4o", promoteToMain: true }),
        }
      );
      expect(resp.status).toBe(422);
      expect((await resp.json()) as { error: string }).toMatchObject({
        error: "cross_provider_switch",
      });
    });

    it("POST .../fork for a run that isn't the caller's returns 404", async () => {
      const resp = await fetch(
        `${harness.baseUrl}/workspaces/${otherWsId}/moe/runs/${otherRunId}/fork`,
        { method: "POST", headers: headers(), body: JSON.stringify({ atSequenceNum: 1 }) }
      );
      expect(resp.status).toBe(404);
    });

    it("POST .../promote-main swaps canonical status and reports the demoted run", async () => {
      const forkResp = await fetch(
        `${harness.baseUrl}/workspaces/${wsId}/moe/runs/${forkParentId}/fork`,
        { method: "POST", headers: headers(), body: JSON.stringify({ atSequenceNum: 2 }) }
      );
      const forkId = ((await forkResp.json()) as { run: { id: string } }).run.id;

      const promoteResp = await fetch(
        `${harness.baseUrl}/workspaces/${wsId}/moe/runs/${forkId}/promote-main`,
        // No body — deleteHeaders() omits Content-Type so Fastify's JSON
        // parser doesn't 400 on the empty payload (see the note above).
        { method: "POST", headers: deleteHeaders() }
      );
      expect(promoteResp.status).toBe(200);
      const promoted = (await promoteResp.json()) as {
        run: { id: string; forked_from_run_id: string | null };
        demoted_run_id: string | null;
      };
      expect(promoted.run.forked_from_run_id).toBeNull();
      expect(promoted.demoted_run_id).toBe(forkParentId);

      // The former parent is now the side thread.
      const list = (await (
        await fetch(`${harness.baseUrl}/workspaces/${wsId}/moe/runs?limit=50`, {
          headers: headers(),
        })
      ).json()) as {
        runs: Array<{ id: string }>;
        side_threads: Record<string, Array<{ id: string }>>;
      };
      expect(list.runs.map((r) => r.id)).toContain(forkId);
      expect(list.side_threads[forkId]?.map((s) => s.id)).toContain(forkParentId);
    });
  });
});
