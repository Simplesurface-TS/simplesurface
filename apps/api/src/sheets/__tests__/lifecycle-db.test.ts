/**
 * A simplesheet's lifecycle against a real Postgres (the runtime role under RLS for reads, the privileged handle for
 * writes, as the routes run) and the local file store. One lifecycle for every file (K7, 0141): no system of its own.
 *
 *   - the mark (0142): written on the privileged handle, read by a member under RLS, by no one else;
 *   - Moe's change is a version (reason "moe") with the copy before kept once, and replaced_version set so an editor
 *     opened before it can't save over it; the generic versions list shows both;
 *   - Undo saves the copy before as the next version (reason "undo"), the same bytes;
 *   - Undo is refused when the file changed since, and while someone else holds the check-out.
 *
 * DB-backed (CI db-tests job; skips without DATABASE_URL).
 */
import "dotenv/config";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq } from "drizzle-orm";
import { getFile, putFile } from "../../lib/file-store.js";
import { saveFileVersion } from "../../lib/collab/file-save.js";
import { acquireLease } from "../../lib/collab/leases.js";
import { simplesheets } from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";
import simpleslidesRoutes from "../../routes/documents/simpleslides.js";
import { markSimplesheet } from "../store.js";
import { undoSheetChange } from "../undo.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

