/**
 * What happened to Moe's edit of a DOCX (edit_file), kept on the chat.
 *
 *   POST /moe/edit/outcome   { runId, toolUseId, outcome }  → 200 { stored: true } | { stored: false, duplicate: true }
 *                                                             | 400 invalid_request | 404 not_found
 *
 * Moe's edit is applied in the analyst's browser, by the editor's bridge, when the tool call's frame arrives. The page
 * then reports what the editor did (`outcome`: applied, refused or failed, a count, the reasons: packages/shared
 * validation/moe-lead.ts moeEditOutcomeSchema). Without it nothing in the chat says whether the file changed: Moe's
 * next turn would believe the edit happened, and the line under the answer would be gone after a reload.
 *
 * Storage: when the turn sends the edit (orchestrator.ts), `appendEditSent` saves one assistant message with no text
 * (like a filing) whose one tool call is `edit_file`, with the frame's own tool_use_id, and `output.outcome` empty.
 * This route fills that in. No new table or column: the message's `tool_calls` is the place, as for `moe_file`.
 * - Only that call can be filled in, so an outcome is accepted only for an edit_file call of the caller's own run.
 * - The first outcome is kept: a second POST for the same tool call changes nothing (a retry, a replayed frame).
 * The line under the answer after a reload (apps/web lib/editor-moe-apply.ts) and the history Moe reads on its next
 * turn (harness-turn.ts historyFromMessages, turn-facts.ts) both read the stored outcome.
 */
import type { FastifyInstance } from "fastify";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { moeEditOutcomeSchema, type MoeEditOutcome } from "@simplesurface/shared";
import type { Database } from "../../db/index.js";
import { documents, moeRuns } from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";
import { requireWorkspaceAccess } from "../../lib/authz.js";
import { sanitizeForJsonb } from "../../lib/sanitize-jsonb.js";
import { EDIT_CALL, type EditCopy, type EditFileSent } from "../../moe-next/edit-file.js";
import { appendTurnMessage, type RunPersistContext } from "./persistence.js";
import { duplicateDocumentTitle, duplicateStoredDocument } from "../documents/index.js";

const bodySchema = z.object({
  runId: z.string().uuid(),
  toolUseId: z.string().trim().min(1).max(200),
  outcome: moeEditOutcomeSchema,
});

/**
 * Saves the edit as sent, before its frame goes to the page: one message with no text, one `edit_file` tool call
 * (the frame's tool_use_id; the file's id and name; no outcome yet). With the turn's `roundId`, nothing is saved once
 * another turn owns the chat (the analyst stopped this one and sent again): false, and the turn sends no frame, so the
 * file is never changed and nothing sits under the next question.
 */
export async function appendEditSent(
  db: Database,
  ctx: RunPersistContext,
  input: {
    runId: string;
    toolUseId: string;
    sent: EditFileSent;
    roundId?: string;
    /** The copy was made for this edit: it goes when the editor then changes nothing (storeEditOutcome). */
    copyCreated?: boolean;
  }
): Promise<boolean> {
  const row = await appendTurnMessage(db, ctx, {
    ...(input.roundId ? { owner: { roundId: input.roundId, lost: "drop" as const } } : {}),
    runId: input.runId,
    role: "assistant",
    segments: [],
    toolCalls: [
      {
        tool_use_id: input.toolUseId,
        name: EDIT_CALL,
        status: "completed",
        input: {
          documentId: input.sent.documentId,
          name: input.sent.name,
          changes: input.sent.ops.length,
          ...(input.sent.copy
            ? {
                copy: input.sent.copy.name,
                copyId: input.sent.copy.documentId,
                ...(input.copyCreated ? { copyCreated: true } : {}),
              }
            : {}),
        },
        output: { outcome: null },
      },
    ],
  });
  return row !== null;
}
/** The sidebar title of the one copy kept before Moe's edit of a file. */
export const PRE_EDIT_SUFFIX = " (before Moe's edit)";

/**
 * The copy kept before Moe edits a DOCX (moe-next/edit-file.ts keepCopy): the file as last saved, as one sibling
 * "<name> (before Moe's edit).docx", made as the duplicate route makes a copy. A later turn reuses that sibling; it
 * does not insert another. `created` is false when the sibling was already there. Null when the file is gone or has
 * no stored content. The turn has already checked the user may edit the workspace.
 */
export async function keepCopyBeforeEdit(
  db: Database,
  rls: { userId: string; orgId: string | null },
  input: { workspaceId: string; documentId: string }
): Promise<(EditCopy & { created: boolean }) | null> {
  return withRLS(db, rls, async (tx) => {
    const [source] = await tx
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.id, input.documentId),
          eq(documents.workspaceId, input.workspaceId),
          isNull(documents.deletedAt)
        )
      )
      .limit(1)
      .for("update");
    if (!source?.storagePath) return null;
    const title = duplicateDocumentTitle(source.title, PRE_EDIT_SUFFIX);
    const [existing] = await tx
      .select({ id: documents.id, title: documents.title })
      .from(documents)
      .where(
        and(
          eq(documents.workspaceId, input.workspaceId),
          eq(documents.title, title),
          eq(documents.format, source.format),
          ne(documents.id, source.id),
          isNull(documents.deletedAt)
        )
      )
      .limit(1);
    if (existing) return { documentId: existing.id, name: existing.title, created: false };
    const copy = await duplicateStoredDocument(tx, source, rls.userId, title);
    return { documentId: copy.id, name: copy.title, created: true };
  });
}

/**
 * Removes a copy that was just created for an edit the turn did not send (the turn was stopped after the copy and
 * before the edit landed). An existing sibling is not passed here. The row goes to the bin, as a deleted document does.
 */
