/**
 * simple.docs — POST /workspaces/:workspaceId/documents with
 * `format: "simpledoc"` (migration 0110).
 *
 * Asserts the create route inserts BOTH the `documents` row (native
 * shape: no GCS object) and its `simple_docs` companion (seeded Yjs
 * state + derived snapshot) in one transaction, and that a
 * non-member is refused by `requireWorkspaceAccess`.
 *
 * DB-backed (CI db-tests job; skips without DATABASE_URL).
 */
import "dotenv/config";
import Fastify, { type FastifyInstance } from "fastify";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { applyMarkdownEdit, deriveSnapshot, emptyStateUpdate } from "@simplesurface/simpledoc";

import clerkAuthPlugin from "../../../plugins/clerk-auth.js";
import documentRoutes from "../index.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("POST /workspaces/:workspaceId/documents (simpledoc)", () => {
  const orgId = "00000000-0000-0000-0000-0000005d0c01";
  const userId = "00000000-0000-0000-0000-0000005d0c02";
  const outsiderId = "00000000-0000-0000-0000-0000005d0c04";
  const clerkOrgId = "clerk_5d0c_org";
  const clerkUserId = "clerk_5d0c_user";
  const clerkOutsider = "clerk_5d0c_outsider";
  const wsId = "00000000-0000-0000-0000-0000005d0c03";

  let fastify: FastifyInstance;
  let baseUrl: string;
  let runtimeClient: ReturnType<typeof postgres>;
  let migratorClient: ReturnType<typeof postgres>;

  beforeAll(async () => {
    process.env.NODE_ENV =
      process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");

    runtimeClient = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });
    migratorClient = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    fastify = Fastify({ logger: false });
    fastify.decorate("db", drizzle(runtimeClient) as unknown as FastifyInstance["db"]);
    fastify.decorate("adminDb", drizzle(migratorClient) as unknown as FastifyInstance["adminDb"]);
    await fastify.register(clerkAuthPlugin, {});
    await fastify.register(documentRoutes);
    await fastify.listen({ port: 0, host: "127.0.0.1" });
    baseUrl = `http://127.0.0.1:${(fastify.server.address() as AddressInfo).port}`;

    await migratorClient`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, ${clerkOrgId}, 'Org 5D0C')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migratorClient`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userId}, 'u5d0c@rls.test', '5D0C User', ${clerkUserId}),
        (${outsiderId}, 'o5d0c@rls.test', '5D0C Outsider', ${clerkOutsider})
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migratorClient`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'WS 5D0C', ${userId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await migratorClient`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${wsId}, ${userId}, 'owner')
      ON CONFLICT DO NOTHING`;
  });

  afterAll(async () => {
    await migratorClient`DELETE FROM simple_docs WHERE document_id IN (SELECT id FROM documents WHERE workspace_id = ${wsId})`;
    await migratorClient`DELETE FROM documents WHERE workspace_id = ${wsId}`;
    await migratorClient`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await migratorClient`DELETE FROM workspaces WHERE id = ${wsId}`;
    await migratorClient`DELETE FROM users WHERE id IN (${userId}, ${outsiderId})`;
    await migratorClient`DELETE FROM orgs WHERE id = ${orgId}`;
    await fastify.close();
    await runtimeClient.end();
    await migratorClient.end();
  });

  const authHeaders = (uid: string, cOrg: string): Record<string, string> => ({
    "x-test-user-id": uid,
    "x-test-clerk-org-id": cOrg,
  });

  it("creates a native simple.doc row and its simple_docs companion", async () => {
    const resp = await fetch(`${baseUrl}/workspaces/${wsId}/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders(userId, clerkOrgId) },
      body: JSON.stringify({ title: "Research notes", format: "simpledoc" }),
    });
    expect(resp.status).toBe(201);
    const body = (await resp.json()) as {
      id: string;
      format: string;
      mimeType: string;
      storagePath: string | null;
      fileId: string | null;
      sizeBytes: number;
      title: string;
    };
    expect(body.format).toBe("simpledoc");
    expect(body.mimeType).toBe("application/vnd.simplesurface.simpledoc+json");
    expect(body.storagePath).toBeNull();
    expect(body.fileId).toBeNull();
    expect(body.sizeBytes).toBe(0);
    expect(body.title).toBe("Research notes");

    const rows = await migratorClient<
      { yjs_state: Buffer; content_text: string; word_count: number; version: number }[]
    >`SELECT yjs_state, content_text, word_count, version FROM simple_docs WHERE document_id = ${body.id}`;
    expect(rows).toHaveLength(1);
    expect(rows[0].version).toBe(1);
    expect(rows[0].yjs_state.byteLength).toBeGreaterThan(0);
    // The seeded state decodes to an empty document.
    const snap = deriveSnapshot(new Uint8Array(rows[0].yjs_state));
    expect(snap.text).toBe("");
    expect(rows[0].word_count).toBe(0);
  });

  it("duplicates a simpledoc with its content: the copy has its own simple_docs row (B-6)", async () => {
    const created = await fetch(`${baseUrl}/workspaces/${wsId}/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders(userId, clerkOrgId) },
      body: JSON.stringify({ title: "Market notes", format: "simpledoc" }),
    });
    const source = (await created.json()) as { id: string };
    const state = applyMarkdownEdit(
      emptyStateUpdate(),
      "replace",
      "# Market\n\nThe pod market grew last year."
    );
    await migratorClient`UPDATE simple_docs SET yjs_state = ${Buffer.from(state)} WHERE document_id = ${source.id}`;

    const resp = await fetch(`${baseUrl}/documents/${source.id}/duplicate`, {
      method: "POST",
      headers: authHeaders(userId, clerkOrgId),
    });
    expect(resp.status).toBe(201);
    const copy = (await resp.json()) as { id: string; format: string; title: string };
    expect(copy.id).not.toBe(source.id);
    expect(copy.format).toBe("simpledoc");
    expect(copy.title).toBe("Market notes Copy");
    const rows = await migratorClient<{ yjs_state: Buffer; content_text: string }[]>`
      SELECT yjs_state, content_text FROM simple_docs WHERE document_id = ${copy.id}`;
    expect(rows).toHaveLength(1);
    expect(deriveSnapshot(new Uint8Array(rows[0]!.yjs_state)).text).toContain(
      "The pod market grew last year."
    );
    expect(rows[0]!.content_text).toContain("The pod market grew last year.");
  });

  it("refuses a non-member (requireWorkspaceAccess)", async () => {
    const resp = await fetch(`${baseUrl}/workspaces/${wsId}/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders(outsiderId, clerkOrgId) },
      body: JSON.stringify({ title: "nope", format: "simpledoc" }),
    });
    expect(resp.status).toBeGreaterThanOrEqual(403);
    expect(resp.status).toBeLessThan(405);
    const leaked = await migratorClient`
      SELECT 1 FROM documents WHERE workspace_id = ${wsId} AND title = 'nope'`;
    expect(leaked).toHaveLength(0);
  });
});
