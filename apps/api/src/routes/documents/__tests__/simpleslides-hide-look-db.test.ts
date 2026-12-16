/**
 * 3.5.12 (23 Nov graded walk) against a real Postgres and the local file store: hide a slide and switch the deck's
 * look through PATCH /documents/:id/simpleslides, each a code-only change saved as a version with code's line, like
 * every other change to a deck.
 *
 *   - hide: the slide stays in the stored deck, marked hidden; the download leaves it out; showing it again is a
 *     version too; the cover, a slide not in the deck, a bad body and a stale version are refused and change nothing;
 *   - look: GET /documents/simpleslides/looks lists the looks, named by the Bench; a switch stores the new kit beside the
 *     deck under its own name and draws every page again (the written forms unchanged); restoring the version before
 *     brings the old look and kit back; an unknown look and the look the deck is in are refused.
 *
 * The workspace has one member (its owner), so no check-out is needed. DB-backed (CI db-tests job; skips without
 * DATABASE_URL).
 */
import "dotenv/config";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { strFromU8, unzipSync } from "fflate";
import { readSimpleDeck, type SimpleDeck } from "@simplesurface/shared";
import { getFile, putFile } from "../../../lib/file-store.js";
import simpleslidesRoutes from "../simpleslides.js";
import { kitBytes, kitPath, readKit, rebuildDeck } from "../../../simpleslides/deck.js";
import { batteryWritten, KIT } from "../../../simpleslides/__tests__/fixtures/deck-v2.js";
import { lookRecord } from "../../../simpleslides/bench/looks.js";
import { saveWorkspaceLook } from "../../../simpleslides/bench/workspace-looks.js";
import type { Database } from "../../../db/index.js";

