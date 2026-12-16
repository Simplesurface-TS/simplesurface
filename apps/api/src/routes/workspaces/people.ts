/**
 * K3 — People in a workspace (collaboration V1): list, add by email, cancel an invite, change a role, set the pay
 * switch, remove, leave.
 *
 *   GET    /workspaces/:id/people                  any member; open invites are listed to the owner only (RLS)
 *   POST   /workspaces/:id/people                  owner: { email, role: "edit" | "view", pays }
 *   PATCH  /workspaces/:id/people/:userId          owner: { role?, pays? }; never to or from owner
 *   DELETE /workspaces/:id/people/:userId          owner removes someone; anyone but the owner removes themselves
 *   PATCH  /workspaces/:id/invites/:inviteId       owner: { role?, pays? }
 *   DELETE /workspaces/:id/invites/:inviteId       owner cancels a held place
 *   GET    /workspaces/:id/people/spend            owner: "Moe's work here", this month per person (K6)
 *   GET    /workspaces/:id/invite-link             owner: the live invite link, or null (0144)
 *   PUT    /workspaces/:id/invite-link             owner: { role: "edit" | "view" } turns it on, or changes its role
 *   DELETE /workspaces/:id/invite-link             owner turns it off; turning it on again makes a new link
 *   POST   /invite-links/join                      { token }: anyone signed in who holds the link; rate-limited
 *
 * Every answer the analyst might read carries a copy:collab.LINES entry (`line`, `vars`); the web shows that, never a
 * code. Off (setting:collab.enabled = 0) the routes answer 404, so live stays today's app until the switch is flipped.
 *
 * Writes run in one withRLS transaction as the caller: RLS (0130, 0131) lets only the owner write members and
 * invites, and the code checks the role first so the refusal has its line. The invite email is sent after the
 * commit, and fails soft: the place is held either way.
 *
 * Collaboration S3: after every change that commits, the workspace's live document gets a `people` pointer
 * (lib/collab/canvas-live.ts publishRoomChange), so every member's page reads People and the workspace list again at
 * once: a role change moves the other person's banner and composer without a reload. A refusal publishes nothing.
 */
import type { FastifyInstance, FastifyReply } from "fastify";
import { and, eq, gt, isNull, ne } from "drizzle-orm";
import {
  dbRoleOf,
  type AddPersonReply,
  type CollabPerson,
  type CollabRole,
  type InviteLinkReply,
  type JoinByLinkReply,
  type WorkspacePeople,
  type WorkspaceSpendReply,
} from "@simplesurface/shared";
import { workspaces } from "../../db/schema.js";
import { workspaceSpendThisMonth } from "../../lib/credits/payer.js";
import { withRLS } from "../../db/with-rls.js";
import type { Database } from "../../db/index.js";
import { workspaceInvites, workspaceMembers } from "../../db/schema.js";
import { getWorkspaceRole } from "../../lib/authz.js";
import { publishRoomChange } from "../../lib/collab/canvas-live.js";
import { fetchVerifiedPrimaryEmail } from "../../lib/collab/clerk-email.js";
import { joinByLink, readLink, setLink } from "../../lib/collab/invite-link.js";
import {
  addPerson,
  listPeople,
  refuse,
  workspaceName,
  type Refusal,
} from "../../lib/collab/people.js";
import { sendMail, textToHtml } from "../../lib/mail.js";
import { fill } from "../../moe-content/store.js";
import {
  collabEnabled,
  collabLines,
  collabMaxDomains,
  collabMaxPeople,
} from "../../moe-content/collab.js";

const send = (reply: FastifyReply, r: Refusal) =>
  reply
    .status(r.status)
    .send({ error: r.error, line: r.line, ...(r.vars ? { vars: r.vars } : {}) });

const NOT_FOUND = refuse(404, "workspace_not_found", "people_failed");

type Role = Exclude<CollabRole, "owner">;
const isRole = (v: unknown): v is Role => v === "edit" || v === "view";

/** { role?, pays? }: at least one, each of the right type. */
function parsePatch(body: unknown): { role?: Role; pays?: boolean } | null {
  const b = (body ?? {}) as { role?: unknown; pays?: unknown };
  if (b.role !== undefined && !isRole(b.role)) return null;
  if (b.pays !== undefined && typeof b.pays !== "boolean") return null;
  if (b.role === undefined && b.pays === undefined) return null;
  return { role: b.role as Role | undefined, pays: b.pays as boolean | undefined };
}

