/**
 * The content scope of a Moe entry point (moe-content/scope.ts): the published content the request is pinned to, and,
 * on a bench draft request from a platform admin (`content: "draft"` with `bench: true`) in a bench workspace, that
 * admin's drafts on top. Everything the handler awaits or starts (the voice's calls, post-turn work, a file job) runs
 * in it.
 *
 * The workspace the drafts are checked against is the server's: the route's own, or the one the named chat, offer or
 * job belongs to, read under the caller's RLS. A `workspaceId` in the body is never used. A request without
 * `content: "draft"` reads nothing here: no workspace, no admin check, no drafts, no Redis.
 */
import { eq } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  contentScopeFor,
  scopeForJob,
  withContentScope,
  type ContentScope,
  type JobContent,
} from "../../moe-content/scope.js";
import { withRLS } from "../../db/with-rls.js";
import { fileJobs, moeRuns } from "../../db/schema.js";
import { runIdOfFiling } from "./file-store.js";
import { inLooksOf, loadWorkspaceLooks } from "../../simpleslides/bench/workspace-looks.js";
import { simpleslidesOn } from "../../simpleslides/switch.js";

/** The workspace a request acts in, read only on the draft path. Null when it can't be found. */
export type WorkspaceOf = (request: FastifyRequest) => string | null | Promise<string | null>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const uuidOf = (v: unknown): string | null => (typeof v === "string" && UUID_RE.test(v) ? v : null);
const bodyField = (request: FastifyRequest, field: string) =>
  uuidOf((request.body as Record<string, unknown> | null | undefined)?.[field]);
const paramField = (request: FastifyRequest, field: string) =>
  uuidOf((request.params as Record<string, unknown> | null | undefined)?.[field]);

/** The route's own `:workspaceId` (the turn). */
export const workspaceOfRoute: WorkspaceOf = (request) => paramField(request, "workspaceId");

async function workspaceOfRow(
  fastify: FastifyInstance,
  request: FastifyRequest,
  id: string | null,
  table: "run" | "file"
): Promise<string | null> {
  const user = request.authUser;
  if (!id || !user) return null;
  const ctx = { userId: user.id, orgId: user.activeOrgId ?? null };
  const [row] = await withRLS(fastify.db, ctx, (tx) =>
    table === "run"
      ? tx.select({ w: moeRuns.workspaceId }).from(moeRuns).where(eq(moeRuns.id, id)).limit(1)
      : tx.select({ w: fileJobs.workspaceId }).from(fileJobs).where(eq(fileJobs.id, id)).limit(1)
  );
  return row?.w ?? null;
}

/** The workspace of the chat the body names by `threadId`. */
export const workspaceOfThread =
  (fastify: FastifyInstance): WorkspaceOf =>
  (request) =>
    workspaceOfRow(fastify, request, bodyField(request, "threadId"), "run");

/** The workspace of the offer the body names by `offerId`. */
export const workspaceOfOffer =
  (fastify: FastifyInstance): WorkspaceOf =>
  (request) =>
    workspaceOfRow(fastify, request, bodyField(request, "offerId"), "file");

/** The workspace of the job the route names by `:jobId` (the job poll). */
export const workspaceOfJob =
  (fastify: FastifyInstance): WorkspaceOf =>
  (request) =>
    workspaceOfRow(fastify, request, paramField(request, "jobId"), "file");

/** The workspace of the chat a filing (route `:filingId`) belongs to: the filing answer. */
export const workspaceOfFiling =
  (fastify: FastifyInstance): WorkspaceOf =>
  (request) => {
    const filingId = (request.params as Record<string, unknown> | null | undefined)?.filingId;
    const runId = typeof filingId === "string" ? uuidOf(runIdOfFiling(filingId)) : null;
    return workspaceOfRow(fastify, request, runId, "run");
  };

/**
 * The request's draft marker: the body's, or on a GET (the job poll, which has no body) `?bench=1&content=draft`.
 * Only `content` and `bench` are taken from the client.
 */
function markerOf(request: FastifyRequest): { content?: unknown; bench?: unknown } {
  if (request.method === "GET") {
    const q = (request.query ?? {}) as Record<string, unknown>;
    return { content: q.content, bench: q.bench === "1" || q.bench === "true" };
  }
  const b = (request.body ?? {}) as Record<string, unknown>;
  return typeof b === "object" ? { content: b.content, bench: b.bench } : {};
}

/**
 * A file job's scope on whichever instance runs it (lib/file-jobs.ts FileServices.draftScope): moe-content re-reads
 * the admin's drafts and checks the admin again.
 */
export const jobDraftScope =
  (fastify: FastifyInstance) =>
  (stored: JobContent): Promise<ContentScope> =>
    scopeForJob(fastify, stored);

/**
 * The handler, run in the request's content scope. Only `content` and `bench` come from the client; the workspace the
 * drafts are checked against is the server's (`workspaceOf`), read only on the draft path.
 */
export function inContentScope<Req extends FastifyRequest, Rep extends FastifyReply, R>(
  fastify: FastifyInstance,
  workspaceOf: WorkspaceOf,
  handler: (request: Req, reply: Rep) => Promise<R>
): (request: Req, reply: Rep) => Promise<R> {
  return async (request, reply) => {
    const marker = markerOf(request);
    const draft = marker.content === "draft";
    const scope = await contentScopeFor(
      fastify,
      request,
      draft ? { content: "draft", bench: marker.bench === true } : null,
      draft ? { workspaceId: (await workspaceOf(request)) ?? null } : {}
    );
    return withContentScope(scope, () => handler(request, reply));
  };
}

/**
 * Looks S7: the handler, run with the request's workspace's own looks (its templates, `ws-…`) in the looks catalogue,
 * read as the caller under RLS (a member reads them; anyone else none). The Moe turn runs in it, so a new deck's card
 * made there takes the workspace's default look when that is one of its templates, and shows its templates in the Look
 * picker. Inside inContentScope (the HTML deck switch is read from the content scope); off with the HTML deck path.
 */
export function inWorkspaceLooksOf<Req extends FastifyRequest, Rep extends FastifyReply, R>(
  fastify: FastifyInstance,
  workspaceOf: WorkspaceOf,
  handler: (request: Req, reply: Rep) => Promise<R>
): (request: Req, reply: Rep) => Promise<R> {
  return async (request, reply) => {
    const user = request.authUser;
    if (!user || !simpleslidesOn()) return handler(request, reply);
    const ctx = { userId: user.id, orgId: user.activeOrgId ?? null };
    return inLooksOf(
      await workspaceOf(request),
      (id) => withRLS(fastify.db, ctx, (tx) => loadWorkspaceLooks(tx, id)),
      () => handler(request, reply),
      (err) => request.log.warn({ err }, "looks.workspace_looks_unread")
    );
  };
}
