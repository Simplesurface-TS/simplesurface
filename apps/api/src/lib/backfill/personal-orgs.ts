/**
 * One-off backfill (launch A-N5, review S6): solo workspaces made by the OLD browser bootstrap become personal, exactly
 * as if POST /user/personal-org had made them.
 *
 * Before the fix, the dashboard created every new user's org in the browser, so nothing marked it personal and the
 * user was treated as the admin of a company with no shared balance. This turns those orgs personal and gives the one
 * member the pay-as-you-go starting balance, once.
 *
 * Selection (an org is changed only if EVERY check passes):
 *   - our row: `is_personal = false`, not deleted, no org-owned credit account (no company pool, pending or not);
 *   - Clerk (never the webhook-fed mirror): exactly one member, who is `org:admin`; no pending invitations; no
 *     `public_metadata.plan` (admin-console made orgs);
 *   - the member is a user we know, not a platform admin or unmetered user, and not on the explicit exclude list
 *     (Joshua's orgs stay companies, per the brief: excluded by user id, never by a heuristic);
 *   - no workspace in the org has a member other than this user.
 *
 * Writes, per org, in this order (each safe to re-run):
 *   1. Clerk first: merge `is_personal: true` into the org's public metadata (never replace it). The webhook then keeps
 *      our row personal on every later update; a DB-only change would be undone by the next one.
 *   2. Our row: `is_personal = true`, plan 'individual', the Clerk name if ours is still the placeholder.
 *   3. The member's personal pay-as-you-go account via `provisionAccount`: a no-op if they already have one, so the
 *      $2 is granted at most once per identity (and the re-farm guard applies).
 *
 * Dry run by default: prints what it would do and writes nothing. `apply` with a `limit` does it in small batches.
 * Clerk calls are spaced out (`clerkDelayMs`). The CLI is scripts/backfill-personal-orgs.ts.
 */
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import type { Database } from "../../db/index.js";
import { orgs, users, workspaceMembers, workspaces } from "../../db/schema.js";
import { isUniqueViolation } from "../../db/pg-error.js";
import { isUnmeteredUser } from "../credits/enforcement.js";
import { provisionAccount } from "../credits/provisioning.js";

/** What the backfill needs from Clerk; the CLI wires the real client, tests pass fakes. */
export interface BackfillClerk {
  getOrganization(clerkOrgId: string): Promise<{
    id: string;
    name: string;
    publicMetadata: Record<string, unknown> | null;
  } | null>;
  listMembers(clerkOrgId: string): Promise<Array<{ clerkUserId: string; role: string }>>;
  countPendingInvitations(clerkOrgId: string): Promise<number>;
  /** Merge `patch` into the org's public metadata. */
  mergePublicMetadata(clerkOrgId: string, patch: Record<string, unknown>): Promise<void>;
}

interface BackfillOptions {
  /** Default false: report only, write nothing. */
  apply?: boolean;
  /** At most this many orgs are changed in one run (apply only). */
  limit?: number;
  /** Our user ids never to touch (platform admins are excluded anyway). */
  excludeUserIds?: string[];
  /** Wait between Clerk calls. */
  clerkDelayMs?: number;
  log?: (line: string) => void;
}

type BackfillSkipReason =
  | "not_in_clerk"
  | "not_one_member"
  | "member_not_admin"
  | "pending_invitations"
  | "clerk_plan_set"
  | "unknown_user"
  | "excluded_user"
  | "platform_admin"
  | "shared_workspace";

interface BackfillReport {
  candidates: number;
  eligible: number;
  changed: number;
  skipped: Record<BackfillSkipReason, number>;
  /** Org ids changed (apply) or that would be (dry run): keep for rollback. */
  orgIds: string[];
}

const hashEmail = (email: string) => createHash("sha256").update(email).digest("hex").slice(0, 12);

