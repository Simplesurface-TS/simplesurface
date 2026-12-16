/**
 * Admin marketing-content endpoints — the in-app authoring surface
 * for the public marketing site (blog / docs / legal / pages).
 *
 *   GET    /admin/content              list non-deleted rows (incl. drafts)
 *   GET    /admin/content/:id          full row incl. bodyJson (for editing)
 *   POST   /admin/content              create (status defaults to draft)
 *   PUT    /admin/content/:id          partial edit of authorable fields
 *   POST   /admin/content/:id/publish  status → published (sets publishedAt once)
 *   POST   /admin/content/:id/unpublish status → draft
 *   DELETE /admin/content/:id          soft delete (idempotent)
 *   POST   /admin/content/images       multipart single-image upload → GCS
 *
 * Auth + audit: every route is gated by `requirePlatformAdmin`,
 * which verifies the platform-admin signal and emits an audit row
 * before the body runs.
 *
 * Writes use `fastify.adminDb` (BYPASSRLS) because the runtime role
 * has no INSERT/UPDATE/DELETE policy on the marketing tables (see
 * migration 0045) — same write-boundary pattern as landing_copy.
 */

import multipart from "@fastify/multipart";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { marketingContent, marketingImages, users } from "../../db/schema.js";
import { isUniqueViolation } from "../../db/pg-error.js";
import { requirePlatformAdmin } from "../../lib/admin/require-platform-admin.js";
import { probeImageDimensions, type ImageMimeType } from "../../lib/image-probe.js";
import { extForMime, uploadImageBytesToGCS, useGCS } from "../../lib/image-storage.js";

const kindSchema = z.enum(["post", "doc", "legal", "page"]);
// Kebab-case slug: lowercase alphanumeric tokens joined by single hyphens.
const slugSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "slug must be kebab-case");
const uuidSchema = z.string().uuid();

// Authorable fields shared by create + update. Status is deliberately
// NOT here — publish/unpublish are separate, explicit transitions.
const createBodySchema = z
  .object({
    kind: kindSchema,
    slug: slugSchema,
    title: z.string().min(1).max(512),
    excerpt: z.string().max(2000).optional(),
    bodyJson: z.record(z.string(), z.unknown()),
    bodyHtml: z.string(),
    coverImageUrl: z.string().max(2000).optional(),
    tags: z.array(z.string().min(1).max(64)).optional(),
    docGroup: z.string().max(128).optional(),
    sortOrder: z.number().int().optional(),
    seoTitle: z.string().max(512).optional(),
    seoDescription: z.string().max(2000).optional(),
  })
  .strict();

const updateBodySchema = createBodySchema.partial().strict();

const listQuerySchema = z
  .object({
    kind: kindSchema.optional(),
    status: z.enum(["draft", "published"]).optional(),
  })
  .strict();

// Mirrors the analyst image upload: 10MB ceiling, PNG/JPEG/WebP only.
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const ALLOWED_IMAGE_MIMES = new Set<ImageMimeType>(["image/png", "image/jpeg", "image/webp"]);

/**
 * postgres-js surfaces a unique-violation as SQLSTATE `23505`.
 * The only unique index on marketing_content is the live kind+slug
 * one, so a 23505 here always means "slug already taken for kind".
 * `isUniqueViolation` (db/pg-error) unwraps drizzle's `DrizzleQueryError`
 * so the code is found whether the error is raw or query-builder-wrapped.
 */

