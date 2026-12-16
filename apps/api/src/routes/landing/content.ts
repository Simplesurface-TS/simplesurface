/**
 * Public marketing-content routes — blog posts, docs, legal pages,
 * and standalone pages for the marketing site.
 *
 * Public: no auth, no admin gate. The marketing surface is itself
 * public, so the content it renders is too. The migration's RLS
 * policy on `marketing_content` (`status='published' AND
 * deleted_at IS NULL`) auto-filters every read to live published
 * rows — the policy does NOT reference the current user, so the
 * runtime role (`fastify.db`) reads directly with no withRLS
 * wrapper. Drafts and soft-deleted rows are invisible here by
 * construction; only adminDb (BYPASSRLS) can see them.
 *
 *   GET /content/:kind          light list (no body)
 *   GET /content/:kind/:slug     full item incl. bodyHtml
 *   GET /content-images/:id      public image proxy (GCS stream)
 *
 * Caching mirrors /landing/copy: a one-minute resource the Next
 * data-cache can hold; the admin write path closes the staleness
 * window via revalidateTag from apps/web.
 */

import { and, asc, desc, eq } from "drizzle-orm";
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import { marketingContent, marketingImages } from "../../db/schema.js";
import { BUCKET_NAME, useGCS } from "../../lib/image-storage.js";

const kindSchema = z.enum(["post", "doc", "legal", "page"]);
const slugSchema = z.string().min(1).max(256);
const uuidSchema = z.string().uuid();

const PUBLIC_CACHE = "public, max-age=60, stale-while-revalidate=300";

export default async function marketingContentPublicRoutes(fastify: FastifyInstance) {
  /**
   * GET /content/:kind — light list of published items for a kind.
   * Posts order newest-published first; everything else orders by
   * the admin-set sortOrder then title. No body is returned — the
   * index pages only need the card projection.
   */
  fastify.get<{ Params: { kind: string } }>("/content/:kind", async (request, reply) => {
    const parsedKind = kindSchema.safeParse(request.params.kind);
    if (!parsedKind.success) {
      return reply.status(400).send({ error: "invalid_kind" });
    }
    const kind = parsedKind.data;

    // Public-RLS SELECT — the policy filters to published + live
    // rows. Order differs by kind: a blog is chronological, the
    // rest are an editor-curated ordering.
    const orderBy =
      kind === "post"
        ? [desc(marketingContent.publishedAt)]
        : [asc(marketingContent.sortOrder), asc(marketingContent.title)];

    const items = await fastify.db
      .select({
        id: marketingContent.id,
        kind: marketingContent.kind,
        slug: marketingContent.slug,
        title: marketingContent.title,
        excerpt: marketingContent.excerpt,
        coverImageUrl: marketingContent.coverImageUrl,
        tags: marketingContent.tags,
        publishedAt: marketingContent.publishedAt,
        docGroup: marketingContent.docGroup,
        sortOrder: marketingContent.sortOrder,
      })
      .from(marketingContent)
      .where(eq(marketingContent.kind, kind))
      .orderBy(...orderBy);

    reply.header("cache-control", PUBLIC_CACHE);
    return { items };
  });

  /**
   * GET /content/:kind/:slug — full published item for a render
   * page. Returns bodyHtml (the server-sanitized render) plus SEO
   * fields, but NOT bodyJson — the editor JSON is admin-only.
   */
  fastify.get<{ Params: { kind: string; slug: string } }>(
    "/content/:kind/:slug",
    async (request, reply) => {
      const parsedKind = kindSchema.safeParse(request.params.kind);
      const parsedSlug = slugSchema.safeParse(request.params.slug);
      if (!parsedKind.success || !parsedSlug.success) {
        return reply.status(400).send({ error: "invalid_request" });
      }

      const [item] = await fastify.db
        .select({
          id: marketingContent.id,
          kind: marketingContent.kind,
          slug: marketingContent.slug,
          title: marketingContent.title,
          excerpt: marketingContent.excerpt,
          bodyHtml: marketingContent.bodyHtml,
          coverImageUrl: marketingContent.coverImageUrl,
          tags: marketingContent.tags,
          publishedAt: marketingContent.publishedAt,
          docGroup: marketingContent.docGroup,
          sortOrder: marketingContent.sortOrder,
          seoTitle: marketingContent.seoTitle,
          seoDescription: marketingContent.seoDescription,
        })
        .from(marketingContent)
        .where(
          and(
            eq(marketingContent.kind, parsedKind.data),
            eq(marketingContent.slug, parsedSlug.data)
          )
        )
        .limit(1);

      if (!item) {
        return reply.status(404).send({ error: "not_found" });
      }

      reply.header("cache-control", PUBLIC_CACHE);
      return { item };
    }
  );

  /**
   * GET /content-images/:id — public proxy for marketing image
   * bytes. The marketing_images public-read policy is `USING(true)`,
   * so the runtime role reads the row directly. Bytes for a given
   * id never change, so we cache immutably for a day.
   */
  fastify.get<{ Params: { id: string } }>("/content-images/:id", async (request, reply) => {
    const parsedId = uuidSchema.safeParse(request.params.id);
    if (!parsedId.success) {
      return reply.status(400).send({ error: "invalid_id" });
    }

    const [row] = await fastify.db
      .select()
      .from(marketingImages)
      .where(eq(marketingImages.id, parsedId.data))
      .limit(1);

    if (!row) {
      return reply.status(404).send({ error: "not_found" });
    }

    if (!useGCS) {
      return reply.status(501).send({ error: "image_proxy_requires_gcs" });
    }

    const { Storage } = await import("@google-cloud/storage");
    const storage = new Storage();
    const gcsFile = storage.bucket(BUCKET_NAME).file(row.gcsPath);

    const [exists] = await gcsFile.exists();
    if (!exists) return reply.status(404).send({ error: "image_not_found_in_storage" });

    reply.header("Content-Type", row.mimeType);
    reply.header("Content-Length", String(row.sizeBytes));
    reply.header("Cache-Control", "public, max-age=86400, immutable");

    const stream = gcsFile.createReadStream();
    return reply.send(stream);
  });
}
