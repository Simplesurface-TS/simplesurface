/**
 * The figure ledger of a thread's sources (migration 0120, wave 1 batch 1): one `moe_source_figures` row per source.
 * A derivative of the stored page plus the extractor's version, so it is rebuilt from the body when the row is missing
 * (a forked or cloned workspace, a source read before the table existed) or older than the code's extractor.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  EXTRACTOR_VERSION,
  sourceFiguresOf,
  sourceFiguresOfAsync,
  type Figure,
  type SourceFigures,
  type SourceHead,
  type SourceState,
} from "@simplesurface/shared/figures";
import { moeSourceFigures } from "./schema.js";
import { withRLS } from "./with-rls.js";
import { sanitizeForJsonb } from "../lib/sanitize-jsonb.js";
import { PartialSaveError } from "./partial-save.js";
import type { Database } from "./index.js";

export interface FiguresContext {
  userId: string;
  orgId: string | null;
}

const STATES: readonly SourceState[] = ["full", "cut", "search", "excerpt"];

/** The ledger as it is stored: a figure read from a shown passage keeps no passage id (memory only). */
const forStorage = (f: Figure): Figure => {
  if (f.passage === undefined) return f;
  const { passage: _passage, ...rest } = f;
  void _passage;
  return rest;
};

/**
 * Saves the ledgers of a thread's sources, one row each. A ledger replaces the stored one only when it is fuller (a
 * longer text) or made by a newer extractor, so a shorter re-read never costs the thread a page it already kept.
 * Every string is cleaned of what Postgres cannot store (a null byte, a lone surrogate); if the batch still fails, the
 * ledgers go in one by one. Ledgers that still cannot be saved raise a {@link PartialSaveError} after the others are in.
 */
export async function saveFigures(
  db: Database,
  ctx: FiguresContext,
  workspaceId: string,
  sessionId: string,
  ledgers: readonly SourceFigures[]
): Promise<void> {
  if (!ledgers.length) return;
  const write = (batch: readonly SourceFigures[]) =>
    withRLS(db, { userId: ctx.userId, orgId: ctx.orgId }, (tx) =>
      tx
        .insert(moeSourceFigures)
        .values(
          batch.map((l) => ({
            workspaceId,
            sessionId,
            sourceId: l.sourceId,
            extractor: l.extractor,
            state: l.state,
            chars: l.chars,
            head: sanitizeForJsonb(l.head),
            figures: sanitizeForJsonb(l.figures.map(forStorage)),
          }))
        )
        .onConflictDoUpdate({
          target: [moeSourceFigures.sessionId, moeSourceFigures.sourceId],
          set: {
            extractor: sql`excluded.extractor`,
            state: sql`excluded.state`,
            chars: sql`excluded.chars`,
            head: sql`excluded.head`,
            figures: sql`excluded.figures`,
            updatedAt: sql`now()`,
          },
          setWhere: sql`excluded.chars > ${moeSourceFigures.chars} OR excluded.extractor > ${moeSourceFigures.extractor}`,
        })
    );
  try {
    await write(ledgers);
    return;
  } catch {
    // Fall through: one ledger at a time, so one bad one loses only itself.
  }
  const failed: string[] = [];
  let first: unknown;
  for (const l of ledgers) {
    try {
      await write([l]);
    } catch (err) {
      first ??= err;
      failed.push(l.sourceId);
    }
  }
  if (failed.length) throw new PartialSaveError("moe_source_figures", failed, first);
}

/** What to load of the ledgers. */
export interface LoadFiguresOptions {
  /**
   * Also return the ledgers that carry no usable figures here, as heads (state, length, the passages shown) with
   * `figures: []`: one made by an older extractor keeps its stored `extractor` (rebuild it from the body, see
   * {@link ledgerFromBody}), one left out by `maxFigureBytes` comes back with `truncated: true`. Without it such ledgers
   * are absent from the map, as they always were. The head is read whatever the extractor's version.
   */
  heads?: boolean;
  /**
   * The most figure bytes to load (as stored); a source beyond it, in the order of `sourceIds`, is left out (or comes back
   * as a head, with `heads`). Default: no limit.
   */
  maxFigureBytes?: number;
}

const ledgerOfRow = (
  r: { sourceId: string; state: string; chars: number; extractor: number; head: unknown },
  figures: Figure[],
  truncated = false
): SourceFigures => ({
  sourceId: r.sourceId,
  state: (STATES as readonly string[]).includes(r.state) ? (r.state as SourceState) : "excerpt",
  chars: r.chars,
  extractor: r.extractor,
  head: (r.head ?? {}) as SourceHead,
  figures,
  ...(truncated ? { truncated: true as const } : {}),
});

