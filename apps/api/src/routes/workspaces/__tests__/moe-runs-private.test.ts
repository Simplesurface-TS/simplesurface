// K2 (collaboration security floor): chats are private. Two people in ONE workspace, both in the same company: each
// lists only their own chats (and side threads), and the other's chat reads as not found (404) for GET and DELETE.
// Real Postgres (skipped without DATABASE_URL), so the route filter and the RLS policies run as a real request would.
import "dotenv/config";
import Fastify, { type FastifyInstance } from "fastify";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import clerkAuthPlugin from "../../../plugins/clerk-auth.js";
import moeRunsRoutes from "../moe-runs.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("moe-runs: chats are private to the person who started them", () => {
  const orgId = "00000000-0000-0000-0000-0000000a2a01";
  const clerkOrgId = "clerk_org_k2_private";
  const aliceId = "00000000-0000-0000-0000-0000000a2a02";
  const bobId = "00000000-0000-0000-0000-0000000a2a03";
  const wsId = "00000000-0000-0000-0000-0000000a2a04";
  const aliceRun = "00000000-0000-0000-0000-0000000a2a05";
  const aliceFork = "00000000-0000-0000-0000-0000000a2a06";
  const bobRun = "00000000-0000-0000-0000-0000000a2a07";

  let fastify: FastifyInstance;
  let baseUrl: string;
  let runtimeClient: ReturnType<typeof postgres>;
  let m: ReturnType<typeof postgres>;

  beforeAll(async () => {
    runtimeClient = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });
    m = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    fastify = Fastify({ logger: false });
    fastify.decorate("db", drizzle(runtimeClient) as unknown as FastifyInstance["db"]);
    fastify.decorate("adminDb", drizzle(m) as unknown as FastifyInstance["adminDb"]);
    await fastify.register(clerkAuthPlugin, {});
    await fastify.register(moeRunsRoutes);
    await fastify.listen({ port: 0, host: "127.0.0.1" });
    baseUrl = `http://127.0.0.1:${(fastify.server.address() as AddressInfo).port}`;

    await m`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, ${clerkOrgId}, 'Org K2 private')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${aliceId}, 'alice-k2@rls.test', 'Alice K2', 'clerk_u_k2_alice'),
        (${bobId}, 'bob-k2@rls.test', 'Bob K2', 'clerk_u_k2_bob')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'WS K2 shared', ${aliceId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    // The member row the future People route (K3) will write; seeded by the migrator here.
    await m`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${wsId}, ${aliceId}, 'owner'),
        (${wsId}, ${bobId}, 'editor')
      ON CONFLICT DO NOTHING`;
    await m`
      INSERT INTO moe_runs (id, workspace_id, user_id, title, last_message_at) VALUES
        (${aliceRun}, ${wsId}, ${aliceId}, 'Alice chat', '2026-10-01T12:00:00Z'::timestamptz),
        (${bobRun}, ${wsId}, ${bobId}, 'Bob chat', '2026-10-02T12:00:00Z'::timestamptz)`;
    await m`
      INSERT INTO moe_runs (id, workspace_id, user_id, title, forked_from_run_id, forked_at_sequence)
      VALUES (${aliceFork}, ${wsId}, ${aliceId}, 'Alice side thread', ${aliceRun}, 2)`;
    await m`
      INSERT INTO moe_messages (run_id, role, segments, sequence_num) VALUES
        (${aliceRun}, 'user', '[{"type":"text","text":"alice asks"}]'::jsonb, 1),
        (${aliceRun}, 'assistant', '[{"type":"text","text":"alice answer"}]'::jsonb, 2),
        (${bobRun}, 'user', '[{"type":"text","text":"bob asks"}]'::jsonb, 1)`;
  });

  afterAll(async () => {
    if (!m) return;
    await m`DELETE FROM moe_runs WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspaces WHERE id = ${wsId}`;
    await m`DELETE FROM users WHERE id IN (${aliceId}, ${bobId})`;
    await m`DELETE FROM orgs WHERE id = ${orgId}`;
    await fastify.close();
    await runtimeClient.end();
    await m.end();
  });

  const as = (userId: string) => ({ "x-test-user-id": userId, "x-test-clerk-org-id": clerkOrgId });

  type ListBody = {
    runs: Array<{ id: string }>;
    side_threads: Record<string, Array<{ id: string }>>;
  };
  const list = async (userId: string) => {
    const resp = await fetch(`${baseUrl}/workspaces/${wsId}/moe/runs?limit=50`, {
      headers: as(userId),
    });
    expect(resp.status).toBe(200);
    return (await resp.json()) as ListBody;
  };

  it("each person lists only their own chats and side threads", async () => {
    const alice = await list(aliceId);
    expect(alice.runs.map((r) => r.id)).toEqual([aliceRun]);
    expect(alice.side_threads[aliceRun]?.map((r) => r.id)).toEqual([aliceFork]);

    const bob = await list(bobId);
    expect(bob.runs.map((r) => r.id)).toEqual([bobRun]);
    expect(Object.keys(bob.side_threads)).toEqual([]);
  });

  it("GET of the other person's chat is 404; of your own is 200", async () => {
    const theirs = await fetch(`${baseUrl}/workspaces/${wsId}/moe/runs/${aliceRun}`, {
      headers: as(bobId),
    });
    expect(theirs.status).toBe(404);
    const fork = await fetch(`${baseUrl}/workspaces/${wsId}/moe/runs/${aliceFork}`, {
      headers: as(bobId),
    });
    expect(fork.status).toBe(404);

    const own = await fetch(`${baseUrl}/workspaces/${wsId}/moe/runs/${aliceRun}`, {
      headers: as(aliceId),
    });
    expect(own.status).toBe(200);
    const body = (await own.json()) as { messages: Array<{ sequence_num: number }> };
    expect(body.messages.map((x) => x.sequence_num)).toEqual([1, 2]);
  });

  it("DELETE of the other person's chat is 404 and leaves it in place", async () => {
    const resp = await fetch(`${baseUrl}/workspaces/${wsId}/moe/runs/${aliceRun}`, {
      method: "DELETE",
      headers: as(bobId),
    });
    expect(resp.status).toBe(404);
    const [row] = await m<{ deleted_at: Date | null }[]>`
      SELECT deleted_at FROM moe_runs WHERE id = ${aliceRun}`;
    expect(row?.deleted_at).toBeNull();
  });
});
