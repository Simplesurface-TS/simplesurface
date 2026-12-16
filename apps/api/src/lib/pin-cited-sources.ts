/**
 * Auto-pin cited sources (redesign PR-8). A cited source is evidence — the
 * analyst must be able to revisit it — so it must never fall to the ephemeral
 * `workspace_sources` GC (which deletes rows where `saved_at IS NULL`). When a
 * source is cited, we pin it: `saved_at = COALESCE(saved_at, now())`.
 *
 * Two entry points, one per citation surface:
 *   - canvas: `spawn_canvas_block` cells carry a `workspace_sources.id`
 *     directly (CitationCellData.sourceId) → pin by id.
 *   - chat: the `cite` tool references `moe_sources` (sN) → pin the matching
 *     `workspace_sources` rows by URL (bridged via mint_source_for_url / the
 *     source pane). A pure-chat source with no bridged row is simply a no-op.
 *
 * Both are BEST-EFFORT + fail-soft: a pin failure is logged and swallowed —
 * losing the pin is strictly better than failing the cite / block that earned
 * it. Idempotent (COALESCE never overwrites an existing pin).
 */

import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Database } from "../db/index.js";
import { withRLS } from "../db/with-rls.js";
import { workspaceSources, moeSources } from "../db/schema.js";

/**
 * Collect every `workspace_sources.id` a canvas block cites, from a table's
 * per-cell CitationCellData (`row.citations[colId].sourceId`). PURE + tolerant
 * of any block-type / shape: a non-table block, or one without citations,
 * yields an empty list.
 */
export function collectCitedSourceIds(content: unknown): string[] {
  const ids: string[] = [];
  // A chart drawn from a table (C4) lists the sources its points stand on.
  const charted = (content as { sources?: unknown } | null)?.sources;
  if (Array.isArray(charted))
    for (const cell of charted) {
      const sid = (cell as { sourceId?: unknown } | null)?.sourceId;
      if (typeof sid === "string" && sid.length > 0) ids.push(sid);
    }
  const rows = (content as { rows?: unknown } | null)?.rows;
  if (!Array.isArray(rows)) return ids;
  for (const row of rows) {
    const citations = (row as { citations?: unknown } | null)?.citations;
    if (!citations || typeof citations !== "object") continue;
    for (const cell of Object.values(citations as Record<string, unknown>)) {
      const sid = (cell as { sourceId?: unknown } | null)?.sourceId;
      if (typeof sid === "string" && sid.length > 0) ids.push(sid);
    }
  }
  return ids;
}

export interface PinLogger {
  warn(msg: string, meta?: Record<string, unknown>): void;
}
export interface PinContext {
  userId: string;
  orgId: string | null;
}

/**
 * Pin `workspace_sources` rows by id — the canvas citation path
 * (CitationCellData.sourceId is a workspace_sources uuid). Only unpinned rows
 * are touched, so an analyst-set pin is never clobbered.
 */
export async function pinWorkspaceSourceIds(
  db: Database,
  ctx: PinContext,
  input: { workspaceId: string; sourceIds: string[]; logger?: PinLogger }
): Promise<void> {
  const ids = [...new Set(input.sourceIds.filter((s) => typeof s === "string" && s.length > 0))];
  if (ids.length === 0) return;
  try {
    await withRLS(db, ctx, (tx) =>
      tx
        .update(workspaceSources)
        .set({ savedAt: sql`now()` })
        .where(
          and(
            eq(workspaceSources.workspaceId, input.workspaceId),
            isNull(workspaceSources.savedAt),
            inArray(workspaceSources.id, ids)
          )
        )
    );
  } catch (err) {
    input.logger?.warn("auto-pin cited canvas sources failed", {
      workspaceId: input.workspaceId,
      count: ids.length,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Pin `workspace_sources` rows whose URL matches a chat citation's sources.
 * A `cite` call references `moe_sources` (sN); we resolve those to URLs and pin
 * any bridged `workspace_sources` rows for them. A cited chat source with no
 * bridged workspace row is a no-op (moe_sources itself has no GC).
 */
export async function pinCitedChatSources(
  db: Database,
  ctx: PinContext,
  input: { workspaceId: string; sessionId: string; sourceIds: string[]; logger?: PinLogger }
): Promise<void> {
  const ids = [...new Set(input.sourceIds.filter((s) => typeof s === "string" && s.length > 0))];
  if (ids.length === 0) return;
  try {
    await withRLS(db, ctx, async (tx) => {
      const rows = await tx
        .select({ url: moeSources.url })
        .from(moeSources)
        .where(and(eq(moeSources.sessionId, input.sessionId), inArray(moeSources.sourceId, ids)));
      const urls = [...new Set(rows.map((r) => r.url).filter((u): u is string => !!u))];
      if (urls.length === 0) return;
      await tx
        .update(workspaceSources)
        .set({ savedAt: sql`now()` })
        .where(
          and(
            eq(workspaceSources.workspaceId, input.workspaceId),
            isNull(workspaceSources.savedAt),
            inArray(sql`(${workspaceSources.reference} ->> 'url')`, urls)
          )
        );
    });
  } catch (err) {
    input.logger?.warn("auto-pin cited chat sources failed", {
      workspaceId: input.workspaceId,
      sessionId: input.sessionId,
      count: ids.length,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
