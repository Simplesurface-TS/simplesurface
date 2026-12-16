/**
 * The workspace invite link (migration 0144): one live link per workspace, made, changed and turned off by the owner
 * on People; opened by anyone who has it, who then joins with the role the link grants.
 *
 * The token is 32 random bytes, base64url (43 characters). A link is found only by the SHA-256 of its token
 * (token_hash). The owner can copy the link again later, so the token is also kept encrypted with the API's master
 * key (token_enc, lib/byok-crypto.ts). Turning the link off sets revoked_at; turning it on again makes a new token,
 * so every earlier link stops working. A revoked link and an unknown token answer the same refusal.
 *
 * Joining is the email invite's path, not a second one: the same workspace row lock (lockWorkspace), the same count
 * of members and open invites (listPeople), the same limits (overLimit), and the same member row. The domain is
 * taken from the person's Clerk VERIFIED PRIMARY address, the one address an email invite may be claimed with.
 * Someone already in the workspace keeps their role. Someone who also holds an email invite here takes that place
 * (its role and pay switch, the owner's choice for them) and the invite is marked claimed.
 */
import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { and, eq, isNull } from "drizzle-orm";
import {
  collabRoleOf,
  dbRoleOf,
  normalizeEmail,
  type CollabRole,
  type InviteLink,
} from "@simplesurface/shared";
import type { Database } from "../../db/index.js";
import { workspaceInviteLinks, workspaceInvites, workspaceMembers } from "../../db/schema.js";
import { decryptKey, encryptKey, type EncryptedKeyBlob } from "../byok-crypto.js";
import {
  listPeople,
  lockWorkspace,
  overLimit,
  refuse,
  type Limits,
  type Refusal,
} from "./people.js";

type Role = Exclude<CollabRole, "owner">;

/** A token as the link carries it: 43 base64url characters. Anything else is not looked up. */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

export const hashToken = (token: string): string =>
  createHash("sha256").update(token, "utf8").digest("hex");

/** The web page a link opens (apps/web/app/(app)/join/[token]). */
export function linkUrl(token: string): string {
  const base = (process.env.PUBLIC_WEB_URL || "https://app.simplesurface.ai").replace(/\/$/, "");
  return `${base}/join/${token}`;
}

/** The refusal for a link that doesn't open anything: revoked, unknown, malformed alike. */
export const DEAD_LINK = refuse(404, "link_dead", "link_dead");

const live = (workspaceId: string) =>
  and(eq(workspaceInviteLinks.workspaceId, workspaceId), isNull(workspaceInviteLinks.revokedAt));

/** The live link of a workspace, or null. Runs under the owner's RLS (nobody else reads link rows). */
export async function readLink(tx: Database, workspaceId: string): Promise<InviteLink | null> {
  const [row] = await tx
    .select({ tokenEnc: workspaceInviteLinks.tokenEnc, role: workspaceInviteLinks.role })
    .from(workspaceInviteLinks)
    .where(live(workspaceId))
    .limit(1);
  if (!row) return null;
  const token = decryptKey(row.tokenEnc as EncryptedKeyBlob);
  return { url: linkUrl(token), role: collabRoleOf(row.role) as Role };
}

/**
 * Turn the link on with `role` (a live one keeps its token and takes the role), or off (`role` null: revoked, and the
 * next one is a new token). Runs in the owner's withRLS transaction; the route checks the role first.
 */
export async function setLink(
  tx: Database,
  input: { workspaceId: string; role: Role | null; by: string }
): Promise<InviteLink | null> {
  if (input.role === null) {
    await tx
      .update(workspaceInviteLinks)
      .set({ revokedAt: new Date() })
      .where(live(input.workspaceId));
    return null;
  }
  const dbRole = dbRoleOf(input.role);
  const changed = await tx
    .update(workspaceInviteLinks)
    .set({ role: dbRole })
    .where(live(input.workspaceId))
    .returning({ id: workspaceInviteLinks.id });
  if (changed.length === 0) {
    const token = randomBytes(32).toString("base64url");
    // Two owners' tabs at once: the one-live-link index lets one insert win; the other reads it.
    await tx
      .insert(workspaceInviteLinks)
      .values({
        workspaceId: input.workspaceId,
        tokenHash: hashToken(token),
        tokenEnc: encryptKey(token),
        role: dbRole,
        createdBy: input.by,
      })
      .onConflictDoNothing();
  }
  return readLink(tx, input.workspaceId);
}

