// K3 (collaboration: people). Real Postgres (skipped without DATABASE_URL; runs in CI's db-tests job as blitz_api_app,
// NOBYPASSRLS, so the 0130/0131 policies fire). The routes run as a real request would: clerk-auth's test bypass,
// withRLS, the workspace row lock. Clerk's verified-primary lookup is the one thing stubbed.
import "dotenv/config";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import type { Database } from "../../../db/index.js";
import { withRLS } from "../../../db/with-rls.js";
import { EMPTY_SNAPSHOT, setSnapshot } from "../../../moe-content/store.js";

/** Clerk's answer, by Clerk user id: their verified primary address, or null (unverified). */
const verified = vi.hoisted(() => new Map<string, string | null>());
vi.mock("../../../lib/collab/clerk-email.js", async (orig) => ({
  ...((await orig()) as object),
  fetchVerifiedPrimaryEmail: async (clerkUserId: string) => verified.get(clerkUserId) ?? null,
}));

/** S3 — the room pointers written, as [workspace, by, key]. */
const roomPointers = vi.hoisted(() => [] as Array<[string, string, string]>);
vi.mock("../../../lib/collab/canvas-live.js", async (orig) => ({
  ...((await orig()) as object),
  publishRoomChange: (_f: unknown, workspaceId: string, by: string, key: string) =>
    roomPointers.push([workspaceId, by, key]),
}));

