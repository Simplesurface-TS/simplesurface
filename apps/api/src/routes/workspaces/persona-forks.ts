/**
 * Workspace persona forks — Sprint 16.8 §3.2.
 *
 * Per-workspace persona body override. Four endpoints:
 *
 *   GET    /workspaces/:wsid/persona-forks
 *   GET    /workspaces/:wsid/persona-forks/:personaName
 *   PUT    /workspaces/:wsid/persona-forks/:personaName    (upsert body)
 *   DELETE /workspaces/:wsid/persona-forks/:personaName    (revert)
 *
 * The PUT body carries `{ promptBody, baseVersion }`. The fork
 * REPLACES the global persona body verbatim when the Moe orchestrator
 * loads the system prompt for a workspace skill run (Sprint 16.8 §5
 * lock #2 — analyst owns the full surface when they fork; merge-
 * with-base lands later if needed).
 *
 * # Why `baseVersion` is on the wire (not derived server-side)
 *
 * The client snapshots `baseVersion` when the analyst opens the
 * persona editor and submits it back unchanged on save. The LLMOps
 * panel uses this to surface an "out of date" warning if the global
 * base bumps after the fork was created (`base_version !==
 * current_global_version`). Server-deriving baseVersion at write
 * time would silently mark every fork as up-to-date even when the
 * analyst forked an old version + ignored the bump notice.
 *
 * # Untrusted-content posture
 *
 * The fork's `promptBody` is rendered IN the LLM's system prompt.
 * That's intentional — the analyst owns the body. From Moe's
 * perspective the body is data-shaped (it's the system prompt
 * itself) not instruction-shaped from web content; the SAME
 * untrusted-content discipline that applies to web_search results
 * does NOT need to apply here. The analyst is the trusted author
 * of their own system prompt, mirroring the trust posture every
 * GPT/Claude wrapper has when accepting user-defined system prompts.
 *
 * Past learnings carried forward:
 *   - Sprint 16.5 Day 1 persona regression: the GLOBAL persona file
 *     stays free of sprint markers (system-prompt guard test
 *     enforces). Workspace forks can contain anything (including
 *     sprint markers if the analyst wants); only the GLOBAL surface
 *     needs to stay version-marker-free.
 *   - Sprint 16 Phase 2 D3 cycle 1: belt-and-braces validation —
 *     Zod range gate at the route, CHECK constraint at the DB
 *     (50KB max), and the orchestrator silently truncates if the
 *     stored body somehow exceeds (defense-in-depth).
 */

import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { workspacePersonaForks } from "../../db/schema.js";
import { requireWorkspaceAccess } from "../../lib/authz.js";
import { withRLS } from "../../db/with-rls.js";

/**
 * Personas eligible for forking. v1 ships with `moe-analyst` only —
 * the only persona on disk today. Future personas register here.
 *
 * Hard-coded enum (vs reading from `fastify.personaRegistry`)
 * matches the model-overrides ALLOWED_MODEL_IDS pattern: validation
 * locks at the route layer, the registry-driven lookup at request
 * time would let someone POST a fork against a never-registered
 * persona and silently shadow it with no UI ever showing it.
 */
const FORKABLE_PERSONAS = ["moe-analyst"] as const;
type ForkablePersona = (typeof FORKABLE_PERSONAS)[number];
const forkablePersonaSchema = z.enum(FORKABLE_PERSONAS);

/**
 * 50KB upper bound mirrors migration 0027's CHECK constraint. This
 * is well under the Anthropic system-prompt practical limit (200K
 * total context once cached preamble + tools + user message are
 * factored in, with ~3KB GLOBAL persona meaning ~16x headroom for
 * the fork body).
 */
const upsertBodySchema = z
  .object({
    promptBody: z.string().min(1).max(51200),
    baseVersion: z.string().min(1).max(120),
  })
  .strict();

