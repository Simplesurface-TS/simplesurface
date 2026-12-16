/**
 * Suggestion chips (routes/moe/suggestions.ts): what a place is given, read only from data we already have, and where
 * a made set is kept.
 *
 *   workspace  its name; the latest finished Moe answer there (the question before it, and the next questions
 *              already shown for it); its simple.docs with their first line (simple_docs.content_text, cheap); its
 *              other files by name (their text lives in storage: not cheap, so not read)
 *   home       the caller's most recently active workspaces that have a real answer or a saved document
 *              (HOME_WORKSPACES, three; listUserWorkspaces' lastActivityAt, ordered as the web's recentWorkspaces
 *              does), each with its latest finished answer and newest document; its basis comes from the list
 *              alone (loadHomeCandidates), and the answers and documents are read only when a set is made.
 *              "Active" is the latest Moe message there by any member, else the latest document save, else its
 *              creation: an open alone is not recorded anywhere, so it does not count
 *
 * Every read runs under the caller's RLS. Saved sets live in Redis (no table): one per user for Home, one per user
 * and workspace, kept 30 days.
 */
import { randomBytes } from "node:crypto";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import { z } from "zod";
import { asksTheAnalyst, fileKind } from "@simplesurface/shared";
import type { Database } from "../../db/index.js";
import { documents, simpleDocs, workspaces } from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";
import { listUserWorkspaces } from "../../lib/authz.js";
import { textOf, type ThreadMessage } from "../../moe-next/update/material.js";
import {
  CHIP_FILL_MAX,
  HOME_SCAN_MAX,
  homeWorkspaces,
  pickHomeWorkspaces,
  NO_FILES,
  SUGGESTION_KINDS,
  type FileSetDigest,
  type HomeCandidate,
  type HomeFacts,
  type SuggestionChip,
  type WorkspaceBasisFacts,
  type WorkspaceFacts,
} from "../../moe-next/suggestions.js";
import type { RunPersistContext } from "./persistence.js";
import { filingsOf, stateOf } from "./file-store.js";
import { loadThreadMessages } from "./update-store.js";

/** Files and documents read per workspace, newest first. */
const FILES_READ = 60;
/** Of a simple.doc's text, only this much is read for its first line. */
const DOC_HEAD_CHARS = 400;

type AnswerRow = {
  id: string;
  run_id: string;
  run_title: string;
  segments: unknown;
  /** The analyst's question this answer follows (its sequence number), when there is one. */
  question_seq?: number | null;
  /** When the answer was saved. */
  created_at?: Date | string | null;
};

/** Finished answers read per chat, newest first, to step past questions Moe asked the analyst. */
const ANSWERS_PER_CHAT = 5;

/**
 * Moe asking the analyst something (a clarifying question), not an answer: no citation and asksTheAnalyst. Home's
 * suggestions step past such a message. (The chat's own chips under an answer are written by Moe itself now,
 * moe-next/chips.ts; this rule is Home's alone.)
 */
const asksAnalyst = (segments: ThreadMessage["segments"]): boolean =>
  !segments.some((s) => s.type === "cite") && asksTheAnalyst(textOf({ segments }));

/**
 * The caller's latest finished Moe answer in a workspace, from their three most recently active chats there, newest
 * first:
 *   - a finished turn only: in a chat whose latest turn did not complete (running, errored, aborted, or waiting on the
 *     analyst), only messages before the analyst's latest question count;
 *   - an answer only: an assistant message with text that is not Moe asking the analyst something (asksAnalyst).
 * Null when there is none.
 */