const { default: clerkAuthPlugin } = await import("../../../plugins/clerk-auth.js");
const { default: workspaceRoutes } = await import("../index.js");
const { default: workspacePeopleRoutes } = await import("../people.js");
const { removeFromCompanyWorkspaces } = await import("../../../lib/collab/people.js");

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("People (K3): routes, limits, claim, RLS", () => {
  const P = "00000000-0000-0000-0000-0000000b3";
  const orgId = `${P}a01`;
  const clerkOrgId = "clerk_org_k3_people";
  const owner = `${P}b01`; // ana@acme-k3.test
  const bob = `${P}b02`; // bob@acme-k3.test, an account
  const gina = `${P}b03`; // gina-k3@gmail.com, an account
  const cara = `${P}b04`; // claims: verified primary = the invite
  const dave = `${P}b05`; // invite for his address, Clerk says unverified
  const erin = `${P}b06`; // users.email = an invited secondary; verified primary is another
  const fred = `${P}b07`; // his invite has expired
  const ws = `${P}c01`;
  const ws2 = `${P}c02`; // the race
  const users: Array<[string, string, string]> = [
    [owner, "ana@acme-k3.test", "Ana Owner"],
    [bob, "bob@acme-k3.test", "Bob"],
    [gina, "gina-k3@gmail.com", "Gina"],
    [cara, "cara@acme-k3.test", "Cara"],
    [dave, "dave@acme-k3.test", "Dave"],
    [erin, "erin-second@acme-k3.test", "Erin"],
    [fred, "fred@acme-k3.test", "Fred"],
  ];

  let fastify: FastifyInstance;
  let runtime: ReturnType<typeof postgres>;
  let m: ReturnType<typeof postgres>;

  const as = (userId: string) => ({ "x-test-user-id": userId, "x-test-clerk-org-id": clerkOrgId });
  const add = (wsId: string, email: string, by = owner) =>
    fastify.inject({
      method: "POST",
      url: `/workspaces/${wsId}/people`,
      headers: as(by),
      payload: { email, role: "edit", pays: true },
    });
  const listFor = async (userId: string) =>
    (
      await fastify.inject({ method: "GET", url: "/workspaces", headers: as(userId) })
    ).json() as Array<{
      id: string;
      people?: { count: number; ownerName: string | null };
    }>;

  beforeAll(async () => {
    runtime = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });
    m = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    fastify = Fastify({ logger: false });
    fastify.decorate("db", drizzle(runtime) as unknown as FastifyInstance["db"]);
    fastify.decorate("adminDb", drizzle(m) as unknown as FastifyInstance["adminDb"]);
    await fastify.register(clerkAuthPlugin, {});
    await fastify.register(workspaceRoutes);
    await fastify.register(workspacePeopleRoutes);
    await fastify.ready();

    await m`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, ${clerkOrgId}, 'Org K3')
            ON CONFLICT (clerk_org_id) DO NOTHING`;
    for (const [id, email, name] of users)
      await m`INSERT INTO users (id, email, name, clerk_user_id)
              VALUES (${id}, ${email}, ${name}, ${"clerk_k3_" + id.slice(-3)})
              ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
              (${ws}, 'K3 people', ${owner}, ${orgId}),
              (${ws2}, 'K3 race', ${owner}, ${orgId})
            ON CONFLICT (id) DO NOTHING`;
    await m`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
              (${ws}, ${owner}, 'owner'), (${ws2}, ${owner}, 'owner')
            ON CONFLICT DO NOTHING`;
  });

  beforeEach(() => {
    delete process.env.MAIL_API_KEY;
    setSnapshot({
      version: 1,
      values: new Map([["setting:collab.enabled", 1]]),
      hashes: new Map([["setting:collab.enabled", "x"]]),
    });
  });

  afterAll(async () => {
    setSnapshot(EMPTY_SNAPSHOT);
    if (!m) return;
    await m`DELETE FROM workspace_invites WHERE workspace_id IN (${ws}, ${ws2})`;
    await m`DELETE FROM workspace_members WHERE workspace_id IN (${ws}, ${ws2})`;
    await m`DELETE FROM workspaces WHERE id IN (${ws}, ${ws2})`;
    await m`DELETE FROM users WHERE id IN ${m(users.map((u) => u[0]))}`;
    await m`DELETE FROM orgs WHERE id = ${orgId}`;
    await fastify.close();
    await runtime.end();
    await m.end();
  });

  it("an existing account is a member at once; a missing mail key still holds the place, with the pass-it-on line", async () => {
    const res = await add(ws, "Bob@Acme-K3.test");
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      person: { kind: "member", id: bob, email: "bob@acme-k3.test", role: "edit", pays: true },
      mailed: false,
      line: "invite_not_sent",
      vars: { name: "bob@acme-k3.test" },
    });
    // An address with no account: an invite row holds the place, the same line.
    const inv = await add(ws, "new-k3@acme-k3.test");
    expect(inv.statusCode).toBe(201);
    expect(inv.json()).toMatchObject({ person: { kind: "invite" }, line: "invite_not_sent" });
    const people = (
      await fastify.inject({ method: "GET", url: `/workspaces/${ws}/people`, headers: as(owner) })
    ).json() as { people: Array<{ kind: string; email: string }>; limits: object };
    expect(people.people.map((p) => p.email)).toEqual([
      "ana@acme-k3.test",
      "bob@acme-k3.test",
      "new-k3@acme-k3.test",
    ]);
    expect(people.limits).toEqual({ people: 5, domains: 2 });
    // Invited twice: one place.
    expect((await add(ws, "new-k3@acme-k3.test")).json()).toMatchObject({
      line: "already_here",
      vars: { name: "new-k3@acme-k3.test" },
    });
  });

  it("gmail.com counts as its own domain; a third domain is refused with the spec's line", async () => {
    // acme-k3.test is one domain; gina's gmail address is the second.
    expect((await add(ws, "gina-k3@gmail.com")).statusCode).toBe(201);
    // Another gmail address is a third domain, not the same one.
    const g2 = await add(ws, "someone-else-k3@gmail.com");
    expect(g2.statusCode).toBe(409);
    expect(g2.json()).toEqual({ error: "too_many_domains", line: "domains", vars: { max: 2 } });
    const third = await add(ws, "x@third-k3.test");
    expect(third.json()).toMatchObject({ line: "domains" });
  });

  it("the switch off: the People routes answer as not found", async () => {
    setSnapshot(EMPTY_SNAPSHOT);
    const res = await fastify.inject({
      method: "GET",
      url: `/workspaces/${ws}/people`,
      headers: as(owner),
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ line: "people_failed" });
  });

  it("two adds at once cannot pass 5 (the workspace row lock)", async () => {
    // Owner + 3 held places = 4: one place left.
    for (const e of ["r1@acme-k3.test", "r2@acme-k3.test", "r3@acme-k3.test"])
      expect((await add(ws2, e)).statusCode).toBe(201);
    const [a, b] = await Promise.all([add(ws2, "r4@acme-k3.test"), add(ws2, "r5@acme-k3.test")]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([201, 409]);
    expect([a, b].find((r) => r.statusCode === 409)!.json()).toEqual({
      error: "workspace_full",
      line: "full",
      vars: { max: 5 },
    });
    const [{ n }] = await m<{ n: number }[]>`
      SELECT ((SELECT count(*) FROM workspace_members WHERE workspace_id = ${ws2})
        + (SELECT count(*) FROM workspace_invites WHERE workspace_id = ${ws2}
             AND claimed_at IS NULL AND cancelled_at IS NULL))::int AS n`;
    expect(n).toBe(5);
  });

  it("a non-owner can't change roles or pay: 403 with the owner's line, never a bare code", async () => {
    const res = await fastify.inject({
      method: "PATCH",
      url: `/workspaces/${ws}/people/${gina}`,
      headers: as(bob),
      payload: { role: "view" },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({
      error: "owner_only",
      line: "owner_adds",
      vars: { name: "Ana Owner" },
    });
  });

  it("the owner changes a role and the pay switch; never the owner's own role", async () => {
    const patch = (target: string, payload: object) =>
      fastify.inject({
        method: "PATCH",
        url: `/workspaces/${ws}/people/${target}`,
        headers: as(owner),
        payload,
      });
    expect((await patch(gina, { role: "view", pays: false })).statusCode).toBe(200);
    const [row] = await m<{ role: string; pays_from_workspace: boolean }[]>`
      SELECT role, pays_from_workspace FROM workspace_members
       WHERE workspace_id = ${ws} AND user_id = ${gina}`;
    expect(row).toEqual({ role: "viewer", pays_from_workspace: false });
    expect((await patch(owner, { role: "view" })).json()).toMatchObject({ line: "owner_role" });
  });

  it("the owner can't leave; a member can", async () => {
    const leave = (who: string) =>
      fastify.inject({
        method: "DELETE",
        url: `/workspaces/${ws}/people/${who}`,
        headers: as(who),
      });
    const o = await leave(owner);
    expect(o.statusCode).toBe(409);
    expect(o.json()).toEqual({ error: "owner_cannot_leave", line: "owner_leave" });
    // Gina sees the workspace, with its people and the owner's name, then leaves it.
    expect((await listFor(gina)).find((w) => w.id === ws)?.people).toEqual({
      count: 3,
      ownerName: "Ana Owner",
    });
    expect((await leave(gina)).statusCode).toBe(204);
    expect((await listFor(gina)).map((w) => w.id)).not.toContain(ws);
  });

  it("S3: every People change that commits writes the people pointer; a refusal or a read writes none", async () => {
    const pointer = (by = owner) => [ws, by, "people"];
    const call = (method: "PATCH" | "DELETE", url: string, by: string, payload?: object) =>
      fastify.inject({ method, url, headers: as(by), ...(payload ? { payload } : {}) });
    roomPointers.length = 0;
    // Refused: a non-owner's add and role change, the owner's own role, the owner leaving, a bad body. And a read.
    expect((await add(ws, "nope-k3@acme-k3.test", bob)).statusCode).toBe(403);
    expect(
      (await call("PATCH", `/workspaces/${ws}/people/${owner}`, bob, { role: "view" })).statusCode
    ).toBe(403);
    expect(
      (await call("PATCH", `/workspaces/${ws}/people/${owner}`, owner, { role: "view" })).statusCode
    ).toBe(409);
    expect((await call("DELETE", `/workspaces/${ws}/people/${owner}`, owner)).statusCode).toBe(409);
    expect(
      (await call("PATCH", `/workspaces/${ws}/people/${bob}`, owner, { role: "boss" })).statusCode
    ).toBe(400);
    await fastify.inject({ method: "GET", url: `/workspaces/${ws}/people`, headers: as(bob) });
    expect(roomPointers).toEqual([]);

    // Each change: one pointer, after the commit.
    const held = await add(ws, "pointer-k3@acme-k3.test");
    expect(held.statusCode).toBe(201);
    expect(roomPointers).toEqual([pointer()]);
    const inviteId = (held.json() as { person: { id: string } }).person.id;
    expect(
      (await call("PATCH", `/workspaces/${ws}/invites/${inviteId}`, owner, { role: "view" }))
        .statusCode
    ).toBe(200);
    expect((await call("DELETE", `/workspaces/${ws}/invites/${inviteId}`, owner)).statusCode).toBe(
      204
    );
    expect(
      (await call("PATCH", `/workspaces/${ws}/people/${bob}`, owner, { role: "view" })).statusCode
    ).toBe(200);
    expect(
      (await call("PATCH", `/workspaces/${ws}/people/${bob}`, owner, { role: "edit" })).statusCode
    ).toBe(200);
    expect(roomPointers).toEqual([pointer(), pointer(), pointer(), pointer(), pointer()]);
  });

  it("RLS: a member who isn't the owner reads 0 invite rows; the owner reads them", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const count = (userId: string) =>
      withRLS(db, { userId, orgId }, async (tx) => {
        const rows = (await tx.execute(
          sql`SELECT count(*)::int AS n FROM workspace_invites WHERE workspace_id = ${ws}`
        )) as unknown as Array<{ n: number }>;
        return rows[0]!.n;
      });
    expect(await count(owner)).toBeGreaterThan(0);
    expect(await count(bob)).toBe(0);
    // And a non-owner's People list has no invite rows.
    const people = (
      await fastify.inject({ method: "GET", url: `/workspaces/${ws}/people`, headers: as(bob) })
    ).json() as { people: Array<{ kind: string }> };
    expect(people.people.every((p) => p.kind === "member")).toBe(true);
  });

  describe("claim on the next workspace-list load", () => {
    const invite = (email: string, expires = "now() + interval '30 days'") =>
      m.unsafe(
        `INSERT INTO workspace_invites (workspace_id, email, role, invited_by, expires_at)
         VALUES ($1, $2, 'editor', $3, ${expires})`,
        [ws, email, owner]
      );

    beforeAll(async () => {
      // Room for the claim cases: clear the earlier held places of ws.
      await m`UPDATE workspace_invites SET cancelled_at = now() WHERE workspace_id = ${ws}`;
    });

    it("claims only with the Clerk verified primary email", async () => {
      await invite("cara@acme-k3.test");
      verified.set("clerk_k3_b04", "cara@acme-k3.test");
      roomPointers.length = 0;
      expect((await listFor(cara)).map((w) => w.id)).toContain(ws);
      // S3: the invite became a member: everyone in the workspace reads People again.
      expect(roomPointers).toEqual([[ws, cara, "people"]]);
      const [row] = await m<{ claimed: boolean }[]>`
        SELECT claimed_at IS NOT NULL AS claimed FROM workspace_invites
         WHERE workspace_id = ${ws} AND email = 'cara@acme-k3.test'`;
      expect(row!.claimed).toBe(true);
    });

    it("an unverified primary does not claim", async () => {
      await invite("dave@acme-k3.test");
      verified.set("clerk_k3_b05", null);
      roomPointers.length = 0;
      expect((await listFor(dave)).map((w) => w.id)).not.toContain(ws);
      expect(roomPointers).toEqual([]);
    });

    it("a secondary address does not claim, even when it is the address on the account", async () => {
      await invite("erin-second@acme-k3.test");
      verified.set("clerk_k3_b06", "erin-primary@acme-k3.test");
      expect((await listFor(erin)).map((w) => w.id)).not.toContain(ws);
    });

    it("an expired invite does not claim", async () => {
      await invite("fred@acme-k3.test", "now() - interval '1 day'");
      verified.set("clerk_k3_b07", "fred@acme-k3.test");
      expect((await listFor(fred)).map((w) => w.id)).not.toContain(ws);
    });
  });

  it("leaving the company: out of its workspaces the person doesn't own, never their own", async () => {
    const db = drizzle(m) as unknown as Database;
    expect(await removeFromCompanyWorkspaces(db, { orgId, userId: bob })).toBe(1);
    expect(await removeFromCompanyWorkspaces(db, { orgId, userId: owner })).toBe(0);
    const left =
      await m`SELECT 1 FROM workspace_members WHERE workspace_id = ${ws} AND user_id = ${owner}`;
    expect(left).toHaveLength(1);
  });
});
