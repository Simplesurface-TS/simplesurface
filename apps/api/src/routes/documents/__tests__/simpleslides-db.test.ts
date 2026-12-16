/**
 * simpleslides editing, phase 0, against a real Postgres (the runtime role under RLS for reads, the privileged handle
 * for writes, as the routes run) and the local file store:
 *
 *   - a deck has check-out like an Office file: in a workspace of two or more, a change needs the check-out; the holder
 *     changes it, everyone else is refused with who holds it; Can view is refused;
 *   - move, duplicate and delete are code only by stable id; each saves a new object and a version ("edit", with code's
 *     line), and the copy before the first change gets its own version once;
 *   - a change at a version the caller did not read is refused (stale), and changes nothing;
 *   - the versions list (newest first, the current one marked); a restore copies the version's bytes to a new object
 *     and saves a version ("restore"); the owner may restore while someone else holds it;
 *   - check-in writes a version with the analyst's note;
 *   - words typed by hand (phase 1): the deck read with its version; each save a new working copy with no version row,
 *     the one it replaced deleted; stale, tags and a save with no version refused; the spell's version cut once (on
 *     leaving the editor, after 10 minutes idle, before another change), by whoever typed, with code's line; a figure
 *     typed by hand kept and listed;
 *   - a deck made before editing (v1), and one whose kit is missing, are refused with their lines and stay as they are.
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
import { readSimpleDeck, slideCss, type SimpleDeck } from "@simplesurface/shared";
import { PDFDocument } from "pdf-lib";
import { strFromU8, unzipSync } from "fflate";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { getFile, putFile } from "../../../lib/file-store.js";
import { resetSlideBoxes } from "../../../lib/slide-boxes.js";
import { noteSlideRenderHealth, resetSlideRenderHealth } from "../../../lib/slide-render.js";
import leaseRoutes from "../leases.js";
import simpleslidesRoutes from "../simpleslides.js";
import { kitBytes, kitPath, rebuildDeck } from "../../../simpleslides/deck.js";
import { batteryWritten, KIT } from "../../../simpleslides/__tests__/fixtures/deck-v2.js";
import { runsOf } from "../../../simpleslides/__tests__/fixtures/runs.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("simpleslides editing, phase 0 — against Postgres", () => {
  const orgId = "00000000-0000-0000-0000-000000550a01";
  const owner = "00000000-0000-0000-0000-000000550a02";
  const editor = "00000000-0000-0000-0000-000000550a03";
  const viewer = "00000000-0000-0000-0000-000000550a04";
  const wsId = "00000000-0000-0000-0000-000000550a05";
  const deckId = "00000000-0000-0000-0000-000000550a06";
  const oldId = "00000000-0000-0000-0000-000000550a07";
  const lostKitId = "00000000-0000-0000-0000-000000550a08";
  const MIME = "application/vnd.simplesurface.simpleslides+json";

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;
  let fastify: FastifyInstance;
  let dir: string;
  let made: SimpleDeck;
  const firstPath = `workspaces/${wsId}/1-deck.json`;

  const call = async (
    user: string,
    method: "GET" | "POST" | "PATCH",
    url: string,
    body?: unknown
  ) => {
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
      await migrator`SELECT storage_path, version FROM documents WHERE id = ${id}`
    )[0] as unknown as { storage_path: string; version: number };

  beforeAll(async () => {
    process.env.NODE_ENV =
      process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");
    dir = await mkdtemp(path.join(os.tmpdir(), "ss-g-store-"));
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

    await migrator`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_5s0a_org', 'Org') ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${owner}, 'owner@5s0a.test', 'Olu', 'clerk_5s0a_owner'),
        (${editor}, 'editor@5s0a.test', 'Ana', 'clerk_5s0a_editor'),
        (${viewer}, 'viewer@5s0a.test', 'Vik', 'clerk_5s0a_viewer')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'Team', ${owner}, ${orgId}) ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${wsId}, ${owner}, 'owner'), (${wsId}, ${editor}, 'editor'), (${wsId}, ${viewer}, 'viewer')
      ON CONFLICT DO NOTHING`;

    // A deck as the maker stores it (v2, drawn from what was written), its kit beside it; a v1 deck; a v2 deck whose
    // kit is not stored.
    made = rebuildDeck(batteryWritten({ pages: 4 }), KIT).deck;
    const bytes = Buffer.from(JSON.stringify(made));
    await putFile(firstPath, bytes, MIME);
    await putFile(kitPath(wsId, deckId, made.kit!.sha)!, kitBytes(KIT).bytes, "application/json");
    const v1 = Buffer.from(
      JSON.stringify({
        kind: "simpleslides",
        v: 1,
        css: "",
        title: "Old",
        slides: [
          { id: "p1", html: "a" },
          { id: "p2", html: "b" },
        ],
      })
    );
    await putFile(`workspaces/${wsId}/1-old.json`, v1, MIME);
    await putFile(`workspaces/${wsId}/1-lost.json`, bytes, MIME);
    await migrator`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, position, uploaded_by, storage_path, file_id, version)
      VALUES
        (${deckId}, ${wsId}, 'Battery deck', 'simpleslides', ${MIME}, ${bytes.length}, 0, ${owner}, ${firstPath}, '00000000-0000-0000-0000-000000550a1f', 1),
        (${oldId}, ${wsId}, 'Old deck', 'simpleslides', ${MIME}, ${v1.length}, 1, ${owner}, ${`workspaces/${wsId}/1-old.json`}, '00000000-0000-0000-0000-000000550a2f', 1),
        (${lostKitId}, ${wsId}, 'Lost kit', 'simpleslides', ${MIME}, ${bytes.length}, 2, ${owner}, ${`workspaces/${wsId}/1-lost.json`}, '00000000-0000-0000-0000-000000550a3f', 1)
      ON CONFLICT (id) DO NOTHING`;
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

  it("a deck has check-out: no change without it in a team; Can view is refused", async () => {
    const id = made.slides[2]!.id;
    const free = await call(editor, "PATCH", `/documents/${deckId}/simpleslides`, {
      op: "move",
      slide: id,
      to: 4,
    });
    expect(free.status).toBe(409);
    expect(free.body).toMatchObject({ error: "check_out_first", line: "check_out" });
    const seen = await call(viewer, "PATCH", `/documents/${deckId}/simpleslides`, {
      op: "move",
      slide: id,
      to: 4,
    });
    expect(seen.status).toBe(403);
    expect((await docRow(deckId)).version).toBe(1);
  });

  it("the holder moves a slide: a new object, version 2, the copy before kept once, then the change", async () => {
    expect((await call(editor, "POST", `/documents/${deckId}/lease`)).status).toBe(200);
    const id = made.slides[1]!.id;
    const r = await call(editor, "PATCH", `/documents/${deckId}/simpleslides`, {
      op: "move",
      slide: id,
      to: 4,
      version: 1,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ version: 2, n: 2, slide: id, line: "Slide 2 moved." });
    const row = await docRow(deckId);
    expect(row.version).toBe(2);
    expect(row.storage_path).not.toBe(firstPath);
    expect(row.storage_path.startsWith(`workspaces/${wsId}/file-versions/${deckId}/`)).toBe(true);
    const stored = readSimpleDeck(JSON.parse((await getFile(row.storage_path))!.toString("utf8")))!;
    expect(stored.slides[3]!.id).toBe(id);
    expect(stored.slides[3]!.html).toContain('<span class="ss-n">04</span>');
    // The first object is never written again.
    expect((await getFile(firstPath))!.toString("utf8")).toBe(JSON.stringify(made));
    const versions = await migrator`
      SELECT n, reason, note, storage_path FROM file_versions WHERE document_id = ${deckId} ORDER BY n`;
    expect(versions.map((v) => [v.n, v.reason, v.note])).toEqual([
      [1, "save", null],
      [2, "edit", "Slide 2 moved."],
    ]);
    expect(versions[0]!.storage_path).toBe(firstPath);
  });

  it("someone else is refused with who holds it; a change at a version not read is stale and changes nothing", async () => {
    const id = made.slides[1]!.id;
    const other = await call(owner, "PATCH", `/documents/${deckId}/simpleslides`, {
      op: "delete",
      slide: id,
    });
    expect(other.status).toBe(409);
    expect(other.body).toMatchObject({ error: "checked_out", line: "holder" });
    expect((other.body.lease as { holderName: string }).holderName).toBe("Ana");
    const stale = await call(editor, "PATCH", `/documents/${deckId}/simpleslides`, {
      op: "delete",
      slide: id,
      version: 1,
    });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ line: "stale" });
    expect(typeof stale.body.message).toBe("string");
    expect((await docRow(deckId)).version).toBe(2);
  });

  it("duplicate then delete, by id; the cover and a slide not in the deck are refused", async () => {
    const id = made.slides[2]!.id;
    const dup = await call(editor, "PATCH", `/documents/${deckId}/simpleslides`, {
      op: "duplicate",
      slide: id,
    });
    expect(dup.status).toBe(200);
    const copy = dup.body.slide as string;
    expect(copy).not.toBe(id);
    // The line names the slide copied, at place 2 since the move above (23 Nov walk: it named the copy's place).
    expect(dup.body.line).toBe("Slide 2 copied.");
    expect((dup.body.deck as SimpleDeck).slides).toHaveLength(made.slides.length + 1);
    const del = await call(editor, "PATCH", `/documents/${deckId}/simpleslides`, {
      op: "delete",
      slide: copy,
    });
    expect(del.status).toBe(200);
    expect((del.body.deck as SimpleDeck).slides.map((s) => s.id)).not.toContain(copy);
    const cover = await call(editor, "PATCH", `/documents/${deckId}/simpleslides`, {
      op: "delete",
      slide: made.slides[0]!.id,
    });
    expect(cover.status).toBe(409);
    expect(cover.body).toMatchObject({ line: "cover" });
    const gone = await call(editor, "PATCH", `/documents/${deckId}/simpleslides`, {
      op: "delete",
      slide: copy,
    });
    expect(gone.status).toBe(404);
    expect(gone.body).toMatchObject({ line: "not_found" });
    expect((await docRow(deckId)).version).toBe(4);
  });

  it("the versions list, newest first, the current one marked; a member who can only view reads it", async () => {
    const r = await call(viewer, "GET", `/documents/${deckId}/file/versions`);
    expect(r.status).toBe(200);
    const list = r.body as unknown as Array<{
      n: number;
      reason: string;
      current: boolean;
      by: { name: string } | null;
    }>;
    expect(list.map((v) => [v.n, v.reason])).toEqual([
      [4, "edit"],
      [3, "edit"],
      [2, "edit"],
      [1, "save"],
    ]);
    expect(list[0]!.current).toBe(true);
    expect(list.slice(1).every((v) => !v.current)).toBe(true);
    expect(list[0]!.by?.name).toBe("Ana");
  });

  it("restore: the owner, while Ana holds it, brings version 1 back as a copy of its own; a version that is not there is refused", async () => {
    const r = await call(owner, "POST", `/documents/${deckId}/file/versions/1/restore`, {});
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ version: 5, n: 5, line: "Version 1 restored." });
    const row = await docRow(deckId);
    expect(row.storage_path).not.toBe(firstPath);
    expect((await getFile(row.storage_path))!.toString("utf8")).toBe(JSON.stringify(made));
    const [v] =
      await migrator`SELECT reason, note FROM file_versions WHERE document_id = ${deckId} AND n = 5`;
    expect([v!.reason, v!.note]).toEqual(["restore", "Version 1 restored."]);
    const none = await call(owner, "POST", `/documents/${deckId}/file/versions/99/restore`, {});
    expect(none.status).toBe(404);
    expect(none.body).toMatchObject({ line: "no_version" });
  });

  it('undo (3.5.12/3.5.13): a version brought back as an undo is kept as "Undone" with its own line; the change stays', async () => {
    const r = await call(owner, "POST", `/documents/${deckId}/file/versions/1/restore`, {
      undo: true,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({
      n: 6,
      line: "Undone: the deck is back as it was in version 1. The change is kept in Versions.",
    });
    const [v] =
      await migrator`SELECT reason FROM file_versions WHERE document_id = ${deckId} AND n = 6`;
    expect(v!.reason).toBe("undo");
    // Every version before it is still there.
    const [c] =
      await migrator`SELECT count(*)::int AS n FROM file_versions WHERE document_id = ${deckId}`;
    expect(c!.n).toBe(6);
  });

  it("check-in writes a version with the analyst's note", async () => {
    const r = await call(editor, "POST", `/documents/${deckId}/lease/checkin`, {
      note: "Moved the market slide",
    });
    expect(r.status).toBe(200);
    const [v] = await migrator`
      SELECT reason, note FROM file_versions WHERE document_id = ${deckId} ORDER BY n DESC LIMIT 1`;
    expect([v!.reason, v!.note]).toEqual(["checkin", "Moved the market slide"]);
  });

  it("words typed by hand: the read, a save into the working copy (no version), the next replacing it, stale and tags refused", async () => {
    expect((await call(editor, "POST", `/documents/${deckId}/lease`)).status).toBe(200);
    const read = await call(viewer, "GET", `/documents/${deckId}/simpleslides`);
    expect(read.status).toBe(200);
    const at = read.body.version as number;
    const deck = readSimpleDeck(read.body.deck)!;
    const slide = deck.slides[1]!;
    const run = runsOf(slide.html).find((r) => r.was.length === 1 && r.was[0]!.trim())!;
    const rows = async () =>
      (
        await migrator`SELECT count(*)::int AS n FROM file_versions WHERE document_id = ${deckId}`
      )[0]!.n as number;
    const before = await rows();

    const one = await call(editor, "PATCH", `/documents/${deckId}/simpleslides`, {
      op: "words",
      slide: slide.id,
      pieces: [{ ...run, now: [`${run.was[0]!.trimEnd()} Typed once.`] }],
      version: at,
    });
    expect(one.status, JSON.stringify(one.body)).toBe(200);
    expect(one.body).toMatchObject({ version: at + 1, n: null, slide: slide.id, typed: [] });
    const p1 = (await docRow(deckId)).storage_path;
    expect(p1.endsWith("-work.json")).toBe(true);
    expect(await rows()).toBe(before);
    const saved = readSimpleDeck(JSON.parse((await getFile(p1))!.toString("utf8")))!;
    expect(saved.slides[1]!.html).toContain("Typed once.");
    expect(saved.slides[1]!.by).toBe("hand");

    // The next save in the spell writes its own object and deletes the working copy it replaced.
    const run2 = runsOf(saved.slides[1]!.html).find((r) => r.k === run.k)!;
    const two = await call(editor, "PATCH", `/documents/${deckId}/simpleslides`, {
      op: "words",
      slide: slide.id,
      pieces: [{ ...run2, now: [`${run2.was[0]!.trimEnd()} Output grew 40%.`] }],
      version: at + 1,
    });
    expect(two.status, JSON.stringify(two.body)).toBe(200);
    expect(two.body).toMatchObject({ version: at + 2, n: null, typed: ["40%"] });
    expect((two.body.deck as SimpleDeck).slides[1]!.typed).toEqual(["40%"]);
    const p2 = (await docRow(deckId)).storage_path;
    expect(p2).not.toBe(p1);
    expect(await getFile(p1)).toBeNull();
    expect(await rows()).toBe(before);

    const stale = await call(editor, "PATCH", `/documents/${deckId}/simpleslides`, {
      op: "words",
      slide: slide.id,
      pieces: [{ ...run2, now: ["Late words."] }],
      version: at,
    });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ line: "stale" });
    const tags = await call(editor, "PATCH", `/documents/${deckId}/simpleslides`, {
      op: "words",
      slide: slide.id,
      pieces: [{ ...run2, now: ["<b>bold</b>"] }],
      version: at + 2,
    });
    expect(tags.status).toBe(409);
    expect(tags.body).toMatchObject({ line: "words_tags" });
    const unsaid = await call(editor, "PATCH", `/documents/${deckId}/simpleslides`, {
      op: "words",
      slide: slide.id,
      pieces: [{ ...run2, now: ["No version said."] }],
    });
    expect(unsaid.status).toBe(400);
    expect((await docRow(deckId)).version).toBe(at + 2);
  });

  it("the spell ends: its working copy becomes one version, once; the next save starts a new working copy", async () => {
    const end = await call(editor, "POST", `/documents/${deckId}/simpleslides/spell`);
    expect(end.status).toBe(200);
    expect(typeof end.body.n).toBe("number");
    const [v] = await migrator`
      SELECT reason, note, created_by, storage_path FROM file_versions WHERE document_id = ${deckId} AND n = ${end.body.n as number}`;
    expect([v!.reason, v!.note, v!.created_by]).toEqual(["edit", "Edited by hand.", editor]);
    expect(v!.storage_path).toBe((await docRow(deckId)).storage_path);
    expect((await call(editor, "POST", `/documents/${deckId}/simpleslides/spell`)).body).toEqual({
      n: null,
    });
    // A save after the spell's version is cut never writes over the object that version points at.
    const row = await docRow(deckId);
    const deck = readSimpleDeck(JSON.parse((await getFile(row.storage_path))!.toString("utf8")))!;
    const run = runsOf(deck.slides[1]!.html).find((r) => r.was.length === 1 && r.was[0]!.trim())!;
    const next = await call(editor, "PATCH", `/documents/${deckId}/simpleslides`, {
      op: "words",
      slide: deck.slides[1]!.id,
      pieces: [{ ...run, now: [`${run.was[0]!.trimEnd()} Again.`] }],
      version: row.version,
    });
    expect(next.status, JSON.stringify(next.body)).toBe(200);
    expect(await getFile(row.storage_path)).not.toBeNull();
    expect((await docRow(deckId)).storage_path).not.toBe(row.storage_path);
  });

  it("a working copy idle past the spell, or before another change, is kept as the spell's version first", async () => {
    const row = await docRow(deckId);
    await migrator`UPDATE documents SET updated_at = now() - interval '20 minutes' WHERE id = ${deckId}`;
    const deck = readSimpleDeck(JSON.parse((await getFile(row.storage_path))!.toString("utf8")))!;
    const run = runsOf(deck.slides[1]!.html).find((r) => r.was.length === 1 && r.was[0]!.trim())!;
    const late = await call(editor, "PATCH", `/documents/${deckId}/simpleslides`, {
      op: "words",
      slide: deck.slides[1]!.id,
      pieces: [{ ...run, now: [`${run.was[0]!.trimEnd()} Later.`] }],
      version: row.version,
    });
    expect(late.status, JSON.stringify(late.body)).toBe(200);
    const [kept] = await migrator`
      SELECT reason, note FROM file_versions WHERE document_id = ${deckId} AND storage_path = ${row.storage_path}`;
    expect([kept!.reason, kept!.note]).toEqual(["edit", "Edited by hand."]);
    // A move now keeps the working copy as the spell's version, then saves the move.
    const work = (await docRow(deckId)).storage_path;
    const moved = await call(editor, "PATCH", `/documents/${deckId}/simpleslides`, {
      op: "move",
      slide: deck.slides[2]!.id,
      to: 2,
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    const vs = await migrator`
      SELECT reason, note, storage_path FROM file_versions WHERE document_id = ${deckId} ORDER BY n DESC LIMIT 2`;
    expect(vs.map((v) => [v.reason, v.note])).toEqual([
      ["edit", "Slide 3 moved."],
      ["edit", "Edited by hand."],
    ]);
    expect(vs[1]!.storage_path).toBe(work);
    expect((await call(editor, "POST", `/documents/${deckId}/lease/checkin`, {})).status).toBe(200);
  });

  it("a slide's boxes: measured from the stored page, kept per content; null without a renderer; any member reads them", async () => {
    const slide = made.slides[1]!.id;
    const url = `/documents/${deckId}/simpleslides/boxes?slide=${slide}`;
    // No renderer: boxes null, and the editor types in its list.
    delete process.env.SLIDE_RENDER_URL;
    expect((await call(viewer, "GET", url)).body).toEqual({ slide, boxes: null });
    // A renderer that measures: what it was sent is the stored page, never the caller's.
    const sent: string[] = [];
    const boxes = { runs: [], figs: [], charts: [{ box: { x: 1, y: 2, w: 3, h: 4 } }] };
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        sent.push(`${req.url} ${body}`);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ slides: [{ n: 1, boxes }] }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const renderer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.SLIDE_RENDER_URL = renderer;
    noteSlideRenderHealth(renderer, true);
    resetSlideBoxes();
    try {
      const first = await call(viewer, "GET", url);
      expect(first.status).toBe(200);
      expect(first.body).toEqual({ slide, boxes });
      const stored = readSimpleDeck(
        JSON.parse((await getFile((await docRow(deckId)).storage_path))!.toString())
      )!;
      const page = stored.slides.find((s) => s.id === slide)!;
      expect(sent).toHaveLength(1);
      // The page's own faces only, as its frame embeds them (shared slideCss), never every face of the look.
      expect(JSON.parse(sent[0]!.slice(sent[0]!.indexOf(" ") + 1))).toEqual({
        css: slideCss(stored.css, page.faces),
        slides: [{ html: page.html }],
      });
      expect(sent[0]!.startsWith("/measure ")).toBe(true);
      // Kept: the same page again asks the renderer nothing.
      expect((await call(owner, "GET", url)).body).toEqual({ slide, boxes });
      expect(sent).toHaveLength(1);
      expect(
        (await call(owner, "GET", `/documents/${deckId}/simpleslides/boxes?slide=nope`)).status
      ).toBe(404);
      expect((await call(owner, "GET", `/documents/${deckId}/simpleslides/boxes`)).status).toBe(
        400
      );
    } finally {
      delete process.env.SLIDE_RENDER_URL;
      resetSlideRenderHealth();
      resetSlideBoxes();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("click a figure (3.5.14): every figure on the deck's pages, with the passage its kit read it from; any member", async () => {
    const url = `/documents/${deckId}/simpleslides/figures`;
    const res = await call(viewer, "GET", url);
    expect(res.status).toBe(200);
    const figures = res.body.figures as Record<
      string,
      { value: string; passage: string; sources: { name: string }[] }
    >;
    const stored = readSimpleDeck(
      JSON.parse((await getFile((await docRow(deckId)).storage_path))!.toString())
    )!;
    const refs = new Set(
      stored.slides.flatMap((s) => [...s.html.matchAll(/data-fig="([^"]+)"/g)].map((m) => m[1]!))
    );
    expect(refs.size).toBeGreaterThan(0);
    expect(new Set(Object.keys(figures))).toEqual(refs);
    // Each from its kit: a passage and a named source.
    for (const [ref, card] of Object.entries(figures)) {
      expect(card.value, ref).not.toBe("");
      expect(card.passage, ref).not.toBe("");
      expect(card.sources.length, ref).toBeGreaterThan(0);
    }
    // A deck whose kit is gone still lists its figures, with no passage; a deck before editing too; never another doc.
    const lost = (await call(owner, "GET", `/documents/${lostKitId}/simpleslides/figures`)).body
      .figures as Record<string, { passage: string }>;
    expect(Object.keys(lost).length).toBe(refs.size);
    for (const c of Object.values(lost)) expect(c.passage).toBe("");
    expect((await call(owner, "GET", `/documents/${oldId}/simpleslides/figures`)).body).toEqual({
      figures: {},
    });
    expect(
      (
        await call(
          owner,
          "GET",
          `/documents/00000000-0000-0000-0000-000000550aff/simpleslides/figures`
        )
      ).status
    ).toBe(404);
  });

  it("Download as PDF: the stored deck printed a page per slide, an attachment; 503 in our words when it can't be made; any member", async () => {
    const url = `/documents/${deckId}/simpleslides/pdf`;
    const get = (user: string, at = url) =>
      fastify.inject({ method: "GET", url: at, headers: { "x-user": user } });
    // No renderer: a refusal with the line the web shows, never a file.
    delete process.env.SLIDE_RENDER_URL;
    const none = await get(viewer);
    expect(none.statusCode).toBe(503);
    expect(none.json()).toEqual({
      error: "export_unavailable",
      message: "The PDF couldn't be made just now. Try again in a minute.",
    });
    // A renderer that prints: each page it is sent becomes one 960x540 pt page.
    const sent: string[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        sent.push(`${req.url} ${body}`);
        const { slides } = JSON.parse(body) as { slides: unknown[] };
        void Promise.all(
          slides.map(async (_, i) => {
            const d = await PDFDocument.create();
            d.addPage([960, 540]);
            return { n: i + 1, pdf: Buffer.from(await d.save()).toString("base64") };
          })
        ).then((pages) => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ slides: pages }));
        });
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    process.env.SLIDE_RENDER_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const res = await get(viewer);
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toBe("application/pdf");
      expect(res.headers["content-disposition"]).toBe(
        `attachment; filename="Battery deck.pdf"; filename*=UTF-8''Battery%20deck.pdf`
      );
      expect(res.headers["cache-control"]).toBe("private, no-store");
      const stored = readSimpleDeck(
        JSON.parse((await getFile((await docRow(deckId)).storage_path))!.toString())
      )!;
      const pdf = await PDFDocument.load(res.rawPayload);
      expect(pdf.getPageCount()).toBe(stored.slides.length);
      expect(pdf.getTitle()).toBe(stored.title);
      // What the renderer was sent is the stored deck: its css and every page, nothing of the caller's.
      expect(sent).toHaveLength(1);
      expect(sent[0]!.startsWith("/pdf ")).toBe(true);
      expect(JSON.parse(sent[0]!.slice(sent[0]!.indexOf(" ") + 1))).toEqual({
        css: stored.css,
        slides: stored.slides.map((sl) => ({ html: sl.html })),
      });
      // A deck made before editing downloads too: reading is all a download needs.
      expect((await get(owner, `/documents/${oldId}/simpleslides/pdf`)).statusCode).toBe(200);
      // Not a document, or not one of the caller's: not found.
      expect((await get(owner, "/documents/nope/simpleslides/pdf")).statusCode).toBe(404);
      expect((await get("00000000-0000-0000-0000-0000005509ff")).statusCode).toBe(404);
    } finally {
      delete process.env.SLIDE_RENDER_URL;
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("Download as PowerPoint: made from the stored deck with no renderer at all (charts as their words); any member", async () => {
    delete process.env.SLIDE_RENDER_URL;
    const res = await fastify.inject({
      method: "GET",
      url: `/documents/${deckId}/simpleslides/pptx`,
      headers: { "x-user": viewer },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe(
      "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    );
    expect(res.headers["content-disposition"]).toBe(
      `attachment; filename="Battery deck.pptx"; filename*=UTF-8''Battery%20deck.pptx`
    );
    const files = unzipSync(new Uint8Array(res.rawPayload));
    const stored = readSimpleDeck(
      JSON.parse((await getFile((await docRow(deckId)).storage_path))!.toString())
    )!;
    const slides = Object.keys(files).filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k));
    expect(slides).toHaveLength(stored.slides.length);
    // The cover's title is words on the first slide.
    expect(strFromU8(files["ppt/slides/slide1.xml"]!)).toContain(stored.title);
    expect(
      (
        await fastify.inject({
          method: "GET",
          url: "/documents/nope/simpleslides/pptx",
          headers: { "x-user": owner },
        })
      ).statusCode
    ).toBe(404);
  });

  it("Earlier version: ?version=n exports the version kept as n through the same exporter, never its stored JSON", async () => {
    delete process.env.SLIDE_RENDER_URL;
    const get = (url: string, user = viewer) =>
      fastify.inject({ method: "GET", url, headers: { "x-user": user } });
    // Version 1 is the deck as first made (four pages), kept before the first change.
    const [v1] = await migrator`
      SELECT storage_path FROM file_versions WHERE document_id = ${deckId} AND n = 1`;
    const first = readSimpleDeck(JSON.parse((await getFile(v1!.storage_path))!.toString()))!;
    const res = await get(`/documents/${deckId}/simpleslides/pptx?version=1`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe(
      "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    );
    // A real PowerPoint (a zip), not the deck's JSON.
    expect(res.rawPayload.subarray(0, 2).toString("latin1")).toBe("PK");
    expect(res.rawPayload.toString("utf8")).not.toContain('"kind":"simpleslides"');
    const files = unzipSync(new Uint8Array(res.rawPayload));
    const slides = Object.keys(files).filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k));
    expect(slides).toHaveLength(first.slides.length);
    // A version the deck does not keep, or an n that is no number: refused, never the file as it is now.
    const none = await get(`/documents/${deckId}/simpleslides/pptx?version=99`);
    expect(none.statusCode).toBe(404);
    expect(none.json()).toMatchObject({ line: "no_version" });
    expect((await get(`/documents/${deckId}/simpleslides/pptx?version=x`)).statusCode).toBe(400);
    expect((await get(`/documents/${deckId}/simpleslides/pdf?version=99`)).statusCode).toBe(404);
    // Someone outside the workspace reads no version of it.
    expect(
      (
        await get(
          `/documents/${deckId}/simpleslides/pptx?version=1`,
          "00000000-0000-0000-0000-0000005509ff"
        )
      ).statusCode
    ).toBe(404);
  });

  it("the editor's words are the Bench's (copy:slides.CHANGE_LINES)", async () => {
    const r = await call(viewer, "GET", "/documents/simpleslides/lines");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ edit: "Edit", before_editing: expect.any(String) });
  });

  it("a deck made before editing, and one whose kit is missing, are refused with their lines and stay as they are", async () => {
    expect((await call(editor, "POST", `/documents/${oldId}/lease`)).status).toBe(200);
    const old = await call(editor, "PATCH", `/documents/${oldId}/simpleslides`, {
      op: "move",
      slide: "p2",
      to: 2,
    });
    expect(old.status).toBe(409);
    expect(old.body).toMatchObject({ error: "before_editing", line: "before_editing" });
    expect(old.body.message).toBe("This deck was made before editing; make a new one to edit it.");
    expect((await docRow(oldId)).version).toBe(1);

    expect((await call(editor, "POST", `/documents/${lostKitId}/lease`)).status).toBe(200);
    const lost = await call(editor, "PATCH", `/documents/${lostKitId}/simpleslides`, {
      op: "move",
      slide: made.slides[1]!.id,
      to: 3,
    });
    expect(lost.status).toBe(409);
    expect(lost.body).toMatchObject({ line: "no_kit" });
    expect((await docRow(lostKitId)).version).toBe(1);
  });

  it("add a slide by hand: a blank slide after the one named, saved as a version through the same path, typed on", async () => {
    expect((await call(editor, "POST", `/documents/${deckId}/lease`)).status).toBe(200);
    const read = await call(editor, "GET", `/documents/${deckId}/simpleslides`);
    const at = read.body.version as number;
    const before = readSimpleDeck(read.body.deck)!;
    const after = before.slides[1]!.id;
    const add = await call(editor, "PATCH", `/documents/${deckId}/simpleslides`, {
      op: "add",
      slide: after,
      version: at,
    });
    expect(add.status, JSON.stringify(add.body)).toBe(200);
    const id = add.body.slide as string;
    const deck = add.body.deck as SimpleDeck;
    expect(deck.slides).toHaveLength(before.slides.length + 1);
    expect(deck.slides[2]!.id).toBe(id);
    expect(add.body).toMatchObject({ version: at + 1, line: "Slide 3 added." });
    expect(typeof add.body.n).toBe("number");
    const [v] = await migrator`
      SELECT reason, note FROM file_versions WHERE document_id = ${deckId} ORDER BY n DESC LIMIT 1`;
    expect([v!.reason, v!.note]).toEqual(["edit", "Slide 3 added."]);
    const total = String(deck.slides.length).padStart(2, "0");
    expect(deck.slides[2]!.html).toContain(`<div class="ss-page">03 / ${total}</div>`);
    // The analyst types over its words, as on any slide.
    const typed = await call(editor, "PATCH", `/documents/${deckId}/simpleslides`, {
      op: "words",
      slide: id,
      pieces: [{ k: 0, was: ["New slide"], now: ["Our own slide"] }],
      version: at + 1,
    });
    expect(typed.status, JSON.stringify(typed.body)).toBe(200);
    expect((typed.body.deck as SimpleDeck).slides[2]!.html).toContain("Our own slide");
    // A slide not in the deck is refused.
    const nowhere = await call(editor, "PATCH", `/documents/${deckId}/simpleslides`, {
      op: "add",
      slide: "s_nothere",
    });
    expect(nowhere.status).toBe(404);
    expect((await call(editor, "POST", `/documents/${deckId}/lease/checkin`, {})).status).toBe(200);
  });
});
