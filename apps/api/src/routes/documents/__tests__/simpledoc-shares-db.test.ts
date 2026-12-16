// Sharing a simpledoc by link — DB-backed (real Postgres; skipped without DATABASE_URL, runs in CI's db-tests job).
//
// Owner routes (create, list, revoke) and the public routes for a simpledoc share:
//   - create needs no rendition and no stored file; the list shows it; an editor cannot create one;
//   - the public read is live (an edit after sharing shows) and scoped to the token;
//   - a picture from another document, or another workspace, is refused (404 before any storage read);
//   - revoke -> 404 on every public route, identical to an unknown token;
//   - copy into the caller's account: one new workspace with one simpledoc (its own simple_docs row, fresh Yjs
//     state, the picture duplicated into the new workspace and the address pointed at the copy).
import "dotenv/config";
import Fastify, { type FastifyInstance } from "fastify";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { deriveSnapshot } from "@simplesurface/simpledoc";
import clerkAuthPlugin from "../../../plugins/clerk-auth.js";
import documentSharesRoutes from "../shares.js";
import publicSharesRoutes from "../../public/shares.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

async function startHarness() {
  process.env.NODE_ENV =
    process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");
  const runtimeClient = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });
  const migratorClient = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
  const fastify = Fastify({ logger: false });
  fastify.decorate("db", drizzle(runtimeClient) as unknown as FastifyInstance["db"]);
  fastify.decorate("adminDb", drizzle(migratorClient) as unknown as FastifyInstance["adminDb"]);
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