// A second look, so a switch can be made (there is one look, "classic", today; slide-maker/theme.ts), and, as the real
// list does, the deck's workspace's own looks when they are in scope (Looks S7).
vi.mock("../../../slide-maker/theme.js", async (orig) => {
  const { workspaceLookSummaries } = await import("../../../simpleslides/bench/workspace-looks.js");
  return {
    ...(await orig<typeof import("../../../slide-maker/theme.js")>()),
    slideLooks: () => ["classic", "contrast", ...workspaceLookSummaries().map((l) => l.id)],
  };
});

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("simpleslides: hide a slide and switch the look — against Postgres", () => {
  const orgId = "00000000-0000-0000-0000-000000351201";
  const owner = "00000000-0000-0000-0000-000000351202";
  const wsId = "00000000-0000-0000-0000-000000351203";
  const deckId = "00000000-0000-0000-0000-000000351204";
  const MIME = "application/vnd.simplesurface.simpleslides+json";

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;
  let fastify: FastifyInstance;
  let dir: string;
  let made: SimpleDeck;
  const firstPath = `workspaces/${wsId}/1-deck.json`;

  const call = async (method: "GET" | "POST" | "PATCH", url: string, body?: unknown) => {
    const res = await fastify.inject({
      method,
      url,
      headers: { "x-user": owner, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { payload: JSON.stringify(body) } : {}),
    });
    const text = res.body;
    return {
      status: res.statusCode,
      raw: res.rawPayload,
      body: (res.headers["content-type"]?.toString().includes("json")
        ? JSON.parse(text)
        : {}) as Record<string, unknown>,
    };
  };
  const docRow = async () =>
    (
      await migrator`SELECT storage_path, version FROM documents WHERE id = ${deckId}`
    )[0] as unknown as { storage_path: string; version: number };
  const versions = async () =>
    (await migrator`SELECT n, reason, note, storage_path FROM file_versions WHERE document_id = ${deckId} ORDER BY n`) as unknown as {
      n: number;
      reason: string;
      note: string | null;
      storage_path: string;
    }[];
  const storedDeck = async () => {
    const at = (await docRow()).storage_path;
    return readSimpleDeck(JSON.parse((await getFile(at))!.toString("utf8")))!;
  };

  beforeAll(async () => {
    process.env.NODE_ENV =
      process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");
    dir = await mkdtemp(path.join(os.tmpdir(), "ss-hide-look-"));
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

    await migrator`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_3512_org', 'Org') ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${owner}, 'owner@3512.test', 'Olu', 'clerk_3512_owner')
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
      VALUES (${deckId}, ${wsId}, 'Battery deck', 'simpleslides', ${MIME}, ${bytes.length}, 0, ${owner}, ${firstPath}, '00000000-0000-0000-0000-00000035121f', 1)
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

  it("hide: a version with code's line; the slide stays, marked; the PowerPoint leaves it out", async () => {
    const id = made.slides[2]!.id;
    const r = await call("PATCH", `/documents/${deckId}/simpleslides`, {
      op: "hide",
      slide: id,
      hidden: true,
      version: 1,
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      version: 2,
      slide: id,
      line: "Slide 3 hidden. Present, downloads and share links skip it.",
    });
    const d = await storedDeck();
    expect(d.slides).toHaveLength(made.slides.length);
    expect(d.slides[2]!.hidden).toBe(true);
    expect(d.slides.filter((s) => s.hidden)).toHaveLength(1);
    // The copy before kept once, then the change.
    const vs = await versions();
    expect(vs.map((v) => [v.reason, v.note])).toEqual([
      ["save", null],
      ["edit", "Slide 3 hidden. Present, downloads and share links skip it."],
    ]);
    expect(vs.at(-1)!.storage_path).toBe((await docRow()).storage_path);

    const pptx = await call("GET", `/documents/${deckId}/simpleslides/pptx`);
    expect(pptx.status).toBe(200);
    const files = unzipSync(new Uint8Array(pptx.raw));
    const slides = Object.keys(files).filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k));
    expect(slides).toHaveLength(made.slides.length - 1);
    expect(strFromU8(files["ppt/presentation.xml"]!)).toBeTruthy();
  });

  it("hide refusals: the cover, a slide not in the deck, a bad body, a slide already hidden, a stale version", async () => {
    const before = await docRow();
    const cover = await call("PATCH", `/documents/${deckId}/simpleslides`, {
      op: "hide",
      slide: made.slides[0]!.id,
      hidden: true,
    });
    expect(cover.status).toBe(409);
    expect(cover.body).toMatchObject({ line: "cover" });
    const gone = await call("PATCH", `/documents/${deckId}/simpleslides`, {
      op: "hide",
      slide: "s_nothere",
      hidden: true,
    });
    expect(gone.status).toBe(404);
    const bad = await call("PATCH", `/documents/${deckId}/simpleslides`, {
      op: "hide",
      slide: made.slides[1]!.id,
      hidden: "yes",
    });
    expect(bad.status).toBe(400);
    const again = await call("PATCH", `/documents/${deckId}/simpleslides`, {
      op: "hide",
      slide: made.slides[2]!.id,
      hidden: true,
    });
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ line: "stale" });
    const stale = await call("PATCH", `/documents/${deckId}/simpleslides`, {
      op: "hide",
      slide: made.slides[1]!.id,
      hidden: true,
      version: 1,
    });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ line: "stale" });
    expect(await docRow()).toEqual(before);
  });

  it("show again: a version; the deck is drawn as it was made", async () => {
    const id = made.slides[2]!.id;
    const r = await call("PATCH", `/documents/${deckId}/simpleslides`, {
      op: "hide",
      slide: id,
      hidden: false,
      version: 2,
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ version: 3, line: "Slide 3 shown again." });
    const d = await storedDeck();
    expect(d.slides.some((s) => s.hidden)).toBe(false);
    expect(d.slides.map((s) => s.html)).toEqual(made.slides.map((s) => s.html));
    expect((await versions()).at(-1)).toMatchObject({
      reason: "edit",
      note: "Slide 3 shown again.",
    });
  });

  it("the looks, named by the Bench (an id with no line is its own name)", async () => {
    const r = await call("GET", "/documents/simpleslides/looks");
    expect(r.status).toBe(200);
    // Looks engine: the reply is the LookSummary rows themselves (classic from its Bench record; a look with no
    // record named by its id, with nothing to describe it).
    expect(r.body).toMatchObject([
      { id: "classic", name: "Classic" },
      { id: "contrast", name: "contrast", when: "", tags: [], swatches: [] },
    ]);
  });

  it("look: a new kit stored under its own name, a version, the written forms unchanged; restore brings the old look back", async () => {
    const before = await storedDeck();
    const same = await call("PATCH", `/documents/${deckId}/simpleslides`, {
      op: "look",
      look: "classic",
    });
    expect(same.status).toBe(409);
    expect(same.body).toMatchObject({ line: "look_same" });
    const unknown = await call("PATCH", `/documents/${deckId}/simpleslides`, {
      op: "look",
      look: "neon",
    });
    expect(unknown.status).toBe(409);
    expect(unknown.body).toMatchObject({ line: "look_unknown" });
    const bad = await call("PATCH", `/documents/${deckId}/simpleslides`, {
      op: "look",
      look: "<b>",
    });
    expect(bad.status).toBe(400);
    expect((await docRow()).version).toBe(3);

    const r = await call("PATCH", `/documents/${deckId}/simpleslides`, {
      op: "look",
      look: "contrast",
      version: 3,
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      version: 4,
      line: "Style changed to contrast. Words and figures are unchanged.",
    });
    const d = await storedDeck();
    expect(d.theme).toBe("contrast");
    expect(d.kit!.sha).not.toBe(before.kit!.sha);
    const kit = readKit((await getFile(kitPath(wsId, deckId, d.kit!.sha)!))!, d.kit!.sha);
    expect(kit).toEqual({ ...KIT, look: "contrast" });
    // The kit before stays, for the versions that name it.
    expect(await getFile(kitPath(wsId, deckId, before.kit!.sha)!)).not.toBeNull();
    for (const [k, s] of d.slides.entries()) {
      expect(s.env).toEqual(before.slides[k]!.env);
      expect(s.refs).toEqual(before.slides[k]!.refs);
    }
    expect((await versions()).at(-1)).toMatchObject({
      reason: "edit",
      note: "Style changed to contrast. Words and figures are unchanged.",
    });

    // Restore version 3's deck: the old look and its kit, and the deck can be changed again.
    const n3 = (await versions()).find((v) => v.note === "Slide 3 shown again.")!.n;
    const back = await call("POST", `/documents/${deckId}/file/versions/${n3}/restore`, {
      version: 4,
    });
    expect(back.status).toBe(200);
    const restored = await storedDeck();
    expect(restored.kit!.sha).toBe(before.kit!.sha);
    expect(restored.theme).toBe(before.theme);
    const hideAfter = await call("PATCH", `/documents/${deckId}/simpleslides`, {
      op: "hide",
      slide: made.slides[1]!.id,
      hidden: true,
    });
    expect(hideAfter.status).toBe(200);
  });

  it("look: the workspace's own look (its template, Looks S7) is one the deck can switch to", async () => {
    const rec = lookRecord("editorial") ?? lookRecord("classic");
    expect(rec).not.toBeNull();
    const look = await saveWorkspaceLook(drizzle(migrator) as unknown as Database, {
      workspaceId: wsId,
      rec: { ...rec!, name: "Acme Brand" },
      logo: null,
      sourceDocumentId: null,
      createdBy: owner,
    });
    expect(look.id).toMatch(/^ws-/);
    const r = await call("PATCH", `/documents/${deckId}/simpleslides`, {
      op: "look",
      look: look.id,
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      line: "Style changed to Acme Brand. Words and figures are unchanged.",
    });
    const d = await storedDeck();
    expect(d.theme).toBe(look.id);
    const kit = readKit((await getFile(kitPath(wsId, deckId, d.kit!.sha)!))!, d.kit!.sha);
    // The look is frozen into the deck's kit, so it keeps drawing if the template's look is deleted later.
    expect(kit?.look).toBe(look.id);
    expect(kit?.lookRecord?.name).toBe("Acme Brand");
  });
});