export default async function adminMarketingContentRoutes(fastify: FastifyInstance) {
  // Multipart is registered in this plugin's scope only (the image
  // upload route below uses it); it does not collide with the
  // workspace image plugin's own scoped registration.
  await fastify.register(multipart, {
    limits: { fileSize: MAX_IMAGE_BYTES },
  });

  fastify.addHook("onRequest", fastify.authenticate);

  /**
   * GET /admin/content — list non-deleted rows (drafts included),
   * newest-edited first, with the editor's email/name joined for
   * the "edited by X" caption. Optional ?kind= / ?status= filters.
   */
  fastify.get(
    "/admin/content",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.content.list",
        getMetadata: (req: FastifyRequest) => ({ query: req.query }),
      }),
    },
    async (request, reply) => {
      const parsed = listQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        return reply.status(400).send({ error: "invalid_request" });
      }
      const filters = [isNull(marketingContent.deletedAt)];
      if (parsed.data.kind) filters.push(eq(marketingContent.kind, parsed.data.kind));
      if (parsed.data.status) filters.push(eq(marketingContent.status, parsed.data.status));

      const rows = await fastify.adminDb
        .select({
          id: marketingContent.id,
          kind: marketingContent.kind,
          slug: marketingContent.slug,
          title: marketingContent.title,
          excerpt: marketingContent.excerpt,
          coverImageUrl: marketingContent.coverImageUrl,
          tags: marketingContent.tags,
          status: marketingContent.status,
          publishedAt: marketingContent.publishedAt,
          docGroup: marketingContent.docGroup,
          sortOrder: marketingContent.sortOrder,
          updatedAt: marketingContent.updatedAt,
          updatedByEmail: users.email,
          updatedByName: users.name,
        })
        .from(marketingContent)
        .innerJoin(users, eq(users.id, marketingContent.updatedByUserId))
        .where(and(...filters))
        .orderBy(desc(marketingContent.updatedAt));

      return reply.send({ rows });
    }
  );

  /**
   * GET /admin/content/:id — full row incl. bodyJson (the canonical
   * Tiptap document the editor re-hydrates). 404 if absent or
   * soft-deleted.
   */
  fastify.get<{ Params: { id: string } }>(
    "/admin/content/:id",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.content.get",
        getTarget: (req: FastifyRequest) => ({
          type: "marketing_content",
          id: (req.params as { id: string }).id,
        }),
      }),
    },
    async (request, reply) => {
      const parsedId = uuidSchema.safeParse(request.params.id);
      if (!parsedId.success) {
        return reply.status(400).send({ error: "invalid_id" });
      }

      const [row] = await fastify.adminDb
        .select()
        .from(marketingContent)
        .where(and(eq(marketingContent.id, parsedId.data), isNull(marketingContent.deletedAt)))
        .limit(1);

      if (!row) {
        return reply.status(404).send({ error: "not_found" });
      }
      return reply.send({ row });
    }
  );

  /**
   * POST /admin/content — create a draft. Slug must be kebab-case
   * and unique per kind among live rows; a 23505 maps to 409.
   *
   * bodyHtml is stored VERBATIM. It is authored by trusted platform
   * admins through a constrained Tiptap editor (no raw-HTML node),
   * and the public web render layer sanitizes before injecting —
   * that is the documented defense-in-depth trust boundary, so we
   * do not run a sanitizer here.
   */
  fastify.post(
    "/admin/content",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.content.create",
        getMetadata: (req: FastifyRequest) => {
          const b = req.body as Partial<z.infer<typeof createBodySchema>> | undefined;
          return { kind: b?.kind ?? null, slug: b?.slug ?? null, title: b?.title ?? null };
        },
      }),
    },
    async (request, reply) => {
      const parsed = createBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: "invalid_request",
          details: parsed.error.flatten(),
        });
      }
      const userId = request.authUser!.id;
      const body = parsed.data;

      try {
        const [row] = await fastify.adminDb
          .insert(marketingContent)
          .values({
            kind: body.kind,
            slug: body.slug,
            title: body.title,
            excerpt: body.excerpt,
            bodyJson: body.bodyJson,
            bodyHtml: body.bodyHtml,
            coverImageUrl: body.coverImageUrl,
            tags: body.tags,
            docGroup: body.docGroup,
            sortOrder: body.sortOrder,
            seoTitle: body.seoTitle,
            seoDescription: body.seoDescription,
            createdByUserId: userId,
            updatedByUserId: userId,
          })
          .returning();

        return reply.status(201).send({ row });
      } catch (err) {
        if (isUniqueViolation(err)) {
          return reply.status(409).send({ error: "slug_taken" });
        }
        throw err;
      }
    }
  );

  /**
   * PUT /admin/content/:id — partial edit of the authorable fields.
   * Status is not editable here. Bumps updatedAt + updatedByUserId.
   * 404 if absent/deleted; 409 if a slug change collides.
   *
   * bodyHtml is stored VERBATIM — same trust boundary as create:
   * trusted admin author + constrained Tiptap editor + sanitize at
   * the public render layer.
   */
  fastify.put<{ Params: { id: string } }>(
    "/admin/content/:id",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.content.update",
        getTarget: (req: FastifyRequest) => ({
          type: "marketing_content",
          id: (req.params as { id: string }).id,
        }),
      }),
    },
    async (request, reply) => {
      const parsedId = uuidSchema.safeParse(request.params.id);
      if (!parsedId.success) {
        return reply.status(400).send({ error: "invalid_id" });
      }
      const parsed = updateBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: "invalid_request",
          details: parsed.error.flatten(),
        });
      }

      try {
        const [row] = await fastify.adminDb
          .update(marketingContent)
          .set({
            ...parsed.data,
            updatedByUserId: request.authUser!.id,
            updatedAt: new Date(),
          })
          .where(and(eq(marketingContent.id, parsedId.data), isNull(marketingContent.deletedAt)))
          .returning();

        if (!row) {
          return reply.status(404).send({ error: "not_found" });
        }
        return reply.send({ row });
      } catch (err) {
        if (isUniqueViolation(err)) {
          return reply.status(409).send({ error: "slug_taken" });
        }
        throw err;
      }
    }
  );

  /**
   * POST /admin/content/:id/publish — flip to published. publishedAt
   * is set to now() only on the first publish; re-publishing after
   * an unpublish preserves the original publication time.
   */
  fastify.post<{ Params: { id: string } }>(
    "/admin/content/:id/publish",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.content.publish",
        getTarget: (req: FastifyRequest) => ({
          type: "marketing_content",
          id: (req.params as { id: string }).id,
        }),
      }),
    },
    async (request, reply) => {
      const parsedId = uuidSchema.safeParse(request.params.id);
      if (!parsedId.success) {
        return reply.status(400).send({ error: "invalid_id" });
      }
      const [row] = await fastify.adminDb
        .update(marketingContent)
        .set({
          status: "published",
          // Preserve the first-published timestamp: COALESCE stamps
          // NOW() only when published_at hasn't been set before, so
          // a re-publish after an unpublish keeps the original time.
          publishedAt: sql`COALESCE(${marketingContent.publishedAt}, NOW())`,
          updatedByUserId: request.authUser!.id,
          updatedAt: new Date(),
        })
        .where(and(eq(marketingContent.id, parsedId.data), isNull(marketingContent.deletedAt)))
        .returning();

      if (!row) {
        return reply.status(404).send({ error: "not_found" });
      }
      return reply.send({ row });
    }
  );

  /**
   * POST /admin/content/:id/unpublish — flip back to draft. The
   * row drops out of public reads immediately (RLS filters on
   * status). publishedAt is left intact so a re-publish keeps it.
   */
  fastify.post<{ Params: { id: string } }>(
    "/admin/content/:id/unpublish",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.content.unpublish",
        getTarget: (req: FastifyRequest) => ({
          type: "marketing_content",
          id: (req.params as { id: string }).id,
        }),
      }),
    },
    async (request, reply) => {
      const parsedId = uuidSchema.safeParse(request.params.id);
      if (!parsedId.success) {
        return reply.status(400).send({ error: "invalid_id" });
      }

      const [row] = await fastify.adminDb
        .update(marketingContent)
        .set({
          status: "draft",
          updatedByUserId: request.authUser!.id,
          updatedAt: new Date(),
        })
        .where(and(eq(marketingContent.id, parsedId.data), isNull(marketingContent.deletedAt)))
        .returning();

      if (!row) {
        return reply.status(404).send({ error: "not_found" });
      }
      return reply.send({ row });
    }
  );

  /**
   * DELETE /admin/content/:id — soft delete (sets deletedAt). The
   * slug frees up for reuse (the unique index is partial on live
   * rows). Idempotent: deleting an already-deleted/absent id
   * returns 200 with `{ removed: 0 }`.
   */
  fastify.delete<{ Params: { id: string } }>(
    "/admin/content/:id",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.content.delete",
        getTarget: (req: FastifyRequest) => ({
          type: "marketing_content",
          id: (req.params as { id: string }).id,
        }),
      }),
    },
    async (request, reply) => {
      const parsedId = uuidSchema.safeParse(request.params.id);
      if (!parsedId.success) {
        return reply.status(400).send({ error: "invalid_id" });
      }

      const removed = await fastify.adminDb
        .update(marketingContent)
        .set({
          deletedAt: new Date(),
          updatedByUserId: request.authUser!.id,
          updatedAt: new Date(),
        })
        .where(and(eq(marketingContent.id, parsedId.data), isNull(marketingContent.deletedAt)))
        .returning({ id: marketingContent.id });

      return reply.send({ removed: removed.length });
    }
  );

  /**
   * POST /admin/content/images — multipart single-image upload.
   * Validates MIME + size, probes dimensions, writes to GCS at
   * `marketing/{uuid}.{ext}`, and inserts a marketing_images row.
   * Returns the public proxy URL the editor embeds.
   */
  fastify.post(
    "/admin/content/images",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.content.image_upload",
      }),
    },
    async (request, reply) => {
      const data = await request.file();
      if (!data) return reply.status(400).send({ error: "no_file_provided" });

      const { mimetype, file } = data;
      if (!ALLOWED_IMAGE_MIMES.has(mimetype as ImageMimeType)) {
        return reply.status(400).send({
          error: `image_type_not_allowed: ${mimetype}. Supported: PNG, JPEG, WebP`,
        });
      }

      const chunks: Buffer[] = [];
      for await (const chunk of file) {
        chunks.push(chunk as Buffer);
      }
      const buffer = Buffer.concat(chunks);

      // @fastify/multipart enforces the per-file ceiling; this is a
      // defense-in-depth check in case the multipart layer is bypassed.
      if (buffer.length > MAX_IMAGE_BYTES) {
        return reply.status(400).send({ error: "image_exceeds_10mb_limit" });
      }
      if (buffer.length === 0) {
        return reply.status(400).send({ error: "image_is_empty" });
      }

      const probed = probeImageDimensions(buffer, mimetype as ImageMimeType);
      if (!probed) {
        return reply.status(400).send({ error: "image_dimension_probe_failed" });
      }

      const id = crypto.randomUUID();
      const gcsPath = `marketing/${id}.${extForMime(mimetype as ImageMimeType)}`;

      await uploadImageBytesToGCS({ gcsPath, buffer, mimeType: mimetype });

      const [row] = await fastify.adminDb
        .insert(marketingImages)
        .values({
          id,
          gcsPath,
          mimeType: mimetype,
          sizeBytes: buffer.length,
          widthPx: probed.widthPx,
          heightPx: probed.heightPx,
          uploadedByUserId: request.authUser!.id,
        })
        .returning();

      return reply.status(201).send({
        id: row.id,
        url: `/content-images/${row.id}`,
        mimeType: row.mimeType,
        sizeBytes: row.sizeBytes,
        widthPx: row.widthPx,
        heightPx: row.heightPx,
      });
    }
  );
}
