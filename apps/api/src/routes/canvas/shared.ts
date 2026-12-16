/**
 * K4 — shared blocks on personal canvases (collaboration V1, without live). Each person keeps their own canvas
 * (canvas_states, one row per person); a block they share goes to the workspace's Shared list (canvas_shared_blocks)
 * and lands on nobody's canvas until that person pulls it. Their place for it is a placement in their own row.
 *
 *   GET    /workspaces/:id/canvas/shared                      the Shared list, notes, and my blocks the owner took back
 *   POST   /workspaces/:id/canvas/shared                      share { blockIds } (yours; the connected set goes too)
 *   PUT    /workspaces/:id/canvas/shared/:blockId             edit its content { block } (author only; version + 1)
 *   DELETE /workspaces/:id/canvas/shared/:blockId             unshare (author or owner; the author keeps theirs)
 *   POST   /workspaces/:id/canvas/shared/:blockId/pull        put it on my canvas { x, y, w?, h? }
 *   POST   /workspaces/:id/canvas/shared/:blockId/copy        a copy of it, as a plain block of mine (not saved here)
 *   POST   /workspaces/:id/canvas/shared/:blockId/notes       a note on it { text } (any member, Can view too)
 *   DELETE /workspaces/:id/canvas/shared/:blockId/notes/:noteId   remove a note (its author, the block's, the owner)
 *   PATCH  /workspaces/:id/canvas/placements                  move, resize, hide or show { placements }
 *   POST   /workspaces/:id/canvas/placements/remove           take off my canvas { ids } (back to the list)
 *
 * The placement routes never bump the canvas `version`: the canvas PUT does not carry placements, so the two writers
 * never meet. RLS (migration 0132) makes the same author / owner / viewer rules true at the database.
 *
 * K5 — once a share, edit, unshare or note has committed, the route tells every member's canvas through the
 * workspace's live document (lib/collab/canvas-live.ts). Placements are personal and never go there.
 */
import type { FastifyInstance, FastifyReply } from "fastify";
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import {
  editSharedBlockSchema,
  patchPlacementsSchema,
  pullSharedBlockSchema,
  removePlacementsSchema,
  shareBlocksSchema,
  sharedNoteSchema,
  type CanvasBlock,
  type CanvasConnection,
  type CanvasPlacement,
  type SharedBlockEntry,
  type SharedListResponse,
} from "@simplesurface/shared";
import { canvasSharedBlocks, canvasStates, users, workspaceMembers } from "../../db/schema.js";
import type { Database } from "../../db/index.js";
import { withRLS } from "../../db/with-rls.js";
import { requireWorkspaceAccess } from "../../lib/authz.js";
import { publishCanvasChanges, type CanvasLiveChange } from "../../lib/collab/canvas-live.js";
import {
  asShared,
  connectedSet,
  copyOfShared,
  isOwnBlock,
  linksWithin,
  noteBlock,
  sameLinks,
  sharedContent,
} from "../../lib/canvas-shared.js";

/** withRLS hands its callback the transaction typed as the database. */
type Tx = Database;
interface Ctx {
  workspaceId: string;
  userId: string;
}

const isNote = (b: CanvasBlock) => !!b.noteOn && b.data?.type === "note";

/** The caller's canvas row, locked for this transaction; created (version 0, empty) when they have none yet. */
async function myRowForUpdate(tx: Tx, { workspaceId, userId }: Ctx) {
  const where = and(eq(canvasStates.workspaceId, workspaceId), eq(canvasStates.userId, userId));
  const [row] = await tx
    .select({ blocks: canvasStates.blocks, placements: canvasStates.sharedPlacements })
    .from(canvasStates)
    .where(where)
    .for("update")
    .limit(1);
  if (row) return { blocks: (row.blocks ?? []) as CanvasBlock[], placements: row.placements ?? [] };
  // Version 0: the client's first save (version 1) must not meet a 409.
  await tx
    .insert(canvasStates)
    .values({ workspaceId, userId, blocks: [], connections: [], version: 0, updatedBy: userId })
    .onConflictDoNothing();
  return { blocks: [] as CanvasBlock[], placements: [] as CanvasPlacement[] };
}

async function writePlacements(
  tx: Tx,
  { workspaceId, userId }: Ctx,
  placements: CanvasPlacement[]
) {
  await tx
    .update(canvasStates)
    .set({ sharedPlacements: placements })
    .where(and(eq(canvasStates.workspaceId, workspaceId), eq(canvasStates.userId, userId)));
}

