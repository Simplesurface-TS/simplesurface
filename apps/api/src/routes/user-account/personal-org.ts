/**
 * POST /user/personal-org — a signed-in user with no active org gets one to work in (launch audit A-N5).
 *
 * Workspaces live under a Clerk org, so the dashboard gives every signed-in user without an active org one to work
 * in. It used to create that org in the browser with only a name. Nothing marked it personal (Clerk's frontend cannot
 * set metadata, and our `orgs` row came from the auth plugin's placeholder with `is_personal = false`), so a solo
 * analyst was treated as a member of a company: Billing said "Your company pays… contact your admin", with no Add
 * funds, until their first run.
 *
 * The server decides, in this order (review S1, S2):
 *   1. **The caller already belongs to a company** (our membership mirror, or Clerk): that org is returned and the
 *      browser makes it active. Nothing is created and no personal balance is granted: an invited company member who
 *      lands with no active org reaches their company, and is told there who sets its balance up.
 *   2. **The caller already has their own personal org** (one they created or administer, marked personal): returned
 *      as is.
 *   3. **Otherwise** a new org is made, marked personal at the source:
 *      - Clerk: `public_metadata.is_personal = true`, so the Clerk webhook's `inferIsPersonal` agrees on every later
 *        created/updated event;
 *      - our `orgs` row and the caller's membership row, written before the browser switches to it, so the auth
 *        plugin never makes a non-personal placeholder for it and a repeat call finds it without asking Clerk;
 *      - billing: the personal pay-as-you-go account with its starting balance is provisioned now.
 *
 * Concurrency (review S2): the whole decision runs under a per-user Postgres advisory lock (transaction-scoped, on
 * the BYPASSRLS handle), and step 2 checks our own rows first. Two tabs on a first sign-in therefore make ONE Clerk
 * org: the second waits, then finds the first one's rows.
 *
 * Existing orgs are not touched (no migration here; see the backfill script for that).
 *
 * The writes run on the BYPASSRLS handle (`orgs` is FORCE-RLS'd with no runtime write policy, migration 0084), keyed by
 * the org id Clerk returned for this caller's own membership, never by a client-supplied id.
 */
import { createClerkClient } from "@clerk/backend";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Database } from "../../db/index.js";
import { orgMemberships, orgs } from "../../db/schema.js";

export interface PersonalOrgRef {
  /** Clerk's org id (what the browser's `setActive` takes). */
  id: string;
  name: string;
}

/** One of the caller's Clerk memberships, as this route reads it. */
export interface ClerkMembershipRef extends PersonalOrgRef {
  /** `public_metadata.is_personal === true`. */
  isPersonal: boolean;
  /** Clerk role, e.g. "org:admin". */
  role: string;
  /** The Clerk user who created the org, when Clerk says. */
  createdBy: string | null;
}

/** The two Clerk calls this route needs; tests pass fakes. */
export interface PersonalOrgClerk {
  /** Every org the caller is a member of. */
  listMemberships(clerkUserId: string): Promise<ClerkMembershipRef[]>;
  /** Makes an org the caller administers, marked personal. */
  createPersonalOrg(args: { clerkUserId: string; name: string }): Promise<PersonalOrgRef>;
}

interface PersonalOrgOptions {
  clerk?: PersonalOrgClerk;
}

/** Longest org name we make (a long first name is cut, never refused: review N3). */
export const MAX_ORG_NAME = 100;

const bodySchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .transform((v) => v.slice(0, MAX_ORG_NAME))
      .optional(),
  })
  .strict();

/** Same default as the dashboard's old browser-side bootstrap. */
const DEFAULT_NAME = "My workspace";

function clerkFromEnv(): PersonalOrgClerk | null {
  const secretKey = process.env.CLERK_SECRET_KEY;
  if (!secretKey) return null;
  const clerk = createClerkClient({ secretKey });
  return {
    async listMemberships(clerkUserId) {
      const list = await clerk.users.getOrganizationMembershipList({
        userId: clerkUserId,
        limit: 100,
      });
      return list.data.map((m) => ({
        id: m.organization.id,
        name: m.organization.name,
        isPersonal: m.organization.publicMetadata?.["is_personal"] === true,
        role: String(m.role ?? ""),
        createdBy: m.organization.createdBy ?? null,
      }));
    },
    async createPersonalOrg({ clerkUserId, name }) {
      const org = await clerk.organizations.createOrganization({
        name,
        createdBy: clerkUserId,
        publicMetadata: { is_personal: true },
      });
      return { id: org.id, name: org.name };
    },
  };
}

type Outcome =
  | { kind: "company"; org: PersonalOrgRef }
  | { kind: "personal"; org: PersonalOrgRef; created: boolean };