/** The caller's role, or the refusal: not a member reads as not found; not the owner, as the owner's line. */
async function roleOrRefusal(
  tx: Database,
  workspaceId: string,
  userId: string,
  needOwner: boolean
): Promise<{ role: string } | { refusal: Refusal }> {
  const role = await getWorkspaceRole(tx, workspaceId, userId);
  if (!role) return { refusal: NOT_FOUND };
  if (needOwner && role !== "owner") {
    const people = await listPeople(tx, workspaceId);
    const owner = people.find((p) => p.role === "owner");
    return { refusal: refuse(403, "owner_only", "owner_adds", { name: owner?.name ?? "" }) };
  }
  return { role };
}

export default async function workspacePeopleRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);
  fastify.addHook("onRequest", async (_request, reply) => {
    if (collabEnabled() !== 1) return send(reply, NOT_FOUND);
  });

  const limits = () => ({ people: collabMaxPeople(), domains: collabMaxDomains() });

  fastify.get("/workspaces/:id/people", async (request, reply) => {
    const { id } = request.params as { id: string };
    const { id: userId, activeOrgId: orgId } = request.authUser!;
    const out = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const r = await roleOrRefusal(tx, id, userId, false);
      if ("refusal" in r) return r;
      return { people: await listPeople(tx, id) };
    });
    if ("refusal" in out) return send(reply, out.refusal);
    return { people: out.people, me: userId, limits: limits() } satisfies WorkspacePeople;
  });

  fastify.post("/workspaces/:id/people", async (request, reply) => {
    const { id } = request.params as { id: string };
    const { id: userId, activeOrgId: orgId, displayName, email: myEmail } = request.authUser!;
    const body = (request.body ?? {}) as { email?: unknown; role?: unknown; pays?: unknown };
    if (typeof body.email !== "string" || !isRole(body.role ?? "edit"))
      return send(reply, refuse(400, "not_email", "not_email"));
    const role = (body.role ?? "edit") as Role;
    // A viewer has no Moe, so nothing to pay for; the switch is stored as given for when the role changes.
    const pays = typeof body.pays === "boolean" ? body.pays : true;

    const out = await withRLS(
      fastify.db,
      { userId, orgId },
      async (tx): Promise<{ refusal: Refusal } | { person: CollabPerson; workspace: string }> => {
        const r = await roleOrRefusal(tx, id, userId, true);
        if ("refusal" in r) return { refusal: r.refusal };
        const added = await addPerson(tx, {
          workspaceId: id,
          email: body.email as string,
          role,
          pays,
          invitedBy: userId,
          limits: limits(),
        });
        if (!added.ok) return { refusal: added.refusal };
        return { person: added.person, workspace: await workspaceName(tx, id) };
      }
    );
    if ("refusal" in out) return send(reply, out.refusal);
    publishRoomChange(fastify, id, userId, "people");

    // After the commit: the place is held whatever the mail does.
    const lines = collabLines();
    const vars = {
      name: displayName || myEmail,
      workspace: out.workspace,
      // The home page, not the workspace: the place is claimed when their workspace list loads. Not the bare root:
      // signed out, the root now sends people to the marketing page; /dashboard sends them to sign-in and back.
      link: `${(process.env.PUBLIC_WEB_URL || "https://app.simplesurface.ai").replace(/\/$/, "")}/dashboard`,
    };
    const text = fill(lines.invite_body, vars);
    const mail = await sendMail({
      to: out.person.email,
      subject: fill(lines.invite_subject, vars),
      text,
      html: textToHtml(text),
    });
    if (!mail.sent)
      request.log.warn(
        {
          workspaceId: id,
          reason: mail.reason,
          status: "status" in mail ? mail.status : undefined,
        },
        "people: invite email not sent; the place is held"
      );
    return reply.status(201).send({
      person: out.person,
      mailed: mail.sent,
      line: mail.sent ? "invite_sent" : "invite_not_sent",
      vars: { name: out.person.email },
    } satisfies AddPersonReply);
  });

  fastify.patch("/workspaces/:id/people/:userId", async (request, reply) => {
    const { id, userId: target } = request.params as { id: string; userId: string };
    const { id: userId, activeOrgId: orgId } = request.authUser!;
    const patch = parsePatch(request.body);
    if (!patch) return send(reply, refuse(400, "invalid_request", "people_failed"));
    const out = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const r = await roleOrRefusal(tx, id, userId, true);
      if ("refusal" in r) return r;
      const targetRole = await getWorkspaceRole(tx, id, target);
      if (!targetRole) return { refusal: refuse(404, "person_not_found", "people_failed") };
      // No transfer in V1: the owner's row never changes role, and nobody becomes owner.
      if (targetRole === "owner") return { refusal: refuse(409, "owner_role", "owner_role") };
      await tx
        .update(workspaceMembers)
        .set({
          ...(patch.role ? { role: dbRoleOf(patch.role) } : {}),
          ...(patch.pays !== undefined ? { paysFromWorkspace: patch.pays } : {}),
        })
        .where(
          and(
            eq(workspaceMembers.workspaceId, id),
            eq(workspaceMembers.userId, target),
            ne(workspaceMembers.role, "owner")
          )
        );
      return { ok: true as const };
    });
    if ("refusal" in out) return send(reply, out.refusal);
    publishRoomChange(fastify, id, userId, "people");
    return { ok: true };
  });

  fastify.delete("/workspaces/:id/people/:userId", async (request, reply) => {
    const { id, userId: target } = request.params as { id: string; userId: string };
    const { id: userId, activeOrgId: orgId } = request.authUser!;
    const leaving = target === userId;
    const out = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const r = await roleOrRefusal(tx, id, userId, !leaving);
      if ("refusal" in r) return r;
      // The owner can't leave (no transfer in V1) and can't be removed.
      if (leaving && r.role === "owner")
        return { refusal: refuse(409, "owner_cannot_leave", "owner_leave") };
      const targetRole = leaving ? r.role : await getWorkspaceRole(tx, id, target);
      if (!targetRole) return { refusal: refuse(404, "person_not_found", "people_failed") };
      if (targetRole === "owner") return { refusal: refuse(409, "owner_role", "owner_role") };
      await tx
        .delete(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, id),
            eq(workspaceMembers.userId, target),
            ne(workspaceMembers.role, "owner")
          )
        );
      return { ok: true as const };
    });
    if ("refusal" in out) return send(reply, out.refusal);
    publishRoomChange(fastify, id, userId, "people");
    return reply.status(204).send();
  });

  /**
   * K6 — "Moe's work here": what Moe cost this month (UTC) in THIS workspace, per person, paid from the workspace's
   * funding (the owner's account for the workspace's org, as a member on the switch is charged). Asks are the
   * settled charges (one per answer, filing or job). Read on adminDb (every ledger read is; the runtime never reads
   * other people's usage), after the owner check under the caller's RLS. Scoped by workspace: the owner's account
   * also pays for their other workspaces.
   */
  fastify.get("/workspaces/:id/people/spend", async (request, reply) => {
    const { id } = request.params as { id: string };
    const { id: userId, activeOrgId: orgId } = request.authUser!;
    const out = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const r = await roleOrRefusal(tx, id, userId, true);
      if ("refusal" in r) return r;
      const [ws] = await tx
        .select({ orgId: workspaces.orgId })
        .from(workspaces)
        .where(eq(workspaces.id, id))
        .limit(1);
      return { wsOrgId: ws?.orgId ?? null };
    });
    if ("refusal" in out) return send(reply, out.refusal);
    return (await workspaceSpendThisMonth(fastify, {
      workspaceId: id,
      ownerId: userId,
      orgId: out.wsOrgId,
    })) satisfies WorkspaceSpendReply;
  });

  /** 0144 — the invite link. Only the owner reads, makes, changes or turns it off (the code first, RLS as well). */
  fastify.get("/workspaces/:id/invite-link", async (request, reply) => {
    const { id } = request.params as { id: string };
    const { id: userId, activeOrgId: orgId } = request.authUser!;
    const out = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const r = await roleOrRefusal(tx, id, userId, true);
      if ("refusal" in r) return r;
      return { link: await readLink(tx, id) };
    });
    if ("refusal" in out) return send(reply, out.refusal);
    return { link: out.link } satisfies InviteLinkReply;
  });

  fastify.put("/workspaces/:id/invite-link", async (request, reply) => {
    const { id } = request.params as { id: string };
    const { id: userId, activeOrgId: orgId } = request.authUser!;
    const body = (request.body ?? {}) as { role?: unknown };
    // Can view unless the owner picks Can edit.
    const role = body.role ?? "view";
    if (!isRole(role)) return send(reply, refuse(400, "invalid_request", "people_failed"));
    const out = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const r = await roleOrRefusal(tx, id, userId, true);
      if ("refusal" in r) return r;
      return { link: await setLink(tx, { workspaceId: id, role, by: userId }) };
    });
    if ("refusal" in out) return send(reply, out.refusal);
    return { link: out.link } satisfies InviteLinkReply;
  });

  fastify.delete("/workspaces/:id/invite-link", async (request, reply) => {
    const { id } = request.params as { id: string };
    const { id: userId, activeOrgId: orgId } = request.authUser!;
    const out = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const r = await roleOrRefusal(tx, id, userId, true);
      if ("refusal" in r) return r;
      await setLink(tx, { workspaceId: id, role: null, by: userId });
      return { ok: true as const };
    });
    if ("refusal" in out) return send(reply, out.refusal);
    return { link: null } satisfies InviteLinkReply;
  });

  /**
   * 0144 — open an invite link: join its workspace with the role it grants, on the email invite's limits
   * (lib/collab/invite-link.ts). A turned-off link and an unknown one answer the same 404 and line. Rate-limited per
   * person, so a token can't be guessed at speed (it is 256 random bits anyway). The token is in the body, never the
   * path: the request log records every URL in full (lib/logger.ts), and it must not hold a live token.
   */
  fastify.post(
    "/invite-links/join",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const raw = (request.body ?? {}) as { token?: unknown };
      const token = typeof raw.token === "string" ? raw.token : "";
      const { id: userId, clerkUserId } = request.authUser!;
      let verifiedEmail: string | null;
      try {
        verifiedEmail = await fetchVerifiedPrimaryEmail(clerkUserId);
      } catch (err) {
        request.log.warn({ err, userId }, "invite link: Clerk lookup failed");
        return send(reply, refuse(503, "clerk_unavailable", "people_failed"));
      }
      const out = await joinByLink(fastify, {
        token,
        userId,
        verifiedEmail,
        limits: limits(),
      });
      if (!out.ok) {
        if (out.workspaceId)
          request.log.info(
            { workspaceId: out.workspaceId, userId, error: out.refusal.error },
            "invite link: join refused"
          );
        return send(reply, out.refusal);
      }
      if (out.joined) {
        request.log.info(
          { workspaceId: out.workspaceId, userId, role: out.role },
          "invite link: joined"
        );
        publishRoomChange(fastify, out.workspaceId, userId, "people");
      }
      return { workspaceId: out.workspaceId, joined: out.joined } satisfies JoinByLinkReply;
    }
  );

  /** An open (not claimed, not cancelled, not expired) invite of this workspace, under the owner's RLS. */
  const openInvite = (workspaceId: string, inviteId: string) =>
    and(
      eq(workspaceInvites.id, inviteId),
      eq(workspaceInvites.workspaceId, workspaceId),
      isNull(workspaceInvites.claimedAt),
      isNull(workspaceInvites.cancelledAt),
      gt(workspaceInvites.expiresAt, new Date())
    );

  fastify.patch("/workspaces/:id/invites/:inviteId", async (request, reply) => {
    const { id, inviteId } = request.params as { id: string; inviteId: string };
    const { id: userId, activeOrgId: orgId } = request.authUser!;
    const patch = parsePatch(request.body);
    if (!patch) return send(reply, refuse(400, "invalid_request", "people_failed"));
    const out = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const r = await roleOrRefusal(tx, id, userId, true);
      if ("refusal" in r) return r;
      const rows = await tx
        .update(workspaceInvites)
        .set({
          ...(patch.role ? { role: dbRoleOf(patch.role) } : {}),
          ...(patch.pays !== undefined ? { paysFromWorkspace: patch.pays } : {}),
        })
        .where(openInvite(id, inviteId))
        .returning({ id: workspaceInvites.id });
      if (rows.length === 0) return { refusal: refuse(404, "invite_not_found", "people_failed") };
      return { ok: true as const };
    });
    if ("refusal" in out) return send(reply, out.refusal);
    publishRoomChange(fastify, id, userId, "people");
    return { ok: true };
  });

  fastify.delete("/workspaces/:id/invites/:inviteId", async (request, reply) => {
    const { id, inviteId } = request.params as { id: string; inviteId: string };
    const { id: userId, activeOrgId: orgId } = request.authUser!;
    const out = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const r = await roleOrRefusal(tx, id, userId, true);
      if ("refusal" in r) return r;
      // Kept, marked cancelled: it never claims, and its place is free at once.
      await tx
        .update(workspaceInvites)
        .set({ cancelledAt: new Date() })
        .where(openInvite(id, inviteId));
      return { ok: true as const };
    });
    if ("refusal" in out) return send(reply, out.refusal);
    publishRoomChange(fastify, id, userId, "people");
    return reply.status(204).send();
  });
}
