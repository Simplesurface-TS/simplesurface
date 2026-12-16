/**
 * Who may use a workflow job's routes (routes/moe/workflow-jobs.ts), on a real database: a viewer of the job's
 * workspace can read it but can't Start, Stop or Decline it (403); someone outside the workspace gets 404 for all four,
 * even in the same company; an editor can read, Decline and Stop. Only the job's owner can Start (403 not_owner):
 * the owner is who gets charged.
 *
 * The role check is the route's own (`requireWorkspaceAccess` under RLS, the default `access`); the job store is the
 * real one under the caller's RLS. Only billing and the run's place are stubbed, and the model is never called (the job's
 * steps are all done before its Gate, and nothing follows it).
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../../../moe-next/llm.js", async (orig) => ({
  ...((await orig()) as object),
  chat: vi.fn(async () => {
    throw new Error("no model in this test");
  }),
  chatJSON: vi.fn(async () => {
    throw new Error("no model in this test");
  }),
}));

import { createHarness, type Harness } from "../../../test-utils/inject-sse.js";
import { registerWorkflowJobsRoutes } from "../workflow-jobs.js";
import { dbWorkflowJobStore, type NewWorkflowJob } from "../../../workflows/jobs.js";
import "../../../workflows/keys.js";

const RUN =
  typeof process.env.DATABASE_URL === "string" &&
  process.env.DATABASE_URL.length > 0 &&
  process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("workflow job routes: who may read, Start, Stop and Decline", () => {
  const id = (n: number) => `00000000-0000-0000-0000-000000000b${String(n).padStart(2, "0")}`;
  const orgId = id(1);
  const ownerId = id(2);
  const editorId = id(3);
  const viewerId = id(4);
  const outsiderId = id(5);
  const wsId = id(6);
  const runId = id(7);
  const clerkOrgId = "clerk_wfr_b01";
  const as = (userId: string) => ({ "x-test-user-id": userId, "x-test-clerk-org-id": clerkOrgId });

  let harness: Harness;
  const jobs: Record<"viewer" | "outsider" | "decline" | "start", string> = {
    viewer: "",
    outsider: "",
    decline: "",
    start: "",
  };

  const call = (method: "GET" | "POST", jobId: string, verb: string | null, userId: string) =>
    harness.fastify.inject({
      method,
      url: `/moe/workflows/jobs/${jobId}${verb ? `/${verb}` : ""}`,
      headers: as(userId),
      ...(method === "POST" ? { payload: {} } : {}),
    });

  // A job whose plan is done and whose Gate is the last step: Start runs nothing that costs or calls a model.
  const job = (): NewWorkflowJob => ({
    workspaceId: wsId,
    userId: ownerId,
    orgId,
    threadId: runId,
    workflowId: "deep-research",
    tier: "casual",
    status: "offered",
    input: { text: "EVs" },
    definition: { steps: [{ id: "start", block: "gate" }] },
    state: {
      workflow: "deep-research",
      defHash: "h",
      spentUsd: 0,
      steps: { start: { id: "start", block: "gate", status: "done", usd: 0, ms: 0 } },
    },
    estimateUsd: 0,
    capUsd: 0.5,
    detail: { title: "EVs", units: { one: "section", many: "sections" }, signOff: false },
  });

  beforeAll(async () => {
    harness = await createHarness({
      useRealDb: true,
      fixtures: {
        userId: ownerId,
        clerkUserId: "clerk_u_wfr_b02",
        orgId,
        clerkOrgId,
        workspaceId: wsId,
      },
      routes: (fastify) =>
        registerWorkflowJobsRoutes(fastify, {
          // The real store under the caller's RLS; the default `access` (the role check under test).
          services: (f, ctx) => ({
            store: dbWorkflowJobStore(f.db, ctx),
            gate: async () => ({ ok: true }),
            settle: async () => ({ chargedUsd: 0, charged: true }),
            price: async (usd: number) => usd * 1.2,
            place: (j) => ({
              userId: j.userId,
              workspaceId: j.workspaceId,
              threadId: j.threadId,
              orgId: j.orgId,
            }),
            log: f.log,
            now: () => new Date(),
            heartbeatMs: 50,
          }),
        }),
    });
    const m = harness.migratorClient!;
    await m`INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES (${orgId}, ${clerkOrgId}, 'Org WFR', false)
            ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`INSERT INTO users (id, email, name, clerk_user_id) VALUES
              (${ownerId}, 'wfr-owner@rls.test', 'Owner', 'clerk_u_wfr_b02'),
              (${editorId}, 'wfr-editor@rls.test', 'Editor', 'clerk_u_wfr_b03'),
              (${viewerId}, 'wfr-viewer@rls.test', 'Viewer', 'clerk_u_wfr_b04'),
              (${outsiderId}, 'wfr-outsider@rls.test', 'Outsider', 'clerk_u_wfr_b05')
            ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'WS WFR', ${ownerId}, ${orgId})
            ON CONFLICT (id) DO NOTHING`;
    // The outsider is in the same company but not a member of this workspace.
    await m`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
              (${wsId}, ${ownerId}, 'owner'), (${wsId}, ${editorId}, 'editor'), (${wsId}, ${viewerId}, 'viewer')
            ON CONFLICT DO NOTHING`;
    await m`INSERT INTO moe_runs (id, workspace_id, user_id, title, status)
            VALUES (${runId}, ${wsId}, ${ownerId}, 'Jobs', 'completed')`;
    const store = dbWorkflowJobStore(harness.fastify.db, { userId: ownerId, orgId });
    for (const k of Object.keys(jobs) as (keyof typeof jobs)[])
      jobs[k] = (await store.insert(job())).id;
  });

  afterAll(async () => {
    if (!harness) return;
    const m = harness.migratorClient!;
    await m`DELETE FROM workflow_jobs WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM moe_runs WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspaces WHERE id = ${wsId}`;
    await m`DELETE FROM users WHERE id IN (${ownerId}, ${editorId}, ${viewerId}, ${outsiderId})`;
    await m`DELETE FROM orgs WHERE id = ${orgId}`;
    await harness.close();
  });

  const statusOf = async (jobId: string) =>
    (
      await harness.migratorClient!<{ status: string }[]>`
      SELECT status FROM workflow_jobs WHERE id = ${jobId}`
    )[0]?.status;

  it("a viewer can read the job but can't Start, Stop or Decline it", async () => {
    const read = await call("GET", jobs.viewer, null, viewerId);
    expect(read.statusCode).toBe(200);
    expect(read.json()).toMatchObject({ id: jobs.viewer, status: "offered" });
    for (const verb of ["start", "stop", "decline"]) {
      const res = await call("POST", jobs.viewer, verb, viewerId);
      expect(res.statusCode, verb).toBe(403);
      expect(res.json(), verb).toMatchObject({
        error: "insufficient_role",
        requiredRole: "editor",
      });
    }
    expect(await statusOf(jobs.viewer)).toBe("offered");
  });

  it("someone outside the workspace gets 404 for all four, even in the same company", async () => {
    expect((await call("GET", jobs.outsider, null, outsiderId)).statusCode).toBe(404);
    for (const verb of ["start", "stop", "decline"])
      expect((await call("POST", jobs.outsider, verb, outsiderId)).statusCode, verb).toBe(404);
    expect(await statusOf(jobs.outsider)).toBe("offered");
  });

  it("an editor can read, Decline and Stop, but cannot Start a job they do not own", async () => {
    expect((await call("GET", jobs.decline, null, editorId)).statusCode).toBe(200);

    const declined = await call("POST", jobs.decline, "decline", editorId);
    expect(declined.statusCode).toBe(200);
    expect(declined.json()).toMatchObject({ id: jobs.decline, status: "declined" });

    // The owner pays, so another editor's Start is refused and the job stays offered.
    const started = await call("POST", jobs.start, "start", editorId);
    expect(started.statusCode).toBe(403);
    expect(started.json()).toMatchObject({ error: "not_owner" });
    expect(await statusOf(jobs.start)).toBe("offered");

    const byOwner = await call("POST", jobs.start, "start", ownerId);
    expect(byOwner.statusCode).toBe(201);
    expect(byOwner.json()).toMatchObject({ id: jobs.start, status: "running" });

    const stopped = await call("POST", jobs.start, "stop", editorId);
    expect(stopped.statusCode).toBe(200);
    expect(stopped.json()).toMatchObject({ id: jobs.start });
    // The session settles (stopped, or done if it ended first): it is no longer running.
    await vi.waitFor(async () => expect(await statusOf(jobs.start)).not.toBe("running"), {
      timeout: 10_000,
      interval: 50,
    });
  });
});
