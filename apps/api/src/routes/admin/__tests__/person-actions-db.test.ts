// A3 (28 Oct) — the person page's actions against a real Postgres (DB-backed, `describe.runIf`, skipped without
// DATABASE_URL): adding to the balance lands in the ledger with its reason and one audit row; Stop flips a running chat
// to stopped (and only a running one); the publish permission and Make/Remove admin change the right columns; the
// person read carries money, chats with their workspace, and the Bench workspaces marked as tests.
import "dotenv/config";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import type { Database } from "../../../db/index.js";
import * as schema from "../../../db/schema.js";
import adminUsersRoutes from "../users.js";
import adminRoutes from "../index.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("admin person actions — DB-backed", () => {
  const id = (n: number) => `00000000-0000-0000-a3a3-0000000000${String(n).padStart(2, "0")}`;
  const adminId = id(1);
  const personId = id(2);
  const otherAdminId = id(3);
  const orgId = id(4);
  const clientWs = id(5);
  const benchWs = id(6);
  const runningRun = id(7);
  const doneRun = id(8);
  const roundId = id(9);

  let migrator: ReturnType<typeof postgres>;
  let adminDb: Database;
  let app: FastifyInstance;

  beforeAll(async () => {
    migrator = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    adminDb = drizzle(migrator, { schema }) as unknown as Database;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id, role, is_admin, can_publish_moe_content) VALUES
        (${adminId}, 'admin-a3@rls.test', 'Admin A3', ${"clerk_" + adminId}, 'admin', true, true),
        (${personId}, 'person-a3@rls.test', 'Person A3', ${"clerk_" + personId}, 'member', false, false),
        (${otherAdminId}, 'other-a3@rls.test', 'Other A3', ${"clerk_" + otherAdminId}, 'member', true, true)
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_a3a3_org', 'Org A3')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${clientWs}, 'Client notes a3', ${personId}, ${orgId}),
        (${benchWs}, 'bench core a3', ${personId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${clientWs}, ${personId}, 'owner'), (${benchWs}, ${personId}, 'owner')`;
    app = Fastify({ logger: false });
    app.decorate("adminDb", adminDb as unknown as FastifyInstance["adminDb"]);
    app.decorate("redis", null);
    app.decorate("authenticate", async (request: { authUser?: unknown }) => {
      request.authUser = {
        id: adminId,
        clerkUserId: `clerk_${adminId}`,
        email: "admin-a3@rls.test",
        displayName: "Admin A3",
        activeOrgId: null,
        activeClerkOrgId: null,
      };
    });
    await app.register(adminUsersRoutes);
    await app.register(adminRoutes);
  });

  beforeEach(async () => {
    await migrator`DELETE FROM admin_audit_log WHERE actor_user_id = ${adminId}`;
    await migrator`DELETE FROM moe_runs WHERE id IN (${runningRun}, ${doneRun})`;
    await migrator`
      INSERT INTO moe_runs (id, workspace_id, user_id, title, status, round_id) VALUES
        (${runningRun}, ${clientWs}, ${personId}, 'Market size', 'running', ${roundId}),
        (${doneRun}, ${clientWs}, ${personId}, 'Done chat', 'completed', NULL)`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM admin_audit_log WHERE actor_user_id = ${adminId}`;
    await migrator`DELETE FROM credit_accounts WHERE owner_type = 'user' AND owner_id IN (${personId})`;
    await migrator`DELETE FROM moe_runs WHERE workspace_id IN (${clientWs}, ${benchWs})`;
    await migrator`DELETE FROM workspace_members WHERE workspace_id IN (${clientWs}, ${benchWs})`;
    await migrator`DELETE FROM workspaces WHERE id IN (${clientWs}, ${benchWs})`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await migrator`DELETE FROM users WHERE id IN (${adminId}, ${personId}, ${otherAdminId})`;
    await app.close();
    await migrator.end();
  });

  // In the order they were written: each comes from its own request, so their times differ.
  const audits = (action: string) =>
    migrator`SELECT action, target_id, metadata FROM admin_audit_log
             WHERE actor_user_id = ${adminId} AND action = ${action}
             ORDER BY created_at`;

  it("adds $1 with a reason: 10 more in the ledger with the reason, one audit row", async () => {
    const r = await app.inject({
      method: "POST",
      url: `/admin/users/${personId}/balance`,
      payload: { amountUsd: 1, reason: "Chat failed on 28 Oct" },
    });
    expect(r.statusCode).toBe(200);
    const rows = await migrator`
      SELECT l.kind, l.credits, l.description FROM credit_ledger l
      JOIN credit_accounts a ON a.id = l.account_id
      WHERE a.owner_type = 'user' AND a.owner_id = ${personId} AND l.kind = 'admin_grant'`;
    expect(rows).toEqual([
      { kind: "admin_grant", credits: 10, description: "Chat failed on 28 Oct" },
    ]);
    const audit = await audits("admin.users.balance_add");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      target_id: personId,
      metadata: { amountUsd: 1, reason: "Chat failed on 28 Oct" },
    });

    // The person read shows it: balance, the ledger row, the chats' workspace, the Bench workspace marked as a test.
    const view = (await app.inject({ method: "GET", url: `/admin/users/${personId}` })).json();
    expect(view.money.balanceCredits).toBeGreaterThanOrEqual(10);
    expect(view.money.ledger[0]).toMatchObject({ kind: "admin_grant", credits: 10 });
    expect(view.recentRuns.map((x: { workspaceName: string }) => x.workspaceName)).toContain(
      "Client notes a3"
    );
    const tests = Object.fromEntries(
      view.memberships.map((m: { workspaceName: string; isTest: boolean }) => [
        m.workspaceName,
        m.isTest,
      ])
    );
    expect(tests).toEqual({ "Client notes a3": false, "bench core a3": true });
  });

  it("stops a running chat (aborted, stop reason cancelled); a finished one is left alone", async () => {
    const r = await app.inject({
      method: "POST",
      url: `/admin/users/${personId}/runs/${runningRun}/stop`,
    });
    expect(r.statusCode).toBe(200);
    // No Redis here: only the row is flipped, and the reply says so.
    expect(r.json()).toEqual({ stopped: true, signalled: false, flipped: true });
    const [row] =
      await migrator`SELECT status, stop_reason, ended_at FROM moe_runs WHERE id = ${runningRun}`;
    expect(row).toMatchObject({ status: "aborted", stop_reason: "cancelled" });
    expect(row!.ended_at).not.toBeNull();

    const done = await app.inject({
      method: "POST",
      url: `/admin/users/${personId}/runs/${doneRun}/stop`,
    });
    expect(done.json()).toEqual({ stopped: false, status: "completed" });
    const [still] = await migrator`SELECT status FROM moe_runs WHERE id = ${doneRun}`;
    expect(still!.status).toBe("completed");

    // Another person's id with this chat: not theirs, 404.
    const wrong = await app.inject({
      method: "POST",
      url: `/admin/users/${otherAdminId}/runs/${doneRun}/stop`,
    });
    expect(wrong.statusCode).toBe(404);
    expect(await audits("admin.users.stop_chat")).toHaveLength(3);
  });

  it("gives and takes the publish permission, audited", async () => {
    const give = await app.inject({
      method: "POST",
      url: `/admin/users/${personId}/publish-permission`,
      payload: { canPublish: true },
    });
    expect(give.json()).toEqual({ id: personId, canPublishMoeContent: true });
    await app.inject({
      method: "POST",
      url: `/admin/users/${personId}/publish-permission`,
      payload: { canPublish: false },
    });
    const [row] = await migrator`SELECT can_publish_moe_content FROM users WHERE id = ${personId}`;
    expect(row!.can_publish_moe_content).toBe(false);
    const audit = await audits("admin.users.publish_permission");
    expect(audit.map((a) => a.metadata)).toEqual([{ canPublish: true }, { canPublish: false }]);
  });

  it("Remove admin clears both admin columns and the publish permission; you can't remove your own", async () => {
    const r = await app.inject({
      method: "PATCH",
      url: `/admin/users/${otherAdminId}/role`,
      payload: { role: "member" },
    });
    expect(r.statusCode).toBe(200);
    const [row] = await migrator`
      SELECT role, is_admin, can_publish_moe_content FROM users WHERE id = ${otherAdminId}`;
    expect(row).toEqual({ role: "member", is_admin: false, can_publish_moe_content: false });

    const back = await app.inject({
      method: "PATCH",
      url: `/admin/users/${otherAdminId}/role`,
      payload: { role: "admin" },
    });
    expect(back.json()).toMatchObject({ role: "admin", isAdmin: true });

    const self = await app.inject({
      method: "PATCH",
      url: `/admin/users/${adminId}/role`,
      payload: { role: "member" },
    });
    expect(self.statusCode).toBe(400);
    expect(self.json()).toEqual({ error: "cannot_demote_self" });
  });
});
