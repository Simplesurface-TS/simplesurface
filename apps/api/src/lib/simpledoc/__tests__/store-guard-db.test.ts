/**
 * simple.docs — the store guard against a real Postgres, with RLS on.
 *
 * The unit suite beside this (store-deleted-guard.test.ts) pins the
 * hook's behaviour on a zero-row UPDATE and the SQL the guard
 * generates. What it cannot prove is the part that only Postgres
 * decides: that `exists (... documents.deleted_at is null)`, evaluated
 * INSIDE `withRLS` as the storing user, actually filters — and, just as
 * important, that it does NOT filter for a user who is legitimately
 * editing a live document.
 *
 * That second case is the risk worth a test. The guard reads
 * `documents` under the storing user's RLS context while the write
 * lands on `simple_docs`. If those two policies ever disagree, a LIVE
 * document's store would be dropped and logged as "deleted" — silent
 * data loss. Today they cannot disagree: `documents_isolation`
 * (migration 0006) and `simple_docs_isolation` (migration 0110) are the
 * same `workspace_members` predicate on `app_current_user_id()`, and
 * 0110's subquery reads `documents` through 0006's policy. The
 * non-owner-editor case below is the regression guard on that
 * agreement — it fails the moment either policy is narrowed.
 *
 * The collaboration server is REAL, over this test's own Postgres
 * handle, with a recording logger in place of `fastify.log`. No HTTP:
 * a direct connection is the smallest thing that drives the store hook
 * end to end (`disconnect()` flushes it and resolves once it has run).
 *
 * DB-backed (CI db-tests job; skips without DATABASE_URL).
 */
import "dotenv/config";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import type { Hocuspocus } from "@hocuspocus/server";
import {
  applyMarkdownEdit,
  applyMarkdownEditToDoc,
  deriveSnapshot,
  emptyStateUpdate,
} from "@simplesurface/simpledoc";
import { simpleDocs } from "../../../db/schema.js";
import { createSimpledocHocuspocus, type SimpleDocConnectionContext } from "../hocuspocus.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

interface LogLine {
  obj: Record<string, unknown>;
  msg: string;
}

