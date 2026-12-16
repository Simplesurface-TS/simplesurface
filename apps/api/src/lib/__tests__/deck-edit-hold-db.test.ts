/**
 * Decks S4 against a real Postgres, as the routes run (RLS on the runtime role, the lease and version writes on the
 * privileged handle):
 *
 *   - in a workspace of one, the job still takes the file's check-out, and while it runs the file reads as Moe's, with
 *     the line the editor shows ("Moe is changing slides 2 and 7. …"); given back, no lease and no version is left;
 *   - in a workspace of two, a colleague's check-out refuses the change in the check-out's words, and the leases list
 *     carries Moe's line on a file Moe holds;
 *   - the save over the same file bumps its version and keeps two versions: the copy before, then the change.
 *
 * DB-backed (CI db-tests job; skips without DATABASE_URL).
 */
import "dotenv/config";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import type { WorkspaceLeasesReply } from "@simplesurface/shared";
import { acquireLease } from "../collab/leases.js";
import leaseRoutes from "../../routes/documents/leases.js";
import { deckEditServices, releaseStaleHoldFor } from "../../routes/moe/deck-edit-services.js";
import { failStaleFileJobs } from "../file-jobs.js";
import { moeChangingLine, moeEditOf } from "../deck-edit-hold.js";
import type { FileJobRecord } from "../file-jobs.js";
import type { AgentResult } from "../../document-agents/types.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("decks S4: Moe's check-out for a change to slides — against Postgres", () => {
  const orgId = "00000000-0000-0000-0000-0000000d5401";
  const priya = "00000000-0000-0000-0000-0000000d5402";
  const rahul = "00000000-0000-0000-0000-0000000d5403";
  const soloWs = "00000000-0000-0000-0000-0000000d5404";
  const teamWs = "00000000-0000-0000-0000-0000000d5405";
  const soloDeck = "00000000-0000-0000-0000-0000000d5406";
  const teamDeck = "00000000-0000-0000-0000-0000000d5407";
  const soloRun = "00000000-0000-0000-0000-0000000d5408";
  const teamRun = "00000000-0000-0000-0000-0000000d5409";
  const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;
  let fastify: FastifyInstance;

  beforeAll(async () => {
    process.env.NODE_ENV =
      process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");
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

    await migrator`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_d54_org', 'Org') ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${priya}, 'priya@d54.test', 'Priya', 'clerk_d54_priya'),
        (${rahul}, 'rahul@d54.test', 'Rahul', 'clerk_d54_rahul')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${soloWs}, 'Solo', ${priya}, ${orgId}), (${teamWs}, 'Team', ${priya}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${soloWs}, ${priya}, 'owner'), (${teamWs}, ${priya}, 'owner'), (${teamWs}, ${rahul}, 'editor')
      ON CONFLICT DO NOTHING`;
    await migrator`
      INSERT INTO moe_runs (id, workspace_id, user_id, title) VALUES
        (${soloRun}, ${soloWs}, ${priya}, 'solo chat'), (${teamRun}, ${teamWs}, ${priya}, 'team chat')
      ON CONFLICT (id) DO NOTHING`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM file_jobs WHERE workspace_id IN (${soloWs}, ${teamWs})`;
    await migrator`DELETE FROM item_leases WHERE workspace_id IN (${soloWs}, ${teamWs})`;
    await migrator`DELETE FROM file_versions WHERE workspace_id IN (${soloWs}, ${teamWs})`;
    await migrator`DELETE FROM documents WHERE workspace_id IN (${soloWs}, ${teamWs})`;
    await migrator`DELETE FROM moe_runs WHERE id IN (${soloRun}, ${teamRun})`;
    await migrator`DELETE FROM workspace_members WHERE workspace_id IN (${soloWs}, ${teamWs})`;
    await migrator`DELETE FROM workspaces WHERE id IN (${soloWs}, ${teamWs})`;
    await migrator`DELETE FROM users WHERE id IN (${priya}, ${rahul})`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await fastify.close();
    await migrator.end();
    await runtime.end();
  });

  beforeEach(async () => {
    await migrator`DELETE FROM file_jobs WHERE workspace_id IN (${soloWs}, ${teamWs})`;
    await migrator`DELETE FROM item_leases WHERE workspace_id IN (${soloWs}, ${teamWs})`;
    await migrator`DELETE FROM file_versions WHERE workspace_id IN (${soloWs}, ${teamWs})`;
    await migrator`DELETE FROM documents WHERE workspace_id IN (${soloWs}, ${teamWs})`;
    await migrator`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, position, uploaded_by, storage_path, file_id, version)
      VALUES
        (${soloDeck}, ${soloWs}, 'Market.pptx', 'pptx', ${PPTX}, 100, 0, ${priya}, ${`workspaces/${soloWs}/1-Market.pptx`}, '00000000-0000-0000-0000-0000000d540a', 1),
        (${teamDeck}, ${teamWs}, 'Market.pptx', 'pptx', ${PPTX}, 100, 0, ${priya}, ${`workspaces/${teamWs}/1-Market.pptx`}, '00000000-0000-0000-0000-0000000d540b', 1)`;
  });

  const svcFor = (userId: string) => deckEditServices(fastify, { userId, orgId });
  const leases = () =>
    migrator<{ item_id: string; holder_id: string }[]>`
      SELECT item_id, holder_id FROM item_leases WHERE workspace_id IN (${soloWs}, ${teamWs})`;
  const versions = (doc: string) =>
    migrator<{ n: number; storage_path: string; reason: string }[]>`
      SELECT n, storage_path, reason FROM file_versions WHERE document_id = ${doc} ORDER BY n`;
  const runningEdit = (ws: string, run: string, doc: string) =>
    migrator`
      INSERT INTO file_jobs (kind, workspace_id, user_id, thread_id, format, status, spent_usd, heartbeat_at, detail)
      VALUES ('job', ${ws}, ${priya}, ${run}, 'pptx', 'running', 0, now(),
              ${JSON.stringify({ editing: { fileId: doc, slides: [2, 7], title: false } })}::jsonb)`;

  it("a workspace of one: the job holds the check-out, the file reads as Moe's with its line, and it is given back clean", async () => {
    const hold = await svcFor(priya).checkOut(soloWs, soloDeck, priya);
    expect(hold.ok).toBe(true);
    expect(await leases()).toEqual([{ item_id: soloDeck, holder_id: priya }]);
    await runningEdit(soloWs, soloRun, soloDeck);
    const moe = await moeEditOf(fastify.adminDb, soloDeck);
    expect(moe).toEqual({ fileId: soloDeck, slides: [2, 7], title: false });
    // The editor's view-only line (copy:collab.LINES moe_changing).
    expect(moeChangingLine(moe!)).toBe(
      "Moe is changing slides 2 and 7. You can edit again once the change is in."
    );
    if (hold.ok) await hold.release();
    expect(await leases()).toEqual([]);
    // Giving it back writes no version of its own: the save keeps the versions.
    expect(await versions(soloDeck)).toEqual([]);
  });

  it("a colleague's check-out refuses the change in its words; a file Moe holds lists Moe's line", async () => {
    await acquireLease(fastify.adminDb, {
      itemId: teamDeck,
      workspaceId: teamWs,
      itemType: "file",
      userId: rahul,
      ms: 3_600_000,
    });
    const svc = svcFor(priya);
    expect(await svc.heldBy(teamWs, teamDeck, priya)).toBe(
      "Rahul is editing Market, so I've left it alone."
    );
    const refused = await svc.checkOut(teamWs, teamDeck, priya);
    expect(refused).toEqual({ ok: false, line: "Rahul is editing Market, so I've left it alone." });

    await migrator`DELETE FROM item_leases WHERE item_id = ${teamDeck}`;
    const hold = await svc.checkOut(teamWs, teamDeck, priya);
    expect(hold.ok).toBe(true);
    await runningEdit(teamWs, teamRun, teamDeck);
    const res = await fastify.inject({
      method: "GET",
      url: `/workspaces/${teamWs}/leases`,
      headers: { "x-user": rahul },
    });
    const body = res.json() as WorkspaceLeasesReply;
    expect(body.leases).toHaveLength(1);
    expect(body.leases[0]!.moe).toBe(
      "Moe is changing slides 2 and 7. You can edit again once the change is in."
    );
    if (hold.ok) await hold.release();
  });

  it("S4b: a change whose job was cut off gives back its check-out when the boot sweep fails it", async () => {
    const hold = await svcFor(priya).checkOut(soloWs, soloDeck, priya);
    expect(hold).toMatchObject({ ok: true, took: true });
    await migrator`
      INSERT INTO file_jobs (kind, workspace_id, user_id, thread_id, format, status, spent_usd, heartbeat_at, detail)
      VALUES ('job', ${soloWs}, ${priya}, ${soloRun}, 'pptx', 'running', 0, now() - interval '2 hours',
              ${JSON.stringify({ editing: { fileId: soloDeck, slides: [2], title: false, held: true } })}::jsonb)`;
    // Only rows far past stale here, so other suites' running rows are left alone.
    const failed = await failStaleFileJobs(
      fastify.adminDb,
      90 * 60_000,
      undefined,
      undefined,
      releaseStaleHoldFor(fastify)
    );
    expect(failed).toBeGreaterThanOrEqual(1);
    expect(await leases()).toEqual([]);
  });

  it("the save over the same file bumps its version and keeps the copy before, then the change", async () => {
    const job = {
      id: "00000000-0000-0000-0000-0000000d540c",
      workspaceId: soloWs,
      userId: priya,
    } as FileJobRecord;
    const made = { bytes: Buffer.from("pptx"), replaces: { documentId: soloDeck, line: "x" } };
    const path = `workspaces/${soloWs}/2-Market.pptx`;
    const r = await svcFor(priya).replaceDocument(job, soloDeck, made as AgentResult, path);
    expect(r.earlier).toBe(1);
    const [doc] = await migrator<
      { version: number; storage_path: string; replaced_version: number | null }[]
    >`
      SELECT version, storage_path, replaced_version FROM documents WHERE id = ${soloDeck}`;
    // Walk 5 Nov b: the version the change left the file at, so a save from an editor opened before it is kept aside.
    expect(doc).toEqual({ version: 2, storage_path: path, replaced_version: 2 });
    expect(await versions(soloDeck)).toEqual([
      { n: 1, storage_path: `workspaces/${soloWs}/1-Market.pptx`, reason: "save" },
      { n: 2, storage_path: path, reason: "save" },
    ]);
  });
});
