// Doc-sharing PR B — DB-backed integration tests for the owner routes
// (routes/documents/shares.ts) and the public reader routes
// (routes/public/shares.ts). Real Postgres (skipped without
// DATABASE_URL — CI's db-tests job is where this actually runs; see
// SPRINTER-BRIEF-DOC-SHARING-BACKEND.md §0 on the Windows vitest gap).
//
// Fixture uses documents.format = 'xlsx' throughout so share creation
// never calls buildPdfRendition — that path reaches a real OnlyOffice
// Document Server over the network (lib/onlyoffice/rendition.ts),
// which this suite has no business depending on. The xlsx short
// circuit (no conversion call) is exactly what PR A's own unit tests
// already pin down; here it's just how these tests stay hermetic.
//
// Covers (brief §3 B4):
//   - token hashing: plaintext never persisted
//   - RLS isolation: a non-member cannot reach another workspace's shares
//   - authz: editor is rejected (403) from all four owner routes
//   - public path resolves by token hash alone; revoked -> 404
//   - counters increment (view_count, onward_share_count)
import "dotenv/config";
import Fastify, { type FastifyInstance } from "fastify";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import clerkAuthPlugin from "../../../plugins/clerk-auth.js";
import documentSharesRoutes from "../shares.js";
import publicSharesRoutes from "../../public/shares.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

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
  await fastify.register(documentSharesRoutes);
  await fastify.register(publicSharesRoutes);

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

