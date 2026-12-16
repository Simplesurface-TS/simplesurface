import "dotenv/config";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import clerkAuthPlugin from "../../../plugins/clerk-auth.js";
import workspaceRoutes from "../index.js";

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

describe.runIf(RUN)("workspace archive / unarchive", () => {
  const orgId = "00000000-0000-0000-0093-000000000001";
  const clerkOrgId = "clerk_archive_0093";
  const ownerId = "00000000-0000-0000-0093-000000000002";
  const clerkOwnerId = "clerk_user_archive_owner_0093";
  const viewerId = "00000000-0000-0000-0093-000000000003";
  const clerkViewerId = "clerk_user_archive_viewer_0093";
  const outsiderId = "00000000-0000-0000-0093-000000000004";
  const clerkOutsiderId = "clerk_user_archive_outsider_0093";
  const wsActive = "00000000-0000-0000-0093-000000000005";
  const wsToArchive = "00000000-0000-0000-0093-000000000006";
  const wsViewerOwned = "00000000-0000-0000-0093-000000000007";

  let harness: Awaited<ReturnType<typeof startHarness>>;

  // No request in this file sends a body (every call here is a GET or a
  // bodyless PATCH) — omitting Content-Type avoids Fastify's default JSON
  // parser 400ing on "Content-Type: application/json" with an empty body
  // (the same gotcha apiFetch's real-client path already guards against,
  // see apps/web/lib/api.ts:110-116; `fastify.inject()` bypasses that
  // wrapper, so the test headers must avoid it directly).
  const ownerHeaders = {
    "x-test-user-id": ownerId,
    "x-test-clerk-org-id": clerkOrgId,
  };
  const viewerHeaders = {
    "x-test-user-id": viewerId,
    "x-test-clerk-org-id": clerkOrgId,
  };
  const outsiderHeaders = {
    "x-test-user-id": outsiderId,
    "x-test-clerk-org-id": clerkOrgId,
  };

  beforeAll(async () => {
    harness = await startHarness();
    const m = harness.migratorClient;

    await m`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES
        (${orgId}, ${clerkOrgId}, 'Archive Org 0093')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${ownerId}, 'archive-owner-0093@rls.test', 'Archive Owner 0093', ${clerkOwnerId}),
        (${viewerId}, 'archive-viewer-0093@rls.test', 'Archive Viewer 0093', ${clerkViewerId}),
        (${outsiderId}, 'archive-outsider-0093@rls.test', 'Archive Outsider 0093', ${clerkOutsiderId})
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${wsActive}, 'Archive WS Active', ${ownerId}, ${orgId}),
        (${wsToArchive}, 'Archive WS To Archive', ${ownerId}, ${orgId}),
        (${wsViewerOwned}, 'Archive WS Viewer-Accessible', ${ownerId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO workspace_members (workspace_id, user_id, role, position, folder_id) VALUES
        (${wsActive}, ${ownerId}, 'owner', 0, NULL),
        (${wsToArchive}, ${ownerId}, 'owner', 1, NULL),
        (${wsViewerOwned}, ${ownerId}, 'owner', 2, NULL),
        (${wsViewerOwned}, ${viewerId}, 'viewer', 0, NULL)
      ON CONFLICT (workspace_id, user_id) DO UPDATE SET
        role = excluded.role,
        position = excluded.position`;
  });

  afterAll(async () => {
    const m = harness.migratorClient;
    await m`DELETE FROM workspace_members WHERE user_id IN (${ownerId}, ${viewerId}, ${outsiderId})`;
    await m`DELETE FROM workspaces WHERE owner_id = ${ownerId}`;
    await m`DELETE FROM users WHERE id IN (${ownerId}, ${viewerId}, ${outsiderId})`;
    await m`DELETE FROM orgs WHERE id = ${orgId}`;
    await harness.close();
  });

  it("defaults GET /workspaces to active only (archived workspaces stay out)", async () => {
    // Baseline: before archiving, both active workspaces show up.
    const res = await harness.fastify.inject({
      method: "GET",
      url: "/workspaces",
      headers: ownerHeaders,
    });
    expect(res.statusCode).toBe(200);
    const list = JSON.parse(res.body) as Array<{ id: string; status?: string }>;
    const ids = list.map((w) => w.id);
    expect(ids).toContain(wsActive);
    expect(ids).toContain(wsToArchive);
  });

  it("archives a workspace at editor-or-higher (owner) and hides it from the default list", async () => {
    const archiveRes = await harness.fastify.inject({
      method: "PATCH",
      url: `/workspaces/${wsToArchive}/archive`,
      headers: ownerHeaders,
    });
    expect(archiveRes.statusCode).toBe(200);
    const archived = JSON.parse(archiveRes.body) as { status: string };
    expect(archived.status).toBe("archived");

    const listRes = await harness.fastify.inject({
      method: "GET",
      url: "/workspaces",
      headers: ownerHeaders,
    });
    const list = JSON.parse(listRes.body) as Array<{ id: string }>;
    expect(list.map((w) => w.id)).not.toContain(wsToArchive);
    expect(list.map((w) => w.id)).toContain(wsActive);
  });

  it("surfaces the archived workspace via ?status=archived", async () => {
    const res = await harness.fastify.inject({
      method: "GET",
      url: "/workspaces?status=archived",
      headers: ownerHeaders,
    });
    expect(res.statusCode).toBe(200);
    const list = JSON.parse(res.body) as Array<{ id: string; status?: string }>;
    expect(list.map((w) => w.id)).toContain(wsToArchive);
    expect(list.map((w) => w.id)).not.toContain(wsActive);
  });

  it("rejects an unknown ?status value", async () => {
    const res = await harness.fastify.inject({
      method: "GET",
      url: "/workspaces?status=bogus",
      headers: ownerHeaders,
    });
    expect(res.statusCode).toBe(400);
  });

  it("unarchives and restores default-list visibility", async () => {
    const unarchiveRes = await harness.fastify.inject({
      method: "PATCH",
      url: `/workspaces/${wsToArchive}/unarchive`,
      headers: ownerHeaders,
    });
    expect(unarchiveRes.statusCode).toBe(200);
    const unarchived = JSON.parse(unarchiveRes.body) as { status: string };
    expect(unarchived.status).toBe("active");

    const listRes = await harness.fastify.inject({
      method: "GET",
      url: "/workspaces",
      headers: ownerHeaders,
    });
    const list = JSON.parse(listRes.body) as Array<{ id: string }>;
    expect(list.map((w) => w.id)).toContain(wsToArchive);
  });

  it("allows an editor-or-higher member (viewer excluded) — viewer gets 403", async () => {
    const res = await harness.fastify.inject({
      method: "PATCH",
      url: `/workspaces/${wsViewerOwned}/archive`,
      headers: viewerHeaders,
    });
    expect(res.statusCode).toBe(403);
    const body = JSON.parse(res.body) as {
      error: string;
      requiredRole: string;
      currentRole: string;
    };
    expect(body.error).toBe("insufficient_role");
    expect(body.requiredRole).toBe("editor");
    expect(body.currentRole).toBe("viewer");
  });

  it("returns 404 (not 403) for a non-member trying to archive", async () => {
    const res = await harness.fastify.inject({
      method: "PATCH",
      url: `/workspaces/${wsActive}/archive`,
      headers: outsiderHeaders,
    });
    expect(res.statusCode).toBe(404);
  });
});