async function liveRow(tx: Tx, workspaceId: string, blockId: string) {
  const [row] = await tx
    .select()
    .from(canvasSharedBlocks)
    .where(
      and(
        eq(canvasSharedBlocks.workspaceId, workspaceId),
        eq(canvasSharedBlocks.blockId, blockId),
        isNull(canvasSharedBlocks.unsharedAt)
      )
    )
    .limit(1);
  return row ?? null;
}

/**
 * The caller's live shared blocks follow their canvas: content changed → new content, version + 1; links → the drawn
 * connections whose both ends are now shared. Called by the canvas PUT and after a share. A block missing from the
 * canvas (deleted there) is left as it is: it stays shared, back in the Shared list.
 *
 * Returns what changed (K5), for the live document once the transaction has committed.
 */
export async function syncAuthorShares(
  tx: Tx,
  input: Ctx & { blocks: readonly CanvasBlock[]; connections: readonly CanvasConnection[] }
): Promise<CanvasLiveChange[]> {
  const rows = await tx
    .select({
      blockId: canvasSharedBlocks.blockId,
      block: canvasSharedBlocks.block,
      links: canvasSharedBlocks.links,
    })
    .from(canvasSharedBlocks)
    .where(
      and(
        eq(canvasSharedBlocks.workspaceId, input.workspaceId),
        eq(canvasSharedBlocks.authorId, input.userId),
        isNull(canvasSharedBlocks.unsharedAt)
      )
    );
  if (!rows.length) return [];
  const changes: CanvasLiveChange[] = [];
  const byId = new Map(input.blocks.map((b) => [b.id, b]));
  const links = linksWithin(input.connections, new Set(rows.map((r) => r.blockId)));
  for (const row of rows) {
    const block = byId.get(row.blockId);
    const nextLinks = block ? (links.get(row.blockId) ?? []) : (row.links as CanvasConnection[]);
    const changed =
      !!block && sharedContent(block) !== sharedContent(row.block as CanvasBlock) && !isNote(block);
    const linksChanged = !sameLinks(nextLinks, row.links as CanvasConnection[]);
    if (!changed && !linksChanged) continue;
    const [done] = await tx
      .update(canvasSharedBlocks)
      .set({
        ...(changed
          ? {
              block: asShared(block!, input.blocks, input.userId),
              version: sql`${canvasSharedBlocks.version} + 1`,
              updatedAt: new Date(),
            }
          : {}),
        links: nextLinks,
      })
      .where(
        and(
          eq(canvasSharedBlocks.workspaceId, input.workspaceId),
          eq(canvasSharedBlocks.blockId, row.blockId),
          eq(canvasSharedBlocks.authorId, input.userId)
        )
      )
      .returning({ version: canvasSharedBlocks.version });
    if (done)
      changes.push({ blockId: row.blockId, op: changed ? "edit" : "links", v: done.version });
  }
  return changes;
}

