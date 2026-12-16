/**
 * 3.5.13 against a real Postgres and the local file store: a part of a page moved or resized by hand through PATCH
 * /documents/:id/simpleslides (`op: "place"`), a code-only change saved as a version with code's line, like every other
 * change to a deck. The placement is on the stored deck and in its drawn page; Put back is a version too; restoring the
 * version before brings the page back as it was; a bad body, the cover, a part the page has not and a stale version are
 * refused and change nothing.
 *
 * The workspace has one member (its owner), so no check-out is needed. DB-backed (CI db-tests job; skips without
 * DATABASE_URL).
 */
import "dotenv/config";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { readSimpleDeck, type SimpleDeck } from "@simplesurface/shared";
import { getFile, putFile } from "../../../lib/file-store.js";
import simpleslidesRoutes from "../simpleslides.js";
import { kitBytes, kitPath, rebuildDeck } from "../../../simpleslides/deck.js";
import { batteryWritten, KIT } from "../../../simpleslides/__tests__/fixtures/deck-v2.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("simpleslides: move and resize a part — against Postgres", () => {
  const orgId = "00000000-0000-0000-0000-000000351301";
  const owner = "00000000-0000-0000-0000-000000351302";
  const wsId = "00000000-0000-0000-0000-000000351303";
  const deckId = "00000000-0000-0000-0000-000000351304";
  const MIME = "application/vnd.simplesurface.simpleslides+json";

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;
  let fastify: FastifyInstance;
  let dir: string;
  let made: SimpleDeck;
  const firstPath = `workspaces/${wsId}/1-deck.json`;

  const call = async (method: "PATCH" | "POST", url: string, body?: unknown) => {
    const res = await fastify.inject({
      method,
      url,
      headers: { "x-user": owner, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { payload: JSON.stringify(body) } : {}),
    });
    return { status: res.statusCode, body: JSON.parse(res.body) as Record<string, unknown> };
  };
  const docRow = async () =>
    (
      await migrator`SELECT storage_path, version FROM documents WHERE id = ${deckId}`
    )[0] as unknown as { storage_path: string; version: number };
  const versions = async () =>
    (await migrator`SELECT n, reason, note FROM file_versions WHERE document_id = ${deckId} ORDER BY n`) as unknown as {
      n: number;
      reason: string;
      note: string | null;
    }[];
  const storedDeck = async () => {
    const at = (await docRow()).storage_path;
    return readSimpleDeck(JSON.parse((await getFile(at))!.toString("utf8")))!;
  };

  beforeAll(async () => {
    process.env.NODE_ENV =
      process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");
    dir = await mkdtemp(path.join(os.tmpdir(), "ss-place-"));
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

    await migrator`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_3513_org', 'Org') ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${owner}, 'owner@3513.test', 'Ola', 'clerk_3513_owner')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'Solo', ${owner}, ${orgId}) ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${wsId}, ${owner}, 'owner')
      ON CONFLICT DO NOTHING`;

    made = rebuildDeck(batteryWritten({ pages: 4 }), KIT).deck;
    const bytes = Buffer.from(JSON.stringify(made));
    await putFile(firstPath, bytes, MIME);
    await putFile(kitPath(wsId, deckId, made.kit!.sha)!, kitBytes(KIT).bytes, "application/json");
    await migrator`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, position, uploaded_by, storage_path, file_id, version)
      VALUES (${deckId}, ${wsId}, 'Battery deck', 'simpleslides', ${MIME}, ${bytes.length}, 0, ${owner}, ${firstPath}, '00000000-0000-0000-0000-00000035131f', 1)
      ON CONFLICT (id) DO NOTHING`;
  });

  afterAll(async () => {
    if (!migrator) return;
    await migrator`DELETE FROM documents WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspaces WHERE id = ${wsId}`;
    await migrator`DELETE FROM users WHERE id = ${owner}`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await fastify?.close();
    await runtime?.end();
    await migrator.end();
    await rm(dir, { recursive: true, force: true });
  });

  it("a part resized and moved: a version with code's line, on the stored deck and in its drawn page", async () => {
    const id = made.slides[2]!.id;
    const r = await call("PATCH", `/documents/${deckId}/simpleslides`, {
      op: "place",
      slide: id,
      part: "b1",
      place: { dx: 16, dy: 8, w: 520 },
      version: 1,
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ version: 2, slide: id, line: "Slide 3: a part resized." });
    const d = await storedDeck();
    const s = d.slides[2]!;
    expect(s.place?.parts.b1).toEqual({ dx: 16, dy: 8, w: 520 });
    expect(s.html).toMatch(/data-part="b1"[^>]*translate:16px 8px;width:520px/);
    expect(s.env).toEqual(made.slides[2]!.env);
    const vs = await versions();
    expect(vs.map((v) => [v.reason, v.note])).toEqual([
      ["save", null],
      ["edit", "Slide 3: a part resized."],
    ]);

    const moved = await call("PATCH", `/documents/${deckId}/simpleslides`, {
      op: "place",
      slide: id,
      part: "t",
      place: { dx: 0, dy: 24 },
      version: 2,
    });
    expect(moved.status).toBe(200);
    expect(moved.body).toMatchObject({ line: "Slide 3: a part moved." });

    const back = await call("PATCH", `/documents/${deckId}/simpleslides`, {
      op: "place",
      slide: id,
      part: "t",
      place: null,
      version: 3,
    });
    expect(back.status).toBe(200);
    expect(back.body).toMatchObject({
      line: "Slide 3: a part put back where the slide lays it.",
    });
    const after = (await storedDeck()).slides[2]!;
    expect(Object.keys(after.place?.parts ?? {})).toEqual(["b1"]);
  });

  it("restoring the version before the first placement draws the page as it was", async () => {
    const r = await call("POST", `/documents/${deckId}/file/versions/1/restore`, {});
    expect(r.status).toBe(200);
    const s = (await storedDeck()).slides[2]!;
    expect(s.place).toBeUndefined();
    expect(s.html).toBe(made.slides[2]!.html);
  });

  it("refusals change nothing: a bad body, the cover, a part the page has not, a stale version", async () => {
    const before = await docRow();
    const id = made.slides[2]!.id;
    const bad = await call("PATCH", `/documents/${deckId}/simpleslides`, {
      op: "place",
      slide: id,
      part: "b1",
      place: { dx: 99999, dy: 0 },
      version: before.version,
    });
    expect(bad.status).toBe(400);
    const badPart = await call("PATCH", `/documents/${deckId}/simpleslides`, {
      op: "place",
      slide: id,
      part: "x1",
      place: { dx: 1, dy: 1 },
      version: before.version,
    });
    expect(badPart.status).toBe(400);
    const cover = await call("PATCH", `/documents/${deckId}/simpleslides`, {
      op: "place",
      slide: made.slides[0]!.id,
      part: "t",
      place: { dx: 1, dy: 1 },
      version: before.version,
    });
    expect(cover.status).toBe(409);
    expect(cover.body).toMatchObject({ line: "cover" });
    const none = await call("PATCH", `/documents/${deckId}/simpleslides`, {
      op: "place",
      slide: id,
      part: "b60",
      place: { dx: 1, dy: 1 },
      version: before.version,
    });
    expect(none.status).toBe(409);
    expect(none.body).toMatchObject({ line: "place_part" });
    const stale = await call("PATCH", `/documents/${deckId}/simpleslides`, {
      op: "place",
      slide: id,
      part: "b1",
      place: { dx: 1, dy: 1 },
      version: before.version - 1,
    });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ line: "stale" });
    expect(await docRow()).toEqual(before);
  });
});