export async function dropUnsentCopy(
  db: Database,
  rls: { userId: string; orgId: string | null },
  input: { workspaceId: string; documentId: string }
): Promise<void> {
  await withRLS(db, rls, (tx) =>
    tx
      .update(documents)
      .set({ deletedAt: new Date(), updatedAt: new Date(), updatedBy: rls.userId })
      .where(
        and(
          eq(documents.id, input.documentId),
          eq(documents.workspaceId, input.workspaceId),
          isNull(documents.deletedAt)
        )
      )
  );
}

export type StoreOutcome = "stored" | "duplicate" | "not_found";

/**
 * Fills in the outcome of one edit_file call of the caller's own run. One conditional UPDATE, so two POSTs (a retry,
 * two tabs) cannot both write: the first wins, the other finds the call already has its outcome.
 */
export async function storeEditOutcome(
  db: Database,
  ctx: RunPersistContext,
  input: { runId: string; toolUseId: string; outcome: MoeEditOutcome }
): Promise<StoreOutcome> {
  const patch = JSON.stringify(sanitizeForJsonb({ outcome: input.outcome }));
  return withRLS(db, ctx, async (tx) => {
    // The caller's own run only: a run of someone else (even one in a shared workspace) is "not found".
    const [own] = await tx
      .select({ id: moeRuns.id })
      .from(moeRuns)
      .where(and(eq(moeRuns.id, input.runId), eq(moeRuns.userId, ctx.userId)))
      .limit(1);
    if (!own) return "not_found";
    const updated = (await tx.execute(
      sql`UPDATE moe_messages
          SET tool_calls = jsonb_set(tool_calls, '{0,output}', ${patch}::jsonb)
          WHERE run_id = ${input.runId}
            AND tool_calls->0->>'name' = ${EDIT_CALL}
            AND tool_calls->0->>'tool_use_id' = ${input.toolUseId}
            AND coalesce(tool_calls->0->'output'->'outcome', 'null'::jsonb) = 'null'::jsonb
          RETURNING id`
    )) as unknown as unknown[];
    if (updated.length) {
      // The editor changed nothing (refused, or failed): a copy made for this edit keeps nothing worth keeping, so it
      // goes (walk 11 Nov: a failed title edit left "(before Moe's edit)" in the sidebar). A copy kept before stays.
      if (input.outcome.status !== "applied")
        await dropCopyMadeFor(tx, { ...input, userId: ctx.userId });
      return "stored";
    }
    const exists = (await tx.execute(
      sql`SELECT 1 AS one FROM moe_messages
          WHERE run_id = ${input.runId}
            AND tool_calls->0->>'name' = ${EDIT_CALL}
            AND tool_calls->0->>'tool_use_id' = ${input.toolUseId}
          LIMIT 1`
    )) as unknown as unknown[];
    return exists.length ? "duplicate" : "not_found";
  });
}

/** The copy made for one edit_file call, soft-deleted (the Bin keeps it), when the call row says it was made for it. */
async function dropCopyMadeFor(
  tx: Database,
  input: { runId: string; toolUseId: string; userId: string }
): Promise<void> {
  const rows = (await tx.execute(
    sql`SELECT m.tool_calls->0->'input'->>'copyId' AS copy_id, r.workspace_id
          FROM moe_messages m JOIN moe_runs r ON r.id = m.run_id
         WHERE m.run_id = ${input.runId}
           AND m.tool_calls->0->>'name' = ${EDIT_CALL}
           AND m.tool_calls->0->>'tool_use_id' = ${input.toolUseId}
           AND m.tool_calls->0->'input'->>'copyCreated' = 'true'
         LIMIT 1`
  )) as unknown as Array<{ copy_id: string | null; workspace_id: string }>;
  const row = rows[0];
  if (!row?.copy_id) return;
  await tx
    .update(documents)
    .set({ deletedAt: new Date(), updatedAt: new Date(), updatedBy: input.userId })
    .where(
      and(
        eq(documents.id, row.copy_id),
        eq(documents.workspaceId, row.workspace_id),
        isNull(documents.deletedAt)
      )
    );
}

export async function registerEditOutcomeRoute(fastify: FastifyInstance): Promise<void> {
  fastify.post<{ Body: unknown }>(
    "/moe/edit/outcome",
    {
      onRequest: [fastify.authenticate],
      config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const parsed = bodySchema.safeParse(request.body ?? {});
      if (!parsed.success) return reply.status(400).send({ error: "invalid_request" });
      const ctx: RunPersistContext = {
        userId: request.authUser!.id,
        orgId: request.authUser!.activeOrgId ?? null,
      };
      const { runId, toolUseId, outcome } = parsed.data;
      // The run's workspace: the caller must still be a member who can edit there (as the other Moe routes check).
      const [run] = await withRLS(fastify.db, ctx, (tx) =>
        tx
          .select({ workspaceId: moeRuns.workspaceId })
          .from(moeRuns)
          .where(and(eq(moeRuns.id, runId), eq(moeRuns.userId, ctx.userId)))
          .limit(1)
      );
      if (!run) return reply.status(404).send({ error: "not_found" });
      const access = await withRLS(fastify.db, ctx, (tx) =>
        requireWorkspaceAccess(tx, reply, run.workspaceId, ctx.userId, { minRole: "editor" })
      );
      if (!access) return;
      const result = await storeEditOutcome(fastify.db, ctx, { runId, toolUseId, outcome });
      if (result === "not_found") return reply.status(404).send({ error: "not_found" });
      return reply.send(
        result === "stored" ? { stored: true } : { stored: false, duplicate: true }
      );
    }
  );
}
