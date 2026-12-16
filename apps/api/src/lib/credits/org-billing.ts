/**
 * Company (org) billing set-up state (launch audit A-N5).
 *
 * A real company org (`orgs.is_personal = false`) pays from a shared pool: an org-owned credit account with
 * `plan = 'org'` (see `resolveBillingAccountId`). Until an admin funds that pool, the org has no balance, and a
 * member with no personal account of their own has nothing to pay from. That state used to be a dead end: Billing
 * said "contact your admin" to the admin too, and the run gates quietly minted a personal balance instead.
 *
 * This module is the one place that says whether the caller's active org is a real company, and who its admins are,
 * so the Billing read (`GET /user/credits`) and every run gate agree:
 *   - an admin is sent to set the balance up (Add funds for the company);
 *   - a member is told which admin to ask;
 *   - nobody is silently billed to a personal balance they never chose.
 *
 * Solo analysts are never here: their auto-created workspace org is personal (routes/user-account/personal-org.ts),
 * so they get a personal pay-as-you-go balance. Firm accounts that already have a pool are unaffected.
 *
 * A company's shared balance is OFFERED (and made) only for a real company (`loadRealCompany`): a non-personal org
 * with at least two people in it. One person in a non-personal org is a solo analyst whose workspace was never
 * marked personal (the old browser bootstrap, or a placeholder whose webhook never came), not a firm; offering them
 * "Set up your company's balance" gave them a second balance (staging, 11 Nov). The refusals above still key off
 * `is_personal` alone, so nobody in a company is ever minted a personal balance while their org's row is settling.
 */
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { Database } from "../../db/index.js";
import { creditAccounts, orgMemberships, orgs, users } from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";

/**
 * The plan of a company pool that an admin has started paying for but that no payment has reached yet (review S4).
 * `resolveBillingAccountId` only treats plan 'org' as the pool, so a pending one changes nothing for anyone: members
 * keep paying as they did, and Billing still shows the set-up step. The first settled top-up turns it into 'org'
 * (`fulfillTopupByOrderId`).
 */
export const ORG_POOL_PENDING_PLAN = "org_pending";

/**
 * Turn a company's pending account into the shared pool (plan 'org'). No-op for any other plan. Used when the first
 * company top-up settles and when the admin console provisions the pool, so money never lands in a pending account
 * that nothing reads. BYPASSRLS handle (or a transaction on it) required.
 */
export async function activateOrgPool(db: Database, accountId: string): Promise<void> {
  await db
    .update(creditAccounts)
    .set({ plan: "org", updatedAt: new Date() })
    .where(and(eq(creditAccounts.id, accountId), eq(creditAccounts.plan, ORG_POOL_PENDING_PLAN)));
}

/**
 * The plan a company pool is given when its balance is moved to its only member's personal account
 * (lib/backfill/solo-company-pools.ts). `resolveBillingAccountId` only reads plan 'org', a top-up only pays into 'org'
 * or 'org_pending', and `activateOrgPool` only turns 'org_pending' into the pool, so a retired account is never paid
 * from or into again. The row and its ledger stay: they are the history.
 */
export const ORG_POOL_RETIRED_PLAN = "org_retired";

/** A company is a non-personal org with at least this many people in it. */
const MIN_COMPANY_PEOPLE = 2;

/** The refusal code every gate sends when the company has no shared balance yet. */
export const ORG_BALANCE_NOT_SET_UP = "org_balance_not_set_up";

/** Where an admin sets the company's balance up. */
const ORG_BALANCE_SETUP_PATH = "/settings/billing";

/** At most this many admin names are named to a member. */
const MAX_ADMIN_NAMES = 3;

type OrgRole = "admin" | "member";

interface CompanyOrg {
  id: string;
  name: string;
}

/**
 * The active org when it is a real company (not a personal workspace, not deleted), else null.
 *
 * Works on the runtime role inside `withRLS` (the `orgs_isolation` policy lets a caller read its active org,
 * migration 0084) and on the BYPASSRLS handle.
 */