async function latestAnswer(tx: Database, workspaceId: string): Promise<AnswerRow | null> {
  const rows = (await tx.execute(sql`
    SELECT a.id, a.run_id, r.title AS run_title, a.segments, a.created_at,
      (SELECT max(q.sequence_num) FROM moe_messages q
        WHERE q.run_id = a.run_id AND q.role = 'user' AND q.sequence_num < a.sequence_num) AS question_seq
    FROM (
      SELECT id, title, status, last_message_at FROM moe_runs
      -- The caller's own chats only (chats are private, K2); the tx is the caller's withRLS.
      WHERE workspace_id = ${workspaceId} AND user_id = app_current_user_id() AND deleted_at IS NULL
      ORDER BY last_message_at DESC
      LIMIT 3
    ) r
    CROSS JOIN LATERAL (
      SELECT m.id, m.run_id, m.segments, m.sequence_num, m.created_at
      FROM moe_messages m
      WHERE m.run_id = r.id
        AND m.role = 'assistant'
        AND m.hidden_at IS NULL
        AND m.segments @> '[{"type":"text"}]'::jsonb
        AND (
          r.status = 'completed'
          OR m.sequence_num < COALESCE((
            SELECT max(u.sequence_num) FROM moe_messages u
            WHERE u.run_id = r.id AND u.role = 'user' AND u.hidden_at IS NULL
          ), 0)
        )
      ORDER BY m.sequence_num DESC
      LIMIT ${ANSWERS_PER_CHAT}
    ) a
    ORDER BY r.last_message_at DESC, a.sequence_num DESC
  `)) as unknown as AnswerRow[];
  for (const row of rows) {
    const segments = (row.segments ?? []) as ThreadMessage["segments"];
    if (textOf({ segments }) && !asksAnalyst(segments)) return row;
  }
  return null;
}

