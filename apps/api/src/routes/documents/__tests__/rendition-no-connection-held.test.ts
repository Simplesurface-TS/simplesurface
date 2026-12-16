/**
 * Regression test — sprinter brief §3 (C2), same shape as
 * `share-rendition-no-connection-held.test.ts` (SPRINTER-BRIEF-
 * DOC-SHARING-FIX.md §1's original proof for shares.ts).
 *
 * `GET /documents/:docId/rendition` follows the identical three-phase
 * pattern: short tx (load + authorize) -> no tx (build) -> stream.
 * This file proves phase 2 genuinely holds no DB connection, using
 * the same technique — `fastify.db` capped at exactly one connection,
 * with the mocked `buildPdfRendition` borrowing that same pool for an
 * independent probe query while "running". If a future change moves
 * the build back inside `withRLS`, this test fails (timeout or hang)
 * rather than silently passing review.
 */
import "dotenv/config";
import { Readable } from "node:stream";
import Fastify, { type FastifyInstance } from "fastify";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql as drizzleSql } from "drizzle-orm";
import clerkAuthPlugin from "../../../plugins/clerk-auth.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

const buildPdfRenditionMock = vi.fn();
vi.mock("../../../lib/onlyoffice/rendition.js", () => ({
  buildPdfRendition: (...args: unknown[]) => buildPdfRenditionMock(...args),
}));

// Unlike shares.ts's phase 3 (persists metadata only), THIS route's
// phase 3 actually streams the PDF from GCS — a real
// `@google-cloud/storage` call CI has no credentials for. Mock it so
// the regression proof stays scoped to "does phase 2 hold a DB
// connection," not "is GCS configured."
vi.mock("@google-cloud/storage", () => {
  class FakeFile {
    async exists() {
      return [true];
    }
    createReadStream() {
      return Readable.from(Buffer.from("fake-pdf-bytes"));
    }
  }
  class FakeBucket {
    file() {
      return new FakeFile();
    }
  }
  class Storage {
    bucket() {
      return new FakeBucket();
    }
  }
  return { Storage };
});

describe.runIf(RUN)("GET /documents/:docId/rendition holds no DB connection (regression)", () => {
  const orgId = "00000000-0000-0000-0000-000000010800";
  const ownerId = "00000000-0000-0000-0000-000000010810";
  const wsId = "00000000-0000-0000-0000-000000010820";
  const docId = "00000000-0000-0000-0000-000000010830";
  const fileId = "00000000-0000-0000-0000-000000010831";

  let migratorClient: ReturnType<typeof postgres>;
  let singleConnClient: ReturnType<typeof postgres>;
  let fastify: FastifyInstance;
  let baseUrl: string;

  beforeAll(async () => {
    process.env.NODE_ENV =
      process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");

    migratorClient = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    singleConnClient = postgres(RUNTIME_URL!, { max: 1, idle_timeout: 5 });
    const db = drizzle(singleConnClient);

    fastify = Fastify({ logger: false });
    fastify.decorate("db", db as unknown as FastifyInstance["db"]);
    // clerkAuthPlugin's org-resolution needs a genuinely-privileged
    // (BYPASSRLS) connection — reusing the capped `db` pool here would
    // itself starve the harness before the test even gets going (the
    // same bug the shares.ts version of this file hit and fixed).
    fastify.decorate("adminDb", drizzle(migratorClient) as unknown as FastifyInstance["adminDb"]);
    await fastify.register(clerkAuthPlugin, {});
    const { default: documentRenditionRoutes } = await import("../rendition.js");
    await fastify.register(documentRenditionRoutes);
    await fastify.listen({ port: 0, host: "127.0.0.1" });
    const addr = fastify.server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    await migratorClient`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES
        (${orgId}, 'clerk_org_0108', 'Org 0108')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migratorClient`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${ownerId}, 'owner0108@rls.test', 'Owner 0108', 'clerk_owner_0108')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migratorClient`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${wsId}, 'WS 0108', ${ownerId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await migratorClient`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${wsId}, ${ownerId}, 'owner')
      ON CONFLICT DO NOTHING`;
    await migratorClient`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, file_id, storage_path, version)
      VALUES (
        ${docId}, ${wsId}, 'Board Memo.docx', 'docx',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 8192,
        ${fileId}, ${`workspaces/${wsId}/documents/${docId}/memo.docx`}, 1
      )
      ON CONFLICT (id) DO NOTHING`;
  });

  afterAll(async () => {
    await migratorClient`DELETE FROM documents WHERE workspace_id = ${wsId}`;
    await migratorClient`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await migratorClient`DELETE FROM workspaces WHERE id = ${wsId}`;
    await migratorClient`DELETE FROM users WHERE id = ${ownerId}`;
    await migratorClient`DELETE FROM orgs WHERE id = ${orgId}`;
    await fastify.close();
    await migratorClient.end();
    await singleConnClient.end({ timeout: 1 });
  });

  it("buildPdfRendition runs with the connection pool free — phase 1 already committed", async () => {
    buildPdfRenditionMock.mockReset();
    buildPdfRenditionMock.mockImplementation(async () => {
      const probe = drizzle(singleConnClient).execute(drizzleSql`SELECT 1`);
      const timeout = new Promise((_resolve, reject) => {
        setTimeout(() => reject(new Error("pool_starved_timeout")), 3000);
      });
      await Promise.race([probe, timeout]);
      return { renditionPath: "renditions/ws-0108/doc-0108/v1.pdf", sizeBytes: 4096 };
    });

    const resp = await fetch(`${baseUrl}/documents/${docId}/rendition`, {
      headers: { "x-test-user-id": ownerId, "x-test-clerk-org-id": "clerk_org_0108" },
    });

    expect(resp.status, `response body: ${await resp.clone().text()}`).toBe(200);
    expect(resp.headers.get("content-type")).toBe("application/pdf");
    expect(resp.headers.get("cache-control")).toBe("public, max-age=86400, immutable");
    expect(buildPdfRenditionMock).toHaveBeenCalledTimes(1);
  });
});
