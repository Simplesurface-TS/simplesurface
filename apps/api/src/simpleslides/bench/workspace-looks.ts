/**
 * Looks S7, "your template becomes a look": a workspace's own looks, each read from a template its people uploaded
 * (template-reader/template-to-look.ts), kept in `workspace_looks` (migration 0149).
 *
 * In the looks catalogue (looks.ts) a workspace look's id is `ws-<uuid>`. The catalogue is read synchronously (a run's
 * kit is read deep in drawing), so a request or job that works in a workspace loads that workspace's looks once and runs
 * inside `withWorkspaceLooks`: lookRecord resolves `ws-` ids from that scope only, and offeredLooks lists them first.
 * An id of another workspace's look is not in the scope and resolves to nothing (the deck draws classic), so one
 * workspace can never read or use another's look. Outside a scope nothing is added: today's behaviour exactly.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { and, desc, eq } from "drizzle-orm";
import { SlideLookSchema, type LookSummary, type SlideLookRecord } from "@simplesurface/shared";
import type { Database } from "../../db/index.js";
import { workspaceLooks } from "../../db/schema.js";
import { lookPictureUrls } from "../look-picture-urls.js";

/** A workspace look's id prefix in the looks catalogue. */
export const WS_LOOK_PREFIX = "ws-";
/** The tag every workspace look carries: the gallery shows these under "Your templates". */
export const YOUR_TEMPLATE_TAG = "your-template";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The catalogue id of a workspace look row. */
export const wsLookId = (rowId: string): string => `${WS_LOOK_PREFIX}${rowId}`;
/** True for an id of the form `ws-<uuid>`. */
export const isWorkspaceLookId = (id: string | null | undefined): id is string =>
  typeof id === "string" && id.startsWith(WS_LOOK_PREFIX) && UUID_RE.test(id.slice(3));
/** The row id of a workspace look id, or null. */
export const rowIdOf = (id: string): string | null => (isWorkspaceLookId(id) ? id.slice(3) : null);

export type WorkspaceLook = {
  /** The catalogue id: `ws-<uuid>`. */
  id: string;
  rec: SlideLookRecord;
  /** The template's logo as a data: URI, or null. */
  logo: string | null;
  sourceDocumentId: string | null;
  createdAt: string;
};

type Scope = { workspaceId: string; looks: WorkspaceLook[] };
const scope = new AsyncLocalStorage<Scope>();

/** Runs `fn` (and everything it awaits) with these workspace looks in the catalogue. */
export function inWorkspaceLooks<T>(workspaceId: string, looks: WorkspaceLook[], fn: () => T): T {
  return scope.run({ workspaceId, looks }, fn);
}

/** Loads a workspace's looks and runs `fn` with them in the catalogue (see the header). */
export async function withWorkspaceLooks<T>(
  db: Database,
  workspaceId: string,
  fn: () => T | Promise<T>
): Promise<T> {
  const looks = await loadWorkspaceLooks(db, workspaceId);
  return inWorkspaceLooks(workspaceId, looks, fn);
}

/**
 * Runs `fn` with a workspace's looks in the catalogue, read by `load` (the caller's, under its RLS): the scope every
 * request and job that offers, starts or draws a new deck runs in (Looks S7), so a `ws-` look picked on the card, or set
 * as the workspace's default, is the deck's. Already in that workspace's scope: `fn` as it is (no second read). No
 * workspace, none of its looks, or a read that fails (`onError` hears of it): `fn` with the Bench's looks only.
 */
export async function inLooksOf<T>(
  workspaceId: string | null | undefined,
  load: (workspaceId: string) => Promise<WorkspaceLook[]>,
  fn: () => Promise<T>,
  onError?: (err: unknown) => void
): Promise<T> {
  if (!workspaceId || workspaceInScope() === workspaceId) return fn();
  const looks = await load(workspaceId).catch((err: unknown) => {
    onError?.(err);
    return [] as WorkspaceLook[];
  });
  return looks.length ? inWorkspaceLooks(workspaceId, looks, fn) : fn();
}

/** The workspace whose looks are in scope, or null. */
export const workspaceInScope = (): string | null => scope.getStore()?.workspaceId ?? null;

/** A workspace look's record by its catalogue id, from the current workspace's looks only; null otherwise. */
export function workspaceLookRecord(id: string): SlideLookRecord | null {
  return scope.getStore()?.looks.find((l) => l.id === id)?.rec ?? null;
}

/** A workspace look (with its logo) by its catalogue id, from the current workspace's looks only. */
export function workspaceLook(id: string | null | undefined): WorkspaceLook | null {
  if (!isWorkspaceLookId(id)) return null;
  return scope.getStore()?.looks.find((l) => l.id === id) ?? null;
}

