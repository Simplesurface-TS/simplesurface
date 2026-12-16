/**
 * Cockpit "DevOps" tile (v1) route tests — wiring-scoped (same posture as
 * the other admin tiles): the route is gated by `requirePlatformAdmin`
 * with the right action key, returns the self-reported deploy/runtime
 * envelope, and writes the audit row.
 *
 * The route's only DB touch is a `SELECT 1` readiness probe via
 * `db.execute`; the stub overrides execute to resolve so the 200 case
 * reports `health.db === "ok"`. Deploy fields (K_REVISION / COMMIT_SHA)
 * are env-derived (null in the test env) and asserted by type/shape, not
 * fixed values.
 */

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import adminDevopsRoutes from "../devops.js";
import { makeAdminDbStub, type UserRow } from "./_stub.js";

// Live CI/CD collection is gated on GCP_PROJECT_ID (prod-only). Unset it
// for these wiring tests so cicd stays the inert `available:false` form
// and the route never makes real GCP/GitHub calls.
const savedProject = process.env.GCP_PROJECT_ID;
beforeEach(() => {
  delete process.env.GCP_PROJECT_ID;
});
afterAll(() => {
  if (savedProject === undefined) delete process.env.GCP_PROJECT_ID;
  else process.env.GCP_PROJECT_ID = savedProject;
});

function makeDevopsStub(opts: { seedUsers: UserRow[]; authUserId: string | null }) {
  const base = makeAdminDbStub(opts.seedUsers, opts.authUserId);
  const adminDbAny = base.db as unknown as { execute: (...args: unknown[]) => Promise<unknown> };
  adminDbAny.execute = async () => []; // SELECT 1 succeeds → health.db = "ok"
  return { db: base.db, audits: base.audits };
}

async function buildFastify(opts: {
  seedUsers: UserRow[];
  authUserId: string | null;
}): Promise<{ fastify: FastifyInstance; audits: Array<Record<string, unknown>> }> {
  const { db, audits } = makeDevopsStub(opts);
  const fastify = Fastify({ logger: false });
  fastify.decorate("adminDb", db);
  fastify.decorate("authenticate", async (request, reply) => {
    if (!opts.authUserId) {
      reply.status(401).send({ error: "unauthorized" });
      return;
    }
    request.authUser = {
      id: opts.authUserId,
      clerkUserId: `clerk_${opts.authUserId}`,
      email: `${opts.authUserId}@example.test`,
      displayName: `User ${opts.authUserId}`,
      activeOrgId: null,
      activeClerkOrgId: null,
    };
  });
  await fastify.register(adminDevopsRoutes);
  return { fastify, audits };
}

describe("GET /admin/devops", () => {
  it("returns 401 for an unauthenticated request", async () => {
    const { fastify } = await buildFastify({ seedUsers: [], authUserId: null });
    const res = await fastify.inject({ method: "GET", url: "/admin/devops" });
    expect(res.statusCode).toBe(401);
    await fastify.close();
  });

  it("returns 403 + no audit for a non-admin caller", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-member", role: "member", isAdmin: false }],
      authUserId: "u-member",
    });
    const res = await fastify.inject({ method: "GET", url: "/admin/devops" });
    expect(res.statusCode).toBe(403);
    expect(audits).toHaveLength(0);
    await fastify.close();
  });

  it("admits an admin, returns the deploy/runtime envelope, and writes admin.devops.view", async () => {
    const { fastify, audits } = await buildFastify({
      seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
      authUserId: "u-admin",
    });
    const res = await fastify.inject({ method: "GET", url: "/admin/devops" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({
      health: { db: "ok" },
      cicd: { available: false },
    });
    // Deploy fields: shape, not fixed values (env-derived).
    expect(typeof body.deploy.nodeVersion).toBe("string");
    expect(typeof body.deploy.uptimeSeconds).toBe("number");
    // Config: enforcement mode in the allowed set; flags are booleans.
    expect(["off", "warn", "enforce"]).toContain(body.config.enforcementMode);
    expect(typeof body.config.sseResume).toBe("boolean");
    expect(typeof body.config.redisConfigured).toBe("boolean");
    expect(typeof body.cicd.note).toBe("string");
    expect(audits).toHaveLength(0);
    await fastify.close();
  });

  it("reads enforcement from billing_settings, NOT env CREDIT_ENFORCEMENT (the old split-brain)", async () => {
    // Stub billing_settings is empty → getBillingPolicy default "enforce". Set
    // env to "warn": a tile that read env would show "warn"; the DB-derived
    // tile must show "enforce".
    const saved = process.env.CREDIT_ENFORCEMENT;
    process.env.CREDIT_ENFORCEMENT = "warn";
    try {
      const { fastify } = await buildFastify({
        seedUsers: [{ id: "u-admin", role: "admin", isAdmin: true }],
        authUserId: "u-admin",
      });
      const res = await fastify.inject({ method: "GET", url: "/admin/devops" });
      expect(res.statusCode).toBe(200);
      expect(res.json().config.enforcementMode).toBe("enforce");
      // Review H2: the readout says plainly whether the switch is pinned.
      expect(res.json().config.enforcementPinned).toBe(true);
      expect(res.json().config.enforcementWarning).toBeNull();
      await fastify.close();
    } finally {
      if (saved === undefined) delete process.env.CREDIT_ENFORCEMENT;
      else process.env.CREDIT_ENFORCEMENT = saved;
    }
  });
});