export async function loadCompanyOrg(
  tx: Database,
  orgId: string | null | undefined
): Promise<CompanyOrg | null> {
  if (!orgId) return null;
  const [row] = await tx
    .select({
      id: orgs.id,
      name: orgs.name,
      clerkOrgId: orgs.clerkOrgId,
      isPersonal: orgs.isPersonal,
    })
    .from(orgs)
    .where(and(eq(orgs.id, orgId), isNull(orgs.deletedAt)))
    .limit(1);
  if (!row || row.isPersonal) return null;
  // A row still named by its Clerk id is the auth plugin's placeholder: it has no name to show (review of #910, N7).
  return { id: row.id, name: row.name === row.clerkOrgId ? "" : row.name };
}

/**
 * How many people are in an org: the webhook-fed membership mirror, plus everyone who owns a workspace in it, plus
 * the caller (a member by their verified sign-in). Live accounts only. The mirror alone misses people whose membership
 * event arrived before their first sign-in (staging smoke P5 showed "0" to the admin looking at it), and every
 * colleague who has worked in the company owns a workspace in it. A guest invited to one workspace is never counted:
 * workspaces are made in their maker's own org, and workspace invites don't add anyone to the org.
 *
 * Reads `org_memberships`, which the runtime role has no grant on: BYPASSRLS handle required.
 */
async function countOrgPeople(
  db: Database,
  orgId: string,
  callerId?: string | null
): Promise<number> {
  const caller = callerId ? sql`UNION SELECT ${callerId}::uuid` : sql``;
  const rows = (await db.execute(sql`
    SELECT count(*)::int AS n
      FROM (
        SELECT m.user_id FROM org_memberships m WHERE m.org_id = ${orgId}
        UNION
        SELECT w.owner_id FROM workspaces w WHERE w.org_id = ${orgId}
        ${caller}
      ) p
      JOIN users u ON u.id = p.user_id
     WHERE u.deleted_at IS NULL AND u.erased_at IS NULL`)) as unknown as Array<{ n: number }>;
  return Number(rows[0]?.n ?? 0);
}

/**
 * The active org when it is a real company: not personal, not deleted, and at least two people in it
 * (`countOrgPeople`). The one rule for OFFERING or MAKING a company's shared balance: Billing's set-up step, the
 * Organization console, and a company top-up that would create the pool. Null for a personal workspace and for a
 * solo analyst in a non-personal org.
 *
 * Plainest rule that holds: the PRD's company is "created on purpose with a name and colleagues". A name can't tell a
 * firm from a solo analyst (the old bootstrap named every workspace "My workspace"), and nothing in the app makes a
 * company on purpose (firms are set up by us, and their pool usually by the admin console), so colleagues decide.
 * BYPASSRLS handle required.
 */
export async function loadRealCompany(
  db: Database,
  orgId: string | null | undefined,
  callerId?: string | null
): Promise<CompanyOrg | null> {
  const org = await loadCompanyOrg(db, orgId);
  if (!org) return null;
  return (await countOrgPeople(db, org.id, callerId)) >= MIN_COMPANY_PEOPLE ? org : null;
}

/** The caller's org role as the gates and Billing use it: only Clerk's admin is an admin. */
export function orgRoleOf(activeOrgRole: string | null | undefined): OrgRole {
  return activeOrgRole === "admin" ? "admin" : "member";
}

/**
 * Display names of the org's admins, for "Ask Joshua Soans, your company's admin, to set it up." Name, else email;
 * oldest membership first; erased or deleted accounts left out.
 *
 * Reads other members' rows, so the BYPASSRLS handle is required (plugins/db.ts `orgAdminNames`, user-usage).
 * `org_memberships` is the webhook-fed mirror: fine for display, never for authorization (routes/webhooks/clerk.ts).
 * Empty when the mirror has no admin yet; the screen then says "your company's admin".
 */
export async function listOrgAdminNames(db: Database, orgId: string): Promise<string[]> {
  const rows = await db
    .select({ name: users.name, email: users.email })
    .from(orgMemberships)
    .innerJoin(users, eq(users.id, orgMemberships.userId))
    .where(
      and(
        eq(orgMemberships.orgId, orgId),
        eq(orgMemberships.role, "admin"),
        isNull(users.deletedAt),
        isNull(users.erasedAt)
      )
    )
    .orderBy(asc(orgMemberships.createdAt))
    .limit(MAX_ADMIN_NAMES + 1);
  const names: string[] = [];
  for (const r of rows) {
    const label = (r.name ?? "").trim() || (r.email ?? "").trim();
    if (label && !names.includes(label)) names.push(label);
  }
  return names;
}

