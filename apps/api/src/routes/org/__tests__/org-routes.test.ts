/**
 * Org Console API — real-DB integration test (PR2).
 *
 * Covers the visibility rules and data correctness the brief singles
 * out as load-bearing:
 *   - per-member month-to-date attribution is correct across a pool
 *     with several spenders;
 *   - a member with no cap is reported as pooled (null), not zero;
 *   - setting and clearing a cap round-trips;
 *   - a non-admin member cannot read another member's figures and
 *     cannot set a cap — THE ONE THAT MATTERS;
 *   - a personal-org user gets no console (404, not an empty page).
 *
 * Gated by DATABASE_URL (+ SKIP_DB_TESTS opt-out), same as the other
 * real-DB integration tests in this codebase.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Fastify, { type FastifyError, type FastifyInstance } from "fastify";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import orgRoutes from "../index.js";
import { creditAccounts } from "../../../db/schema.js";
import type { Database } from "../../../db/index.js";
import type { AuthUser } from "../../../plugins/clerk-auth.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("Org Console API — /org/*", () => {
  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const migratorDb = drizzle(migrator) as unknown as Database;

  const suffix = Math.random().toString(36).slice(2, 10);

  const orgId = randomUUID();
  const orgClerkId = `org_console_org_${suffix}`;
  const adminUserId = randomUUID();
  const adminClerkId = `org_console_admin_${suffix}`;
  const memberUserId = randomUUID();
  const memberClerkId = `org_console_member_${suffix}`;
  const member2UserId = randomUUID();
  const member2ClerkId = `org_console_member2_${suffix}`;

  const personalOrgId = randomUUID();
  const personalOrgClerkId = `org_console_personal_org_${suffix}`;
  const personalUserId = randomUUID();
  const personalClerkId = `org_console_personal_user_${suffix}`;

  let orgAccountId = "";

  beforeAll(async () => {
    await migrator`INSERT INTO users (id, email, name, clerk_user_id) VALUES
      (${adminUserId}, ${`${adminClerkId}@test.local`}, 'Org Admin Test', ${adminClerkId}),
      (${memberUserId}, ${`${memberClerkId}@test.local`}, 'Org Member Test', ${memberClerkId}),
      (${member2UserId}, ${`${member2ClerkId}@test.local`}, 'Org Member Two Test', ${member2ClerkId}),
      (${personalUserId}, ${`${personalClerkId}@test.local`}, 'Personal Org Test', ${personalClerkId})`;

    await migrator`INSERT INTO orgs (id, clerk_org_id, name, plan, is_personal) VALUES
      (${orgId}, ${orgClerkId}, 'Org Console Test Org', 'org', false),
      (${personalOrgId}, ${personalOrgClerkId}, 'Personal Org Test Org', 'individual', true)`;

    await migrator`INSERT INTO org_memberships (org_id, user_id, role) VALUES
      (${orgId}, ${adminUserId}, 'admin'),
      (${orgId}, ${memberUserId}, 'member'),
      (${orgId}, ${member2UserId}, 'member')`;

    const [acct] = await migratorDb
      .insert(creditAccounts)
      .values({
        ownerType: "org",
        ownerId: orgId,
        plan: "org",
        balanceCredits: 10000,
        bundleBalanceCredits: 10000,
      })
      .returning({ id: creditAccounts.id });
    orgAccountId = acct.id;

    // Several spenders this cycle: admin spent 150, member spent 200,
    // member2 spent nothing (tests both multi-spender attribution AND
    // "no debits this cycle" reads as 0, distinct from "no cap" -> null).
    await migrator`INSERT INTO credit_ledger (account_id, kind, credits, balance_after, spent_by_user_id, created_at) VALUES
      (${orgAccountId}, 'debit', -100, 9900, ${adminUserId}, NOW()),
      (${orgAccountId}, 'debit', -50, 9850, ${adminUserId}, NOW()),
      (${orgAccountId}, 'debit', -200, 9650, ${memberUserId}, NOW())`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM credit_ledger WHERE account_id = ${orgAccountId}`;
    await migrator`DELETE FROM org_seat_caps WHERE org_id = ${orgId}`;
    await migrator`DELETE FROM credit_accounts WHERE owner_id = ${orgId}`;
    await migrator`DELETE FROM org_memberships WHERE org_id = ${orgId}`;
    await migrator`DELETE FROM users WHERE id IN
      (${adminUserId}, ${memberUserId}, ${member2UserId}, ${personalUserId})`;
    await migrator`DELETE FROM orgs WHERE id IN (${orgId}, ${personalOrgId})`;
    await migrator.end();
  });

  async function buildFastify(authUser: AuthUser): Promise<FastifyInstance> {
    const fastify = Fastify({ logger: false });
    fastify.decorate("adminDb", migratorDb as unknown as FastifyInstance["adminDb"]);
    fastify.decorate("authenticate", async (request) => {
      request.authUser = authUser;
    });
    // Fix-round §0 secondary defect (SPRINTER-BRIEF-ORG-CEILINGS-FIX.md):
    // this bare test instance has none of server.ts's global error
    // handler or request logging (`logger: false`, no
    // `setErrorHandler`), so a route that throws fell back to
    // Fastify's own defaults and the cause never reached CI's log —
    // the exact thing that made the three real §0 500s expensive to
    // diagnose. Surfacing it here, in the harness every org-route test
    // shares, is the one place that fixes it for all of them at once
    // rather than adding a try/catch per test.
    fastify.setErrorHandler((error: FastifyError, _request, reply) => {
      console.error("[org-routes.test.ts] unhandled route error:", error);
      reply
        .status(error.statusCode ?? 500)
        .send({ error: "internal_error", message: error.message });
    });
    await fastify.register(orgRoutes);
    return fastify;
  }

  const asAdmin: AuthUser = {
    id: adminUserId,
    clerkUserId: adminClerkId,
    email: `${adminClerkId}@test.local`,
    displayName: null,
    activeOrgId: orgId,
    activeClerkOrgId: orgClerkId,
    activeOrgRole: "admin",
  };
  const asMember: AuthUser = {
    id: memberUserId,
    clerkUserId: memberClerkId,
    email: `${memberClerkId}@test.local`,
    displayName: null,
    activeOrgId: orgId,
    activeClerkOrgId: orgClerkId,
    activeOrgRole: "member",
  };
  const asPersonal: AuthUser = {
    id: personalUserId,
    clerkUserId: personalClerkId,
    email: `${personalClerkId}@test.local`,
    displayName: null,
    activeOrgId: personalOrgId,
    activeClerkOrgId: personalOrgClerkId,
    activeOrgRole: null,
  };

  it("GET /org/members — per-member month-to-date attribution correct across several spenders, no cap reads as pooled (null)", async () => {
    const fastify = await buildFastify(asAdmin);
    const response = await fastify.inject({ method: "GET", url: "/org/members" });
    expect(response.statusCode).toBe(200);
    const { members } = response.json() as {
      members: Array<{
        userId: string;
        creditsUsedThisMonth: number;
        monthlyCap: number | null;
      }>;
    };

    const admin = members.find((m) => m.userId === adminUserId);
    const member = members.find((m) => m.userId === memberUserId);
    const member2 = members.find((m) => m.userId === member2UserId);

    expect(admin?.creditsUsedThisMonth).toBe(150);
    expect(member?.creditsUsedThisMonth).toBe(200);
    expect(member2?.creditsUsedThisMonth).toBe(0);
    // No cap has ever been set for any of these members — pooled, not 0.
    expect(admin?.monthlyCap).toBeNull();
    expect(member?.monthlyCap).toBeNull();
    expect(member2?.monthlyCap).toBeNull();

    await fastify.close();
  });

  it("PUT /org/members/:userId/cap — setting and clearing a cap round-trips", async () => {
    const fastify = await buildFastify(asAdmin);

    const setResp = await fastify.inject({
      method: "PUT",
      url: `/org/members/${member2UserId}/cap`,
      payload: { monthlyCap: 300 },
    });
    expect(setResp.statusCode).toBe(200);
    expect(setResp.json().monthlyCap).toBe(300);

    const listResp = await fastify.inject({ method: "GET", url: "/org/members" });
    const { members } = listResp.json() as {
      members: Array<{ userId: string; monthlyCap: number | null }>;
    };
    expect(members.find((m) => m.userId === member2UserId)?.monthlyCap).toBe(300);

    const clearResp = await fastify.inject({
      method: "PUT",
      url: `/org/members/${member2UserId}/cap`,
      payload: { monthlyCap: null },
    });
    expect(clearResp.statusCode).toBe(200);
    expect(clearResp.json().monthlyCap).toBeNull();

    const listAfterClear = await fastify.inject({ method: "GET", url: "/org/members" });
    const after = (
      listAfterClear.json() as { members: Array<{ userId: string; monthlyCap: number | null }> }
    ).members;
    // Cleared -> back to pooled (null), never a stale 0.
    expect(after.find((m) => m.userId === member2UserId)?.monthlyCap).toBeNull();

    await fastify.close();
  });

  it("a non-admin member cannot read another member's figures (403, not a filtered 200)", async () => {
    const fastify = await buildFastify(asMember);
    const response = await fastify.inject({ method: "GET", url: "/org/members" });
    expect(response.statusCode).toBe(403);
    await fastify.close();
  });

  it("a non-admin member cannot set a cap for anyone, including themselves", async () => {
    const fastify = await buildFastify(asMember);
    const response = await fastify.inject({
      method: "PUT",
      url: `/org/members/${memberUserId}/cap`,
      payload: { monthlyCap: 100 },
    });
    expect(response.statusCode).toBe(403);
    await fastify.close();
  });

  it("GET /org/me — a non-admin member reads only their own figures, safely", async () => {
    const fastify = await buildFastify(asMember);
    const response = await fastify.inject({ method: "GET", url: "/org/me" });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.creditsUsedThisMonth).toBe(200);
    expect(body.monthlyCap).toBeNull();
    expect(body.poolBalance).toBeGreaterThan(0);
    await fastify.close();
  });

  it("GET /org/summary — available to a plain member, not just admin (aggregate figures only)", async () => {
    const fastify = await buildFastify(asMember);
    const response = await fastify.inject({ method: "GET", url: "/org/summary" });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.role).toBe("member");
    expect(body.seatsUsed).toBe(3);
    expect(body.monthToDateSpend).toBe(350);
    // Launch A-N5: the pool exists; a member is told which admin to ask.
    expect(body.poolSetUp).toBe(true);
    expect(body.admins).toEqual(["Org Admin Test"]);
    await fastify.close();
  });

  it("GET /org/summary — an admin of a company with no shared balance yet sees poolSetUp false (launch A-N5)", async () => {
    const bareOrgId = randomUUID();
    await migrator`INSERT INTO orgs (id, clerk_org_id, name, plan, is_personal)
      VALUES (${bareOrgId}, ${`org_console_bare_${suffix}`}, 'Bare Co', 'team', false)`;
    // A colleague who has worked there (owns a workspace in it): a real company, though the mirror is empty.
    const bareWs = randomUUID();
    await migrator`INSERT INTO workspaces (id, name, owner_id, org_id)
      VALUES (${bareWs}, 'Colleague', ${memberUserId}, ${bareOrgId})`;
    try {
      const fastify = await buildFastify({ ...asAdmin, activeOrgId: bareOrgId });
      const body = (await fastify.inject({ method: "GET", url: "/org/summary" })).json();
      expect(body.role).toBe("admin");
      expect(body.poolBalance).toBe(0);
      expect(body.poolSetUp).toBe(false);
      expect(body.admins).toEqual([]);
      // Staging smoke P5: no membership rows reached the mirror, but the admin looking at it is a seat.
      expect(body.seatsUsed).toBe(1);
      await fastify.close();
    } finally {
      await migrator`DELETE FROM workspace_members WHERE workspace_id = ${bareWs}`;
      await migrator`DELETE FROM workspaces WHERE id = ${bareWs}`;
      await migrator`DELETE FROM orgs WHERE id = ${bareOrgId}`;
    }
  });

  // 11 Nov: one person in a non-personal org is a solo analyst, not a company: no console, no company balance to
  // set up (staging showed "Set up your company's balance" to a solo analyst, who then had two balances).
  it("GET /org/summary — one person in a non-personal org with no pool sees no console (404)", async () => {
    const soloOrgId = randomUUID();
    await migrator`INSERT INTO orgs (id, clerk_org_id, name, plan, is_personal)
      VALUES (${soloOrgId}, ${`org_console_solo_${suffix}`}, 'My workspace', 'team', false)`;
    await migrator`INSERT INTO org_memberships (org_id, user_id, role) VALUES (${soloOrgId}, ${adminUserId}, 'admin')`;
    try {
      const fastify = await buildFastify({ ...asAdmin, activeOrgId: soloOrgId });
      const res = await fastify.inject({ method: "GET", url: "/org/summary" });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "no_organization" });
      await fastify.close();
    } finally {
      await migrator`DELETE FROM org_memberships WHERE org_id = ${soloOrgId}`;
      await migrator`DELETE FROM orgs WHERE id = ${soloOrgId}`;
    }
  });

  it("GET /org/summary — an org still named by its Clerk id (placeholder) has no name to show", async () => {
    const placeholderOrgId = randomUUID();
    const clerkId = `org_placeholder${suffix}`;
    await migrator`INSERT INTO orgs (id, clerk_org_id, name, plan, is_personal)
      VALUES (${placeholderOrgId}, ${clerkId}, ${clerkId}, 'team', false)`;
    // A colleague in it, so it is a company (one person alone would get no console at all).
    await migrator`INSERT INTO org_memberships (org_id, user_id, role)
      VALUES (${placeholderOrgId}, ${memberUserId}, 'member')`;
    try {
      const fastify = await buildFastify({ ...asAdmin, activeOrgId: placeholderOrgId });
      const body = (await fastify.inject({ method: "GET", url: "/org/summary" })).json();
      expect(body.orgName).toBe("");
      await fastify.close();
    } finally {
      await migrator`DELETE FROM org_memberships WHERE org_id = ${placeholderOrgId}`;
      await migrator`DELETE FROM orgs WHERE id = ${placeholderOrgId}`;
    }
  });

  it("a personal-org user gets no console — 404, not an empty page", async () => {
    const fastify = await buildFastify(asPersonal);
    const summary = await fastify.inject({ method: "GET", url: "/org/summary" });
    expect(summary.statusCode).toBe(404);
    const members = await fastify.inject({ method: "GET", url: "/org/members" });
    expect(members.statusCode).toBe(404);
    await fastify.close();
  });
});