function serializeFork(row: typeof workspacePersonaForks.$inferSelect) {
  return {
    id: row.id,
    workspace_id: row.workspaceId,
    persona_name: row.personaName,
    prompt_body: row.promptBody,
    base_version: row.baseVersion,
    created_by: row.createdBy,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export default async function personaForksRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  /**
   * GET /workspaces/:workspaceId/personas/:personaName
   *
   * Sprint 16.8 §3.2 — composite endpoint returning everything the
   * persona editor UI needs in one round-trip:
   *
   *   - GLOBAL persona body + version (from the on-disk registry)
   *   - workspace fork row (if any)
   *
   * Used by `PersonaEditor` on mount. Splitting into two endpoints
   * (one for global, one for fork) would force the editor to do
   * sequential fetches; one composite GET keeps the open-editor
   * latency tight.
   */
  fastify.get<{ Params: { workspaceId: string; personaName: string } }>(
    "/workspaces/:workspaceId/personas/:personaName",
    async (request, reply) => {
      const { workspaceId, personaName } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      const parsedPersona = forkablePersonaSchema.safeParse(personaName);
      if (!parsedPersona.success) {
        return reply.status(400).send({ error: "persona_name_not_forkable" });
      }

      // GLOBAL persona is read from the boot-time registry; no DB
      // round-trip. The registry throws when the persona is unknown
      // — already gated by forkablePersonaSchema above, but defense
      // in depth.
      let globalPersona;
      try {
        globalPersona = fastify.registry.getPersona(parsedPersona.data);
      } catch {
        return reply.status(404).send({ error: "persona_not_found" });
      }

      return withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
        if (!access) return;

        const [forkRow] = await tx
          .select()
          .from(workspacePersonaForks)
          .where(
            and(
              eq(workspacePersonaForks.workspaceId, workspaceId),
              eq(workspacePersonaForks.personaName, parsedPersona.data)
            )
          )
          .limit(1);

        return reply.send({
          name: parsedPersona.data,
          // v1 — persona frontmatter doesn't carry a `version` field
          // yet; we surface a constant "1.0.0" so the editor's "out
          // of date" warning has SOMETHING to compare against. Sprint
          // 16.10+ adds version to the persona frontmatter schema +
          // bumps it whenever the GLOBAL persona changes; the
          // editor's warning becomes meaningful then. v1's wedge is
          // the affordance + the wire shape; meaningful versioning
          // is incremental.
          version: "1.0.0",
          body: globalPersona.systemPromptFragment,
          fork: forkRow ? serializeFork(forkRow) : null,
        });
      });
    }
  );

  /**
   * GET /workspaces/:workspaceId/persona-forks
   *
   * Returns: { forks: Array<{...}> }. Typically 0 or 1 row in v1
   * (only `moe-analyst` is forkable). Viewer-or-higher.
   */
  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/persona-forks",
    async (request, reply) => {
      const { workspaceId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      return withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
        if (!access) return;

        const rows = await tx
          .select()
          .from(workspacePersonaForks)
          .where(eq(workspacePersonaForks.workspaceId, workspaceId));

        return reply.send({ forks: rows.map(serializeFork) });
      });
    }
  );

  /**
   * GET /workspaces/:workspaceId/persona-forks/:personaName
   *
   * Returns the single fork OR 404 when none. Used by the persona
   * editor on mount to populate the textarea.
   */
  fastify.get<{ Params: { workspaceId: string; personaName: string } }>(
    "/workspaces/:workspaceId/persona-forks/:personaName",
    async (request, reply) => {
      const { workspaceId, personaName } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      const parsedPersona = forkablePersonaSchema.safeParse(personaName);
      if (!parsedPersona.success) {
        return reply.status(400).send({ error: "persona_name_not_forkable" });
      }

      return withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId);
        if (!access) return;

        const [row] = await tx
          .select()
          .from(workspacePersonaForks)
          .where(
            and(
              eq(workspacePersonaForks.workspaceId, workspaceId),
              eq(workspacePersonaForks.personaName, parsedPersona.data)
            )
          )
          .limit(1);

        if (!row) {
          return reply.status(404).send({ error: "persona_fork_not_found" });
        }

        return reply.send(serializeFork(row));
      });
    }
  );

  /**
   * PUT /workspaces/:workspaceId/persona-forks/:personaName
   *
   * Body: { promptBody, baseVersion }
   *
   * Idempotent upsert keyed on (workspaceId, personaName).
   * Editor-or-higher (forking the persona shapes EVERY future skill
   * run in this workspace).
   */
  fastify.put<{ Params: { workspaceId: string; personaName: string } }>(
    "/workspaces/:workspaceId/persona-forks/:personaName",
    async (request, reply) => {
      const { workspaceId, personaName } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      const parsedPersona = forkablePersonaSchema.safeParse(personaName);
      if (!parsedPersona.success) {
        return reply.status(400).send({ error: "persona_name_not_forkable" });
      }

      const parsed = upsertBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.flatten() });
      }
      const { promptBody, baseVersion } = parsed.data;

      // Flush the response AFTER the RLS tx commits (#641 pattern): interim
      // 403 reply + `return null`; the 200 waits for the commit.
      const saved = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId, {
          minRole: "editor",
        });
        if (!access) return null;

        const existing = await tx
          .select()
          .from(workspacePersonaForks)
          .where(
            and(
              eq(workspacePersonaForks.workspaceId, workspaceId),
              eq(workspacePersonaForks.personaName, parsedPersona.data)
            )
          )
          .limit(1);

        let result;
        if (existing.length > 0) {
          const [updated] = await tx
            .update(workspacePersonaForks)
            .set({ promptBody, baseVersion, updatedAt: new Date() })
            .where(eq(workspacePersonaForks.id, existing[0]!.id))
            .returning();
          if (!updated) {
            // FIXES-AUDIT-2026-07-10 §Round 2 register (PR 7) — race: the
            // fork was deleted by another session between the SELECT above
            // and this UPDATE (0 rows matched). Without this guard, forcing
            // `undefined` through `serializeFork` throws a 500; apply the
            // same falsy-sentinel 404 guard the rename/move handlers got in
            // #658 (documents/index.ts).
            reply.status(404).send({ error: "persona_fork_not_found" });
            return null;
          }
          result = updated;
        } else {
          const [inserted] = await tx
            .insert(workspacePersonaForks)
            .values({
              workspaceId,
              personaName: parsedPersona.data,
              promptBody,
              baseVersion,
              createdBy: userId,
            })
            .returning();
          result = inserted!;
        }

        return serializeFork(result);
      });
      if (!saved) return;
      return reply.send(saved);
    }
  );

  /**
   * DELETE /workspaces/:workspaceId/persona-forks/:personaName
   *
   * Reverts to the GLOBAL persona — the next skill run picks up
   * `personas/moe-analyst.md` verbatim. Idempotent.
   */
  fastify.delete<{ Params: { workspaceId: string; personaName: string } }>(
    "/workspaces/:workspaceId/persona-forks/:personaName",
    async (request, reply) => {
      const { workspaceId, personaName } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      const parsedPersona = forkablePersonaSchema.safeParse(personaName);
      if (!parsedPersona.success) {
        return reply.status(400).send({ error: "persona_name_not_forkable" });
      }

      // Flush the response AFTER the RLS tx commits (#641 pattern): interim
      // 403 reply + `return null`; the 200 waits for the commit.
      const saved = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId, {
          minRole: "editor",
        });
        if (!access) return null;

        await tx
          .delete(workspacePersonaForks)
          .where(
            and(
              eq(workspacePersonaForks.workspaceId, workspaceId),
              eq(workspacePersonaForks.personaName, parsedPersona.data)
            )
          );

        return { deleted: true as const };
      });
      if (!saved) return;
      return reply.send(saved);
    }
  );
}

export type { ForkablePersona };
export { FORKABLE_PERSONAS };
