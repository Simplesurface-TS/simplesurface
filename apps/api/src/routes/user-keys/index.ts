/**
 * Moe Studio v1 — /api/user/api-keys CRUD (Phase B4).
 *
 * Three routes, all user-scoped (no workspace dimension — keys are
 * personal to each analyst):
 *
 *   GET    /api/user/api-keys              List provider metadata
 *   POST   /api/user/api-keys              Save + validate a key
 *   DELETE /api/user/api-keys/:provider    Physical delete
 *
 * All gated by `fastify.authenticate` (Clerk). The Settings page in
 * Phase C6 will be the only frontend caller.
 *
 * # RLS
 *
 * `user_api_keys` has RLS gating on `user_id = app_current_user_id()`
 * (set up in B1's migration 0026). Every read/write here runs inside
 * a `withRLS(...)` block so the policy resolves correctly — a missing
 * RLS context would silently return zero rows on SELECT and 0
 * conflict-target matches on UPSERT, which would look like "the row
 * just isn't there" but actually mean "we forgot to scope".
 *
 * # GET never returns decrypted bytes
 *
 * The list endpoint deliberately omits `encryptedKey` from its
 * select projection. The frontend never needs the plaintext; it
 * only needs to know which providers have a stored key and when
 * each was last validated. Inference-time decryption happens
 * server-side in B5.
 */

import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { userApiKeys } from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";
import { postUserApiKeySchema, providerEnum, type MoeStudioProvider } from "@simplesurface/shared";
import { encryptKey, type EncryptedKeyBlob } from "../../lib/byok-crypto.js";
import { validateProviderKey } from "../../lib/byok-validators.js";
import { requireStudioEntitlement } from "../../lib/studio-unlock/entitlement.js";

/**
 * URL param schema for DELETE — provider is the only path arg, and
 * it must be one of the six BYOK-supported values. Parsing here
 * (rather than letting the DB drop a no-op DELETE) means a bogus
 * `provider` returns 400 instead of 204.
 */
const deleteParamsSchema = z.object({
  provider: providerEnum,
});

