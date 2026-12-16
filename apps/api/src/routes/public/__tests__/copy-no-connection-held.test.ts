/**
 * Regression test — sprinter brief §4.4/§4.6, same shape as
 * `share-rendition-no-connection-held.test.ts` and `rendition-no-
 * connection-held.test.ts`.
 *
 * `POST /public/shares/:token/copy`'s phase 2 (the GCS object copy)
 * is explicitly called out in the brief as its own three-phase
 * pattern, even though a GCS copy is fast compared to the up-to-30s
 * OnlyOffice conversion the rendition routes guard against — "still
 * an external call... kept out of the transaction on principle." This
 * file proves phase 2 genuinely holds no DB connection, using the
 * same `max: 1` pool + probe-query technique as the rendition tests.
 */
import "dotenv/config";
import Fastify, { type FastifyInstance } from "fastify";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql as drizzleSql } from "drizzle-orm";
import clerkAuthPlugin from "../../../plugins/clerk-auth.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

function hash(t: string): string {
  return createHash("sha256").update(t).digest("hex");
}

const copyGcsObjectMock = vi.fn();
vi.mock("../../documents/index.js", () => ({
  copyGcsObject: (...args: unknown[]) => copyGcsObjectMock(...args),
  duplicateDocumentStoragePath: (workspaceId: string, docId: string, storagePath: string | null) =>
    storagePath ? `workspaces/${workspaceId}/duplicated-documents/${docId}/copy.docx` : null,
}));

describe.runIf(RUN)("POST /public/shares/:token/copy holds no DB connection (regression)", () => {
  const orgId = "00000000-0000-0000-0000-000000011100";
  const claimantOrgId = "00000000-0000-0000-0000-000000011101";
  const sharerId = "00000000-0000-0000-0000-000000011110";
  const claimantId = "00000000-0000-0000-0000-000000011111";
  const sharerWsId = "00000000-0000-0000-0000-000000011120";
  const docId = "00000000-0000-0000-0000-000000011130";
  const fileId = "00000000-0000-0000-0000-000000011131";
  const shareId = "00000000-0000-0000-0000-000000011140";

  let migratorClient: ReturnType<typeof postgres>;
  let singleConnClient: ReturnType<typeof postgres>;
  let fastify: FastifyInstance;
  let baseUrl: string;
  let createdWorkspaceId: string | undefined;
  const token = "test-copy-no-conn-token-0111-abcdefghijklmno";

  beforeAll(async () => {
    process.env.NODE_ENV =
      process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");

    migratorClient = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    singleConnClient = postgres(RUNTIME_URL!, { max: 1, idle_timeout: 5 });
    const db = drizzle(singleConnClient);

    fastify = Fastify({ logger: false });
    fastify.decorate("db", db as unknown as FastifyInstance["db"]);
    fastify.decorate("adminDb", drizzle(migratorClient) as unknown as FastifyInstance["adminDb"]);
    await fastify.register(clerkAuthPlugin, {});
    const { default: publicSharesRoutes } = await import("../shares.js");
    await fastify.register(publicSharesRoutes);
    await fastify.listen({ port: 0, host: "127.0.0.1" });
    const addr = fastify.server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    await migratorClient`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES
        (${orgId}, 'clerk_org_0111', 'Org 0111'),
        (${claimantOrgId}, 'clerk_org_0111_claimant', 'Org 0111 Claimant')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migratorClient`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${sharerId}, 'sharer0111@rls.test', 'Sharer 0111', 'clerk_sharer_0111'),
        (${claimantId}, 'claimant0111@rls.test', 'Claimant 0111', 'clerk_claimant_0111')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migratorClient`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${sharerWsId}, 'Sharer WS 0111', ${sharerId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await migratorClient`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${sharerWsId}, ${sharerId}, 'owner')
      ON CONFLICT DO NOTHING`;
    await migratorClient`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, file_id, storage_path, version)
      VALUES (
        ${docId}, ${sharerWsId}, 'Board Memo.docx', 'docx',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 8192,
        ${fileId}, ${`workspaces/${sharerWsId}/documents/${docId}/memo.docx`}, 1
      )
      ON CONFLICT (id) DO NOTHING`;
    await migratorClient`
      INSERT INTO document_shares (id, document_id, workspace_id, token_hash, created_by, published_version, allow_original_download)
      VALUES (${shareId}, ${docId}, ${sharerWsId}, ${hash(token)}, ${sharerId}, 1, true)
      ON CONFLICT (id) DO NOTHING`;
  });

  afterAll(async () => {
    await migratorClient`DELETE FROM document_shares WHERE id = ${shareId}`;
    if (createdWorkspaceId) {
      await migratorClient`DELETE FROM documents WHERE workspace_id = ${createdWorkspaceId}`;
      await migratorClient`DELETE FROM workspace_members WHERE workspace_id = ${createdWorkspaceId}`;
      await migratorClient`DELETE FROM workspaces WHERE id = ${createdWorkspaceId}`;
    }
    await migratorClient`DELETE FROM documents WHERE workspace_id = ${sharerWsId}`;
    await migratorClient`DELETE FROM workspace_members WHERE workspace_id = ${sharerWsId}`;
    await migratorClient`DELETE FROM workspaces WHERE id = ${sharerWsId}`;
    await migratorClient`DELETE FROM users WHERE id IN (${sharerId}, ${claimantId})`;
    await migratorClient`DELETE FROM orgs WHERE id IN (${orgId}, ${claimantOrgId})`;
    await fastify.close();
    await migratorClient.end();
    await singleConnClient.end({ timeout: 1 });
  });

  it("copyGcsObject runs with the connection pool free — phase 1's reads already resolved", async () => {
    copyGcsObjectMock.mockReset();
    copyGcsObjectMock.mockImplementation(async () => {
      const probe = drizzle(singleConnClient).execute(drizzleSql`SELECT 1`);
      const timeout = new Promise((_resolve, reject) => {
        setTimeout(() => reject(new Error("pool_starved_timeout")), 3000);
      });
      await Promise.race([probe, timeout]);
    });

    const resp = await fetch(`${baseUrl}/public/shares/${token}/copy`, {
      method: "POST",
      headers: { "x-test-user-id": claimantId, "x-test-clerk-org-id": "clerk_org_0111_claimant" },
    });

    const rawBody = await resp.text();
    expect(resp.status, `response body: ${rawBody}`).toBe(201);
    createdWorkspaceId = (JSON.parse(rawBody) as { workspaceId: string }).workspaceId;
    expect(copyGcsObjectMock).toHaveBeenCalledTimes(1);
  });
});
