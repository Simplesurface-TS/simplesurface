/**
 * The thread's own rows, as filing, the briefing, file offers and edits read them: the thread, its messages (as the
 * analyst sees them) and its sources. (The /update proposals that also lived here are retired: Moe edits the simpledoc
 * in place, moe-next/edit-simpledoc.ts.)
 */
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Database } from "../../db/index.js";
import { moeMessages, moeRuns, moeSources } from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";
import { loadFigures } from "../../db/moe-source-figures.js";
import type { SourceFigures } from "@simplesurface/shared/figures";
import { normUrl } from "@simplesurface/shared";
import { asTier, DEFAULT_TIER, type Tier } from "../../moe-next/models.js";
import type { RunPersistContext } from "./persistence.js";
import {
  CUT_STATUS,
  SNIPPET_ONLY_STATUS,
  type SessionSourceRow,
  type ThreadMessage,
} from "../../moe-next/update/material.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ThreadRow = { id: string; workspaceId: string; tier?: Tier };

/** The caller's own thread (Moe run) under their RLS view, or null (none, or someone else's). */
export async function loadThread(
  db: Database,
  ctx: RunPersistContext,
  runId: string
): Promise<ThreadRow | null> {
  if (!UUID.test(runId)) return null;
  const [row] = await withRLS(db, ctx, (tx) =>
    tx
      .select({ id: moeRuns.id, workspaceId: moeRuns.workspaceId, tier: moeRuns.tier })
      .from(moeRuns)
      // The caller's own chat only (chats are private, K2): every route that takes a thread id (filing, files,
      // workflow jobs, simpledoc edits) reads it through here, so a colleague's chat is "not found" for all of them.
      .where(and(eq(moeRuns.id, runId), eq(moeRuns.userId, ctx.userId)))
      .limit(1)
  );
  return row ? { ...row, tier: asTier(row.tier) ?? DEFAULT_TIER } : null;
}

export type ThreadMessageRow = ThreadMessage & {
  id: string;
  createdAt: Date;
  /** Taken out of the chat by a roll back; only ever set when read with `includeHidden`. */
  hidden?: boolean;
  /** When the roll back took it out (with `hidden`). */
  hiddenAt?: Date;
};

/**
 * The thread's messages in sequence order. A message a rewind took out (hidden_at, lib/rewind-run.ts) is skipped:
 * the briefing, filing and file offers read the chat as the analyst sees it. `includeHidden` reads every row, for the
 * two readers that act on what a rewound message did: a filing's own Undo (findFiling) and a file still being made
 * from a rewound answer (files.ts chatMaterial).
 */
export async function loadThreadMessages(
  db: Database,
  ctx: RunPersistContext,
  runId: string,
  opts: { includeHidden?: boolean } = {}
): Promise<ThreadMessageRow[]> {
  const rows = await withRLS(db, ctx, (tx) =>
    tx
      .select({
        id: moeMessages.id,
        role: moeMessages.role,
        segments: moeMessages.segments,
        toolCalls: moeMessages.toolCalls,
        sequenceNum: moeMessages.sequenceNum,
        createdAt: moeMessages.createdAt,
        hiddenAt: moeMessages.hiddenAt,
      })
      .from(moeMessages)
      .where(
        opts.includeHidden
          ? eq(moeMessages.runId, runId)
          : and(eq(moeMessages.runId, runId), isNull(moeMessages.hiddenAt))
      )
      .orderBy(asc(moeMessages.sequenceNum))
  );
  return rows.map((r) => ({
    id: r.id,
    role: r.role === "user" ? "user" : "assistant",
    segments: (r.segments as ThreadMessage["segments"]) ?? [],
    toolCalls: (Array.isArray(r.toolCalls) ? r.toolCalls : []) as ThreadMessage["toolCalls"],
    sequenceNum: r.sequenceNum,
    createdAt: r.createdAt,
    ...(r.hiddenAt ? { hidden: true, hiddenAt: r.hiddenAt } : {}),
  }));
}

