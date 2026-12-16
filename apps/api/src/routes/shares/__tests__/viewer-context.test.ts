// PR D (doc-reader-share) — DB-backed integration tests for
// GET /shares/:token/viewer-context (routes/shares/viewer-context.ts).
// Real Postgres (skipped without DATABASE_URL — CI's db-tests job is
// where this actually runs).
//
// Covers (sprinter brief §4.6): owner / already_copied / stranger
// resolve correctly, and a revoked/nonexistent token 404s identically
// to the public route (same anti-enumeration rule).
import "dotenv/config";
import Fastify, { type FastifyInstance } from "fastify";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import clerkAuthPlugin from "../../../plugins/clerk-auth.js";
import shareViewerContextRoutes from "../viewer-context.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

function hash(t: string): string {
  return createHash("sha256").update(t).digest("hex");
}

async function startHarness(): Promise<{
  baseUrl: string;
  migrator: ReturnType<typeof postgres>;
  close: () => Promise<void>;
}> {
  process.env.NODE_ENV =
    process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");

  const runtimeClient = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });
  const migratorClient = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
  const db = drizzle(runtimeClient);
  const adminDb = drizzle(migratorClient);

  const fastify = Fastify({ logger: false });
  fastify.decorate("db", db as unknown as FastifyInstance["db"]);
  fastify.decorate("adminDb", adminDb as unknown as FastifyInstance["adminDb"]);
  await fastify.register(clerkAuthPlugin, {});
  await fastify.register(shareViewerContextRoutes);

  await fastify.listen({ port: 0, host: "127.0.0.1" });
  const addr = fastify.server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    migrator: migratorClient,
    async close() {
      await fastify.close();
      await runtimeClient.end();
      await migratorClient.end();
    },
  };
}

describe.runIf(RUN)("GET /shares/:token/viewer-context (PR D)", () => {
  const orgId = "00000000-0000-0000-0000-000000011000";
  const otherOrgId = "00000000-0000-0000-0000-000000011001";
  const sharerId = "00000000-0000-0000-0000-000000011010";
  const strangerId = "00000000-0000-0000-0000-000000011011";
  const copiedId = "00000000-0000-0000-0000-000000011012";
  const sharerWsId = "00000000-0000-0000-0000-000000011020";
  const copiedWsId = "00000000-0000-0000-0000-000000011021";
  const docId = "00000000-0000-0000-0000-000000011030";
  const fileId = "00000000-0000-0000-0000-000000011031";
  const shareId = "00000000-0000-0000-0000-000000011040";
  const revokedShareId = "00000000-0000-0000-0000-000000011041";

  let harness: Awaited<ReturnType<typeof startHarness>>;
  const token = "test-viewer-context-token-0110-abcdefghijklmno";
  const revokedToken = "test-viewer-context-token-0110-revoked-abcdef";

  beforeAll(async () => {
    harness = await startHarness();
    const m = harness.migrator;

    await m`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES
        (${orgId}, 'clerk_org_0110', 'Org 0110'),
        (${otherOrgId}, 'clerk_org_0110_other', 'Org 0110 Other')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${sharerId}, 'sharer0110@rls.test', 'Sharer 0110', 'clerk_sharer_0110'),
        (${strangerId}, 'stranger0110@rls.test', 'Stranger 0110', 'clerk_stranger_0110'),
        (${copiedId}, 'copied0110@rls.test', 'Copied 0110', 'clerk_copied_0110')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${sharerWsId}, 'Sharer WS 0110', ${sharerId}, ${orgId}),
        (${copiedWsId}, 'Copied WS 0110', ${copiedId}, ${otherOrgId})
      ON CONFLICT (id) DO NOTHING`;
    await m`UPDATE workspaces SET created_from_share_id = ${shareId} WHERE id = ${copiedWsId}`;
    await m`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${sharerWsId}, ${sharerId}, 'owner'),
        (${copiedWsId}, ${copiedId}, 'owner')
      ON CONFLICT DO NOTHING`;
    await m`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, file_id, storage_path, version)
      VALUES (
        ${docId}, ${sharerWsId}, 'Q3 Model.xlsx', 'xlsx',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 2048,
        ${fileId}, ${`workspaces/${sharerWsId}/documents/${docId}/model.xlsx`}, 1
      )
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO document_shares (id, document_id, workspace_id, token_hash, created_by, published_version, allow_original_download)
      VALUES (${shareId}, ${docId}, ${sharerWsId}, ${hash(token)}, ${sharerId}, 1, true)
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO document_shares (id, document_id, workspace_id, token_hash, created_by, published_version, allow_original_download, revoked_at)
      VALUES (${revokedShareId}, ${docId}, ${sharerWsId}, ${hash(revokedToken)}, ${sharerId}, 1, true, now())
      ON CONFLICT (id) DO NOTHING`;
  });

  afterAll(async () => {
    if (!harness) return;
    const m = harness.migrator;
    await m`DELETE FROM document_shares WHERE id IN (${shareId}, ${revokedShareId})`;
    await m`DELETE FROM documents WHERE workspace_id = ${sharerWsId}`;
    await m`DELETE FROM workspace_members WHERE workspace_id IN (${sharerWsId}, ${copiedWsId})`;
    await m`DELETE FROM workspaces WHERE id IN (${sharerWsId}, ${copiedWsId})`;
    await m`DELETE FROM users WHERE id IN (${sharerId}, ${strangerId}, ${copiedId})`;
    await m`DELETE FROM orgs WHERE id IN (${orgId}, ${otherOrgId})`;
    await harness.close();
  });

  it("the sharer (a member of the document's workspace) -> owner", async () => {
    const resp = await fetch(`${harness.baseUrl}/shares/${token}/viewer-context`, {
      headers: { "x-test-user-id": sharerId, "x-test-clerk-org-id": "clerk_org_0110" },
    });
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as { relationship: string; workspaceId?: string };
    expect(body.relationship).toBe("owner");
    expect(body.workspaceId).toBe(sharerWsId);
  });

  it("a user who already copied this share -> already_copied, their copy's workspace", async () => {
    const resp = await fetch(`${harness.baseUrl}/shares/${token}/viewer-context`, {
      headers: { "x-test-user-id": copiedId, "x-test-clerk-org-id": "clerk_org_0110_other" },
    });
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as { relationship: string; workspaceId?: string };
    expect(body.relationship).toBe("already_copied");
    expect(body.workspaceId).toBe(copiedWsId);
  });

  it("a signed-in user with neither relationship -> stranger, no workspaceId", async () => {
    const resp = await fetch(`${harness.baseUrl}/shares/${token}/viewer-context`, {
      headers: { "x-test-user-id": strangerId, "x-test-clerk-org-id": "clerk_org_0110" },
    });
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as { relationship: string; workspaceId?: string };
    expect(body.relationship).toBe("stranger");
    expect(body.workspaceId).toBeUndefined();
  });

  it("a revoked token 404s — identical to the public route's anti-enumeration behavior", async () => {
    const resp = await fetch(`${harness.baseUrl}/shares/${revokedToken}/viewer-context`, {
      headers: { "x-test-user-id": strangerId, "x-test-clerk-org-id": "clerk_org_0110" },
    });
    expect(resp.status).toBe(404);
  });

  it("requires a session — 401 with no auth headers", async () => {
    const resp = await fetch(`${harness.baseUrl}/shares/${token}/viewer-context`);
    expect(resp.status).toBe(401);
  });
});
