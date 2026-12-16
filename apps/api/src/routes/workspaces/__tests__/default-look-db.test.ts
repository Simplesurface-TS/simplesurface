/**
 * Looks (S4): a workspace's default look for new decks (workspaces.default_look, migration 0148). PATCH /workspaces/:id
 * `defaultLook` takes only a look the Bench offers (400 `unknown_look` otherwise), from an editor or higher (a viewer is
 * refused), and null clears it; GET /workspaces/:id shows it. Looks S7: one of the workspace's own looks (its
 * templates, `ws-…`) may be its default; another workspace's is refused, even to a member of both (RLS reads each
 * workspace's looks for that workspace only). Postgres only (DATABASE_URL).
 */
import "dotenv/config";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import clerkAuthPlugin from "../../../plugins/clerk-auth.js";
import workspaceRoutes from "../index.js";
import { DEFAULT_LOOK, lookRecord } from "../../../simpleslides/bench/looks.js";
import { saveWorkspaceLook } from "../../../simpleslides/bench/workspace-looks.js";
import type { Database } from "../../../db/index.js";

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

describe.runIf(RUN)("a workspace's default look", () => {
  const orgId = "00000000-0000-0000-0148-000000000001";
  const clerkOrgId = "clerk_default_look_0148";
  const ownerId = "00000000-0000-0000-0148-000000000002";
  const clerkOwnerId = "clerk_user_default_look_owner_0148";
  const viewerId = "00000000-0000-0000-0148-000000000003";
  const clerkViewerId = "clerk_user_default_look_viewer_0148";
  const ws = "00000000-0000-0000-0148-000000000005";
  // S7: a second workspace the owner also owns, with a template look of its own.
  const ws2 = "00000000-0000-0000-0148-000000000006";

  let harness: Awaited<ReturnType<typeof startHarness>>;
  const owner = { "x-test-user-id": ownerId, "x-test-clerk-org-id": clerkOrgId };
  const viewer = { "x-test-user-id": viewerId, "x-test-clerk-org-id": clerkOrgId };
  const patch = (headers: Record<string, string>, body: unknown) =>
    harness.fastify.inject({
      method: "PATCH",
      url: `/workspaces/${ws}`,
      headers: { ...headers, "content-type": "application/json" },
      payload: JSON.stringify(body),
    });
  const stored = async () => {
    const [row] = await harness.migratorClient<{ default_look: string | null }[]>`
      SELECT default_look FROM workspaces WHERE id = ${ws}`;
    return row!.default_look;
  };

  beforeAll(async () => {
    harness = await startHarness();
    const m = harness.migratorClient;
    await m`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, ${clerkOrgId}, 'Default Look Org 0148')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${ownerId}, 'look-owner-0148@rls.test', 'Look Owner 0148', ${clerkOwnerId}),
        (${viewerId}, 'look-viewer-0148@rls.test', 'Look Viewer 0148', ${clerkViewerId})
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${ws}, 'Default Look WS', ${ownerId}, ${orgId}),
        (${ws2}, 'Default Look WS 2', ${ownerId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO workspace_members (workspace_id, user_id, role, position, folder_id) VALUES
        (${ws}, ${ownerId}, 'owner', 0, NULL),
        (${ws}, ${viewerId}, 'viewer', 0, NULL),
        (${ws2}, ${ownerId}, 'owner', 0, NULL)
      ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = excluded.role`;
  });

  afterAll(async () => {
    const m = harness.migratorClient;
    await m`DELETE FROM workspace_looks WHERE workspace_id IN (${ws}, ${ws2})`;
    await m`DELETE FROM workspace_members WHERE workspace_id IN (${ws}, ${ws2})`;
    await m`DELETE FROM workspaces WHERE id IN (${ws}, ${ws2})`;
    await m`DELETE FROM users WHERE id IN (${ownerId}, ${viewerId})`;
    await m`DELETE FROM orgs WHERE id = ${orgId}`;
    await harness.close();
  });

  it("a workspace has none until one is set (the column is nullable, no backfill)", async () => {
    expect(await stored()).toBeNull();
    const res = await harness.fastify.inject({
      method: "GET",
      url: `/workspaces/${ws}`,
      headers: owner,
    });
    expect(res.statusCode).toBe(200);
    expect((JSON.parse(res.body) as { defaultLook: string | null }).defaultLook).toBeNull();
  });

  it("an owner sets an offered look; GET shows it; null clears it", async () => {
    const res = await patch(owner, { defaultLook: DEFAULT_LOOK });
    expect(res.statusCode).toBe(200);
    expect((JSON.parse(res.body) as { defaultLook: string }).defaultLook).toBe(DEFAULT_LOOK);
    expect(await stored()).toBe(DEFAULT_LOOK);
    const got = await harness.fastify.inject({
      method: "GET",
      url: `/workspaces/${ws}`,
      headers: owner,
    });
    expect((JSON.parse(got.body) as { defaultLook: string }).defaultLook).toBe(DEFAULT_LOOK);
    expect((await patch(owner, { defaultLook: null })).statusCode).toBe(200);
    expect(await stored()).toBeNull();
  });

  it("a look the Bench does not offer is refused 400, and nothing changes", async () => {
    await patch(owner, { defaultLook: DEFAULT_LOOK });
    const res = await patch(owner, { defaultLook: "no-such-look" });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body)).toEqual({ error: "unknown_look" });
    expect(await stored()).toBe(DEFAULT_LOOK);
  });

  it("a viewer can't set it", async () => {
    const res = await patch(viewer, { defaultLook: null });
    expect(res.statusCode).toBe(403);
    expect(await stored()).toBe(DEFAULT_LOOK);
  });

  it("a rename leaves it as it is", async () => {
    expect((await patch(owner, { name: "Default Look WS, renamed" })).statusCode).toBe(200);
    expect(await stored()).toBe(DEFAULT_LOOK);
  });

  describe("Looks S7: a template look as the default", () => {
    /** A template look saved in `workspaceId` (as "Use my template" saves one), and its catalogue id. */
    const templateLook = async (workspaceId: string, name: string) => {
      const rec = lookRecord("editorial") ?? lookRecord(DEFAULT_LOOK);
      expect(rec).not.toBeNull();
      const look = await saveWorkspaceLook(drizzle(harness.migratorClient) as unknown as Database, {
        workspaceId,
        rec: { ...rec!, name },
        logo: null,
        sourceDocumentId: null,
        createdBy: ownerId,
      });
      expect(look.id).toMatch(/^ws-/);
      return look.id;
    };

    it("the workspace's own template look can be its default", async () => {
      const own = await templateLook(ws, "Acme Brand");
      const res = await patch(owner, { defaultLook: own });
      expect(res.statusCode).toBe(200);
      expect((JSON.parse(res.body) as { defaultLook: string }).defaultLook).toBe(own);
      expect(await stored()).toBe(own);
    });

    it("another workspace's template look is refused 400, even to an owner of both, and nothing changes", async () => {
      const before = await stored();
      const theirs = await templateLook(ws2, "Other Brand");
      const res = await patch(owner, { defaultLook: theirs });
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body)).toEqual({ error: "unknown_look" });
      expect(await stored()).toBe(before);
      // A `ws-` id no workspace has is refused too.
      const none = await patch(owner, { defaultLook: "ws-00000000-0000-4000-8000-0000000000ff" });
      expect(none.statusCode).toBe(400);
      // In its own workspace it is offered.
      const ownWs = await harness.fastify.inject({
        method: "PATCH",
        url: `/workspaces/${ws2}`,
        headers: { ...owner, "content-type": "application/json" },
        payload: JSON.stringify({ defaultLook: theirs }),
      });
      expect(ownWs.statusCode).toBe(200);
    });
  });
});
