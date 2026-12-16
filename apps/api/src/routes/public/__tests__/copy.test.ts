// PR D (doc-reader-share) — DB-backed integration tests for
// POST /public/shares/:token/copy (routes/public/shares.ts).
// Real Postgres (skipped without DATABASE_URL — CI's db-tests job is
// where this actually runs).
//
// Fixture uses documents.format = 'xlsx' so the source document never
// exercises buildPdfRendition (real OnlyOffice + real GCS, neither
// available here) — the copy route never calls it anyway (it only
// duplicates the GCS object at documents.storagePath), same hermetic-
// fixture rationale as shares.test.ts.
//
// Covers (sprinter brief §4.6):
//   - the copy creates exactly one document and an otherwise-empty
//     workspace — zero rows in canvas_states, moe_runs, and
//     workspace_sources for the new workspace, so §4.1's trap
//     (accidentally using cloneWorkspaceFromSource) fails a test
//   - a second copy call returns the SAME workspace, not a new one
//   - created_from_share_id is set on the new workspace
//   - revoked -> 404
//   - the sharer's own workspace is unchanged (document/member counts)
import "dotenv/config";
import Fastify, { type FastifyInstance } from "fastify";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import clerkAuthPlugin from "../../../plugins/clerk-auth.js";
import publicSharesRoutes from "../shares.js";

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

