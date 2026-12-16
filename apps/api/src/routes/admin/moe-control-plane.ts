/**
 * Admin "Moe control plane" — manage the conversational Moe engine.
 *
 *   GET  /admin/moe/models          — DB model registry (admin view, "Models allowed")
 *   PATCH /admin/moe/models/:id     — enable/disable, show to Studio agents, reorder, notes
 *
 * The model registry, editable without a code deploy. (The admin-set greeting and its GET/PUT /admin/moe/config
 * are gone since release #73: the chat's opening line is written by code.)
 *
 * Model governance (A4, 28 Oct 2026, supersedes the 2026-08-13 ruling) — the Bench is the only owner of Moe's
 * models (content keys `model:<step>.<tier>`, versioned and published). There is no admin default here any more
 * (`moe_models.is_default` is neither read nor set). Don't reintroduce a model-selecting field anywhere else.
 *
 * All writes go through `fastify.adminDb` (BYPASSRLS) — moe_models is
 * admin-write-only (migration 0054). Every route is
 * gated by `requirePlatformAdmin` and emits an audit row.
 */

import { z } from "zod";
import { asc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { requirePlatformAdmin } from "../../lib/admin/require-platform-admin.js";
import { moeModels } from "../../db/schema.js";
import { MODEL_REGISTRY } from "../../lib/model-registry.js";
import { isChatProvider, modelExposureBlockReason } from "../../providers/provider-for-model.js";
import { providerKeyConfigured } from "../../providers/byok-resolver.js";

/** A raw `moe_models` delta row, as returned by `.select()` / `.returning()`. */
type MoeModelDeltaRow = typeof moeModels.$inferSelect;

/**
 * The one wire shape for a model row: the admin DB delta JOINED with its
 * catalog entry from MODEL_REGISTRY (provider / displayName / pricing /
 * capabilities) plus the runtime-wiring signals the UI needs.
 *
 * Used by BOTH `GET /admin/moe/models` (over the list) and
 * `PATCH /admin/moe/models/:id` (over the updated row) so the two endpoints
 * can never disagree. Before this was shared, PATCH returned the bare
 * `.returning()` row — no provider, no displayName, no prices, no chatWired —
 * and the admin client's `r.id === updated.id ? updated : r` splice replaced
 * the enriched list row with the bare one, blanking the provider chip and
 * showing the raw id as the name on every toggle. Exported for unit tests.
 */
export function enrichModelRow(d: MoeModelDeltaRow) {
  const cat = MODEL_REGISTRY[d.modelId];
  // Whether the model can actually be exposed: its provider has a chat
  // client (`chatWired`) AND that provider's platform key is set
  // (`keyConfigured`). The UI uses these to disable the enable/visible
  // toggles + show a "key missing" / "no client" pill, so an admin only
  // ever sees a flip-able switch for a model that will really run.
  const chatWired = cat ? isChatProvider(cat.provider) : false;
  const keyConfigured =
    cat && isChatProvider(cat.provider) ? providerKeyConfigured(cat.provider) : false;
  return {
    // Admin-authoritative (DB) fields.
    id: d.id,
    modelId: d.modelId,
    enabled: d.enabled,
    userVisible: d.userVisible,
    sortOrder: d.sortOrder,
    notes: d.notes,
    // Runtime-wiring signals (TS + env), joined in.
    chatWired,
    keyConfigured,
    // Catalog (TS) fields, joined in. `orphaned` flags a delta whose model
    // was removed from MODEL_REGISTRY (admin should clean up).
    orphaned: !cat,
    provider: cat?.provider ?? "unknown",
    providerModelId: cat?.providerModelId ?? d.modelId,
    displayName: cat?.displayName ?? d.modelId,
    kind: cat?.kind ?? "text",
    contextWindow: cat?.contextWindow ?? 0,
    pricePer1mInputUsd: cat ? String(cat.pricePer1MInputUsd) : "0",
    pricePer1mOutputUsd: cat ? String(cat.pricePer1MOutputUsd) : "0",
    supportsToolCalling: cat?.supportsToolCalling ?? false,
    supportsVision: cat?.supportsVision ?? false,
    webGrounded: cat?.webGrounded ?? false,
  };
}

// Exported for unit tests — the request-body contract for the mutating
// route. Keeping the validation pure + tested guards against the
// strict-schema regressions that plague the older Moe engine.
export const patchModelSchema = z
  .object({
    enabled: z.boolean().optional(),
    // PR-5 — gate whether END USERS can pick this model in the chat selector.
    // Independent of `enabled` (which gates whether it runs at all).
    userVisible: z.boolean().optional(),
    sortOrder: z.number().int().min(0).max(9999).optional(),
    notes: z.string().max(2000).nullable().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: "no fields to update" });

const modelIdParamSchema = z.object({ id: z.string().uuid() });

export default async function adminMoeControlPlaneRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  /* ── Models ─────────────────────────────────────────────────── */

  // GET /admin/moe/models — the registry view: each admin DELTA row
  // (moe_models) JOINED with its catalog entry from MODEL_REGISTRY (the
  // TS source of truth for provider / pricing / capabilities). The DB
  // never duplicates the catalog, so the two can't drift.
  fastify.get(
    "/admin/moe/models",
    { preHandler: requirePlatformAdmin(fastify, { action: "admin.moe.models.list" }) },
    async (_request, reply) => {
      const deltas = await fastify.adminDb
        .select()
        .from(moeModels)
        .orderBy(asc(moeModels.sortOrder), asc(moeModels.modelId));

      return reply.send({ rows: deltas.map((d) => enrichModelRow(d)) });
    }
  );

  // PATCH /admin/moe/models/:id — enable/disable, show to Studio agents, reorder, edit notes. No default: Moe's
  // models are picked on the Bench.
  fastify.patch(
    "/admin/moe/models/:id",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.moe.models.update",
        getTarget: (req) => {
          const id = (req.params as { id?: string }).id;
          return id ? { type: "moe_model", id } : null;
        },
      }),
    },
    async (request, reply) => {
      const params = modelIdParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.status(400).send({ error: "invalid_id" });
      }
      const parsed = patchModelSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.status(400).send({ error: "invalid_body", detail: parsed.error.flatten() });
      }
      const { id } = params.data;
      const patch = parsed.data;
      const adminId = request.authUser!.id;

      // Look up the target first so we can 404 cleanly AND gate exposure on
      // the model being chat-wired + keyed.
      const [existing] = await fastify.adminDb
        .select({ id: moeModels.id, modelId: moeModels.modelId })
        .from(moeModels)
        .where(eq(moeModels.id, id))
        .limit(1);
      if (!existing) return reply.status(404).send({ error: "model_not_found" });

      // Footgun guard: never let an admin EXPOSE (enable or make user-visible)
      // a model whose provider has no chat client or whose platform key is
      // unset — users would see a dropdown entry that silently fails or
      // wrong-falls-back to the default. Turning a model OFF/hidden is always
      // allowed (that's the recovery path), so we only gate the true case.
      if (patch.enabled === true || patch.userVisible === true) {
        const reason = modelExposureBlockReason(existing.modelId);
        if (reason) {
          return reply
            .status(400)
            .send({ error: "provider_key_missing", modelId: existing.modelId, reason });
        }
      }

      const [updated] = await fastify.adminDb
        .update(moeModels)
        .set({
          ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
          ...(patch.userVisible !== undefined ? { userVisible: patch.userVisible } : {}),
          ...(patch.sortOrder !== undefined ? { sortOrder: patch.sortOrder } : {}),
          ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
          updatedByUserId: adminId,
          updatedAt: new Date(),
        })
        .where(eq(moeModels.id, id))
        .returning();

      if (!updated) return reply.status(404).send({ error: "model_not_found" });
      // Return the SAME enriched shape as GET /admin/moe/models — the admin
      // client splices this straight into its list (`r.id === updated.id ?
      // updated : r`), so a bare row here blanks the provider / name / price
      // columns on every toggle.
      return reply.send(enrichModelRow(updated));
    }
  );
}
