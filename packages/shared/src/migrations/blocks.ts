/**
 * Block-data schema migrations.
 *
 * We need a migration pipeline because canvas blocks are stored
 * as JSONB payloads whose shape changes over time. Drizzle
 * handles relational schema changes; this file handles data
 * payload changes inside the `blocks.data` column.
 *
 * Rules:
 *
 * - Every shape change bumps CURRENT_BLOCK_SCHEMA_VERSION by 1.
 * - Every bump adds a step here whose job is the vN → vN+1
 *   transformation. Steps MUST be pure functions — no I/O, no
 *   side effects. They receive a shallow-cloned block so they
 *   can mutate freely.
 * - Never delete or edit a migration step once it ships. If you
 *   need to fix a bad migration, add a new step that corrects it.
 * - Migrations apply on read: repositories call `migrateBlock`
 *   before returning any block to the API layer. A slow
 *   background job can (later) re-persist migrated blocks at
 *   their new version to amortize migration cost.
 *
 * Example (future):
 *
 *     // v2: split note "content" into "contentMarkdown" + "contentHtml"
 *     registerBlockMigration(2, (block) => {
 *       if (block.type === "note") {
 *         block.data = { ...block.data, contentMarkdown: block.data.content };
 *       }
 *       return block;
 *     });
 */

import { CURRENT_BLOCK_SCHEMA_VERSION, type CanvasBlock } from "../types/canvas.js";
import {
  migrateMarketSizingResultToTable,
  migrateResearchResultToTable,
  migrateSwotResultToTable,
  isLegacyMarketSizingResultTableData,
  isLegacyResearchResultTableData,
  isLegacySwotResultTableData,
} from "./result-table-to-table.js";

/**
 * A migration step transforms a block at version N into a block
 * at version N+1. Must be pure (no I/O, no clock reads).
 */
export type BlockMigrationStep = (block: CanvasBlock) => CanvasBlock;

// Indexed by the target version (i.e. BLOCK_MIGRATIONS[2] takes v1 → v2).
const BLOCK_MIGRATIONS: Record<number, BlockMigrationStep> = {};

/**
 * v2 — Sprint 26.2: collapse the three bespoke skill-result block types
 * into the unified `type: "table"` shape with `aiProvenance` metadata.
 *
 * `researchResultTable` → flat table with rank/player/brief/source cols.
 * `marketSizingResultTable` → flat table with TAM/SAM/SOM rows.
 * `swotResultTable` → grid table with 2x2 quadrant grouping.
 *
 * Pre-26.2 each skill shipped a bespoke result-table block-data shape
 * (and a sibling node component). The architectural directive at the
 * 2026-05-05 review: AI canvas output composes the user-primitive
 * TableBlockData + AIProvenanceShell. This step converts persisted v1
 * rows in-place on read so the old shape never surfaces in the
 * post-26.2 codebase.
 *
 * Block.type is also rewritten alongside data.type so the canvas-area
 * `nodeTypes` map (which keys on block.type) routes the block to the
 * unified TableBlockNode rather than the deleted legacy node files.
 */
BLOCK_MIGRATIONS[2] = (block) => {
  const data = block.data as { type: string };

  if (isLegacyResearchResultTableData(data)) {
    return {
      ...block,
      type: "table",
      data: migrateResearchResultToTable(data),
    };
  }
  if (isLegacyMarketSizingResultTableData(data)) {
    return {
      ...block,
      type: "table",
      data: migrateMarketSizingResultToTable(data),
    };
  }
  if (isLegacySwotResultTableData(data)) {
    return {
      ...block,
      type: "table",
      data: migrateSwotResultToTable(data),
    };
  }

  // Non-result blocks pass through unchanged.
  return block;
};

/**
 * v3 — Sprint 27.2: add optional `summary?: BlockSummary` field to
 * oversize-prone block-data variants (text, table, note).
 *
 * This migration is a structural no-op forward: existing v2 blocks
 * stay shape-compatible (the `summary` field is optional, so absence
 * is valid v3). The schemaVersion bump signals "this block is now
 * eligible to carry a summary"; the lazy backfill (Sprint 27.2.4 +
 * the canvas update-path hook in Sprint 27.2.3) populates it on
 * first read of an oversized block.
 *
 * No content to compute at migration time — backfill is lazy per
 * design doc §5.
 */
BLOCK_MIGRATIONS[3] = (block) => {
  // Structural no-op. The optional `summary?: BlockSummary` field is
  // added to the type; existing blocks stay shape-compatible with
  // `summary === undefined`. Lazy backfill populates it on first read
  // of an oversized block (Sprint 27.2 design doc §5).
  return block;
};

/**
 * Register a migration step. Call this at module-load time so
 * the registry is complete before any migration runs.
 */
export function registerBlockMigration(toVersion: number, step: BlockMigrationStep): void {
  if (toVersion < 2) {
    throw new Error(
      `registerBlockMigration target must be >= 2 (got ${toVersion}); v1 is the baseline.`
    );
  }
  if (BLOCK_MIGRATIONS[toVersion]) {
    throw new Error(`A migration to block schema version ${toVersion} is already registered.`);
  }
  BLOCK_MIGRATIONS[toVersion] = step;
}

/**
 * Apply every pending migration step in order, returning a block
 * at CURRENT_BLOCK_SCHEMA_VERSION. Idempotent — calling twice
 * on the same block returns identical output.
 */
export function migrateBlock(block: CanvasBlock): CanvasBlock {
  const startVersion = block.schemaVersion ?? 1;

  if (startVersion > CURRENT_BLOCK_SCHEMA_VERSION) {
    // Block was saved by a newer app version than we're running.
    // This happens during rollbacks — we can't safely downgrade,
    // so we throw so the caller can surface the situation.
    throw new Error(
      `Block ${block.id} has schemaVersion=${startVersion}, newer than CURRENT=${CURRENT_BLOCK_SCHEMA_VERSION}. Client needs to update.`
    );
  }

  let current = { ...block };
  for (let v = startVersion + 1; v <= CURRENT_BLOCK_SCHEMA_VERSION; v++) {
    const step = BLOCK_MIGRATIONS[v];
    if (!step) {
      throw new Error(
        `No migration step registered for block schema version ${v}. Check packages/shared/src/migrations/blocks.ts`
      );
    }
    current = step(current);
    current.schemaVersion = v;
  }

  return current;
}

/**
 * Apply migrations to every block in an array. Convenience for
 * repository layers that load many blocks at once.
 */
export function migrateBlocks(blocks: CanvasBlock[]): CanvasBlock[] {
  return blocks.map(migrateBlock);
}
