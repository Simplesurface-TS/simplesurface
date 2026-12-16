import { and, desc, eq } from "drizzle-orm";
import type { Db } from "./db.js";
import { userFavourites } from "./schema.js";

export interface Favourite {
  id: number;
  userId: string;
  label: string;
  indicatorCode: string;
  providerId: string;
  datasetId: string;
  iso3List: string[];
  periodStart: string;
  periodEnd: string;
  createdAt: Date;
}

export interface NewFavourite {
  label: string;
  indicatorCode: string;
  providerId: string;
  datasetId: string;
  iso3List: string[];
  periodStart: string;
  periodEnd: string;
}

/** Closeout brief item 2 — Saved, built for real. Always scoped to one user's rows. */
export async function listFavourites(db: Db, userId: string): Promise<Favourite[]> {
  return db
    .select()
    .from(userFavourites)
    .where(eq(userFavourites.userId, userId))
    .orderBy(desc(userFavourites.createdAt));
}

export async function createFavourite(
  db: Db,
  userId: string,
  input: NewFavourite
): Promise<Favourite> {
  const [row] = await db
    .insert(userFavourites)
    .values({ ...input, userId })
    .returning();
  return row!;
}

/**
 * Deletes only if the row belongs to `userId` — the WHERE clause is the
 * per-user isolation boundary, not an application-level check the caller
 * could forget. Returns false (not an error) for someone else's id or a
 * stale one, so a double-click or a race with another remove is a no-op,
 * not a 404/500 surprise.
 */
export async function deleteFavourite(db: Db, userId: string, id: number): Promise<boolean> {
  const deleted = await db
    .delete(userFavourites)
    .where(and(eq(userFavourites.id, id), eq(userFavourites.userId, userId)))
    .returning({ id: userFavourites.id });
  return deleted.length > 0;
}
