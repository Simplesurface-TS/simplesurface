/**
 * Open as PPTX hardening (24 Nov), against a real Postgres (the runtime role under RLS) and the local file store:
 * POST /documents/:id/simpleslides/pptx-file
 *
 *   - two asks at once for the same deck: one file made, the other offered it (one row, one stored object);
 *   - two fresh asks at once: two files with distinct names and distinct stored objects; neither overwrites the other;
 *   - the row can't be recorded: the stored object is removed and the reply is the 503 "export unavailable", never a
 *     raw 500; nothing is left in the workspace.
 *
 * DB-backed (CI db-tests job; skips without DATABASE_URL).
 */
import "dotenv/config";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { unzipSync } from "fflate";

const hooks = vi.hoisted(() => ({ failName: false, stored: [] as string[] }));
vi.mock("../../../file-maker/moe-made.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../file-maker/moe-made.js")>();
  return {
    ...real,
    distinctName: (name: string, taken: readonly string[]) => {
      if (hooks.failName) throw new Error("insert failed (test)");
      return real.distinctName(name, taken);
    },
  };
});
vi.mock("../../../lib/file-store.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../lib/file-store.js")>();
  return {
    ...real,
    putFile: async (storagePath: string, bytes: Buffer, mimeType: string) => {
      hooks.stored.push(storagePath);
      return real.putFile(storagePath, bytes, mimeType);
    },
  };
});

import { getFile, putFile } from "../../../lib/file-store.js";
import simpleslidesRoutes from "../simpleslides.js";
import { kitBytes, kitPath, rebuildDeck } from "../../../simpleslides/deck.js";
import { batteryWritten, KIT } from "../../../simpleslides/__tests__/fixtures/deck-v2.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("Open as PPTX — two asks at once, and a failed record", () => {
  const orgId = "00000000-0000-0000-0000-000000661b01";
  const owner = "00000000-0000-0000-0000-000000661b02";
  const wsId = "00000000-0000-0000-0000-000000661b05";
  const deckId = "00000000-0000-0000-0000-000000661b06";
  const MIME = "application/vnd.simplesurface.simpleslides+json";

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;
  let fastify: FastifyInstance;
  let dir: string;
  let slideCount = 0;
  const deckPath = `workspaces/${wsId}/1-deck.json`;

  const open = async (body: unknown = {}) => {
    const res = await fastify.inject({
      method: "POST",
      url: `/documents/${deckId}/simpleslides/pptx-file`,
      headers: { "x-user": owner, "content-type": "application/json" },
      payload: JSON.stringify(body),
    });
    return { status: res.statusCode, body: res.json() as Record<string, unknown> };
  };
  const pptxRows = async () =>
    (await migrator`
      SELECT id, title, storage_path, size_bytes FROM documents
      WHERE workspace_id = ${wsId} AND format = 'pptx' ORDER BY created_at`) as unknown as {
      id: string;
      title: string;
      storage_path: string;
      size_bytes: number;
    }[];
  const slidesIn = (bytes: Buffer) =>
    Object.keys(unzipSync(new Uint8Array(bytes))).filter((k) =>
      /^ppt\/slides\/slide\d+\.xml$/.test(k)
    ).length;

  beforeAll(async () => {
    process.env.NODE_ENV =
      process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");
    dir = await mkdtemp(path.join(os.tmpdir(), "ss-pptx-race-"));
    process.env.LOCAL_FILE_STORE_DIR = dir;
    delete process.env.GCS_BUCKET_NAME;
    delete process.env.SLIDE_RENDER_URL;
    migrator = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    runtime = postgres(RUNTIME_URL!, { max: 6, idle_timeout: 5 });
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

    await migrator`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_6p1b_org', 'Org') ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES (${owner}, 'owner@6p1b.test', 'Olu', 'clerk_6p1b_owner')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'Team', ${owner}, ${orgId}) ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${wsId}, ${owner}, 'owner')
      ON CONFLICT DO NOTHING`;
    const made = rebuildDeck(batteryWritten({ pages: 3 }), KIT).deck;
    slideCount = made.slides.length;
    const bytes = Buffer.from(JSON.stringify(made));
    await putFile(deckPath, bytes, MIME);
    await putFile(kitPath(wsId, deckId, made.kit!.sha)!, kitBytes(KIT).bytes, "application/json");
    await migrator`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, position, uploaded_by, storage_path, file_id, version)
      VALUES (${deckId}, ${wsId}, 'Race deck', 'simpleslides', ${MIME}, ${bytes.length}, 0, ${owner}, ${deckPath}, '00000000-0000-0000-0000-000000661b1f', 1)
      ON CONFLICT (id) DO NOTHING`;
  });

  beforeEach(() => {
    hooks.failName = false;
    hooks.stored = [];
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

  it("the row can't be recorded: the stored file is removed, the reply is 503 export_unavailable, nothing is left", async () => {
    hooks.failName = true;
    const r = await open();
    expect(r.status).toBe(503);
    expect(r.body).toMatchObject({ error: "export_unavailable" });
    expect(await pptxRows()).toHaveLength(0);
    // The file was stored first (under a random id, the name kept), then removed when the row failed.
    const pptxPuts = hooks.stored.filter((p) => p.endsWith(".pptx"));
    expect(pptxPuts).toHaveLength(1);
    expect(pptxPuts[0]).toMatch(new RegExp(`^workspaces/${wsId}/[0-9a-f-]{36}-Race deck\\.pptx$`));
    expect(await getFile(pptxPuts[0]!)).toBeNull();
  });

  it("two asks at once for the same deck: one file made, the other offered it; the extra bytes are removed", async () => {
    const [a, b] = await Promise.all([open(), open()]);
    const statuses = [a.status, b.status].sort();
    expect(statuses, JSON.stringify([a.body, b.body])).toEqual([200, 201]);
    const madeReply = a.status === 201 ? a.body : b.body;
    const offered = a.status === 200 ? a.body : b.body;
    expect(madeReply).toMatchObject({ made: true, title: "Race deck.pptx" });
    expect(offered).toEqual({
      made: false,
      existing: { documentId: madeReply.documentId, title: "Race deck.pptx" },
    });
    const rows = await pptxRows();
    expect(rows).toHaveLength(1);
    // Only the stored object the row names is kept.
    for (const p of hooks.stored.filter((p) => p.endsWith(".pptx")))
      expect(!!(await getFile(p))).toBe(p === rows[0]!.storage_path);
  });

  it("two fresh asks at once: two files, distinct names and stored objects; neither overwrites the other", async () => {
    const before = await pptxRows();
    const [a, b] = await Promise.all([open({ fresh: true }), open({ fresh: true })]);
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect(b.status, JSON.stringify(b.body)).toBe(201);
    expect(new Set([a.body.title, b.body.title])).toEqual(
      new Set(["Race deck (2).pptx", "Race deck (3).pptx"])
    );
    const rows = await pptxRows();
    expect(rows).toHaveLength(before.length + 2);
    expect(new Set(rows.map((r) => r.title)).size).toBe(rows.length);
    expect(new Set(rows.map((r) => r.storage_path)).size).toBe(rows.length);
    // The one before is as it was; each new row's stored file is whole (its size, a slide per page).
    expect(rows[0]).toEqual(before[0]);
    for (const row of rows) {
      const bytes = (await getFile(row.storage_path))!;
      expect(bytes.length).toBe(row.size_bytes);
      expect(slidesIn(bytes)).toBe(slideCount);
    }
  });
});
