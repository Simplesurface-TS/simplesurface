/**
 * One funnel line per publication, for Admin → Library (routes/admin/library.ts). Each step counts distinct people:
 * a visitor id for the reading steps (a random id the browser keeps), the signed-in user for copies and sign-ups.
 *
 * The last step, a first meaningful edit in the copy within 7 days, is read from the copies themselves rather than
 * written as an event: a source added to the copy's workspace (Moe's sources or one added by hand), or the copied
 * document changed (a deck or workbook version saved by an edit, by Moe or from the editor; a report's content changed
 * through the edit API), or a file made from it changed: the .pptx "Open as PPTX" makes from the copied deck
 * (documents.made_from_document_id, in the copy's workspace, and any file made from that in turn), saved through the
 * office editor's save callback (a file_versions row, reason "save"). Opening a copy, renaming it or converting it to
 * PPTX is not an edit.
 */
import type { FastifyInstance } from "fastify";
import { sql } from "drizzle-orm";
import type { PublicationEventType, ReferrerClass } from "../../db/schema.js";

/**
 * Exports are written as they happen (migration 0152, lib/library/export-event.ts): a `copy_exported` row when the
 * reader downloads the copy or a file made from it. `exportedWithin7Days` counts copies with such a row within 7 days of
 * the copy; `editedOrExportedWithin7Days`, the pilot's success signal, counts copies with either; `editedWithin7Days`
 * stays edits only.
 */
type Funnel = {
  views: number;
  viewsBy: Record<ReferrerClass, number>;
  slideMoved: number;
  sourceOpened: number;
  openClicked: number;
  copies: number;
  signups: number;
  editedWithin7Days: number;
  exportedWithin7Days: number;
  editedOrExportedWithin7Days: number;
};

const EMPTY = (): Funnel => ({
  views: 0,
  viewsBy: { search: 0, ai: 0, direct: 0, other: 0 },
  slideMoved: 0,
  sourceOpened: 0,
  openClicked: 0,
  copies: 0,
  signups: 0,
  editedWithin7Days: 0,
  exportedWithin7Days: 0,
  editedOrExportedWithin7Days: 0,
});

const STEP: Partial<Record<PublicationEventType, keyof Funnel>> = {
  slide_moved: "slideMoved",
  source_opened: "sourceOpened",
  open_clicked: "openClicked",
  copy_created: "copies",
  signup_completed: "signups",
};

/** postgres-js answers an array; another driver `{ rows }`. */
const rowsOf = <T>(r: T[] | { rows: T[] }): T[] => (Array.isArray(r) ? r : r.rows);

/** Edits that count: a version saved by a change (not a restore or an undo back to the copy as made). */
const EDIT_REASONS = ["save", "checkin", "edit", "moe"];