describe.runIf(RUN)("doc-sharing routes (migration 0105)", () => {
  const orgId = "00000000-0000-0000-0000-000000010500";
  const otherOrgId = "00000000-0000-0000-0000-000000010501";
  const ownerId = "00000000-0000-0000-0000-000000010510";
  const editorId = "00000000-0000-0000-0000-000000010511";
  const strangerId = "00000000-0000-0000-0000-000000010512";
  const wsId = "00000000-0000-0000-0000-000000010520";
  const otherWsId = "00000000-0000-0000-0000-000000010521";
  const docId = "00000000-0000-0000-0000-000000010530";
  const fileId = "00000000-0000-0000-0000-000000010531";

  let harness: Awaited<ReturnType<typeof startHarness>>;
  let shareId: string;
  let shareToken: string;

  beforeAll(async () => {
    harness = await startHarness();
    const m = harness.migrator;

    await m`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES
        (${orgId}, 'clerk_org_0105', 'Org 0105'),
        (${otherOrgId}, 'clerk_org_0105_other', 'Org 0105 Other')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${ownerId}, 'owner0105@rls.test', 'Owner 0105', 'clerk_owner_0105'),
        (${editorId}, 'editor0105@rls.test', 'Editor 0105', 'clerk_editor_0105'),
        (${strangerId}, 'stranger0105@rls.test', 'Stranger 0105', 'clerk_stranger_0105')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${wsId}, 'WS 0105', ${ownerId}, ${orgId}),
        (${otherWsId}, 'WS 0105 Other', ${strangerId}, ${otherOrgId})
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${wsId}, ${ownerId}, 'owner'),
        (${wsId}, ${editorId}, 'editor'),
        (${otherWsId}, ${strangerId}, 'owner')
      ON CONFLICT DO NOTHING`;
    // xlsx: share creation never calls buildPdfRendition (see file doc).
    await m`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, file_id, storage_path, version)
      VALUES (
        ${docId}, ${wsId}, 'Q3 Model.xlsx', 'xlsx',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 2048,
        ${fileId}, ${`workspaces/${wsId}/documents/${docId}/model.xlsx`}, 1
      )
      ON CONFLICT (id) DO NOTHING`;
  });

  afterAll(async () => {
    if (!harness) return;
    const m = harness.migrator;
    await m`DELETE FROM document_shares WHERE workspace_id IN (${wsId}, ${otherWsId})`;
    await m`DELETE FROM documents WHERE workspace_id IN (${wsId}, ${otherWsId})`;
    await m`DELETE FROM workspace_members WHERE workspace_id IN (${wsId}, ${otherWsId})`;
    await m`DELETE FROM workspaces WHERE id IN (${wsId}, ${otherWsId})`;
    await m`DELETE FROM users WHERE id IN (${ownerId}, ${editorId}, ${strangerId})`;
    await m`DELETE FROM orgs WHERE id IN (${orgId}, ${otherOrgId})`;
    await harness.close();
  });

  const ownerHeaders = () => ({
    "x-test-user-id": ownerId,
    "x-test-clerk-org-id": "clerk_org_0105",
    "Content-Type": "application/json",
  });
  const editorHeaders = () => ({
    "x-test-user-id": editorId,
    "x-test-clerk-org-id": "clerk_org_0105",
    "Content-Type": "application/json",
  });
  const strangerHeaders = () => ({
    "x-test-user-id": strangerId,
    "x-test-clerk-org-id": "clerk_org_0105_other",
    "Content-Type": "application/json",
  });
  // publish/DELETE send no body — Content-Type: application/json with
  // no body trips Fastify's JSON body-parser into a 400 before the
  // route handler ever runs.
  const ownerNoBodyHeaders = () => ({
    "x-test-user-id": ownerId,
    "x-test-clerk-org-id": "clerk_org_0105",
  });
  const editorNoBodyHeaders = () => ({
    "x-test-user-id": editorId,
    "x-test-clerk-org-id": "clerk_org_0105",
  });

  it("owner creates a share; token hash stored, plaintext never persisted", async () => {
    const resp = await fetch(`${harness.baseUrl}/documents/${docId}/share`, {
      method: "POST",
      headers: ownerHeaders(),
      body: JSON.stringify({}),
    });
    expect(resp.status).toBe(201);
    const body = (await resp.json()) as {
      id: string;
      token: string;
      renditionAvailable: boolean;
      allowOriginalDownload: boolean;
    };
    expect(typeof body.token).toBe("string");
    expect(body.token.length).toBeGreaterThan(20);
    expect(body.renditionAvailable).toBe(false); // xlsx — download-only
    expect(body.allowOriginalDownload).toBe(true);
    shareId = body.id;
    shareToken = body.token;

    const expectedHash = createHash("sha256").update(shareToken).digest("hex");
    const rows = await harness.migrator`
      SELECT token_hash FROM document_shares WHERE id = ${shareId}`;
    expect(rows[0]!.token_hash).toBe(expectedHash);
    expect(rows[0]!.token_hash).not.toBe(shareToken);

    // The plaintext token is nowhere in the table as a stored value.
    const leaked = await harness.migrator`
      SELECT id FROM document_shares WHERE token_hash = ${shareToken}`;
    expect(leaked).toHaveLength(0);
  });

  it("owner lists the share; no token or hash in the response", async () => {
    const resp = await fetch(`${harness.baseUrl}/documents/${docId}/shares`, {
      headers: ownerHeaders(),
    });
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as { shares: Array<Record<string, unknown>> };
    expect(body.shares).toHaveLength(1);
    expect(body.shares[0]!.id).toBe(shareId);
    expect(body.shares[0]).not.toHaveProperty("token");
    expect(body.shares[0]).not.toHaveProperty("tokenHash");
  });

  it("editor is rejected (403 insufficient_role) from all four owner routes", async () => {
    const create = await fetch(`${harness.baseUrl}/documents/${docId}/share`, {
      method: "POST",
      headers: editorHeaders(),
      body: JSON.stringify({}),
    });
    expect(create.status).toBe(403);

    const publish = await fetch(`${harness.baseUrl}/documents/${docId}/shares/${shareId}/publish`, {
      method: "POST",
      headers: editorNoBodyHeaders(),
    });
    expect(publish.status).toBe(403);

    const list = await fetch(`${harness.baseUrl}/documents/${docId}/shares`, {
      headers: editorHeaders(),
    });
    expect(list.status).toBe(403);

    const del = await fetch(`${harness.baseUrl}/documents/${docId}/shares/${shareId}`, {
      method: "DELETE",
      headers: editorNoBodyHeaders(),
    });
    expect(del.status).toBe(403);

    // Confirm the rejected DELETE didn't revoke it anyway.
    const rows = await harness.migrator`
      SELECT revoked_at FROM document_shares WHERE id = ${shareId}`;
    expect(rows[0]!.revoked_at).toBeNull();
  });

  it("RLS isolation: a non-member of the workspace cannot reach its shares", async () => {
    const resp = await fetch(`${harness.baseUrl}/documents/${docId}/shares`, {
      headers: strangerHeaders(),
    });
    expect(resp.status).toBe(404);
    const body = (await resp.json()) as { error: string };
    expect(body.error).toBe("document_not_found");
  });

  it("owner publish rebuilds the share at the document's current version", async () => {
    await harness.migrator`UPDATE documents SET version = 2 WHERE id = ${docId}`;
    const resp = await fetch(`${harness.baseUrl}/documents/${docId}/shares/${shareId}/publish`, {
      method: "POST",
      headers: ownerNoBodyHeaders(),
    });
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as { publishedVersion: number; renditionAvailable: boolean };
    expect(body.publishedVersion).toBe(2);
    expect(body.renditionAvailable).toBe(false);
  });

  it("public GET resolves by token hash alone and increments view_count", async () => {
    const resp = await fetch(`${harness.baseUrl}/public/shares/${shareToken}`);
    expect(resp.status).toBe(200);
    expect(resp.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    const body = (await resp.json()) as {
      title: string;
      format: string;
      allowOriginalDownload: boolean;
      renditionAvailable: boolean;
      revoked: boolean;
    };
    expect(body.title).toBe("Q3 Model.xlsx");
    expect(body.format).toBe("xlsx");
    expect(body.renditionAvailable).toBe(false);
    expect(body.revoked).toBe(false);
    // The response carries no workspace/document/creator id.
    expect(body).not.toHaveProperty("workspaceId");
    expect(body).not.toHaveProperty("documentId");
    expect(body).not.toHaveProperty("createdBy");

    await fetch(`${harness.baseUrl}/public/shares/${shareToken}`);
    const rows = await harness.migrator`
      SELECT view_count, last_viewed_at FROM document_shares WHERE id = ${shareId}`;
    expect(rows[0]!.view_count).toBe(2);
    // §2.3 — the same UPDATE that bumps view_count also sets
    // last_viewed_at; that column is the expiry sweep's clock.
    expect(rows[0]!.last_viewed_at).not.toBeNull();
  });

  it("public onward-share counter increments and needs no body/identity", async () => {
    const resp = await fetch(`${harness.baseUrl}/public/shares/${shareToken}/onward`, {
      method: "POST",
    });
    expect(resp.status).toBe(204);
    expect(resp.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    const rows = await harness.migrator`
      SELECT onward_share_count FROM document_shares WHERE id = ${shareId}`;
    expect(rows[0]!.onward_share_count).toBe(1);
  });

  it("a nonexistent token 404s with X-Robots-Tag still set (error path)", async () => {
    const resp = await fetch(`${harness.baseUrl}/public/shares/not-a-real-token`);
    expect(resp.status).toBe(404);
    expect(resp.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });

  it("owner revokes the share; public route then 404s identically to a nonexistent token", async () => {
    const del = await fetch(`${harness.baseUrl}/documents/${docId}/shares/${shareId}`, {
      method: "DELETE",
      headers: ownerNoBodyHeaders(),
    });
    expect(del.status).toBe(204);

    const resp = await fetch(`${harness.baseUrl}/public/shares/${shareToken}`);
    expect(resp.status).toBe(404);
    const body = (await resp.json()) as { error: string };
    expect(body.error).toBe("share_not_found");
  });

  it("reactivate on a revoked share 404s and leaves revoked_at set (reader-polish §2.6)", async () => {
    // shareId/shareToken were revoked by the previous test — the one
    // way this feature could resurrect something an owner
    // intentionally killed, per the brief's own explicit warning.
    const resp = await fetch(`${harness.baseUrl}/documents/${docId}/shares/${shareId}/reactivate`, {
      method: "POST",
      headers: ownerNoBodyHeaders(),
    });
    expect(resp.status).toBe(404);
    const body = (await resp.json()) as { error: string };
    expect(body.error).toBe("share_not_found");

    const rows = await harness.migrator`
      SELECT revoked_at, expired_at FROM document_shares WHERE id = ${shareId}`;
    expect(rows[0]!.revoked_at).not.toBeNull();
  });

  it("reactivate restores access using the ORIGINAL token — no re-send needed (reader-polish §2.1/§2.6)", async () => {
    // Fresh share (the shared shareId above is now permanently
    // revoked) — xlsx skips rendition build, so this hits the real
    // POST /share route with no OnlyOffice/GCS dependency.
    const created = await fetch(`${harness.baseUrl}/documents/${docId}/share`, {
      method: "POST",
      headers: ownerHeaders(),
      body: JSON.stringify({}),
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as { id: string; token: string };
    const freshShareId = createdBody.id;
    const freshToken = createdBody.token;

    // Simulate the sweep (lib/document-shares/__tests__/sweep.test.ts
    // covers the sweep's own logic) by expiring it directly.
    await harness.migrator`
      UPDATE document_shares SET expired_at = now() WHERE id = ${freshShareId}`;

    const expiredResp = await fetch(`${harness.baseUrl}/public/shares/${freshToken}`);
    expect(expiredResp.status).toBe(410);

    const reactivated = await fetch(
      `${harness.baseUrl}/documents/${docId}/shares/${freshShareId}/reactivate`,
      { method: "POST", headers: ownerNoBodyHeaders() }
    );
    expect(reactivated.status).toBe(204);

    const rows = await harness.migrator`
      SELECT expired_at, revoked_at, token_hash FROM document_shares WHERE id = ${freshShareId}`;
    expect(rows[0]!.expired_at).toBeNull();
    // "and nothing else" — reactivate never touches revoked_at or the
    // token hash. The recipient's EXISTING url must work again exactly
    // because the hash never changed.
    expect(rows[0]!.revoked_at).toBeNull();
    expect(rows[0]!.token_hash).toBe(createHash("sha256").update(freshToken).digest("hex"));

    // The proof: the ORIGINAL token — no re-send — now resolves again.
    const liveAgain = await fetch(`${harness.baseUrl}/public/shares/${freshToken}`);
    expect(liveAgain.status).toBe(200);

    await harness.migrator`DELETE FROM document_shares WHERE id = ${freshShareId}`;
  });
});
