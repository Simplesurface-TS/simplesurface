/**
 * Repository for `moe_run_spawn_artifacts` — the durable record of
 * `spawn_canvas_block` canvas writes (Phase 8 / Inc 8.7-web-2).
 *
 * Two callers:
 *   - the `spawn_canvas_block` tool persists each spawned block here
 *     (just before it emits the `canvas:block-spawned` SSE frame) so an
 *     after-reload spawn survives;
 *   - the canvas-artifacts drain endpoint lists a run's spawns to
 *     re-materialize them on reload.
 *
 * Both MUST pass an RLS-scoped `tx` (from `withRLS`) — the table's
 * workspace-member policy reads `app_current_user_id()`, so a raw pool
 * connection would see zero rows / fail the WITH CHECK on insert.
 */

import { asc, eq } from "drizzle-orm";
import type { Database } from "./index.js";
import { moeRunSpawnArtifacts, type MoeRunSpawnArtifactRow } from "./schema.js";

export interface InsertSpawnArtifactArgs {
  workspaceId: string;
  userId: string;
  moeRunId: string;
  blockId: string;
  blockType: string;
  title?: string | null;
  content: unknown;
  geometry: unknown;
  sourceMessageSequenceNum?: number | null;
}

/**
 * Persist one spawned canvas block. Idempotent on (workspace_id,
 * block_id): a server-side SSE re-emit of the same spawn (reconnect /
 * retry race) is a DO-NOTHING no-op, so the drain returns exactly one
 * row per server block id.
 *
 * `db` must be an RLS-scoped tx (see module header).
 */
export async function insertSpawnArtifact(
  db: Database,
  args: InsertSpawnArtifactArgs
): Promise<void> {
  await db
    .insert(moeRunSpawnArtifacts)
    .values({
      workspaceId: args.workspaceId,
      userId: args.userId,
      moeRunId: args.moeRunId,
      blockId: args.blockId,
      blockType: args.blockType,
      title: args.title ?? null,
      content: args.content,
      geometry: args.geometry,
      sourceMessageSequenceNum: args.sourceMessageSequenceNum ?? null,
    })
    .onConflictDoNothing({
      target: [moeRunSpawnArtifacts.workspaceId, moeRunSpawnArtifacts.blockId],
    });
}

/**
 * List a run's spawn artifacts, oldest-first (spawn order). `db` must
 * be RLS-scoped. Filtering on `moe_run_id = runId` also excludes the
 * NOT-NULL-column-but-direct-invocation case for free (a NULL would
 * never equal a concrete runId), so no extra guard is needed.
 */
export async function listSpawnArtifactsByRun(
  db: Database,
  moeRunId: string
): Promise<MoeRunSpawnArtifactRow[]> {
  return db
    .select()
    .from(moeRunSpawnArtifacts)
    .where(eq(moeRunSpawnArtifacts.moeRunId, moeRunId))
    .orderBy(asc(moeRunSpawnArtifacts.createdAt));
}
