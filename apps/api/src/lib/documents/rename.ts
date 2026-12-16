/**
 * 3.5.11 Name the deck: a file renamed by the analyst's own words, the one way every surface does it. The sidebar, the
 * tab, the file card (PATCH /documents/:docId) and Moe (`rename_file`, moe-next/rename-file.ts) all store the
 * title resolveRenamedTitle gives, and a simpleslides deck renamed draws its cover and every page's marker in the new
 * name too (renameStoredDeck, a new version).
 *
 * What holds a deck's name (both 409s of the PATCH): Moe changing that deck right now, or someone else holding its
 * check-out. Renaming draws the deck again, so it never goes over either.
 */
import type { FastifyBaseLogger, FastifyInstance } from "fastify";
import { and, eq, isNull } from "drizzle-orm";
import { documents } from "../../db/schema.js";
import { withRLS, type RlsContext } from "../../db/with-rls.js";
import { getWorkspaceRole } from "../authz.js";
import { leaseWire, liveLeaseOf } from "../collab/leases.js";
import { moeChangingLine, moeEditOf } from "../deck-edit-hold.js";
import { renameStoredDeck } from "../../simpleslides/change.js";
import { resolveRenamedTitle } from "./renamed-title.js";

type Row = typeof documents.$inferSelect;
type Ctx = RlsContext;

/** Why a deck can't take a new name now: null when it can. The body is the PATCH's 409 as it was. */
export async function deckRenameHeld(
  fastify: FastifyInstance,
  docId: string,
  userId: string
): Promise<
  | null
  | { why: "moe_changing"; body: { error: "moe_changing"; message: string } }
  | { why: "checked_out"; body: { error: "checked_out"; line: "holder"; lease: unknown } }
> {
  if (!fastify.adminDb) return null;
  const moe = await moeEditOf(fastify.adminDb, docId).catch(() => null);
  if (moe)
    return {
      why: "moe_changing",
      body: { error: "moe_changing", message: moeChangingLine(moe) },
    };
  const held = await liveLeaseOf(fastify, docId).catch(() => null);
  if (held && held.holderId !== userId)
    return {
      why: "checked_out",
      body: { error: "checked_out", line: "holder", lease: await leaseWire(fastify, held) },
    };
  return null;
}

/**
 * The row just renamed: a simpleslides deck draws its cover and markers in the new name (a new version). Returns the
 * row as that left it, or null when the deck kept its pages (made before editing, a missing kit) and the row as renamed
 * stands.
 */
export async function redrawRenamedDeck(
  fastify: FastifyInstance,
  ctx: Ctx,
  saved: Parameters<typeof renameStoredDeck>[1]["doc"] & { title: string },
  log: FastifyBaseLogger
): Promise<Row | null> {
  if (saved.format !== "simpleslides") return null;
  const reread = async () =>
    (
      await withRLS(fastify.db, ctx, (tx) =>
        tx.select().from(documents).where(eq(documents.id, saved.id)).limit(1)
      )
    )[0];
  const redraw = (doc: typeof saved) =>
    renameStoredDeck(fastify, { doc, title: doc.title, userId: ctx.userId }).catch((err) => {
      log.warn({ err, docId: saved.id }, "simpleslides rename: the deck kept its old cover");
      return "skipped" as const;
    });
  let redrawn = await redraw(saved);
  // Another save landed between the name and the redraw: read the row again and redraw once more.
  if (redrawn === "stale") {
    const again = await reread();
    redrawn = again ? await redraw(again) : "skipped";
  }
  if (redrawn !== "saved") {
    log.warn({ docId: saved.id, redrawn }, "simpleslides rename: the cover was not redrawn");
    return null;
  }
  return (await reread()) ?? null;
}

export type RenameOutcome =
  | { ok: true; documentId: string; title: string; format: string }
  | { ok: false; why: "not_found" | "view_only" | "empty" | "moe_changing" | "checked_out" };

/**
 * Renames a file of one workspace as asked (Moe's rename_file): the same title the PATCH stores, the same holds, the
 * same redraw. The title is the analyst's words, trimmed; nothing else about it changes (an uploaded file keeps its
 * extension, as by hand).
 */
export async function renameInWorkspace(
  fastify: FastifyInstance,
  ctx: Ctx,
  input: { workspaceId: string; documentId: string; title: string },
  log: FastifyBaseLogger
): Promise<RenameOutcome> {
  const role = await withRLS(fastify.db, ctx, (tx) =>
    getWorkspaceRole(tx, input.workspaceId, ctx.userId)
  );
  if (!role) return { ok: false, why: "not_found" };
  if (role === "viewer") return { ok: false, why: "view_only" };
  const saved = await withRLS(fastify.db, ctx, async (tx) => {
    const [existing] = await tx
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.id, input.documentId),
          eq(documents.workspaceId, input.workspaceId),
          isNull(documents.deletedAt)
        )
      )
      .limit(1);
    if (!existing) return { ok: false as const, why: "not_found" as const };
    const title = resolveRenamedTitle(existing, input.title);
    if (title === null) return { ok: false as const, why: "empty" as const };
    if (existing.format === "simpleslides") {
      const held = await deckRenameHeld(fastify, existing.id, ctx.userId);
      if (held) return { ok: false as const, why: held.why };
    }
    const [updated] = await tx
      .update(documents)
      .set({
        title,
        version: existing.version + 1,
        updatedAt: new Date(),
        updatedBy: ctx.userId,
      })
      .where(eq(documents.id, existing.id))
      .returning();
    return updated
      ? { ok: true as const, row: updated }
      : { ok: false as const, why: "not_found" as const };
  });
  if (!saved.ok) return saved;
  const now = (await redrawRenamedDeck(fastify, ctx, saved.row, log)) ?? saved.row;
  return { ok: true, documentId: now.id, title: now.title, format: now.format };
}
