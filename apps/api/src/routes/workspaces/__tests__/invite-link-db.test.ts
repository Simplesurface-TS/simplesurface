// Workspace invite link (migration 0144). Real Postgres (skipped without DATABASE_URL; runs in CI's db-tests job as
// blitz_api_app, NOBYPASSRLS, so the owner-only policy fires). The routes run as a real request would: clerk-auth's
// test bypass, withRLS, the workspace row lock. Clerk's verified-primary lookup is the one thing stubbed.
import "dotenv/config";
import { createHash } from "node:crypto";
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

const roomPointers = vi.hoisted(() => [] as Array<[string, string, string]>);
vi.mock("../../../lib/collab/canvas-live.js", async (orig) => ({
  ...((await orig()) as object),
  publishRoomChange: (_f: unknown, workspaceId: string, by: string, key: string) =>
    roomPointers.push([workspaceId, by, key]),
}));

const { default: clerkAuthPlugin } = await import("../../../plugins/clerk-auth.js");
const { default: workspacePeopleRoutes } = await import("../people.js");

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

const KEY_HEX = "a".repeat(64);

describe.runIf(RUN)("Invite link (0144): owner-only, revoke, limits, role", () => {
  const P = "00000000-0000-0000-0000-0000000e4";
  const orgId = `${P}a01`;
  const clerkOrgId = "clerk_org_invite_link";
  const owner = `${P}b01`; // olga@acme-il.test
  const ed = `${P}b02`; // ed@acme-il.test, a member who can edit
  const vic = `${P}b03`; // vic@acme-il.test, joins by link
  const wes = `${P}b04`; // wes@other-il.test, a second domain
  const zed = `${P}b05`; // zed@third-il.test, a third domain
  const una = `${P}b06`; // una@acme-il.test, Clerk says unverified
  const ivy = `${P}b07`; // ivy@acme-il.test, holds an email invite here as Can edit
  const ws = `${P}c01`;
  const wsFull = `${P}c02`;
  const users: Array<[string, string, string]> = [
    [owner, "olga@acme-il.test", "Olga Owner"],
    [ed, "ed@acme-il.test", "Ed"],
    [vic, "vic@acme-il.test", "Vic"],
    [wes, "wes@other-il.test", "Wes"],
    [zed, "zed@third-il.test", "Zed"],
    [una, "una@acme-il.test", "Una"],
    [ivy, "ivy@acme-il.test", "Ivy"],
  ];
  const clerkId = (id: string) => "clerk_il_" + id.slice(-3);

  let fastify: FastifyInstance;
  let runtime: ReturnType<typeof postgres>;
  let m: ReturnType<typeof postgres>;
  const savedKey = process.env.MOE_STUDIO_DEK_MASTER_KEY;

  const as = (userId: string) => ({ "x-test-user-id": userId, "x-test-clerk-org-id": clerkOrgId });
  const linkUrl = (wsId: string) => `/workspaces/${wsId}/invite-link`;
  const turnOn = (wsId: string, role?: "edit" | "view", by = owner) =>
    fastify.inject({
      method: "PUT",
      url: linkUrl(wsId),
      headers: as(by),
      payload: role ? { role } : {},
    });
  const tokenOf = (url: string) => url.slice(url.lastIndexOf("/") + 1);
  const join = (token: string, userId: string) =>
    fastify.inject({
      method: "POST",
      url: "/invite-links/join",
      headers: as(userId),
      payload: { token },
    });
  const roleIn = async (wsId: string, userId: string) =>
    (
      await m`SELECT role FROM workspace_members WHERE workspace_id = ${wsId} AND user_id = ${userId}`
    )[0]?.role as string | undefined;
  const resetWs = async (wsId: string) => {
    await m`DELETE FROM workspace_invite_links WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspace_invites WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspace_members WHERE workspace_id = ${wsId} AND role <> 'owner'`;
  };

  beforeAll(async () => {
    process.env.MOE_STUDIO_DEK_MASTER_KEY = KEY_HEX;
    runtime = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });
    m = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    fastify = Fastify({ logger: false });
    fastify.decorate("db", drizzle(runtime) as unknown as FastifyInstance["db"]);
    fastify.decorate("adminDb", drizzle(m) as unknown as FastifyInstance["adminDb"]);
    await fastify.register(clerkAuthPlugin, {});
    await fastify.register(workspacePeopleRoutes);
    await fastify.ready();

    await m`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, ${clerkOrgId}, 'Org IL')
            ON CONFLICT (clerk_org_id) DO NOTHING`;
    for (const [id, email, name] of users)
      await m`INSERT INTO users (id, email, name, clerk_user_id)
              VALUES (${id}, ${email}, ${name}, ${clerkId(id)})
              ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
              (${ws}, 'IL link', ${owner}, ${orgId}),
              (${wsFull}, 'IL full', ${owner}, ${orgId})
            ON CONFLICT (id) DO NOTHING`;
    await m`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
              (${ws}, ${owner}, 'owner'), (${wsFull}, ${owner}, 'owner')
            ON CONFLICT DO NOTHING`;
  });

  beforeEach(async () => {
    process.env.MOE_STUDIO_DEK_MASTER_KEY = KEY_HEX;
    setSnapshot({
      version: 1,
      values: new Map([["setting:collab.enabled", 1]]),
      hashes: new Map([["setting:collab.enabled", "x"]]),
    });
    verified.clear();
    for (const [id, email] of users) verified.set(clerkId(id), email);
    verified.set(clerkId(una), null);
    roomPointers.length = 0;
    await resetWs(ws);
    await resetWs(wsFull);
    await m`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${ws}, ${ed}, 'editor')`;
  });

  afterAll(async () => {
    setSnapshot(EMPTY_SNAPSHOT);
    if (savedKey === undefined) delete process.env.MOE_STUDIO_DEK_MASTER_KEY;
    else process.env.MOE_STUDIO_DEK_MASTER_KEY = savedKey;
    if (!m) return;
    for (const w of [ws, wsFull]) await resetWs(w);
    await m`DELETE FROM workspace_members WHERE workspace_id IN (${ws}, ${wsFull})`;
    await m`DELETE FROM workspaces WHERE id IN (${ws}, ${wsFull})`;
    await m`DELETE FROM users WHERE id IN ${m(users.map((u) => u[0]))}`;
    await m`DELETE FROM orgs WHERE id = ${orgId}`;
    await fastify.close();
    await runtime.end();
    await m.end();
  });

  it("owner-only: a member can't read, make, change or turn off the link (403, the owner's line); RLS hides the rows", async () => {
    for (const res of [
      await fastify.inject({ method: "GET", url: linkUrl(ws), headers: as(ed) }),
      await turnOn(ws, "edit", ed),
      await fastify.inject({ method: "DELETE", url: linkUrl(ws), headers: as(ed) }),
    ]) {
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({
        error: "owner_only",
        line: "owner_adds",
        vars: { name: "Olga Owner" },
      });
    }
    // Not a member at all: not found.
    const stranger = await fastify.inject({ method: "GET", url: linkUrl(ws), headers: as(vic) });
    expect(stranger.statusCode).toBe(404);

    expect((await turnOn(ws)).statusCode).toBe(200);
    const seen = await withRLS(
      drizzle(runtime) as unknown as Database,
      { userId: ed, orgId },
      async (tx) =>
        (await tx.execute(
          sql`SELECT count(*)::int AS n FROM workspace_invite_links WHERE workspace_id = ${ws}`
        )) as unknown as Array<{ n: number }>
    );
    expect(seen[0]!.n).toBe(0);
  });

  it("the token is long and random, stored only hashed and encrypted; default Can view; one live link", async () => {
    const res = await turnOn(ws);
    expect(res.statusCode).toBe(200);
    const { link } = res.json() as { link: { url: string; role: string } };
    expect(link.role).toBe("view");
    expect(link.url).toMatch(/\/join\/[A-Za-z0-9_-]{43}$/);
    const token = tokenOf(link.url);
    const rows =
      await m`SELECT token_hash, token_enc::text AS enc, role FROM workspace_invite_links WHERE workspace_id = ${ws}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.token_hash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(JSON.stringify(rows[0])).not.toContain(token);

    // Copy again: the same link. A role change keeps the link and changes what it grants.
    const again = (await (await turnOn(ws, "edit")).json()) as {
      link: { url: string; role: string };
    };
    expect(again.link).toEqual({ url: link.url, role: "edit" });
    const read = await fastify.inject({ method: "GET", url: linkUrl(ws), headers: as(owner) });
    expect(read.json()).toEqual({ link: { url: link.url, role: "edit" } });
    expect(
      (
        await m`SELECT count(*)::int AS n FROM workspace_invite_links WHERE workspace_id = ${ws}`
      )[0]!.n
    ).toBe(1);
  });

  it("role granted: Can view by default, Can edit when the owner picks it; the room hears of it", async () => {
    const view = tokenOf(((await turnOn(ws)).json() as { link: { url: string } }).link.url);
    const res = await join(view, vic);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ workspaceId: ws, joined: true });
    expect(await roleIn(ws, vic)).toBe("viewer");
    expect(roomPointers).toContainEqual([ws, vic, "people"]);

    await m`DELETE FROM workspace_members WHERE workspace_id = ${ws} AND user_id = ${vic}`;
    await turnOn(ws, "edit");
    expect((await join(view, vic)).statusCode).toBe(200);
    expect(await roleIn(ws, vic)).toBe("editor");
  });

  it("joining never changes an existing member's role, the owner's included", async () => {
    const view = tokenOf(((await turnOn(ws, "view")).json() as { link: { url: string } }).link.url);
    const res = await join(view, ed);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ workspaceId: ws, joined: false });
    expect(await roleIn(ws, ed)).toBe("editor");
    expect((await join(view, owner)).json()).toEqual({ workspaceId: ws, joined: false });
    expect(await roleIn(ws, owner)).toBe("owner");
    expect(roomPointers).toEqual([]);
  });

  it("revoked link: off, it answers exactly as an unknown token; on again is a new link and the old one stays dead", async () => {
    const first = tokenOf(((await turnOn(ws)).json() as { link: { url: string } }).link.url);
    const off = await fastify.inject({ method: "DELETE", url: linkUrl(ws), headers: as(owner) });
    expect(off.statusCode).toBe(200);
    expect(off.json()).toEqual({ link: null });
    expect(
      (await fastify.inject({ method: "GET", url: linkUrl(ws), headers: as(owner) })).json()
    ).toEqual({ link: null });

    const dead = await join(first, vic);
    const unknown = await join("A".repeat(43), vic);
    const malformed = await join("nope", vic);
    for (const r of [dead, unknown, malformed]) {
      expect(r.statusCode).toBe(404);
      expect(r.json()).toEqual({ error: "link_dead", line: "link_dead" });
    }
    expect(await roleIn(ws, vic)).toBeUndefined();

    const second = tokenOf(((await turnOn(ws)).json() as { link: { url: string } }).link.url);
    expect(second).not.toBe(first);
    expect((await join(first, vic)).statusCode).toBe(404);
    expect((await join(second, vic)).statusCode).toBe(200);
  });

  it("full workspace: 5 people with open invites counted refuses with the owner's name; nobody is added", async () => {
    // Owner + 4 open invites on the owner's domain = 5.
    for (const n of [1, 2, 3, 4])
      await m`INSERT INTO workspace_invites (workspace_id, email, role, expires_at)
              VALUES (${wsFull}, ${`held${n}@acme-il.test`}, 'editor', now() + interval '30 days')`;
    const token = tokenOf(((await turnOn(wsFull)).json() as { link: { url: string } }).link.url);
    const res = await join(token, vic);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({
      error: "workspace_full",
      line: "link_full",
      vars: { name: "Olga Owner", max: 5 },
    });
    expect(await roleIn(wsFull, vic)).toBeUndefined();

    // A cancelled place frees it, as for an email add.
    await m`UPDATE workspace_invites SET cancelled_at = now() WHERE workspace_id = ${wsFull} AND email = 'held1@acme-il.test'`;
    expect((await join(token, vic)).statusCode).toBe(200);
  });

  it("two people taking the last place at once: one joins, one is told it's full (the workspace row lock)", async () => {
    // Owner + 3 open invites = 4 of 5: one place left.
    for (const n of [1, 2, 3])
      await m`INSERT INTO workspace_invites (workspace_id, email, role, expires_at)
              VALUES (${wsFull}, ${`held${n}@acme-il.test`}, 'editor', now() + interval '30 days')`;
    const token = tokenOf(((await turnOn(wsFull)).json() as { link: { url: string } }).link.url);
    // Hold the workspace row from another connection so both joins are inside their transactions before either can
    // count: without the lock both would see 4 and both would add a fifth.
    const holder = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
    let release!: () => void;
    const released = new Promise<void>((r) => (release = r));
    const holding = holder.begin(async (h) => {
      await h`SELECT id FROM workspaces WHERE id = ${wsFull} FOR UPDATE`;
      await released;
    });
    await new Promise((r) => setTimeout(r, 50));
    const racing = Promise.all([join(token, vic), join(token, ivy)]);
    await new Promise((r) => setTimeout(r, 300));
    release();
    await holding;
    await holder.end();
    const [a, b] = await racing;
    const codes = [a.statusCode, b.statusCode].sort();
    expect(codes).toEqual([200, 409]);
    const refused = a.statusCode === 409 ? a : b;
    expect(refused.json()).toMatchObject({ error: "workspace_full", line: "link_full" });
    const [{ n }] = (await m`SELECT
        (SELECT count(*) FROM workspace_members WHERE workspace_id = ${wsFull})
      + (SELECT count(*) FROM workspace_invites WHERE workspace_id = ${wsFull}
           AND claimed_at IS NULL AND cancelled_at IS NULL AND expires_at > now()) AS n`) as unknown as Array<{
      n: string;
    }>;
    expect(Number(n)).toBe(5);
  });

  it("domain rule: a second domain joins, a third is refused with the owner's name", async () => {
    const token = tokenOf(((await turnOn(ws)).json() as { link: { url: string } }).link.url);
    expect((await join(token, wes)).statusCode).toBe(200);
    const res = await join(token, zed);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({
      error: "too_many_domains",
      line: "link_domains",
      vars: { name: "Olga Owner", max: 2 },
    });
    expect(await roleIn(ws, zed)).toBeUndefined();
  });

  it("no verified primary email: nothing opens; an email invite already here is taken, not counted twice", async () => {
    const token = tokenOf(
      ((await turnOn(ws, "view")).json() as { link: { url: string } }).link.url
    );
    const res = await join(token, una);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ line: "link_unverified" });
    expect(await roleIn(ws, una)).toBeUndefined();

    await m`INSERT INTO workspace_invites (workspace_id, email, role, pays_from_workspace, expires_at)
            VALUES (${ws}, 'ivy@acme-il.test', 'editor', false, now() + interval '30 days')`;
    expect((await join(token, ivy)).statusCode).toBe(200);
    const [row] =
      await m`SELECT role, pays_from_workspace FROM workspace_members WHERE workspace_id = ${ws} AND user_id = ${ivy}`;
    expect(row).toMatchObject({ role: "editor", pays_from_workspace: false });
    const [inv] =
      await m`SELECT claimed_at FROM workspace_invites WHERE workspace_id = ${ws} AND email = 'ivy@acme-il.test'`;
    expect(inv!.claimed_at).not.toBeNull();
  });

  it("the switch off: the link routes answer as not found", async () => {
    setSnapshot({
      version: 1,
      values: new Map([["setting:collab.enabled", 0]]),
      hashes: new Map([["setting:collab.enabled", "y"]]),
    });
    expect(
      (await fastify.inject({ method: "GET", url: linkUrl(ws), headers: as(owner) })).statusCode
    ).toBe(404);
    expect((await join("A".repeat(43), vic)).statusCode).toBe(404);
  });
});
