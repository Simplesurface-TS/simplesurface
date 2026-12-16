/**
 * Which documents are simplesheets (migration 0142): the models Moe built. The document itself is an xlsx row like any
 * other (it opens in the in-app editor, downloads for Excel, keeps its versions and check-out); this marks it so Moe's
 * sheet tools may change it. Written on the privileged handle only (the runtime roles can read, not write).
 */
import type { FastifyInstance } from "fastify";
import { simplesheets } from "../db/schema.js";

/** Marks a document a simplesheet (once; marking it again changes nothing). */
export async function markSimplesheet(
  fastify: FastifyInstance,
  input: { documentId: string; workspaceId: string; userId: string | null }
): Promise<void> {
  const db = fastify.adminDb ?? fastify.db;
  await db
    .insert(simplesheets)
    .values({
      documentId: input.documentId,
      workspaceId: input.workspaceId,
      createdBy: input.userId,
    })
    .onConflictDoNothing();
}
