/**
 * Regression test — SPRINTER-BRIEF-DOC-SHARING-FIX §1.
 *
 * `POST /documents/:documentId/share` and `POST .../publish` used to
 * run `buildPdfRendition` (a synchronous OnlyOffice conversion, up to
 * 30s, plus a GCS upload) INSIDE a `withRLS` transaction — holding a
 * pooled Postgres connection open across the whole call. That's the
 * exact bug class `db/with-rls.ts` exists to prevent (the Sprint 43
 * pool fix, cited in its own header comment). shares.ts now splits
 * the handler into three phases: short tx (load+authorize) -> no tx
 * (rendition) -> short tx (persist). This file proves phase 2
 * genuinely holds no connection.
 *
 * Technique: `fastify.db` runs on a Postgres pool capped at EXACTLY
 * one connection (`max: 1`). `buildPdfRendition` is mocked; while
 * "running" (i.e., during phase 2), the mock itself issues an
 * independent query through that SAME capped pool. If phase 1's
 * transaction were still open, it would be holding the pool's only
 * connection — the probe query would queue behind it and never
 * complete until the transaction ends, which (in the regressed
 * shape) is exactly what's blocked on the mock returning: a genuine
 * deadlock. The bounded race below turns that into a clean,
 * fast-failing assertion instead of an actual hang; `sql.end({
 * timeout })` in `afterAll` guarantees the suite can't be wedged by
 * an orphaned probe even if the assertion fires.
 *
 * If a future change moves the conversion back inside `withRLS`,
 * this test fails (either the race rejects with the timeout error,
 * or `buildPdfRendition` never resolves and the test times out) —
 * that is the point.
 */
import "dotenv/config";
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

describe.runIf(RUN)("share/publish rendition holds no DB connection (regression)", () => {
  const orgId = "00000000-0000-0000-0000-000000010600";
  const ownerId = "00000000-0000-0000-0000-000000010610";
  const wsId = "00000000-0000-0000-0000-000000010620";
  const docId = "00000000-0000-0000-0000-000000010630";
  const fileId = "00000000-0000-0000-0000-000000010631";

  let migratorClient: ReturnType<typeof postgres>;
  // The pool under test — capped at ONE connection. This is what
  // fastify.db runs on AND what the mock's probe query borrows.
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
    // documentSharesRoutes itself never touches adminDb, but
    // clerkAuthPlugin's org-resolution does (BYPASSRLS) — it must be
    // a properly-privileged connection, NOT the capped, RLS-scoped
    // `db` pool under test, or org auto-resolution fails outright.
    fastify.decorate("adminDb", drizzle(migratorClient) as unknown as FastifyInstance["adminDb"]);
    await fastify.register(clerkAuthPlugin, {});
    const { default: documentSharesRoutes } = await import("../shares.js");
    await fastify.register(documentSharesRoutes);
    await fastify.listen({ port: 0, host: "127.0.0.1" });
    const addr = fastify.server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    await migratorClient`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES
        (${orgId}, 'clerk_org_0106', 'Org 0106')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migratorClient`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${ownerId}, 'owner0106@rls.test', 'Owner 0106', 'clerk_owner_0106')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migratorClient`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${wsId}, 'WS 0106', ${ownerId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await migratorClient`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${wsId}, ${ownerId}, 'owner')
      ON CONFLICT DO NOTHING`;
    // docx (not xlsx) — must actually reach buildPdfRendition for
    // this test to exercise anything.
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
    await migratorClient`DELETE FROM document_shares WHERE workspace_id = ${wsId}`;
    await migratorClient`DELETE FROM documents WHERE workspace_id = ${wsId}`;
    await migratorClient`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await migratorClient`DELETE FROM workspaces WHERE id = ${wsId}`;
    await migratorClient`DELETE FROM users WHERE id = ${ownerId}`;
    await migratorClient`DELETE FROM orgs WHERE id = ${orgId}`;
    await fastify.close();
    await migratorClient.end();
    // Force-close even if the probe query is still parked in the
    // pool's queue (the regressed-code failure mode) — a wedged
    // orphan promise must never hang the suite.
    await singleConnClient.end({ timeout: 1 });
  });

  it("buildPdfRendition runs with the connection pool free — phase 1 already committed", async () => {
    buildPdfRenditionMock.mockReset();
    buildPdfRenditionMock.mockImplementation(async () => {
      // Borrow the SAME capped pool phase 1/3 use. If phase 1's
      // transaction is still open, this has nowhere to go.
      const probe = drizzle(singleConnClient).execute(drizzleSql`SELECT 1`);
      const timeout = new Promise((_resolve, reject) => {
        setTimeout(() => reject(new Error("pool_starved_timeout")), 3000);
      });
      await Promise.race([probe, timeout]);
      return { renditionPath: "renditions/ws-0106/doc-0106/v1.pdf", sizeBytes: 4096 };
    });

    const resp = await fetch(`${baseUrl}/documents/${docId}/share`, {
      method: "POST",
      headers: {
        "x-test-user-id": ownerId,
        "x-test-clerk-org-id": "clerk_org_0106",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    });

    const rawBody = await resp.text();
    expect(resp.status, `response body: ${rawBody}`).toBe(201);
    expect(buildPdfRenditionMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(rawBody) as { renditionAvailable: boolean };
    expect(body.renditionAvailable).toBe(true);
  });
});
