// K6 (collaboration: the Team thread). Real Postgres (skipped without DATABASE_URL; runs in CI's db-tests job as
// blitz_api_app, NOBYPASSRLS, so migration 0133's policies fire). The routes run as a real request would: clerk-auth's
// test bypass, withRLS.
import "dotenv/config";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import type { Database } from "../../../db/index.js";
import { withRLS } from "../../../db/with-rls.js";
import { EMPTY_SNAPSHOT, setSnapshot } from "../../../moe-content/store.js";
import type { TeamThreadReply, TeamUnreadReply } from "@simplesurface/shared";

const { default: clerkAuthPlugin } = await import("../../../plugins/clerk-auth.js");
const { default: workspaceTeamRoutes } = await import("../team.js");

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("Team thread (K6): routes, cursor, RLS", () => {
  const P = "00000000-0000-0000-0000-00000006c0";
  const orgId = `${P}01`;
  const clerkOrgId = "clerk_org_k6_team";
  const owner = `${P}11`;
  const viewer = `${P}12`;
  const stranger = `${P}13`;
  const ws = `${P}21`;
  const users: Array<[string, string, string]> = [
    [owner, "ana@k6team.test", "Ana Owner"],
    [viewer, "vik@k6team.test", "Vik"],
    [stranger, "sam@k6team.test", "Sam"],
  ];

  let fastify: FastifyInstance;
  let runtime: ReturnType<typeof postgres>;
  let m: ReturnType<typeof postgres>;

  const as = (userId: string) => ({ "x-test-user-id": userId, "x-test-clerk-org-id": clerkOrgId });
  const post = (userId: string, text: string) =>
    fastify.inject({
      method: "POST",
      url: `/workspaces/${ws}/team`,
      headers: as(userId),
      payload: { text },
    });
  const list = async (userId: string, after?: string) => {
    const res = await fastify.inject({
      method: "GET",
      url: `/workspaces/${ws}/team${after ? `?after=${after}` : ""}`,
      headers: as(userId),
    });
    return { status: res.statusCode, body: res.json() as TeamThreadReply };
  };
  const unread = async (userId: string) => {
    const res = await fastify.inject({
      method: "GET",
      url: `/workspaces/${ws}/team/unread`,
      headers: as(userId),
    });
    return { status: res.statusCode, body: res.json() as TeamUnreadReply };
  };
  const read = async (userId: string, through: string) => {
    const res = await fastify.inject({
      method: "POST",
      url: `/workspaces/${ws}/team/read`,
      headers: as(userId),
      payload: { through },
    });
    return { status: res.statusCode, body: res.json() as TeamUnreadReply };
  };
  const collab = (values: Array<[string, number]>) =>
    setSnapshot({
      version: 1,
      values: new Map(values),
      hashes: new Map(values.map(([k]) => [k, "x"])),
    });

  beforeAll(async () => {
    runtime = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });
    m = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    fastify = Fastify({ logger: false });
    fastify.decorate("db", drizzle(runtime) as unknown as FastifyInstance["db"]);
    fastify.decorate("adminDb", drizzle(m) as unknown as FastifyInstance["adminDb"]);
    await fastify.register(clerkAuthPlugin, {});
    await fastify.register(workspaceTeamRoutes);
    await fastify.ready();

    await m`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, ${clerkOrgId}, 'Org K6 team')
            ON CONFLICT (clerk_org_id) DO NOTHING`;
    for (const [id, email, name] of users)
      await m`INSERT INTO users (id, email, name, clerk_user_id)
              VALUES (${id}, ${email}, ${name}, ${"clerk_k6t_" + id.slice(-2)})
              ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${ws}, 'K6 team', ${owner}, ${orgId})
            ON CONFLICT (id) DO NOTHING`;
    await m`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
              (${ws}, ${owner}, 'owner'), (${ws}, ${viewer}, 'viewer')
            ON CONFLICT DO NOTHING`;
  });

  beforeEach(() => collab([["setting:collab.enabled", 1]]));

  afterAll(async () => {
    setSnapshot(EMPTY_SNAPSHOT);
    if (!m) return;
    await m`DELETE FROM workspace_messages WHERE workspace_id = ${ws}`;
    await m`DELETE FROM workspace_members WHERE workspace_id = ${ws}`;
    await m`DELETE FROM workspaces WHERE id = ${ws}`;
    await m`DELETE FROM users WHERE id IN ${m(users.map((u) => u[0]))}`;
    await m`DELETE FROM orgs WHERE id = ${orgId}`;
    await fastify.close();
    await runtime.end();
    await m.end();
  });

  it("any member posts, Can view too; the list is oldest first with each writer's name", async () => {
    const a = await post(owner, "  Rahul, can you pull charger counts by state?  ");
    expect(a.statusCode).toBe(201);
    expect(a.json()).toMatchObject({
      sent: {
        authorId: owner,
        authorName: "Ana Owner",
        text: "Rahul, can you pull charger counts by state?",
      },
    });
    const b = await post(viewer, "Is 2W charging mostly at home?");
    expect(b.statusCode).toBe(201);
    const { status, body } = await list(owner);
    expect(status).toBe(200);
    expect(body.lines.map((l) => [l.authorName, l.text])).toEqual([
      ["Ana Owner", "Rahul, can you pull charger counts by state?"],
      ["Vik", "Is 2W charging mostly at home?"],
    ]);
    expect(body.cursor).toBe(body.lines.at(-1)!.id);
    expect(body.maxChars).toBe(2000);
  });

  it("since a cursor: only the lines written after it, then nothing, with the cursor kept", async () => {
    const first = await list(viewer);
    const cursor = first.body.cursor!;
    await post(owner, "Third line");
    await post(viewer, "Fourth line");
    const next = await list(viewer, cursor);
    expect(next.body.lines.map((l) => l.text)).toEqual(["Third line", "Fourth line"]);
    const after = await list(viewer, next.body.cursor!);
    expect(after.body.lines).toEqual([]);
    expect(after.body.cursor).toBe(next.body.cursor);
  });

  it("refuses an empty line, a line over the setting, and a bad cursor, each with its line", async () => {
    expect((await post(owner, "   ")).json()).toMatchObject({ line: "team_failed" });
    collab([
      ["setting:collab.enabled", 1],
      ["setting:collab.team_line_max", 100],
    ]);
    const long = await post(owner, "x".repeat(101));
    expect(long.statusCode).toBe(400);
    expect(long.json()).toMatchObject({ line: "team_too_long", vars: { max: 100 } });
    expect((await list(owner, "not-a-cursor")).status).toBe(400);
  });

  it("a non-member reads nothing and can't post (route), and RLS returns no rows (database)", async () => {
    expect((await list(stranger)).status).toBe(404);
    expect((await post(stranger, "hello")).statusCode).toBe(404);
    const db = drizzle(runtime) as unknown as Database;
    const seen = await withRLS(db, { userId: stranger, orgId }, (tx) =>
      tx.execute(sql`SELECT id FROM workspace_messages WHERE workspace_id = ${ws}`)
    );
    expect(Array.from(seen as unknown as unknown[])).toHaveLength(0);
    // A member can't write a line as someone else, nor into a workspace they aren't in.
    await expect(
      withRLS(db, { userId: viewer, orgId }, (tx) =>
        tx.execute(
          sql`INSERT INTO workspace_messages (workspace_id, author_id, text) VALUES (${ws}, ${owner}, 'forged')`
        )
      )
    ).rejects.toThrow();
    await expect(
      withRLS(db, { userId: stranger, orgId }, (tx) =>
        tx.execute(
          sql`INSERT INTO workspace_messages (workspace_id, author_id, text) VALUES (${ws}, ${stranger}, 'in')`
        )
      )
    ).rejects.toThrow();
    // No update or delete in V1, not even the owner on their own line.
    await expect(
      withRLS(db, { userId: owner, orgId }, (tx) =>
        tx.execute(sql`UPDATE workspace_messages SET text = 'changed' WHERE workspace_id = ${ws}`)
      )
    ).rejects.toThrow();
    await expect(
      withRLS(db, { userId: owner, orgId }, (tx) =>
        tx.execute(sql`DELETE FROM workspace_messages WHERE author_id = ${owner}`)
      )
    ).rejects.toThrow();
    const kept = await m`SELECT text FROM workspace_messages WHERE workspace_id = ${ws}`;
    expect(kept.map((r) => r.text)).not.toContain("changed");
    expect(kept.length).toBeGreaterThan(0);
  });

  it("unread: others' lines since my read mark, which only moves forward; my own lines never count", async () => {
    await m`DELETE FROM workspace_messages WHERE workspace_id = ${ws}`;
    await m`UPDATE workspace_members SET team_read_at = NULL WHERE workspace_id = ${ws}`;
    expect(await unread(viewer)).toEqual({ status: 200, body: { unread: 0, lastAt: null } });
    const one = (await post(owner, "One")).json().sent.id as string;
    await post(owner, "Two");
    await post(viewer, "Mine");
    expect((await unread(viewer)).body.unread).toBe(2);
    expect((await unread(owner)).body.unread).toBe(1);
    // Can view marks its own read too (its own row, under RLS): through "One", then through the last line.
    expect((await read(viewer, one)).body.unread).toBe(1);
    const thread = await list(viewer);
    const last = await read(viewer, thread.body.cursor!);
    expect(last).toEqual({
      status: 200,
      body: { unread: 0, lastAt: thread.body.lines.at(-1)!.createdAt },
    });
    // Never back: reading an older line again leaves the mark where it was.
    expect((await read(viewer, one)).body.unread).toBe(0);
    await post(owner, "Three");
    expect((await unread(viewer)).body.unread).toBe(1);
    // The owner's mark is theirs: a member can't move it (RLS: their own row only).
    const db = drizzle(runtime) as unknown as Database;
    await withRLS(db, { userId: viewer, orgId }, (tx) =>
      tx.execute(
        sql`UPDATE workspace_members SET team_read_at = now() WHERE workspace_id = ${ws} AND user_id = ${owner}`
      )
    );
    const [ownerRow] = await m`SELECT team_read_at FROM workspace_members
                                WHERE workspace_id = ${ws} AND user_id = ${owner}`;
    expect(ownerRow!.team_read_at).toBeNull();
  });

  it("unread: capped, a bad line refused, and a non-member gets nothing", async () => {
    await m`INSERT INTO workspace_messages (workspace_id, author_id, text)
            SELECT ${ws}, ${owner}, 'line ' || g FROM generate_series(1, 105) g`;
    expect((await unread(viewer)).body.unread).toBe(100);
    expect((await read(viewer, "not-a-line")).status).toBe(400);
    expect((await unread(stranger)).status).toBe(404);
    const someLine = (await list(owner)).body.cursor!;
    expect((await read(stranger, someLine)).status).toBe(404);
  });

  it("collaboration off: the routes answer 404", async () => {
    setSnapshot(EMPTY_SNAPSHOT);
    expect((await list(owner)).status).toBe(404);
    expect((await unread(owner)).status).toBe(404);
  });
});
