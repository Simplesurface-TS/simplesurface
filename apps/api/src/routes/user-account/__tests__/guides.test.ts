/**
 * First-step guides (Comms): GET /user/guides and POST /user/guides/:id/dismiss.
 *
 * The first block needs no database: an unknown guide is refused before anything is written, and "Got it" writes one
 * row for the caller. The second runs on the real tables (CI's db-tests job): a dismissal holds and is the caller's
 * own, and a guide is hidden once the person has done the thing, even with nothing dismissed.
 */
import "dotenv/config";
import { afterAll, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import type { Database } from "../../../db/index.js";
import userGuidesRoutes from "../guides.js";

async function build(userId: string, db: Database): Promise<FastifyInstance> {
  const fastify = Fastify({ logger: false });
  fastify.decorate("db", db);
  fastify.decorate("authenticate", async (request) => {
    request.authUser = {
      id: userId,
      clerkUserId: `clerk_${userId}`,
      email: "x@test.local",
      displayName: null,
      activeOrgId: null,
      activeClerkOrgId: null,
    };
  });
  await fastify.register(userGuidesRoutes);
  return fastify;
}

describe("POST /user/guides/:id/dismiss (no database)", () => {
  /** A stand-in database: withRLS's transaction, recording what is inserted. */
  function fakeDb() {
    const inserted: unknown[] = [];
    const tx = {
      execute: async () => [],
      insert: () => ({
        values: (v: unknown) => {
          inserted.push(v);
          return { onConflictDoNothing: async () => undefined };
        },
      }),
    };
    const db = { transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) };
    return { db: db as unknown as Database, inserted };
  }

  it("refuses a guide that doesn't exist, writing nothing", async () => {
    const { db, inserted } = fakeDb();
    const f = await build(randomUUID(), db);
    const r = await f.inject({ method: "POST", url: "/user/guides/tour/dismiss" });
    expect(r.statusCode).toBe(400);
    expect(inserted).toEqual([]);
    await f.close();
  });

  it('"Got it" writes one row for the caller and that guide', async () => {
    const { db, inserted } = fakeDb();
    const me = randomUUID();
    const f = await build(me, db);
    const r = await f.inject({ method: "POST", url: "/user/guides/invite/dismiss" });
    expect(r.statusCode).toBe(204);
    expect(inserted).toEqual([{ userId: me, guide: "invite" }]);
    await f.close();
  });
});

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("GET /user/guides (database)", () => {
  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const runtime = postgres(RUNTIME_URL!, { max: 2, idle_timeout: 5 });
  const db = drizzle(runtime) as unknown as Database;
  const tag = randomUUID().slice(0, 8);
  const users: string[] = [];
  const workspaces: string[] = [];
  const orgs: string[] = [];

  async function makeUser() {
    const id = randomUUID();
    users.push(id);
    await migrator`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${id}, ${`guides_${users.length}_${tag}@test.local`}, 'Guides Test', ${`clerk_guides_${users.length}_${tag}`})`;
    return id;
  }

  async function makeWorkspace(owner: string) {
    const id = randomUUID();
    const org = randomUUID();
    workspaces.push(id);
    orgs.push(org);
    await migrator`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${org}, ${`clerk_org_${org}`}, 'Guides Org')`;
    await migrator`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${id}, 'Guides WS', ${owner}, ${org})`;
    await migrator`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${id}, ${owner}, 'owner')`;
    return id;
  }

  async function hidden(userId: string): Promise<string[]> {
    const f = await build(userId, db);
    const r = await f.inject({ method: "GET", url: "/user/guides" });
    await f.close();
    expect(r.statusCode).toBe(200);
    return (r.json() as { hidden: string[] }).hidden;
  }

  afterAll(async () => {
    if (workspaces.length) {
      await migrator`DELETE FROM moe_runs WHERE workspace_id IN ${migrator(workspaces)}`;
      await migrator`DELETE FROM workspace_invites WHERE workspace_id IN ${migrator(workspaces)}`;
      await migrator`DELETE FROM workspace_members WHERE workspace_id IN ${migrator(workspaces)}`;
      await migrator`DELETE FROM workspaces WHERE id IN ${migrator(workspaces)}`;
      await migrator`DELETE FROM orgs WHERE id IN ${migrator(orgs)}`;
    }
    if (users.length) {
      await migrator`DELETE FROM user_guides WHERE user_id IN ${migrator(users)}`;
      await migrator`DELETE FROM users WHERE id IN ${migrator(users)}`;
    }
    await migrator.end();
    await runtime.end();
  });

  it("a new person sees every guide; Got it hides one for them only, and saying it twice is fine", async () => {
    const me = await makeUser();
    const other = await makeUser();
    expect(await hidden(me)).toEqual([]);
    const f = await build(me, db);
    for (let i = 0; i < 2; i++) {
      const r = await f.inject({ method: "POST", url: "/user/guides/simpledoc/dismiss" });
      expect(r.statusCode).toBe(204);
    }
    await f.close();
    expect(await hidden(me)).toEqual(["simpledoc"]);
    expect(await hidden(other)).toEqual([]);
  });

  it("hides first-question once the person has asked Moe, and simpledoc once an answer went into one", async () => {
    const me = await makeUser();
    const ws = await makeWorkspace(me);
    const run = randomUUID();
    await migrator`INSERT INTO moe_runs (id, workspace_id, user_id, title) VALUES (${run}, ${ws}, ${me}, 'Run')`;
    await migrator`INSERT INTO moe_messages (run_id, role, segments, sequence_num)
      VALUES (${run}, 'user', '[{"type":"text","text":"a question"}]'::jsonb, 1)`;
    expect(await hidden(me)).toEqual(["first-question"]);
    // Built in SQL: a JSON string bound to a ::jsonb parameter is stored as one JSON string, not the array.
    await migrator`INSERT INTO moe_messages (run_id, role, segments, tool_calls, sequence_num)
      VALUES (${run}, 'assistant', '[]'::jsonb,
              jsonb_build_array(jsonb_build_object('tool_use_id', ${`fil-${run}-0000abcd`}::text,
                                                   'name', 'moe_file', 'status', 'completed')), 2)`;
    expect(await hidden(me)).toEqual(["first-question", "simpledoc"]);
  });

  it("hides invite once the person has invited someone, or shares a workspace with someone", async () => {
    const owner = await makeUser();
    const ws = await makeWorkspace(owner);
    expect(await hidden(owner)).toEqual([]);
    await migrator`INSERT INTO workspace_invites (workspace_id, email, role, invited_by, expires_at)
      VALUES (${ws}, ${`colleague_${tag}@test.local`}, 'editor', ${owner}, now() + interval '7 days')`;
    expect(await hidden(owner)).toEqual(["invite"]);

    const member = await makeUser();
    expect(await hidden(member)).toEqual([]);
    await migrator`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${ws}, ${member}, 'editor')`;
    expect(await hidden(member)).toEqual(["invite"]);
  });
});