describe.runIf(RUN)("sharing a simpledoc by link", () => {
  const orgId = "00000000-0000-0000-0000-000000011500";
  const claimantOrgId = "00000000-0000-0000-0000-000000011501";
  const ownerId = "00000000-0000-0000-0000-000000011510";
  const editorId = "00000000-0000-0000-0000-000000011511";
  const claimantId = "00000000-0000-0000-0000-000000011512";
  const wsId = "00000000-0000-0000-0000-000000011520";
  const otherWsId = "00000000-0000-0000-0000-000000011521";
  const docId = "00000000-0000-0000-0000-000000011530";
  const otherDocId = "00000000-0000-0000-0000-000000011531";
  const imgInDoc = "00000000-0000-4000-8000-000000011540";
  const imgOtherDoc = "00000000-0000-4000-8000-000000011541";
  const imgOtherWs = "00000000-0000-4000-8000-000000011542";

  const docJson = (text: string, imageIds: string[]) => ({
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text }] },
      ...imageIds.map((id) => ({
        type: "image",
        attrs: { src: `https://api.test/api/images/${id}`, alt: null, title: null },
      })),
    ],
  });

  let harness: Awaited<ReturnType<typeof startHarness>>;
  let shareId: string;
  let token: string;
  let copiedWorkspaceId: string | null = null;

  beforeAll(async () => {
    harness = await startHarness();
    const m = harness.migrator;
    await m`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES
        (${orgId}, 'clerk_org_0115', 'Org 0115'),
        (${claimantOrgId}, 'clerk_org_0115_claimant', 'Org 0115 Claimant')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${ownerId}, 'owner0115@rls.test', 'Owner 0115', 'clerk_owner_0115'),
        (${editorId}, 'editor0115@rls.test', 'Editor 0115', 'clerk_editor_0115'),
        (${claimantId}, 'claimant0115@rls.test', 'Claimant 0115', 'clerk_claimant_0115')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${wsId}, 'WS 0115', ${ownerId}, ${orgId}),
        (${otherWsId}, 'WS 0115 Other', ${ownerId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${wsId}, ${ownerId}, 'owner'),
        (${wsId}, ${editorId}, 'editor'),
        (${otherWsId}, ${ownerId}, 'owner')
      ON CONFLICT DO NOTHING`;
    await m`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, version) VALUES
        (${docId}, ${wsId}, 'Market scan', 'simpledoc', 'application/vnd.simplesurface.simpledoc+json', 0, 1),
        (${otherDocId}, ${wsId}, 'Other notes', 'simpledoc', 'application/vnd.simplesurface.simpledoc+json', 0, 1)
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO simple_docs (document_id, yjs_state, content_json) VALUES
        (${docId}, '\\x00'::bytea, ${JSON.stringify(docJson("Market scan", [imgInDoc, imgOtherWs]))}::jsonb),
        (${otherDocId}, '\\x00'::bytea, ${JSON.stringify(docJson("Other notes", [imgOtherDoc]))}::jsonb)
      ON CONFLICT (document_id) DO NOTHING`;
    await m`
      INSERT INTO images (id, workspace_id, gcs_path, mime_type, size_bytes, width_px, height_px) VALUES
        (${imgInDoc}, ${wsId}, ${`images/${wsId}/${imgInDoc}.png`}, 'image/png', 10, 1, 1),
        (${imgOtherDoc}, ${wsId}, ${`images/${wsId}/${imgOtherDoc}.png`}, 'image/png', 10, 1, 1),
        (${imgOtherWs}, ${otherWsId}, ${`images/${otherWsId}/${imgOtherWs}.png`}, 'image/png', 10, 1, 1)
      ON CONFLICT (id) DO NOTHING`;
  });

  afterAll(async () => {
    if (!harness) return;
    const m = harness.migrator;
    if (copiedWorkspaceId) {
      await m`DELETE FROM images WHERE workspace_id = ${copiedWorkspaceId}`;
      await m`DELETE FROM documents WHERE workspace_id = ${copiedWorkspaceId}`;
      await m`DELETE FROM workspace_members WHERE workspace_id = ${copiedWorkspaceId}`;
      await m`DELETE FROM workspaces WHERE id = ${copiedWorkspaceId}`;
    }
    await m`DELETE FROM document_shares WHERE workspace_id IN (${wsId}, ${otherWsId})`;
    await m`DELETE FROM images WHERE workspace_id IN (${wsId}, ${otherWsId})`;
    await m`DELETE FROM documents WHERE workspace_id IN (${wsId}, ${otherWsId})`;
    await m`DELETE FROM workspace_members WHERE workspace_id IN (${wsId}, ${otherWsId})`;
    await m`DELETE FROM workspaces WHERE id IN (${wsId}, ${otherWsId})`;
    await m`DELETE FROM users WHERE id IN (${ownerId}, ${editorId}, ${claimantId})`;
    await m`DELETE FROM orgs WHERE id IN (${orgId}, ${claimantOrgId})`;
    await harness.close();
  });

  const as = (userId: string, clerkOrg: string, json = false) => ({
    "x-test-user-id": userId,
    "x-test-clerk-org-id": clerkOrg,
    ...(json ? { "Content-Type": "application/json" } : {}),
  });

  it("the owner creates a share of a simpledoc — no rendition, no stored file needed", async () => {
    const resp = await fetch(`${harness.baseUrl}/documents/${docId}/share`, {
      method: "POST",
      headers: as(ownerId, "clerk_org_0115", true),
      body: JSON.stringify({}),
    });
    expect(resp.status, await resp.clone().text()).toBe(201);
    const body = (await resp.json()) as { id: string; token: string; renditionAvailable: boolean };
    expect(body.renditionAvailable).toBe(false);
    shareId = body.id;
    token = body.token;
  });

  it("an editor cannot create one", async () => {
    const resp = await fetch(`${harness.baseUrl}/documents/${docId}/share`, {
      method: "POST",
      headers: as(editorId, "clerk_org_0115", true),
      body: JSON.stringify({}),
    });
    expect(resp.status).toBe(403);
  });

  it("the owner's list shows it", async () => {
    const resp = await fetch(`${harness.baseUrl}/documents/${docId}/shares`, {
      headers: as(ownerId, "clerk_org_0115"),
    });
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as { shares: Array<{ id: string; revoked: boolean }> };
    expect(body.shares.map((s) => s.id)).toContain(shareId);
  });

  it("the public read returns this document, live", async () => {
    const meta = await fetch(`${harness.baseUrl}/public/shares/${token}`);
    expect(((await meta.json()) as { format: string }).format).toBe("simpledoc");

    const first = await fetch(`${harness.baseUrl}/public/shares/${token}/simpledoc`);
    expect(first.status).toBe(200);
    const a = (await first.json()) as { title: string; json: unknown };
    expect(a.title).toBe("Market scan");
    expect(JSON.stringify(a.json)).not.toContain("Other notes");

    await harness.migrator`
      UPDATE simple_docs SET content_json = ${JSON.stringify(docJson("Market scan, revised", [imgInDoc]))}::jsonb
      WHERE document_id = ${docId}`;
    const second = await fetch(`${harness.baseUrl}/public/shares/${token}/simpledoc`);
    expect(JSON.stringify(await second.json())).toContain("Market scan, revised");
  });

  it("a wrong token is not found", async () => {
    const resp = await fetch(`${harness.baseUrl}/public/shares/not-the-token/simpledoc`);
    expect(resp.status).toBe(404);
  });

  it("a picture from another document, or another workspace, is refused", async () => {
    const otherDoc = await fetch(`${harness.baseUrl}/public/shares/${token}/images/${imgOtherDoc}`);
    expect(otherDoc.status).toBe(404);
    // Put the other workspace's picture in the shared document: still refused (wrong workspace).
    await harness.migrator`
      UPDATE simple_docs SET content_json = ${JSON.stringify(docJson("Market scan", [imgInDoc, imgOtherWs]))}::jsonb
      WHERE document_id = ${docId}`;
    const otherWs = await fetch(`${harness.baseUrl}/public/shares/${token}/images/${imgOtherWs}`);
    expect(otherWs.status).toBe(404);
  });

  it("copy: one new workspace with one simpledoc, its picture copied and re-pointed", async () => {
    const resp = await fetch(`${harness.baseUrl}/public/shares/${token}/copy`, {
      method: "POST",
      headers: as(claimantId, "clerk_org_0115_claimant"),
    });
    expect(resp.status, await resp.clone().text()).toBe(201);
    const body = (await resp.json()) as { workspaceId: string; documentId: string };
    copiedWorkspaceId = body.workspaceId;

    const m = harness.migrator;
    const docs = await m`SELECT id, format FROM documents WHERE workspace_id = ${body.workspaceId}`;
    expect(docs).toHaveLength(1);
    expect(docs[0]!.format).toBe("simpledoc");
    const [row] = await m`
      SELECT yjs_state, content_json FROM simple_docs WHERE document_id = ${body.documentId}`;
    expect(row).toBeTruthy();
    const snap = deriveSnapshot(new Uint8Array(row!.yjs_state as Buffer));
    expect(JSON.stringify(snap.json)).toContain("Market scan");

    const copiedImages = await m`SELECT id FROM images WHERE workspace_id = ${body.workspaceId}`;
    // Only the picture from the shared document's own workspace comes along.
    expect(copiedImages).toHaveLength(1);
    const newId = copiedImages[0]!.id as string;
    expect(JSON.stringify(row!.content_json)).toContain(`/api/images/${newId}`);
    expect(JSON.stringify(row!.content_json)).not.toContain(imgInDoc);
    // The sharer's document is untouched.
    const [orig] = await m`SELECT content_json FROM simple_docs WHERE document_id = ${docId}`;
    expect(JSON.stringify(orig!.content_json)).toContain(imgInDoc);
  });

  it("revoked: every public route 404s like an unknown token", async () => {
    const del = await fetch(`${harness.baseUrl}/documents/${docId}/shares/${shareId}`, {
      method: "DELETE",
      headers: as(ownerId, "clerk_org_0115"),
    });
    expect(del.status).toBe(204);
    for (const path of ["", "/simpledoc", `/images/${imgInDoc}`, "/download"]) {
      const resp = await fetch(`${harness.baseUrl}/public/shares/${token}${path}`);
      expect(resp.status, path).toBe(404);
      expect(((await resp.json()) as { error: string }).error).toBe("share_not_found");
    }
  });
});
