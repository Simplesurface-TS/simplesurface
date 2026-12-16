/**
 * GET /user/credits — org-truthful-billing (PR1) real-DB integration.
 *
 * Proves the two load-bearing facts of the fix:
 *   1. `/user/credits` resolves the SAME account the debit path resolves
 *      (`resolveBillingAccountId`) — an org member with an org-plan
 *      credit account sees the org pool, not a personal balance.
 *   2. The route never provisions a personal credit account for a member
 *      of a real (non-personal) org, even when neither an org nor a
 *      personal account exists yet. This is the regression that mattered:
 *      previously the hardcoded `ownerType: "user"` lookup would silently
 *      manufacture a personal trial account for such a caller.
 *   3. A genuine personal-org (solo) user is unaffected — still gets the
 *      lazy trial provision on first read.
 *
 * Gated by DATABASE_URL (+ SKIP_DB_TESTS opt-out), same as the other real-
 * DB integration tests in this codebase.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import userUsageRoutes from "../index.js";
import { creditAccounts } from "../../../db/schema.js";
import type { Database } from "../../../db/index.js";
import type { AuthUser } from "../../../plugins/clerk-auth.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("GET /user/credits — org-truthful billing resolution", () => {
  const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
  const migratorDb = drizzle(migrator) as unknown as Database;

  const suffix = Math.random().toString(36).slice(2, 10);

  // A real (non-personal) org WITH an org-plan credit account, and a
  // member of it.
  const orgUserId = randomUUID();
  const orgUserClerkId = `credits_org_user_${suffix}`;
  const realOrgId = randomUUID();
  const realOrgClerkId = `credits_real_org_${suffix}`;

  // A real (non-personal) org with NO credit account at all yet, and a
  // member of it — the exact shape of the regression (org context,
  // nothing to resolve).
  const orphanUserId = randomUUID();
  const orphanUserClerkId = `credits_orphan_user_${suffix}`;
  const orphanOrgId = randomUUID();
  const orphanOrgClerkId = `credits_orphan_org_${suffix}`;

  // A genuine personal-org (solo) user — must keep today's lazy-provision
  // behaviour.
  const soloUserId = randomUUID();
  const soloUserClerkId = `credits_solo_user_${suffix}`;
  const personalOrgId = randomUUID();
  const personalOrgClerkId = `credits_personal_org_${suffix}`;

  // Launch A-N5: the orphan org's admin (named on a member's screen) and a second, erased admin who must not be.
  const orphanAdminId = randomUUID();
  const orphanAdminClerkId = `credits_orphan_admin_${suffix}`;
  const erasedAdminId = randomUUID();
  const erasedAdminClerkId = `credits_erased_admin_${suffix}`;

  let orgAccountId = "";

  beforeAll(async () => {
    await migrator`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${orgUserId}, ${`${orgUserClerkId}@test.local`}, 'Org Member Test', ${orgUserClerkId})`;
    await migrator`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${orphanUserId}, ${`${orphanUserClerkId}@test.local`}, 'Orphan Org Member Test', ${orphanUserClerkId})`;
    await migrator`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${soloUserId}, ${`${soloUserClerkId}@test.local`}, 'Solo Test', ${soloUserClerkId})`;

    await migrator`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${orphanAdminId}, ${`${orphanAdminClerkId}@test.local`}, 'Joshua Soans', ${orphanAdminClerkId})`;
    await migrator`INSERT INTO users (id, email, name, clerk_user_id, deleted_at)
      VALUES (${erasedAdminId}, ${`${erasedAdminClerkId}@test.local`}, 'Gone Admin', ${erasedAdminClerkId}, NOW())`;
    await migrator`INSERT INTO orgs (id, clerk_org_id, name, plan, is_personal)
      VALUES (${realOrgId}, ${realOrgClerkId}, 'Real Org Test', 'org', false)`;
    await migrator`INSERT INTO orgs (id, clerk_org_id, name, plan, is_personal)
      VALUES (${orphanOrgId}, ${orphanOrgClerkId}, 'Orphan Org Test', 'org', false)`;
    await migrator`INSERT INTO orgs (id, clerk_org_id, name, plan, is_personal)
      VALUES (${personalOrgId}, ${personalOrgClerkId}, 'Solo Personal Org', 'individual', true)`;

    await migrator`INSERT INTO org_memberships (org_id, user_id, role) VALUES
      (${orphanOrgId}, ${orphanAdminId}, 'admin'),
      (${orphanOrgId}, ${erasedAdminId}, 'admin'),
      (${orphanOrgId}, ${orphanUserId}, 'member')`;

    const [acct] = await migratorDb
      .insert(creditAccounts)
      .values({
        ownerType: "org",
        ownerId: realOrgId,
        plan: "org",
        balanceCredits: 5000,
        bundleBalanceCredits: 5000,
      })
      .returning({ id: creditAccounts.id });
    orgAccountId = acct.id;
  });

  afterAll(async () => {
    await migrator`DELETE FROM credit_ledger WHERE account_id = ${orgAccountId}`;
    await migrator`DELETE FROM credit_accounts WHERE owner_id IN
      (${realOrgId}, ${orphanOrgId}, ${orgUserId}, ${orphanUserId}, ${soloUserId})`;
    await migrator`DELETE FROM org_memberships WHERE org_id = ${orphanOrgId}`;
    await migrator`DELETE FROM users WHERE id IN
      (${orgUserId}, ${orphanUserId}, ${soloUserId}, ${orphanAdminId}, ${erasedAdminId})`;
    await migrator`DELETE FROM orgs WHERE id IN (${realOrgId}, ${orphanOrgId}, ${personalOrgId})`;
    await migrator.end();
  });

  async function buildFastify(authUser: AuthUser): Promise<FastifyInstance> {
    const fastify = Fastify({ logger: false });
    fastify.decorate("adminDb", migratorDb as unknown as FastifyInstance["adminDb"]);
    fastify.decorate("authenticate", async (request) => {
      request.authUser = authUser;
    });
    await fastify.register(userUsageRoutes);
    return fastify;
  }

  it("resolves the ORG account for a member of a non-personal org with an org-plan credit account — same resolver as the debit path", async () => {
    const fastify = await buildFastify({
      id: orgUserId,
      clerkUserId: orgUserClerkId,
      email: `${orgUserClerkId}@test.local`,
      displayName: null,
      activeOrgId: realOrgId,
      activeClerkOrgId: realOrgClerkId,
    });

    const response = await fastify.inject({ method: "GET", url: "/user/credits" });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.provisioned).toBe(true);
    expect(body.scope).toBe("org");
    expect(body.balance).toBe(5000);

    // Never provisioned a personal account for this org member.
    const personalRows = await migratorDb
      .select({ id: creditAccounts.id })
      .from(creditAccounts)
      .where(eq(creditAccounts.ownerId, orgUserId));
    expect(personalRows).toHaveLength(0);

    await fastify.close();
  });

  it("does NOT provision a personal account for an org member with no org credit account yet (the regression that matters)", async () => {
    const fastify = await buildFastify({
      id: orphanUserId,
      clerkUserId: orphanUserClerkId,
      email: `${orphanUserClerkId}@test.local`,
      displayName: null,
      activeOrgId: orphanOrgId,
      activeClerkOrgId: orphanOrgClerkId,
    });

    const response = await fastify.inject({ method: "GET", url: "/user/credits" });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.provisioned).toBe(false);
    expect(body.scope).toBe("org");

    // The load-bearing assertion: NO credit_accounts row was manufactured
    // for this org member, personal or otherwise.
    const rows = await migratorDb
      .select({ id: creditAccounts.id })
      .from(creditAccounts)
      .where(eq(creditAccounts.ownerId, orphanUserId));
    expect(rows).toHaveLength(0);

    await fastify.close();
  });

  it("still provisions a personal trial account for a genuine personal-org (solo) user — no regression", async () => {
    const fastify = await buildFastify({
      id: soloUserId,
      clerkUserId: soloUserClerkId,
      email: `${soloUserClerkId}@test.local`,
      displayName: null,
      activeOrgId: personalOrgId,
      activeClerkOrgId: personalOrgClerkId,
    });

    const response = await fastify.inject({ method: "GET", url: "/user/credits" });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.provisioned).toBe(true);
    expect(body.scope).toBe("user");

    const rows = await migratorDb
      .select({ id: creditAccounts.id })
      .from(creditAccounts)
      .where(eq(creditAccounts.ownerId, soloUserId));
    expect(rows).toHaveLength(1);

    await fastify.close();
  });

  // ── Launch A-N5: who the caller is in their company ──────────────

  it("owner/admin view: a company with no shared balance yet says the caller is its admin (Billing shows the set-up step)", async () => {
    const fastify = await buildFastify({
      id: orphanAdminId,
      clerkUserId: orphanAdminClerkId,
      email: `${orphanAdminClerkId}@test.local`,
      displayName: "Joshua Soans",
      activeOrgId: orphanOrgId,
      activeClerkOrgId: orphanOrgClerkId,
      activeOrgRole: "admin",
    });

    const body = (await fastify.inject({ method: "GET", url: "/user/credits" })).json();
    expect(body.provisioned).toBe(false);
    expect(body.scope).toBe("org");
    expect(body.orgRole).toBe("admin");
    expect(body.orgName).toBe("Orphan Org Test");
    expect(body.orgAdmins).toEqual([]);

    // Nothing manufactured for the admin either: the set-up step is Add funds for the company.
    const rows = await migratorDb
      .select({ id: creditAccounts.id })
      .from(creditAccounts)
      .where(eq(creditAccounts.ownerId, orphanAdminId));
    expect(rows).toHaveLength(0);
    await fastify.close();
  });

  it("member view: names the company's admin by display name (erased accounts left out)", async () => {
    const fastify = await buildFastify({
      id: orphanUserId,
      clerkUserId: orphanUserClerkId,
      email: `${orphanUserClerkId}@test.local`,
      displayName: null,
      activeOrgId: orphanOrgId,
      activeClerkOrgId: orphanOrgClerkId,
      activeOrgRole: "member",
    });

    const body = (await fastify.inject({ method: "GET", url: "/user/credits" })).json();
    expect(body.provisioned).toBe(false);
    expect(body.scope).toBe("org");
    expect(body.orgRole).toBe("member");
    expect(body.orgAdmins).toEqual(["Joshua Soans"]);
    await fastify.close();
  });

  it("a company with a balance: the admin is told they can add funds (orgRole admin), the pool is shown", async () => {
    const fastify = await buildFastify({
      id: orgUserId,
      clerkUserId: orgUserClerkId,
      email: `${orgUserClerkId}@test.local`,
      displayName: null,
      activeOrgId: realOrgId,
      activeClerkOrgId: realOrgClerkId,
      activeOrgRole: "admin",
    });

    const body = (await fastify.inject({ method: "GET", url: "/user/credits" })).json();
    expect(body.provisioned).toBe(true);
    expect(body.scope).toBe("org");
    expect(body.balance).toBe(5000);
    expect(body.orgRole).toBe("admin");
    await fastify.close();
  });

  it("a personal workspace carries no company fields", async () => {
    const fastify = await buildFastify({
      id: soloUserId,
      clerkUserId: soloUserClerkId,
      email: `${soloUserClerkId}@test.local`,
      displayName: null,
      activeOrgId: personalOrgId,
      activeClerkOrgId: personalOrgClerkId,
      activeOrgRole: "admin",
    });

    const body = (await fastify.inject({ method: "GET", url: "/user/credits" })).json();
    expect(body.scope).toBe("user");
    expect(body.orgRole).toBeUndefined();
    expect(body.orgAdmins).toBeUndefined();
    // A solo user never sees team wording (CEO, 22 Oct): nothing here names a company for the UI to show.
    expect(body.orgName).toBeUndefined();
    expect(body.companyBalanceToSetUp).toBeUndefined();
    expect(body.personalBalance).toBeUndefined();
    await fastify.close();
  });

  // Staging smoke, 22 Oct (S3): an admin who pays personally while their company has no shared balance.
  it("an admin with a personal balance in a company without one: personal balance, plus the company to set up", async () => {
    await migrator`INSERT INTO credit_accounts (owner_type, owner_id, plan, balance_credits)
      VALUES ('user', ${orphanAdminId}, 'payg', 380)`;
    try {
      const asAdmin = await buildFastify({
        id: orphanAdminId,
        clerkUserId: orphanAdminClerkId,
        email: `${orphanAdminClerkId}@test.local`,
        displayName: "Joshua Soans",
        activeOrgId: orphanOrgId,
        activeClerkOrgId: orphanOrgClerkId,
        activeOrgRole: "admin",
      });
      const body = (await asAdmin.inject({ method: "GET", url: "/user/credits" })).json();
      expect(body).toMatchObject({ provisioned: true, scope: "user", balance: 380 });
      expect(body.companyBalanceToSetUp).toEqual({ orgName: "Orphan Org Test" });
      await asAdmin.close();

      // A member who pays personally is not asked to set the company up.
      const asMember = await buildFastify({
        id: orphanAdminId,
        clerkUserId: orphanAdminClerkId,
        email: `${orphanAdminClerkId}@test.local`,
        displayName: null,
        activeOrgId: orphanOrgId,
        activeClerkOrgId: orphanOrgClerkId,
        activeOrgRole: "member",
      });
      const memberBody = (await asMember.inject({ method: "GET", url: "/user/credits" })).json();
      expect(memberBody.companyBalanceToSetUp).toBeUndefined();
      await asMember.close();
    } finally {
      await migrator`DELETE FROM credit_accounts WHERE owner_type = 'user' AND owner_id = ${orphanAdminId}`;
    }
  });

  // Review of #910, SF-3: a personal balance above $0 is never hidden, even when the company's pool pays here.
  it("in a company's scope, the caller's own balance comes along (personalBalance)", async () => {
    await migrator`INSERT INTO credit_accounts (owner_type, owner_id, plan, balance_credits)
      VALUES ('user', ${orgUserId}, 'payg', 380)`;
    try {
      const fastify = await buildFastify({
        id: orgUserId,
        clerkUserId: orgUserClerkId,
        email: `${orgUserClerkId}@test.local`,
        displayName: null,
        activeOrgId: realOrgId,
        activeClerkOrgId: realOrgClerkId,
        activeOrgRole: "admin",
      });
      const body = (await fastify.inject({ method: "GET", url: "/user/credits" })).json();
      expect(body).toMatchObject({
        scope: "org",
        balance: 5000,
        balanceUsd: 500,
        personalBalance: 380,
        personalBalanceUsd: 38,
      });
      await fastify.close();
    } finally {
      await migrator`DELETE FROM credit_accounts WHERE owner_type = 'user' AND owner_id = ${orgUserId}`;
    }
  });

  // 11 Nov (staging): a solo analyst whose workspace org was never marked personal is not a company. Whatever the
  // org looks like (the placeholder named by its Clerk id, or the old bootstrap's "My workspace"), one person is
  // never offered a company balance, so they never end up with two.
  it("a solo analyst in a non-personal org is never offered a company balance", async () => {
    const shapes = [
      { clerkId: `org_placeholder_${suffix}`, name: null as string | null, plan: "individual" },
      { clerkId: `org_bootstrap_${suffix}`, name: "My workspace", plan: "team" },
    ];
    const ids: string[] = [];
    await migrator`INSERT INTO credit_accounts (owner_type, owner_id, plan, balance_credits)
      VALUES ('user', ${soloUserId}, 'payg', 3)
      ON CONFLICT DO NOTHING`;
    try {
      for (const shape of shapes) {
        const id = randomUUID();
        ids.push(id);
        await migrator`INSERT INTO orgs (id, clerk_org_id, name, plan, is_personal)
          VALUES (${id}, ${shape.clerkId}, ${shape.name ?? shape.clerkId}, ${shape.plan}, false)`;
        // Their own mirror row: the one person in it.
        await migrator`INSERT INTO org_memberships (org_id, user_id, role) VALUES (${id}, ${soloUserId}, 'admin')`;
        const fastify = await buildFastify({
          id: soloUserId,
          clerkUserId: soloUserClerkId,
          email: `${soloUserClerkId}@test.local`,
          displayName: null,
          activeOrgId: id,
          activeClerkOrgId: shape.clerkId,
          activeOrgRole: "admin",
        });
        const body = (await fastify.inject({ method: "GET", url: "/user/credits" })).json();
        expect(body.scope, shape.clerkId).toBe("user");
        expect(body.companyBalanceToSetUp, shape.clerkId).toBeUndefined();
        expect(body.orgRole, shape.clerkId).toBeUndefined();
        await fastify.close();
      }
    } finally {
      await migrator`DELETE FROM org_memberships WHERE org_id IN ${migrator(ids)}`;
      await migrator`DELETE FROM orgs WHERE id IN ${migrator(ids)}`;
    }
  });

  it("one person in a non-personal org with no balance at all gets the neutral shape, never a company to fund", async () => {
    const id = randomUUID();
    const clerkId = `org_lone_${suffix}`;
    await migrator`INSERT INTO orgs (id, clerk_org_id, name, plan, is_personal)
      VALUES (${id}, ${clerkId}, ${clerkId}, 'individual', false)`;
    try {
      const fastify = await buildFastify({
        id: orphanAdminId,
        clerkUserId: orphanAdminClerkId,
        email: `${orphanAdminClerkId}@test.local`,
        displayName: null,
        activeOrgId: id,
        activeClerkOrgId: clerkId,
        activeOrgRole: "admin",
      });
      const body = (await fastify.inject({ method: "GET", url: "/user/credits" })).json();
      expect(body).toMatchObject({ provisioned: false, scope: "user" });
      expect(body.orgRole).toBeUndefined();
      // And nothing is minted: the caller's org is not personal, so a company member is never billed personally.
      const rows = await migratorDb
        .select({ id: creditAccounts.id })
        .from(creditAccounts)
        .where(eq(creditAccounts.ownerId, orphanAdminId));
      expect(rows).toHaveLength(0);
      await fastify.close();
    } finally {
      await migrator`DELETE FROM orgs WHERE id = ${id}`;
    }
  });

  it("a solo analyst already paying from a 'company' pool: orgIsCompany false, so Billing shows one balance", async () => {
    const id = randomUUID();
    const clerkId = `org_solo_pool_${suffix}`;
    await migrator`INSERT INTO orgs (id, clerk_org_id, name, plan, is_personal)
      VALUES (${id}, ${clerkId}, ${clerkId}, 'individual', false)`;
    await migrator`INSERT INTO credit_accounts (owner_type, owner_id, plan, balance_credits, topup_balance_credits)
      VALUES ('org', ${id}, 'org', 100, 100)`;
    try {
      const fastify = await buildFastify({
        id: orphanAdminId,
        clerkUserId: orphanAdminClerkId,
        email: `${orphanAdminClerkId}@test.local`,
        displayName: null,
        activeOrgId: id,
        activeClerkOrgId: clerkId,
        activeOrgRole: "admin",
      });
      const body = (await fastify.inject({ method: "GET", url: "/user/credits" })).json();
      expect(body).toMatchObject({ scope: "org", orgIsCompany: false });
      await fastify.close();
    } finally {
      await migrator`DELETE FROM credit_accounts WHERE owner_type = 'org' AND owner_id = ${id}`;
      await migrator`DELETE FROM orgs WHERE id = ${id}`;
    }
  });

  it("a real company (two or more people) is still offered its shared balance, and says so", async () => {
    // The orphan org: an admin and a member in the mirror (plus an erased admin, who doesn't count).
    await migrator`INSERT INTO credit_accounts (owner_type, owner_id, plan, balance_credits)
      VALUES ('user', ${orphanAdminId}, 'payg', 10)`;
    try {
      const fastify = await buildFastify({
        id: orphanAdminId,
        clerkUserId: orphanAdminClerkId,
        email: `${orphanAdminClerkId}@test.local`,
        displayName: null,
        activeOrgId: orphanOrgId,
        activeClerkOrgId: orphanOrgClerkId,
        activeOrgRole: "admin",
      });
      const body = (await fastify.inject({ method: "GET", url: "/user/credits" })).json();
      expect(body.companyBalanceToSetUp).toEqual({ orgName: "Orphan Org Test" });
      await fastify.close();
    } finally {
      await migrator`DELETE FROM credit_accounts WHERE owner_type = 'user' AND owner_id = ${orphanAdminId}`;
    }
  });

  it("a company pool's own people see orgIsCompany true (the personal-balance line stays)", async () => {
    // Real Org: its member owns a workspace there, and so does a colleague.
    const ws1 = randomUUID();
    const ws2 = randomUUID();
    await migrator`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
      (${ws1}, 'A', ${orgUserId}, ${realOrgId}), (${ws2}, 'B', ${orphanUserId}, ${realOrgId})`;
    try {
      const fastify = await buildFastify({
        id: orgUserId,
        clerkUserId: orgUserClerkId,
        email: `${orgUserClerkId}@test.local`,
        displayName: null,
        activeOrgId: realOrgId,
        activeClerkOrgId: realOrgClerkId,
        activeOrgRole: "admin",
      });
      const body = (await fastify.inject({ method: "GET", url: "/user/credits" })).json();
      expect(body).toMatchObject({ scope: "org", orgIsCompany: true });
      await fastify.close();
    } finally {
      await migrator`DELETE FROM workspace_members WHERE workspace_id IN (${ws1}, ${ws2})`;
      await migrator`DELETE FROM workspaces WHERE id IN (${ws1}, ${ws2})`;
    }
  });
});
