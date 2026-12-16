// The Library funnel's last step, "Edited in 7 days" (lib/library/funnel.ts), on real Postgres (skipped without
// DATABASE_URL; CI's db-tests job runs it).
//
// Walk 27 Nov: a reader copied the housing deck, used "Open as PPTX" and edited the .pptx in the office editor ("All
// changes saved"); the admin funnel stayed at 0. The edit lives on the .pptx made from the copied deck
// (documents.made_from_document_id), saved through the office editor's save callback as a file_versions row, never on
// the copied deck itself. Here: such a save counts, for the publication the copy came from; making the .pptx alone does
// not; a save after the 7 days does not; a file outside the copy's workspace does not.
import "dotenv/config";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { funnels } from "../funnel.js";

const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || process.env.DATABASE_URL;
const RUN =
  typeof process.env.DATABASE_URL === "string" &&
  process.env.DATABASE_URL.length > 0 &&
  process.env.SKIP_DB_TESTS !== "1";

const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

describe.runIf(RUN)("Library funnel: an edit to a file made from the copy counts", () => {
  const orgId = "00000000-0000-0000-0000-000000152900";
  const readerId = "00000000-0000-0000-0000-000000152910";
  const otherId = "00000000-0000-0000-0000-000000152911";
  // One publication per case, each with one reader's copy (its own workspace and deck).
  const pubs = {
    saved: "00000000-0000-0000-0000-000000152a01",
    madeOnly: "00000000-0000-0000-0000-000000152a02",
    late: "00000000-0000-0000-0000-000000152a03",
    chain: "00000000-0000-0000-0000-000000152a04",
  } as const;
  const otherWs = "00000000-0000-0000-0000-000000152c99";
  const otherDeck = "00000000-0000-0000-0000-000000152d99";
  const wsOf = (k: number) => `00000000-0000-0000-0000-000000152c0${k}`;
  const deckOf = (k: number) => `00000000-0000-0000-0000-000000152d0${k}`;
  const pptxOf = (k: number) => `00000000-0000-0000-0000-000000152e0${k}`;

  let client: ReturnType<typeof postgres>;
  let fastify: FastifyInstance;

  beforeAll(async () => {
    client = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    fastify = { adminDb: drizzle(client) } as unknown as FastifyInstance;
    const m = client;
    await m`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_org_0152_funnel', 'Org 0152')
            ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id, role) VALUES
        (${readerId}, 'reader0152@rls.test', 'Reader 0152', 'clerk_reader_0152', 'member'),
        (${otherId}, 'other0152@rls.test', 'Other 0152', 'clerk_other_0152', 'member')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    const keys = Object.values(pubs);
    for (let k = 0; k < keys.length; k++) {
      const pub = keys[k]!;
      await m`INSERT INTO publications (id, slug, title, finding) VALUES
                (${pub}, ${`funnel-0152-${k}`}, 'Housing', 'Supply first.')`;
      await m`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsOf(k)}, 'Copy', ${readerId}, ${orgId})`;
      await m`
        INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, storage_path, version)
        VALUES (${deckOf(k)}, ${wsOf(k)}, 'Housing', 'simpleslides', 'application/vnd.simplesurface.slides+json', 10,
                'x', 1)`;
      // The copy was made 8 days ago for "late", now for the rest.
      await m`
        INSERT INTO publication_events (publication_id, type, user_id, copy_workspace_id, copy_document_id, created_at)
        VALUES (${pub}, 'copy_created', ${readerId}, ${wsOf(k)}, ${deckOf(k)},
                now() - ${pub === pubs.late ? "8 days" : "0 days"}::interval)`;
      // Open as PPTX: a new .pptx in the copy's workspace that names the copied deck.
      await m`
        INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, storage_path, version,
                               made_from_document_id)
        VALUES (${pptxOf(k)}, ${wsOf(k)}, 'Housing.pptx', 'pptx', ${PPTX}, 10, 'y', 1, ${deckOf(k)})`;
    }
    // A deck of someone else's, in their own workspace.
    await m`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${otherWs}, 'Other', ${otherId}, ${orgId})`;
    await m`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, storage_path, version)
      VALUES (${otherDeck}, ${otherWs}, 'Other', 'simpleslides', 'application/vnd.simplesurface.slides+json', 10, 'z', 1)`;
  });

  afterAll(async () => {
    if (!client) return;
    const m = client;
    const ws = [...Object.values(pubs).map((_, k) => wsOf(k)), otherWs];
    await m`DELETE FROM file_versions WHERE workspace_id IN ${m(ws)}`;
    await m`DELETE FROM publications WHERE id IN ${m(Object.values(pubs))}`;
    await m`UPDATE documents SET made_from_document_id = NULL WHERE workspace_id IN ${m(ws)}`;
    await m`DELETE FROM documents WHERE workspace_id IN ${m(ws)}`;
    await m`DELETE FROM workspaces WHERE id IN ${m(ws)}`;
    await m`DELETE FROM users WHERE id IN (${readerId}, ${otherId})`;
    await m`DELETE FROM orgs WHERE id = ${orgId}`;
    await client.end();
  });

  /** A save through the office editor's callback (routes/documents/index.ts): the first upload, then the save. */
  const officeSave = async (documentId: string, workspaceId: string, at = "0 days") => {
    await client`
      INSERT INTO file_versions (document_id, workspace_id, n, storage_path, reason, created_by, created_at)
      VALUES (${documentId}, ${workspaceId}, 1, 'v1', 'save', ${readerId}, now() - ${at}::interval),
             (${documentId}, ${workspaceId}, 2, 'v2', 'save', ${readerId}, now() - ${at}::interval)`;
  };

  it("an office-editor save of the .pptx made from the copied deck is the copy's edit", async () => {
    const before = await funnels(fastify, [pubs.saved]);
    expect(before.get(pubs.saved)!.editedWithin7Days).toBe(0);
    await officeSave(pptxOf(0), wsOf(0));
    const after = await funnels(fastify, [pubs.saved]);
    expect(after.get(pubs.saved)!.copies).toBe(1);
    expect(after.get(pubs.saved)!.editedWithin7Days).toBe(1);
  });

  it("making the .pptx is not an edit; nor is a save after the 7 days", async () => {
    await officeSave(pptxOf(2), wsOf(2), "1 day");
    const out = await funnels(fastify, [pubs.madeOnly, pubs.late]);
    expect(out.get(pubs.madeOnly)!.editedWithin7Days).toBe(0);
    expect(out.get(pubs.late)!.editedWithin7Days).toBe(0);
  });

  it("a file made from that file counts too; a file outside the copy's workspace does not", async () => {
    const third = "00000000-0000-0000-0000-000000152f03";
    const stray = "00000000-0000-0000-0000-000000152f04";
    await client`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, storage_path, version,
                             made_from_document_id)
      VALUES (${third}, ${wsOf(3)}, 'Again.pptx', 'pptx', ${PPTX}, 10, 'w', 1, ${pptxOf(3)}),
             (${stray}, ${otherWs}, 'Theirs.pptx', 'pptx', ${PPTX}, 10, 'q', 1, ${deckOf(3)})`;
    await officeSave(stray, otherWs);
    expect((await funnels(fastify, [pubs.chain])).get(pubs.chain)!.editedWithin7Days).toBe(0);
    await officeSave(third, wsOf(3));
    expect((await funnels(fastify, [pubs.chain])).get(pubs.chain)!.editedWithin7Days).toBe(1);
  });
});