function entryOf(
  row: typeof canvasSharedBlocks.$inferSelect,
  names: Map<string, string>,
  here: Set<string>
): SharedBlockEntry {
  return {
    blockId: row.blockId,
    authorId: row.authorId,
    authorName: names.get(row.authorId) ?? "",
    authorHere: here.has(row.authorId),
    block: row.block as CanvasBlock,
    links: (row.links ?? []) as CanvasConnection[],
    version: row.version,
    sharedAt: row.sharedAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** A person's name as everyone in the workspace reads it: their name, else their address before the @. */
async function namesOf(tx: Tx, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await tx
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(inArray(users.id, [...new Set(ids)]));
  return new Map(rows.map((u) => [u.id, u.name?.trim() || u.email.split("@")[0] || ""]));
}

const refuse = (reply: FastifyReply, status: number, error: string) => {
  reply.status(status).send({ error });
  return null;
};

export default async function canvasSharedRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  const who = (request: { authUser?: { id: string; activeOrgId?: string | null } }) => ({
    userId: request.authUser!.id,
    orgId: request.authUser!.activeOrgId ?? null,
  });

  // The Shared list.
  fastify.get("/workspaces/:workspaceId/canvas/shared", async (request, reply) => {
    const { workspaceId } = request.params as { workspaceId: string };
    const { userId, orgId } = who(request);
    const out = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
      if (!access) return null;
      const live = await tx
        .select()
        .from(canvasSharedBlocks)
        .where(
          and(
            eq(canvasSharedBlocks.workspaceId, workspaceId),
            isNull(canvasSharedBlocks.unsharedAt)
          )
        )
        .orderBy(desc(canvasSharedBlocks.sharedAt), asc(canvasSharedBlocks.blockId));
      const taken = await tx
        .select({ blockId: canvasSharedBlocks.blockId, by: canvasSharedBlocks.unsharedBy })
        .from(canvasSharedBlocks)
        .where(
          and(
            eq(canvasSharedBlocks.workspaceId, workspaceId),
            eq(canvasSharedBlocks.authorId, userId),
            isNotNull(canvasSharedBlocks.unsharedAt),
            isNotNull(canvasSharedBlocks.unsharedBy),
            ne(canvasSharedBlocks.unsharedBy, userId)
          )
        );
      const members = await tx
        .select({ userId: workspaceMembers.userId })
        .from(workspaceMembers)
        .where(eq(workspaceMembers.workspaceId, workspaceId));
      const here = new Set(members.map((m) => m.userId));
      const names = await namesOf(tx, [
        userId,
        ...live.map((r) => r.authorId),
        ...taken.map((t) => t.by!).filter(Boolean),
      ]);
      const [mine] = await tx
        .select({ placements: canvasStates.sharedPlacements })
        .from(canvasStates)
        .where(and(eq(canvasStates.workspaceId, workspaceId), eq(canvasStates.userId, userId)))
        .limit(1);
      const entries = live.map((r) => entryOf(r, names, here));
      const body: SharedListResponse = {
        blocks: entries.filter((e) => !isNote(e.block)),
        notes: entries.filter((e) => isNote(e.block)).reverse(),
        takenBack: taken.map((t) => ({ blockId: t.blockId, byName: names.get(t.by!) ?? "" })),
        placements: mine?.placements ?? [],
        me: { id: userId, name: names.get(userId) ?? "", role: access.role },
      };
      return body;
    });
    if (!out) return;
    return reply.send(out);
  });

  // Share: your blocks, and the blocks they stand on.
  fastify.post("/workspaces/:workspaceId/canvas/shared", async (request, reply) => {
    const { workspaceId } = request.params as { workspaceId: string };
    const { userId, orgId } = who(request);
    const parsed = shareBlocksSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    const out = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
      if (!access) return null;
      // Can view shares nothing of their own: their one write is a note on a shared block (the notes route).
      if (access.role === "viewer") return refuse(reply, 403, "view_only");
      const [row] = await tx
        .select({ blocks: canvasStates.blocks, connections: canvasStates.connections })
        .from(canvasStates)
        .where(and(eq(canvasStates.workspaceId, workspaceId), eq(canvasStates.userId, userId)))
        .limit(1);
      const blocks = ((row?.blocks ?? []) as CanvasBlock[]).filter((b) => isOwnBlock(b, userId));
      const mine = new Set(blocks.map((b) => b.id));
      if (!parsed.data.blockIds.every((id) => mine.has(id)))
        return refuse(reply, 403, "not_your_block");
      const ids = connectedSet(parsed.data.blockIds, blocks);
      const byId = new Map(blocks.map((b) => [b.id, b]));
      const shared: string[] = [];
      const live = new Map<string, CanvasLiveChange>();
      for (const id of ids) {
        const block = asShared(byId.get(id)!, blocks, userId);
        const [done] = await tx
          .insert(canvasSharedBlocks)
          .values({ workspaceId, blockId: id, authorId: userId, block })
          .onConflictDoUpdate({
            target: [canvasSharedBlocks.workspaceId, canvasSharedBlocks.blockId],
            set: {
              block,
              version: sql`${canvasSharedBlocks.version} + 1`,
              sharedAt: sql`CASE WHEN ${canvasSharedBlocks.unsharedAt} IS NULL THEN ${canvasSharedBlocks.sharedAt} ELSE now() END`,
              updatedAt: new Date(),
              unsharedAt: null,
              unsharedBy: null,
            },
            // Someone else's block under the same id is theirs: never overwritten.
            setWhere: eq(canvasSharedBlocks.authorId, userId),
          })
          .returning({ blockId: canvasSharedBlocks.blockId, version: canvasSharedBlocks.version });
        if (done) {
          shared.push(done.blockId);
          live.set(done.blockId, { blockId: done.blockId, op: "share", v: done.version });
        }
      }
      const synced = await syncAuthorShares(tx, {
        workspaceId,
        userId,
        blocks,
        connections: (row?.connections ?? []) as CanvasConnection[],
      });
      // A block shared just now stays "share" (its links may have changed with it); the version is the latest.
      for (const c of synced) {
        const was = live.get(c.blockId);
        live.set(c.blockId, was ? { ...was, v: Math.max(was.v, c.v) } : c);
      }
      return { shared, live: [...live.values()] };
    });
    if (!out) return;
    publishCanvasChanges(fastify, workspaceId, userId, out.live);
    return reply.status(201).send({ shared: out.shared });
  });

  // Edit a shared block's content: the author only.
  fastify.put("/workspaces/:workspaceId/canvas/shared/:blockId", async (request, reply) => {
    const { workspaceId, blockId } = request.params as { workspaceId: string; blockId: string };
    const { userId, orgId } = who(request);
    const parsed = editSharedBlockSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    const out = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId, {
        minRole: "editor",
      });
      if (!access) return null;
      const row = await liveRow(tx, workspaceId, blockId);
      if (!row) return refuse(reply, 404, "not_shared");
      if (row.authorId !== userId) return refuse(reply, 403, "not_the_author");
      const block = {
        ...(parsed.data.block as CanvasBlock),
        id: blockId,
        author: userId,
        locked: false,
      } as CanvasBlock;
      delete block.parentId;
      const [done] = await tx
        .update(canvasSharedBlocks)
        .set({ block, version: sql`${canvasSharedBlocks.version} + 1`, updatedAt: new Date() })
        .where(
          and(
            eq(canvasSharedBlocks.workspaceId, workspaceId),
            eq(canvasSharedBlocks.blockId, blockId),
            eq(canvasSharedBlocks.authorId, userId)
          )
        )
        .returning({ version: canvasSharedBlocks.version });
      return { version: done!.version };
    });
    if (!out) return;
    publishCanvasChanges(fastify, workspaceId, userId, [{ blockId, op: "edit", v: out.version }]);
    return reply.send(out);
  });

  // Unshare: the author, or the owner. The author keeps their own block on their canvas.
  fastify.delete("/workspaces/:workspaceId/canvas/shared/:blockId", async (request, reply) => {
    const { workspaceId, blockId } = request.params as { workspaceId: string; blockId: string };
    const { userId, orgId } = who(request);
    const out = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
      if (!access) return null;
      const row = await liveRow(tx, workspaceId, blockId);
      if (!row || isNote(row.block as CanvasBlock)) return refuse(reply, 404, "not_shared");
      const author = row.authorId === userId && access.role !== "viewer";
      if (!author && access.role !== "owner") return refuse(reply, 403, "not_the_author");
      await tx
        .update(canvasSharedBlocks)
        .set({ unsharedAt: new Date(), unsharedBy: userId })
        .where(
          and(
            eq(canvasSharedBlocks.workspaceId, workspaceId),
            eq(canvasSharedBlocks.blockId, blockId)
          )
        );
      return { unshared: blockId, byOwner: !author, v: row.version };
    });
    if (!out) return;
    publishCanvasChanges(fastify, workspaceId, userId, [{ blockId, op: "unshare", v: out.v }]);
    return reply.send({ unshared: out.unshared, byOwner: out.byOwner });
  });

  // Put a shared block on my canvas. Its author gets their own block back instead (it is theirs to edit).
  fastify.post("/workspaces/:workspaceId/canvas/shared/:blockId/pull", async (request, reply) => {
    const { workspaceId, blockId } = request.params as { workspaceId: string; blockId: string };
    const { userId, orgId } = who(request);
    const parsed = pullSharedBlockSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    const out = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
      if (!access) return null;
      const row = await liveRow(tx, workspaceId, blockId);
      if (!row || isNote(row.block as CanvasBlock)) return refuse(reply, 404, "not_shared");
      const block = row.block as CanvasBlock;
      if (row.authorId === userId) {
        return { restore: { ...block, x: parsed.data.x, y: parsed.data.y } as CanvasBlock };
      }
      const ctx = { workspaceId, userId };
      const { placements } = await myRowForUpdate(tx, ctx);
      const placement: CanvasPlacement = {
        id: blockId,
        x: parsed.data.x,
        y: parsed.data.y,
        w: parsed.data.w ?? block.width,
        h: parsed.data.h ?? block.height,
        sharedAt: row.sharedAt.toISOString(),
      };
      await writePlacements(tx, ctx, [...placements.filter((p) => p.id !== blockId), placement]);
      return { placement };
    });
    if (!out) return;
    return reply.send(out);
  });

  // Make a copy: a plain block of mine. The canvas saves it like any block I make.
  fastify.post("/workspaces/:workspaceId/canvas/shared/:blockId/copy", async (request, reply) => {
    const { workspaceId, blockId } = request.params as { workspaceId: string; blockId: string };
    const { userId, orgId } = who(request);
    const parsed = pullSharedBlockSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    const out = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId, {
        minRole: "editor",
      });
      if (!access) return null;
      const row = await liveRow(tx, workspaceId, blockId);
      if (!row || isNote(row.block as CanvasBlock)) return refuse(reply, 404, "not_shared");
      const now = new Date().toISOString();
      return {
        block: copyOfShared(row.block as CanvasBlock, userId, randomUUID(), parsed.data, now),
      };
    });
    if (!out) return;
    return reply.status(201).send(out);
  });

  // A note on a shared block: any member, Can view too. It travels with the block to every canvas it is on.
  fastify.post("/workspaces/:workspaceId/canvas/shared/:blockId/notes", async (request, reply) => {
    const { workspaceId, blockId } = request.params as { workspaceId: string; blockId: string };
    const { userId, orgId } = who(request);
    const parsed = sharedNoteSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    const out = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
      if (!access) return null;
      const target = await liveRow(tx, workspaceId, blockId);
      if (!target) return refuse(reply, 404, "not_shared");
      const block = noteBlock(
        randomUUID(),
        userId,
        blockId,
        parsed.data.text,
        new Date().toISOString()
      );
      const [row] = await tx
        .insert(canvasSharedBlocks)
        .values({ workspaceId, blockId: block.id, authorId: userId, block })
        .returning();
      const names = await namesOf(tx, [userId]);
      return { note: entryOf(row!, names, new Set([userId])) };
    });
    if (!out) return;
    publishCanvasChanges(fastify, workspaceId, userId, [
      { blockId: out.note.blockId, op: "note", v: out.note.version, on: blockId },
    ]);
    return reply.status(201).send(out);
  });

  // Remove a note: its author, the author of the block it is about, or the owner.
  fastify.delete(
    "/workspaces/:workspaceId/canvas/shared/:blockId/notes/:noteId",
    async (request, reply) => {
      const { workspaceId, blockId, noteId } = request.params as {
        workspaceId: string;
        blockId: string;
        noteId: string;
      };
      const { userId, orgId } = who(request);
      const out = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
        if (!access) return null;
        const note = await liveRow(tx, workspaceId, noteId);
        if (!note || (note.block as CanvasBlock).noteOn !== blockId)
          return refuse(reply, 404, "not_found");
        const target = await liveRow(tx, workspaceId, blockId);
        const may =
          note.authorId === userId || target?.authorId === userId || access.role === "owner";
        if (!may) return refuse(reply, 403, "not_yours");
        await tx
          .delete(canvasSharedBlocks)
          .where(
            and(
              eq(canvasSharedBlocks.workspaceId, workspaceId),
              eq(canvasSharedBlocks.blockId, noteId)
            )
          );
        return { removed: noteId, v: note.version };
      });
      if (!out) return;
      publishCanvasChanges(fastify, workspaceId, userId, [
        { blockId: noteId, op: "unnote", v: out.v, on: blockId },
      ]);
      return reply.send({ removed: out.removed });
    }
  );

  // Move, resize, hide or show shared blocks on my canvas.
  fastify.patch("/workspaces/:workspaceId/canvas/placements", async (request, reply) => {
    const { workspaceId } = request.params as { workspaceId: string };
    const { userId, orgId } = who(request);
    const parsed = patchPlacementsSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    const out = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
      if (!access) return null;
      const ctx = { workspaceId, userId };
      const { placements } = await myRowForUpdate(tx, ctx);
      const patch = new Map(parsed.data.placements.map((p) => [p.id, p]));
      const next = placements.map((p) => {
        const c = patch.get(p.id);
        if (!c) return p;
        const out: CanvasPlacement = { ...p };
        if (c.x !== undefined) out.x = c.x;
        if (c.y !== undefined) out.y = c.y;
        if (c.w !== undefined) out.w = c.w;
        if (c.h !== undefined) out.h = c.h;
        if (c.hidden !== undefined) out.hidden = c.hidden || undefined;
        return out;
      });
      await writePlacements(tx, ctx, next);
      return { placements: next };
    });
    if (!out) return;
    return reply.send(out);
  });

  // Take shared blocks off my canvas: they go back to the Shared list, nobody else's canvas changes.
  fastify.post("/workspaces/:workspaceId/canvas/placements/remove", async (request, reply) => {
    const { workspaceId } = request.params as { workspaceId: string };
    const { userId, orgId } = who(request);
    const parsed = removePlacementsSchema.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    const out = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
      if (!access) return null;
      const ctx = { workspaceId, userId };
      const { placements } = await myRowForUpdate(tx, ctx);
      const gone = new Set(parsed.data.ids);
      const next = placements.filter((p) => !gone.has(p.id));
      await writePlacements(tx, ctx, next);
      return { placements: next };
    });
    if (!out) return;
    return reply.send(out);
  });
}
