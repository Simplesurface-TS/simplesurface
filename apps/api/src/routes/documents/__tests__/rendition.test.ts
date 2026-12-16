// PR C (doc-reader-preview) — DB-backed integration tests for
// GET /documents/:docId/rendition (routes/documents/rendition.ts).
// Real Postgres (skipped without DATABASE_URL — CI's db-tests job is
// where this actually runs; see the sprinter brief's Windows-vitest
// environment note).
//
// Fixture uses documents.format = 'xlsx' for the authz/format-gating
// tests so this suite never calls buildPdfRendition (real OnlyOffice
// Document Server + real GCS, neither available here) — same
// hermetic-fixture rationale as shares.test.ts. The successful-build
// path and the no-connection-held proof live in the sibling
// rendition-no-connection-held.test.ts, which mocks buildPdfRendition.
//
// Covers:
//   - any workspace member (viewer/editor/owner) can call this route —
//     unlike share management, preview is not owner-only
//   - non-member -> 404 (RLS/authz), same as opening the doc today
//   - xlsx -> 404 rendition_not_available (no fallback renderer)
//   - a docx with no uploaded content yet -> 409
import "dotenv/config";
import Fastify, { type FastifyInstance } from "fastify";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import clerkAuthPlugin from "../../../plugins/clerk-auth.js";
import documentRenditionRoutes from "../rendition.js";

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
  await fastify.register(documentRenditionRoutes);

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

describe.runIf(RUN)("GET /documents/:docId/rendition (PR C)", () => {
  const orgId = "00000000-0000-0000-0000-000000010700";
  const otherOrgId = "00000000-0000-0000-0000-000000010701";
  const ownerId = "00000000-0000-0000-0000-000000010710";
  const editorId = "00000000-0000-0000-0000-000000010711";
  const viewerId = "00000000-0000-0000-0000-000000010712";
  const strangerId = "00000000-0000-0000-0000-000000010713";
  const wsId = "00000000-0000-0000-0000-000000010720";
  const otherWsId = "00000000-0000-0000-0000-000000010721";
  const xlsxDocId = "00000000-0000-0000-0000-000000010730";
  const xlsxFileId = "00000000-0000-0000-0000-000000010731";
  const emptyDocxDocId = "00000000-0000-0000-0000-000000010732";

  let harness: Awaited<ReturnType<typeof startHarness>>;

  beforeAll(async () => {
    harness = await startHarness();
    const m = harness.migrator;

    await m`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES
        (${orgId}, 'clerk_org_0107', 'Org 0107'),
        (${otherOrgId}, 'clerk_org_0107_other', 'Org 0107 Other')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${ownerId}, 'owner0107@rls.test', 'Owner 0107', 'clerk_owner_0107'),
        (${editorId}, 'editor0107@rls.test', 'Editor 0107', 'clerk_editor_0107'),
        (${viewerId}, 'viewer0107@rls.test', 'Viewer 0107', 'clerk_viewer_0107'),
        (${strangerId}, 'stranger0107@rls.test', 'Stranger 0107', 'clerk_stranger_0107')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${wsId}, 'WS 0107', ${ownerId}, ${orgId}),
        (${otherWsId}, 'WS 0107 Other', ${strangerId}, ${otherOrgId})
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${wsId}, ${ownerId}, 'owner'),
        (${wsId}, ${editorId}, 'editor'),
        (${wsId}, ${viewerId}, 'viewer'),
        (${otherWsId}, ${strangerId}, 'owner')
      ON CONFLICT DO NOTHING`;
    await m`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, file_id, storage_path, version)
      VALUES (
        ${xlsxDocId}, ${wsId}, 'Q3 Model.xlsx', 'xlsx',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 2048,
        ${xlsxFileId}, ${`workspaces/${wsId}/documents/${xlsxDocId}/model.xlsx`}, 1
      )
      ON CONFLICT (id) DO NOTHING`;
    // docx row with NO file content yet — the "just created, nothing
    // uploaded" state a route must reject before ever calling the
    // converter.
    await m`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, file_id, storage_path, version)
      VALUES (
        ${emptyDocxDocId}, ${wsId}, 'Untitled.docx',
        'docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 0,
        NULL, NULL, 1
      )
      ON CONFLICT (id) DO NOTHING`;
  });

  afterAll(async () => {
    if (!harness) return;
    const m = harness.migrator;
    await m`DELETE FROM documents WHERE workspace_id IN (${wsId}, ${otherWsId})`;
    await m`DELETE FROM workspace_members WHERE workspace_id IN (${wsId}, ${otherWsId})`;
    await m`DELETE FROM workspaces WHERE id IN (${wsId}, ${otherWsId})`;
    await m`DELETE FROM users WHERE id IN (${ownerId}, ${editorId}, ${viewerId}, ${strangerId})`;
    await m`DELETE FROM orgs WHERE id IN (${orgId}, ${otherOrgId})`;
    await harness.close();
  });

  const headersFor = (userId: string, clerkOrgId: string) => ({
    "x-test-user-id": userId,
    "x-test-clerk-org-id": clerkOrgId,
  });

  it.each([
    ["owner", ownerId],
    ["editor", editorId],
    ["viewer", viewerId],
  ])(
    "%s (any workspace member) reaches the format check — xlsx -> 404 rendition_not_available",
    async (_label, userId) => {
      const resp = await fetch(`${harness.baseUrl}/documents/${xlsxDocId}/rendition`, {
        headers: headersFor(userId, "clerk_org_0107"),
      });
      expect(resp.status).toBe(404);
      const body = (await resp.json()) as { error: string; format: string };
      expect(body.error).toBe("rendition_not_available");
      expect(body.format).toBe("xlsx");
    }
  );

  it("a non-member of the workspace gets 404 document_not_found — same as opening the doc today", async () => {
    const resp = await fetch(`${harness.baseUrl}/documents/${xlsxDocId}/rendition`, {
      headers: headersFor(strangerId, "clerk_org_0107_other"),
    });
    expect(resp.status).toBe(404);
    const body = (await resp.json()) as { error: string };
    expect(body.error).toBe("document_not_found");
  });

  it("a docx with no uploaded content yet -> 409 before any conversion is attempted", async () => {
    const resp = await fetch(`${harness.baseUrl}/documents/${emptyDocxDocId}/rendition`, {
      headers: headersFor(ownerId, "clerk_org_0107"),
    });
    expect(resp.status).toBe(409);
    const body = (await resp.json()) as { error: string };
    expect(body.error).toBe("document_has_no_content_yet");
  });
});
