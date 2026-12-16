/**
 * K3 — claiming a held place on sign-in. Called from GET /workspaces (the person's next workspace-list load) and from
 * Clerk's user.created webhook.
 *
 * Cheap when there is nothing to claim: one indexed lookup of open invites for the address the person signed in with.
 * Only when one exists does it ask Clerk for their VERIFIED PRIMARY address, and it claims the invites for that
 * address alone, so neither a secondary nor an unverified address opens anything. Never throws: a claim that fails
 * waits for the next load.
 */
import type { FastifyInstance } from "fastify";
import type { AuthUser } from "../../plugins/clerk-auth.js";
import { fetchVerifiedPrimaryEmail } from "./clerk-email.js";
import { publishRoomChange } from "./canvas-live.js";
import { claimInvites, hasOpenInvite } from "./people.js";

export async function claimOnListLoad(
  fastify: FastifyInstance,
  user: Pick<AuthUser, "id" | "clerkUserId" | "email">
): Promise<void> {
  try {
    if (!(await hasOpenInvite(fastify.adminDb, user.email))) return;
    const verifiedEmail = await fetchVerifiedPrimaryEmail(user.clerkUserId);
    if (!verifiedEmail) {
      fastify.log.info(
        { userId: user.id },
        "people: open invite, but no verified primary email; not claimed"
      );
      return;
    }
    const joined = await claimInvites(fastify.adminDb, { userId: user.id, verifiedEmail });
    if (joined.length)
      fastify.log.info({ userId: user.id, workspaceIds: joined }, "people: invites claimed");
    // S3: the invite became a member; everyone in those workspaces reads People again.
    for (const workspaceId of joined) publishRoomChange(fastify, workspaceId, user.id, "people");
  } catch (err) {
    fastify.log.warn({ err, userId: user.id }, "people: claim failed; it waits for the next load");
  }
}
