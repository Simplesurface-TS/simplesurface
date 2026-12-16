/**
 * Admin landing-copy endpoints — Sprint 19 follow-up.
 *
 * GET    /admin/landing/copy         list every published override
 * PUT    /admin/landing/copy/:slug   upsert a body for a slug
 * DELETE /admin/landing/copy/:slug   drop the override (frontend falls back to default)
 *
 * Auth + audit: every route is gated by `requirePlatformAdmin`. The
 * preHandler emits an audit row (`admin.landing_copy.list` |
 * `admin.landing_copy.update` | `admin.landing_copy.clear`) before
 * the body runs. Write actions stash the new body in audit metadata
 * — the audit log tab can show "this admin published X at T" with
 * the actual text, which is the most useful diff signal for body
 * copy.
 *
 * Writes use `fastify.adminDb` (BYPASSRLS) because the runtime role
 * has no INSERT/UPDATE/DELETE policy on `landing_copy` (migration
 * 0041) — same pattern as every other admin write.
 *
 * The frontend admin page calls `revalidateTag('landing-copy')`
 * (via a Next server action) after a successful save, so edits land
 * on the public surface within seconds rather than the next cache
 * cycle. The API itself does not touch Next caches — that boundary
 * stays in apps/web.
 */

import { eq, desc } from "drizzle-orm";
import { z } from "zod";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { landingCopy, users } from "../../db/schema.js";
import { requirePlatformAdmin } from "../../lib/admin/require-platform-admin.js";

/**
 * Slug shape — dotted namespace, ASCII, max length keeps the
 * primary-key index small. The frontend owns the slug catalog
 * (so adding a new wrappable string doesn't require a DB change),
 * so we validate shape only, not enum membership.
 *
 * Each segment between dots: starts with [a-z0-9], can contain
 * [a-z0-9_-]. Hyphens are admitted because the marketing landing's
 * pillar tags are `simple-canvas`, `simple-agents`, `simple-docs`,
 * `skills-library` — kebab-case is the convention there, and the
 * generated slugs (`pillar.simple-canvas.title` etc.) must validate.
 * Pre-2026-05-19 the regex was `[a-z0-9_]+` per segment, which
 * rejected every pillar slug and made 16 of 28 wrapped strings
 * unsavable.
 */
const slugSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-z0-9][a-z0-9_-]*(\.[a-z0-9][a-z0-9_-]*)*$/, "slug must be dotted lowercase tokens");

const paramsSchema = z.object({ slug: slugSchema });

const updateBodySchema = z
  .object({
    body: z.string().min(0).max(8000),
  })
  .strict();

export interface AdminLandingCopyRow {
  slug: string;
  body: string;
  updatedAt: Date | string;
  updatedByEmail: string;
  updatedByName: string;
}

export default async function adminLandingCopyRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  /**
   * GET /admin/landing/copy
   *
   * Returns every override row with the editor's email/name
   * attached so the admin UI can render an "edited by Joshua at
   * 12:34" caption per slug.
   */
  fastify.get(
    "/admin/landing/copy",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.landing_copy.list",
      }),
    },
    async () => {
      const rows = await fastify.adminDb
        .select({
          slug: landingCopy.slug,
          body: landingCopy.body,
          updatedAt: landingCopy.updatedAt,
          updatedByEmail: users.email,
          updatedByName: users.name,
        })
        .from(landingCopy)
        .innerJoin(users, eq(users.id, landingCopy.updatedByUserId))
        .orderBy(desc(landingCopy.updatedAt));

      return { rows: rows satisfies AdminLandingCopyRow[] };
    }
  );

  /**
   * PUT /admin/landing/copy/:slug
   *
   * Upsert the override. Body is a plain string; the frontend
   * decides whether a slug is single-line or multi-line (e.g.
   * `hero.rotations` is a newline-separated list).
   *
   * Empty string IS a valid body — the admin may want to publish
   * an empty override (e.g. to clear a sub-heading). To remove the
   * row entirely, hit DELETE.
   *
   * Audit: the preHandler emits `admin.landing_copy.update` with
   * `{ slug, body }` in metadata. That's the published-text
   * paper trail; no second audit row needed.
   */
  fastify.put<{ Params: { slug: string }; Body: { body: string } }>(
    "/admin/landing/copy/:slug",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.landing_copy.update",
        getTarget: (req: FastifyRequest) => ({
          type: "landing_copy",
          id: (req.params as { slug: string }).slug,
        }),
        getMetadata: (req: FastifyRequest) => ({
          slug: (req.params as { slug: string }).slug,
          body: (req.body as { body?: string } | undefined)?.body ?? null,
        }),
      }),
    },
    async (request, reply) => {
      const parsedParams = paramsSchema.safeParse(request.params);
      if (!parsedParams.success) {
        return reply.status(400).send({
          error: "invalid_slug",
          details: parsedParams.error.flatten(),
        });
      }
      const parsedBody = updateBodySchema.safeParse(request.body);
      if (!parsedBody.success) {
        return reply.status(400).send({
          error: "invalid_request",
          details: parsedBody.error.flatten(),
        });
      }
      const { slug } = parsedParams.data;
      const { body } = parsedBody.data;

      const [row] = await fastify.adminDb
        .insert(landingCopy)
        .values({
          slug,
          body,
          updatedByUserId: request.authUser!.id,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: landingCopy.slug,
          set: {
            body,
            updatedByUserId: request.authUser!.id,
            updatedAt: new Date(),
          },
        })
        .returning();

      return reply.send({ row });
    }
  );

  /**
   * DELETE /admin/landing/copy/:slug
   *
   * Removes the override row entirely. The frontend `<Copy>`
   * component falls back to its hardcoded default on the next
   * fetch — useful for reverting an experiment without remembering
   * the prior text.
   *
   * Idempotent: deleting a non-existent slug returns 200 with
   * `{ removed: 0 }` rather than 404. The intent is "no override
   * present after this call" — already-absent is a success.
   */
  fastify.delete<{ Params: { slug: string } }>(
    "/admin/landing/copy/:slug",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.landing_copy.clear",
        getTarget: (req: FastifyRequest) => ({
          type: "landing_copy",
          id: (req.params as { slug: string }).slug,
        }),
        getMetadata: (req: FastifyRequest) => ({
          slug: (req.params as { slug: string }).slug,
        }),
      }),
    },
    async (request, reply) => {
      const parsed = paramsSchema.safeParse(request.params);
      if (!parsed.success) {
        return reply.status(400).send({
          error: "invalid_slug",
          details: parsed.error.flatten(),
        });
      }
      const removed = await fastify.adminDb
        .delete(landingCopy)
        .where(eq(landingCopy.slug, parsed.data.slug))
        .returning({ slug: landingCopy.slug });

      return reply.send({ removed: removed.length });
    }
  );
}