/** The first line of a simple.doc worth showing: not its title again, without markdown marks. */
export function firstLine(head: string | null, title: string): string {
  for (const raw of (head ?? "").split(/\r?\n/)) {
    const line = raw
      .replace(/^\s*(?:#{1,6}\s+|[-*>]\s+|\d+\.\s+)/, "")
      .replace(/[*_`]/g, "")
      .trim();
    if (!line) continue;
    if (line.toLowerCase() === title.trim().toLowerCase()) continue;
    return line.slice(0, 200);
  }
  return "";
}

/** What a workspace open reads first: its name, its latest answer and the basis, all cheap. */
export type WorkspaceRead = { name: string; answer: AnswerRow | null; basis: WorkspaceBasisFacts };

/**
 * The cheap read a workspace open starts with, under the caller's RLS: the name, the latest finished answer (one
 * message) and the documents and files as counts, newest time and an id digest. No chat thread and no document text,
 * so a saved set whose basis holds is given back at this cost. Null when the workspace is not there for them.
 */
export async function loadWorkspaceBasis(
  db: Database,
  ctx: RunPersistContext,
  workspaceId: string
): Promise<WorkspaceRead | null> {
  return withRLS(db, ctx, async (tx) => {
    const [ws] = await tx
      .select({ name: workspaces.name })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .limit(1);
    if (!ws) return null;
    const answer = await latestAnswer(tx, workspaceId);
    const sets = (await tx.execute(sql`
      SELECT (format = 'simpledoc') AS doc, count(*)::int AS n, max(created_at) AS latest,
             md5(string_agg(id::text, ',' ORDER BY id)) AS ids
      FROM documents
      WHERE workspace_id = ${workspaceId} AND deleted_at IS NULL
      GROUP BY 1
    `)) as unknown as { doc: boolean; n: number; latest: Date | string | null; ids: string }[];
    const digest = (doc: boolean): FileSetDigest => {
      const row = sets.find((r) => r.doc === doc);
      if (!row) return NO_FILES;
      const latest = row.latest ? new Date(row.latest).toISOString() : null;
      return { count: Number(row.n), latest, ids: row.ids ?? "" };
    };
    return {
      name: ws.name,
      answer,
      basis: {
        workspaceId,
        answerId: answer?.id ?? null,
        documents: digest(true),
        files: digest(false),
      },
    };
  });
}

/**
 * The workspace's full facts, read only when a set is to be made: the answer's chat thread (the question before it
 * and the next questions shown) and the documents and files with their titles and first lines.
 */
export async function loadWorkspaceFacts(
  db: Database,
  ctx: RunPersistContext,
  workspaceId: string,
  first: WorkspaceRead
): Promise<WorkspaceFacts> {
  const read = await withRLS(db, ctx, async (tx) => {
    const docs = await tx
      .select({
        id: documents.id,
        title: documents.title,
        format: documents.format,
        mimeType: documents.mimeType,
        head: sql<string | null>`left(${simpleDocs.contentText}, ${DOC_HEAD_CHARS})`,
      })
      .from(documents)
      .leftJoin(simpleDocs, eq(simpleDocs.documentId, documents.id))
      .where(and(eq(documents.workspaceId, workspaceId), isNull(documents.deletedAt)))
      .orderBy(desc(documents.createdAt), desc(documents.id))
      .limit(FILES_READ);
    return { name: first.name, answer: first.answer, docs };
  });

  let answer: WorkspaceFacts["answer"] = null;
  if (read.answer) {
    const messages = await loadThreadMessages(db, ctx, read.answer.run_id);
    const at = messages.find((m) => m.id === read.answer!.id);
    if (at) {
      const question = messages
        .filter((m) => m.role === "user" && m.sequenceNum < at.sequenceNum && textOf(m))
        .at(-1);
      const state = stateOf(messages).state;
      const seqOf = new Map(messages.map((m) => [m.id, m.sequenceNum]));
      // Shown under it: the thread's answerNext for this answer, and the next questions of a filing made after it.
      const next = [
        ...(state.answerNext?.messageId === at.id ? state.answerNext.next : []),
        ...filingsOf(messages)
          .filter((f) => (seqOf.get(f.messageId) ?? 0) > at.sequenceNum)
          .flatMap((f) => f.stored.filing.next),
      ];
      answer = {
        id: at.id,
        runTitle: read.answer.run_title ?? "",
        question: question ? textOf(question) : null,
        text: textOf(at),
        next: [...new Set(next)],
      };
    }
  }

  const documentsOut: WorkspaceFacts["documents"] = [];
  const files: WorkspaceFacts["files"] = [];
  for (const d of read.docs) {
    if (fileKind(d.format, d.mimeType, d.title) === "simpledoc")
      documentsOut.push({ id: d.id, title: d.title, firstLine: firstLine(d.head, d.title) });
    else files.push({ id: d.id, name: d.title });
  }
  return { workspaceId, name: read.name, answer, documents: documentsOut, files };
}

/** When a workspace last saw real activity (as the web's activityTime): lastActivityAt, else updatedAt. */
const activityTime = (w: { lastActivityAt?: string | null; updatedAt?: Date | string | null }) =>
  Date.parse(w.lastActivityAt ?? "") ||
  (w.updatedAt instanceof Date ? w.updatedAt.getTime() : Date.parse(w.updatedAt ?? "")) ||
  0;

/** Most recently active first, ties in the list's own order (the web's recentWorkspaces, apps/web/lib/home). */
export function recentOf<
  T extends {
    status?: string | null;
    lastActivityAt?: string | null;
    updatedAt?: Date | string | null;
  },
>(list: readonly T[], limit: number): T[] {
  return list
    .filter((w) => (w.status ?? "active") === "active")
    .map((w, i) => ({ w, i, t: activityTime(w) }))
    .sort((a, b) => b.t - a.t || a.i - b.i)
    .slice(0, limit)
    .map(({ w }) => w);
}

/**
 * The workspaces Home may read, from the workspace list alone (one query under the caller's RLS): active, most
 * recently active first, and with work in them by the list's own fields (a Moe message, or a document saved after
 * the workspace was made), at most HOME_SCAN_MAX. A brand-new empty workspace is never read further. Home's basis
 * is made from these, so a saved set whose basis holds costs this one query.
 */
export async function loadHomeCandidates(
  db: Database,
  ctx: RunPersistContext
): Promise<HomeCandidate[]> {
  const list = await withRLS(db, ctx, (tx) => listUserWorkspaces(tx, ctx.userId));
  const worked = list.filter(
    (w) =>
      !!w.latestRun ||
      (w.lastActivityAt !== null &&
        Date.parse(w.lastActivityAt) > new Date(w.createdAt as Date | string).getTime())
  );
  return recentOf(worked, HOME_SCAN_MAX).map((w) => ({
    id: w.id,
    name: w.name,
    lastActivityAt: w.lastActivityAt ?? null,
  }));
}

/**
 * Home's facts under the caller's RLS, read only when a set is to be made: of the candidates, newest first, the
 * `limit` that have a real answer or a saved document (pickHomeWorkspaces), each with its latest answer and its
 * newest document (by when it was added).
 */
export async function loadHomeFacts(
  db: Database,
  ctx: RunPersistContext,
  candidates: readonly HomeCandidate[],
  limit: number = homeWorkspaces()
): Promise<HomeFacts> {
  return withRLS(db, ctx, async (tx) => {
    const workspacesOut = await pickHomeWorkspaces(
      candidates,
      async (w) => {
        const a = await latestAnswer(tx, w.id);
        const text = a ? textOf({ segments: (a.segments ?? []) as ThreadMessage["segments"] }) : "";
        const [doc] = await tx
          .select({ id: documents.id, title: documents.title })
          .from(documents)
          .where(and(eq(documents.workspaceId, w.id), isNull(documents.deletedAt)))
          .orderBy(desc(documents.createdAt), desc(documents.id))
          .limit(1);
        return {
          id: w.id,
          name: w.name,
          answer: a ? { id: a.id, title: a.run_title?.trim() || text.slice(0, 120) } : null,
          document: doc ?? null,
        };
      },
      limit
    );
    return { workspaces: workspacesOut };
  });
}

/* ───────────────────────── saved sets (Redis) ───────────────────────── */

export const SAVED_TTL_SECONDS = 30 * 24 * 60 * 60;

const savedSchema = z.object({
  basis: z.string().min(1),
  generatedAt: z.string().min(1),
  chips: z
    .array(
      z.object({
        kind: z.enum(SUGGESTION_KINDS),
        text: z.string().min(1).max(60),
        fill: z.string().min(1).max(CHIP_FILL_MAX),
        workspaceId: z.string().uuid().optional(),
      })
    )
    // Three, or fewer after a refresh where the model kept repeating what was shown (voiceChips partialOnRepeat).
    .min(1)
    .max(3),
});
export type SavedSet = z.infer<typeof savedSchema>;

/** The Redis key for a place's saved set: per user for Home, per user and workspace in a workspace. */
export const savedKey = (userId: string, workspaceId?: string | null): string =>
  workspaceId ? `moe:suggest:v1:ws:${userId}:${workspaceId}` : `moe:suggest:v1:home:${userId}`;

/** The saved set, or null when there is none or it cannot be read (a broken entry counts as none). */
export async function readSaved(redis: Redis, key: string): Promise<SavedSet | null> {
  const raw = await redis.get(key);
  if (!raw) return null;
  try {
    const parsed = savedSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function writeSaved(
  redis: Redis,
  key: string,
  set: { basis: string; generatedAt: string; chips: SuggestionChip[] }
): Promise<void> {
  await redis.set(key, JSON.stringify(set), "EX", SAVED_TTL_SECONDS);
}

/**
 * A short lock so two opens of the same place at once make (and charge for) one set. Its value is the holder's own
 * token, so a holder that outlived the lock never lets go of another open's lock; when the holder ends without a set,
 * the value becomes that outcome ("outcome:no_balance", "outcome:failed") for a few seconds, so a waiting open gives
 * the same answer at once.
 */
export async function takeLock(redis: Redis, key: string, seconds: number): Promise<string | null> {
  const token = randomBytes(8).toString("hex");
  return (await redis.set(`${key}:lock`, token, "EX", seconds, "NX")) === "OK" ? token : null;
}

/** How long an ended holder's outcome stays on the lock for waiting opens. */
export const OUTCOME_SECONDS = 5;
const OUTCOME = "outcome:";

/** The lock as a waiting open sees it: free, held, or ended with an outcome. */
export async function lockState(
  redis: Redis,
  key: string
): Promise<{ state: "free" } | { state: "held" } | { state: "ended"; outcome: string }> {
  const value = await redis.get(`${key}:lock`);
  if (value === null) return { state: "free" };
  if (value.startsWith(OUTCOME)) return { state: "ended", outcome: value.slice(OUTCOME.length) };
  return { state: "held" };
}

/**
 * Lets go of the lock, only when it is still this holder's (token): a set made means it is deleted; an outcome
 * (no_balance, failed) is left on it for OUTCOME_SECONDS. The check and the write are two calls; the window between
 * them is a few milliseconds against a lock of 20 seconds.
 */
export async function dropLock(
  redis: Redis,
  key: string,
  token: string,
  outcome?: string
): Promise<void> {
  if ((await redis.get(`${key}:lock`)) !== token) return;
  if (outcome) await redis.set(`${key}:lock`, `${OUTCOME}${outcome}`, "EX", OUTCOME_SECONDS);
  else await redis.del(`${key}:lock`);
}