describe.runIf(RUN)("a simplesheet's versions, check-out and Undo — against Postgres", () => {
  const orgId = "00000000-0000-0000-0000-000000551a01";
  const owner = "00000000-0000-0000-0000-000000551a02";
  const editor = "00000000-0000-0000-0000-000000551a03";
  const stranger = "00000000-0000-0000-0000-000000551a04";
  const wsId = "00000000-0000-0000-0000-000000551a05";
  const sheetId = "00000000-0000-0000-0000-000000551a06";
  const firstPath = `workspaces/${wsId}/1-model.xlsx`;
  const FIRST = Buffer.from("the model as Moe built it");
  const MOE = Buffer.from("the model after Moe's change");

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;
  let fastify: FastifyInstance;
  let dir: string;

  const row = async () =>
    (
      await migrator`SELECT storage_path, version, replaced_version FROM documents WHERE id = ${sheetId}`
    )[0] as unknown as { storage_path: string; version: number; replaced_version: number | null };
  const versions = async () =>
    (await migrator`SELECT n, reason, note, storage_path FROM file_versions WHERE document_id = ${sheetId} ORDER BY n`) as unknown as {
      n: number;
      reason: string;
      note: string | null;
      storage_path: string;
    }[];
  const before = async () => {
    const r = await row();
    return { storagePath: r.storage_path, sizeBytes: 1, uploadedBy: owner };
  };

  beforeAll(async () => {
    process.env.NODE_ENV =
      process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");
    dir = await mkdtemp(path.join(os.tmpdir(), "sheets-p1-store-"));
    process.env.LOCAL_FILE_STORE_DIR = dir;
    delete process.env.GCS_BUCKET_NAME;
    migrator = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    runtime = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });
    fastify = Fastify({ logger: false });
    fastify.decorate("db", drizzle(runtime) as unknown as FastifyInstance["db"]);
    fastify.decorate("adminDb", drizzle(migrator) as unknown as FastifyInstance["adminDb"]);
    fastify.decorate("redis", null);
    fastify.decorate("authenticate", async (request: FastifyRequest) => {
      (request as unknown as { authUser: unknown }).authUser = {
        id: String(request.headers["x-user"]),
        activeOrgId: orgId,
      };
    });
    await fastify.register(simpleslidesRoutes);
    await migrator`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_551a_org', 'Org') ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${owner}, 'owner@551a.test', 'Olu', 'clerk_551a_owner'),
        (${editor}, 'editor@551a.test', 'Ana', 'clerk_551a_editor'),
        (${stranger}, 'stranger@551a.test', 'Sam', 'clerk_551a_stranger')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'Team', ${owner}, ${orgId}) ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${wsId}, ${owner}, 'owner'), (${wsId}, ${editor}, 'editor')
      ON CONFLICT DO NOTHING`;
    await putFile(firstPath, FIRST, XLSX);
    await migrator`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, position, uploaded_by, storage_path, file_id, version)
      VALUES (${sheetId}, ${wsId}, 'Heat pump model.xlsx', 'xlsx', ${XLSX}, ${FIRST.length}, 0, ${owner}, ${firstPath}, '00000000-0000-0000-0000-000000551a1f', 1)
      ON CONFLICT (id) DO NOTHING`;
  });

  afterAll(async () => {
    if (!migrator) return;
    await migrator`DELETE FROM item_leases WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM documents WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspaces WHERE id = ${wsId}`;
    await migrator`DELETE FROM users WHERE id IN (${owner}, ${editor}, ${stranger})`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await fastify?.close();
    await migrator.end();
    await runtime.end();
    await rm(dir, { recursive: true, force: true });
  });

  it("marks the document a simplesheet: a member reads the mark under RLS, no one else", async () => {
    await markSimplesheet(fastify, { documentId: sheetId, workspaceId: wsId, userId: owner });
    await markSimplesheet(fastify, { documentId: sheetId, workspaceId: wsId, userId: owner });
    const read = (userId: string) =>
      withRLS(fastify.db, { userId, orgId }, (tx) =>
        tx.select().from(simplesheets).where(eq(simplesheets.documentId, sheetId))
      );
    expect(await read(editor)).toHaveLength(1);
    expect(await read(stranger)).toHaveLength(0);
  });

  it("saves Moe's change as a version, the copy before kept once, and an editor opened before it set aside", async () => {
    const saved = await saveFileVersion(fastify, {
      documentId: sheetId,
      workspaceId: wsId,
      expect: 1,
      before: await before(),
      bytes: MOE,
      mime: XLSX,
      ext: "xlsx",
      reason: "moe",
      note: "Changed 1 cell in Heat pump model.xlsx",
      userId: editor,
      replaced: true,
    });
    expect(saved.version).toBe(2);
    expect((await row()).replaced_version).toBe(2);
    expect((await versions()).map((v) => [v.n, v.reason, v.note])).toEqual([
      [1, "save", null],
      [2, "moe", "Changed 1 cell in Heat pump model.xlsx"],
    ]);
    // The one versions list every file format shares.
    const res = await fastify.inject({
      method: "GET",
      url: `/documents/${sheetId}/file/versions`,
      headers: { "x-user": editor },
    });
    expect(res.statusCode).toBe(200);
    const list = res.json() as { n: number; reason: string; current: boolean }[];
    expect(list.map((v) => [v.n, v.reason, v.current])).toEqual([
      [2, "moe", true],
      [1, "save", false],
    ]);
  });

  it("refuses Undo while someone else holds the check-out, then undoes it for the holder", async () => {
    const r = await row();
    const undo = {
      before: { storagePath: firstPath, sizeBytes: FIRST.length },
      after: { version: r.version, storagePath: r.storage_path },
    };
    await acquireLease(fastify.adminDb!, {
      itemId: sheetId,
      workspaceId: wsId,
      itemType: "file",
      userId: editor,
      ms: 60_000,
    });
    expect(await undoSheetChange(fastify, { userId: owner, orgId }, sheetId, undo)).toMatchObject({
      ok: false,
      status: 409,
      error: "checked_out",
    });
    expect(await undoSheetChange(fastify, { userId: editor, orgId }, sheetId, undo)).toEqual({
      ok: true,
    });
    const now = await row();
    expect(now.version).toBe(3);
    expect(await getFile(now.storage_path)).toEqual(FIRST);
    expect((await versions()).at(-1)).toMatchObject({
      n: 3,
      reason: "undo",
      note: "Moe's change undone.",
    });
  });

  it("refuses Undo once the file changed since Moe's change", async () => {
    const r = await row();
    const change = await saveFileVersion(fastify, {
      documentId: sheetId,
      workspaceId: wsId,
      expect: r.version,
      before: await before(),
      bytes: MOE,
      mime: XLSX,
      ext: "xlsx",
      reason: "moe",
      note: "Changed 1 cell",
      userId: editor,
      replaced: true,
    });
    // The analyst saves in the editor after it.
    await saveFileVersion(fastify, {
      documentId: sheetId,
      workspaceId: wsId,
      expect: change.version,
      before: await before(),
      bytes: Buffer.from("the analyst's own edit"),
      mime: XLSX,
      ext: "xlsx",
      reason: "save",
      note: null,
      userId: editor,
    });
    const undo = {
      before: { storagePath: firstPath, sizeBytes: FIRST.length },
      after: { version: change.version, storagePath: change.storagePath },
    };
    expect(await undoSheetChange(fastify, { userId: editor, orgId }, sheetId, undo)).toMatchObject({
      ok: false,
      status: 409,
      changed: true,
    });
  });
});
