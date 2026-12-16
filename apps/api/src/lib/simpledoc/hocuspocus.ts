/**
 * simple.docs — the embedded Hocuspocus collaboration server.
 *
 * One `Hocuspocus` instance for the whole API process, mounted on the
 * Fastify WebSocket route `GET /collab/simpledoc/:documentId` (see
 * routes/collab/simpledoc.ts). It:
 *
 *   - authenticates each connection with the client's Clerk session
 *     token and checks the user is a `workspace_members` row for the
 *     workspace that owns the document (view-only members connect
 *     read-only);
 *   - loads / persists the Yjs state through `@hocuspocus/extension-
 *     database` against the `simple_docs` table, rewriting the
 *     denormalised snapshot columns on every persist;
 *   - fans changes across Cloud Run instances through
 *     `@hocuspocus/extension-redis` (reusing the shared ioredis
 *     client); without Redis it still works single-instance.
 *
 * Persistence cadence is Hocuspocus's default debounce (~2s after the
 * last change, and immediately on the last disconnect).
 *
 * Membership is looked at again every minute (K3, lib/collab/membership-
 * recheck.ts): a connection whose user is no longer a member of the
 * document's workspace is closed, on this instance, so removing someone
 * takes effect everywhere within 60 s without a cross-instance channel.
 *
 * K5 — the same server carries one live canvas document per workspace, `canvas:<workspaceId>` (see
 * lib/collab/canvas-live.ts): every socket opens it read-only, it is never loaded from or stored to the database, the
 * server alone writes it (a direct connection from the shared-block routes), and its awareness says who is here. Its
 * sockets count toward the same per-user cap and the same minute's membership re-check.
 *
 * Lifecycle logging: `onConnect`, `onAuthenticate`, `onDisconnect` and
 * the `store` hook each emit one structured line (info; warn on auth
 * refusal, error on a persist failure). The WebSocket close code lives
 * on the route, not here — the `onDisconnect` payload does not carry
 * it. The authenticated / closed lines carry the user's running
 * connection count so cap drift is visible in the logs.
 */
import { Hocuspocus, type Extension } from "@hocuspocus/server";
import { Database } from "@hocuspocus/extension-database";
import { Redis as HocuspocusRedis } from "@hocuspocus/extension-redis";
import type { Redis } from "ioredis";
import { withoutCommandTimeout } from "../redis-timeouts.js";
import { verifyToken } from "@clerk/backend";
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { deriveSnapshot } from "@simplesurface/simpledoc";
import {
  CANVAS_PRESENCE_MS,
  canvasLiveDocName,
  workspaceOfCanvasDoc,
  type CanvasPresenceState,
} from "@simplesurface/shared";
import type { FastifyInstance } from "fastify";
import {
  documents,
  itemLeases,
  simpleDocs,
  users,
  workspaceMembers,
  workspaces,
} from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";
import {
  pairKey,
  startMembershipRecheck,
  type MembershipLookup,
} from "../collab/membership-recheck.js";
import { noteUserFirst } from "../user-firsts.js";

/**
 * A view-only member connects but cannot mutate the document. K7 — so does a member who could edit but does not hold
 * the simpledoc's check-out in a workspace of two or more: the re-check's lookup names that case `checked_out`.
 */
const READ_ONLY_ROLES = new Set(["viewer", "checked_out"]);

/**
 * K7 — whether a member with this role may write the simpledoc now: in a workspace of one, always (no lease, as
 * before); otherwise only the live holder of its check-out.
 */
function simpledocWritable(input: {
  role: string;
  members: number;
  holderId: string | null;
  userId: string;
}): boolean {
  if (input.role === "viewer") return false;
  return input.members <= 1 || input.holderId === input.userId;
}

/** K5 — a workspace's live canvas document (by its name's prefix; `workspaceOfCanvasDoc` validates the id). */
const isCanvasDoc = (documentName: string) => documentName.startsWith("canvas:");

/** Cap concurrent collab sockets per user (all documents combined). */
const MAX_CONNECTIONS_PER_USER = 12;