/**
 * The stored ledgers of a thread's sources, by source id, in the order of `sourceIds` (or as stored); only the ledgers
 * of the sources named are read. A ledger made by an older extractor is left out, so a stale ledger is never read as
 * current: the caller rebuilds it from the body ({@link ledgerFromBody}). A source with no row is absent from the map.
 * The figures (the heavy part) are read in a second query, only of the ledgers that will be returned with them.
 */
export async function loadFigures(
  db: Database,
  ctx: FiguresContext,
  workspaceId: string,
  sessionId: string,
  sourceIds?: readonly string[],
  opts: LoadFiguresOptions = {}
): Promise<Map<string, SourceFigures>> {
  if (sourceIds && !sourceIds.length) return new Map();
  const where = and(
    eq(moeSourceFigures.workspaceId, workspaceId),
    eq(moeSourceFigures.sessionId, sessionId),
    ...(sourceIds ? [inArray(moeSourceFigures.sourceId, [...sourceIds])] : [])
  );
  return withRLS(db, { userId: ctx.userId, orgId: ctx.orgId }, async (tx) => {
    const heads = await tx
      .select({
        sourceId: moeSourceFigures.sourceId,
        state: moeSourceFigures.state,
        chars: moeSourceFigures.chars,
        extractor: moeSourceFigures.extractor,
        head: moeSourceFigures.head,
        bytes: sql<number>`pg_column_size(${moeSourceFigures.figures})`,
      })
      .from(moeSourceFigures)
      .where(where);
    const order = new Map((sourceIds ?? heads.map((h) => h.sourceId)).map((id, i) => [id, i]));
    heads.sort((a, b) => (order.get(a.sourceId) ?? 0) - (order.get(b.sourceId) ?? 0));
    // Which ledgers get their figures: current, within the byte budget, in priority order.
    let used = 0;
    const withFigures: string[] = [];
    const left = new Set<string>();
    for (const h of heads) {
      if (h.extractor < EXTRACTOR_VERSION) continue;
      if (opts.maxFigureBytes !== undefined && used + Number(h.bytes) > opts.maxFigureBytes) {
        left.add(h.sourceId);
        continue;
      }
      used += Number(h.bytes);
      withFigures.push(h.sourceId);
    }
    const figureRows = withFigures.length
      ? await tx
          .select({ sourceId: moeSourceFigures.sourceId, figures: moeSourceFigures.figures })
          .from(moeSourceFigures)
          .where(and(where, inArray(moeSourceFigures.sourceId, withFigures)))
      : [];
    const figuresOf = new Map(figureRows.map((r) => [r.sourceId, (r.figures ?? []) as Figure[]]));
    return new Map(
      heads
        .filter((h) => opts.heads || figuresOf.has(h.sourceId))
        .map((h) => [
          h.sourceId,
          ledgerOfRow(h, figuresOf.get(h.sourceId) ?? [], left.has(h.sourceId)),
        ])
    );
  });
}

/** Whether a loaded ledger carries current figures (made by the current extractor and not left out of the load). */
export const hasCurrentFigures = (l: SourceFigures | undefined): l is SourceFigures =>
  !!l && l.extractor >= EXTRACTOR_VERSION && !l.truncated;

/**
 * A ledger rebuilt from a stored body, for a source with no current row (forked or cloned workspaces, rows from before
 * the table, an older extractor). The state is the one `moe_sources.read_status` and the body's length give.
 */
export function ledgerFromBody(row: {
  sourceId: string;
  bodyText: string | null | undefined;
  state: SourceState;
  title?: string;
}): SourceFigures | null {
  const body = row.bodyText?.trim();
  if (!body) return null;
  return sourceFiguresOf(body, {
    sourceId: row.sourceId,
    how: row.state === "search" ? "search" : "read",
    state: row.state,
    ...(row.title ? { head: { title: row.title } } : {}),
  });
}

/** Same, for a long body: read in slices that let the event loop run. */
export async function ledgerFromBodyAsync(row: {
  sourceId: string;
  bodyText: string | null | undefined;
  state: SourceState;
  title?: string;
  /** The passages shown, kept with the rebuilt ledger. */
  shown?: string[];
}): Promise<SourceFigures | null> {
  const body = row.bodyText?.trim();
  if (!body) return null;
  const ledger = await sourceFiguresOfAsync(body, {
    sourceId: row.sourceId,
    how: row.state === "search" ? "search" : "read",
    state: row.state,
    ...(row.title ? { head: { title: row.title } } : {}),
  });
  return row.shown?.length ? { ...ledger, head: { ...ledger.head, shown: row.shown } } : ledger;
}
