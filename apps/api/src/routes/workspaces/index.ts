import { deleteWorkspaceObjects } from "../../lib/gcs-cleanup.js";
import type { FastifyInstance } from "fastify";
import { and, eq, inArray, isNull, max as sqlMax, sql } from "drizzle-orm";
import { workspaces, workspaceMembers, workspaceFolders } from "../../db/schema.js";
import type { WorkspaceStatus } from "../../db/schema.js";
import {
  createWorkspaceSchema,
  reorderWorkspacesV2Schema,
  updateWorkspaceSchema,
} from "@simplesurface/shared";
import { listUserWorkspaces, requireWorkspaceAccess } from "../../lib/authz.js";
import { withRLS } from "../../db/with-rls.js";
import { duplicateWorkspaceForUser } from "../../lib/admin/duplicate-workspace.js";
import { collabEnabled, collabLines } from "../../moe-content/collab.js";
import { claimOnListLoad } from "../../lib/collab/claim.js";
import { offeredLook } from "../../simpleslides/look-pick.js";
import {
  inWorkspaceLooks,
  isWorkspaceLookId,
  loadWorkspaceLooks,
} from "../../simpleslides/bench/workspace-looks.js";

const LIST_STATUS_VALUES = new Set(["active", "archived", "all"]);

export default async function workspaceRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get("/workspaces", async (request, reply) => {
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;
    // Sprint 3 (G-1) — ?status=active|archived|all. Defaults to
    // "active" so the sidebar tree + dashboard cards never show
    // archived workspaces unless a caller explicitly asks (the
    // dashboard's Archived filter passes ?status=archived).
    const rawStatus = (request.query as { status?: string } | undefined)?.status;
    if (rawStatus !== undefined && !LIST_STATUS_VALUES.has(rawStatus)) {
      return reply
        .status(400)
        .send({ error: "invalid_status", allowed: ["active", "archived", "all"] });
    }
    const status = (rawStatus as WorkspaceStatus | "all" | undefined) ?? "active";

    // K1 — collaboration's switch (setting:collab.enabled), one for every workspace.
    const collab = collabEnabled() === 1;
    // K3 — a place held for this person turns into their membership here, before the list is read, so the workspace
    // is in the list this load. Never under impersonation (a GET must not write as someone else), never fails the list.
    if (collab && !request.impersonation) await claimOnListLoad(fastify, request.authUser!);

    // Returns every workspace the user has ANY role in, not just
    // owned. Invited members (editors / viewers) see the
    // workspaces they belong to alongside owned ones.
    const rows = await withRLS(fastify.db, { userId, orgId }, (tx) =>
      listUserWorkspaces(tx, userId, status, { people: collab })
    );
    return rows.map((w) => ({ ...w, features: { collab } }));
  });

  // K1 — every collaboration line (copy:collab.LINES): the shared defaults with the Bench's edits over them. Answers
  // whether the switch is on or off, so the web never meets a 404 here.
  fastify.get("/workspaces/collab-lines", async () => ({ lines: collabLines() }));

  fastify.post("/workspaces", async (request, reply) => {
    const parsed = createWorkspaceSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: "invalid_request",
        details: parsed.error.flatten(),
      });
    }

    const userId = request.authUser!.id;
    // Sprint 7: every workspace lives under an org. The active org
    // comes from the Clerk JWT's `org_id` claim (or the test-only
    // `x-test-clerk-org-id` header); if none is set the client
    // hasn't picked an org, and we can't create a workspace on
    // their behalf.
    const orgId = request.authUser!.activeOrgId;
    if (!orgId) {
      return reply.status(400).send({ error: "active_org_required" });
    }
    const { name, description } = parsed.data;

    // Sprint 7.2: both INSERTs share one RLS-scoped transaction so
    // (a) they either both succeed or both roll back, and (b) the
    // session variables cover the workspace_members insert whose
    // RLS policy gates on `user_id = app_current_user_id()`.
    // Send AFTER the transaction commits — see the long note on POST /folders.
    // `reply.send()` inside a `withRLS` callback flushes the response before
    // COMMIT, so a caller can be told "201 Created" and then not see its own
    // write on an immediate re-read. Here the hazard is worse than for folders:
    // the `workspaces` row and its `workspace_members` owner row are inserted
    // in the SAME transaction, so a pre-commit reader could observe neither.
    const workspace = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const [created] = await tx
        .insert(workspaces)
        .values({ name, description: description ?? null, ownerId: userId, orgId })
        .returning();

      const [{ tail }] = await tx
        .select({ tail: sqlMax(workspaceMembers.position) })
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.userId, userId), isNull(workspaceMembers.folderId)));
      const nextPosition = tail == null ? 0 : tail + 1;

      await tx.insert(workspaceMembers).values({
        workspaceId: created.id,
        userId,
        role: "owner",
        position: nextPosition,
      });

      return created;
    });

    return reply.status(201).send(workspace);
  });

  fastify.get("/workspaces/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;

    return withRLS(fastify.db, { userId, orgId }, async (tx) => {
      // Any member can read the workspace record.
      const access = await requireWorkspaceAccess(tx, reply, id, userId);
      if (!access) return;

      const [workspace] = await tx.select().from(workspaces).where(eq(workspaces.id, id)).limit(1);
      if (!workspace) return reply.status(404).send({ error: "workspace_not_found" });
      return { ...workspace, role: access.role };
    });
  });

  fastify.post("/workspaces/:id/duplicate", async (request, reply) => {
    const { id } = request.params as { id: string };
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;
    if (!orgId) return reply.status(400).send({ error: "active_org_required" });

    const source = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const access = await requireWorkspaceAccess(tx, reply, id, userId);
      if (!access) return null;
      const [row] = await tx.select().from(workspaces).where(eq(workspaces.id, id)).limit(1);
      return row ?? null;
    });
    if (!source) return;

    const result = await duplicateWorkspaceForUser({
      sourceWorkspaceId: id,
      sourceName: source.name,
      sourceDescription: source.description,
      userId,
      orgId,
    });

    if (!result) return reply.status(404).send({ error: "workspace_not_found" });
    return reply.status(201).send(result.workspace);
  });

  fastify.patch("/workspaces/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;
    const parsed = updateWorkspaceSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }
    // Looks (S4): the default look for new decks, only one offered now (null clears it). Editor or higher, as below.
    // S7: one of this workspace's own looks (its templates, `ws-…`) is offered too; another workspace's is not.
    const look = parsed.data.defaultLook;

    const UNKNOWN_LOOK = Symbol("unknown_look");
    const out = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      // Renaming / editing metadata requires editor or higher.
      const access = await requireWorkspaceAccess(tx, reply, id, userId, {
        minRole: "editor",
      });
      if (!access) return;
      let lookId: string | undefined;
      if (typeof look === "string") {
        const own = isWorkspaceLookId(look) ? await loadWorkspaceLooks(tx, id) : [];
        lookId = inWorkspaceLooks(id, own, () => offeredLook(look)?.id);
        // Refused after the transaction ends (nothing was written): the sentinel, sent below.
        if (!lookId) return UNKNOWN_LOOK;
      }

      const [updated] = await tx
        .update(workspaces)
        .set({
          ...parsed.data,
          ...(lookId ? { defaultLook: lookId } : {}),
          updatedAt: new Date(),
        })
        .where(eq(workspaces.id, id))
        .returning();

      return updated;
    });
    if (out === UNKNOWN_LOOK) return reply.status(400).send({ error: "unknown_look" });
    return out;
  });

  /**
   * Sprint 3 (G-1) — archive / unarchive a workspace.
   *
   * Archiving is reversible (unlike DELETE, which is owner-only and
   * destroys the workspace's canvas/doc/file contents): it just flips
   * `status` so the workspace drops out of the default GET /workspaces
   * list. Gated at editor-or-higher — same role floor as PATCH
   * /workspaces/:id (rename/edit metadata) rather than DELETE's
   * owner-only floor, because the action can always be undone by any
   * editor+ member re-opening the Archived filter and unarchiving.
   */
  fastify.patch("/workspaces/:id/archive", async (request, reply) => {
    const { id } = request.params as { id: string };
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;

    return withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const access = await requireWorkspaceAccess(tx, reply, id, userId, {
        minRole: "editor",
      });
      if (!access) return;

      const [updated] = await tx
        .update(workspaces)
        .set({ status: "archived", updatedAt: new Date() })
        .where(eq(workspaces.id, id))
        .returning();

      return updated;
    });
  });

  fastify.patch("/workspaces/:id/unarchive", async (request, reply) => {
    const { id } = request.params as { id: string };
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;

    return withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const access = await requireWorkspaceAccess(tx, reply, id, userId, {
        minRole: "editor",
      });
      if (!access) return;

      const [updated] = await tx
        .update(workspaces)
        .set({ status: "active", updatedAt: new Date() })
        .where(eq(workspaces.id, id))
        .returning();

      return updated;
    });
  });

  /**
   * Sprint 17.4.1 — POST /workspaces/reorder.
   *
   * Sets `workspace_members.position` for the calling user according
   * to the array index of each id in the body. Idempotent: posting
   * the same orderedIds twice produces the same final state.
   *
   * # Authorization
   *
   * Each id in orderedIds MUST be a workspace the calling user is a
   * member of (RLS would reject the UPDATE anyway, but we check
   * up-front so we can return a clean 403 instead of a confusing
   * partial-success). We use a single membership query then a single
   * UPDATE batch via a CASE expression — one round-trip to the DB.
   *
   * # Why not per-row UPDATE in a loop
   *
   * 50 workspaces = 50 UPDATEs in a loop, ~50ms latency. One CASE
   * expression UPDATE: ~3ms. The CASE shape is:
   *   UPDATE workspace_members
   *   SET position = CASE workspace_id
   *     WHEN $1::uuid THEN 0
   *     WHEN $2::uuid THEN 1
   *     ...
   *   END
   *   WHERE user_id = $u AND workspace_id IN ($1, $2, ...)
   *
   * # Partial submissions
   *
   * The client can post a subset of their accessible workspaces (e.g.
   * only the ones currently rendered in a virtualized list). Workspaces
   * NOT in orderedIds are not touched — their existing position survives.
   * In practice the dnd-kit sidebar always sends the full rendered list.
   */
  fastify.post("/workspaces/reorder", async (request, reply) => {
    const parsed = reorderWorkspacesV2Schema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }
    const { orderedIds, folderId } = parsed.data;
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;

    // Flush the response AFTER the RLS tx commits (#641 pattern): interim 403s
    // reply + `return false`; the 204 is sent once withRLS resolves.
    const ok = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      // Up-front membership check — every id must be a workspace the
      // user belongs to. RLS would also block, but a clean 403 with
      // the offending ids is friendlier than the silent zero-row UPDATE.
      const memberships = await tx
        .select({ workspaceId: workspaceMembers.workspaceId })
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.userId, userId),
            inArray(workspaceMembers.workspaceId, orderedIds)
          )
        );
      const memberSet = new Set(memberships.map((m) => m.workspaceId));
      const unauthorized = orderedIds.filter((id) => !memberSet.has(id));
      if (unauthorized.length > 0) {
        reply.status(403).send({ error: "not_member_of_workspaces", workspaceIds: unauthorized });
        return false;
      }

      // Sprint 17.4.2 — if folderId is provided, verify the user owns
      // it before assigning workspaces to it. ON DELETE SET NULL
      // already prevents broken FKs but a clean 403 vs a silent NULL
      // assignment is friendlier.
      if (folderId !== undefined && folderId !== null) {
        const [folder] = await tx
          .select({ id: workspaceFolders.id })
          .from(workspaceFolders)
          .where(and(eq(workspaceFolders.id, folderId), eq(workspaceFolders.userId, userId)))
          .limit(1);
        if (!folder) {
          reply.status(403).send({ error: "not_owner_of_folder", folderId });
          return false;
        }
      }

      // Build the CASE expression for `position`. Drizzle's `sql`
      // template handles parameter binding so we never interpolate
      // user input directly.
      const cases = orderedIds.map((id, i) => sql`WHEN ${id}::uuid THEN ${i}::int`);
      const positionExpr = sql.join([sql`CASE workspace_id`, ...cases, sql`END`], sql.raw(" "));

      // Sprint 17.4.2 — when folderId is undefined, only positions
      // are updated (back-compat). When set (uuid OR explicit null),
      // also rewrite folder_id to that value.
      const setClause: { position: typeof positionExpr; folderId?: string | null } = {
        position: positionExpr,
      };
      if (folderId !== undefined) {
        setClause.folderId = folderId;
      }

      await tx
        .update(workspaceMembers)
        .set(setClause)
        .where(
          and(
            eq(workspaceMembers.userId, userId),
            inArray(workspaceMembers.workspaceId, orderedIds)
          )
        );

      return true;
    });
    if (!ok) return;
    return reply.status(204).send();
  });

  fastify.delete("/workspaces/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;

    // Flush the response AFTER the RLS tx commits (#641 pattern): the
    // access-denied 403 is sent inside; the 204 waits for the commit.
    const ok = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      // Only the owner deletes.
      const access = await requireWorkspaceAccess(tx, reply, id, userId, {
        minRole: "owner",
      });
      if (!access) return false;

      await tx.delete(workspaceMembers).where(eq(workspaceMembers.workspaceId, id));
      await tx.delete(workspaces).where(eq(workspaces.id, id));

      return true;
    });
    if (!ok) return;
    // The rows are gone (the database cascades); the uploaded and made files under the workspace's bucket prefixes would
    // be left with no row to find them. They go now, after the commit: best-effort (a bucket hiccup never fails the
    // delete) and logged, with the id, for the backfill script. The reply does not wait on the bucket.
    void deleteWorkspaceObjects([id])
      .then((r) => {
        if (r.failed.length)
          fastify.log.error(
            { workspaceId: id, failed: r.failed },
            "workspace delete: its bucket files were not all removed"
          );
      })
      .catch((err: unknown) =>
        fastify.log.error(
          { err, workspaceId: id },
          "workspace delete: the bucket could not be reached"
        )
      );
    return reply.status(204).send();
  });
}
