/**
 * Admin → Library (Library pilot, migration 0150): publish the admin's own documents as one public publication at
 * /library/<slug>, republish it as a new edition, unpublish it, and read its funnel.
 *
 * GET  /admin/library/documents                    decks, workbooks and reports in the admin's own workspaces
 * GET  /admin/library/publications                 every publication, its current items and its funnel line
 * POST /admin/library/publications                 publish a new one (edition 1)
 * POST /admin/library/publications/:id/editions    republish: new snapshots, new edition, same slug
 * POST /admin/library/publications/:id/unpublish   take it off the public site (its page and copies 404)
 *
 * Publishing is deliberate and platform-admin only: every route is gated by `requirePlatformAdmin` (which audits the
 * writes). A document becomes public only through these routes, never by sharing it. Reads and writes are on adminDb:
 * the three tables have RLS on with no policy (migration 0150).
 */
import type { FastifyInstance } from "fastify";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import {
  documents,
  publicationItems,
  publications,
  workspaceMembers,
  workspaces,
} from "../../db/schema.js";
import { requirePlatformAdmin } from "../../lib/admin/require-platform-admin.js";
import { funnels } from "../../lib/library/funnel.js";
import {
  ROLE_FORMAT,
  insertEdition,
  insertPublication,
  snapshotItems,
} from "../../lib/library/publish.js";
import { isUniqueViolation } from "../../db/pg-error.js";

const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const itemSchema = z.object({
  documentId: z.string().uuid(),
  role: z.enum(["deck", "workbook", "report"]),
});

const fieldsSchema = z.object({
  title: z.string().trim().min(1).max(200),
  finding: z.string().trim().min(1).max(300),
  summary: z.string().trim().max(2000).default(""),
  topic: z.string().trim().max(80).default(""),
  featured: z.boolean().optional(),
});

const publishSchema = fieldsSchema
  .extend({
    slug: z.string().trim().min(1).max(80).regex(SLUG_RE),
    items: z.array(itemSchema).min(1).max(6),
  })
  .strict();

const editionSchema = fieldsSchema
  .partial()
  .extend({
    // Omitted: the current edition's documents, snapshotted again as they stand now.
    items: z.array(itemSchema).min(1).max(6).optional(),
  })
  .strict();

const idParams = z.object({ id: z.string().uuid() });

