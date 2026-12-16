/**
 * Launch A-N5 — the solo sign-up path, on a real database.
 *
 * A new analyst lands on the dashboard with no org. POST /user/personal-org makes their workspace org on the server,
 * marked personal at the source, and provisions the personal pay-as-you-go account with its $2 starting balance.
 * From the first minute, GET /user/credits then answers with a personal balance (never the company "isn't set up
 * yet" state the audit saw), and the Clerk webhook cannot undo it: its created event fills in a placeholder row
 * rather than leaving it non-personal.
 *
 * Gated by DATABASE_URL (+ SKIP_DB_TESTS opt-out), like the other real-DB tests.
 */
import "dotenv/config";
import { afterAll, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import personalOrgRoutes, {
  MAX_ORG_NAME,
  type ClerkMembershipRef,
  type PersonalOrgClerk,
} from "../personal-org.js";
import userUsageRoutes from "../../user-usage/index.js";
import { handleClerkEvent } from "../../webhooks/clerk.js";
import { creditAccounts, creditLedger, orgs } from "../../../db/schema.js";
import type { Database } from "../../../db/index.js";
import type { AuthUser } from "../../../plugins/clerk-auth.js";
import { provisionAccount } from "../../../lib/credits/provisioning.js";
import { isUniqueViolation } from "../../../db/pg-error.js";
import { STARTING_BALANCE_CREDITS } from "../../../lib/credits/burn-table.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)(
  "POST /user/personal-org — solo sign-up is personal from the first minute",
  () => {
    const migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
    const migratorDb = drizzle(migrator) as unknown as Database;
    const suffix = Math.random().toString(36).slice(2, 10);

    const userIds: string[] = [];
    const clerkOrgIds: string[] = [];

    async function makeUser(label: string): Promise<AuthUser> {
      const id = randomUUID();
      const clerkUserId = `personal_org_${label}_${suffix}`;
      userIds.push(id);
      await migrator`INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${id}, ${`${clerkUserId}@test.local`}, 'Solo Analyst', ${clerkUserId})`;
      return {
        id,
        clerkUserId,
        email: `${clerkUserId}@test.local`,
        displayName: "Solo Analyst",
        activeOrgId: null,
        activeClerkOrgId: null,
      };
    }

    /** Clerk with the given memberships. Its list never shows an org it makes (Clerk may lag): only our rows can. */
    function fakeClerk(memberships: ClerkMembershipRef[] = [], createDelayMs = 0) {
      const created: Array<{ clerkUserId: string; name: string }> = [];
      const clerk: PersonalOrgClerk = {
        listMemberships: vi.fn(async () => memberships),
        createPersonalOrg: vi.fn(async (args) => {
          if (createDelayMs) await new Promise((r) => setTimeout(r, createDelayMs));
          created.push(args);
          const id = `org_personal_${suffix}_${created.length}_${Math.random().toString(36).slice(2, 6)}`;
          clerkOrgIds.push(id);
          return { id, name: args.name };
        }),
      };
      return { clerk, created };
    }

    async function buildFastify(
      authUser: AuthUser,
      clerk?: PersonalOrgClerk,
      adminDb = migratorDb
    ) {
      const fastify = Fastify({ logger: false });
      fastify.decorate("db", adminDb as unknown as FastifyInstance["db"]);
      fastify.decorate("adminDb", adminDb as unknown as FastifyInstance["adminDb"]);
      fastify.decorate("authenticate", async (request) => {
        request.authUser = authUser;
      });
      // Mirrors plugins/db.ts: the personal account is provisioned on the BYPASSRLS handle.
      // Exactly as plugins/db.ts: a racing create (two tabs) raises 23505, which is swallowed.
      fastify.decorate("ensureUserBillingAccount", async (userId: string) => {
        try {
          await provisionAccount(adminDb, { ownerType: "user", ownerId: userId });
        } catch (err) {
          if (!isUniqueViolation(err)) throw err;
        }
      });
      fastify.decorate("orgAdminNames", async () => []);
      await fastify.register(personalOrgRoutes, clerk ? { clerk } : {});
      await fastify.register(userUsageRoutes);
      return fastify;
    }

    afterAll(async () => {
      for (const userId of userIds) {
        await migrator`DELETE FROM credit_ledger WHERE account_id IN
        (SELECT id FROM credit_accounts WHERE owner_type = 'user' AND owner_id = ${userId})`;
        await migrator`DELETE FROM credit_accounts WHERE owner_type = 'user' AND owner_id = ${userId}`;
        await migrator`DELETE FROM users WHERE id = ${userId}`;
      }
      for (const clerkOrgId of clerkOrgIds) {
        await migrator`DELETE FROM orgs WHERE clerk_org_id = ${clerkOrgId}`;
      }
      await migrator.end();
    });

    it("makes a personal org and the $2 pay-as-you-go balance; Billing then shows a personal balance", async () => {
      const user = await makeUser("new");
      const { clerk, created } = fakeClerk();
      const fastify = await buildFastify(user, clerk);

      const res = await fastify.inject({
        method: "POST",
        url: "/user/personal-org",
        payload: { name: "Solo's workspace" },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.created).toBe(true);
      expect(created).toEqual([{ clerkUserId: user.clerkUserId, name: "Solo's workspace" }]);

      // Our org row: personal before the browser ever switches to it.
      const [orgRow] = await migratorDb
        .select({ id: orgs.id, name: orgs.name, isPersonal: orgs.isPersonal, plan: orgs.plan })
        .from(orgs)
        .where(eq(orgs.clerkOrgId, body.orgId));
      expect(orgRow).toMatchObject({
        name: "Solo's workspace",
        isPersonal: true,
        plan: "individual",
      });

      // The personal pay-as-you-go account, with the starting balance, already there.
      const [account] = await migratorDb
        .select({
          id: creditAccounts.id,
          plan: creditAccounts.plan,
          balance: creditAccounts.balanceCredits,
          trialEndsAt: creditAccounts.trialEndsAt,
        })
        .from(creditAccounts)
        .where(and(eq(creditAccounts.ownerType, "user"), eq(creditAccounts.ownerId, user.id)));
      expect(account).toMatchObject({
        plan: "payg",
        balance: STARTING_BALANCE_CREDITS,
        trialEndsAt: null,
      });
      const ledger = await migratorDb
        .select({ description: creditLedger.description })
        .from(creditLedger)
        .where(eq(creditLedger.accountId, account!.id));
      expect(ledger.map((r) => r.description)).toEqual(["Starting balance"]);
      await fastify.close();

      // The first Billing read in that org: a personal balance with Add funds, never "your company pays".
      const signedIn = await buildFastify(
        { ...user, activeOrgId: orgRow!.id, activeClerkOrgId: body.orgId, activeOrgRole: "admin" },
        clerk
      );
      const credits = (await signedIn.inject({ method: "GET", url: "/user/credits" })).json();
      expect(credits.provisioned).toBe(true);
      expect(credits.scope).toBe("user");
      expect(credits.balance).toBe(STARTING_BALANCE_CREDITS);
      expect(credits.orgRole).toBeUndefined();
      await signedIn.close();
    });

    it("is idempotent: an existing personal org is returned, and a placeholder row for it is marked personal", async () => {
      const user = await makeUser("again");
      const clerkOrgId = `org_existing_personal_${suffix}`;
      clerkOrgIds.push(clerkOrgId);
      // The auth plugin's first-request placeholder: name = the Clerk id, not personal.
      await migrator`INSERT INTO orgs (clerk_org_id, name) VALUES (${clerkOrgId}, ${clerkOrgId})`;
      const { clerk, created } = fakeClerk([
        {
          id: clerkOrgId,
          name: "Again's workspace",
          isPersonal: true,
          role: "org:admin",
          createdBy: user.clerkUserId,
        },
      ]);
      const fastify = await buildFastify(user, clerk);

      const res = await fastify.inject({ method: "POST", url: "/user/personal-org", payload: {} });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ orgId: clerkOrgId, created: false });
      expect(created).toHaveLength(0);

      const [orgRow] = await migratorDb
        .select({ name: orgs.name, isPersonal: orgs.isPersonal })
        .from(orgs)
        .where(eq(orgs.clerkOrgId, clerkOrgId));
      expect(orgRow).toEqual({ name: "Again's workspace", isPersonal: true });

      // A second call changes nothing and makes nothing.
      const again = await fastify.inject({
        method: "POST",
        url: "/user/personal-org",
        payload: {},
      });
      expect(again.json()).toMatchObject({ orgId: clerkOrgId, created: false });
      const accounts = await migratorDb
        .select({ id: creditAccounts.id })
        .from(creditAccounts)
        .where(and(eq(creditAccounts.ownerType, "user"), eq(creditAccounts.ownerId, user.id)));
      expect(accounts).toHaveLength(1);
      await fastify.close();
    });

    it("answers 503 (never a browser-made company org) when the server has no Clerk key", async () => {
      const user = await makeUser("nokey");
      const fastify = await buildFastify(user);
      const saved = process.env.CLERK_SECRET_KEY;
      delete process.env.CLERK_SECRET_KEY;
      const res = await fastify.inject({ method: "POST", url: "/user/personal-org", payload: {} });
      if (saved !== undefined) process.env.CLERK_SECRET_KEY = saved;
      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual({ error: "personal_org_unavailable" });
      await fastify.close();
    });

    it("the Clerk created event fills in a placeholder row as personal, and never rewrites a real org", async () => {
      const placeholderId = `org_placeholder_${suffix}`;
      const realId = `org_real_company_${suffix}`;
      clerkOrgIds.push(placeholderId, realId);
      await migrator`INSERT INTO orgs (clerk_org_id, name) VALUES (${placeholderId}, ${placeholderId})`;
      await migrator`INSERT INTO orgs (clerk_org_id, name, plan, is_personal)
      VALUES (${realId}, 'Acme Research', 'team', false)`;
      const fastify = Fastify({ logger: false });
      fastify.decorate("db", migratorDb as unknown as FastifyInstance["db"]);
      fastify.decorate("adminDb", migratorDb as unknown as FastifyInstance["adminDb"]);

      for (const id of [placeholderId, realId]) {
        await handleClerkEvent(fastify, {
          type: "organization.created",
          data: {
            id,
            name: "Solo's workspace",
            slug: null,
            public_metadata: { is_personal: true },
          },
        } as never);
      }

      const rows = await migratorDb
        .select({ clerkOrgId: orgs.clerkOrgId, name: orgs.name, isPersonal: orgs.isPersonal })
        .from(orgs)
        .where(eq(orgs.clerkOrgId, placeholderId));
      expect(rows[0]).toMatchObject({ name: "Solo's workspace", isPersonal: true });
      const [real] = await migratorDb
        .select({ name: orgs.name, isPersonal: orgs.isPersonal })
        .from(orgs)
        .where(eq(orgs.clerkOrgId, realId));
      expect(real).toEqual({ name: "Acme Research", isPersonal: false });
      await fastify.close();
    });

    // 11 Nov: the sign-up org stays personal. A Clerk update that carries no `is_personal` (a rename, say) never makes
    // a solo analyst "a company" again, so they are never offered a company balance and never get a second one.
    it("the sign-up org stays personal through a Clerk update without metadata; no company is ever offered", async () => {
      const user = await makeUser("stays");
      const { clerk } = fakeClerk();
      const fastify = await buildFastify(user, clerk);
      const made = (
        await fastify.inject({
          method: "POST",
          url: "/user/personal-org",
          payload: { name: "Stays personal" },
        })
      ).json();
      expect(made.created).toBe(true);

      await handleClerkEvent(fastify, {
        type: "organization.updated",
        data: { id: made.orgId, name: "Renamed workspace", slug: null, public_metadata: {} },
      } as never);
      const [row] = await migratorDb
        .select({ id: orgs.id, name: orgs.name, isPersonal: orgs.isPersonal })
        .from(orgs)
        .where(eq(orgs.clerkOrgId, made.orgId));
      expect(row).toMatchObject({ name: "Renamed workspace", isPersonal: true });

      const billing = await buildFastify(
        { ...user, activeOrgId: row!.id, activeClerkOrgId: made.orgId, activeOrgRole: "admin" },
        clerk
      );
      const credits = (await billing.inject({ method: "GET", url: "/user/credits" })).json();
      expect(credits.scope).toBe("user");
      expect(credits.provisioned).toBe(true);
      expect(credits.companyBalanceToSetUp).toBeUndefined();
      expect(credits.orgRole).toBeUndefined();
      await billing.close();
      await fastify.close();
    });

    // ── Review S1: a company member never gets a personal org or balance ──

    it("S1: an invited member who lands with no active org is sent to their company; nothing is made or granted", async () => {
      const user = await makeUser("invited");
      const companyClerkId = `org_company_${suffix}`;
      const { clerk, created } = fakeClerk([
        {
          id: companyClerkId,
          name: "Acme Research",
          isPersonal: false,
          role: "org:member",
          createdBy: "someone_else",
        },
      ]);
      const fastify = await buildFastify(user, clerk);
      const res = await fastify.inject({
        method: "POST",
        url: "/user/personal-org",
        payload: { name: "Mine" },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        orgId: companyClerkId,
        name: "Acme Research",
        kind: "company",
        created: false,
      });
      expect(created).toHaveLength(0);
      const accounts = await migrator`SELECT id FROM credit_accounts WHERE owner_id = ${user.id}`;
      expect(accounts).toHaveLength(0);
      await fastify.close();
    });

    it("S1: a company membership in our own rows is enough (even when Clerk's list says nothing)", async () => {
      const user = await makeUser("mirror");
      const companyClerkId = `org_mirror_company_${suffix}`;
      clerkOrgIds.push(companyClerkId);
      const [org] = await migrator`INSERT INTO orgs (clerk_org_id, name, plan, is_personal)
        VALUES (${companyClerkId}, 'Mirror Co', 'team', false) RETURNING id`;
      await migrator`INSERT INTO org_memberships (org_id, user_id, role) VALUES (${org!.id}, ${user.id}, 'member')`;
      const { clerk, created } = fakeClerk([]);
      const fastify = await buildFastify(user, clerk);
      const body = (
        await fastify.inject({ method: "POST", url: "/user/personal-org", payload: {} })
      ).json();
      expect(body).toMatchObject({ orgId: companyClerkId, kind: "company", created: false });
      expect(created).toHaveLength(0);
      expect(clerk.listMemberships).not.toHaveBeenCalled();
      await fastify.close();
    });

    it("N4: someone else's personal org the user was added to is not theirs; a new one is made", async () => {
      const user = await makeUser("guest");
      const { clerk, created } = fakeClerk([
        {
          id: `org_other_personal_${suffix}`,
          name: "Other's workspace",
          isPersonal: true,
          role: "org:member",
          createdBy: "other_user",
        },
      ]);
      const fastify = await buildFastify(user, clerk);
      const body = (
        await fastify.inject({ method: "POST", url: "/user/personal-org", payload: {} })
      ).json();
      expect(body).toMatchObject({ kind: "personal", created: true });
      expect(created).toHaveLength(1);
      await fastify.close();
    });

    // ── Review S2: two tabs at once make ONE Clerk org ──

    it("S2: two simultaneous calls make one Clerk org, and both get the same one", async () => {
      const user = await makeUser("race");
      const pool = postgres(MIGRATOR_URL!, { max: 4, idle_timeout: 5 });
      try {
        const poolDb = drizzle(pool) as unknown as Database;
        const { clerk, created } = fakeClerk([], 150);
        const fastify = await buildFastify(user, clerk, poolDb);
        const [a, b] = await Promise.all([
          fastify.inject({ method: "POST", url: "/user/personal-org", payload: {} }),
          fastify.inject({ method: "POST", url: "/user/personal-org", payload: {} }),
        ]);
        expect(a.statusCode).toBe(200);
        expect(b.statusCode).toBe(200);
        expect(created).toHaveLength(1);
        expect(a.json().orgId).toBe(b.json().orgId);
        await fastify.close();
      } finally {
        await pool.end();
      }
    });

    it("N3: a very long name is cut to the limit, never refused", async () => {
      const user = await makeUser("longname");
      const { clerk, created } = fakeClerk();
      const fastify = await buildFastify(user, clerk);
      const res = await fastify.inject({
        method: "POST",
        url: "/user/personal-org",
        payload: { name: "N".repeat(150) },
      });
      expect(res.statusCode).toBe(200);
      expect(created[0]!.name).toHaveLength(MAX_ORG_NAME);
      await fastify.close();
    });
  }
);
