/**
 * Sprint 17.4.2 — workspace folder CRUD + reorder.
 *
 * Per-user folder buckets that group workspaces in the dnd-kit
 * sidebar. 1-level nesting (Joshua Option B): folders contain
 * workspaces, no folders within folders.
 *
 * Routes (all authenticated, user-scoped via `user_id =
 * app_current_user_id()` RLS):
 *
 *   GET    /folders             — list the user's folders, ORDER BY position
 *   POST   /folders             — create a folder; lands at position = (max + 1)
 *   PATCH  /folders/:id         — rename
 *   DELETE /folders/:id         — delete (workspaces inside fall back to top level via ON DELETE SET NULL)
 *   POST   /folders/reorder     — set positions from an ordered id array
 *
 * # Why a top-level mount instead of nesting under /workspaces
 *
 * Folders are a per-USER concept (the user's sidebar organization)
 * rather than per-WORKSPACE. Mounting under /workspaces would imply
 * the wrong scope and would conflict with workspace-id path params
 * downstream.
 */

import type { FastifyInstance } from "fastify";
import { and, eq, sql, max as sqlMax, inArray } from "drizzle-orm";
import { workspaceFolders } from "../../db/schema.js";
import {
  createFolderSchema,
  reorderFoldersSchema,
  updateFolderSchema,
} from "@simplesurface/shared";
import { withRLS } from "../../db/with-rls.js";

export default async function folderRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get("/folders", async (request) => {
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;
    return withRLS(fastify.db, { userId, orgId }, async (tx) => {
      return tx
        .select()
        .from(workspaceFolders)
        .where(eq(workspaceFolders.userId, userId))
        .orderBy(workspaceFolders.position, workspaceFolders.createdAt);
    });
  });

  fastify.post("/folders", async (request, reply) => {
    const parsed = createFolderSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;
    const { name } = parsed.data;

    // Do the work inside the RLS transaction, but SEND AFTER IT COMMITS.
    //
    // `withRLS` wraps the callback in a real transaction (SET LOCAL +
    // BEGIN/COMMIT). `reply.send()` flushes the HTTP response to the socket
    // the moment it is called — so calling it *inside* the callback lets a
    // client observe `201 Created` BEFORE the row is committed. A caller that
    // immediately re-reads (refetch the folder list, or a test's follow-up
    // SELECT on another connection) can legitimately not see its own write.
    //
    // That is exactly the `workspace-order.test.ts` flake ("expected undefined
    // to be 8" at the post-create SELECT): the assertion won the race against
    // COMMIT. In production the HTTP round-trip usually hides it; in-process
    // `fastify.inject` has no such cushion, so the test surfaced a real
    // read-after-write hazard rather than a test bug.
    const folder = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      // New folder lands at the bottom of the user's folder list.
      // (Convention: new things at the bottom, like Notion. Some
      // analysts prefer top-of-list — out of scope here, can flip
      // later via a setting if it comes up.)
      const [{ tail }] = await tx
        .select({ tail: sqlMax(workspaceFolders.position) })
        .from(workspaceFolders)
        .where(eq(workspaceFolders.userId, userId));
      const nextPosition = tail == null ? 0 : tail + 1;

      const [created] = await tx
        .insert(workspaceFolders)
        .values({ userId, name: name.trim(), position: nextPosition })
        .returning();
      return created;
    });

    return reply.status(201).send(folder);
  });

  fastify.patch("/folders/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = updateFolderSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;

    return withRLS(fastify.db, { userId, orgId }, async (tx) => {
      // RLS guarantees the user can only see / mutate their own
      // folders, so the WHERE id = $1 is sufficient — no separate
      // ownership check.
      const [updated] = await tx
        .update(workspaceFolders)
        .set({
          ...(parsed.data.name !== undefined ? { name: parsed.data.name.trim() } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(workspaceFolders.id, id), eq(workspaceFolders.userId, userId)))
        .returning();
      if (!updated) return reply.status(404).send({ error: "folder_not_found" });
      return updated;
    });
  });

  fastify.delete("/folders/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;

    // Flush the response AFTER the RLS tx commits (same race class #641 fixed
    // for CREATE): a reply.send inside withRLS acked the delete pre-commit.
    const deleted = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      // Workspaces inside the folder fall back to top level via the
      // ON DELETE SET NULL FK on workspace_members.folder_id —
      // no manual fixup needed.
      const result = await tx
        .delete(workspaceFolders)
        .where(and(eq(workspaceFolders.id, id), eq(workspaceFolders.userId, userId)))
        .returning({ id: workspaceFolders.id });
      return result.length > 0;
    });
    if (!deleted) return reply.status(404).send({ error: "folder_not_found" });
    return reply.status(204).send();
  });

  fastify.post("/folders/reorder", async (request, reply) => {
    const parsed = reorderFoldersSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }
    const { orderedIds } = parsed.data;
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;

    // Flush the response AFTER the RLS tx commits (#641 pattern): the interim
    // 403 is sent inside; the 204 waits for the commit.
    const ok = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      // Up-front ownership check — every id must be a folder this
      // user owns. RLS would also block, but a clean 403 is cleaner
      // than a silent zero-row UPDATE.
      const owned = await tx
        .select({ id: workspaceFolders.id })
        .from(workspaceFolders)
        .where(and(eq(workspaceFolders.userId, userId), inArray(workspaceFolders.id, orderedIds)));
      const ownedSet = new Set(owned.map((r) => r.id));
      const notOwned = orderedIds.filter((id) => !ownedSet.has(id));
      if (notOwned.length > 0) {
        reply.status(403).send({ error: "not_owner_of_folders", folderIds: notOwned });
        return false;
      }

      // CASE-expression UPDATE — one round-trip regardless of count.
      const cases = orderedIds.map((id, i) => sql`WHEN ${id}::uuid THEN ${i}::int`);
      const positionExpr = sql.join([sql`CASE id`, ...cases, sql`END`], sql.raw(" "));

      await tx
        .update(workspaceFolders)
        .set({ position: positionExpr })
        .where(and(eq(workspaceFolders.userId, userId), inArray(workspaceFolders.id, orderedIds)));

      return true;
    });
    if (!ok) return;
    return reply.status(204).send();
  });
}
