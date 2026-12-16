import { and, eq } from "drizzle-orm";
import {
  readBlockInputSchema,
  MOE_TOOL_DESCRIPTIONS,
  buildNodeContext,
  type ReadBlockInput,
  type CanvasBlock,
  type CanvasConnection,
} from "@simplesurface/shared";
import type { ToolExecutionContext } from "@simplesurface/registry";
import { canvasStates } from "../db/schema.js";
import { withRLS } from "../db/with-rls.js";
import type { Database } from "../db/index.js";
import { addSpanAttributes } from "../lib/telemetry-helpers.js";
import { placedSharedBlocks } from "../lib/collab/room.js";
import { capForClaude } from "../lib/context-budget.js";

/**
 * Moe's `read_block` tool. Lifted verbatim from Sprint-2
 * dispatchTool (case "read_block"). Reads the canvas state JSONB
 * via RLS-scoped Drizzle, finds the requested block by id, and
 * serialises it through `buildNodeContext` (the same helper the
 * frontend uses, so the LLM sees identical content).
 */
async function execute(
  input: ReadBlockInput,
  context: ToolExecutionContext
): Promise<{
  output: { block_id: string; block_type: string; content: string; tags?: string[] };
  resultForClaude: { block_id: string; block_type: string; content: string; tags?: string[] };
}> {
  const db = context.db as Database | undefined;
  if (!db) throw new Error("read_block_requires_db_in_context");
  if (!context.userId) throw new Error("read_block_requires_userId_in_context");
  if (!context.workspaceId) throw new Error("read_block_requires_workspaceId_in_context");
  const userId = context.userId;
  const workspaceId = context.workspaceId;
  const orgId = context.orgId ?? null;

  // Fetch the canvas state for this workspace and find the
  // requested block inside the blocks JSONB array.
  const { canvas, block } = await withRLS(db, { userId, orgId }, async (tx) => {
    const [row] = await tx
      .select({
        blocks: canvasStates.blocks,
        connections: canvasStates.connections,
        placements: canvasStates.sharedPlacements,
      })
      .from(canvasStates)
      // K4 — the asker's own canvas (one per person).
      .where(and(eq(canvasStates.workspaceId, workspaceId), eq(canvasStates.userId, userId)))
      .limit(1);
    const own = ((row?.blocks ?? []) as CanvasBlock[]).find((b) => b.id === input.block_id);
    if (own || !row?.placements?.length) return { canvas: row, block: own };
    // K8 — a colleague's shared block the asker put on their canvas: its author's content.
    const shared = await placedSharedBlocks(tx, {
      workspaceId,
      userId,
      placements: row.placements.filter((p) => p.id === input.block_id),
    });
    return { canvas: row, block: shared[0] };
  });

  const connections = (canvas?.connections ?? []) as CanvasConnection[];

  if (!block) {
    throw new Error(`block_not_found: ${input.block_id}`);
  }

  // Serialize into the structured context Moe understands,
  // reusing the same buildNodeContext the frontend uses.
  const nodeCtx = buildNodeContext(block, connections);

  const output = {
    block_id: block.id,
    block_type: block.type,
    content: nodeCtx.content,
    tags: block.tags,
  };

  addSpanAttributes({
    "moe.read_block.block_type": block.type,
    "moe.read_block.content_len": nodeCtx.content.length,
  });

  // Inc 8.6b — cap the content the MODEL sees so a large pasted block
  // can't blow the context window (an opaque provider 400). `output`
  // keeps the full content for any non-model consumer; `resultForClaude`
  // is the transcript-bound copy.
  const cappedContent = capForClaude(nodeCtx.content);
  const resultForClaude =
    cappedContent === nodeCtx.content ? output : { ...output, content: cappedContent };

  return { output, resultForClaude };
}

export default {
  name: "read_block",
  description: MOE_TOOL_DESCRIPTIONS.read_block,
  schema: readBlockInputSchema,
  execute,
  metadata: {
    requires_network: false,
    idempotent: true,
  },
};
