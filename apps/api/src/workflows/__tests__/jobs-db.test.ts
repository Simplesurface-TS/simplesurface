// The workflow job store against the real table (migration 0128): insert and read back, Start's claim (one running job
// per chat), the heartbeat, Stop, the guarded update, the running counts under RLS, and a restart settled from the
// last beat. DB-backed: skipped without DATABASE_URL.
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import type { Database } from "../../db/index.js";
import * as schema from "../../db/schema.js";
import {
  dbWorkflowJobStore,
  readWorkflowJob,
  staleWorkflowJobIds,
  type NewWorkflowJob,
  type WorkflowJobServices,
} from "../jobs.js";
import "../keys.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("workflow jobs on Postgres (0128)", () => {
  const id = (n: number) => `00000000-0000-0000-dddd-0000000003${String(n).padStart(2, "0")}`;
  const orgId = id(1);
  const userId = id(2);
  const wsId = id(3);
  const runA = id(4);
  const runB = id(5);
  let client: ReturnType<typeof postgres>;
  let db: Database;

  const DEF = {
    steps: [
      { id: "plan", block: "helper" },
      { id: "start", block: "gate" },
      { id: "parts", block: "fanout" },
    ],
  };
  const row = (threadId: string): NewWorkflowJob => ({
    workspaceId: wsId,
    userId,
    orgId,
    threadId,
    workflowId: "deep-research",
    tier: "casual",
    status: "offered",
    input: { text: "EVs" },
    definition: DEF,
    state: {
      workflow: "deep-research",
      defHash: "h",
      spentUsd: 0.1,
      steps: {
        plan: { id: "plan", block: "helper", status: "done", usd: 0.1, ms: 1 },
        start: { id: "start", block: "gate", status: "done", usd: 0, ms: 0 },
      },
    },
    estimateUsd: 0.4,
    capUsd: 0.6,
    detail: { title: "EVs", units: { one: "section", many: "sections" }, signOff: false },
  });

  beforeAll(async () => {
    client = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    db = drizzle(client, { schema }) as unknown as Database;
    await client`
      INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES (${orgId}, 'clerk_dddd_wf', 'Org wf', true)
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await client`
      INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${userId}, 'wf@rls.test', 'Wf', 'clerk_u_dddd_wf')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await client`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'wf', ${userId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    for (const r of [runA, runB])
      await client`
        INSERT INTO moe_runs (id, workspace_id, user_id, title) VALUES (${r}, ${wsId}, ${userId}, 'wf run')
        ON CONFLICT (id) DO NOTHING`;
  });

  afterAll(async () => {
    await client`DELETE FROM workflow_jobs WHERE workspace_id = ${wsId}`;
    await client`DELETE FROM moe_runs WHERE id IN (${runA}, ${runB})`;
    await client`DELETE FROM workspaces WHERE id = ${wsId}`;
    await client`DELETE FROM users WHERE id = ${userId}`;
    await client`DELETE FROM orgs WHERE id = ${orgId}`;
    await client.end();
  });

  it("stores a job and reads it back whole; Start claims it once, one running job per chat", async () => {
    const store = dbWorkflowJobStore(db, { userId, orgId });
    const a = await store.insert(row(runA));
    const b = await store.insert(row(runA));
    const got = (await store.get(a.id))!;
    expect(got).toMatchObject({ status: "offered", session: 0, capUsd: 0.6, estimateUsd: 0.4 });
    expect(got.state.steps.plan?.usd).toBe(0.1);
    expect(got.detail.units).toEqual({ one: "section", many: "sections" });

    const claimed = await store.claim(a.id, ["offered"]);
    expect(claimed).toMatchObject({ status: "running", session: 1, stopRequested: false });
    // A second Start of the same card finds nothing to claim; another card in the same chat is refused as "running".
    expect(await store.claim(a.id, ["offered"])).toBeNull();
    expect(await store.claim(b.id, ["offered"])).toBe("running");

    expect(await store.countRunning({ userId }, new Date(Date.now() - 60_000))).toBe(1);
    expect(await store.countRunning({ orgId }, new Date(Date.now() - 60_000))).toBe(1);

    expect(await store.beat(a.id, 0.25)).toEqual({ stopRequested: false });
    expect(await store.requestStop(a.id)).toBe(true);
    expect(await store.beat(a.id, 0.3)).toEqual({ stopRequested: true });
    expect((await store.get(a.id))!.spentUsd).toBeCloseTo(0.3);

    // A guarded update touches only a row in one of the named statuses.
    expect(await store.update(a.id, { status: "stopped" }, ["offered"])).toBe(false);
    expect(await store.update(a.id, { status: "stopped", chargedUsd: 0.24 }, ["running"])).toBe(
      true
    );
    expect((await store.get(a.id))!).toMatchObject({ status: "stopped", chargedUsd: 0.24 });
    expect(await store.beat(a.id, 0.4)).toBeNull();
    await store.update(b.id, { status: "declined" });
  });

  it("a restart: the stale job is found and settled from its last beat, once", async () => {
    const store = dbWorkflowJobStore(db, { userId, orgId });
    const job = await store.insert(row(runB));
    await store.claim(job.id, ["offered"]);
    await store.beat(job.id, 0.35);
    await client`UPDATE workflow_jobs SET heartbeat_at = now() - interval '1 hour' WHERE id = ${job.id}`;
    expect(await staleWorkflowJobIds(db, new Date())).toContain(job.id);

    const settled: number[] = [];
    const svc: WorkflowJobServices = {
      store,
      gate: async () => ({ ok: true }),
      settle: async (_j, usd) => {
        settled.push(usd);
        return { chargedUsd: Math.round(usd * 1.2 * 1e6) / 1e6, charged: true };
      },
      price: async (usd) => Math.round(usd * 1.2 * 1e6) / 1e6,
      place: () => ({ userId, workspaceId: wsId, threadId: runB }),
      log: { info: () => {}, warn: () => {}, error: () => {} },
      now: () => new Date(),
    };
    const read = (await readWorkflowJob(svc, job.id))!;
    // 35¢ metered by the last beat, less the plan's 10¢ (billed on Moe's turn).
    expect(settled).toEqual([0.25]);
    expect(read).toMatchObject({ status: "interrupted", billedProviderUsd: 0.25, chargedUsd: 0.3 });
    expect(read.state.spentUsd).toBeCloseTo(0.35);
    expect(read.detail.line).toMatch(/kept\. 30¢\./);
    await readWorkflowJob(svc, job.id);
    expect(settled).toHaveLength(1);
    expect(await staleWorkflowJobIds(db, new Date())).not.toContain(job.id);
  });
});
