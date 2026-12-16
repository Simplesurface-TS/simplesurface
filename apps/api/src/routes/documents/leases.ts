/**
 * K7 — check-out, on the web.
 *
 *   GET  /workspaces/:workspaceId/leases     → WorkspaceLeasesReply (every live check-out; `team`: two or more people)
 *   POST /documents/:id/lease                → check out (Can edit and the owner)
 *   POST /documents/:id/lease/checkin        → check in: a version, then let go (the holder) { note? }
 *   POST /documents/:id/lease/release        → release: a version, then let go (the holder or the owner)
 *
 * The caller's access is read under RLS first; the lease itself is written on the privileged handle
 * (lib/collab/leases.ts). Refusals carry a copy:collab.LINES id (`line`) and the lease that stands, so the web says
 * who holds it in the Bench's words. A workspace of one has no check-out: it edits as before.
 */
import type { FastifyPluginAsync, FastifyReply } from "fastify";
import { and, eq, gte, isNull, sql } from "drizzle-orm";
import type { LeaseActionReply, WorkspaceLeasesReply } from "@simplesurface/shared";
import { documents, itemLeases } from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";
import { getWorkspaceRole, requireWorkspaceAccess } from "../../lib/authz.js";
import {
  endLease,
  finishExpired,
  leaseMs,
  leaseTypeOf,
  leaseWire,
  liveLeaseOf,
  lockHours,
  membersIn,
  takeLease,
} from "../../lib/collab/leases.js";
import { closeSimpledocConnections } from "../../lib/simpledoc/hocuspocus.js";
import { moeChangingLine } from "../../lib/deck-edit-hold.js";
import { moeEditsFor } from "../moe/deck-edit-services.js";

type Ctx = { userId: string; orgId: string | null };