export async function runPersonalOrgBackfill(
  db: Database,
  clerk: BackfillClerk,
  opts: BackfillOptions = {}
): Promise<BackfillReport> {
  const apply = opts.apply === true;
  const limit = opts.limit ?? Number.POSITIVE_INFINITY;
  const exclude = new Set(opts.excludeUserIds ?? []);
  const log = opts.log ?? (() => undefined);
  const pause = () =>
    opts.clerkDelayMs ? new Promise((r) => setTimeout(r, opts.clerkDelayMs)) : Promise.resolve();

  const skipped = Object.fromEntries(
    (
      [
        "not_in_clerk",
        "not_one_member",
        "member_not_admin",
        "pending_invitations",
        "clerk_plan_set",
        "unknown_user",
        "excluded_user",
        "platform_admin",
        "shared_workspace",
      ] as BackfillSkipReason[]
    ).map((k) => [k, 0])
  ) as Record<BackfillSkipReason, number>;

  // Candidates: non-personal, live, and no org-owned account of any plan.
  const candidates = await db
    .select({ id: orgs.id, clerkOrgId: orgs.clerkOrgId, name: orgs.name })
    .from(orgs)
    .where(
      and(
        eq(orgs.isPersonal, false),
        isNull(orgs.deletedAt),
        sql`NOT EXISTS (SELECT 1 FROM credit_accounts c WHERE c.owner_type = 'org' AND c.owner_id = ${orgs.id})`
      )
    )
    .orderBy(orgs.createdAt);

  const report: BackfillReport = {
    candidates: candidates.length,
    eligible: 0,
    changed: 0,
    skipped,
    orgIds: [],
  };
  const skip = (reason: BackfillSkipReason, org: { id: string }) => {
    skipped[reason] += 1;
    log(`skip ${org.id} ${reason}`);
  };

  for (const org of candidates) {
    if (apply && report.changed >= limit) break;

    await pause();
    const clerkOrg = await clerk.getOrganization(org.clerkOrgId);
    if (!clerkOrg) {
      skip("not_in_clerk", org);
      continue;
    }
    if (typeof clerkOrg.publicMetadata?.["plan"] === "string") {
      skip("clerk_plan_set", org);
      continue;
    }
    await pause();
    const members = await clerk.listMembers(org.clerkOrgId);
    if (members.length !== 1) {
      skip("not_one_member", org);
      continue;
    }
    const member = members[0]!;
    if (member.role !== "org:admin" && member.role !== "admin") {
      skip("member_not_admin", org);
      continue;
    }
    await pause();
    if ((await clerk.countPendingInvitations(org.clerkOrgId)) > 0) {
      skip("pending_invitations", org);
      continue;
    }
    const [user] = await db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(and(eq(users.clerkUserId, member.clerkUserId), isNull(users.deletedAt)))
      .limit(1);
    if (!user) {
      skip("unknown_user", org);
      continue;
    }
    if (exclude.has(user.id)) {
      skip("excluded_user", org);
      continue;
    }
    if (await isUnmeteredUser(db, user.id)) {
      skip("platform_admin", org);
      continue;
    }
    const [shared] = await db
      .select({ id: workspaceMembers.userId })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(and(eq(workspaces.orgId, org.id), ne(workspaceMembers.userId, user.id)))
      .limit(1);
    if (shared) {
      skip("shared_workspace", org);
      continue;
    }

    report.eligible += 1;
    report.orgIds.push(org.id);
    log(
      `${apply ? "change" : "would change"} ${org.id} clerk=${org.clerkOrgId} member=${hashEmail(user.email)}` +
        ` actions=[clerk is_personal, row personal, payg account]`
    );
    if (!apply) continue;

    // 1. Clerk first (merge, never replace).
    await pause();
    await clerk.mergePublicMetadata(org.clerkOrgId, { is_personal: true });
    // 2. Our row.
    await db
      .update(orgs)
      .set({
        isPersonal: true,
        plan: "individual",
        name: sql`CASE WHEN ${orgs.name} = ${orgs.clerkOrgId} THEN ${clerkOrg.name} ELSE ${orgs.name} END`,
        updatedAt: new Date(),
      })
      .where(and(eq(orgs.id, org.id), eq(orgs.isPersonal, false)));
    // 3. The member's personal balance, once.
    try {
      await provisionAccount(db, { ownerType: "user", ownerId: user.id });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
    report.changed += 1;
  }

  log(
    `candidates=${report.candidates} eligible=${report.eligible} changed=${report.changed} ` +
      `skipped=${JSON.stringify(report.skipped)} mode=${apply ? "apply" : "dry-run"}`
  );
  return report;
}
