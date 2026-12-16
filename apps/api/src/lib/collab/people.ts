/**
 * K3 — people in a workspace: who is in it, adding someone by email, and claiming a held place.
 *
 * The limits (setting:collab.max_people, max_domains) are checked in ONE transaction that first locks the workspace
 * row (`SELECT … FOR UPDATE`), so two adds at once queue on the lock and the second counts the first. People are the
 * members plus the open invites (not claimed, not cancelled, not expired); domains are `emailDomainKey` of each, where
 * a public address (gmail.com, …) is its own domain. The claim takes the same lock, so an invite turning into a member
 * never slips between the two halves of a count.
 *
 * Adding: an existing account (users.email, the Clerk primary its owner last signed in with) becomes a member at
 * once. Anyone else gets an invite row that holds the place for INVITE_DAYS. An invite is claimed only by the person
 * whose Clerk VERIFIED PRIMARY email equals it (clerk-email.ts), on their next workspace-list load or on Clerk's
 * user.created webhook. Expired and cancelled invites never claim.
 *
 * Every refusal carries the copy:collab.LINES entry the analyst reads (`line`, `vars`), never a bare code.
 */
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import {
  collabRoleOf,
  dbRoleOf,
  emailDomainKey,
  isEmailAddress,
  normalizeEmail,
  type CollabPerson,
  type CollabRole,
} from "@simplesurface/shared";
import type { Database } from "../../db/index.js";
import { users, workspaceInvites, workspaceMembers, workspaces } from "../../db/schema.js";

/** How long an invite holds its place (spec: 30 days). */
const INVITE_DAYS = 30;

/** A refusal: the HTTP status and the line the analyst reads. */
export interface Refusal {
  status: number;
  error: string;
  line: string;
  vars?: Record<string, string | number>;
}

export const refuse = (
  status: number,
  error: string,
  line: string,
  vars?: Refusal["vars"]
): Refusal => ({ status, error, line, ...(vars ? { vars } : {}) });

export interface Limits {
  people: number;
  domains: number;
}

/** Owner first, then members by when they joined, then open invites by when they were sent. */
export async function listPeople(tx: Database, workspaceId: string): Promise<CollabPerson[]> {
  const rows = (await tx.execute(sql`
    SELECT kind, id, name, email, role, pays FROM (
      SELECT 'member' AS kind, u.id::text AS id, u.name, u.email, m.role, m.pays_from_workspace AS pays,
             (m.role = 'owner') AS is_owner, m.joined_at::timestamptz AS at, 0 AS bucket
        FROM workspace_members m
        JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id = ${workspaceId}
      UNION ALL
      SELECT 'invite', i.id::text, i.email, i.email, i.role, i.pays_from_workspace,
             false, i.created_at, 1
        FROM workspace_invites i
       WHERE i.workspace_id = ${workspaceId}
         AND i.claimed_at IS NULL AND i.cancelled_at IS NULL AND i.expires_at > now()
    ) p
    ORDER BY bucket, is_owner DESC, at, id`)) as unknown as Array<{
    kind: "member" | "invite";
    id: string;
    name: string;
    email: string;
    role: string;
    pays: boolean;
  }>;
  return rows.map((r) => ({
    kind: r.kind,
    id: r.id,
    name: r.name,
    email: normalizeEmail(r.email),
    role: collabRoleOf(r.role),
    pays: r.pays,
  }));
}

/**
 * The two limits, as an add by email checks them and a join by link checks them the same way: a new email domain
 * past max_domains (a public address is its own domain), or a person past max_people. `people` is everyone already
 * counted (members and open invites), without the person being added.
 */
export function overLimit(
  people: readonly Pick<CollabPerson, "email">[],
  email: string,
  limits: Limits
): "domains" | "full" | null {
  const keys = new Set(people.map((p) => emailDomainKey(p.email)));
  if (!keys.has(emailDomainKey(email)) && keys.size >= limits.domains) return "domains";
  if (people.length >= limits.people) return "full";
  return null;
}

/** Lock the workspace row for the rest of the transaction: every count and write after this is serialised. */
export async function lockWorkspace(tx: Database, workspaceId: string): Promise<boolean> {
  const rows = (await tx.execute(
    sql`SELECT id FROM workspaces WHERE id = ${workspaceId} FOR UPDATE`
  )) as unknown as Array<{ id: string }>;
  return rows.length > 0;
}

type AddResult =
  | { ok: true; person: CollabPerson; existingUser: boolean }
  | { ok: false; refusal: Refusal };

/**
 * Add someone by email. Runs inside the caller's withRLS transaction as the owner (the routes check the role first;
 * RLS lets only the owner write members and invites anyway).
 */