/** The context `onAuthenticate` attaches to every connection. */
export interface SimpleDocConnectionContext {
  userId: string;
  orgId: string | null;
  /** Display name + colour for the collaboration caret. */
  name: string;
  color: string;
}

/** Deterministic pleasant colour from a user id — stable across sessions. */
function colorForUser(userId: string): string {
  let hash = 0;
  for (let i = 0; i < userId.length; i++) hash = (hash * 31 + userId.charCodeAt(i)) | 0;
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue} 68% 45%)`;
}

/**
 * Hocuspocus puts `error.reason` on the wire as the permission-denied
 * payload, so the reason the client reads is whatever we set here (it
 * falls back to "permission-denied" when the field is absent). The three
 * refusal CASES behind `forbidden` — deleted, missing, not a member —
 * stay out of it: the client is told only that it was refused.
 */
class CollabAuthError extends Error {
  constructor(readonly reason: "unauthorized" | "forbidden" | "too_many_connections") {
    super(reason);
  }
}

/**
 * Which of the three refusal cases a lookup landed in. The log line names
 * it; the client never sees it (see `CollabAuthError`).
 *
 * - `deleted` — the row exists and this user can see it, but it is in the
 *   trash. This is the case behind the retry storm of 2026-09-19: six
 *   deleted simple.docs, 315 refusals in 28 minutes, one user.
 * - `not_a_member` — visible row, no membership row to carry a role.
 * - `not_visible` — no row at all under this user's RLS scope: either the
 *   id names nothing or it names a document in a workspace they aren't in.
 *   The two are indistinguishable from here BY DESIGN — RLS is what makes
 *   a non-member's query empty — so the log says which it can know.
 */
export type CollabRefusal = "deleted" | "not_a_member" | "not_visible";

/**
 * Classify a refusal from the single RLS-scoped lookup `onAuthenticate`
 * already makes. Pure, and exported so the case-naming is unit-tested
 * without a database.
 */
export function classifyCollabRefusal(
  row: { role: string | null; deletedAt?: Date | null } | undefined
): CollabRefusal | null {
  if (!row) return "not_visible";
  if (row.deletedAt != null) return "deleted";
  if (!row.role) return "not_a_member";
  return null;
}

/**
 * The `store` hook's deleted-document guard, as a SQL predicate on the
 * persist itself.
 *
 * "Deleted" is `documents.deleted_at IS NOT NULL` — the same definition
 * `onAuthenticate` reads and `classifyCollabRefusal` names; there is no
 * second notion of deleted anywhere in here. Expressed as one EXISTS so
 * the persist stays a single statement: the hook is debounced, but a
 * separate SELECT before every store would double its queries to learn
 * something the UPDATE can decide itself.
 *
 * Hard-deleted is covered without a second clause — the `simple_docs`
 * row cascades away with its `documents` row, so the UPDATE matches
 * nothing either way.
 */
export function liveDocumentGuard(documentId: string): SQL {
  return sql`exists (select 1 from ${documents} where ${documents.id} = ${documentId} and ${documents.deletedAt} is null)`;
}

/**
 * Why a guarded persist matched no rows. The UPDATE cannot say, so this
 * names it from one diagnostic lookup — run ONLY on that path, never on
 * a successful store.
 *
 * The case that matters is `live`. The guard is an EXISTS on `documents`
 * evaluated under the storing user's RLS context, so "no rows" means
 * "deleted" only if that user could have seen a live row at all. Today
 * they always can — `documents_isolation` (migration 0006) and
 * `simple_docs_isolation` (migration 0110) are the SAME membership
 * predicate on `app_current_user_id()`, and 0110's subquery reads
 * `documents` through 0006's policy, so the rows this user may UPDATE in
 * `simple_docs` are a subset of the rows they may SELECT in `documents`.
 * `onAuthenticate` has also already proven both, under a strictly
 * narrower context (orgId null) and refusing anyone without a
 * `workspace_members` role. But that is a property of two migrations
 * that could drift apart, and the failure it would cause is silent data
 * loss mislabelled "deleted". So: if the document is visibly live and
 * the write still found nothing, say so at error level instead.
 */
export type StoreSkip = "deleted" | "gone" | "live";

/**
 * Pure, and exported so the case-naming is unit-tested without a
 * database (same shape as `classifyCollabRefusal`).
 *
 * - `deleted` — the row is visible and in the trash. The intended skip.
 * - `gone` — no `documents` row under this user's RLS scope: hard-
 *   deleted / cascaded away, or invisible. Indistinguishable from here
 *   BY DESIGN (RLS is what makes the query empty), and both mean there
 *   is nothing to persist into.
 * - `live` — visible, not deleted, and the write STILL matched nothing.
 *   Should be unreachable; the `simple_docs` row is missing or the two
 *   policies have diverged.
 */
export function classifyStoreSkip(row: { deletedAt: Date | null } | undefined): StoreSkip {
  if (!row) return "gone";
  if (row.deletedAt != null) return "deleted";
  return "live";
}

/** One tally per Hocuspocus instance (tests build their own). */
const connectionsByServer = new WeakMap<Hocuspocus, ReturnType<typeof collabConnections>>();

/**
 * The per-user connection tally behind `MAX_CONNECTIONS_PER_USER`, and
 * the way a socket gives its slots back.
 *
 * A slot is taken in `onAuthenticate` and released by whichever fires
 * first for that (socket, document): Hocuspocus's `onDisconnect`, or —
 * for a socket that never got that far — the route's `close` handler
 * via `releaseSocket`. `onDisconnect` alone is not enough: it only runs
 * for a document connection that was fully established, so a client
 * that mounts an editor and immediately unmounts it (authenticated,
 * then gone before the document loaded) used to leave its increment
 * behind for the process's lifetime, and twelve of those locked the
 * user out of every document.
 *
 * Server-side direct connections (the agent edit route) are outside all
 * of this by construction: `openDirectConnection` marks itself
 * authenticated and never calls `onAuthenticate`, so no slot is ever
 * taken for one. Its close does reach `onDisconnect`, but with the
 * literal socket id `"server"` — never a real socket's `randomUUID`, so
 * `releaseSlot` finds no record and returns a user's slot to nobody.
 */
export function collabConnections(hocuspocus: Hocuspocus): {
  /**
   * Hand back every slot the socket still holds, keyed by the upgrade
   * request the route passed to `handleConnection`. Returns what was
   * released so the close log can carry the running count.
   */
  releaseSocket(request: unknown): { userId: string | null; released: number; count: number };
  /** The user's live slot count — what the cap compares against. */
  countFor(userId: string): number;
} {
  const connections = connectionsByServer.get(hocuspocus);
  if (!connections) throw new Error("simpledoc collab: not a createSimpledocHocuspocus instance");
  return connections;
}

let sharedInstance: Hocuspocus | null = null;

/**
 * The one collaboration server for this process. The WS route and the
 * agent edit route (`POST /documents/:id/simpledoc/edit`, which opens a
 * direct connection) must share it. Lazily built on first use; tests
 * call `createSimpledocHocuspocus` directly for an isolated instance.
 */
export function getSimpledocHocuspocus(fastify: FastifyInstance): Hocuspocus {
  if (!sharedInstance) sharedInstance = createSimpledocHocuspocus(fastify);
  return sharedInstance;
}

/**
 * The process's collaboration server IF one was ever built — never
 * builds one. Callers that only want to act on connections that already
 * exist (deleting a document) must not construct a Hocuspocus, and its
 * Redis subscriber, as a side effect of an unrelated request.
 */
export function peekSimpledocHocuspocus(): Hocuspocus | null {
  return sharedInstance;
}

/**
 * Drop this instance's live editor sockets for documents that have just
 * been deleted.
 *
 * Synchronous: Hocuspocus's `closeConnections(documentName?)` walks its
 * in-memory documents and calls `connection.close(ResetConnection)` —
 * close code 4205 — on each, returning void. The client reconnects on
 * 4205, `onAuthenticate` then refuses it with `forbidden` (the `deleted`
 * case in the refusal log), and the web client treats that as terminal.
 * So the socket goes away in one reconnect rather than hanging on with
 * an editor the analyst has already thrown out.
 *
 * Best-effort, and never throws: the delete has already committed by the
 * time this runs, so failing the response over a socket we could not
 * close would undo nothing and lose the 204. The guarantee lives in the
 * `store` guard, not here.
 *
 * OUT OF SCOPE — cross-instance close. Hocuspocus's Redis extension
 * fans out document updates, not "close this document's sockets", and
 * we are deliberately not adding a pub/sub channel of our own for it. A
 * socket held on ANOTHER Cloud Run instance therefore stays open until
 * the client drops it; what it cannot do is write, because that
 * instance's store hook runs the same `liveDocumentGuard`.
 */
export function closeSimpledocConnections(
  fastify: FastifyInstance,
  documentIds: readonly string[]
): void {
  const hocuspocus = peekSimpledocHocuspocus();
  // No server on this instance → no sockets on this instance.
  if (!hocuspocus || documentIds.length === 0) return;
  for (const documentName of documentIds) {
    try {
      hocuspocus.closeConnections(documentName);
    } catch (err) {
      fastify.log.warn(
        { err, documentName },
        "simpledoc collab: failed to close connections after delete"
      );
    }
  }
}

/**
 * The members-and-roles lookup behind the minute's re-check, for every (user, simpledoc) pair open on this instance:
 * one query on adminDb (BYPASSRLS), because it asks about many users at once and no single user's RLS context could.
 */
export function simpledocMembershipLookup(fastify: FastifyInstance): MembershipLookup {
  return async (pairs) => {
    const roles = new Map<string, string>();
    const docPairs = pairs.filter((p) => !isCanvasDoc(p.documentName));
    if (docPairs.length) {
      const docIds = [...new Set(docPairs.map((p) => p.documentName))];
      const userIds = [...new Set(docPairs.map((p) => p.userId))];
      // K7 — a lapsed check-out is finished here too (its version written, the row let go) before rights are read.
      const { finishExpired } = await import("../collab/leases.js");
      // A version that can't be written leaves its lapse for the next tick; the rights below still read it as lapsed.
      await finishExpired(fastify, { itemIds: docIds }).catch(() => undefined);
      const rows = await fastify.adminDb
        .select({
          documentId: documents.id,
          userId: workspaceMembers.userId,
          role: workspaceMembers.role,
          members: sql<number>`(select count(*)::int from ${workspaceMembers} m where m.workspace_id = ${documents.workspaceId})`,
          holderId: sql<
            string | null
          >`(select l.holder_id::text from ${itemLeases} l where l.item_id = ${documents.id} and l.expires_at >= now())`,
        })
        .from(documents)
        .innerJoin(workspaceMembers, eq(workspaceMembers.workspaceId, documents.workspaceId))
        .where(and(inArray(documents.id, docIds), inArray(workspaceMembers.userId, userIds)));
      // K7 — the effective role for this document: one who could edit but does not hold its check-out reads it.
      for (const r of rows)
        roles.set(
          pairKey(r.userId, r.documentId),
          r.role !== "viewer" && !simpledocWritable({ ...r, holderId: r.holderId ?? null })
            ? "checked_out"
            : r.role
        );
    }
    // K5 — a live canvas belongs to its workspace: membership of the workspace is the whole question.
    const canvasPairs = pairs.filter((p) => workspaceOfCanvasDoc(p.documentName));
    if (canvasPairs.length) {
      const wsIds = [...new Set(canvasPairs.map((p) => workspaceOfCanvasDoc(p.documentName)!))];
      const userIds = [...new Set(canvasPairs.map((p) => p.userId))];
      const rows = await fastify.adminDb
        .select({
          workspaceId: workspaceMembers.workspaceId,
          userId: workspaceMembers.userId,
          role: workspaceMembers.role,
        })
        .from(workspaceMembers)
        .where(
          and(
            inArray(workspaceMembers.workspaceId, wsIds),
            inArray(workspaceMembers.userId, userIds)
          )
        );
      for (const r of rows) roles.set(pairKey(r.userId, canvasLiveDocName(r.workspaceId)), r.role);
    }
    return roles;
  };
}

/**
 * The connection's role for the document it asks for, from one RLS-scoped lookup as this user. Undefined = nothing
 * visible; a row without a role = not a member; a simpledoc's `deletedAt` = in the trash.
 *
 * K5 — a live canvas belongs to its workspace, so the question is membership of the workspace itself.
 */
async function lookupAccess(
  db: FastifyInstance["db"],
  userId: string,
  documentName: string
): Promise<
  | {
      role: string | null;
      orgId: string | null;
      deletedAt?: Date | null;
      members?: number;
      holderId?: string | null;
    }
  | undefined
> {
  if (isCanvasDoc(documentName)) {
    const workspaceId = workspaceOfCanvasDoc(documentName);
    if (!workspaceId) return undefined;
    const rows = await withRLS(db, { userId, orgId: null }, (tx) =>
      tx
        .select({ role: workspaceMembers.role, orgId: workspaces.orgId })
        .from(workspaces)
        .leftJoin(
          workspaceMembers,
          and(eq(workspaceMembers.workspaceId, workspaces.id), eq(workspaceMembers.userId, userId))
        )
        .where(eq(workspaces.id, workspaceId))
        .limit(1)
    );
    return rows[0];
  }
  // RLS IS the authorization gate: scoped to this user, a
  // non-member sees zero `documents` rows for `documentName`, so an
  // empty result means "no access". The same query yields the
  // workspace's org (for the RLS context of fetch/store) and the
  // member's role (for read-only). A soft-deleted doc must not
  // accept a live connection either — if one did, edits would keep
  // persisting to a row the 30-day hard-delete sweep later cascades
  // away, at which point the `store` hook updates zero rows silently
  // and the edits vanish. `deletedAt` is SELECTed rather than
  // filtered in SQL so the refusal log can name that case apart from
  // "no row" and "no role" — one query still, three named outcomes.
  const rows = await withRLS(db, { userId, orgId: null }, (tx) =>
    tx
      .select({
        role: workspaceMembers.role,
        orgId: workspaces.orgId,
        deletedAt: documents.deletedAt,
        // K7 — check-out: the workspace's member count and the simpledoc's live holder, under this user's RLS.
        members: sql<number>`(select count(*)::int from ${workspaceMembers} m where m.workspace_id = ${documents.workspaceId})`,
        holderId: sql<
          string | null
        >`(select l.holder_id::text from ${itemLeases} l where l.item_id = ${documents.id} and l.expires_at >= now())`,
      })
      .from(documents)
      .innerJoin(workspaces, eq(workspaces.id, documents.workspaceId))
      .leftJoin(
        workspaceMembers,
        and(
          eq(workspaceMembers.workspaceId, documents.workspaceId),
          eq(workspaceMembers.userId, userId)
        )
      )
      .where(eq(documents.id, documentName))
      .limit(1)
  );
  return rows[0];
}

export function createSimpledocHocuspocus(fastify: FastifyInstance): Hocuspocus {
  const { db } = fastify;
  /** Live slots per user — what the cap compares against. */
  const connectionsByUser = new Map<string, number>();
  /** The documents each socket holds a slot for, keyed by Hocuspocus's socket id. */
  const slotsBySocket = new Map<string, { userId: string; documents: Set<string> }>();
  /**
   * The route's `close` handler only has the upgrade request;
   * `onAuthenticate` is the one place that and the socket id are both
   * in scope, so it records the link here.
   */
  const socketIdByRequest = new WeakMap<object, string>();

  /**
   * Hand one slot back. The slot record IS the token: whichever of
   * `onDisconnect` / the socket close runs first deletes it, and the
   * other finds nothing — so one increment can never be decremented
   * twice, and never zero times.
   */
  const releaseSlot = (socketId: string, documentName: string): void => {
    const slots = slotsBySocket.get(socketId);
    if (!slots?.documents.delete(documentName)) return;
    if (slots.documents.size === 0) slotsBySocket.delete(socketId);
    const remaining = (connectionsByUser.get(slots.userId) ?? 1) - 1;
    if (remaining <= 0) connectionsByUser.delete(slots.userId);
    else connectionsByUser.set(slots.userId, remaining);
  };

  /** K5 — when each live-canvas socket last had an awareness update let through (the presence throttle). */
  const lastPresenceAt = new WeakMap<object, number>();

  const database = new Database({
    async fetch({ documentName, context }) {
      // K5 — a live canvas starts empty on every load and is never stored: the rows are the truth, and a canvas
      // that (re)connects reads the Shared list again.
      if (isCanvasDoc(documentName)) return null;
      const ctx = context as SimpleDocConnectionContext;
      const rows = await withRLS(db, { userId: ctx.userId, orgId: ctx.orgId }, (tx) =>
        tx
          .select({ yjsState: simpleDocs.yjsState })
          .from(simpleDocs)
          .where(eq(simpleDocs.documentId, documentName))
          .limit(1)
      );
      const row = rows[0];
      return row ? new Uint8Array(row.yjsState) : null;
    },
    async store({ documentName, state, lastContext }) {
      if (isCanvasDoc(documentName)) return;
      const ctx = lastContext as SimpleDocConnectionContext;
      try {
        const snapshot = deriveSnapshot(new Uint8Array(state));
        // The guard that makes a delete stick. A connection open when
        // the document was deleted keeps its Y.Doc — and Hocuspocus's
        // debounce, plus the store it runs on the last disconnect, then
        // writes to the trashed row long after the DELETE answered 204
        // (67 seconds, in the Cloud Run logs of 2026-09-20). Closing the
        // sockets is only half of it: this instance cannot close a
        // socket held on another one, but every instance's store goes
        // through this predicate.
        const written = await withRLS(db, { userId: ctx.userId, orgId: ctx.orgId }, (tx) =>
          tx
            .update(simpleDocs)
            .set({
              yjsState: Buffer.from(state),
              contentJson: snapshot.json,
              contentText: snapshot.text,
              wordCount: snapshot.wordCount,
              version: sql`${simpleDocs.version} + 1`,
              updatedAt: new Date(),
              updatedBy: ctx.userId,
            })
            .where(and(eq(simpleDocs.documentId, documentName), liveDocumentGuard(documentName)))
            .returning({ documentId: simpleDocs.documentId })
        );
        if (written.length === 0) {
          // Cold path: one extra lookup, paid only when a write is about
          // to be dropped, to name WHICH case it is. A skip must never
          // be able to pass off a live document as deleted — see
          // `classifyStoreSkip`. Diagnosing must not itself escalate, so
          // a failure here degrades to the loud line rather than
          // rethrowing into the "failed to persist" branch.
          let diagnosis: StoreSkip = "live";
          let diagnosisError: unknown;
          try {
            const [row] = await withRLS(db, { userId: ctx.userId, orgId: ctx.orgId }, (tx) =>
              tx
                .select({ deletedAt: documents.deletedAt })
                .from(documents)
                .where(eq(documents.id, documentName))
                .limit(1)
            );
            diagnosis = classifyStoreSkip(row);
          } catch (err) {
            diagnosisError = err;
          }
          const line = { documentName, bytes: state.length, userId: ctx.userId, diagnosis };
          if (diagnosis === "live") {
            // Not a delete. Do not pretend it is one: the analyst's
            // edits are being dropped and nobody would know.
            fastify.log.error(
              { ...line, err: diagnosisError },
              "simpledoc collab: store refused for a live document"
            );
            return;
          }
          // The intended skip. Not an error: the write is dropped on
          // purpose and the connection is left to Hocuspocus, which
          // unloads the document when its last socket goes. Restoring
          // from the bin clears `deleted_at`, the predicate passes
          // again, and the next store writes normally.
          fastify.log.warn(line, `simpledoc collab: store skipped (${diagnosis})`);
          return;
        }
        fastify.log.info(
          { documentName, bytes: state.length, wordCount: snapshot.wordCount, userId: ctx.userId },
          "simpledoc collab: persisted Yjs state"
        );
        // Cohort first_edit_at: a save of the person's own change (lib/user-firsts.ts). Never waits on or fails the store.
        noteUserFirst(fastify.db, fastify.log, ctx.userId, "edit");
      } catch (err) {
        fastify.log.error(
          { err, documentName, bytes: state.length },
          "simpledoc collab: failed to persist Yjs state"
        );
        throw err;
      }
    },
  });

  const extensions: Extension[] = [database];

  if (fastify.redis) {
    extensions.push(new HocuspocusRedis(editorRedisOptions(fastify.redis)));
  } else {
    fastify.log.warn(
      "simpledoc collab: REDIS_URL unset — cross-instance sync disabled (single-instance only)"
    );
  }

  let stopRecheck = () => {};
  const hocuspocus = new Hocuspocus({
    name: "simpledoc",
    extensions,

    async onDestroy() {
      stopRecheck();
    },

    async onConnect({ documentName }) {
      fastify.log.info({ documentName }, "simpledoc collab: connection opened");
    },

    async onAuthenticate({ token, documentName, connectionConfig, socketId, request }) {
      const clerkUserId = await resolveClerkUserId(token);

      // `users` is an RLS-free table (see lib/authz.ts) — a plain lookup
      // maps the Clerk subject to our user id.
      const userRows = await db
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(eq(users.clerkUserId, clerkUserId))
        .limit(1);
      const user = userRows[0];
      if (!user) throw new CollabAuthError("unauthorized");

      const row = await lookupAccess(db, user.id, documentName);
      // Deleted, not visible, or visible without a role → refuse. The
      // log names WHICH; the client is told only that it was refused
      // (D24 — the old single line covered all three, so a deleted
      // document read as a permissions fault in the logs).
      const refusal = classifyCollabRefusal(row);
      if (refusal !== null || !row?.role) {
        fastify.log.warn(
          { documentName, userId: user.id, refusal },
          `simpledoc collab: connection refused (${refusal})`
        );
        throw new CollabAuthError("forbidden");
      }

      // One slot per (socket, document). Re-authenticating a document
      // this socket already holds — the client retries after a document
      // fails to load — must not take a second slot for one connection.
      let slots = slotsBySocket.get(socketId);
      if (!slots?.documents.has(documentName)) {
        const count = connectionsByUser.get(user.id) ?? 0;
        if (count >= MAX_CONNECTIONS_PER_USER) {
          fastify.log.warn(
            { documentName, userId: user.id, count },
            "simpledoc collab: connection refused (per-user cap)"
          );
          throw new CollabAuthError("too_many_connections");
        }
        connectionsByUser.set(user.id, count + 1);
        if (!slots) {
          slots = { userId: user.id, documents: new Set() };
          slotsBySocket.set(socketId, slots);
        }
        slots.documents.add(documentName);
      }
      // A websocket upgrade always carries its request; a hook called
      // without one (direct calls in tests) has no socket close to link to.
      if (request && typeof request === "object") socketIdByRequest.set(request, socketId);

      // K5 — every socket on a live canvas is read-only: the server is its only writer. K7 — a simpledoc in a
      // workspace of two or more is read-only unless this user holds its check-out.
      const readOnly =
        isCanvasDoc(documentName) ||
        READ_ONLY_ROLES.has(row.role) ||
        !simpledocWritable({
          role: row.role,
          members: row.members ?? 1,
          holderId: row.holderId ?? null,
          userId: user.id,
        });
      if (readOnly) connectionConfig.readOnly = true;

      fastify.log.info(
        {
          documentName,
          userId: user.id,
          role: row.role,
          readOnly,
          connections: connectionsByUser.get(user.id) ?? 0,
        },
        "simpledoc collab: connection authenticated"
      );

      return {
        userId: user.id,
        orgId: row.orgId,
        name: user.name,
        color: colorForUser(user.id),
      } satisfies SimpleDocConnectionContext;
    },

    /**
     * K5 — presence on a live canvas: each socket's awareness says who it is, as the server knows them (a browser
     * cannot name someone else), and one update per CANVAS_PRESENCE_MS reaches the document: one that comes sooner
     * is dropped (it carries the same user id; the next one still applies). Only an update the document took counts
     * (onAwarenessUpdate), so a stale one a reconnecting browser sends first never uses up the slot. Awareness
     * relayed from another instance passes untouched.
     */
    async beforeHandleAwareness({ documentName, connection, context, states }) {
      if (!connection || !isCanvasDoc(documentName)) return;
      const userId = (context as SimpleDocConnectionContext | undefined)?.userId;
      const last = lastPresenceAt.get(connection);
      if (!userId || (last !== undefined && Date.now() - last < CANVAS_PRESENCE_MS)) {
        states.clear();
        return;
      }
      for (const clientId of [...states.keys()])
        states.set(clientId, { user: userId } satisfies CanvasPresenceState);
    },

    async onAwarenessUpdate({ documentName, connection }) {
      if (connection && isCanvasDoc(documentName)) lastPresenceAt.set(connection, Date.now());
    },

    async onDisconnect({ documentName, context, clientsCount, socketId }) {
      const ctx = context as SimpleDocConnectionContext | undefined;
      // The normal path's release. A no-op if the socket already closed
      // (the route got there first) — see `releaseSlot`.
      releaseSlot(socketId, documentName);
      fastify.log.info(
        {
          documentName,
          userId: ctx?.userId,
          clientsRemaining: clientsCount,
          connections: ctx?.userId ? (connectionsByUser.get(ctx.userId) ?? 0) : undefined,
        },
        "simpledoc collab: connection closed"
      );
    },
  });

  // K3 — the minute's membership re-check for this instance's sockets; stopped with the server (onDestroy).
  stopRecheck = startMembershipRecheck(
    hocuspocus,
    simpledocMembershipLookup(fastify),
    // A live canvas is read-only for every role (K5), so only membership closes it.
    (role, documentName) => isCanvasDoc(documentName) || READ_ONLY_ROLES.has(role),
    fastify.log
  );

  connectionsByServer.set(hocuspocus, {
    releaseSocket(request) {
      const socketId = socketIdByRequest.get(request as object);
      const slots = socketId === undefined ? undefined : slotsBySocket.get(socketId);
      if (socketId !== undefined) socketIdByRequest.delete(request as object);
      if (!socketId || !slots) return { userId: null, released: 0, count: 0 };
      const { userId } = slots;
      const released = slots.documents.size;
      for (const documentName of [...slots.documents]) releaseSlot(socketId, documentName);
      return { userId, released, count: connectionsByUser.get(userId) ?? 0 };
    },
    countFor(userId) {
      return connectionsByUser.get(userId) ?? 0;
    },
  });

  return hocuspocus;
}

/**
 * Verify a Clerk session token → the Clerk `sub`. In non-production with
 * ENABLE_TEST_AUTH=1 a `test:<clerkUserId>` token skips Clerk entirely,
 * mirroring the `x-test-user-id` bypass in the clerk-auth plugin (same two gates).
 */
async function resolveClerkUserId(token: string): Promise<string> {
  if (
    process.env.NODE_ENV !== "production" &&
    process.env.ENABLE_TEST_AUTH === "1" &&
    token.startsWith("test:")
  ) {
    const id = token.slice("test:".length).trim();
    if (!id) throw new CollabAuthError("unauthorized");
    return id;
  }
  const secretKey = process.env.CLERK_SECRET_KEY;
  if (!secretKey) throw new CollabAuthError("unauthorized");
  try {
    const claims = await verifyToken(token, { secretKey });
    if (!claims.sub) throw new CollabAuthError("unauthorized");
    return String(claims.sub);
  } catch {
    throw new CollabAuthError("unauthorized");
  }
}

/**
 * The editor's Redis extension options. Its pub and sub clients are copies of the shared client WITHOUT the shared
 * 1 s command limit (redis-timeouts.ts withoutCommandTimeout): its lock runs before the database save, and a lock call
 * cut off by the limit would make the extension skip the save and lose the document's unsaved edits.
 */
export function editorRedisOptions(redis: Redis) {
  return {
    // The extension bundles its own copy of ioredis, so the nominal types differ; the client is the same.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    createClient: () => withoutCommandTimeout(redis) as any,
    prefix: "hpx:simpledoc",
  };
}
