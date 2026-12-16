// Deleting a workspace removes its files in the bucket as well as its rows (they were left behind with no row to find
// them). DB-backed: skipped without DATABASE_URL. The bucket is stubbed.
import "dotenv/config";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import type * as GcsCleanup from "../../../lib/gcs-cleanup.js";
import { drizzle } from "drizzle-orm/postgres-js";

const deleted = vi.hoisted(() => ({
  calls: [] as string[][],
  failWith: null as null | { id: string; error: string }[],
}));
vi.mock("../../../lib/gcs-cleanup.js", async (orig) => ({
  ...(await orig<typeof GcsCleanup>()),
  deleteWorkspaceObjects: async (ids: string[]) => {
    deleted.calls.push(ids);
    return deleted.failWith
      ? { ok: [], failed: deleted.failWith }
      : { ok: ids, failed: [] as { id: string; error: string }[] };
  },
}));

import clerkAuthPlugin from "../../../plugins/clerk-auth.js";
import workspaceRoutes from "../index.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("DELETE /workspaces/:id removes its bucket files", () => {
  const orgId = "00000000-0000-0000-0094-000000000001";
  const ownerId = "00000000-0000-0000-0094-000000000002";
  const editorId = "00000000-0000-0000-0094-000000000003";
  const wsOwned = "00000000-0000-0000-0094-000000000004";
  const wsShared = "00000000-0000-0000-0094-000000000005";
  const wsGone = "00000000-0000-0000-0094-000000000006";
  const clerkOrgId = "clerk_wsdelete_0094";

  let fastify: FastifyInstance;
  let runtime: ReturnType<typeof postgres>;
  let migrator: ReturnType<typeof postgres>;
  const as = (userId: string) => ({ "x-test-user-id": userId, "x-test-clerk-org-id": clerkOrgId });

  beforeAll(async () => {
    process.env.NODE_ENV =
      process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");
    process.env.ENABLE_TEST_AUTH = "1";
    runtime = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });
    migrator = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    fastify = Fastify({ logger: false });
    fastify.decorate("db", drizzle(runtime) as unknown as FastifyInstance["db"]);
    fastify.decorate("adminDb", drizzle(migrator) as unknown as FastifyInstance["adminDb"]);
    await fastify.register(clerkAuthPlugin, {});
    await fastify.register(workspaceRoutes);
    await fastify.ready();

    await migrator`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, ${clerkOrgId}, 'WS delete org')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${ownerId}, 'wsdelete-owner@rls.test', 'Owner', 'clerk_user_wsdelete_owner'),
        (${editorId}, 'wsdelete-editor@rls.test', 'Editor', 'clerk_user_wsdelete_editor')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${wsOwned}, 'To delete', ${ownerId}, ${orgId}),
        (${wsShared}, 'Not the editor''s to delete', ${ownerId}, ${orgId}),
        (${wsGone}, 'Delete, bucket down', ${ownerId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_members (workspace_id, user_id, role, position) VALUES
        (${wsOwned}, ${ownerId}, 'owner', 0), (${wsShared}, ${ownerId}, 'owner', 1),
        (${wsGone}, ${ownerId}, 'owner', 2), (${wsShared}, ${editorId}, 'editor', 0)
      ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = excluded.role`;
  });

  beforeEach(() => {
    deleted.calls.length = 0;
    deleted.failWith = null;
  });

  afterAll(async () => {
    await migrator`DELETE FROM workspace_members WHERE user_id IN (${ownerId}, ${editorId})`;
    await migrator`DELETE FROM workspaces WHERE owner_id = ${ownerId}`;
    await migrator`DELETE FROM users WHERE id IN (${ownerId}, ${editorId})`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await fastify.close();
    await runtime.end();
    await migrator.end();
  });

  it("the owner's delete removes the row and asks the bucket to remove the workspace's files", async () => {
    const res = await fastify.inject({
      method: "DELETE",
      url: `/workspaces/${wsOwned}`,
      headers: as(ownerId),
    });
    expect(res.statusCode).toBe(204);
    await vi.waitFor(() => expect(deleted.calls).toEqual([[wsOwned]]));
    const [{ n }] = await migrator`SELECT count(*)::int AS n FROM workspaces WHERE id = ${wsOwned}`;
    expect(n).toBe(0);
  });

  it("someone who is not the owner deletes nothing, in the database or the bucket", async () => {
    const res = await fastify.inject({
      method: "DELETE",
      url: `/workspaces/${wsShared}`,
      headers: as(editorId),
    });
    expect(res.statusCode).not.toBe(204);
    await new Promise((r) => setTimeout(r, 100));
    expect(deleted.calls).toEqual([]);
    const [{ n }] =
      await migrator`SELECT count(*)::int AS n FROM workspaces WHERE id = ${wsShared}`;
    expect(n).toBe(1);
  });

  it("a bucket failure is logged and never fails the delete", async () => {
    deleted.failWith = [{ id: wsGone, error: "bucket down" }];
    const res = await fastify.inject({
      method: "DELETE",
      url: `/workspaces/${wsGone}`,
      headers: as(ownerId),
    });
    expect(res.statusCode).toBe(204);
    await vi.waitFor(() => expect(deleted.calls).toEqual([[wsGone]]));
  });
});