/** A company org the caller belongs to, from our own rows (the webhook-fed mirror). */
async function companyFromDb(tx: Database, userId: string): Promise<PersonalOrgRef | null> {
  const [row] = await tx
    .select({ id: orgs.clerkOrgId, name: orgs.name })
    .from(orgMemberships)
    .innerJoin(orgs, eq(orgs.id, orgMemberships.orgId))
    .where(
      and(eq(orgMemberships.userId, userId), eq(orgs.isPersonal, false), isNull(orgs.deletedAt))
    )
    .orderBy(orgMemberships.createdAt)
    .limit(1);
  return row ?? null;
}

/** The caller's own personal org, from our own rows (written by step 3 of an earlier call). */
async function personalFromDb(tx: Database, userId: string): Promise<PersonalOrgRef | null> {
  const [row] = await tx
    .select({ id: orgs.clerkOrgId, name: orgs.name })
    .from(orgMemberships)
    .innerJoin(orgs, eq(orgs.id, orgMemberships.orgId))
    .where(
      and(
        eq(orgMemberships.userId, userId),
        eq(orgMemberships.role, "admin"),
        eq(orgs.isPersonal, true),
        isNull(orgs.deletedAt)
      )
    )
    .orderBy(orgMemberships.createdAt)
    .limit(1);
  return row ?? null;
}

/** Our org row and the caller's membership row, both personal-org shaped. */
async function writePersonalRows(tx: Database, org: PersonalOrgRef, userId: string): Promise<void> {
  const [row] = await tx
    .insert(orgs)
    .values({ clerkOrgId: org.id, name: org.name, plan: "individual", isPersonal: true })
    .onConflictDoUpdate({
      target: orgs.clerkOrgId,
      set: {
        isPersonal: true,
        name: sql`CASE WHEN ${orgs.name} = ${orgs.clerkOrgId} THEN excluded.name ELSE ${orgs.name} END`,
        updatedAt: new Date(),
      },
    })
    .returning({ id: orgs.id });
  // The membership mirror row the Clerk webhook would write (same unique key, so the webhook's later upsert is a
  // no-op). Lets a repeat call find this org from our rows without depending on Clerk's list being current.
  await tx
    .insert(orgMemberships)
    .values({ orgId: row!.id, userId, role: "admin" })
    .onConflictDoNothing();
}

export default async function personalOrgRoutes(
  fastify: FastifyInstance,
  opts: PersonalOrgOptions = {}
): Promise<void> {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.post(
    "/user/personal-org",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const parsed = bodySchema.safeParse(request.body ?? {});
      if (!parsed.success) return reply.status(400).send({ error: "invalid_request" });

      const clerk = opts.clerk ?? clerkFromEnv();
      if (!clerk) {
        request.log.error("personal org: CLERK_SECRET_KEY is not set");
        return reply.status(503).send({ error: "personal_org_unavailable" });
      }

      const { id: userId, clerkUserId } = request.authUser!;
      let outcome: Outcome;
      try {
        outcome = await fastify.adminDb.transaction(async (rawTx) => {
          const tx = rawTx as unknown as Database;
          // One decision per user at a time (review S2).
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtext(${`personal-org:${userId}`}))`
          );

          // 1. Already in a company: go there; make and grant nothing (review S1).
          const dbCompany = await companyFromDb(tx, userId);
          if (dbCompany) return { kind: "company" as const, org: dbCompany };
          const dbPersonal = await personalFromDb(tx, userId);
          if (dbPersonal) return { kind: "personal" as const, org: dbPersonal, created: false };

          const memberships = await clerk.listMemberships(clerkUserId);
          const company = memberships.find((m) => !m.isPersonal);
          if (company) {
            return { kind: "company" as const, org: { id: company.id, name: company.name } };
          }
          // 2. The caller's own personal org: one they made or administer (review N4), never someone else's.
          const own = memberships.find(
            (m) =>
              m.isPersonal &&
              (m.createdBy === clerkUserId || m.role === "org:admin" || m.role === "admin")
          );
          if (own) {
            await writePersonalRows(tx, own, userId);
            return {
              kind: "personal" as const,
              org: { id: own.id, name: own.name },
              created: false,
            };
          }

          // 3. A new personal org.
          const made = await clerk.createPersonalOrg({
            clerkUserId,
            name: parsed.data.name ?? DEFAULT_NAME,
          });
          await writePersonalRows(tx, made, userId);
          return { kind: "personal" as const, org: made, created: true };
        });
      } catch (err) {
        request.log.error({ err, userId }, "personal org: set-up failed");
        return reply.status(502).send({ error: "personal_org_failed" });
      }

      if (outcome.kind === "personal") {
        // The personal pay-as-you-go account and its starting balance, now rather than on the first read or run.
        await fastify.ensureUserBillingAccount(userId);
      }

      request.log.info(
        {
          event: "personal_org_ready",
          userId,
          clerkOrgId: outcome.org.id,
          kind: outcome.kind,
          created: outcome.kind === "personal" && outcome.created,
        },
        "workspace org ready"
      );
      return reply.send({
        orgId: outcome.org.id,
        name: outcome.org.name,
        kind: outcome.kind,
        created: outcome.kind === "personal" && outcome.created,
      });
    }
  );
}
