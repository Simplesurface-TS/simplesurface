/**
 * Read helpers for moe_sources (Phase 1c).
 *
 * The citation grounding labeler needs each cited source's persisted
 * `body_text` (added in Phase 1b) to judge a claim against it, and its `url`
 * (Phase 1d) to check liveness. This reads both for a set of sN ids in one
 * indexed, RLS-scoped query.
 */

import { and, eq, inArray, sql } from "drizzle-orm";
import { moeSources } from "./schema.js";
import { withRLS } from "./with-rls.js";
import { sanitizeStringForJsonb } from "../lib/sanitize-jsonb.js";
import { PartialSaveError } from "./partial-save.js";
import type { Database } from "./index.js";
import { sourceLabels } from "@simplesurface/shared";
import { sourceWords } from "../moe-content/sources.js";

export interface SourceRefLookupContext {
  userId: string;
  orgId: string | null;
  workspaceId: string;
  sessionId: string;
}

/** A cited source's persisted reference fields. */
export interface SourceRef {
  /** Live URL the source was fetched from (always present — NOT NULL column). */
  url: string;
  /** Persisted body (null for a pre-1b row or an empty result). */
  bodyText: string | null;
  /**
   * Phase 2 — deep_read read outcome ("ok"|"degraded"|"failed"), or null for a
   * search-result row / pre-Phase-2 row. Feeds the grounding-label cap.
   */
  readStatus: string | null;
}

/**
 * Map each requested sN id → its persisted `{url, bodyText}`. Missing ids are
 * simply absent from the map. Scoped by (workspace_id, session_id) — RLS
 * already filters to the caller's workspaces; pairing both columns hits the
 * composite index.
 */
export async function getSourceRefsByIds(
  db: Database,
  ctx: SourceRefLookupContext,
  sourceIds: string[]
): Promise<Map<string, SourceRef>> {
  if (sourceIds.length === 0) return new Map();
  const rows = await withRLS(db, { userId: ctx.userId, orgId: ctx.orgId }, (tx) =>
    tx
      .select({
        sourceId: moeSources.sourceId,
        url: moeSources.url,
        bodyText: moeSources.bodyText,
        readStatus: moeSources.readStatus,
      })
      .from(moeSources)
      .where(
        and(
          eq(moeSources.workspaceId, ctx.workspaceId),
          eq(moeSources.sessionId, ctx.sessionId),
          inArray(moeSources.sourceId, sourceIds)
        )
      )
  );
  return new Map(
    rows.map((r) => [r.sourceId, { url: r.url, bodyText: r.bodyText, readStatus: r.readStatus }])
  );
}

/**
 * Pure: highest trailing integer across `sN`-format source ids. Non-matching
 * ids are ignored; an empty (or all-non-matching) list returns 0. Kept
 * separate from the DB call so the parsing is unit-testable without a DB.
 */
export function parseMaxOrdinal(sourceIds: string[]): number {
  let max = 0;
  for (const id of sourceIds) {
    const m = /^s(\d+)$/.exec(id);
    if (m) {
      const n = Number(m[1]);
      if (n > max) max = n;
    }
  }
  return max;
}

/**
 * Q13 / debt-a — the max source ordinal already minted for a session, so a
 * continuation turn can seed its `SourceRegistry` counter and avoid colliding
 * on `s1`. Scoped by (workspace_id, session_id); RLS filters to the caller's
 * workspaces. Returns 0 when the session has no sources yet.
 */
export async function getMaxSourceOrdinal(
  db: Database,
  ctx: SourceRefLookupContext
): Promise<number> {
  const rows = await withRLS(db, { userId: ctx.userId, orgId: ctx.orgId }, (tx) =>
    tx
      .select({ sourceId: moeSources.sourceId })
      .from(moeSources)
      .where(
        and(eq(moeSources.workspaceId, ctx.workspaceId), eq(moeSources.sessionId, ctx.sessionId))
      )
  );
  return parseMaxOrdinal(rows.map((r) => r.sourceId));
}

/**
 * Saves a turn's sources. A source already stored (same session and source id) is replaced only in its body and
 * read status, and only when the new body is longer: a snippet read whole, a cut page read further. A shorter or
 * equal body, or none, changes nothing. Everything else about a stored source stays as it was.
 *
 * Each new row gets its clean title and publisher here, once (F2: packages/shared/src/source-label.ts, read with the
 * Bench's word lists), from the batch it is saved with: a site name two titles on one host carry is that host's
 * publisher. A row that already has them keeps them. A stored row's are never changed (the conflict leaves them).
 *
 * Every text is cleaned of what Postgres cannot store (a null byte, a lone surrogate) first, and the rows go in as one
 * statement; if that fails, they go in one by one, so one bad row loses only itself. Rows that still cannot be saved
 * raise a {@link PartialSaveError} after the others are in.
 */
export async function upsertMoeSources(
  db: Database,
  ctx: { userId: string; orgId: string | null },
  rows: (typeof moeSources.$inferInsert)[]
): Promise<void> {
  if (rows.length === 0) return;
  const labels = sourceLabels(
    rows.map((r) => ({ title: r.title, url: r.url })),
    sourceWords()
  );
  const text = (v: string | null | undefined) =>
    typeof v === "string" ? sanitizeStringForJsonb(v) : (v ?? null);
  const clean = rows.map((r, i) => ({
    ...r,
    cleanTitle: text(r.cleanTitle !== undefined ? r.cleanTitle : labels[i]!.cleanTitle),
    publisher: text(r.publisher !== undefined ? r.publisher : labels[i]!.publisher),
    url: sanitizeStringForJsonb(r.url),
    title: sanitizeStringForJsonb(r.title),
    excerpt: typeof r.excerpt === "string" ? sanitizeStringForJsonb(r.excerpt) : r.excerpt,
    bodyText: typeof r.bodyText === "string" ? sanitizeStringForJsonb(r.bodyText) : r.bodyText,
  }));
  const write = (batch: typeof clean) =>
    withRLS(db, { userId: ctx.userId, orgId: ctx.orgId }, (tx) =>
      tx
        .insert(moeSources)
        .values(batch)
        .onConflictDoUpdate({
          target: [moeSources.sessionId, moeSources.sourceId],
          set: {
            bodyText: sql`excluded.body_text`,
            readStatus: sql`excluded.read_status`,
          },
          setWhere: sql`length(excluded.body_text) > coalesce(length(${moeSources.bodyText}), 0)`,
        })
    );
  try {
    await write(clean);
    return;
  } catch {
    // Fall through: one row at a time.
  }
  const failed: string[] = [];
  let first: unknown;
  for (const row of clean) {
    try {
      await write([row]);
    } catch (err) {
      first ??= err;
      failed.push(row.sourceId);
    }
  }
  if (failed.length) throw new PartialSaveError("moe_sources", failed, first);
}
