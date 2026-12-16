/**
 * F1 duplicate simpledocs (code stream, 18 Nov 2026): which simpledoc of the workspace a filing or a DOCX goes into, when
 * Moe names one or asks for a new one. Code proves only what it can: an address is a simpledoc of this workspace (the
 * caller reads the list), and two titles are the same once case, spacing and punctuation are set aside. A title that is
 * only close is never acted on alone: Moe asks the analyst once. How close counts as close is a setting
 * (setting:put-in-report.near_title_pct), never a word list.
 */
import { and, desc, eq, isNull } from "drizzle-orm";
import type { Database } from "../../db/index.js";
import { documents } from "../../db/schema.js";
import { withRLS, type RlsContext } from "../../db/with-rls.js";
import { defineNumber } from "../../moe-content/store.js";

/** A simpledoc of the workspace, as the choice reads it. */
export type WorkspaceSimpledoc = { id: string; title: string };

/** How much two titles' words must share (%, of all the words either has) to count as close: then Moe asks once. */
const nearTitlePct = defineNumber("setting:put-in-report.near_title_pct", 60);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The id in a simpledoc's address as Moe gives it ("document://<id>", or the id alone); null for anything else. */
export function simpledocIdOf(address: unknown): string | null {
  if (typeof address !== "string") return null;
  const id = address.trim().replace(/^document:\/\//i, "");
  return UUID.test(id) ? id.toLowerCase() : null;
}

/** The address Moe reads and gives back. */
export const addressOf = (id: string): string => `document://${id}`;

/** A title with case, spacing and punctuation set aside: "Vacuum Pumps — Europe" and "vacuum pumps europe" are one. */
export function sameTitleKey(title: string): string {
  return title
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const wordsOf = (title: string): Set<string> =>
  new Set(sameTitleKey(title).split(" ").filter(Boolean));

/** The share of words two titles have in common, of all the words either has (0 to 1). */
export function titleOverlap(a: string, b: string): number {
  const x = wordsOf(a);
  const y = wordsOf(b);
  if (!x.size || !y.size) return 0;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared += 1;
  return shared / (x.size + y.size - shared);
}

/**
 * The workspace's simpledocs with the same title as `title`, and those whose title is close to it (not the same),
 * closest first. `except`: a simpledoc the analyst already chose not to use.
 */
export function titleMatches(
  title: string,
  docs: readonly WorkspaceSimpledoc[],
  except: string | null = null,
  nearPct: number = nearTitlePct()
): { same: WorkspaceSimpledoc[]; near: WorkspaceSimpledoc[] } {
  const key = sameTitleKey(title);
  if (!key) return { same: [], near: [] };
  const others = docs.filter((d) => d.id !== except);
  const same = others.filter((d) => sameTitleKey(d.title) === key);
  const near = others
    .filter((d) => sameTitleKey(d.title) !== key)
    .map((d) => ({ d, overlap: titleOverlap(title, d.title) }))
    .filter((m) => m.overlap * 100 >= nearPct)
    .sort((a, b) => b.overlap - a.overlap)
    .map((m) => m.d);
  return { same, near };
}

/** The one simpledoc of the workspace with the same title as `title`; null when none has it, or several do. */
export function sameTitleDoc(title: string, docs: readonly WorkspaceSimpledoc[]): string | null {
  const key = sameTitleKey(title);
  const same = key ? docs.filter((d) => sameTitleKey(d.title) === key) : [];
  return same.length === 1 ? same[0]!.id : null;
}

/** The most simpledocs of a workspace the choice reads (newest first). */
const LISTED = 200;

/** The workspace's live simpledocs, newest first, as the caller may see them (row security). */
export async function workspaceSimpledocs(
  db: Database,
  ctx: RlsContext,
  workspaceId: string
): Promise<WorkspaceSimpledoc[]> {
  const rows = await withRLS(db, ctx, (tx) =>
    tx
      .select({ id: documents.id, title: documents.title })
      .from(documents)
      .where(
        and(
          eq(documents.workspaceId, workspaceId),
          eq(documents.format, "simpledoc"),
          isNull(documents.deletedAt)
        )
      )
      .orderBy(desc(documents.updatedAt))
      .limit(LISTED)
  );
  return rows.map((r) => ({ id: r.id, title: r.title }));
}
