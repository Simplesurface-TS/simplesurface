/**
 * simplesheets phase 1, the web's API, against a real Postgres (the runtime role under RLS for reads, the privileged
 * handle for writes, as the routes run) and the local file store:
 *
 *   - the shared restore (POST /documents/:id/file/versions/:n/restore) brings a simplesheet's version back as its
 *     bytes, as the next version (reason "restore", the deck's line), through the one file lifecycle; `replaced` is set
 *     so an editing session opened before it cannot save over it;
 *   - the same check-out rule as a deck: in a team, the holder or the owner; someone else is refused with who holds it,
 *     Can view is refused; a version the caller did not read is stale; a version that is not there is refused;
 *   - an xlsx that is not a simplesheet is not restored here (the route stays a deck's and a simplesheet's);
 *   - the documents list and GET /documents/:id mark a simplesheet (`simplesheet: true`), and nothing else;
 *   - GET /documents/simplesheets/lines serves copy:simplesheet.WEB.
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
import { SIMPLESHEET_LINES_DEFAULT } from "@simplesurface/shared";
import { getFile, putFile } from "../../../lib/file-store.js";
import documentRoutes from "../index.js";
import leaseRoutes from "../leases.js";
import simplesheetsRoutes from "../simplesheets.js";
import simpleslidesRoutes from "../simpleslides.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("simplesheets in the web: restore and the mark — against Postgres", () => {
  const orgId = "00000000-0000-0000-0000-000000551b01";
  const owner = "00000000-0000-0000-0000-000000551b02";
  const editor = "00000000-0000-0000-0000-000000551b03";
  const viewer = "00000000-0000-0000-0000-000000551b04";
  const wsId = "00000000-0000-0000-0000-000000551b05";
  const sheetId = "00000000-0000-0000-0000-000000551b06";
  const plainId = "00000000-0000-0000-0000-000000551b07";
  const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;
  let fastify: FastifyInstance;
  let dir: string;
  const v1Path = `workspaces/${wsId}/1-model.xlsx`;
  const v2Path = `workspaces/${wsId}/file-versions/${sheetId}/2-model.xlsx`;
  const plainPath = `workspaces/${wsId}/1-plain.xlsx`;
  const v1 = Buffer.from("model as Moe built it");
  const v2 = Buffer.from("model after Moe's change");

  const call = async (user: string, method: "GET" | "POST", url: string, body?: unknown) => {
    const res = await fastify.inject({
      method,
      url,
      headers: { "x-user": user, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { payload: JSON.stringify(body) } : {}),
    });
    return { status: res.statusCode, body: res.json() as Record<string, unknown> };
  };
  const docRow = async (id: string) =>
    (
      await migrator`SELECT storage_path, version, replaced_version FROM documents WHERE id = ${id}`
    )[0] as unknown as { storage_path: string; version: number; replaced_version: number | null };

  beforeAll(async () => {
    process.env.NODE_ENV =
      process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");
    dir = await mkdtemp(path.join(os.tmpdir(), "ss-sheet-store-"));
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
    await fastify.register(leaseRoutes);
    await fastify.register(simpleslidesRoutes);
    await fastify.register(simplesheetsRoutes);
    await fastify.register(documentRoutes);

    await migrator`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_5s1b_org', 'Org') ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${owner}, 'owner@5s1b.test', 'Olu', 'clerk_5s1b_owner'),
        (${editor}, 'editor@5s1b.test', 'Ana', 'clerk_5s1b_editor'),
        (${viewer}, 'viewer@5s1b.test', 'Vik', 'clerk_5s1b_viewer')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'Team', ${owner}, ${orgId}) ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${wsId}, ${owner}, 'owner'), (${wsId}, ${editor}, 'editor'), (${wsId}, ${viewer}, 'viewer')
      ON CONFLICT DO NOTHING`;

    // A simplesheet at version 2 (Moe changed it; the copy before is version 1), and a plain xlsx.
    await putFile(v1Path, v1, XLSX);
    await putFile(v2Path, v2, XLSX);
    await putFile(plainPath, v1, XLSX);
    await migrator`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, position, uploaded_by, storage_path, file_id, version)
      VALUES
        (${sheetId}, ${wsId}, 'Heat pump model.xlsx', 'xlsx', ${XLSX}, ${v2.length}, 0, ${owner}, ${v2Path}, '00000000-0000-0000-0000-000000551b1f', 2),
        (${plainId}, ${wsId}, 'Plain.xlsx', 'xlsx', ${XLSX}, ${v1.length}, 1, ${owner}, ${plainPath}, '00000000-0000-0000-0000-000000551b2f', 1)
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO file_versions (document_id, workspace_id, n, storage_path, size_bytes, reason, created_by)
      VALUES
        (${sheetId}, ${wsId}, 1, ${v1Path}, ${v1.length}, 'save', ${owner}),
        (${sheetId}, ${wsId}, 2, ${v2Path}, ${v2.length}, 'moe', ${owner}),
        (${plainId}, ${wsId}, 1, ${plainPath}, ${v1.length}, 'save', ${owner})
      ON CONFLICT DO NOTHING`;
    await migrator`INSERT INTO simplesheets (document_id, workspace_id, created_by) VALUES (${sheetId}, ${wsId}, ${owner}) ON CONFLICT DO NOTHING`;
  });

  afterAll(async () => {
    if (!migrator) return;
    await migrator`DELETE FROM item_leases WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM documents WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspaces WHERE id = ${wsId}`;
    await migrator`DELETE FROM users WHERE id IN (${owner}, ${editor}, ${viewer})`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await fastify?.close();
    await runtime?.end();
    await migrator.end();
    await rm(dir, { recursive: true, force: true });
  });

  it("the documents list and GET /documents/:id mark the simplesheet, and only it", async () => {
    const list = await fastify.inject({
      method: "GET",
      url: `/workspaces/${wsId}/documents`,
      headers: { "x-user": viewer },
    });
    expect(list.statusCode, list.body).toBe(200);
    const rows = list.json() as { id: string; simplesheet?: boolean }[];
    expect(rows.find((r) => r.id === sheetId)?.simplesheet).toBe(true);
    expect("simplesheet" in rows.find((r) => r.id === plainId)!).toBe(false);
    expect((await call(viewer, "GET", `/documents/${sheetId}`)).body.simplesheet).toBe(true);
    expect("simplesheet" in (await call(viewer, "GET", `/documents/${plainId}`)).body).toBe(false);
  });

  it("serves the web's words (copy:simplesheet.WEB)", async () => {
    const r = await call(viewer, "GET", "/documents/simplesheets/lines");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ marker: SIMPLESHEET_LINES_DEFAULT.marker, keep: "Keep" });
  });

  it("in a team: no restore without the check-out; Can view is refused; the owner may restore while Ana holds it", async () => {
    const free = await call(editor, "POST", `/documents/${sheetId}/file/versions/1/restore`, {});
    expect(free.status).toBe(409);
    expect(free.body).toMatchObject({ error: "check_out_first", line: "check_out" });
    const seen = await call(viewer, "POST", `/documents/${sheetId}/file/versions/1/restore`, {});
    expect(seen.status).toBe(403);
    expect((await call(editor, "POST", `/documents/${sheetId}/lease`)).status).toBe(200);
    const byOwner = await call(owner, "POST", `/documents/${sheetId}/file/versions/1/restore`, {});
    expect(byOwner.status, JSON.stringify(byOwner.body)).toBe(200);
    expect(byOwner.body).toMatchObject({ version: 3, n: 3, line: "Version 1 restored." });
    expect((await getFile((await docRow(sheetId)).storage_path))!.toString()).toBe(v1.toString());
  });

  it("the holder restores version 1: its bytes as the next version, reason restore, replaced set", async () => {
    const before = await docRow(sheetId);
    const stale = await call(editor, "POST", `/documents/${sheetId}/file/versions/1/restore`, {
      version: before.version - 1,
    });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ line: "stale", message: SIMPLESHEET_LINES_DEFAULT.stale });
    const r = await call(editor, "POST", `/documents/${sheetId}/file/versions/1/restore`, {
      version: before.version,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ version: before.version + 1, line: "Version 1 restored." });
    const row = await docRow(sheetId);
    expect(row.version).toBe(before.version + 1);
    expect(row.replaced_version).toBe(row.version);
    expect(row.storage_path.startsWith(`workspaces/${wsId}/file-versions/${sheetId}/`)).toBe(true);
    expect((await getFile(row.storage_path))!.toString()).toBe(v1.toString());
    // The copy restored from is never written again.
    expect((await getFile(v1Path))!.toString()).toBe(v1.toString());
    const [v] = await migrator`
      SELECT reason, note, created_by FROM file_versions WHERE document_id = ${sheetId} AND n = ${r.body.n as number}`;
    expect([v!.reason, v!.note, v!.created_by]).toEqual(["restore", "Version 1 restored.", editor]);
    const list = await call(viewer, "GET", `/documents/${sheetId}/file/versions`);
    expect(Array.isArray(list.body)).toBe(true);
    expect((list.body as unknown as { reason: string; current: boolean }[])[0]).toMatchObject({
      reason: "restore",
      current: true,
    });
  });

  it("a version that is not there is refused; a plain xlsx is not restored here", async () => {
    const none = await call(editor, "POST", `/documents/${sheetId}/file/versions/99/restore`, {});
    expect(none.status).toBe(404);
    expect(none.body).toMatchObject({ line: "no_version" });
    const plain = await call(owner, "POST", `/documents/${plainId}/file/versions/1/restore`, {});
    expect(plain.status).toBe(400);
    expect((await docRow(plainId)).version).toBe(1);
  });
});
