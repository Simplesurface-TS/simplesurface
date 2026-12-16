/**
 * Idempotent boot seed for the Moe control plane (migration 0054).
 *
 * Keeps the admin-managed model table in sync with its TypeScript source
 * of truth, WITHOUT clobbering admin edits:
 *
 *   moe_models  ← one DELTA row per MODEL_REGISTRY entry
 *      (lib/model-registry.ts). Inserts any model the registry has but
 *      the table doesn't (ON CONFLICT DO NOTHING on model_id), so a new
 *      model added to the TS const gets a default-enabled delta after the
 *      next boot — but an admin's enable/disable/default/sort edits on
 *      existing rows are never overwritten. Only the admin-authoritative
 *      fields live here; the catalog (pricing/caps) stays in the TS const
 *      and is joined in by the admin API.
 *
 * Writes go through adminDb (blitz_migrator / BYPASSRLS) because the
 * table is admin-write-only (migration 0054 grants the runtime role
 * SELECT but no write policy). Mirrors the ensureOfficialExperts boot
 * hook, but on the elevated handle since these are platform tables.
 *
 * Wrapped at the call site in try/catch: a seed failure degrades to "the
 * admin Models page is empty / the runtime falls back to the TS
 * constants", never blocks boot.
 */
import type { Database } from "../db/index.js";
import { moeModels, type NewMoeModelRow } from "../db/schema.js";
import { MODEL_REGISTRY } from "./model-registry.js";
import { DEFAULT_CHAT_MODEL_ID } from "./model-capabilities.js";

interface SeedLogger {
  info: (meta: Record<string, unknown>, msg: string) => void;
  warn: (meta: Record<string, unknown>, msg: string) => void;
}

export interface EnsureMoeControlPlaneResult {
  modelsSeeded: number;
}

/**
 * Seed/refresh the Moe control-plane table. Pass the ELEVATED handle
 * (adminDb), not the runtime db — the table rejects runtime writes.
 */
export async function ensureMoeControlPlane(
  db: Database,
  logger?: SeedLogger
): Promise<EnsureMoeControlPlaneResult> {
  const registry = Object.values(MODEL_REGISTRY);

  // One admin-delta row per catalog model. Catalog data (pricing/caps)
  // is NOT copied — it stays in MODEL_REGISTRY and is joined at read time.
  const rows: NewMoeModelRow[] = registry.map((m, i) => ({
    modelId: m.id,
    enabled: true,
    // Seed the global default flag from the platform chat default.
    isDefault: m.id === DEFAULT_CHAT_MODEL_ID,
    // PR-5 — expose the Anthropic models to end users by default so the chat
    // model selector ships non-empty on a fresh install. Everything else
    // (OpenAI failover, non-chat providers) stays admin-invisible until an
    // admin opts it in. Existing rows are never overwritten (ON CONFLICT DO
    // NOTHING); migration 0075 backfills user_visible for already-seeded rows.
    userVisible: m.provider === "anthropic" || m.id === DEFAULT_CHAT_MODEL_ID,
    sortOrder: i,
  }));

  // Insert any models the registry has but the table doesn't. Existing
  // rows (and any admin edits to them) are left untouched.
  let modelsSeeded = 0;
  if (rows.length > 0) {
    const inserted = await db
      .insert(moeModels)
      .values(rows)
      .onConflictDoNothing({ target: moeModels.modelId })
      .returning({ id: moeModels.id });
    modelsSeeded = inserted.length;
  }

  logger?.info(
    { modelsSeeded },
    `ensureMoeControlPlane: ${modelsSeeded} models seeded (0 = idempotent)`
  );

  return { modelsSeeded };
}
