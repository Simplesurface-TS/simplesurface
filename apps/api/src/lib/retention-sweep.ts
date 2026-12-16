/**
 * The daily retention sweep (Cloud Scheduler -> POST /internal/retention-sweep). Two things leave on a schedule of
 * their own, not on anyone opening a page:
 *
 *   1. The turn record (`moe_run_steps`) older than its retention, 90 days (lib/moe-trace-reap.ts).
 *   1b. What the Moe bench keeps beside it for as long: the slide thumbnails it drew of a job's file (the cache folder
 *       noted on the job, `detail.benchThumbs`), the 1600x900 score renders (`detail.benchRenders`), and the documents eval arms wrote (`moe_content_evals.results[].document`).
 *   2. Chats the analyst deleted: a chat is soft-deleted (`moe_runs.deleted_at`) when they delete it, and 30 days
 *      later its messages, sources, citations and file jobs go for good, with the file jobs' preview and snapshot
 *      objects in the bucket. The files a chat made stay: they are documents in the workspace, the analyst's.
 *
 * Always call with `adminDb` (BYPASSRLS): the sweep acts across every workspace. A chat's rows go only once its
 * bucket objects are gone (the rows are the worklist): a bucket failure keeps the chat for the next night.
 */
import { sql } from "drizzle-orm";
import type { Database } from "../db/index.js";
import { deleteObjectsByPrefix as deleteObjectsByPrefixImpl } from "./gcs-cleanup.js";
import { reapOldSteps, TRACE_RETENTION_DAYS } from "./moe-trace-reap.js";

const DELETED_CHAT_DAYS = 30;
/** Chats purged per run: the rest go on the next night. */
const CHAT_BATCH = 200;

export type RetentionLog = {
  warn(obj: Record<string, unknown>, msg: string): void;
};

export type RetentionDeps = {
  deleteObjectsByPrefix?: typeof deleteObjectsByPrefixImpl;
  log?: RetentionLog;
  now?: number;
};

export type RetentionResult =
  | { dryRun: true; stepsPastRetention: number; chatsToPurge: number }
  | {
      dryRun: false;
      stepsRemoved: number;
      chatsPurged: number;
      /** Bench thumbnail folders removed past 90 days (a purged chat's go with it, uncounted). */
      thumbsRemoved: number;
      /** Bench score-size render folders removed past 90 days (a purged chat's go with it, uncounted). */
      rendersRemoved: number;
      /** Eval rows whose arm documents were removed past 90 days. */
      evalDocumentsRemoved: number;
      /** Chats kept for the next night because a bucket delete failed. */
      chatsRetained: number;
    };

const rowsOf = <T>(r: unknown): T[] =>
  Array.isArray(r) ? (r as T[]) : ((r as { rows?: T[] }).rows ?? []);

