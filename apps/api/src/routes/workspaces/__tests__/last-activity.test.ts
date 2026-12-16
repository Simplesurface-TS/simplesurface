import "dotenv/config";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import clerkAuthPlugin from "../../../plugins/clerk-auth.js";
import workspaceRoutes from "../index.js";

/**
 * Home v3 — GET /workspaces returns `lastActivityAt`: the latest of the
 * workspace's creation, the last Moe message there, and the
 * last document save. Home's "Recent" sorts by it.
 */

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("GET /workspaces lastActivityAt", () => {
  const orgId = "00000000-0000-0000-0b33-000000000001";
  const clerkOrgId = "clerk_last_activity_0b33";
  const userId = "00000000-0000-0000-0b33-000000000002";
  const clerkUserId = "clerk_user_last_activity_0b33";
  const wsQuiet = "00000000-0000-0000-0b33-000000000003";
  const wsMoe = "00000000-0000-0000-0b33-000000000004";
  const wsDoc = "00000000-0000-0000-0b33-000000000005";
  // Another user in the same org, and a user in another org, each with newer activity in their own workspace.
  const userB = "00000000-0000-0000-0b33-000000000006";
  const wsB = "00000000-0000-0000-0b33-000000000007";
  const otherOrg = "00000000-0000-0000-0b33-000000000008";
  const userC = "00000000-0000-0000-0b33-000000000009";
  const wsC = "00000000-0000-0000-0b33-00000000000a";

  let fastify: FastifyInstance;
  let runtimeClient: ReturnType<typeof postgres>;
  let m: ReturnType<typeof postgres>;

  beforeAll(async () => {
    process.env.NODE_ENV =
      process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");
    process.env.ENABLE_TEST_AUTH = "1";
    runtimeClient = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });
    m = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    fastify = Fastify({ logger: false });
    fastify.decorate("db", drizzle(runtimeClient) as unknown as FastifyInstance["db"]);
    fastify.decorate("adminDb", drizzle(m) as unknown as FastifyInstance["adminDb"]);
    await fastify.register(clerkAuthPlugin, {});
    await fastify.register(workspaceRoutes);
    await fastify.ready();

    await m`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, ${clerkOrgId}, 'Last Activity Org')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${userId}, 'lastactivity0b33@rls.test', 'Last Activity User', ${clerkUserId})
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    // All three were created on 1 Oct; Quiet was renamed or unarchived on 19 Oct.
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id, created_at, updated_at) VALUES
        (${wsQuiet}, 'Quiet', ${userId}, ${orgId}, '2026-10-01 00:00:00', '2026-10-19 00:00:00'),
        (${wsMoe}, 'Moe ran here', ${userId}, ${orgId}, '2026-10-01 00:00:00', '2026-10-01 00:00:00'),
        (${wsDoc}, 'Doc saved here', ${userId}, ${orgId}, '2026-10-01 00:00:00', '2026-10-01 00:00:00')
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO workspace_members (workspace_id, user_id, role, position) VALUES
        (${wsQuiet}, ${userId}, 'owner', 0),
        (${wsMoe}, ${userId}, 'owner', 1),
        (${wsDoc}, ${userId}, 'owner', 2)
      ON CONFLICT (workspace_id, user_id) DO NOTHING`;
    await m`
      INSERT INTO moe_runs (workspace_id, user_id, title, status, last_message_at)
      VALUES (${wsMoe}, ${userId}, 'q', 'running', '2026-10-20T09:30:00Z'),
             (${wsMoe}, ${userId}, 'older', 'completed', '2026-10-19T09:30:00Z')`;
    // A deleted run and a document in the bin never count.
    await m`
      INSERT INTO moe_runs (workspace_id, user_id, title, last_message_at, deleted_at)
      VALUES (${wsQuiet}, ${userId}, 'gone', '2026-10-21T00:00:00Z', now())`;
    await m`
      INSERT INTO documents (workspace_id, title, format, mime_type, size_bytes, updated_at, deleted_at)
      VALUES (${wsQuiet}, 'Binned', 'pdf', 'application/pdf', 0, '2026-10-21 00:00:00', now())`;

    await m`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES (${otherOrg}, 'clerk_last_activity_other_0b33', 'Other Org')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userB}, 'lastactivityB0b33@rls.test', 'B', 'clerk_user_last_activity_b_0b33'),
        (${userC}, 'lastactivityC0b33@rls.test', 'C', 'clerk_user_last_activity_c_0b33')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id, updated_at) VALUES
        (${wsB}, 'B private', ${userB}, ${orgId}, '2026-10-01 00:00:00'),
        (${wsC}, 'C private', ${userC}, ${otherOrg}, '2026-10-01 00:00:00')
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO workspace_members (workspace_id, user_id, role, position) VALUES
        (${wsB}, ${userB}, 'owner', 0), (${wsC}, ${userC}, 'owner', 0)
      ON CONFLICT (workspace_id, user_id) DO NOTHING`;
    await m`
      INSERT INTO moe_runs (workspace_id, user_id, title, last_message_at) VALUES
        (${wsB}, ${userB}, 'b', '2026-10-21T08:00:00Z'), (${wsC}, ${userC}, 'c', '2026-10-21T08:00:00Z')`;
    await m`
      INSERT INTO documents (workspace_id, title, format, mime_type, size_bytes, updated_at) VALUES
        (${wsB}, 'B doc', 'pdf', 'application/pdf', 0, '2026-10-21 08:00:00'),
        (${wsC}, 'C doc', 'pdf', 'application/pdf', 0, '2026-10-21 08:00:00')`;
    await m`
      INSERT INTO documents (workspace_id, title, format, mime_type, size_bytes, updated_at)
      VALUES (${wsDoc}, 'Doc', 'pdf', 'application/pdf', 0, '2026-10-15 12:00:00')`;
    // B is also an editor in "Moe ran here" (same company), with a newer chat still running there. Chats are private
    // (K2): it must not show as the caller's live work or move the workspace's activity.
    await m`
      INSERT INTO workspace_members (workspace_id, user_id, role, position) VALUES (${wsMoe}, ${userB}, 'editor', 1)
      ON CONFLICT (workspace_id, user_id) DO NOTHING`;
    await m`
      INSERT INTO moe_runs (workspace_id, user_id, title, status, last_message_at)
      VALUES (${wsMoe}, ${userB}, 'colleague', 'running', '2026-10-22T10:00:00Z')`;
  });

  afterAll(async () => {
    const ws = [wsQuiet, wsMoe, wsDoc, wsB, wsC];
    const people = [userId, userB, userC];
    await m`DELETE FROM moe_runs WHERE workspace_id = ANY(${ws})`;
    await m`DELETE FROM documents WHERE workspace_id = ANY(${ws})`;
    await m`DELETE FROM workspace_members WHERE user_id = ANY(${people})`;
    await m`DELETE FROM workspaces WHERE id = ANY(${ws})`;
    await m`DELETE FROM users WHERE id = ANY(${people})`;
    await m`DELETE FROM orgs WHERE id IN (${orgId}, ${otherOrg})`;
    await fastify.close();
    await runtimeClient.end();
    await m.end();
  });

  async function list() {
    const res = await fastify.inject({
      method: "GET",
      url: "/workspaces",
      headers: { "x-test-user-id": userId, "x-test-clerk-org-id": clerkOrgId },
    });
    expect(res.statusCode).toBe(200);
    return JSON.parse(res.body) as {
      id: string;
      lastActivityAt: string;
      latestRun: { status: string; lastMessageAt: string } | null;
    }[];
  }

  it("is the latest of the workspace's creation, the last Moe message and the last live document save", async () => {
    const byId = new Map((await list()).map((w) => [w.id, w]));
    // Quiet: its deleted run and binned document don't count, and neither does a rename/unarchive (updated_at
    // 19 Oct): it counts from its creation (walk P8).
    expect(byId.get(wsQuiet)!.lastActivityAt).toBe("2026-10-01T00:00:00.000Z");
    expect(byId.get(wsMoe)!.lastActivityAt).toBe("2026-10-20T09:30:00.000Z");
    expect(byId.get(wsDoc)!.lastActivityAt).toBe("2026-10-15T12:00:00.000Z");
  });

  it("carries each workspace's latest Moe run, for the switcher's live mark", async () => {
    const byId = new Map((await list()).map((w) => [w.id, w]));
    expect(byId.get(wsMoe)!.latestRun).toEqual({
      status: "running",
      lastMessageAt: "2026-10-20T09:30:00.000Z",
    });
    expect(byId.get(wsDoc)!.latestRun).toBeNull();
    expect(byId.get(wsQuiet)!.latestRun).toBeNull();
  });

  it("never lists, or borrows the activity of, another user's or another org's workspace", async () => {
    const rows = await list();
    expect(rows.map((w) => w.id).sort()).toEqual([wsQuiet, wsMoe, wsDoc].sort());
    for (const w of rows) expect(w.lastActivityAt < "2026-10-21").toBe(true);
  });

  it("a colleague's chat in the same workspace is not the caller's latest run or activity (chats are private)", async () => {
    const byId = new Map((await list()).map((w) => [w.id, w]));
    expect(byId.get(wsMoe)!.latestRun).toEqual({
      status: "running",
      lastMessageAt: "2026-10-20T09:30:00.000Z",
    });
    expect(byId.get(wsMoe)!.lastActivityAt).toBe("2026-10-20T09:30:00.000Z");
  });
});