/** The menu's colours for a look: ground, title, accent, highlight, dark ground, then its series (4–6, each once). */
export function swatchesOf(rec: SlideLookRecord): string[] {
  const t = rec.palette.slides;
  const picks = [
    t.ground,
    t.title,
    t.accent,
    t.highlight,
    t.darkGround,
    ...(rec.palette.series ?? []),
  ];
  const out: string[] = [];
  for (const c of picks) {
    const hex = c?.toUpperCase();
    if (hex && !out.includes(hex)) out.push(hex);
    if (out.length === 6) break;
  }
  return out;
}

/** A look as the pickers list it: with the URLs of its pictures where a slide renderer is configured (look-pictures.ts). */
export const summaryOf = (id: string, rec: SlideLookRecord): LookSummary => {
  const pictures = lookPictureUrls(id, rec);
  return {
    id,
    name: rec.name,
    when: rec.when,
    tags: [...rec.tags],
    swatches: swatchesOf(rec),
    ...(pictures.length ? { pictures } : {}),
  };
};

/** The current workspace's looks as the menu lists them, newest first; none outside a scope. */
export function workspaceLookSummaries(): LookSummary[] {
  return (scope.getStore()?.looks ?? []).map((l) => summaryOf(l.id, l.rec));
}

/* ── The table ─────────────────────────────────────────────────── */

type Row = typeof workspaceLooks.$inferSelect;

function lookOfRow(row: Row): WorkspaceLook | null {
  const parsed = SlideLookSchema.safeParse(row.record);
  if (!parsed.success) return null;
  return {
    id: wsLookId(row.id),
    rec: parsed.data,
    logo: row.logo ?? null,
    sourceDocumentId: row.sourceDocumentId ?? null,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

/** A workspace's looks, newest first (a row whose record no longer parses is left out). */
export async function loadWorkspaceLooks(
  db: Database,
  workspaceId: string
): Promise<WorkspaceLook[]> {
  const rows = await db
    .select()
    .from(workspaceLooks)
    .where(eq(workspaceLooks.workspaceId, workspaceId))
    .orderBy(desc(workspaceLooks.createdAt))
    .limit(100);
  return rows.flatMap((r) => lookOfRow(r) ?? []);
}

/** Saves a look read from a template; its catalogue entry. */
export async function saveWorkspaceLook(
  db: Database,
  args: {
    workspaceId: string;
    rec: SlideLookRecord;
    logo: string | null;
    sourceDocumentId: string | null;
    createdBy: string;
  }
): Promise<WorkspaceLook> {
  const rec = SlideLookSchema.parse(args.rec);
  const [row] = await db
    .insert(workspaceLooks)
    .values({
      workspaceId: args.workspaceId,
      name: rec.name,
      record: rec,
      logo: args.logo,
      sourceDocumentId: args.sourceDocumentId,
      createdBy: args.createdBy,
    })
    .returning();
  return lookOfRow(row!)!;
}

/**
 * A look read again from the template it was read from (27 Nov rewalk: reading the same template again listed a second
 * look of the same name): its record, name and logo replaced in place, under the same id. A deck made in it keeps
 * drawing as it was made (its kit froze the record and logo, deck.ts freezeLook and make.ts); the caller replaces only
 * a look whose logo is unchanged (template-import.ts canReadAgainInPlace), as a kit with no logo frozen draws the
 * look's. The workspace's default, an offer's pick and new decks take the look as read now. Null when the workspace
 * has no look by that id.
 */
export async function updateWorkspaceLook(
  db: Database,
  args: { workspaceId: string; id: string; rec: SlideLookRecord; logo: string | null }
): Promise<WorkspaceLook | null> {
  const rowId = rowIdOf(args.id);
  if (!rowId) return null;
  const rec = SlideLookSchema.parse(args.rec);
  const [row] = await db
    .update(workspaceLooks)
    .set({ name: rec.name, record: rec, logo: args.logo })
    .where(and(eq(workspaceLooks.id, rowId), eq(workspaceLooks.workspaceId, args.workspaceId)))
    .returning();
  return row ? lookOfRow(row) : null;
}

/**
 * A look's name that no other look of the workspace has (case aside): "Acme", else "Acme (2)", "Acme (3)", …, cut so it
 * stays within a look name's 60 characters. Two templates of one name are then told apart in the gallery.
 */
export function distinctLookName(name: string, taken: readonly string[]): string {
  const have = new Set(taken.map((t) => t.trim().toLowerCase()));
  if (!have.has(name.trim().toLowerCase())) return name;
  for (let n = 2; n < 1000; n++) {
    const tail = ` (${n})`;
    const next = `${name.slice(0, 60 - tail.length).trimEnd()}${tail}`;
    if (!have.has(next.toLowerCase())) return next;
  }
  return name;
}

/** Deletes one of a workspace's looks; false when the workspace has no look by that id. */
export async function deleteWorkspaceLook(
  db: Database,
  workspaceId: string,
  id: string
): Promise<boolean> {
  const rowId = rowIdOf(id);
  if (!rowId) return false;
  const gone = await db
    .delete(workspaceLooks)
    .where(and(eq(workspaceLooks.id, rowId), eq(workspaceLooks.workspaceId, workspaceId)))
    .returning({ id: workspaceLooks.id });
  return gone.length > 0;
}
