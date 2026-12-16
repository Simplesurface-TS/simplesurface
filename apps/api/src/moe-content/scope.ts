/**
 * The content scope of a Moe entry-point request (design §3, "How the draft flag flows").
 *
 * | Request                                                          | Scope                           | Cost              |
 * |------------------------------------------------------------------|---------------------------------|-------------------|
 * | No `content` field (every real user)                             | the current snapshot, no drafts | no I/O            |
 * | `content: "draft"` + `bench: true` + platform admin + a resolved | that admin's drafts on top      | admin check,      |
 * |   bench workspace that is not an eval's live arm                 |                                 | workspace, drafts |
 * | `content: "draft"` otherwise                                     | published content, logged       | at most the above |
 *
 * The snapshot is pinned when the scope is made. If a reload is in flight then (a publish message just landed), the
 * scope waits for it, at most 1 s; past that it serves the last version it has (review of PR #915: serving the repo
 * defaults instead dropped every published prompt, model pick and setting for that turn, which is worse than one
 * version behind). With nothing in flight, a request without `content` resolves before any await.
 *
 * The handler then runs inside `withContentScope(scope, …)`. File jobs restore theirs with `scopeForJob`. This is the
 * only moe-content module that reaches for `fastify.adminDb` (eslint allowlist).
 */

import { eq } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Database } from "../db/index.js";
import { moeContentDrafts, workspaces } from "../db/schema.js";
import { BENCH_WORKSPACE_PREFIX } from "../evals/bench/flag.js";
import { isPlatformAdmin } from "../lib/admin/require-platform-admin.js";
import { evalTurnGate, type EvalTurnGate } from "./evals.js";
import {
  contentStoreOn,
  currentSnapshot,
  liveScope,
  pendingPin,
  type ContentScope,
} from "./store.js";

export {
  withContentScope,
  currentScope,
  liveScope,
  type ContentScope,
  type Snapshot,
} from "./store.js";

/** The part of an entry-point body the scope reads. */
export type ContentRequestBody =
  | { content?: "draft" | null; bench?: boolean | null }
  | null
  | undefined;

export type ScopeOptions = {
  /**
   * The workspace the request writes to, resolved by the server from its run or route (never trusted from the body).
   * Drafts apply only in a bench workspace that is not an eval's live arm; with no workspace, drafts are refused.
   */
  workspaceId?: string | null;
};

/** An eval's live arm runs in "bench eval <id8> live <i>": it must never see drafts, whatever its client sends. */
export const LIVE_ARM_WORKSPACE = /^bench eval \S+ live /;

async function workspaceName(db: Database, workspaceId: string): Promise<string | null> {
  const [row] = await db
    .select({ name: workspaces.name })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  return row?.name ?? null;
}

/** One admin's drafts, key → value (null = reset to the default). One indexed read. */
export async function loadDrafts(db: Database, userId: string): Promise<Map<string, unknown>> {
  const rows = await db
    .select({ key: moeContentDrafts.key, value: moeContentDrafts.value })
    .from(moeContentDrafts)
    .where(eq(moeContentDrafts.userId, userId));
  return new Map(rows.map((r) => [r.key, r.value ?? null]));
}

/** A scope with `userId`'s drafts over the current snapshot. */
export async function draftScope(db: Database, userId: string): Promise<ContentScope> {
  const snap = currentSnapshot();
  return {
    snap,
    drafts: await loadDrafts(db, userId),
    draftOf: userId,
    fallbacks: [],
    read: new Set(),
  };
}

/**
 * Resolve the scope of a Moe entry-point request. Without `content: "draft"`, and with no reload in flight, this
 * returns before any await: no DB read, no Redis command. Drafts are read only for a bench request from a platform
 * admin in a resolved bench workspace.
 */
export function contentScopeFor(
  fastify: FastifyInstance,
  request: FastifyRequest,
  body: ContentRequestBody,
  opts: ScopeOptions = {}
): Promise<ContentScope> {
  const wait = pendingPin();
  if (!wait) {
    if (body?.content !== "draft") return Promise.resolve(liveScope());
    return draftScopeIfAllowed(fastify, request, body, opts);
  }
  return wait.then((landed) => {
    // Not landed in time: the last version this instance has (the reload still lands for later requests).
    if (!landed) request.log.warn({}, "moe_content.pin_timeout_last_good");
    if (body?.content !== "draft") return liveScope();
    return draftScopeIfAllowed(fastify, request, body, opts);
  });
}

async function draftScopeIfAllowed(
  fastify: FastifyInstance,
  request: FastifyRequest,
  body: NonNullable<ContentRequestBody>,
  opts: ScopeOptions
): Promise<ContentScope> {
  const userId = request.authUser?.id;
  const workspaceId = opts.workspaceId ?? null;
  let why: string | null = null;
  if (!contentStoreOn()) why = "store_off";
  else if (body.bench !== true) why = "not_bench";
  else if (!userId) why = "no_user";
  else if (!workspaceId) why = "no_workspace";
  else if (!(await isPlatformAdmin(fastify, userId))) why = "not_admin";
  else {
    const name = await workspaceName(fastify.adminDb, workspaceId);
    if (!name?.startsWith(BENCH_WORKSPACE_PREFIX)) why = "not_bench_workspace";
    else if (LIVE_ARM_WORKSPACE.test(name)) why = "live_arm";
  }
  if (why || !userId) {
    request.log.warn({ why }, "moe_content.draft_ignored");
    return liveScope();
  }
  return draftScope(fastify.adminDb, userId);
}

/** What a file job stores at Start (`file_jobs.detail.content`) so a run on any instance restores its scope. */
export type JobContent = { version: number; draftOf: string | null };

/** Built only from a resolved scope: a client body never reaches `file_jobs.detail.content`. */
export function jobContentOf(scope: ContentScope): JobContent {
  return { version: scope.snap.version, draftOf: scope.draftOf };
}

/**
 * The scope a file job runs in: that admin's drafts for a draft job (re-read, so a retry on another instance sees
 * them), the current snapshot otherwise. A job with no stored content (the stale sweep, older jobs) runs live. The
 * admin is checked again: a job whose owner lost admin since Start runs live.
 */
export async function scopeForJob(
  fastify: FastifyInstance,
  stored: JobContent | null | undefined
): Promise<ContentScope> {
  if (!stored?.draftOf || !contentStoreOn()) return liveScope();
  if (!(await isPlatformAdmin(fastify, stored.draftOf))) return liveScope();
  return draftScope(fastify.adminDb, stored.draftOf);
}

/**
 * Before a bench turn runs in an eval arm's workspace: refuse it once the eval is no longer running or has reached its
 * cap (evals.ts evalTurnGate). B's entry points call this for a request with `bench: true`; one read otherwise.
 */
export function evalTurnGateFor(
  fastify: FastifyInstance,
  workspaceId: string
): Promise<EvalTurnGate> {
  return evalTurnGate(fastify.adminDb, workspaceId);
}
