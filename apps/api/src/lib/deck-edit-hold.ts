/**
 * Decks S4: while Moe changes slides of a deck, the job holds the file's K7 check-out (lib/collab/leases.ts) in every
 * workspace, a workspace of one included. The lease is the lock; the running job says it is Moe's and which slides it
 * is changing. The editor opens the file view-only with that line, and a save from the editor is not kept meanwhile
 * (routes/documents/index.ts), so nothing races the change.
 *
 * Read on the privileged handle: the editor's config and the Document Server's save callback run outside the caller's
 * RLS (the callback has no caller at all).
 */
import { and, eq, gt, sql } from "drizzle-orm";
import type { Database } from "../db/index.js";
import { fileJobs } from "../db/schema.js";
import { collabLines } from "../moe-content/collab.js";
import { fill } from "../moe-content/store.js";
import { listWords } from "../document-agents/deck-edit.js";

/** A running job that has not beaten for this long is taken as gone (the stale check fails it soon after). */
const ALIVE_MS = 120_000;

type Editing = { fileId: string; slides: number[]; title: boolean; adds?: number };

const alive = () =>
  and(
    eq(fileJobs.kind, "job"),
    eq(fileJobs.status, "running"),
    gt(fileJobs.heartbeatAt, sql`now() - ${`${ALIVE_MS} milliseconds`}::interval`)
  );

function editingOf(detail: unknown): Editing | null {
  const e = (detail as { editing?: Editing } | null)?.editing;
  return e && typeof e.fileId === "string" && Array.isArray(e.slides) ? e : null;
}

/** "slides 2 and 7", "slide 2", "the title": what the editor's line says Moe is changing. */
function changingWhat(e: Pick<Editing, "slides" | "title" | "adds">): string {
  if (e.adds) return "this deck";
  if (!e.slides.length) return "the title";
  return `${e.slides.length === 1 ? "slide" : "slides"} ${listWords(e.slides)}`;
}

/** "Moe is changing slides 2 and 7. …" (copy:collab.LINES moe_changing). */
export const moeChangingLine = (e: Pick<Editing, "slides" | "title" | "adds">) =>
  fill(collabLines().moe_changing, { what: changingWhat(e) });

/** The change Moe is making to this file now, or null. */
export async function moeEditOf(db: Database, documentId: string): Promise<Editing | null> {
  const [row] = await db
    .select({ detail: fileJobs.detail })
    .from(fileJobs)
    .where(and(alive(), sql`${fileJobs.detail}->'editing'->>'fileId' = ${documentId}`))
    .limit(1);
  return row ? editingOf(row.detail) : null;
}

/** The changes Moe is making to files in this workspace now, by file. */
export async function moeEditsIn(db: Database, workspaceId: string): Promise<Map<string, Editing>> {
  const rows = await db
    .select({ detail: fileJobs.detail })
    .from(fileJobs)
    .where(
      and(alive(), eq(fileJobs.workspaceId, workspaceId), sql`${fileJobs.detail} ? 'editing'`)
    );
  const out = new Map<string, Editing>();
  for (const r of rows) {
    const e = editingOf(r.detail);
    if (e) out.set(e.fileId, e);
  }
  return out;
}