export async function addPerson(
  tx: Database,
  input: {
    workspaceId: string;
    email: string;
    role: Exclude<CollabRole, "owner">;
    pays: boolean;
    invitedBy: string;
    limits: Limits;
  }
): Promise<AddResult> {
  const email = normalizeEmail(input.email);
  if (!isEmailAddress(email)) return { ok: false, refusal: refuse(400, "not_email", "not_email") };
  if (!(await lockWorkspace(tx, input.workspaceId)))
    return { ok: false, refusal: refuse(404, "workspace_not_found", "people_failed") };

  const people = await listPeople(tx, input.workspaceId);
  const dup = people.find((p) => p.email === email);
  if (dup)
    return {
      ok: false,
      refusal: refuse(409, "already_here", "already_here", { name: dup.name }),
    };
  const over = overLimit(people, email, input.limits);
  if (over === "domains")
    return {
      ok: false,
      refusal: refuse(409, "too_many_domains", "domains", { max: input.limits.domains }),
    };
  if (over === "full")
    return {
      ok: false,
      refusal: refuse(409, "workspace_full", "full", { max: input.limits.people }),
    };

  // `users` is RLS-free: the owner can find an account by its address.
  const [existing] = await tx
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(sql`lower(${users.email}) = ${email}`)
    .limit(1);
  const dbRole = dbRoleOf(input.role);

  if (existing) {
    await tx
      .insert(workspaceMembers)
      .values({
        workspaceId: input.workspaceId,
        userId: existing.id,
        role: dbRole,
        paysFromWorkspace: input.pays,
      })
      .onConflictDoNothing();
    return {
      ok: true,
      existingUser: true,
      person: {
        kind: "member",
        id: existing.id,
        name: existing.name,
        email,
        role: input.role,
        pays: input.pays,
      },
    };
  }

  // An expired place for the same address is closed first, so the one-open-invite index never blocks a new one.
  await tx
    .update(workspaceInvites)
    .set({ cancelledAt: new Date() })
    .where(
      and(
        eq(workspaceInvites.workspaceId, input.workspaceId),
        eq(workspaceInvites.email, email),
        isNull(workspaceInvites.claimedAt),
        isNull(workspaceInvites.cancelledAt)
      )
    );
  const [invite] = await tx
    .insert(workspaceInvites)
    .values({
      workspaceId: input.workspaceId,
      email,
      role: dbRole,
      paysFromWorkspace: input.pays,
      invitedBy: input.invitedBy,
      expiresAt: new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000),
    })
    .returning({ id: workspaceInvites.id });
  return {
    ok: true,
    existingUser: false,
    person: {
      kind: "invite",
      id: invite!.id,
      name: email,
      email,
      role: input.role,
      pays: input.pays,
    },
  };
}

/** Open, unexpired invites for an address: the claim's cheap first look, on every workspace-list load. */
export async function hasOpenInvite(adminDb: Database, email: string): Promise<boolean> {
  const rows = await adminDb
    .select({ id: workspaceInvites.id })
    .from(workspaceInvites)
    .where(
      and(
        eq(workspaceInvites.email, normalizeEmail(email)),
        isNull(workspaceInvites.claimedAt),
        isNull(workspaceInvites.cancelledAt),
        gt(workspaceInvites.expiresAt, new Date())
      )
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * Claim every open invite for `verifiedEmail` (the caller has already established it is the person's Clerk verified
 * primary address): each becomes their member row, with the invite's role and pay switch. On adminDb (BYPASSRLS):
 * the person is not a member yet, so RLS would show them nothing. Returns the workspaces joined.
 */
export async function claimInvites(
  adminDb: Database,
  input: { userId: string; verifiedEmail: string }
): Promise<string[]> {
  const email = normalizeEmail(input.verifiedEmail);
  return adminDb.transaction(async (tx) => {
    const open = await tx
      .select({
        id: workspaceInvites.id,
        workspaceId: workspaceInvites.workspaceId,
        role: workspaceInvites.role,
        pays: workspaceInvites.paysFromWorkspace,
      })
      .from(workspaceInvites)
      .where(
        and(
          eq(workspaceInvites.email, email),
          isNull(workspaceInvites.claimedAt),
          isNull(workspaceInvites.cancelledAt),
          gt(workspaceInvites.expiresAt, new Date())
        )
      )
      .for("update");
    const joined: string[] = [];
    for (const inv of open) {
      // The same lock the add takes: the count never sees this person as neither invite nor member.
      if (!(await lockWorkspace(tx as unknown as Database, inv.workspaceId))) continue;
      const role = inv.role === "viewer" ? "viewer" : "editor";
      await tx
        .insert(workspaceMembers)
        .values({
          workspaceId: inv.workspaceId,
          userId: input.userId,
          role,
          paysFromWorkspace: inv.pays,
        })
        .onConflictDoNothing();
      await tx
        .update(workspaceInvites)
        .set({ claimedAt: new Date() })
        .where(eq(workspaceInvites.id, inv.id));
      joined.push(inv.workspaceId);
    }
    return joined;
  });
}

/**
 * Leaving the company (Clerk organizationMembership.deleted): out of every workspace of that company the person
 * doesn't own. Their own workspaces stay theirs. On adminDb (the webhook has no user session).
 */
export async function removeFromCompanyWorkspaces(
  adminDb: Database,
  input: { orgId: string; userId: string }
): Promise<number> {
  const rows = (await adminDb.execute(sql`
    DELETE FROM workspace_members m
     USING workspaces w
     WHERE m.workspace_id = w.id
       AND w.org_id = ${input.orgId}
       AND m.user_id = ${input.userId}
       AND m.role <> 'owner'
       AND w.owner_id <> ${input.userId}
    RETURNING m.workspace_id`)) as unknown as Array<{ workspace_id: string }>;
  return rows.length;
}

/** The workspace's name, for the invite email. */
export async function workspaceName(tx: Database, workspaceId: string): Promise<string> {
  const [w] = await tx
    .select({ name: workspaces.name })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  return w?.name ?? "";
}
