/**
 * Open as PPTX (24 Nov), against a real Postgres (the runtime role under RLS, as the route runs) and the local file
 * store: POST /documents/:id/simpleslides/pptx-file
 *
 *   - makes a NEW .pptx document in the deck's workspace, "<deck>.pptx", from the PPTX engine, naming the deck it came
 *     from (made_from_document_id); the deck itself is not touched (one way: it stays the sourced original);
 *   - asked again, offers the PPTX made before and makes nothing;
 *   - asked for a fresh one, always makes a new file ("<deck> (2).pptx") and leaves the one before as it was; the
 *     offer is then the newest;
 *   - a member who can only view can't add files; a file that is not a deck is refused.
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
import type { SimpleDeck } from "@simplesurface/shared";
import { unzipSync } from "fflate";
import { getFile, putFile } from "../../../lib/file-store.js";
import simpleslidesRoutes from "../simpleslides.js";
import { kitBytes, kitPath, rebuildDeck } from "../../../simpleslides/deck.js";
import { batteryWritten, KIT } from "../../../simpleslides/__tests__/fixtures/deck-v2.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("Open as PPTX — against Postgres", () => {
  const orgId = "00000000-0000-0000-0000-000000660b01";
  const owner = "00000000-0000-0000-0000-000000660b02";
  const viewer = "00000000-0000-0000-0000-000000660b04";
  const wsId = "00000000-0000-0000-0000-000000660b05";
  const deckId = "00000000-0000-0000-0000-000000660b06";
  const MIME = "application/vnd.simplesurface.simpleslides+json";
  const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;
  let fastify: FastifyInstance;
  let dir: string;
  let made: SimpleDeck;
  const deckPath = `workspaces/${wsId}/1-deck.json`;

  const open = async (user: string, id: string, body: unknown = {}) => {
    const res = await fastify.inject({
      method: "POST",
      url: `/documents/${id}/simpleslides/pptx-file`,
      headers: { "x-user": user, "content-type": "application/json" },
      payload: JSON.stringify(body),
    });
    return { status: res.statusCode, body: res.json() as Record<string, unknown> };
  };
  const pptxRows = async () =>
    (await migrator`
      SELECT id, title, format, mime_type, storage_path, size_bytes, made_from_document_id, uploaded_by
      FROM documents WHERE workspace_id = ${wsId} AND format = 'pptx' ORDER BY created_at`) as unknown as {
      id: string;
      title: string;
      format: string;
      mime_type: string;
      storage_path: string;
      size_bytes: number;
      made_from_document_id: string | null;
      uploaded_by: string;
    }[];
  const deckRow = async () =>
    (
      await migrator`SELECT storage_path, version, updated_at FROM documents WHERE id = ${deckId}`
    )[0] as unknown as { storage_path: string; version: number; updated_at: Date };

  beforeAll(async () => {
    process.env.NODE_ENV =
      process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");
    dir = await mkdtemp(path.join(os.tmpdir(), "ss-pptx-file-"));
    process.env.LOCAL_FILE_STORE_DIR = dir;
    delete process.env.GCS_BUCKET_NAME;
    delete process.env.SLIDE_RENDER_URL;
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

    await migrator`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_6p0b_org', 'Org') ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${owner}, 'owner@6p0b.test', 'Olu', 'clerk_6p0b_owner'),
        (${viewer}, 'viewer@6p0b.test', 'Vik', 'clerk_6p0b_viewer')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'Team', ${owner}, ${orgId}) ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${wsId}, ${owner}, 'owner'), (${wsId}, ${viewer}, 'viewer')
      ON CONFLICT DO NOTHING`;
    made = rebuildDeck(batteryWritten({ pages: 4 }), KIT).deck;
    const bytes = Buffer.from(JSON.stringify(made));
    await putFile(deckPath, bytes, MIME);
    await putFile(kitPath(wsId, deckId, made.kit!.sha)!, kitBytes(KIT).bytes, "application/json");
    await migrator`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, position, uploaded_by, storage_path, file_id, version)
      VALUES (${deckId}, ${wsId}, 'Battery deck', 'simpleslides', ${MIME}, ${bytes.length}, 0, ${owner}, ${deckPath}, '00000000-0000-0000-0000-000000660b1f', 1)
      ON CONFLICT (id) DO NOTHING`;
  });

  afterAll(async () => {
    if (!migrator) return;
    await migrator`DELETE FROM documents WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspaces WHERE id = ${wsId}`;
    await migrator`DELETE FROM users WHERE id IN (${owner}, ${viewer})`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await fastify?.close();
    await runtime?.end();
    await migrator.end();
    await rm(dir, { recursive: true, force: true });
  });

  it("a member who can only view can't add files: refused, nothing made", async () => {
    const r = await open(viewer, deckId);
    expect(r.status).toBe(403);
    expect(r.body).toMatchObject({ error: "can_view" });
    expect(await pptxRows()).toHaveLength(0);
  });

  it("makes a new linked .pptx file beside the deck from the PPTX engine; the deck is not touched", async () => {
    const before = await deckRow();
    const r = await open(owner, deckId);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ made: true, title: "Battery deck.pptx" });
    const rows = await pptxRows();
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.id).toBe(r.body.documentId);
    expect(row).toMatchObject({
      title: "Battery deck.pptx",
      format: "pptx",
      mime_type: PPTX,
      made_from_document_id: deckId,
      uploaded_by: owner,
    });
    // The stored file is the deck as a PPTX: a slide per page.
    const bytes = (await getFile(row.storage_path))!;
    expect(bytes.length).toBe(row.size_bytes);
    const slides = Object.keys(unzipSync(new Uint8Array(bytes))).filter((k) =>
      /^ppt\/slides\/slide\d+\.xml$/.test(k)
    );
    expect(slides).toHaveLength(made.slides.length);
    // One way: the deck is the same object at the same version.
    const after = await deckRow();
    expect(after.storage_path).toBe(before.storage_path);
    expect(after.version).toBe(before.version);
  });

  it("asked again: the PPTX made before is offered and nothing is made", async () => {
    const [first] = await pptxRows();
    const r = await open(owner, deckId);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      made: false,
      existing: { documentId: first!.id, title: "Battery deck.pptx" },
    });
    expect(await pptxRows()).toHaveLength(1);
  });

  it("a fresh one is always a new file; the one before stays as it was; the offer is then the newest", async () => {
    const [first] = await pptxRows();
    const firstBytes = await getFile(first!.storage_path);
    const r = await open(owner, deckId, { fresh: true });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ made: true, title: "Battery deck (2).pptx" });
    const rows = await pptxRows();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual(first);
    expect(await getFile(first!.storage_path)).toEqual(firstBytes);
    expect(rows[1]!.made_from_document_id).toBe(deckId);
    const again = await open(owner, deckId);
    expect(again.body).toMatchObject({
      made: false,
      existing: { documentId: r.body.documentId, title: "Battery deck (2).pptx" },
    });
  });

  it("a file that is not a deck, and one that is not there, are refused", async () => {
    const [pptx] = await pptxRows();
    expect((await open(owner, pptx!.id)).status).toBe(400);
    expect((await open(owner, "00000000-0000-0000-0000-000000660bff")).status).toBe(404);
  });
});