/** The body every gate sends (or words) when the company has no shared balance yet. */
interface OrgSetupRefusal {
  error: typeof ORG_BALANCE_NOT_SET_UP;
  decision: "block";
  reason: typeof ORG_BALANCE_NOT_SET_UP;
  scope: "org";
  role: OrgRole;
  /** Admin display names for a member to ask; empty for an admin (they set it up themselves). */
  admins: string[];
  /** For an admin: where to set it up. */
  setupPath: typeof ORG_BALANCE_SETUP_PATH;
}

/**
 * Call where a gate found NO billing account (no company pool and no personal balance), before it would provision a
 * personal one. Returns the refusal when the active org is a real company, so the analyst is told who sets the
 * balance up instead of being billed personally; null (go on and provision the personal pay-as-you-go account) for a
 * personal workspace or no org.
 */
export async function companyBalanceRefusal(
  fastify: FastifyInstance,
  ctx: { userId: string; orgId: string | null },
  activeOrgRole: string | null | undefined
): Promise<OrgSetupRefusal | null> {
  if (!ctx.orgId) return null;
  const org = await withRLS(fastify.db, ctx, (tx) => loadCompanyOrg(tx, ctx.orgId));
  if (!org) return null;
  const role = orgRoleOf(activeOrgRole);
  const admins = role === "admin" ? [] : await fastify.orgAdminNames(org.id);
  return {
    error: ORG_BALANCE_NOT_SET_UP,
    decision: "block",
    reason: ORG_BALANCE_NOT_SET_UP,
    scope: "org",
    role,
    admins,
    setupPath: ORG_BALANCE_SETUP_PATH,
  };
}

/**
 * Who to name when a company pool has run out: a member can't add funds, so they are told which admin to ask.
 * Null for a personal balance (the usual "Add funds" words apply).
 */
export async function companyRefusalContext(
  fastify: FastifyInstance,
  ownerType: "user" | "org",
  orgId: string | null,
  activeOrgRole: string | null | undefined
): Promise<{ scope: "org"; role: OrgRole; admins: string[] } | null> {
  if (ownerType !== "org" || !orgId) return null;
  const role = orgRoleOf(activeOrgRole);
  return { scope: "org", role, admins: role === "admin" ? [] : await fastify.orgAdminNames(orgId) };
}

/**
 * Plain words for a refusal said server-side (the filing gate and file jobs answer in words, not a 402 code).
 * `consequence` is what didn't happen, e.g. "so nothing was added".
 */
export function orgRefusalWords(
  refusal: { role: OrgRole; admins: string[] },
  kind: "not_set_up" | "empty",
  consequence: string
): string {
  // TODO(copy): Joshua's wording.
  const head =
    kind === "not_set_up"
      ? `Your company's shared balance isn't set up yet, ${consequence}.`
      : `Your company's balance is empty, ${consequence}.`;
  if (refusal.role === "admin") {
    return `${head} ${kind === "not_set_up" ? "Set it up" : "Add funds"} in Settings, Billing.`;
  }
  return `${head} ${askAdmins(refusal.admins)} to ${kind === "not_set_up" ? "set it up" : "add funds"}.`;
}

/**
 * "Ask Joshua Soans, your company's admin,", "Ask A or B, your company's admins," or, with no name on record,
 * "Ask your company's admin". Mirrors apps/web/lib/org-billing-copy.ts `askAdmins`; keep the two in step.
 */
export function askAdmins(names: string[]): string {
  const shown = names.slice(0, MAX_ADMIN_NAMES);
  if (shown.length === 0) return "Ask your company's admin";
  if (shown.length === 1) return `Ask ${shown[0]}, your company's admin,`;
  return `Ask ${shown.slice(0, -1).join(", ")} or ${shown[shown.length - 1]}, your company's admins,`;
}