describe.runIf(RUN)("POST /public/shares/:token/copy (PR D)", () => {
  const sharerOrgId = "00000000-0000-0000-0000-000000010900";
  const claimantOrgId = "00000000-0000-0000-0000-000000010901";
  const sharerId = "00000000-0000-0000-0000-000000010910";
  const claimantId = "00000000-0000-0000-0000-000000010911";
  const sharerWsId = "00000000-0000-0000-0000-000000010920";
  const docId = "00000000-0000-0000-0000-000000010930";
  const fileId = "00000000-0000-0000-0000-000000010931";
  const shareId = "00000000-0000-0000-0000-000000010940";
  const revokedShareId = "00000000-0000-0000-0000-000000010941";

  let harness: Awaited<ReturnType<typeof startHarness>>;
  const token = "test-copy-token-0109-abcdefghijklmnopqrstuvwxyz";
  const revokedToken = "test-copy-token-0109-revoked-abcdefghijklmno";
  let firstWorkspaceId: string;
  let firstDocumentId: string;

  beforeAll(async () => {
    harness = await startHarness();
    const m = harness.migrator;
    const { createHash } = await import("node:crypto");
    const hash = (t: string) => createHash("sha256").update(t).digest("hex");

    await m`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES
        (${sharerOrgId}, 'clerk_org_0109', 'Org 0109'),
        (${claimantOrgId}, 'clerk_org_0109_claimant', 'Org 0109 Claimant')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${sharerId}, 'sharer0109@rls.test', 'Sharer 0109', 'clerk_sharer_0109'),
        (${claimantId}, 'claimant0109@rls.test', 'Claimant 0109', 'clerk_claimant_0109')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${sharerWsId}, 'Sharer WS 0109', ${sharerId}, ${sharerOrgId})
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${sharerWsId}, ${sharerId}, 'owner')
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
    // Scoped by id, not title: 'Q3 Model.xlsx' is also the fixture title
    // in documents/__tests__/shares.test.ts (different workspace, same
    // literal string) — an unscoped title match here deleted that
    // file's document out from under it whenever the two ran
    // concurrently and this file's cleanup landed first (CI-observed
    // flake, 2026-07-29).
    await m`DELETE FROM documents WHERE id = ${docId}`;
    await m`DELETE FROM document_shares WHERE id IN (${shareId}, ${revokedShareId})`;
    if (firstWorkspaceId) {
      await m`DELETE FROM documents WHERE workspace_id = ${firstWorkspaceId}`;
      await m`DELETE FROM workspace_members WHERE workspace_id = ${firstWorkspaceId}`;
      await m`DELETE FROM workspaces WHERE id = ${firstWorkspaceId}`;
    }
    await m`DELETE FROM workspace_members WHERE workspace_id = ${sharerWsId}`;
    await m`DELETE FROM workspaces WHERE id = ${sharerWsId}`;
    await m`DELETE FROM users WHERE id IN (${sharerId}, ${claimantId})`;
    await m`DELETE FROM orgs WHERE id IN (${sharerOrgId}, ${claimantOrgId})`;
    await harness.close();
  });

  const claimantHeaders = () => ({
    "x-test-user-id": claimantId,
    "x-test-clerk-org-id": "clerk_org_0109_claimant",
  });

  it("creates exactly one document and an otherwise-empty workspace — the §4.1 trap fails here, not in review", async () => {
    const resp = await fetch(`${harness.baseUrl}/public/shares/${token}/copy`, {
      method: "POST",
      headers: claimantHeaders(),
    });
    expect(resp.status, `body: ${await resp.clone().text()}`).toBe(201);
    const body = (await resp.json()) as { workspaceId: string; documentId: string };
    expect(typeof body.workspaceId).toBe("string");
    expect(typeof body.documentId).toBe("string");
    firstWorkspaceId = body.workspaceId;
    firstDocumentId = body.documentId;

    const docs = await harness.migrator`
      SELECT id FROM documents WHERE workspace_id = ${firstWorkspaceId}`;
    expect(docs).toHaveLength(1);
    expect(docs[0]!.id).toBe(firstDocumentId);

    // If this route ever gets "refactored" onto
    // lib/workspace-template-clone.ts's cloneWorkspaceFromSource,
    // these three come back non-empty — that's the regression this
    // test exists to catch.
    const canvas = await harness.migrator`
      SELECT 1 FROM canvas_states WHERE workspace_id = ${firstWorkspaceId}`;
    expect(canvas).toHaveLength(0);
    const runs = await harness.migrator`
      SELECT 1 FROM moe_runs WHERE workspace_id = ${firstWorkspaceId}`;
    expect(runs).toHaveLength(0);
    const sources = await harness.migrator`
      SELECT 1 FROM workspace_sources WHERE workspace_id = ${firstWorkspaceId}`;
    expect(sources).toHaveLength(0);

    const ws = await harness.migrator`
      SELECT owner_id, created_from_share_id FROM workspaces WHERE id = ${firstWorkspaceId}`;
    expect(ws[0]!.owner_id).toBe(claimantId);
    expect(ws[0]!.created_from_share_id).toBe(shareId);
  });

  it("a second copy call returns the SAME workspace — repeat clicks don't breed duplicates", async () => {
    const resp = await fetch(`${harness.baseUrl}/public/shares/${token}/copy`, {
      method: "POST",
      headers: claimantHeaders(),
    });
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as { workspaceId: string; documentId: string };
    expect(body.workspaceId).toBe(firstWorkspaceId);
    expect(body.documentId).toBe(firstDocumentId);

    const count = await harness.migrator`
      SELECT count(*)::int AS n FROM workspaces WHERE created_from_share_id = ${shareId} AND owner_id = ${claimantId}`;
    expect(count[0]!.n).toBe(1);
  });

  it("the sharer's own workspace is unchanged — one document, one member, still theirs", async () => {
    const docs = await harness.migrator`
      SELECT id FROM documents WHERE workspace_id = ${sharerWsId}`;
    expect(docs).toHaveLength(1);
    expect(docs[0]!.id).toBe(docId);
    const members = await harness.migrator`
      SELECT user_id, role FROM workspace_members WHERE workspace_id = ${sharerWsId}`;
    expect(members).toHaveLength(1);
    expect(members[0]!.user_id).toBe(sharerId);
    expect(members[0]!.role).toBe("owner");
  });

  it(
    "two concurrent first-time copies for the same (share, user) yield exactly one workspace " +
      "and the same workspaceId — migration 0106's unique index closes the check-then-act race",
    async () => {
      const raceShareId = "00000000-0000-0000-0000-000000010950";
      const raceToken = "test-copy-token-0109-race-abcdefghijklmnopqr";
      const raceClaimantId = "00000000-0000-0000-0000-000000010912";

      const m = harness.migrator;
      const { createHash } = await import("node:crypto");
      const hash = (t: string) => createHash("sha256").update(t).digest("hex");

      await m`
        INSERT INTO users (id, email, name, clerk_user_id) VALUES
          (${raceClaimantId}, 'race-claimant0109@rls.test', 'Race Claimant 0109', 'clerk_race_claimant_0109')
        ON CONFLICT (clerk_user_id) DO NOTHING`;
      await m`
        INSERT INTO document_shares (id, document_id, workspace_id, token_hash, created_by, published_version, allow_original_download)
        VALUES (${raceShareId}, ${docId}, ${sharerWsId}, ${hash(raceToken)}, ${sharerId}, 1, true)
        ON CONFLICT (id) DO NOTHING`;

      try {
        const headers = {
          "x-test-user-id": raceClaimantId,
          "x-test-clerk-org-id": "clerk_org_0109_claimant",
        };
        const [respA, respB] = await Promise.all([
          fetch(`${harness.baseUrl}/public/shares/${raceToken}/copy`, { method: "POST", headers }),
          fetch(`${harness.baseUrl}/public/shares/${raceToken}/copy`, { method: "POST", headers }),
        ]);

        expect([200, 201]).toContain(respA.status);
        expect([200, 201]).toContain(respB.status);
        // Exactly one of the two is the creator (201); the other lost
        // the race and got the winner's row back (200).
        expect([respA.status, respB.status].sort()).toEqual([200, 201]);

        const bodyA = (await respA.json()) as { workspaceId: string; documentId: string };
        const bodyB = (await respB.json()) as { workspaceId: string; documentId: string };
        expect(bodyA.workspaceId).toBe(bodyB.workspaceId);
        expect(bodyA.documentId).toBe(bodyB.documentId);

        const count = await harness.migrator`
          SELECT count(*)::int AS n FROM workspaces
          WHERE created_from_share_id = ${raceShareId} AND owner_id = ${raceClaimantId}`;
        expect(count[0]!.n).toBe(1);

        await m`DELETE FROM documents WHERE workspace_id = ${bodyA.workspaceId}`;
        await m`DELETE FROM workspace_members WHERE workspace_id = ${bodyA.workspaceId}`;
        await m`DELETE FROM workspaces WHERE id = ${bodyA.workspaceId}`;
      } finally {
        await m`DELETE FROM document_shares WHERE id = ${raceShareId}`;
        await m`DELETE FROM users WHERE id = ${raceClaimantId}`;
      }
    }
  );

  it("a revoked share -> 404, no workspace created", async () => {
    const resp = await fetch(`${harness.baseUrl}/public/shares/${revokedToken}/copy`, {
      method: "POST",
      headers: claimantHeaders(),
    });
    expect(resp.status).toBe(404);
    const body = (await resp.json()) as { error: string };
    expect(body.error).toBe("share_not_found");
  });

  it("a document in the Bin -> 404, no workspace created; restored -> copy works again", async () => {
    const m = harness.migrator;
    const { createHash } = await import("node:crypto");
    const binDocId = "00000000-0000-0000-0000-000000010950";
    const binShareId = "00000000-0000-0000-0000-000000010951";
    const binToken = "test-copy-token-0109-binned-abcdefghijklmnop";
    await m`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, storage_path, version, deleted_at)
      VALUES (
        ${binDocId}, ${sharerWsId}, 'Binned.xlsx', 'xlsx',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 2048,
        ${`workspaces/${sharerWsId}/documents/${binDocId}/binned.xlsx`}, 1, now()
      )`;
    await m`
      INSERT INTO document_shares (id, document_id, workspace_id, token_hash, created_by, published_version, allow_original_download)
      VALUES (${binShareId}, ${binDocId}, ${sharerWsId}, ${createHash("sha256").update(binToken).digest("hex")}, ${sharerId}, 1, true)`;
    let createdWs: string | undefined;
    try {
      const url = `${harness.baseUrl}/public/shares/${binToken}/copy`;
      const binned = await fetch(url, { method: "POST", headers: claimantHeaders() });
      expect(binned.status).toBe(404);
      expect(((await binned.json()) as { error: string }).error).toBe("share_not_found");
      const none =
        await m`SELECT count(*)::int AS n FROM workspaces WHERE created_from_share_id = ${binShareId}`;
      expect(none[0]!.n).toBe(0);

      await m`UPDATE documents SET deleted_at = NULL WHERE id = ${binDocId}`;
      const restored = await fetch(url, { method: "POST", headers: claimantHeaders() });
      expect(restored.status).toBe(201);
      createdWs = ((await restored.json()) as { workspaceId: string }).workspaceId;
    } finally {
      if (createdWs) {
        await m`DELETE FROM documents WHERE workspace_id = ${createdWs}`;
        await m`DELETE FROM workspace_members WHERE workspace_id = ${createdWs}`;
        await m`DELETE FROM workspaces WHERE id = ${createdWs}`;
      }
      await m`DELETE FROM document_shares WHERE id = ${binShareId}`;
      await m`DELETE FROM documents WHERE id = ${binDocId}`;
    }
  });

  it("requires a session — no test-auth headers -> 401", async () => {
    const resp = await fetch(`${harness.baseUrl}/public/shares/${token}/copy`, { method: "POST" });
    expect(resp.status).toBe(401);
  });
});
