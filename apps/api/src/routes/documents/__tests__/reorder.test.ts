/**
 * FIXES-AUDIT-2026-07-10 PR 2 — pins the send-after-commit ordering for
 * PATCH /workspaces/:workspaceId/documents/reorder.
 *
 * This is the exact sibling of the original workspace-order prod bug
 * (#641): before this PR the handler sent its 200 from INSIDE the
 * `withRLS` callback, so a client that immediately refetched the sidebar
 * order on its OWN connection could race the transaction's COMMIT and see
 * the OLD order. No test anywhere pinned this — the "workspace-order
 * regression test" #641's message referred to does not exist at HEAD.
 *
 * This test asserts: write → 200 response → an IMMEDIATE re-read on a
 * SECOND Postgres connection sees the new order. Fails on revert to the
 * pre-fix send-inside-withRLS shape under load; deterministically passes
 * post-fix since the response only returns after `withRLS` resolves
 * (i.e. after COMMIT).
 *
 * DB-backed (CI db-tests job; skips without DATABASE_URL).
 */
import "dotenv/config";
import Fastify, { type FastifyInstance } from "fastify";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";

import clerkAuthPlugin from "../../../plugins/clerk-auth.js";
import documentRoutes from "../index.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("PATCH /workspaces/:workspaceId/documents/reorder", () => {
  const orgId = "00000000-0000-0000-0000-000000d0e001";
  const userId = "00000000-0000-0000-0000-000000d0e002";
  const clerkOrgId = "clerk_d0e_org";
  const clerkUserId = "clerk_d0e_user";
  const wsId = "00000000-0000-0000-0000-000000d0e003";
  const docAId = "00000000-0000-0000-0000-000000d0e0a1";
  const docBId = "00000000-0000-0000-0000-000000d0e0a2";
  const docCId = "00000000-0000-0000-0000-000000d0e0a3";

  let fastify: FastifyInstance;
  let baseUrl: string;
  // Two independent connections — the runtime connection the route uses
  // (via fastify.db) and a SEPARATE admin (BYPASSRLS) connection standing
  // in for "another browser tab / a refetch immediately after the
  // response". Admin, not another plain runtime connection: a raw runtime
  // connection carries no RLS session context (no app.current_user_id /
  // app.current_org_id — those are only ever SET LOCAL inside a
  // `withRLS`-scoped transaction), so a bare re-read on it sees ZERO rows
  // regardless of the commit race, which isn't the property this test is
  // pinning. The commit-timing race is fully exercised by using a
  // DIFFERENT physical connection than the one that wrote — RLS scoping
  // is an orthogonal concern already covered elsewhere.
  let runtimeClient: ReturnType<typeof postgres>;
  let migratorClient: ReturnType<typeof postgres>;

  beforeAll(async () => {
    process.env.NODE_ENV =
      process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");

    runtimeClient = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });
    migratorClient = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    const db = drizzle(runtimeClient);
    const adminDb = drizzle(migratorClient);

    fastify = Fastify({ logger: false });
    fastify.decorate("db", db as unknown as FastifyInstance["db"]);
    fastify.decorate("adminDb", adminDb as unknown as FastifyInstance["adminDb"]);
    await fastify.register(clerkAuthPlugin, {});
    await fastify.register(documentRoutes);
    await fastify.listen({ port: 0, host: "127.0.0.1" });
    const addr = fastify.server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    await migratorClient`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, ${clerkOrgId}, 'Org D0E')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migratorClient`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userId}, 'ud0e@rls.test', 'D0E User', ${clerkUserId})
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migratorClient`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${wsId}, 'WS D0E', ${userId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await migratorClient`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${wsId}, ${userId}, 'owner')
      ON CONFLICT DO NOTHING`;
  });

  afterAll(async () => {
    await migratorClient`DELETE FROM documents WHERE workspace_id = ${wsId}`;
    await migratorClient`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await migratorClient`DELETE FROM workspaces WHERE id = ${wsId}`;
    await migratorClient`DELETE FROM users WHERE id = ${userId}`;
    await migratorClient`DELETE FROM orgs WHERE id = ${orgId}`;
    await fastify.close();
    await runtimeClient.end();
    await migratorClient.end();
  });

  function authHeaders(): Record<string, string> {
    return { "x-test-user-id": userId, "x-test-clerk-org-id": clerkOrgId };
  }

  it("write → 200 → an immediate re-read on a second connection sees the new order", async () => {
    // size_bytes has no SQL-level DEFAULT (migration 0017 only sets NOT
    // NULL; drizzle's schema.ts `.default(0)` is an application-layer
    // default that only applies through drizzle's own insert() builder,
    // not this raw SQL fixture) — must be listed explicitly.
    await migratorClient`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, position, uploaded_by) VALUES
        (${docAId}, ${wsId}, 'A', 'docx',
         'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 0, 0, ${userId}),
        (${docBId}, ${wsId}, 'B', 'docx',
         'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 0, 1, ${userId}),
        (${docCId}, ${wsId}, 'C', 'docx',
         'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 0, 2, ${userId})
      ON CONFLICT (id) DO NOTHING`;

    // New order: C, A, B.
    const resp = await fetch(`${baseUrl}/workspaces/${wsId}/documents/reorder`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...authHeaders() },
      body: JSON.stringify({ documentIds: [docCId, docAId, docBId] }),
    });
    expect(resp.status).toBe(200);

    // Re-read on a DIFFERENT (admin) connection immediately after the
    // response — this is exactly the race #641's pattern exists to close.
    const rows = await migratorClient<{ id: string; position: number }[]>`
      SELECT id, position FROM documents WHERE workspace_id = ${wsId} ORDER BY position ASC`;
    expect(rows.map((r) => r.id)).toEqual([docCId, docAId, docBId]);
    expect(rows.map((r) => r.position)).toEqual([0, 1, 2]);
  });
});