/** How much of a page a source row carries when its body is not asked for whole. */
const LIGHT_BODY_CHARS = 2_000;

/**
 * The thread's sources as rows. `sourceIds` names the sources whose page is needed: those come with the whole stored body
 * (up to 200,000 characters) and their figure ledger (moe_source_figures: a source with none current, an older extractor,
 * a fork or a row from before the table, is left without one and its consumer rebuilds it from the body). Every other
 * source comes light: the start of its body only, read as "cut" (it is not the page), and no ledger. Without `sourceIds`
 * every source is needed. `urls` names more needed sources by their page (the same URL key as a simpledoc's Sources,
 * normUrl): a deck's simpledoc parts are checked against the ledgers of the pages its Sources list (deckSourcesOn), and
 * a light row's ledger would be read from the start of its page only.
 */
export async function loadSessionSources(
  db: Database,
  ctx: RunPersistContext,
  thread: ThreadRow,
  opts: { sourceIds?: ReadonlySet<string> | readonly string[]; urls?: readonly string[] } = {}
): Promise<SessionSourceRow[]> {
  const needed = opts.sourceIds ? new Set(opts.sourceIds) : null;
  const pages = new Set((opts.urls ?? []).filter(Boolean).map(normUrl));
  const where = and(
    eq(moeSources.sessionId, thread.id),
    eq(moeSources.workspaceId, thread.workspaceId)
  );
  const rows = await withRLS(db, ctx, (tx) =>
    tx
      .select({
        sourceId: moeSources.sourceId,
        url: moeSources.url,
        title: moeSources.title,
        excerpt: moeSources.excerpt,
        bodyText: needed
          ? sql<string | null>`left(${moeSources.bodyText}, ${LIGHT_BODY_CHARS})`
          : moeSources.bodyText,
        bodyChars: sql<number>`coalesce(length(${moeSources.bodyText}), 0)`,
        readStatus: moeSources.readStatus,
        publishedAt: moeSources.publishedAt,
        fetchedAt: moeSources.createdAt,
      })
      .from(moeSources)
      .where(where)
  );
  if (needed && pages.size)
    for (const r of rows) if (r.url && pages.has(normUrl(r.url))) needed.add(r.sourceId);
  const wholeIds = needed ? rows.filter((r) => needed.has(r.sourceId)).map((r) => r.sourceId) : [];
  const whole = wholeIds.length
    ? new Map(
        (
          await withRLS(db, ctx, (tx) =>
            tx
              .select({ sourceId: moeSources.sourceId, bodyText: moeSources.bodyText })
              .from(moeSources)
              .where(and(where, inArray(moeSources.sourceId, wholeIds)))
          )
        ).map((r) => [r.sourceId, r.bodyText])
      )
    : new Map<string, string | null>();
  const ledgers = needed
    ? wholeIds.length
      ? await loadFigures(db, ctx, thread.workspaceId, thread.id, wholeIds).catch(
          () => new Map<string, SourceFigures>()
        )
      : new Map<string, SourceFigures>()
    : await loadFigures(db, ctx, thread.workspaceId, thread.id).catch(
        () => new Map<string, SourceFigures>()
      );
  return rows.map(({ bodyChars, ...r }) => {
    if (needed && !needed.has(r.sourceId)) {
      // The start of the page only: said so (cut), unless it is the whole body or the search results it always was.
      return bodyChars > LIGHT_BODY_CHARS && r.readStatus !== SNIPPET_ONLY_STATUS
        ? { ...r, readStatus: CUT_STATUS }
        : r;
    }
    const full = needed ? { ...r, bodyText: whole.get(r.sourceId) ?? null } : r;
    return ledgers.has(r.sourceId) ? { ...full, figures: ledgers.get(r.sourceId)! } : full;
  });
}