export default async function adminLibraryRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get(
    "/admin/library/documents",
    { preHandler: requirePlatformAdmin(fastify, { action: "admin.library.documents.list" }) },
    async (request, reply) => {
      const adminId = request.authUser!.id;
      const rows = await fastify.adminDb
        .select({
          id: documents.id,
          title: documents.title,
          format: documents.format,
          version: documents.version,
          updatedAt: documents.updatedAt,
          workspaceName: workspaces.name,
        })
        .from(documents)
        .innerJoin(workspaces, eq(workspaces.id, documents.workspaceId))
        .innerJoin(
          workspaceMembers,
          and(
            eq(workspaceMembers.workspaceId, documents.workspaceId),
            eq(workspaceMembers.userId, adminId)
          )
        )
        .where(
          and(
            isNull(documents.deletedAt),
            eq(workspaces.status, "active"),
            inArray(documents.format, Object.values(ROLE_FORMAT))
          )
        )
        .orderBy(desc(documents.updatedAt))
        .limit(300);
      return reply.send({ documents: rows });
    }
  );

  fastify.get(
    "/admin/library/publications",
    { preHandler: requirePlatformAdmin(fastify, { action: "admin.library.publications.list" }) },
    async (_request, reply) => {
      const pubs = await fastify.adminDb
        .select()
        .from(publications)
        .orderBy(desc(publications.publishedAt));
      const items = pubs.length
        ? await fastify.adminDb
            .select({
              id: publicationItems.id,
              publicationId: publicationItems.publicationId,
              edition: publicationItems.edition,
              position: publicationItems.position,
              role: publicationItems.role,
              title: publicationItems.title,
              format: publicationItems.format,
              sourceDocumentId: publicationItems.sourceDocumentId,
              sourceVersion: publicationItems.sourceVersion,
              snapshotDocumentId: publicationItems.snapshotDocumentId,
              createdAt: publicationItems.createdAt,
            })
            .from(publicationItems)
            .where(
              inArray(
                publicationItems.publicationId,
                pubs.map((p) => p.id)
              )
            )
            .orderBy(asc(publicationItems.position))
        : [];
      const lines = await funnels(
        fastify,
        pubs.map((p) => p.id)
      );
      return reply.send({
        publications: pubs.map((p) => ({
          id: p.id,
          slug: p.slug,
          title: p.title,
          finding: p.finding,
          summary: p.summary,
          topic: p.topic,
          featured: p.featured,
          edition: p.edition,
          status: p.status,
          firstPublishedAt: p.firstPublishedAt,
          publishedAt: p.publishedAt,
          unpublishedAt: p.unpublishedAt,
          items: items.filter((i) => i.publicationId === p.id && i.edition === p.edition),
          funnel: lines.get(p.id),
        })),
      });
    }
  );

  fastify.post(
    "/admin/library/publications",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.library.publish",
        getMetadata: (req) => {
          const b = (req.body ?? {}) as { slug?: unknown; items?: unknown };
          return { slug: b.slug ?? null, items: b.items ?? null };
        },
      }),
    },
    async (request, reply) => {
      const parsed = publishSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: "invalid_body", issues: parsed.error.issues });
      }
      const { slug, items, ...fields } = parsed.data;
      const adminOrgId = request.authUser!.activeOrgId;
      if (!adminOrgId) return reply.status(400).send({ error: "active_org_required" });

      const [taken] = await fastify.adminDb
        .select({ id: publications.id })
        .from(publications)
        .where(eq(publications.slug, slug))
        .limit(1);
      if (taken) return reply.status(409).send({ error: "slug_taken" });

      const snap = await snapshotItems(fastify, {
        adminId: request.authUser!.id,
        adminOrgId,
        publicationTitle: fields.title,
        items,
        log: request.log,
      });
      if (!snap.ok) {
        const { ok: _ok, ...why } = snap;
        return reply.status(why.error === "snapshot_failed" ? 502 : 422).send(why);
      }
      try {
        const made = await insertPublication(fastify, {
          slug,
          fields,
          adminId: request.authUser!.id,
          snapshots: snap.snapshots,
        });
        return reply.status(201).send({ id: made.id, slug, edition: 1 });
      } catch (err) {
        if (isUniqueViolation(err)) return reply.status(409).send({ error: "slug_taken" });
        throw err;
      }
    }
  );

  fastify.post(
    "/admin/library/publications/:id/editions",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.library.republish",
        getTarget: (req) => ({ type: "publication", id: (req.params as { id: string }).id }),
      }),
    },
    async (request, reply) => {
      const params = idParams.safeParse(request.params);
      const parsed = editionSchema.safeParse(request.body ?? {});
      if (!params.success || !parsed.success) {
        return reply.status(400).send({ error: "invalid_body" });
      }
      const adminOrgId = request.authUser!.activeOrgId;
      if (!adminOrgId) return reply.status(400).send({ error: "active_org_required" });
      const [pub] = await fastify.adminDb
        .select()
        .from(publications)
        .where(eq(publications.id, params.data.id))
        .limit(1);
      if (!pub) return reply.status(404).send({ error: "publication_not_found" });

      const { items: given, ...fields } = parsed.data;
      let items = given;
      if (!items) {
        const current = await fastify.adminDb
          .select({ documentId: publicationItems.sourceDocumentId, role: publicationItems.role })
          .from(publicationItems)
          .where(
            and(
              eq(publicationItems.publicationId, pub.id),
              eq(publicationItems.edition, pub.edition)
            )
          )
          .orderBy(asc(publicationItems.position));
        if (current.some((c) => !c.documentId)) {
          return reply.status(422).send({ error: "source_document_gone" });
        }
        items = current.map((c) => ({ documentId: c.documentId!, role: c.role }));
      }

      const snap = await snapshotItems(fastify, {
        adminId: request.authUser!.id,
        adminOrgId,
        publicationTitle: fields.title ?? pub.title,
        items,
        log: request.log,
      });
      if (!snap.ok) {
        const { ok: _ok, ...why } = snap;
        return reply.status(why.error === "snapshot_failed" ? 502 : 422).send(why);
      }
      const made = await insertEdition(fastify, {
        publicationId: pub.id,
        fields,
        snapshots: snap.snapshots,
      });
      if (!made) return reply.status(404).send({ error: "publication_not_found" });
      return reply.send({ id: pub.id, slug: pub.slug, edition: made.edition });
    }
  );

  fastify.post(
    "/admin/library/publications/:id/unpublish",
    {
      preHandler: requirePlatformAdmin(fastify, {
        action: "admin.library.unpublish",
        getTarget: (req) => ({ type: "publication", id: (req.params as { id: string }).id }),
      }),
    },
    async (request, reply) => {
      const params = idParams.safeParse(request.params);
      if (!params.success) return reply.status(400).send({ error: "invalid_params" });
      const [row] = await fastify.adminDb
        .update(publications)
        .set({
          status: "unpublished",
          unpublishedAt: new Date(),
          featured: false,
          updatedAt: new Date(),
        })
        .where(eq(publications.id, params.data.id))
        .returning({ id: publications.id, slug: publications.slug });
      if (!row) return reply.status(404).send({ error: "publication_not_found" });
      return reply.send({ id: row.id, slug: row.slug, status: "unpublished" });
    }
  );
}
