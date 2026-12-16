/**
 * simple.docs collab — `onAuthenticate` gate (lib/simpledoc/hocuspocus.ts).
 *
 * Exercises the auth hook directly: a workspace member gets a context,
 * a view-only member connects read-only, and a non-member is refused.
 * Also checks the `fetch`/`store` Database hooks round-trip the Yjs
 * state and rewrite the snapshot columns.
 *
 * DB-backed (CI db-tests job; skips without DATABASE_URL).
 */
import "dotenv/config";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { applyMarkdownEdit, emptyStateUpdate } from "@simplesurface/simpledoc";
import { createSimpledocHocuspocus } from "../../../lib/simpledoc/hocuspocus.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("simpledoc collab — onAuthenticate + Database hooks", () => {
  const orgId = "00000000-0000-0000-0000-00000c01ab01";
  const ownerId = "00000000-0000-0000-0000-00000c01ab02";
  const viewerId = "00000000-0000-0000-0000-00000c01ab03";
  const outsiderId = "00000000-0000-0000-0000-00000c01ab04";
  const wsId = "00000000-0000-0000-0000-00000c01ab05";
  const docId = "00000000-0000-0000-0000-00000c01ab06";
  const deletedDocId = "00000000-0000-0000-0000-00000c01ab07";
  const clerkOwner = "clerk_c01ab_owner";
  const clerkViewer = "clerk_c01ab_viewer";
  const clerkOutsider = "clerk_c01ab_outsider";

  let fastify: FastifyInstance;
  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;
  let hocuspocus: ReturnType<typeof createSimpledocHocuspocus>;

  beforeAll(async () => {
    process.env.NODE_ENV =
      process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");
    migrator = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    runtime = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });

    fastify = Fastify({ logger: false });
    fastify.decorate("db", drizzle(runtime) as unknown as FastifyInstance["db"]);
    fastify.decorate("adminDb", drizzle(migrator) as unknown as FastifyInstance["adminDb"]);
    fastify.decorate("redis", null);
    hocuspocus = createSimpledocHocuspocus(fastify);

    const state = Buffer.from(emptyStateUpdate());
    await migrator`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_c01ab_org', 'Org') ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${ownerId}, 'owner@c01ab.test', 'Owner', ${clerkOwner}),
        (${viewerId}, 'viewer@c01ab.test', 'Viewer', ${clerkViewer}),
        (${outsiderId}, 'out@c01ab.test', 'Outsider', ${clerkOutsider})
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'WS', ${ownerId}, ${orgId}) ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${wsId}, ${ownerId}, 'owner'), (${wsId}, ${viewerId}, 'viewer')
      ON CONFLICT DO NOTHING`;
    await migrator`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, position, uploaded_by)
      VALUES (${docId}, ${wsId}, 'Doc', 'simpledoc', 'application/vnd.simplesurface.simpledoc+json', 0, 0, ${ownerId})
      ON CONFLICT (id) DO NOTHING`;
    // A soft-deleted simple.doc, same workspace + owner — the auth
    // gate must still refuse it (see the "refuses a soft-deleted
    // document" case).
    await migrator`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, position, uploaded_by, deleted_at)
      VALUES (${deletedDocId}, ${wsId}, 'Trashed', 'simpledoc', 'application/vnd.simplesurface.simpledoc+json', 0, 1, ${ownerId}, now())
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO simple_docs (document_id, yjs_state) VALUES (${docId}, ${state})
      ON CONFLICT (document_id) DO NOTHING`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM simple_docs WHERE document_id = ${docId}`;
    await migrator`DELETE FROM documents WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspaces WHERE id = ${wsId}`;
    await migrator`DELETE FROM users WHERE id IN (${ownerId}, ${viewerId}, ${outsiderId})`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await fastify.close();
    await migrator.end();
    await runtime.end();
  });

  const auth = (token: string) => {
    const connectionConfig = { readOnly: false, isAuthenticated: false };
    // The hook only reads token / documentName / connectionConfig.
    return hocuspocus.configuration.onAuthenticate!({
      token,
      documentName: docId,
      connectionConfig,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).then((ctx: unknown) => ({ ctx, connectionConfig }));
  };

  it("accepts a workspace member (read-write while they hold the check-out: two people here, K7)", async () => {
    // Nobody holds it: the owner reads it.
    const first = await auth(`test:${clerkOwner}`);
    expect((first.ctx as { userId: string }).userId).toBe(ownerId);
    expect(first.connectionConfig.readOnly).toBe(true);
    await migrator`
      INSERT INTO item_leases (item_id, workspace_id, item_type, holder_id, expires_at)
      VALUES (${docId}, ${wsId}, 'simpledoc', ${ownerId}, now() + interval '1 hour')
      ON CONFLICT (item_id) DO NOTHING`;
    try {
      const { ctx, connectionConfig } = await auth(`test:${clerkOwner}`);
      expect((ctx as { userId: string }).userId).toBe(ownerId);
      expect(connectionConfig.readOnly).toBe(false);
    } finally {
      await migrator`DELETE FROM item_leases WHERE item_id = ${docId}`;
    }
  });

  it("accepts a view-only member as read-only", async () => {
    const { ctx, connectionConfig } = await auth(`test:${clerkViewer}`);
    expect((ctx as { userId: string }).userId).toBe(viewerId);
    expect(connectionConfig.readOnly).toBe(true);
  });

  it("refuses a non-member", async () => {
    await expect(auth(`test:${clerkOutsider}`)).rejects.toThrow();
  });

  it("refuses a soft-deleted document (even for its owner)", async () => {
    const connectionConfig = { readOnly: false, isAuthenticated: false };
    await expect(
      hocuspocus.configuration.onAuthenticate!({
        token: `test:${clerkOwner}`,
        documentName: deletedDocId,
        connectionConfig,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any)
    ).rejects.toThrow();
  });

  it("fetch/store round-trip the Yjs state and rewrite the snapshot", async () => {
    const db = hocuspocus.configuration.extensions.find(
      (e) => (e as { onLoadDocument?: unknown }).onLoadDocument
    ) as {
      configuration: {
        fetch: (d: unknown) => Promise<Uint8Array | null>;
        store: (d: unknown) => Promise<void>;
      };
    };
    const ctx = { userId: ownerId, orgId, name: "Owner", color: "#000" };

    const loaded = await db.configuration.fetch({ documentName: docId, context: ctx });
    expect(loaded).toBeInstanceOf(Uint8Array);

    const edited = applyMarkdownEdit(loaded!, "replace", "# Hello\n\nSome body text here.");
    await db.configuration.store({
      documentName: docId,
      state: Buffer.from(edited),
      lastContext: ctx,
    });

    const rows = await migrator<{ content_text: string; word_count: number; version: number }[]>`
      SELECT content_text, word_count, version FROM simple_docs WHERE document_id = ${docId}`;
    expect(rows[0].content_text).toContain("Hello");
    expect(rows[0].word_count).toBeGreaterThan(0);
    expect(rows[0].version).toBe(2);
  });
});
