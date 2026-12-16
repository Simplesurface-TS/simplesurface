/**
 * simple.docs — GET /documents/:id/simpledoc (routes/documents/simpledoc.ts).
 *
 * Covers: the read, and RLS (cross-workspace → 404). The collaboration server here is REAL
 * (`createSimpledocHocuspocus` over the test's own Postgres handle); only the process-wide getter is
 * swapped for it.
 *
 * DB-backed (CI db-tests job; skips without DATABASE_URL).
 */
import "dotenv/config";
import Fastify, { type FastifyInstance } from "fastify";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import type { Hocuspocus } from "@hocuspocus/server";
import { applyMarkdownEdit, deriveSnapshot, emptyStateUpdate } from "@simplesurface/simpledoc";
import { simpleDocs } from "../../../db/schema.js";
import type * as HocuspocusModule from "../../../lib/simpledoc/hocuspocus.js";

// Only the process-wide getter is replaced; the instance it returns is
// built by the real factory in `beforeAll`, once `fastify.db` exists.
let hocuspocus: Hocuspocus | null = null;
vi.mock("../../../lib/simpledoc/hocuspocus.js", async (importOriginal) => {
  const actual = await importOriginal<typeof HocuspocusModule>();
  return { ...actual, getSimpledocHocuspocus: () => hocuspocus! };
});

import clerkAuthPlugin from "../../../plugins/clerk-auth.js";
import { createSimpledocHocuspocus } from "../../../lib/simpledoc/hocuspocus.js";
import simpledocAgentRoutes from "../simpledoc.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

type GetBody = {
  markdown: string;
  json: { type: string; content?: unknown[] };
  version: number;
  wordCount: number;
};
const jsonOf = <T>(res: Response): Promise<T> => res.json() as Promise<T>;

describe.runIf(RUN)("simple.docs agent edit API", () => {
  const orgId = "00000000-0000-0000-0000-00000ed17001";
  const userId = "00000000-0000-0000-0000-00000ed17002";
  const outsiderId = "00000000-0000-0000-0000-00000ed17004";
  const wsId = "00000000-0000-0000-0000-00000ed17003";
  const otherWsId = "00000000-0000-0000-0000-00000ed17005";
  const docId = "00000000-0000-0000-0000-00000ed17006";
  const clerkUser = "clerk_ed17_user";
  const clerkOutsider = "clerk_ed17_outsider";

  let fastify: FastifyInstance;
  let baseUrl: string;
  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;
  // Seed / assert against `simple_docs` through Drizzle (the app's own
  // bytea + jsonb serialization), not raw SQL template literals.
  let seedDb: ReturnType<typeof drizzle>;

  const seededState = () =>
    new Uint8Array(applyMarkdownEdit(emptyStateUpdate(), "replace", "Seed body."));

  beforeAll(async () => {
    process.env.NODE_ENV =
      process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");
    migrator = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    runtime = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });
    seedDb = drizzle(migrator);

    fastify = Fastify({ logger: false });
    fastify.decorate("db", drizzle(runtime) as unknown as FastifyInstance["db"]);
    fastify.decorate("adminDb", drizzle(migrator) as unknown as FastifyInstance["adminDb"]);
    await fastify.register(clerkAuthPlugin, {});
    await fastify.register(simpledocAgentRoutes);
    // No `fastify.redis` decorator here, so the Redis extension is not
    // installed — this instance is single-node. Cross-instance fan-out
    // is Redis's job and is not exercised by any test; see the route.
    hocuspocus = createSimpledocHocuspocus(fastify);
    await fastify.listen({ port: 0, host: "127.0.0.1" });
    baseUrl = `http://127.0.0.1:${(fastify.server.address() as AddressInfo).port}`;

    await migrator`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_ed17_org', 'Org') ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userId}, 'u@ed17.test', 'Ed17 User', ${clerkUser}),
        (${outsiderId}, 'o@ed17.test', 'Ed17 Outsider', ${clerkOutsider})
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${wsId}, 'WS', ${userId}, ${orgId}), (${otherWsId}, 'Other', ${outsiderId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${wsId}, ${userId}, 'owner'), (${otherWsId}, ${outsiderId}, 'owner')
      ON CONFLICT DO NOTHING`;
    await migrator`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, position, uploaded_by)
      VALUES (${docId}, ${wsId}, 'Doc', 'simpledoc', 'application/vnd.simplesurface.simpledoc+json', 0, 0, ${userId})
      ON CONFLICT (id) DO NOTHING`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM simple_docs WHERE document_id = ${docId}`;
    await migrator`DELETE FROM documents WHERE workspace_id IN (${wsId}, ${otherWsId})`;
    await migrator`DELETE FROM workspace_members WHERE workspace_id IN (${wsId}, ${otherWsId})`;
    await migrator`DELETE FROM workspaces WHERE id IN (${wsId}, ${otherWsId})`;
    await migrator`DELETE FROM users WHERE id IN (${userId}, ${outsiderId})`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await fastify.close();
    await migrator.end();
    await runtime.end();
  });

  beforeEach(async () => {
    // A document left in memory would shadow the row we are about to
    // re-seed, so every case starts with nothing loaded.
    for (const doc of [...hocuspocus!.documents.values()]) {
      await hocuspocus!.unloadDocument(doc);
    }
    const state = seededState();
    const snap = deriveSnapshot(state);
    await migrator`DELETE FROM simple_docs WHERE document_id = ${docId}`;
    await seedDb.insert(simpleDocs).values({
      documentId: docId,
      yjsState: state,
      contentJson: snap.json,
      contentText: snap.text,
      wordCount: snap.wordCount,
      version: 1,
    });
  });

  const hdr = (uid: string) => ({
    "x-test-user-id": uid,
    "x-test-clerk-org-id": "clerk_ed17_org",
    "Content-Type": "application/json",
  });

  const get = (uid = userId) =>
    fetch(`${baseUrl}/documents/${docId}/simpledoc`, { headers: hdr(uid) });

  it("GET returns markdown / json / version / wordCount", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    const body = await jsonOf<GetBody>(res);
    expect(body.markdown).toContain("Seed body.");
    expect(body.json.type).toBe("doc");
    expect(body.version).toBe(1);
    expect(body.wordCount).toBe(2);
  });

  it("GET from a non-member is a 404 (RLS)", async () => {
    expect((await get(outsiderId)).status).toBe(404);
  });
});
