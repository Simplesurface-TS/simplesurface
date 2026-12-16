/**
 * Files Moe made (a file job's result in the workspace): material a later chat may read, never independent evidence
 * (walk 18 Nov: an earlier workbook of Moe's, read as a source, made its €7,374 price "sourced" in a new model, and the
 * card's list of Moe's assumptions lost the €7,000 and €8,000 it held). Code can prove it: the file is a job's result.
 */
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { fileJobs } from "../db/schema.js";
import type { Database } from "../db/index.js";
import { withRLS, type RlsContext } from "../db/with-rls.js";

const ADDRESS = /^document:\/\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i;

/** The document a workspace address names (document://<id>), else null. */
export const documentIdOf = (url: string | null | undefined): string | null =>
  ADDRESS.exec(url ?? "")?.[1]?.toLowerCase() ?? null;

/** Of these addresses, the documents that are a file job's result in the workspace: their ids. */
export async function moeMadeDocuments(
  db: Database,
  ctx: RlsContext,
  workspaceId: string,
  urls: readonly (string | null | undefined)[]
): Promise<Set<string>> {
  const ids = [...new Set(urls.map(documentIdOf).filter((x): x is string => !!x))];
  if (!ids.length) return new Set();
  const rows = await withRLS(db, ctx, (tx) =>
    tx
      .selectDistinct({ id: fileJobs.resultDocumentId })
      .from(fileJobs)
      .where(
        and(
          eq(fileJobs.workspaceId, workspaceId),
          eq(fileJobs.kind, "job"),
          isNotNull(fileJobs.resultDocumentId),
          inArray(fileJobs.resultDocumentId, ids)
        )
      )
  );
  return new Set(rows.flatMap((r) => (r.id ? [r.id.toLowerCase()] : [])));
}

/**
 * A file name no file of the workspace has (case aside): the name as it is, else "Name (2).xlsx", "Name (3).xlsx"….
 */
export function distinctName(name: string, taken: readonly string[]): string {
  const have = new Set(taken.map((t) => t.trim().toLowerCase()));
  if (!have.has(name.trim().toLowerCase())) return name;
  const m = /^(.*?)(\.[A-Za-z0-9]{1,5})?$/.exec(name);
  const stem = m?.[1] ?? name;
  const ext = m?.[2] ?? "";
  for (let n = 2; n < 1000; n++) {
    const next = `${stem} (${n})${ext}`;
    if (!have.has(next.toLowerCase())) return next;
  }
  return name;
}

/** Whether an address names one of `made` (moeMadeDocuments). */
export const isMoeMade = (made: ReadonlySet<string>, url: string | null | undefined): boolean => {
  const id = documentIdOf(url);
  return !!id && made.has(id);
};
