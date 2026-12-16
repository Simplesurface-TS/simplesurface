/**
 * W1-E: GET /documents/simpleslides/looks/:id/pictures/:n against a real Postgres, as the runtime role under RLS, with
 * the route's own workspace check (no injection), a fake renderer and an in-memory store. A workspace Style's pictures
 * go to its workspace's members only: anyone else gets 404, whatever org they claim, and nothing is drawn for them.
 * From the review-1385 probe. DB-backed (skips without DATABASE_URL).
 */
import "dotenv/config";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import lookPicturesRoutes from "../look-pictures.js";
import { lookRecord } from "../../../simpleslides/bench/looks.js";
import { saveWorkspaceLook } from "../../../simpleslides/bench/workspace-looks.js";
import { resetLookPictures, type LookPictureDeps } from "../../../simpleslides/look-pictures.js";
import type { Database } from "../../../db/index.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("look pictures route under RLS", () => {
  const orgId = "00000000-0000-0000-1385-000000000001";
  const otherOrg = "00000000-0000-0000-1385-000000000002";
  const member = "00000000-0000-0000-1385-0000000000a1";
  const outsider = "00000000-0000-0000-1385-0000000000a2";
  const sameOrgNonMember = "00000000-0000-0000-1385-0000000000a3";
  const viewer = "00000000-0000-0000-1385-0000000000a4";
  const wsA = "00000000-0000-0000-1385-00000000000a";
  const wsB = "00000000-0000-0000-1385-00000000000b";

  let runtime: ReturnType<typeof postgres>;
  let migrator: ReturnType<typeof postgres>;
  let lookA = "";
  let lookB = "";
  let f: FastifyInstance;
  const render = vi.fn(async (deck: { slides: { html: string }[] }) =>
    deck.slides.map((_, i) => Buffer.from(`png-${i + 1}`))
  );
  const store = new Map<string, Buffer>();
  const deps: LookPictureDeps = {
    canRender: () => true,
    render,
    getFile: async (p) => store.get(p) ?? null,
    putFile: async (p, b) => void store.set(p, b),
    deletePrefix: async () => undefined,
  };
  // Who the request is: `x-user` and `x-org` headers (the real authenticate is Clerk's).
  const who = new Map<string, { id: string; activeOrgId: string | null }>();

  beforeAll(async () => {
    runtime = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });
    migrator = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    const m = migrator;
    await m`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_r1385_a', 'R1385 A'),
        (${otherOrg}, 'clerk_r1385_b', 'R1385 B') ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${member}, 'r1385-member@rls.test', 'Member', 'clerk_r1385_member'),
        (${outsider}, 'r1385-out@rls.test', 'Out', 'clerk_r1385_out'),
        (${sameOrgNonMember}, 'r1385-org@rls.test', 'Org', 'clerk_r1385_org'),
        (${viewer}, 'r1385-viewer@rls.test', 'Viewer', 'clerk_r1385_viewer')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${wsA}, 'R1385 A', ${member}, ${orgId}), (${wsB}, 'R1385 B', ${outsider}, ${otherOrg})
      ON CONFLICT (id) DO NOTHING`;
    await m`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${wsA}, ${member}, 'owner'), (${wsA}, ${viewer}, 'viewer'), (${wsB}, ${outsider}, 'owner')
      ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = excluded.role`;
    const mdb = drizzle(migrator) as unknown as Database;
    const rec = { ...lookRecord("editorial")!, name: "Acme R1385" };
    lookA = (
      await saveWorkspaceLook(mdb, {
        workspaceId: wsA,
        rec,
        logo: null,
        sourceDocumentId: null,
        createdBy: member,
      })
    ).id;
    lookB = (
      await saveWorkspaceLook(mdb, {
        workspaceId: wsB,
        rec: { ...rec, name: "Other R1385" },
        logo: null,
        sourceDocumentId: null,
        createdBy: outsider,
      })
    ).id;

    who.set("member", { id: member, activeOrgId: orgId });
    who.set("viewer", { id: viewer, activeOrgId: orgId });
    who.set("outsider", { id: outsider, activeOrgId: otherOrg });
    who.set("outsider-no-org", { id: outsider, activeOrgId: null });
    who.set("same-org", { id: sameOrgNonMember, activeOrgId: orgId });
    // Claims the workspace's org as active though not in it (the active org is Clerk's; RLS's org path).
    who.set("outsider-claims-org", { id: outsider, activeOrgId: orgId });

    f = Fastify({ logger: false });
    f.decorate("db", drizzle(runtime) as unknown as Database);
    f.decorate("authenticate", async (request: FastifyRequest, reply: FastifyReply) => {
      const u = who.get(String(request.headers["x-user"] ?? ""));
      if (!u) {
        await reply.status(401).send({ error: "unauthorized" });
        return;
      }
      (request as unknown as { authUser: typeof u }).authUser = u;
    });
    await f.register(lookPicturesRoutes, { deps });
    await f.ready();
  });

  afterAll(async () => {
    await f?.close();
    const m = migrator;
    await m`DELETE FROM workspace_looks WHERE workspace_id IN (${wsA}, ${wsB})`;
    await m`DELETE FROM workspace_members WHERE workspace_id IN (${wsA}, ${wsB})`;
    await m`DELETE FROM workspaces WHERE id IN (${wsA}, ${wsB})`;
    await m`DELETE FROM users WHERE id IN (${member}, ${outsider}, ${sameOrgNonMember}, ${viewer})`;
    await m`DELETE FROM orgs WHERE id IN (${orgId}, ${otherOrg})`;
    await runtime?.end();
    await migrator?.end();
  });

  beforeEach(() => {
    resetLookPictures();
    store.clear();
    render.mockClear();
  });

  const get = (user: string | null, url: string) =>
    f.inject({ method: "GET", url, headers: user ? { "x-user": user } : {} });
  const pic = (id: string, n = 1) => `/documents/simpleslides/looks/${id}/pictures/${n}`;

  it("a member (owner) and a viewer of the workspace get the picture", async () => {
    const ok = await get("member", pic(lookA));
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toBe("png-1");
    expect((await get("viewer", pic(lookA, 3))).statusCode).toBe(200);
    expect(render).toHaveBeenCalledTimes(1);
  });

  it("a non-member of another org: 404, nothing drawn", async () => {
    for (const u of ["outsider", "outsider-no-org", "outsider-claims-org", "same-org"]) {
      const res = await get(u, pic(lookA));
      expect(res.statusCode, u).toBe(404);
      expect(res.json(), u).toEqual({ error: "look_not_found" });
    }
    expect(render).not.toHaveBeenCalled();
  });

  it("cached pictures are not served to a non-member either", async () => {
    expect((await get("member", pic(lookA))).statusCode).toBe(200);
    expect(store.size).toBe(3);
    const res = await get("outsider", pic(lookA));
    expect(res.statusCode).toBe(404);
  });

  it("a member of A cannot read B's Style; an unknown ws id is 404", async () => {
    expect((await get("member", pic(lookB))).statusCode).toBe(404);
    expect((await get("member", pic("ws-00000000-0000-4000-8000-000000000999"))).statusCode).toBe(
      404
    );
    expect(render).not.toHaveBeenCalled();
  });

  it("not signed in: 401 for Bench and workspace Styles", async () => {
    expect((await get(null, pic("classic"))).statusCode).toBe(401);
    expect((await get(null, pic(lookA))).statusCode).toBe(401);
  });

  it("path abuse in :id, :n and v never reaches the store key or the renderer", async () => {
    const bad = [
      "/documents/simpleslides/looks/..%2F..%2Fetc/pictures/1",
      "/documents/simpleslides/looks/%2e%2e/pictures/1",
      `/documents/simpleslides/looks/${lookA}%2F..%2F${lookB}/pictures/1`,
      `/documents/simpleslides/looks/${lookA.toUpperCase().replace("WS-", "ws-")}/pictures/1`,
      "/documents/simpleslides/looks/classic%00/pictures/1",
      "/documents/simpleslides/looks/classic/pictures/0",
      "/documents/simpleslides/looks/classic/pictures/%2e%2e",
    ];
    for (const url of bad) {
      const res = await get("member", url);
      expect(res.statusCode, url).toBe(404);
    }
    // One spelling per picture: no alias of picture 1.
    for (const n of ["1.0e0", "0x1", "01", "1.0", "%201"]) {
      const res = await get("member", `/documents/simpleslides/looks/classic/pictures/${n}`);
      expect(res.statusCode, n).toBe(404);
    }
    expect(render).not.toHaveBeenCalled();
    const v = await get("member", "/documents/simpleslides/looks/classic/pictures/1?v=../../x");
    expect(v.statusCode).toBe(200);
    expect(v.headers["cache-control"]).toBe("private, no-cache");
    expect(
      [...store.keys()].every((k) => k.startsWith("simpleslides/look-pictures/classic/"))
    ).toBe(true);
  });

  it("a deleted Style: 404 to its own member", async () => {
    expect((await get("member", pic(lookA))).statusCode).toBe(200);
    await migrator`DELETE FROM workspace_looks WHERE id = ${lookA.slice(3)}`;
    resetLookPictures();
    expect((await get("member", pic(lookA))).statusCode).toBe(404);
  });
});
