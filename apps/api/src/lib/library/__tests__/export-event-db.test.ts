// The Library funnel's export step (migration 0152, lib/library/export-event.ts, lib/library/funnel.ts) on real
// Postgres (skipped without DATABASE_URL; CI's db-tests job runs it).
//
// A reader who downloads their Library copy, or a file made from it (Open as PPTX's .pptx, a file made from that),
// gets one `copy_exported` row for the publication the copy came from; a document anywhere else gets none. The funnel
// counts copies exported within 7 days as their own step, and "edited or exported within 7 days" counts a copy with
// either, once. The deck's Download as PowerPoint and the file download write the row through the routes themselves.
import "dotenv/config";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { putFile } from "../../file-store.js";
import { rebuildDeck, kitBytes, kitPath } from "../../../simpleslides/deck.js";
import { batteryWritten, KIT } from "../../../simpleslides/__tests__/fixtures/deck-v2.js";
import simpleslidesRoutes from "../../../routes/documents/simpleslides.js";
import documentRoutes from "../../../routes/documents/index.js";
import { recordCopyExported } from "../export-event.js";
import { funnels } from "../funnel.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

const DECK_MIME = "application/vnd.simplesurface.simpleslides+json";
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

describe.runIf(RUN)("Library funnel: a download of a copy is its export (migration 0152)", () => {
  // Namespace '0152' so the fixtures never collide with other suites'.
  const orgId = "00000000-0000-0000-0152-00000000e001";
  const readerId = "00000000-0000-0000-0152-00000000e011";
  const otherId = "00000000-0000-0000-0152-00000000e012";
  const pubId = "00000000-0000-0000-0152-00000000e021";
  const pub2Id = "00000000-0000-0000-0152-00000000e022";
  const itemId = "00000000-0000-0000-0152-00000000e031";
  const item2Id = "00000000-0000-0000-0152-00000000e032";
  const copyWs = "00000000-0000-0000-0152-00000000e041";
  const copy2Ws = "00000000-0000-0000-0152-00000000e042";
  const plainWs = "00000000-0000-0000-0152-00000000e043";
  const deck = "00000000-0000-0000-0152-00000000e051";
  const pptx = "00000000-0000-0000-0152-00000000e052";
  const pptx2 = "00000000-0000-0000-0152-00000000e053";
  const upload = "00000000-0000-0000-0152-00000000e054";
  const deck2 = "00000000-0000-0000-0152-00000000e055";
  const plainDeck = "00000000-0000-0000-0152-00000000e056";
  const plainPptx = "00000000-0000-0000-0152-00000000e057";

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;
  let fastify: FastifyInstance;
  let dir: string;

  const exportRows = async () =>
    (await migrator`
      SELECT publication_id, item_id, edition, user_id, copy_workspace_id, copy_document_id
        FROM publication_events WHERE publication_id IN (${pubId}, ${pub2Id}) AND type = 'copy_exported'
       ORDER BY created_at`) as unknown as Record<string, unknown>[];
  const clearExports = () =>
    migrator`DELETE FROM publication_events WHERE publication_id IN (${pubId}, ${pub2Id}) AND type = 'copy_exported'`;
  /** The route hooks don't wait on the write: poll for it briefly. */
  const settle = async (want: number) => {
    for (let k = 0; k < 50 && (await exportRows()).length < want; k++)
      await new Promise((r) => setTimeout(r, 20));
  };

  beforeAll(async () => {
    process.env.NODE_ENV =
      process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");
    dir = await mkdtemp(path.join(os.tmpdir(), "library-export-"));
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
    await fastify.register(documentRoutes);

    const m = migrator;
    await m`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_org_0152_export', 'Org 0152')
            ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${readerId}, 'reader-0152x@rls.test', 'Reader', 'clerk_0152x_reader'),
        (${otherId}, 'other-0152x@rls.test', 'Other', 'clerk_0152x_other')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`INSERT INTO publications (id, slug, title, finding, edition) VALUES
              (${pubId}, 'export-0152-a', 'Housing', 'Supply first.', 2),
              (${pub2Id}, 'export-0152-b', 'Energy', 'Prices fell.', 1)`;
    await m`INSERT INTO publication_items (id, publication_id, edition, position, role, title, format, source_version)
            VALUES (${itemId}, ${pubId}, 2, 0, 'deck', 'Housing', 'simpleslides', 1),
                   (${item2Id}, ${pub2Id}, 1, 0, 'deck', 'Energy', 'simpleslides', 1)`;
    await m`INSERT INTO workspaces (id, name, owner_id, org_id, created_from_publication_item_id) VALUES
              (${copyWs}, 'Housing', ${readerId}, ${orgId}, ${itemId}),
              (${copy2Ws}, 'Energy', ${readerId}, ${orgId}, ${item2Id}),
              (${plainWs}, 'Mine', ${readerId}, ${orgId}, NULL)`;
    await m`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
              (${copyWs}, ${readerId}, 'owner'), (${copy2Ws}, ${readerId}, 'owner'), (${plainWs}, ${readerId}, 'owner')`;

    // The copied deck as stored (with its kit), so Download as PowerPoint can make the file.
    const made = rebuildDeck(batteryWritten({ pages: 3 }), KIT).deck;
    const bytes = Buffer.from(JSON.stringify(made));
    for (const [ws, id] of [
      [copyWs, deck],
      [copy2Ws, deck2],
      [plainWs, plainDeck],
    ] as const) {
      await putFile(`workspaces/${ws}/deck.json`, bytes, DECK_MIME);
      await putFile(kitPath(ws, id, made.kit!.sha)!, kitBytes(KIT).bytes, "application/json");
    }
    await putFile(`workspaces/${copyWs}/deck.pptx`, Buffer.from("pptx bytes"), PPTX);
    const doc = (
      id: string,
      ws: string,
      title: string,
      format: string,
      mime: string,
      store: string
    ) =>
      m`INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, position, uploaded_by,
                               storage_path, version)
        VALUES (${id}, ${ws}, ${title}, ${format}, ${mime}, 10, 0, ${readerId}, ${store}, 1)`;
    await doc(deck, copyWs, "Housing", "simpleslides", DECK_MIME, `workspaces/${copyWs}/deck.json`);
    await doc(
      deck2,
      copy2Ws,
      "Energy",
      "simpleslides",
      DECK_MIME,
      `workspaces/${copy2Ws}/deck.json`
    );
    await doc(
      plainDeck,
      plainWs,
      "Mine",
      "simpleslides",
      DECK_MIME,
      `workspaces/${plainWs}/deck.json`
    );
    // Open as PPTX: a .pptx made from the copied deck, and a file made from that in turn; an upload made from nothing.
    await doc(pptx, copyWs, "Housing.pptx", "pptx", PPTX, `workspaces/${copyWs}/deck.pptx`);
    await doc(pptx2, copyWs, "Housing again.pptx", "pptx", PPTX, `workspaces/${copyWs}/deck.pptx`);
    await doc(upload, copyWs, "Notes.pptx", "pptx", PPTX, `workspaces/${copyWs}/deck.pptx`);
    await doc(plainPptx, plainWs, "Mine.pptx", "pptx", PPTX, `workspaces/${copyWs}/deck.pptx`);
    await m`UPDATE documents SET made_from_document_id = ${deck} WHERE id = ${pptx}`;
    await m`UPDATE documents SET made_from_document_id = ${pptx} WHERE id = ${pptx2}`;
    await m`UPDATE documents SET made_from_document_id = ${plainDeck} WHERE id = ${plainPptx}`;
    // The copy made now (housing) and 8 days ago (energy).
    await m`
      INSERT INTO publication_events (publication_id, item_id, edition, type, user_id, copy_workspace_id,
                                      copy_document_id, created_at)
      VALUES (${pubId}, ${itemId}, 2, 'copy_created', ${readerId}, ${copyWs}, ${deck}, now()),
             (${pub2Id}, ${item2Id}, 1, 'copy_created', ${readerId}, ${copy2Ws}, ${deck2}, now() - interval '8 days')`;
  });

  afterAll(async () => {
    if (!migrator) return;
    const m = migrator;
    const ws = [copyWs, copy2Ws, plainWs];
    await m`DELETE FROM file_versions WHERE workspace_id IN ${m(ws)}`;
    await m`DELETE FROM publications WHERE id IN (${pubId}, ${pub2Id})`;
    await m`UPDATE documents SET made_from_document_id = NULL WHERE workspace_id IN ${m(ws)}`;
    await m`DELETE FROM documents WHERE workspace_id IN ${m(ws)}`;
    await m`DELETE FROM workspace_members WHERE workspace_id IN ${m(ws)}`;
    await m`DELETE FROM workspaces WHERE id IN ${m(ws)}`;
    await m`DELETE FROM users WHERE id IN (${readerId}, ${otherId})`;
    await m`DELETE FROM orgs WHERE id = ${orgId}`;
    await fastify?.close();
    await runtime?.end();
    await migrator.end();
    await rm(dir, { recursive: true, force: true });
  });

  it("the copy, a file made from it and a file made from that each write one row for the copy's publication", async () => {
    await clearExports();
    const ref = fastify as unknown as Pick<FastifyInstance, "adminDb">;
    expect(await recordCopyExported(ref, readerId, deck)).toBe(true);
    expect(await recordCopyExported(ref, readerId, pptx)).toBe(true);
    expect(await recordCopyExported(ref, readerId, pptx2)).toBe(true);
    const row = {
      publication_id: pubId,
      item_id: itemId,
      edition: 2,
      user_id: readerId,
      copy_workspace_id: copyWs,
      copy_document_id: deck,
    };
    expect(await exportRows()).toEqual([row, row, row]);
  });

  it("nothing for a file in the copy's workspace not made from the copy, nor for any document outside a copy", async () => {
    await clearExports();
    const ref = fastify as unknown as Pick<FastifyInstance, "adminDb">;
    expect(await recordCopyExported(ref, readerId, upload)).toBe(false);
    expect(await recordCopyExported(ref, readerId, plainDeck)).toBe(false);
    expect(await recordCopyExported(ref, readerId, plainPptx)).toBe(false);
    expect(await recordCopyExported(ref, readerId, "00000000-0000-0000-0152-00000000efff")).toBe(
      false
    );
    expect(await exportRows()).toEqual([]);
  });

  it("Download as PowerPoint of the copy, and the file download of its .pptx, write the row; a plain deck's doesn't", async () => {
    await clearExports();
    const get = (url: string) =>
      fastify.inject({ method: "GET", url, headers: { "x-user": readerId } });
    expect((await get(`/documents/${plainDeck}/simpleslides/pptx`)).statusCode).toBe(200);
    // An editor or viewer loading the file is not a download.
    expect((await get(`/workspaces/${copyWs}/documents/${pptx}/content`)).statusCode).toBe(200);
    await new Promise((r) => setTimeout(r, 200));
    expect(await exportRows()).toEqual([]);

    expect((await get(`/documents/${deck}/simpleslides/pptx`)).statusCode).toBe(200);
    await settle(1);
    expect(await exportRows()).toHaveLength(1);
    expect(
      (await get(`/workspaces/${copyWs}/documents/${pptx}/content?download=1`)).statusCode
    ).toBe(200);
    await settle(2);
    const rows = await exportRows();
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.copy_workspace_id === copyWs && r.publication_id === pubId)).toBe(
      true
    );
  });

  it("the funnel: exported in 7 days is its own step; edited or exported counts a copy with either, once", async () => {
    await clearExports();
    const ref = fastify as unknown as FastifyInstance;
    const line = async (id: string) => (await funnels(ref, [id])).get(id)!;
    expect(await line(pubId)).toMatchObject({
      copies: 1,
      editedWithin7Days: 0,
      exportedWithin7Days: 0,
      editedOrExportedWithin7Days: 0,
    });

    // Two downloads of the copy are one copy exported.
    const r = fastify as unknown as Pick<FastifyInstance, "adminDb">;
    await recordCopyExported(r, readerId, deck);
    await recordCopyExported(r, readerId, pptx);
    expect(await line(pubId)).toMatchObject({
      editedWithin7Days: 0,
      exportedWithin7Days: 1,
      editedOrExportedWithin7Days: 1,
    });

    // An edit of the same copy too: still one copy.
    await migrator`
      INSERT INTO file_versions (document_id, workspace_id, n, storage_path, reason, created_by)
      VALUES (${deck}, ${copyWs}, 1, 'v1', 'save', ${readerId})`;
    expect(await line(pubId)).toMatchObject({
      editedWithin7Days: 1,
      exportedWithin7Days: 1,
      editedOrExportedWithin7Days: 1,
    });

    // An edit alone counts for edited-or-exported.
    await clearExports();
    expect(await line(pubId)).toMatchObject({
      editedWithin7Days: 1,
      exportedWithin7Days: 0,
      editedOrExportedWithin7Days: 1,
    });

    // A download more than 7 days after the copy was made is not counted.
    await recordCopyExported(r, readerId, deck2);
    expect((await exportRows()).length).toBe(1);
    expect(await line(pub2Id)).toMatchObject({
      copies: 1,
      exportedWithin7Days: 0,
      editedOrExportedWithin7Days: 0,
    });
  });
});
