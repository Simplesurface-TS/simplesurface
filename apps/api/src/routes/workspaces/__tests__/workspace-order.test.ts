import "dotenv/config";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import clerkAuthPlugin from "../../../plugins/clerk-auth.js";
import workspaceRoutes from "../index.js";
import folderRoutes from "../../folders/index.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

async function startHarness(): Promise<{
  fastify: FastifyInstance;
  runtimeClient: ReturnType<typeof postgres>;
  migratorClient: ReturnType<typeof postgres>;
  close: () => Promise<void>;
}> {
  process.env.NODE_ENV =
    process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");
  process.env.ENABLE_TEST_AUTH = "1";

  const runtimeClient = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });
  const migratorClient = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
  const db = drizzle(runtimeClient);
  const adminDb = drizzle(migratorClient);

  const fastify = Fastify({ logger: false });
  fastify.decorate("db", db as unknown as FastifyInstance["db"]);
  fastify.decorate("adminDb", adminDb as unknown as FastifyInstance["adminDb"]);
  await fastify.register(clerkAuthPlugin, {});
  await fastify.register(workspaceRoutes);
  await fastify.register(folderRoutes);
  await fastify.ready();

  return {
    fastify,
    runtimeClient,
    migratorClient,
    async close() {
      await fastify.close();
      await runtimeClient.end();
      await migratorClient.end();
    },
  };
}

describe.runIf(RUN)("workspace and folder creation order", () => {
  const orgId = "00000000-0000-0000-0091-000000000001";
  const clerkOrgId = "clerk_order_0091";
  const userId = "00000000-0000-0000-0091-000000000002";
  const clerkUserId = "clerk_user_order_0091";
  const folderId = "00000000-0000-0000-0091-000000000003";
  const wsA = "00000000-0000-0000-0091-000000000004";
  const wsB = "00000000-0000-0000-0091-000000000005";
  const wsInsideFolder = "00000000-0000-0000-0091-000000000006";
  const folderA = "00000000-0000-0000-0091-000000000007";
  const folderB = "00000000-0000-0000-0091-000000000008";

  let harness: Awaited<ReturnType<typeof startHarness>>;

  const authHeaders = {
    "content-type": "application/json",
    "x-test-user-id": userId,
    "x-test-clerk-org-id": clerkOrgId,
  };

  beforeAll(async () => {
    harness = await startHarness();
    const m = harness.migratorClient;

    await m`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES
        (${orgId}, ${clerkOrgId}, 'Order Org 0091')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userId}, 'order0091@rls.test', 'Order User 0091', ${clerkUserId})
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`
      INSERT INTO workspace_folders (id, user_id, name, position) VALUES
        (${folderId}, ${userId}, 'Existing Folder Container', 2),
        (${folderA}, ${userId}, 'Folder A', 0),
        (${folderB}, ${userId}, 'Folder B', 7)
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${wsA}, 'Order WS A', ${userId}, ${orgId}),
        (${wsB}, 'Order WS B', ${userId}, ${orgId}),
        (${wsInsideFolder}, 'Order WS Inside Folder', ${userId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO workspace_members (workspace_id, user_id, role, position, folder_id) VALUES
        (${wsA}, ${userId}, 'owner', 0, NULL),
        (${wsB}, ${userId}, 'owner', 3, NULL),
        (${wsInsideFolder}, ${userId}, 'owner', 99, ${folderId})
      ON CONFLICT (workspace_id, user_id) DO UPDATE SET
        position = excluded.position,
        folder_id = excluded.folder_id`;
  });

  afterAll(async () => {
    const m = harness.migratorClient;
    await m`DELETE FROM workspace_members WHERE user_id = ${userId}`;
    await m`DELETE FROM workspaces WHERE owner_id = ${userId}`;
    await m`DELETE FROM workspace_folders WHERE user_id = ${userId}`;
    await m`DELETE FROM users WHERE id = ${userId}`;
    await m`DELETE FROM orgs WHERE id = ${orgId}`;
    await harness.close();
  });

  it("creates new loose workspaces after the existing loose workspace tail", async () => {
    const res = await harness.fastify.inject({
      method: "POST",
      url: "/workspaces",
      headers: authHeaders,
      payload: { name: "New Bottom Workspace", description: null },
    });
    expect(res.statusCode).toBe(201);
    const created = JSON.parse(res.body) as { id: string };

    const rows = await harness.migratorClient`
      SELECT position, folder_id
      FROM workspace_members
      WHERE workspace_id = ${created.id} AND user_id = ${userId}`;
    expect(rows[0]).toMatchObject({ position: 4, folder_id: null });
  });

  it("creates new folders after the existing folder tail", async () => {
    const res = await harness.fastify.inject({
      method: "POST",
      url: "/folders",
      headers: authHeaders,
      payload: { name: "New Bottom Folder" },
    });
    expect(res.statusCode).toBe(201);
    const created = JSON.parse(res.body) as { id: string; position: number };
    expect(created.position).toBe(8);

    const rows = await harness.migratorClient`
      SELECT position
      FROM workspace_folders
      WHERE id = ${created.id} AND user_id = ${userId}`;
    expect(rows[0]?.position).toBe(8);
  });
});