export async function funnels(
  fastify: FastifyInstance,
  publicationIds: string[]
): Promise<Map<string, Funnel>> {
  const out = new Map<string, Funnel>(publicationIds.map((id) => [id, EMPTY()]));
  if (!publicationIds.length) return out;
  const ids = sql.join(
    publicationIds.map((id) => sql`${id}::uuid`),
    sql`, `
  );

  const counts = await fastify.adminDb.execute<{
    publication_id: string;
    type: PublicationEventType;
    referrer_class: ReferrerClass | null;
    n: number;
  }>(sql`
    SELECT publication_id, type, referrer_class,
           count(DISTINCT coalesce(user_id::text, visitor_id, id::text))::int AS n
      FROM publication_events
     WHERE publication_id IN (${ids})
     GROUP BY publication_id, type, referrer_class`);
  for (const r of rowsOf(counts)) {
    const f = out.get(r.publication_id);
    if (!f) continue;
    if (r.type === "view") {
      f.viewsBy[r.referrer_class ?? "other"] += r.n;
      continue;
    }
    const key = STEP[r.type];
    if (key) (f[key] as number) += r.n;
  }
  // Distinct viewers over all referrer classes (one person may come from two).
  const views = await fastify.adminDb.execute<{ publication_id: string; n: number }>(sql`
    SELECT publication_id, count(DISTINCT coalesce(visitor_id, id::text))::int AS n
      FROM publication_events
     WHERE publication_id IN (${ids}) AND type = 'view'
     GROUP BY publication_id`);
  for (const r of rowsOf(views)) {
    const f = out.get(r.publication_id);
    if (f) f.views = r.n;
  }

  const reasons = sql.join(
    EDIT_REASONS.map((r) => sql`${r}`),
    sql`, `
  );
  const edited = await fastify.adminDb.execute<{
    publication_id: string;
    copy_workspace_id: string;
  }>(sql`
    SELECT c.publication_id, c.copy_workspace_id
      FROM (
        SELECT DISTINCT ON (copy_workspace_id) publication_id, copy_workspace_id, copy_document_id, created_at
          FROM publication_events
         WHERE publication_id IN (${ids}) AND type = 'copy_created' AND copy_workspace_id IS NOT NULL
         ORDER BY copy_workspace_id, created_at
      ) c
     WHERE EXISTS (SELECT 1 FROM moe_sources s
                    WHERE s.workspace_id = c.copy_workspace_id
                      AND s.created_at <= c.created_at + interval '7 days')
        OR EXISTS (SELECT 1 FROM workspace_sources s
                    WHERE s.workspace_id = c.copy_workspace_id
                      AND s.created_at <= c.created_at + interval '7 days')
        OR EXISTS (WITH RECURSIVE made (id) AS (
                       SELECT c.copy_document_id
                     UNION
                       SELECT d.id FROM documents d JOIN made ON d.made_from_document_id = made.id
                        WHERE d.workspace_id = c.copy_workspace_id
                   )
                   SELECT 1 FROM file_versions v
                    WHERE v.document_id IN (SELECT id FROM made)
                      AND v.reason IN (${reasons})
                      AND v.created_at <= c.created_at + interval '7 days')
        OR EXISTS (SELECT 1 FROM simple_docs d
                    WHERE d.document_id = c.copy_document_id
                      AND d.version > 1
                      AND d.updated_at <= c.created_at + interval '7 days')`);

  // Copies downloaded (the copy or a file made from it) within 7 days of the copy, by its copy_exported rows.
  const exported = await fastify.adminDb.execute<{
    publication_id: string;
    copy_workspace_id: string;
  }>(sql`
    SELECT c.publication_id, c.copy_workspace_id
      FROM (
        SELECT DISTINCT ON (copy_workspace_id) publication_id, copy_workspace_id, created_at
          FROM publication_events
         WHERE publication_id IN (${ids}) AND type = 'copy_created' AND copy_workspace_id IS NOT NULL
         ORDER BY copy_workspace_id, created_at
      ) c
     WHERE EXISTS (SELECT 1 FROM publication_events x
                    WHERE x.publication_id = c.publication_id
                      AND x.copy_workspace_id = c.copy_workspace_id
                      AND x.type = 'copy_exported'
                      AND x.created_at <= c.created_at + interval '7 days')`);

  const either = new Map<string, Set<string>>();
  const tally = (
    rows: { publication_id: string; copy_workspace_id: string }[],
    key: "editedWithin7Days" | "exportedWithin7Days"
  ) => {
    for (const r of rows) {
      const f = out.get(r.publication_id);
      if (!f) continue;
      f[key] += 1;
      const copies = either.get(r.publication_id) ?? new Set<string>();
      copies.add(r.copy_workspace_id);
      either.set(r.publication_id, copies);
    }
  };
  tally(rowsOf(edited), "editedWithin7Days");
  tally(rowsOf(exported), "exportedWithin7Days");
  for (const [id, copies] of either) out.get(id)!.editedOrExportedWithin7Days = copies.size;
  return out;
}