export type JoinResult =
  | { ok: true; workspaceId: string; joined: boolean; role: CollabRole }
  | { ok: false; refusal: Refusal; workspaceId?: string };

/**
 * Join the workspace a token opens. On adminDb (BYPASSRLS): the person is not a member yet. `verifiedEmail` is their
 * Clerk verified primary address (the caller has established it); without one, nothing opens.
 */
export async function joinByLink(
  fastify: Pick<FastifyInstance, "adminDb">,
  input: { token: string; userId: string; verifiedEmail: string | null; limits: Limits }
): Promise<JoinResult> {
  if (!TOKEN_SHAPE.test(input.token)) return { ok: false, refusal: DEAD_LINK };
  return fastify.adminDb.transaction(async (raw) => {
    const tx = raw as unknown as Database;
    const [link] = await tx
      .select({
        workspaceId: workspaceInviteLinks.workspaceId,
        role: workspaceInviteLinks.role,
      })
      .from(workspaceInviteLinks)
      .where(
        and(
          eq(workspaceInviteLinks.tokenHash, hashToken(input.token)),
          isNull(workspaceInviteLinks.revokedAt)
        )
      )
      .limit(1);
    if (!link) return { ok: false, refusal: DEAD_LINK };
    const workspaceId = link.workspaceId;
    if (!(await lockWorkspace(tx, workspaceId))) return { ok: false, refusal: DEAD_LINK };
    // Turned off while we waited on the lock: dead too.
    const [still] = await tx
      .select({ id: workspaceInviteLinks.id })
      .from(workspaceInviteLinks)
      .where(
        and(
          eq(workspaceInviteLinks.tokenHash, hashToken(input.token)),
          isNull(workspaceInviteLinks.revokedAt)
        )
      )
      .limit(1);
    if (!still) return { ok: false, refusal: DEAD_LINK };

    const people = await listPeople(tx, workspaceId);
    const owner = people.find((p) => p.role === "owner");
    const ownerName = owner?.name ?? "";

    // Already in: nothing changes, their role least of all.
    const mine = people.find((p) => p.kind === "member" && p.id === input.userId);
    if (mine) return { ok: true, workspaceId, joined: false, role: mine.role };

    if (!input.verifiedEmail)
      return {
        ok: false,
        workspaceId,
        refusal: refuse(409, "email_unverified", "link_unverified"),
      };
    const email = normalizeEmail(input.verifiedEmail);

    // An email invite for this address already holds their place: they take it, and are not counted twice.
    const held = people.find((p) => p.kind === "invite" && p.email === email);
    const others = held ? people.filter((p) => p !== held) : people;
    const over = overLimit(others, email, input.limits);
    if (over === "domains")
      return {
        ok: false,
        workspaceId,
        refusal: refuse(409, "too_many_domains", "link_domains", {
          name: ownerName,
          max: input.limits.domains,
        }),
      };
    if (over === "full")
      return {
        ok: false,
        workspaceId,
        refusal: refuse(409, "workspace_full", "link_full", {
          name: ownerName,
          max: input.limits.people,
        }),
      };

    const role: Role = held ? (held.role as Role) : (collabRoleOf(link.role) as Role);
    await tx
      .insert(workspaceMembers)
      .values({
        workspaceId,
        userId: input.userId,
        role: dbRoleOf(role),
        paysFromWorkspace: held ? held.pays : true,
      })
      .onConflictDoNothing();
    if (held)
      await tx
        .update(workspaceInvites)
        .set({ claimedAt: new Date() })
        .where(eq(workspaceInvites.id, held.id));
    return { ok: true, workspaceId, joined: true, role };
  });
}
