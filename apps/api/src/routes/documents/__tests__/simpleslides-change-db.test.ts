/**
 * A simpleslides deck changed by asking, and renamed by hand, against a real Postgres (the runtime role under RLS for
 * reads, the privileged handle for writes) and the local file store:
 *
 *   - renamed in the sidebar (PATCH /documents/:id): the document's name, and the stored deck's cover and every page's
 *     marker, as a new version ("edit", code's line) with its kit beside it;
 *   - while Moe is changing the deck (a running change holds it), a hand change, a restore and a rename are refused with
 *     Moe's line, and the deck stays as it is;
 *   - Moe's change saved (deck-edit-services.ts replaceDocument): a new version ("moe", the card's line), the version
 *     kept before it named, the document renamed when the title changed; a deck that moved since the change read it is
 *     never written over;
 *   - 3.5.11 Name the deck: Moe's rename_file (lib/documents/rename.ts renameInWorkspace) stores the analyst's exact
 *     words, draws the cover in them, and the deck's PPTX download is named after them; a member who can only view
 *     renames nothing.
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
import { readSimpleDeck, type SimpleDeck } from "@simplesurface/shared";
import { getFile, putFile } from "../../../lib/file-store.js";
import documentRoutes from "../index.js";
import simpleslidesRoutes from "../simpleslides.js";
import { deckEditServices } from "../../moe/deck-edit-services.js";
import { renameInWorkspace } from "../../../lib/documents/rename.js";
import { acquireLease } from "../../../lib/collab/leases.js";
import { kitBytes, kitPath, readKit, rebuildDeck } from "../../../simpleslides/deck.js";
import { deckSha } from "../../../simpleslides/change.js";
import { batteryWritten, KIT } from "../../../simpleslides/__tests__/fixtures/deck-v2.js";
import { AgentError, type AgentResult } from "../../../document-agents/types.js";
import type { FileJobRecord } from "../../../lib/file-jobs.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)(
  "a simpleslides deck changed by asking, and renamed by hand — against Postgres",
  () => {
    const orgId = "00000000-0000-0000-0000-000000c4a001";
    const owner = "00000000-0000-0000-0000-000000c4a002";
    const other = "00000000-0000-0000-0000-000000c4a006";
    const wsId = "00000000-0000-0000-0000-000000c4a003";
    const deckId = "00000000-0000-0000-0000-000000c4a004";
    const thread = "00000000-0000-0000-0000-000000c4a005";
    const MIME = "application/vnd.simplesurface.simpleslides+json";

    let migrator: ReturnType<typeof postgres>;
    let runtime: ReturnType<typeof postgres>;
    let fastify: FastifyInstance;
    let dir: string;
    let made: SimpleDeck;

    const call = async (method: "GET" | "POST" | "PATCH", url: string, body?: unknown) => {
      const res = await fastify.inject({
        method,
        url,
        headers: { "x-user": owner, ...(body ? { "content-type": "application/json" } : {}) },
        ...(body ? { payload: JSON.stringify(body) } : {}),
      });
      return { status: res.statusCode, body: res.json() as Record<string, unknown> };
    };
    const row = async () =>
      (
        await migrator`SELECT title, storage_path, version FROM documents WHERE id = ${deckId}`
      )[0] as unknown as { title: string; storage_path: string; version: number };
    const stored = async () =>
      readSimpleDeck(JSON.parse((await getFile((await row()).storage_path))!.toString("utf8")))!;
    const versions = async () =>
      (await migrator`SELECT n, reason, note FROM file_versions WHERE document_id = ${deckId} ORDER BY n`) as unknown as {
        n: number;
        reason: string;
        note: string | null;
      }[];
    const moeRunning = async (on: boolean) => {
      if (on)
        await migrator`
        INSERT INTO file_jobs (kind, workspace_id, user_id, thread_id, format, status, spent_usd, heartbeat_at, detail)
        VALUES ('job', ${wsId}, ${owner}, ${thread}, 'pptx', 'running', 0, now(),
                ${JSON.stringify({ editing: { fileId: deckId, slides: [2], title: false } })}::jsonb)`;
      else await migrator`DELETE FROM file_jobs WHERE workspace_id = ${wsId}`;
    };

    beforeAll(async () => {
      process.env.NODE_ENV =
        process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");
      dir = await mkdtemp(path.join(os.tmpdir(), "ss-change-store-"));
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
      await fastify.register(documentRoutes);
      await fastify.register(simpleslidesRoutes);

      await migrator`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_c4a0_org', 'Org') ON CONFLICT (clerk_org_id) DO NOTHING`;
      await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${owner}, 'owner@c4a0.test', 'Olu', 'clerk_c4a0_owner'),
        (${other}, 'other@c4a0.test', 'Ana', 'clerk_c4a0_other')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
      await migrator`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'Solo', ${owner}, ${orgId}) ON CONFLICT (id) DO NOTHING`;
      await migrator`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${wsId}, ${owner}, 'owner'), (${wsId}, ${other}, 'editor') ON CONFLICT DO NOTHING`;
      await migrator`INSERT INTO moe_runs (id, workspace_id, user_id, title) VALUES (${thread}, ${wsId}, ${owner}, 'chat') ON CONFLICT (id) DO NOTHING`;
      made = rebuildDeck(batteryWritten({ pages: 4 }), KIT).deck;
      const bytes = Buffer.from(JSON.stringify(made));
      const first = `workspaces/${wsId}/1-deck.json`;
      await putFile(first, bytes, MIME);
      await putFile(kitPath(wsId, deckId, made.kit!.sha)!, kitBytes(KIT).bytes, "application/json");
      await migrator`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, position, uploaded_by, storage_path, file_id, version)
      VALUES (${deckId}, ${wsId}, ${made.title}, 'simpleslides', ${MIME}, ${bytes.length}, 0, ${owner}, ${first}, '00000000-0000-0000-0000-000000c4a0ff', 1)
      ON CONFLICT (id) DO NOTHING`;
    });

    afterAll(async () => {
      if (!migrator) return;
      await migrator`DELETE FROM file_jobs WHERE workspace_id = ${wsId}`;
      await migrator`DELETE FROM moe_runs WHERE id = ${thread}`;
      await migrator`DELETE FROM item_leases WHERE workspace_id = ${wsId}`;
      await migrator`DELETE FROM documents WHERE workspace_id = ${wsId}`;
      await migrator`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
      await migrator`DELETE FROM workspaces WHERE id = ${wsId}`;
      await migrator`DELETE FROM users WHERE id IN (${owner}, ${other})`;
      await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
      await fastify?.close();
      await runtime?.end();
      await migrator.end();
      await rm(dir, { recursive: true, force: true });
    });

    it("while Moe is changing the deck, a hand change, a restore and a rename are refused with Moe's line", async () => {
      const before = await row();
      await moeRunning(true);
      // Moe's job holds the check-out as the analyst who started it (deck-edit-services.ts checkOut).
      await acquireLease(fastify.adminDb, {
        itemId: deckId,
        workspaceId: wsId,
        itemType: "file",
        userId: owner,
        ms: 3_600_000,
      });
      try {
        const moved = await call("PATCH", `/documents/${deckId}/simpleslides`, {
          op: "move",
          slide: made.slides[2]!.id,
          to: 3,
        });
        expect(moved.status).toBe(409);
        expect(moved.body).toMatchObject({ error: "moe_changing", line: "moe_changing" });
        expect(String(moved.body.message)).toContain("Moe is changing slide 2");
        const restored = await call("POST", `/documents/${deckId}/file/versions/1/restore`, {});
        expect(restored.status).toBe(409);
        const renamed = await call("PATCH", `/documents/${deckId}`, { title: "Another name" });
        expect(renamed.status).toBe(409);
        expect(renamed.body).toMatchObject({ error: "moe_changing" });
      } finally {
        await moeRunning(false);
        await migrator`DELETE FROM item_leases WHERE item_id = ${deckId}`;
      }
      expect(await row()).toEqual(before);
    });

    it("a sidebar rename while another member holds the deck's check-out is refused, and the deck stays as it is", async () => {
      const before = await row();
      const versionsBefore = await versions();
      await acquireLease(fastify.adminDb, {
        itemId: deckId,
        workspaceId: wsId,
        itemType: "file",
        userId: other,
        ms: 3_600_000,
      });
      try {
        const renamed = await call("PATCH", `/documents/${deckId}`, {
          title: "Someone else's name",
        });
        expect(renamed.status).toBe(409);
        expect(renamed.body).toMatchObject({ error: "checked_out", line: "holder" });
      } finally {
        await migrator`DELETE FROM item_leases WHERE item_id = ${deckId}`;
      }
      expect(await row()).toEqual(before);
      expect(await versions()).toEqual(versionsBefore);
    });

    it("renamed in the sidebar: the cover and every page take the new title, as a new version, with its kit", async () => {
      // Typed with stray spaces: the cover and the document's name are the one cleaned title.
      const res = await call("PATCH", `/documents/${deckId}`, { title: "Batteries  in 2030 " });
      expect(res.status).toBe(200);
      expect(res.body.title).toBe("Batteries in 2030");
      const now = await row();
      expect(now.title).toBe("Batteries in 2030");
      // The reply is the row as the redraw left it.
      expect(res.body.version).toBe(now.version);
      const deck = await stored();
      expect(deck.title).toBe("Batteries in 2030");
      expect(deck.slides[0]!.html).toContain("Batteries in 2030");
      expect(deck.slides[0]!.html).not.toContain(made.title);
      // Every page's written form is as it was.
      for (const k of [1, 2, 3])
        expect(JSON.stringify(deck.slides[k]!.env)).toBe(JSON.stringify(made.slides[k]!.env));
      const kit = await getFile(kitPath(wsId, deckId, deck.kit!.sha)!);
      expect(readKit(kit!, deck.kit!.sha)!.input.title).toBe("Batteries in 2030");
      const vs = await versions();
      expect(vs.at(-1)).toMatchObject({ reason: "edit", note: "Renamed “Batteries in 2030”." });
      // The copy before was kept once.
      expect(vs).toHaveLength(2);
    });

    it("Moe's change saved: a new version with the card's line, the version before named, the document renamed", async () => {
      const svc = deckEditServices(fastify, { userId: owner, orgId });
      const now = await row();
      const current = (await getFile(now.storage_path))!;
      const deck = await stored();
      const next: SimpleDeck = { ...deck, title: "Cells in 2030" };
      const made = (basedOn: string): AgentResult => ({
        bytes: Buffer.from(JSON.stringify(next)),
        fileName: "Cells in 2030",
        mime: MIME,
        documentFormat: "simpleslides",
        units: "6 slides",
        flags: [],
        trace: [],
        summary: "",
        resultLine: "The title is now “Cells in 2030” on every slide.",
        replaces: {
          documentId: deckId,
          line: "The title is now “Cells in 2030” on every slide.",
          rename: "Cells in 2030",
          basedOn,
        },
      });
      const job = { workspaceId: wsId, userId: owner } as FileJobRecord;
      // A deck that moved since the change read it is never written over.
      await expect(
        svc.replaceDocument(job, deckId, made("0".repeat(64)), "unused")
      ).rejects.toBeInstanceOf(AgentError);
      expect(await row()).toEqual(now);
      const saved = await svc.replaceDocument(job, deckId, made(deckSha(current)), "unused");
      const vs = await versions();
      expect(saved.earlier).toBe(vs.at(-2)!.n);
      expect(vs.at(-1)).toMatchObject({
        reason: "moe",
        note: "The title is now “Cells in 2030” on every slide.",
      });
      const after = await row();
      expect(after.title).toBe("Cells in 2030");
      expect(after.version).toBe(now.version + 1);
      expect((await stored()).title).toBe("Cells in 2030");
    });

    it("3.5.11: Moe renames it in the analyst's exact words; the cover takes them and the PPTX download is named after them", async () => {
      const asked = "Q3 outlook: Europe – draft";
      const out = await renameInWorkspace(
        fastify,
        { userId: owner, orgId },
        { workspaceId: wsId, documentId: deckId, title: asked },
        fastify.log
      );
      expect(out).toEqual({ ok: true, documentId: deckId, title: asked, format: "simpleslides" });
      expect((await row()).title).toBe(asked);
      const deck = await stored();
      expect(deck.title).toBe(asked);
      expect(deck.slides[0]!.html).toContain("Q3 outlook");
      const pptx = await fastify.inject({
        method: "GET",
        url: `/documents/${deckId}/simpleslides/pptx`,
        headers: { "x-user": owner },
      });
      expect(pptx.statusCode).toBe(200);
      // The colon no file system takes is dropped; the words, capitals and dash stay.
      expect(pptx.headers["content-disposition"]).toContain(
        `filename*=UTF-8''${encodeURIComponent("Q3 outlook Europe – draft.pptx")}`
      );
      // A member who can only view renames nothing; an empty name renames nothing.
      await migrator`UPDATE workspace_members SET role = 'viewer' WHERE workspace_id = ${wsId} AND user_id = ${other}`;
      try {
        const viewing = await renameInWorkspace(
          fastify,
          { userId: other, orgId },
          { workspaceId: wsId, documentId: deckId, title: "Not mine to name" },
          fastify.log
        );
        expect(viewing).toEqual({ ok: false, why: "view_only" });
      } finally {
        await migrator`UPDATE workspace_members SET role = 'editor' WHERE workspace_id = ${wsId} AND user_id = ${other}`;
      }
      expect(
        await renameInWorkspace(
          fastify,
          { userId: owner, orgId },
          { workspaceId: wsId, documentId: deckId, title: "   " },
          fastify.log
        )
      ).toEqual({ ok: false, why: "empty" });
      expect((await row()).title).toBe(asked);
    });
  }
);
