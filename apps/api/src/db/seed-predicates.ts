/**
 * Seed the global `predicates` table from the TS-side registry.
 *
 * Per CTPO Q8 (Phase 1 plan A-P1.4): the TS-side
 * `packages/knowledge/src/predicates` aggregator is the source of
 * truth. Migration 0024 creates the empty `predicates` table; this
 * seed populates it at app boot via INSERT … ON CONFLICT (id) DO
 * UPDATE. Adding a predicate = TS-only change + redeploy.
 *
 * Idempotency: safe to run on every boot. UPSERT semantics mean
 * existing rows pick up updated descriptions / claim_schema / version
 * automatically. The seed will UPDATE in place when the TS definition
 * has bumped version / description / etc.; it does NOT delete rows
 * that disappear from the TS registry (deletion would be a breaking
 * change requiring a separate migration).
 *
 * Wiring: invoked from apps/api/src/server.ts AFTER dbPlugin registers
 * (so `fastify.adminDb` is available) and BEFORE route registration
 * (so requests never see an empty predicates table).
 */

import { pathToFileURL } from "node:url";

import { sql } from "drizzle-orm";
// Importing from the root entry (not the `./predicates` subpath) for
// Vite/Vitest resolver compat — same edge case as src/db/schema.ts.
import { predicateRegistry, toTextArray } from "@simplesurface/knowledge";

const ALL_PREDICATES = Array.from(predicateRegistry.values());
// zod-to-json-schema is already a workspace dep (apps/api package.json)
// — used by routes/moe/tool-spec.ts. Reusing here for the predicate
// claim_schema serialization on each seed pass.
import { zodToJsonSchema } from "zod-to-json-schema";

import type { Database } from "./index.js";

interface SeedLogger {
  info: (msg: string, meta?: Record<string, unknown>) => void;
  warn: (msg: string, meta?: Record<string, unknown>) => void;
  error: (msg: string, meta?: Record<string, unknown>) => void;
}

const consoleLogger: SeedLogger = {
  info: (msg, meta) => console.log(msg, meta ?? ""),
  warn: (msg, meta) => console.warn(msg, meta ?? ""),
  error: (msg, meta) => console.error(msg, meta ?? ""),
};

/**
 * Idempotent. Returns count of (inserted, updated, unchanged).
 * Uses raw SQL for the UPSERT to keep the JSON-schema serialization
 * tight and avoid Drizzle insert-builder quirks around JSONB
 * `ON CONFLICT DO UPDATE`.
 */
export async function seedPredicates(
  db: Database,
  logger: SeedLogger = consoleLogger
): Promise<{ count: number }> {
  let count = 0;
  for (const p of ALL_PREDICATES) {
    const claimSchemaJson = zodToJsonSchema(p.claimSchema, {
      $refStrategy: "none",
      target: "openApi3",
    });
    // postgres-js + Drizzle sql template doesn't auto-serialize JS arrays
    // as PG array literals; the historical inline pattern here was
    // promoted to `toTextArray` (packages/knowledge/src/sql/pg-array.ts)
    // during D3 cycle 1 audit. The helper centralizes the literal-text
    // → text[] cast so the next call site cannot re-create the bug.
    await db.execute(sql`
      INSERT INTO predicates (
        id, version, description, applies_to, claim_schema,
        unit_kind, period_kind, confidence_floor, superseding_policy
      ) VALUES (
        ${p.id},
        ${p.version},
        ${p.description},
        ${toTextArray(p.appliesTo)},
        ${JSON.stringify(claimSchemaJson)}::jsonb,
        ${p.unitKind},
        ${p.periodKind},
        ${p.confidenceFloor},
        ${p.supersedingPolicy}
      )
      ON CONFLICT (id) DO UPDATE SET
        version = EXCLUDED.version,
        description = EXCLUDED.description,
        applies_to = EXCLUDED.applies_to,
        claim_schema = EXCLUDED.claim_schema,
        unit_kind = EXCLUDED.unit_kind,
        period_kind = EXCLUDED.period_kind,
        confidence_floor = EXCLUDED.confidence_floor,
        superseding_policy = EXCLUDED.superseding_policy
    `);
    count += 1;
  }
  logger.info(`[seed-predicates] populated ${count} predicates from TS registry`);
  return { count };
}

// Standalone runner: `pnpm --filter @simplesurface/api db:seed-predicates`.
// The boot path in server.ts calls `seedPredicates(adminDb)` directly;
// this main is for manual one-shot invocation in dev.
async function main() {
  // Lazy import to avoid pulling adminDb / postgres-js connection in
  // the boot-path import chain when we just want types.
  const { adminDb } = await import("./index.js");
  const { count } = await seedPredicates(adminDb);
  console.log(`[seed-predicates] OK (${count})`);
  process.exit(0);
}

// Run main() only when invoked directly (not when imported by server.ts).
// 2026-06-04 — was `import.meta.url === \`file://${argv1}\``, which is
// WRONG on Windows: import.meta.url is `file:///C:/…` (drive-letter, three
// slashes) but the hand-built string was `file://C:/…` (two slashes), so the
// guard never matched and `db:seed-predicates` silently no-op'd on Windows.
// `pathToFileURL` produces the canonical, platform-correct file URL.
const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  main().catch((err) => {
    console.error("[seed-predicates] fatal:", err);
    process.exit(1);
  });
}
