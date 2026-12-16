/**
 * Execute a Drizzle query block with RLS context.
 *
 * Wraps the callback in a transaction that sets two session-local
 * variables:
 *
 *   SET LOCAL app.current_user_id = '<userId>';
 *   SET LOCAL app.current_org_id  = '<orgId or empty>';
 *
 * `set_config(name, value, is_local=true)` is the function form of
 * SET LOCAL — it scopes the variable to the current transaction.
 * When the transaction commits or rolls back, the variable is
 * automatically cleared. This is safe with connection pooling
 * because no connection ever leaks a user/org id to a subsequent
 * request.
 *
 * Sprint 7 added the org scope. Policies installed by migration
 * 0011 admit workspace access via either:
 *   (a) legacy workspace_members row for the user, OR
 *   (b) the workspace's `org_id` matching `app_current_org_id()`.
 *
 * Callers that don't have an active org (e.g. admin endpoints that
 * cross orgs deliberately) can pass `orgId: null`; the policies
 * then fall through to the user-membership path only.
 *
 * Usage:
 *
 *   const rows = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
 *     return tx.select().from(canvasStates).where(...);
 *   });
 */
import { sql } from "drizzle-orm";
import type { Database } from "./index.js";

export interface RlsContext {
  userId: string;
  /** Our `orgs.id` (not the Clerk id). Null for pre-org code paths. */
  orgId: string | null;
}

/**
 * A bound short-transaction runner. Each call opens a fresh RLS-scoped
 * transaction (re-establishing the `app.current_user_id` /
 * `app.current_org_id` GUCs) and releases the pooled connection on
 * commit. The skill runtime is threaded one of these so it can bracket
 * the atomic finalize+debit pair in ONE short transaction WITHOUT
 * holding a connection across the agentic loop (Sprint 43 pool fix —
 * see `skills/_runtime/rls-scoped-knowledge.ts` header).
 */
export type RlsRunner = <T>(fn: (tx: Database) => Promise<T>) => Promise<T>;

/**
 * Bind a `withRLS` call to a fixed (db, ctx) so callers can open
 * repeated short transactions with the same RLS context.
 */
export function makeRlsRunner(db: Database, ctx: RlsContext): RlsRunner {
  return (fn) => withRLS(db, ctx, fn);
}

/**
 * Primary entry point. The context argument bundles user + org so
 * callers can't accidentally forget to set one; the org scope is
 * mandatory for any workspace-touching query post-Sprint-7.
 */
export async function withRLS<T>(
  db: Database,
  ctx: RlsContext,
  fn: (tx: Database) => Promise<T>
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.current_user_id', ${ctx.userId}, true)`);
    // Empty string is treated as NULL by the helper function
    // `app_current_org_id()` (see migration 0011); null in JS cannot
    // be passed to `set_config` because the `text` parameter is NOT
    // NULL at the function-signature level.
    await tx.execute(sql`SELECT set_config('app.current_org_id', ${ctx.orgId ?? ""}, true)`);
    return fn(tx as unknown as Database);
  });
}