describe.runIf(RUN)("simple.docs store guard — against Postgres RLS", () => {
  const orgId = "00000000-0000-0000-0000-00000c5a7001";
  const ownerId = "00000000-0000-0000-0000-00000c5a7002";
  const editorId = "00000000-0000-0000-0000-00000c5a7003";
  const wsId = "00000000-0000-0000-0000-00000c5a7004";
  const docId = "00000000-0000-0000-0000-00000c5a7005";

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;
  let seedDb: ReturnType<typeof drizzle>;
  let hocuspocus: Hocuspocus;
  const logs: { info: LogLine[]; warn: LogLine[]; error: LogLine[] } = {
    info: [],
    warn: [],
    error: [],
  };

  const seededState = () =>
    new Uint8Array(applyMarkdownEdit(emptyStateUpdate(), "replace", "Seed body."));

  const record =
    (bucket: LogLine[]) =>
    (obj: Record<string, unknown> | string, msg?: string): void => {
      if (typeof obj === "string") bucket.push({ obj: {}, msg: obj });
      else bucket.push({ obj, msg: msg ?? "" });
    };

  beforeAll(async () => {
    process.env.NODE_ENV =
      process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");
    migrator = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    runtime = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });
    seedDb = drizzle(migrator);

    // No `redis`, so the Redis extension is not installed — this
    // instance is single-node, which is all the store hook needs.
    hocuspocus = createSimpledocHocuspocus({
      db: drizzle(runtime),
      redis: null,
      log: { info: record(logs.info), warn: record(logs.warn), error: record(logs.error) },
    } as unknown as FastifyInstance);

    await migrator`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_c5a7_org', 'Org') ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${ownerId}, 'owner@c5a7.test', 'C5a7 Owner', 'clerk_c5a7_owner'),
        (${editorId}, 'editor@c5a7.test', 'C5a7 Editor', 'clerk_c5a7_editor')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'WS', ${ownerId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    // A non-owner collaborator with the editor role — the case the
    // guard must never mistake for a deleted document.
    await migrator`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${wsId}, ${ownerId}, 'owner'), (${wsId}, ${editorId}, 'editor')
      ON CONFLICT DO NOTHING`;
    await migrator`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, position, uploaded_by)
      VALUES (${docId}, ${wsId}, 'Doc', 'simpledoc', 'application/vnd.simplesurface.simpledoc+json', 0, 0, ${ownerId})
      ON CONFLICT (id) DO NOTHING`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM simple_docs WHERE document_id = ${docId}`;
    await migrator`DELETE FROM documents WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspaces WHERE id = ${wsId}`;
    await migrator`DELETE FROM users WHERE id IN (${ownerId}, ${editorId})`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await migrator.end();
    await runtime.end();
  });

  beforeEach(async () => {
    // A document left in memory would shadow the row we re-seed below.
    for (const doc of [...hocuspocus.documents.values()]) {
      await hocuspocus.unloadDocument(doc);
    }
    logs.info.length = 0;
    logs.warn.length = 0;
    logs.error.length = 0;

    await migrator`UPDATE documents SET deleted_at = NULL WHERE id = ${docId}`;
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

  const context = (userId: string): SimpleDocConnectionContext => ({
    userId,
    orgId,
    name: "",
    color: "",
  });

  /** One edit through a direct connection; `disconnect` flushes the store. */
  async function editAndFlush(userId: string, markdown: string): Promise<void> {
    const connection = await hocuspocus.openDirectConnection(docId, context(userId));
    try {
      await connection.transact((doc) => {
        applyMarkdownEditToDoc(doc, "append", markdown);
      });
    } finally {
      await connection.disconnect();
    }
  }

  const readRow = async () => {
    const rows = await migrator<{ version: number; content_text: string }[]>`
      SELECT version, content_text FROM simple_docs WHERE document_id = ${docId}`;
    return rows[0];
  };

  const skipped = () => logs.warn.filter((l) => l.msg.includes("store skipped"));
  const persisted = () => logs.info.filter((l) => l.msg.includes("persisted Yjs state"));

  it("skips the store for a soft-deleted document and leaves simple_docs untouched", async () => {
    await migrator`UPDATE documents SET deleted_at = NOW() WHERE id = ${docId}`;

    await editAndFlush(ownerId, "Edit after the delete.");

    // The bug this exists for: the row was rewritten 67 seconds after
    // the DELETE answered 204.
    const row = await readRow();
    expect(row.version).toBe(1);
    expect(row.content_text).toContain("Seed body.");
    expect(row.content_text).not.toContain("Edit after the delete.");

    expect(skipped()).toHaveLength(1);
    expect(skipped()[0].msg).toContain("store skipped (deleted)");
    expect(skipped()[0].obj).toMatchObject({ documentName: docId, diagnosis: "deleted" });
    // Named as a delete, not as the "live document" fault.
    expect(logs.error).toHaveLength(0);
    expect(persisted()).toHaveLength(0);
  });

  it("stores again once the document is restored from the bin", async () => {
    await migrator`UPDATE documents SET deleted_at = NOW() WHERE id = ${docId}`;
    await editAndFlush(ownerId, "While it was deleted.");
    expect((await readRow()).version).toBe(1);

    // POST /documents/:docId/restore clears `deleted_at`. Nothing else
    // has to happen: the predicate passes and the next store writes.
    await migrator`UPDATE documents SET deleted_at = NULL WHERE id = ${docId}`;
    await editAndFlush(ownerId, "After the restore.");

    const row = await readRow();
    expect(row.version).toBe(2);
    expect(row.content_text).toContain("After the restore.");
    expect(persisted()).toHaveLength(1);
  });

  it("stores normally for a non-owner editor member of the same workspace", async () => {
    // The mislabel guard. This user writes `simple_docs` under
    // `simple_docs_isolation` and is read by the EXISTS under
    // `documents_isolation`; if those two ever disagree, this store is
    // dropped and logged as "deleted".
    await editAndFlush(editorId, "Written by the collaborator.");

    const row = await readRow();
    expect(row.version).toBe(2);
    expect(row.content_text).toContain("Written by the collaborator.");

    expect(skipped()).toHaveLength(0);
    expect(logs.error).toHaveLength(0);
    expect(persisted()).toHaveLength(1);
    expect(persisted()[0].obj).toMatchObject({ documentName: docId, userId: editorId });
  });
});