const leaseRoutes: FastifyPluginAsync = async (fastify) => {
  const auth = { onRequest: [fastify.authenticate] };
  const ctxOf = (request: { authUser?: { id: string; activeOrgId: string | null } }): Ctx => ({
    userId: request.authUser!.id,
    orgId: request.authUser!.activeOrgId,
  });

  /** The document, its type for check-out, and the caller's role, under the caller's RLS. Sends the refusal. */
  async function docAccess(reply: FastifyReply, ctx: Ctx, id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      reply.status(404).send({ error: "document_not_found" });
      return null;
    }
    const found = await withRLS(fastify.db, ctx, async (tx) => {
      const [doc] = await tx
        .select({
          id: documents.id,
          workspaceId: documents.workspaceId,
          format: documents.format,
        })
        .from(documents)
        .where(and(eq(documents.id, id), isNull(documents.deletedAt)))
        .limit(1);
      if (!doc) return null;
      const role = await getWorkspaceRole(tx, doc.workspaceId, ctx.userId);
      return role ? { ...doc, role } : null;
    });
    if (!found) {
      reply.status(404).send({ error: "document_not_found" });
      return null;
    }
    const type = leaseTypeOf(found.format);
    if (!type) {
      reply.status(400).send({ error: "no_check_out" });
      return null;
    }
    // A workspace of one has no check-out: nothing to take or give back.
    if ((await membersIn(fastify, found.workspaceId)) <= 1) {
      reply.status(409).send({ error: "solo_workspace" });
      return null;
    }
    await finishExpired(fastify, { itemIds: [found.id] });
    return { ...found, type };
  }

  const heldReply = async (reply: FastifyReply, itemId: string) => {
    const now = await liveLeaseOf(fastify, itemId);
    return reply.status(409).send({
      error: "checked_out",
      line: "holder",
      lease: now ? await leaseWire(fastify, now) : null,
    });
  };

  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/leases",
    auth,
    async (request, reply) => {
      const ctx = ctxOf(request);
      const { workspaceId } = request.params;
      const ok = await withRLS(fastify.db, ctx, (tx) =>
        requireWorkspaceAccess(tx, reply, workspaceId, ctx.userId)
      );
      if (!ok) return;
      // The lapses seen here are finished here: their versions written, the rows let go.
      // (one whose version can't be written stays for the next look; the list shows only live check-outs either way)
      await finishExpired(fastify, { workspaceId }).catch(() => undefined);
      const team = (await membersIn(fastify, workspaceId)) > 1;
      const rows = await withRLS(fastify.db, ctx, (tx) =>
        tx
          .select()
          .from(itemLeases)
          .where(
            and(eq(itemLeases.workspaceId, workspaceId), gte(itemLeases.expiresAt, sql`now()`))
          )
      );
      // Decks S4: a lease Moe holds for a change to slides carries the editor's line (the bar shows no Check in).
      const moe = rows.some((r) => r.itemType === "file")
        ? await moeEditsFor(fastify, workspaceId).catch(() => new Map())
        : new Map();
      const leases = await Promise.all(
        rows.map(async (r) => {
          const wire = await leaseWire(fastify, r);
          const e = moe.get(r.itemId);
          return e ? { ...wire, moe: moeChangingLine(e) } : wire;
        })
      );
      return reply.send({
        me: ctx.userId,
        team,
        lockHours: lockHours(),
        leases,
      } satisfies WorkspaceLeasesReply);
    }
  );

  fastify.post<{ Params: { id: string } }>("/documents/:id/lease", auth, async (request, reply) => {
    const ctx = ctxOf(request);
    const doc = await docAccess(reply, ctx, request.params.id);
    if (!doc) return;
    if (doc.role === "viewer")
      return reply.status(403).send({ error: "can_view", line: "can_view" });
    const got = await takeLease(fastify, {
      itemId: doc.id,
      workspaceId: doc.workspaceId,
      itemType: doc.type,
      userId: ctx.userId,
      ms: leaseMs(),
    });
    if (!got) return heldReply(reply, doc.id);
    // Everyone's editor reopens under the new rights: the holder's writable, the others' read-only.
    if (doc.type === "simpledoc") closeSimpledocConnections(fastify, [doc.id]);
    return reply.send({
      lease: await leaseWire(fastify, got),
    } satisfies LeaseActionReply);
  });

  fastify.post<{ Params: { id: string }; Body: { note?: unknown } }>(
    "/documents/:id/lease/checkin",
    auth,
    async (request, reply) => {
      const ctx = ctxOf(request);
      const doc = await docAccess(reply, ctx, request.params.id);
      if (!doc) return;
      const note = typeof request.body?.note === "string" ? request.body.note.slice(0, 200) : null;
      const ended = await endLease(fastify, {
        itemId: doc.id,
        end: "checkin",
        holder: ctx.userId,
        note,
      });
      if (!ended) return heldReply(reply, doc.id);
      return reply.send({
        lease: null,
        ...(ended.version != null ? { version: ended.version } : {}),
      } satisfies LeaseActionReply);
    }
  );

  fastify.post<{ Params: { id: string } }>(
    "/documents/:id/lease/release",
    auth,
    async (request, reply) => {
      const ctx = ctxOf(request);
      const doc = await docAccess(reply, ctx, request.params.id);
      if (!doc) return;
      const now = await liveLeaseOf(fastify, doc.id);
      if (!now) return reply.send({ lease: null } satisfies LeaseActionReply);
      // The holder lets go of their own; the owner of anyone's.
      if (now.holderId !== ctx.userId && doc.role !== "owner")
        return reply.status(403).send({ error: "owner_only", line: "holder" });
      const ended = await endLease(fastify, {
        itemId: doc.id,
        end: now.holderId === ctx.userId ? "checkin" : "released",
        by: ctx.userId,
      });
      return reply.send({
        lease: null,
        ...(ended?.version != null ? { version: ended.version } : {}),
      } satisfies LeaseActionReply);
    }
  );
};

export default leaseRoutes;