export default async function userKeysRoutes(
  fastify: FastifyInstance,
  /**
   * `studio`: register saving a BYOK key (POST /api/user/api-keys). Off in the server (launch B-1, 22 Oct 2026; ruling
   * b, no BYOK for now): Studio is paused and its unlock flags are off, so it 404s instead of running ungated. Reading
   * and deleting a saved key stay (the erase path). Tests turn it on; the code goes in plan D-9.
   */
  opts: { studio?: boolean } = {}
) {
  // Auth-gate every route in this file. The Clerk plugin populates
  // request.authUser with { id, activeOrgId } on success and rejects
  // unauthenticated requests with 401 before any handler runs.
  fastify.addHook("onRequest", fastify.authenticate);

  /**
   * GET /api/user/api-keys
   *
   * Returns a status row per provider the user has stored a key for.
   * Never includes decrypted bytes — only metadata the Settings page
   * needs to render. Empty array when the user has no keys.
   */
  fastify.get("/api/user/api-keys", async (request) => {
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;

    return withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const rows = await tx
        .select({
          provider: userApiKeys.provider,
          validatedAt: userApiKeys.validatedAt,
          validationError: userApiKeys.validationError,
          createdAt: userApiKeys.createdAt,
          updatedAt: userApiKeys.updatedAt,
        })
        .from(userApiKeys)
        .where(eq(userApiKeys.userId, userId));

      // Serialize Date columns to ISO strings — the shared
      // UserApiKeyStatus type has string fields so the frontend
      // doesn't have to JSON.parse-with-reviver.
      return rows.map((r) => ({
        provider: r.provider as MoeStudioProvider,
        validatedAt: r.validatedAt ? r.validatedAt.toISOString() : null,
        validationError: r.validationError,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      }));
    });
  });

  /**
   * POST /api/user/api-keys
   *
   * Body: `{ provider, key: { apiKey } | { serviceAccount } }`.
   * Flow:
   *   1. Validate body shape with zod.
   *   2. Hit the provider with a cheap test call (10s timeout).
   *      On failure → 400 with the human message; we don't persist
   *      bad keys.
   *   3. AES-256-GCM encrypt the full JSON payload.
   *   4. UPSERT into `user_api_keys` keyed on `(userId, provider)`.
   *   5. Return `{ provider, validatedAt }`.
   *
   * Fails-soft on every provider error — the validation message is
   * generic enough never to leak the key (see byok-validators.ts).
   */
  // Studio-locked (Sprint 4 / item A) — see the matching note on
  // POST /api/agents. No-op while STUDIO_UNLOCK_ENFORCED is unset.
  if (opts.studio) {
    fastify.post(
      "/api/user/api-keys",
      { preHandler: requireStudioEntitlement(fastify) },
      async (request, reply) => {
        const parsed = postUserApiKeySchema.safeParse(request.body);
        if (!parsed.success) {
          return reply.status(400).send({ error: parsed.error.flatten() });
        }
        const { provider, key } = parsed.data;

        // Step 2 — validate before persisting. fail-soft 400 on rejection.
        const validation = await validateProviderKey(provider, key);
        if (!validation.ok) {
          return reply.status(400).send({
            provider,
            validationError: validation.error,
          });
        }

        // Step 3 — encrypt. encryptKey throws if the master key env var
        // is unset / malformed. That's a server-side misconfig, but the
        // user-facing error MUST be structured (not the generic 500 the
        // unhandled throw would produce) so the Settings UI can render
        // a useful message and ops gets a clean log breadcrumb. The
        // server-boot validateMasterKey() check (see server.ts) logs the
        // same condition at startup so this branch is reachable only on
        // misconfigured deploys.
        let encrypted: EncryptedKeyBlob;
        try {
          encrypted = encryptKey(JSON.stringify(key));
        } catch (err) {
          request.log.error({ err }, "byok_encryption_unavailable");
          return reply.code(503).send({
            error: "encryption_unavailable",
            message:
              "Key storage is temporarily unavailable. Please try again in a moment or contact support if this persists.",
          });
        }

        const userId = request.authUser!.id;
        const orgId = request.authUser!.activeOrgId;
        const now = new Date();

        // Step 4 — UPSERT. Drizzle's onConflictDoUpdate with the
        // (userId, provider) target matches the unique index from B1's
        // migration. We deliberately overwrite `validatedAt` (success)
        // and clear `validationError` (was-error, now-good).
        await withRLS(fastify.db, { userId, orgId }, async (tx) => {
          await tx
            .insert(userApiKeys)
            .values({
              userId,
              provider,
              encryptedKey: encrypted,
              validatedAt: now,
              validationError: null,
            })
            .onConflictDoUpdate({
              target: [userApiKeys.userId, userApiKeys.provider],
              set: {
                encryptedKey: encrypted,
                validatedAt: now,
                validationError: null,
                updatedAt: now,
              },
            });
        });

        return { provider, validatedAt: now.toISOString() };
      }
    );
  }

  /**
   * DELETE /api/user/api-keys/:provider
   *
   * Physical delete — no soft-delete column on `user_api_keys` and
   * none planned (the user wants the key gone, the row goes). The
   * unique (userId, provider) index means re-saving the same
   * provider after a delete just inserts a fresh row.
   *
   * Returns 204 on success (matches the rest of our DELETE routes)
   * or 404 if there's no row for that (userId, provider).
   */
  fastify.delete<{ Params: { provider: string } }>(
    "/api/user/api-keys/:provider",
    async (request, reply) => {
      const parsed = deleteParamsSchema.safeParse(request.params);
      if (!parsed.success) {
        return reply.status(400).send({ error: "invalid_provider" });
      }
      const { provider } = parsed.data;

      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      // Flush the response AFTER the RLS tx commits (same race class #641
      // fixed for CREATE): a reply.send inside withRLS acked pre-commit.
      const deleted = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const result = await tx
          .delete(userApiKeys)
          .where(and(eq(userApiKeys.userId, userId), eq(userApiKeys.provider, provider)))
          .returning({ id: userApiKeys.id });
        return result.length > 0;
      });
      if (!deleted) return reply.status(404).send({ error: "key_not_found" });
      return reply.status(204).send();
    }
  );
}
