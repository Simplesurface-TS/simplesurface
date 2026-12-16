/**
 * The workspace's saved sources, for Moe (PRD f-sr6, 11 Nov: keep good sources and reuse them without searching
 * again). A saved source is a `workspace_sources` row with `saved_at` set: the Sources panel's Saved list and the
 * sidebar's "Saved sources". Its `body_text` is the copy that was kept.
 *
 * Three uses, all scoped to the workspace under RLS:
 *  - the briefing lists them (SAVED SOURCES: title, site, day saved, `saved://<id>`), newest saved first;
 *  - the read tool reads one by its `saved://` address, or by its page's address, from the kept copy, never the live
 *    page (moe-next/tools.ts readSavedCopy). The source keeps the page's own address, so a citation of it opens this
 *    row (GET /sources/by-url prefers the saved row) and its stored body is the kept copy;
 *  - the web pages an answer cites are kept as workspace sources (unsaved: the panel's Recent list), with the page
 *    Moe read as their copy when it read it whole, so the panel lists what the chat cited and saving one keeps what
 *    Moe read.
 */
import { and, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { Database } from "../../db/index.js";
import { workspaceSources } from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";
import { classifyDomainTier, loadSoftDenyDomains } from "../../lib/source-quality.js";
import { siteOf } from "../../moe-next/evidence.js";
import type { BriefingSavedSource } from "../../moe-next/briefing.js";
import type { ReadSaved, SavedCopy } from "../../moe-next/tools.js";
import { CUT_STATUS, FULL_STATUS } from "../../moe-next/update/material.js";
import type { Source } from "@simplesurface/shared";

type Who = { userId: string; orgId: string | null };

/** The addresses a citation can open: a page of the web, or an attached image's write-up (open-source.ts). */
const CITABLE = /^(https?|attachment):\/\//i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Saved sources the briefing reads: more than its first level lists, so it can say how many it left out. */
export const SAVED_SOURCES_READ = 50;

/** The page a saved row stands for (reference.url), when a citation can open it; else null (not listed, not read). */
export function savedRowUrl(reference: unknown): string | null {
  const url = (reference as { url?: unknown } | null)?.url;
  return typeof url === "string" && CITABLE.test(url) ? url : null;
}

const titleOf = (title: string | null, url: string) => title?.trim() || siteOf(url) || url;

/** The workspace's saved sources for the briefing, newest saved first. */
export async function listSavedSources(
  db: Database,
  who: Who,
  workspaceId: string,
  limit = SAVED_SOURCES_READ
): Promise<BriefingSavedSource[]> {
  const rows = await withRLS(db, who, (tx) =>
    tx
      .select({
        id: workspaceSources.id,
        title: workspaceSources.title,
        reference: workspaceSources.reference,
        savedAt: workspaceSources.savedAt,
      })
      .from(workspaceSources)
      .where(
        and(eq(workspaceSources.workspaceId, workspaceId), isNotNull(workspaceSources.savedAt))
      )
      .orderBy(desc(workspaceSources.savedAt))
      .limit(limit)
  );
  return rows.flatMap((r) => {
    const url = savedRowUrl(r.reference);
    if (!url || !r.savedAt) return [];
    return [{ id: r.id, title: titleOf(r.title, url), site: siteOf(url), savedAt: r.savedAt }];
  });
}

/** The read tool's way to the saved sources (moe-next/tools.ts ReadSaved): one row, by id or by its page's address. */
export function savedSourceReader(
  db: Database,
  who: Who,
  workspaceId: string,
  onError?: (err: unknown) => void
): ReadSaved {
  return async (ref) => {
    const match =
      "id" in ref
        ? UUID.test(ref.id)
          ? eq(workspaceSources.id, ref.id)
          : null
        : sql`${workspaceSources.reference} ->> 'url' = ${ref.url}`;
    if (!match) return null;
    try {
      const [row] = await withRLS(db, who, (tx) =>
        tx
          .select({
            id: workspaceSources.id,
            title: workspaceSources.title,
            reference: workspaceSources.reference,
            savedAt: workspaceSources.savedAt,
            publishedAt: workspaceSources.publishedAt,
            bodyText: workspaceSources.bodyText,
          })
          .from(workspaceSources)
          .where(
            and(
              eq(workspaceSources.workspaceId, workspaceId),
              isNotNull(workspaceSources.savedAt),
              match
            )
          )
          .orderBy(desc(workspaceSources.savedAt))
          .limit(1)
      );
      const url = row ? savedRowUrl(row.reference) : null;
      if (!row || !url || !row.savedAt) return null;
      // An attached image's row keeps its write-up as the note (workspace-sources.ts POST, attachment://).
      const note = (row.reference as { note?: unknown }).note;
      const copy: SavedCopy = {
        id: row.id,
        url,
        title: titleOf(row.title, url),
        savedAt: row.savedAt.toISOString(),
        text: row.bodyText ?? (typeof note === "string" ? note : null),
      };
      if (row.publishedAt) copy.published = row.publishedAt.toISOString().slice(0, 10);
      return copy;
    } catch (err) {
      onError?.(err);
      return null;
    }
  };
}

/** A web page an answer cited: its address, title and date, and the page Moe read when it read it whole. */
export type CitedPage = {
  url: string;
  title: string;
  publishedAt: Date | null;
  /** The page as Moe read it (moe_sources.body_text of a page read whole); null for a page seen only in search. */
  body: string | null;
};

/**
 * The web pages an answer's chips cite, once each, from the turn's minted sources (harness-turn.ts
 * mintEvidenceSources). A page read whole brings the page Moe read; one seen only in search, or read in part, none.
 */
export function citedPagesOf(
  segments: readonly { type: string; sourceIds?: readonly string[] }[],
  minted: {
    minted: readonly Source[];
    bodies: ReadonlyMap<string, string>;
    readStatus: ReadonlyMap<string, string>;
  }
): CitedPage[] {
  const cited = new Set(segments.flatMap((s) => (s.type === "cite" ? (s.sourceIds ?? []) : [])));
  const seen = new Set<string>();
  const out: CitedPage[] = [];
  for (const src of minted.minted) {
    if (!cited.has(src.source_id) || !/^https?:\/\//i.test(src.url) || seen.has(src.url)) continue;
    seen.add(src.url);
    const status = minted.readStatus.get(src.source_id);
    const whole = status === FULL_STATUS || status === CUT_STATUS;
    const published = src.published_at ? new Date(src.published_at) : null;
    out.push({
      url: src.url,
      title: src.title,
      publishedAt: published && !Number.isNaN(published.getTime()) ? published : null,
      body: whole ? (minted.bodies.get(src.source_id) ?? null) : null,
    });
  }
  return out;
}

/**
 * Keeps the web pages an answer cited as workspace sources (unsaved), so the Sources panel lists them and the analyst
 * can save one. A page already there keeps its row; one with no copy yet takes the page Moe read (dated now). A page
 * Moe saw only in search gets no copy here: the panel fetches it when opened. Each page on its own: one that fails
 * loses only itself.
 */
export async function keepCitedPages(
  db: Database,
  who: Who,
  workspaceId: string,
  pages: readonly CitedPage[],
  onError?: (err: unknown, url: string) => void
): Promise<void> {
  const web = pages.filter((p) => /^https?:\/\//i.test(p.url));
  if (!web.length) return;
  const softDeny = await loadSoftDenyDomains(db);
  for (const page of web) {
    try {
      await withRLS(db, who, async (tx) => {
        const [row] = await tx
          .select({ id: workspaceSources.id, bodyText: workspaceSources.bodyText })
          .from(workspaceSources)
          .where(
            and(
              eq(workspaceSources.workspaceId, workspaceId),
              sql`${workspaceSources.reference} ->> 'url' = ${page.url}`
            )
          )
          .orderBy(
            sql`${workspaceSources.savedAt} DESC NULLS LAST`,
            desc(workspaceSources.createdAt)
          )
          .limit(1);
        if (!row) {
          await tx.insert(workspaceSources).values({
            workspaceId,
            type: "web_url",
            reference: { url: page.url },
            title: page.title,
            qualityTier: classifyDomainTier(page.url, softDeny),
            ...(page.publishedAt ? { publishedAt: page.publishedAt } : {}),
            ...(page.body ? { bodyText: page.body } : {}),
          });
          return;
        }
        if (row.bodyText === null && page.body)
          await tx
            .update(workspaceSources)
            .set({ bodyText: page.body, bodyTextFetchedAt: new Date() })
            .where(and(eq(workspaceSources.id, row.id), isNull(workspaceSources.bodyText)));
      });
    } catch (err) {
      onError?.(err, page.url);
    }
  }
}
