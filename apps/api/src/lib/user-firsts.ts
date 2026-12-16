/**
 * Per-account firsts for the GTM cohort export (migration 0151).
 *
 *   users.first_edit_at    the person's first saved change to a document (simpledoc store, deck change, file save)
 *   users.first_export_at  the person's first PPTX / DOCX / XLSX / PDF download
 *   users.came_from        'share' | 'library' | 'direct', from the landing path sent after sign-up, or a share copy
 *
 * Every write is set-once: `UPDATE ... WHERE col IS NULL`, so a later save, download or copy never moves it. The
 * route hooks call `noteUserFirst`, which never waits on or fails the request it rides on: a missed first is a
 * reporting gap, never a broken save or download.
 */
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import type { Database } from "../db/index.js";
import { users } from "../db/schema.js";

export type UserFirst = "edit" | "export";
export type CameFrom = "share" | "library" | "direct";

/** Set the person's first edit / export to now, only when it is not set yet. True when this call set it. */
export async function markUserFirst(
  db: Database,
  userId: string,
  kind: UserFirst
): Promise<boolean> {
  const now = new Date();
  const rows =
    kind === "edit"
      ? await db
          .update(users)
          .set({ firstEditAt: now })
          .where(and(eq(users.id, userId), isNull(users.firstEditAt)))
          .returning({ id: users.id })
      : await db
          .update(users)
          .set({ firstExportAt: now })
          .where(and(eq(users.id, userId), isNull(users.firstExportAt)))
          .returning({ id: users.id });
  return rows.length > 0;
}

/** Fire-and-forget `markUserFirst` for route hooks: never awaited by the request, errors only logged. */
export function noteUserFirst(
  db: Database,
  log: FastifyBaseLogger,
  userId: string | null | undefined,
  kind: UserFirst
): void {
  if (!userId) return;
  markUserFirst(db, userId, kind).catch((err) =>
    log.warn({ err, userId, kind }, "user firsts: could not record")
  );
}

/** Where a sign-up came from, read from the landing path of the person's first page. */
export function cameFromLandingPath(landingPath: string | null | undefined): CameFrom {
  if (landingPath && /^\/r\//.test(landingPath)) return "share";
  if (landingPath && /^\/library(\/|$)/.test(landingPath)) return "library";
  return "direct";
}

/** Hours after the users row was made that `came_from` may still be set (as the sign-up attribution window). */
const CAME_FROM_WINDOW_HOURS = 24;

/** Set `came_from` once, for an account made in the last day only. True when this call set it. */
export async function markCameFrom(db: Database, userId: string, from: CameFrom): Promise<boolean> {
  const rows = await db
    .update(users)
    .set({ cameFrom: from })
    .where(
      and(
        eq(users.id, userId),
        isNull(users.cameFrom),
        isNull(users.deletedAt),
        gt(users.createdAt, sql`now() - make_interval(hours => ${CAME_FROM_WINDOW_HOURS})`)
      )
    )
    .returning({ id: users.id });
  return rows.length > 0;
}