export async function runRetentionSweep(
  db: Database,
  { dryRun }: { dryRun: boolean },
  deps: RetentionDeps = {}
): Promise<RetentionResult> {
  const now = deps.now ?? Date.now();
  const chatCutoff = new Date(now - DELETED_CHAT_DAYS * 24 * 60 * 60_000).toISOString();

  if (dryRun) {
    const stepCutoff = new Date(now - TRACE_RETENTION_DAYS * 24 * 60 * 60_000).toISOString();
    const [steps] = rowsOf<{ n: number }>(
      await db.execute(
        sql`SELECT count(*)::int AS n FROM moe_run_steps WHERE created_at < ${stepCutoff}::timestamptz`
      )
    );
    const [chats] = rowsOf<{ n: number }>(
      await db.execute(
        sql`SELECT count(*)::int AS n FROM moe_runs WHERE deleted_at IS NOT NULL AND deleted_at < ${chatCutoff}::timestamptz`
      )
    );
    return { dryRun: true, stepsPastRetention: steps?.n ?? 0, chatsToPurge: chats?.n ?? 0 };
  }

  const stepsRemoved = await reapOldSteps(db, now, deps.log);

  const deleteByPrefix = deps.deleteObjectsByPrefix ?? deleteObjectsByPrefixImpl;
  const benchCutoff = new Date(now - TRACE_RETENTION_DAYS * 24 * 60 * 60_000).toISOString();
  const thumbsRemoved = await reapBenchCache(
    db,
    "benchThumbs",
    benchCutoff,
    deleteByPrefix,
    deps.log
  );
  const rendersRemoved = await reapBenchCache(
    db,
    "benchRenders",
    benchCutoff,
    deleteByPrefix,
    deps.log
  );
  const evalDocumentsRemoved = await reapEvalDocuments(db, benchCutoff, deps.log);
  const chats = rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT id FROM moe_runs
      WHERE deleted_at IS NOT NULL AND deleted_at < ${chatCutoff}::timestamptz
      ORDER BY deleted_at LIMIT ${CHAT_BATCH}`)
  );
  let chatsPurged = 0;
  let chatsRetained = 0;
  for (const { id } of chats) {
    try {
      // The chat's file jobs keep a preview and a snapshot in the bucket; they go before the rows that name them.
      const jobs = rowsOf<{
        id: string;
        workspace_id: string;
        thumbs: string | null;
        renders: string | null;
      }>(
        await db.execute(
          sql`SELECT id, workspace_id, detail -> 'benchThumbs' ->> 'dir' AS thumbs, detail -> 'benchRenders' ->> 'dir' AS renders FROM file_jobs WHERE thread_id = ${id}`
        )
      );
      for (const j of jobs) {
        await deleteByPrefix(`workspaces/${j.workspace_id}/file-jobs/${j.id}/`);
        // The bench's thumbnails of the job's file: a bench cache, gone with the chat (the file itself stays).
        if (j.thumbs && isThumbsDir(j.thumbs)) await deleteByPrefix(j.thumbs);
        if (j.renders && isRendersDir(j.renders)) await deleteByPrefix(j.renders);
      }
      await db.transaction(async (tx) => {
        // Sources, figures and citations name the chat as their session; no foreign key follows them.
        await tx.execute(sql`DELETE FROM moe_citations WHERE session_id = ${id}`);
        await tx.execute(sql`DELETE FROM moe_source_figures WHERE session_id = ${id}`);
        await tx.execute(sql`DELETE FROM moe_sources WHERE session_id = ${id}`);
        // Messages, file jobs, plans, the turn record and spawn artifacts follow by cascade.
        await tx.execute(sql`DELETE FROM moe_runs WHERE id = ${id}`);
      });
      chatsPurged += 1;
    } catch (err) {
      chatsRetained += 1;
      deps.log?.warn({ err, chatId: id }, "retention.chat_purge_failed");
    }
  }
  return {
    dryRun: false,
    stepsRemoved,
    chatsPurged,
    chatsRetained,
    thumbsRemoved,
    rendersRemoved,
    evalDocumentsRemoved,
  };
}

/** A thumbnails folder as evals/bench/thumbnails.ts names it: under a workspace, ending ".thumbs/". */
const isThumbsDir = (dir: string): boolean => /^workspaces\/[^/]+\/.+\.thumbs\/$/.test(dir);
/** A score-size renders folder as evals/bench/thumbnails.ts names it: ending ".renders/1600x900/". */
const isRendersDir = (dir: string): boolean =>
  /^workspaces\/[^/]+\/.+\.renders\/1600x900\/$/.test(dir);

/** The bench's cache folders (a job's note `key`) drawn before the cutoff: removed, and the note cleared. Never throws. */
async function reapBenchCache(
  db: Database,
  key: "benchThumbs" | "benchRenders",
  cutoff: string,
  deleteByPrefix: (prefix: string) => Promise<void>,
  log?: RetentionLog
): Promise<number> {
  const logName =
    key === "benchThumbs" ? "retention.bench_thumbs_failed" : "retention.bench_renders_failed";
  const valid = key === "benchThumbs" ? isThumbsDir : isRendersDir;
  // `key` is one of the two literals above, never input.
  const k = sql.raw(`'${key}'`);
  let removed = 0;
  try {
    const old = rowsOf<{ id: string; dir: string }>(
      await db.execute(sql`
        SELECT id, detail -> ${k} ->> 'dir' AS dir FROM file_jobs
        WHERE detail ? ${k} AND (detail -> ${k} ->> 'at')::timestamptz < ${cutoff}::timestamptz
        LIMIT ${CHAT_BATCH}`)
    );
    for (const r of old) {
      try {
        if (r.dir && valid(r.dir)) await deleteByPrefix(r.dir);
        await db.execute(sql`UPDATE file_jobs SET detail = detail - ${k} WHERE id = ${r.id}`);
        removed += 1;
      } catch (err) {
        log?.warn({ err, jobId: r.id }, logName);
      }
    }
  } catch (err) {
    log?.warn({ err }, logName);
  }
  return removed;
}

/** The documents eval arms wrote, on evals older than the cutoff: taken off their result rows. Never throws. */
async function reapEvalDocuments(
  db: Database,
  cutoff: string,
  log?: RetentionLog
): Promise<number> {
  try {
    const rows = rowsOf<{ id: string }>(
      await db.execute(sql`
        UPDATE moe_content_evals e
        SET results = (
          SELECT coalesce(jsonb_agg(r.value - 'document' ORDER BY r.ord), '[]'::jsonb)
          FROM jsonb_array_elements(e.results) WITH ORDINALITY AS r(value, ord)
        )
        WHERE e.created_at < ${cutoff}::timestamptz
          AND jsonb_typeof(e.results) = 'array'
          AND EXISTS (SELECT 1 FROM jsonb_array_elements(e.results) x WHERE x ? 'document')
        RETURNING e.id`)
    );
    return rows.length;
  } catch (err) {
    log?.warn({ err }, "retention.eval_documents_failed");
    return 0;
  }
}
