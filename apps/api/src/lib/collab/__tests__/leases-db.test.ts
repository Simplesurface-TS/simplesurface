/**
 * K7 — check-out against a real Postgres, as the runtime role for every read (RLS on) and the privileged handle for
 * the lease writes, exactly as the routes run:
 *
 *   - two concurrent acquires (two connections) give one holder;
 *   - the simpledoc socket is read-only for everyone but the holder in a workspace of two or more, and writable with
 *     no lease in a workspace of one;
 *   - Moe refuses a simpledoc someone else holds and changes nothing; a free one is taken for the turn and checked
 *     in after it with the ask;
 *   - the owner releases someone else's check-out, and a version exists; a member who is not the owner cannot;
 *   - a lapsed check-out writes a version and frees the lease; Can view can't check out; a workspace of one has none;
 *   - S3: every lease change that commits writes the workspace's `leases` room pointer, and a refusal writes none.
 *
 * DB-backed (CI db-tests job; skips without DATABASE_URL).
 */
import "dotenv/config";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { applyMarkdownEdit, deriveSnapshot, emptyStateUpdate } from "@simplesurface/simpledoc";
import { simpleDocs } from "../../../db/schema.js";

/** S3 — the room pointers written, as [workspace, by, key]. */
const roomPointers = vi.hoisted(() => [] as Array<[string, string, string]>);
vi.mock("../canvas-live.js", async (orig) => ({
  ...((await orig()) as object),
  publishRoomChange: (_f: unknown, workspaceId: string, by: string, key: string) =>
    roomPointers.push([workspaceId, by, key]),
}));
import { createSimpledocHocuspocus } from "../../simpledoc/hocuspocus.js";
import {
  acquireLease,
  bindTurnLeases,
  createTurnLeases,
  endLease,
  finishExpired,
  writeAccess,
} from "../leases.js";
import leaseRoutes from "../../../routes/documents/leases.js";
import {
  MAX_VERSIONS_PER_DOC,
  applySimpleDocSections,
  pruneSimpleDocVersions,
} from "../../../routes/documents/simpledoc-sections.js";
import { inProcessDocPort } from "../../../routes/moe/update-doc-port.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("K7 check-out — against Postgres", () => {
  const orgId = "00000000-0000-0000-0000-0000000c7a01";
  const priya = "00000000-0000-0000-0000-0000000c7a02"; // owner
  const rahul = "00000000-0000-0000-0000-0000000c7a03"; // Can edit
  const meera = "00000000-0000-0000-0000-0000000c7a04"; // Can view
  const wsId = "00000000-0000-0000-0000-0000000c7a05";
  const docId = "00000000-0000-0000-0000-0000000c7a06";
  const soloWs = "00000000-0000-0000-0000-0000000c7a07";
  const soloDoc = "00000000-0000-0000-0000-0000000c7a08";
  const xlsxDoc = "00000000-0000-0000-0000-0000000c7a09";
  const clerk: Record<string, string> = {
    [priya]: "clerk_c7a_priya",
    [rahul]: "clerk_c7a_rahul",
    [meera]: "clerk_c7a_meera",
  };

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;
  let fastify: FastifyInstance;
  let hocuspocus: ReturnType<typeof createSimpledocHocuspocus>;

  const seedDoc = async (id: string) => {
    const state = applyMarkdownEdit(emptyStateUpdate(), "replace", "# T\n\n## A\n\nBody.\n");
    const snap = deriveSnapshot(state);
    await migrator`DELETE FROM simple_docs WHERE document_id = ${id}`;
    await drizzle(migrator)
      .insert(simpleDocs)
      .values({
        documentId: id,
        yjsState: Buffer.from(state),
        contentJson: snap.json,
        contentText: snap.text,
        wordCount: snap.wordCount,
        version: 1,
      });
  };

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
    hocuspocus = createSimpledocHocuspocus(fastify);

    await migrator`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_c7a_org', 'Org') ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${priya}, 'priya@c7a.test', 'Priya', ${clerk[priya]!}),
        (${rahul}, 'rahul@c7a.test', 'Rahul', ${clerk[rahul]!}),
        (${meera}, 'meera@c7a.test', 'Meera', ${clerk[meera]!})
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${wsId}, 'Team', ${priya}, ${orgId}), (${soloWs}, 'Solo', ${priya}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${wsId}, ${priya}, 'owner'), (${wsId}, ${rahul}, 'editor'), (${wsId}, ${meera}, 'viewer'),
        (${soloWs}, ${priya}, 'owner')
      ON CONFLICT DO NOTHING`;
    await migrator`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, position, uploaded_by) VALUES
        (${docId}, ${wsId}, 'Doc', 'simpledoc', 'application/vnd.simplesurface.simpledoc+json', 0, 0, ${priya}),
        (${soloDoc}, ${soloWs}, 'Solo doc', 'simpledoc', 'application/vnd.simplesurface.simpledoc+json', 0, 0, ${priya})
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, position, uploaded_by, storage_path, file_id)
      VALUES (${xlsxDoc}, ${wsId}, 'Counts.xlsx', 'xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              2048, 1, ${priya}, ${`workspaces/${wsId}/file-versions/${xlsxDoc}/1-Counts.xlsx`}, '00000000-0000-0000-0000-0000000c7a0f')
      ON CONFLICT (id) DO NOTHING`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM item_leases WHERE workspace_id IN (${wsId}, ${soloWs})`;
    await migrator`DELETE FROM documents WHERE workspace_id IN (${wsId}, ${soloWs})`;
    await migrator`DELETE FROM workspace_members WHERE workspace_id IN (${wsId}, ${soloWs})`;
    await migrator`DELETE FROM workspaces WHERE id IN (${wsId}, ${soloWs})`;
    await migrator`DELETE FROM users WHERE id IN (${priya}, ${rahul}, ${meera})`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await fastify.close();
    await migrator.end();
    await runtime.end();
  });

  beforeEach(async () => {
    await migrator`DELETE FROM item_leases WHERE workspace_id IN (${wsId}, ${soloWs})`;
    await migrator`DELETE FROM simple_doc_versions WHERE document_id IN (${docId}, ${soloDoc})`;
    await migrator`DELETE FROM file_versions WHERE document_id = ${xlsxDoc}`;
    await seedDoc(docId);
    await seedDoc(soloDoc);
    roomPointers.length = 0;
  });

  const take = (userId: string, db = fastify.adminDb) =>
    acquireLease(db, {
      itemId: docId,
      workspaceId: wsId,
      itemType: "simpledoc",
      userId,
      ms: 3_600_000,
    });
  const post = (userId: string, url: string, payload: Record<string, unknown> = {}) =>
    fastify.inject({ method: "POST", url, headers: { "x-user": userId }, payload });
  const versions = () =>
    migrator<{ checkin_n: number | null; created_by: string | null; reason: string }[]>`
      SELECT checkin_n, created_by, reason FROM simple_doc_versions WHERE document_id = ${docId}
      ORDER BY created_at DESC`;
  const auth = async (userId: string, documentName = docId) => {
    const connectionConfig = { readOnly: false, isAuthenticated: false };
    await hocuspocus.configuration.onAuthenticate!({
      token: `test:${clerk[userId]}`,
      documentName,
      connectionConfig,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);
    return connectionConfig.readOnly;
  };

  it("two concurrent acquires, on two connections, give one holder", async () => {
    const a = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
    const b = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
    try {
      const dbA = drizzle(a) as unknown as FastifyInstance["adminDb"];
      const dbB = drizzle(b) as unknown as FastifyInstance["adminDb"];
      const [p, r] = await Promise.all([take(priya, dbA), take(rahul, dbB)]);
      const won = [p, r].filter(Boolean);
      expect(won).toHaveLength(1);
      const [row] = await migrator<{ holder_id: string }[]>`
        SELECT holder_id FROM item_leases WHERE item_id = ${docId}`;
      expect(row!.holder_id).toBe(won[0]!.holderId);
    } finally {
      await a.end();
      await b.end();
    }
  });

  it("the simpledoc socket is read-only for all but the holder; a workspace of one needs no lease", async () => {
    // Nobody holds it: everyone reads.
    expect(await auth(priya)).toBe(true);
    expect(await auth(rahul)).toBe(true);
    expect(await take(rahul)).not.toBeNull();
    expect(await auth(rahul)).toBe(false);
    expect(await auth(priya)).toBe(true);
    expect(await auth(meera)).toBe(true);
    // Alone in a workspace: writable, as today.
    expect(await auth(priya, soloDoc)).toBe(false);
  });

  it("Moe refuses a simpledoc someone else holds, and changes nothing", async () => {
    await take(rahul);
    const before = await migrator<{ version: number }[]>`
      SELECT version FROM simple_docs WHERE document_id = ${docId}`;
    const leases = createTurnLeases(fastify, { userId: priya, ask: "update the summary" });
    expect(await leases.take(docId)).toBe(
      "Rahul is editing the simpledoc, so I've left it alone; only they can check it in. Want it on the canvas instead, or ask them in Team?"
    );
    // The write path itself refuses too (any caller), and the port hands Moe the line.
    const ctx = { userId: priya, orgId };
    const body = {
      ops: [{ kind: "insert_end" as const, markdown: "More." }],
      reason: "Moe edit",
    };
    const direct = await applySimpleDocSections(fastify, ctx, docId, body as never);
    expect(direct).toMatchObject({ ok: false, status: 409, error: "checked_out" });
    const request = { authUser: { id: priya, activeOrgId: orgId } } as unknown as FastifyRequest;
    bindTurnLeases(request, leases);
    const viaPort = await inProcessDocPort(fastify, request).applySections(docId, body as never);
    expect(viaPort).toMatchObject({ ok: false, error: "checked_out" });
    expect((viaPort as { line?: string }).line).toMatch(/^Rahul is editing the simpledoc/);
    const after = await migrator<{ version: number }[]>`
      SELECT version FROM simple_docs WHERE document_id = ${docId}`;
    expect(after[0]!.version).toBe(before[0]!.version);
    expect(await versions()).toHaveLength(0);
  });

  it("a free simpledoc is checked out for the turn, then checked in with the ask", async () => {
    const leases = createTurnLeases(fastify, { userId: rahul, ask: "add the 2030 section" });
    expect(await leases.take(docId)).toBeNull();
    const [held] = await migrator<{ holder_id: string }[]>`
      SELECT holder_id FROM item_leases WHERE item_id = ${docId}`;
    expect(held!.holder_id).toBe(rahul);
    await leases.release();
    expect(await migrator`SELECT 1 FROM item_leases WHERE item_id = ${docId}`).toHaveLength(0);
    const [v] = await versions();
    expect(v).toMatchObject({
      checkin_n: 1,
      created_by: rahul,
      reason: "Moe: add the 2030 section",
    });
  });

  it("the owner releases someone else's check-out, and a version exists; a member cannot", async () => {
    await take(priya);
    const refused = await post(rahul, `/documents/${docId}/lease/release`);
    expect(refused.statusCode).toBe(403);
    await migrator`DELETE FROM item_leases WHERE item_id = ${docId}`;

    await take(rahul);
    const res = await post(priya, `/documents/${docId}/lease/release`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ lease: null, version: 1 });
    expect(await migrator`SELECT 1 FROM item_leases WHERE item_id = ${docId}`).toHaveLength(0);
    const [v] = await versions();
    expect(v).toMatchObject({ checkin_n: 1, created_by: rahul });
  });

  it("check out, then check in: a numbered version; the next check-in is the next number", async () => {
    const out = await post(rahul, `/documents/${docId}/lease`);
    expect(out.statusCode).toBe(200);
    expect(out.json().lease).toMatchObject({ holderId: rahul, holderName: "Rahul" });
    // Someone else can't take it while it is held: the lease that stands comes back.
    const second = await post(priya, `/documents/${docId}/lease`);
    expect(second.statusCode).toBe(409);
    expect(second.json()).toMatchObject({ line: "holder", lease: { holderId: rahul } });
    const inn = await post(rahul, `/documents/${docId}/lease/checkin`, { note: "Added 2030" });
    expect(inn.json()).toMatchObject({ lease: null, version: 1 });
    await post(priya, `/documents/${docId}/lease`);
    const again = await post(priya, `/documents/${docId}/lease/checkin`);
    expect(again.json()).toMatchObject({ version: 2 });
    expect((await versions()).map((v) => v.reason)).toEqual(["Checked in", "Added 2030"]);
  });

  it("a lapsed check-out writes a version and frees the lease", async () => {
    await take(rahul);
    await migrator`UPDATE item_leases SET expires_at = now() - interval '1 minute' WHERE item_id = ${docId}`;
    // A lapsed one is free to take even before anyone has seen it.
    const list = await fastify.inject({
      method: "GET",
      url: `/workspaces/${wsId}/leases`,
      headers: { "x-user": priya },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toMatchObject({ team: true, leases: [] });
    expect(await migrator`SELECT 1 FROM item_leases WHERE item_id = ${docId}`).toHaveLength(0);
    const [v] = await versions();
    expect(v).toMatchObject({ checkin_n: 1, created_by: rahul });
    // Seen once: finishing it again writes nothing more.
    expect(await finishExpired(fastify, { workspaceId: wsId })).toHaveLength(0);
    expect(await versions()).toHaveLength(1);
  });

  it("S3: check out, check in, release, a lapse and Moe's turn each write the leases pointer; refusals write none", async () => {
    const leasesPointer = (by: string) => [wsId, by, "leases"];
    expect((await post(rahul, `/documents/${docId}/lease`)).statusCode).toBe(200);
    expect(roomPointers).toEqual([leasesPointer(rahul)]);
    // Refused: held by someone else, Can view, a workspace of one, a member releasing another's.
    expect((await post(priya, `/documents/${docId}/lease`)).statusCode).toBe(409);
    expect((await post(meera, `/documents/${docId}/lease`)).statusCode).toBe(403);
    expect((await post(priya, `/documents/${soloDoc}/lease`)).statusCode).toBe(409);
    expect((await post(meera, `/documents/${docId}/lease/release`)).statusCode).toBe(403);
    expect((await post(priya, `/documents/${docId}/lease/checkin`)).statusCode).toBe(409);
    expect(roomPointers).toHaveLength(1);

    expect((await post(rahul, `/documents/${docId}/lease/checkin`)).statusCode).toBe(200);
    expect(roomPointers.at(-1)).toEqual(leasesPointer(rahul));
    await post(rahul, `/documents/${docId}/lease`);
    roomPointers.length = 0;
    expect((await post(priya, `/documents/${docId}/lease/release`)).statusCode).toBe(200);
    // The owner let it go: the pointer names the owner.
    expect(roomPointers).toEqual([leasesPointer(priya)]);

    roomPointers.length = 0;
    await take(rahul);
    await migrator`UPDATE item_leases SET expires_at = now() - interval '1 minute' WHERE item_id = ${docId}`;
    await fastify.inject({
      method: "GET",
      url: `/workspaces/${wsId}/leases`,
      headers: { "x-user": priya },
    });
    expect(roomPointers).toEqual([leasesPointer("server")]);
    // Nothing left to finish: the next read writes nothing (a pointer never leads to another).
    await fastify.inject({
      method: "GET",
      url: `/workspaces/${wsId}/leases`,
      headers: { "x-user": priya },
    });
    expect(roomPointers).toHaveLength(1);

    roomPointers.length = 0;
    const turn = createTurnLeases(fastify, { userId: priya, ask: "tidy the summary" });
    expect(await turn.take(docId)).toBeNull();
    await turn.release();
    expect(roomPointers).toEqual([leasesPointer(priya), leasesPointer(priya)]);
  });

  it("Can view can't check out; a workspace of one has no check-out", async () => {
    expect((await post(meera, `/documents/${docId}/lease`)).statusCode).toBe(403);
    expect((await post(priya, `/documents/${soloDoc}/lease`)).statusCode).toBe(409);
    const solo = await fastify.inject({
      method: "GET",
      url: `/workspaces/${soloWs}/leases`,
      headers: { "x-user": priya },
    });
    expect(solo.json()).toMatchObject({ team: false, leases: [] });
  });

  it("who may write: anyone in a workspace of one, with no lease; in a team only the holder", async () => {
    // A workspace of one: writable, no lease, no team (the simpledoc socket and an Office file's edit mode both read this).
    expect(
      await writeAccess(fastify, { itemId: soloDoc, workspaceId: soloWs, userId: priya })
    ).toEqual({ ok: true, team: false, holder: null });
    // Two or more, nobody holds it: nobody writes, and nobody is named.
    expect(
      await writeAccess(fastify, { itemId: xlsxDoc, workspaceId: wsId, userId: rahul })
    ).toEqual({ ok: false, team: true, holder: null });
    await acquireLease(fastify.adminDb, {
      itemId: xlsxDoc,
      workspaceId: wsId,
      itemType: "file",
      userId: rahul,
      ms: 3_600_000,
    });
    expect(
      await writeAccess(fastify, { itemId: xlsxDoc, workspaceId: wsId, userId: rahul })
    ).toEqual({ ok: true, team: true, holder: null });
    expect(
      await writeAccess(fastify, { itemId: xlsxDoc, workspaceId: wsId, userId: priya })
    ).toMatchObject({ ok: false, team: true, holder: { id: rahul, name: "Rahul" } });
  });

  it("an Office file's check-in points a version at the copy that was current", async () => {
    expect((await post(rahul, `/documents/${xlsxDoc}/lease`)).statusCode).toBe(200);
    const inn = await post(rahul, `/documents/${xlsxDoc}/lease/checkin`);
    expect(inn.json()).toMatchObject({ lease: null, version: 1 });
    const rows = await migrator<
      { n: number; reason: string; storage_path: string; created_by: string }[]
    >`
      SELECT n, reason, storage_path, created_by FROM file_versions WHERE document_id = ${xlsxDoc}`;
    expect(rows).toEqual([
      {
        n: 1,
        reason: "checkin",
        storage_path: `workspaces/${wsId}/file-versions/${xlsxDoc}/1-Counts.xlsx`,
        created_by: rahul,
      },
    ]);
  });

  it("the prune keeps the newest 50 ordinary versions and every check-in's", async () => {
    const db = drizzle(migrator);
    const [row] = await migrator<{ yjs_state: Buffer }[]>`
      SELECT yjs_state FROM simple_docs WHERE document_id = ${docId}`;
    await migrator`
      INSERT INTO simple_doc_versions (document_id, yjs_state, reason, checkin_n, created_at)
      VALUES (${docId}, ${row!.yjs_state}, 'checked in', 1, now() - interval '1 day')`;
    for (let i = 0; i < MAX_VERSIONS_PER_DOC + 3; i++)
      await migrator`
        INSERT INTO simple_doc_versions (document_id, yjs_state, reason, created_at)
        VALUES (${docId}, ${row!.yjs_state}, ${`w${i}`}, now() - make_interval(secs => ${MAX_VERSIONS_PER_DOC + 3 - i}))`;
    await pruneSimpleDocVersions(db as unknown as FastifyInstance["db"], docId);
    const left = await versions();
    expect(left).toHaveLength(MAX_VERSIONS_PER_DOC + 1);
    expect(left.filter((v) => v.checkin_n === 1)).toHaveLength(1);
    expect(left.some((v) => v.reason === "w0")).toBe(false);
  });

  /** The same app, but every transaction's INSERT (the version) throws: the rest is the real database. */
  const versionFails = (): FastifyInstance => {
    const real = fastify.adminDb;
    const adminDb = new Proxy(real, {
      get(target, key) {
        if (key === "transaction")
          return (fn: (tx: unknown) => Promise<unknown>) =>
            target.transaction((tx) =>
              fn(
                new Proxy(tx, {
                  get(t, k) {
                    if (k === "insert")
                      return () => {
                        throw new Error("version insert failed");
                      };
                    const v = Reflect.get(t, k) as unknown;
                    return typeof v === "function"
                      ? (v as (...a: unknown[]) => unknown).bind(t)
                      : v;
                  },
                })
              )
            );
        const v = Reflect.get(target, key) as unknown;
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
    return { adminDb, log: fastify.log } as unknown as FastifyInstance;
  };
  const leaseRows = () =>
    migrator<{ holder_id: string }[]>`SELECT holder_id FROM item_leases WHERE item_id = ${docId}`;

  it("release and check-in: a version that can't be written leaves the lease held, and the error reaches the caller", async () => {
    await take(rahul);
    await expect(endLease(versionFails(), { itemId: docId, end: "released" })).rejects.toThrow(
      "version insert failed"
    );
    await expect(
      endLease(versionFails(), { itemId: docId, end: "checkin", holder: rahul })
    ).rejects.toThrow("version insert failed");
    expect(await leaseRows()).toEqual([{ holder_id: rahul }]);
    expect(await versions()).toHaveLength(0);
  });

  it("a lapse whose version can't be written stays, and is finished the next time", async () => {
    await take(rahul);
    await migrator`UPDATE item_leases SET expires_at = now() - interval '1 minute' WHERE item_id = ${docId}`;
    await expect(finishExpired(versionFails(), { itemIds: [docId] })).rejects.toThrow(
      "version insert failed"
    );
    expect(await leaseRows()).toEqual([{ holder_id: rahul }]);
    expect(await versions()).toHaveLength(0);
    // Seen again (a check-out, on the working handle): finished first, with its version, and only then taken.
    expect((await post(priya, `/documents/${docId}/lease`)).statusCode).toBe(200);
    const [v] = await versions();
    expect(v).toMatchObject({ checkin_n: 1, created_by: rahul });
    expect(await leaseRows()).toEqual([{ holder_id: priya }]);
  });
});
