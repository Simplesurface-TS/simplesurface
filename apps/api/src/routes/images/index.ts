import type { FastifyInstance } from "fastify";
import multipart from "@fastify/multipart";
import { and, eq } from "drizzle-orm";
import { images } from "../../db/schema.js";
import { requireWorkspaceAccess } from "../../lib/authz.js";
import { withRLS } from "../../db/with-rls.js";
import { probeImageDimensions, type ImageMimeType } from "../../lib/image-probe.js";
import {
  BUCKET_NAME,
  imageGcsPath,
  uploadImageBytesToGCS,
  useGCS,
} from "../../lib/image-storage.js";

/**
 * Sprint 37A — image-as-canvas-primitive API.
 *
 * Two endpoints:
 *
 *   POST /workspaces/:workspaceId/images/upload
 *     - Multipart upload of a single image (PNG / JPEG / WebP).
 *     - Validates MIME + size, probes width/height from magic bytes,
 *       uploads to GCS at `images/{workspaceId}/{uuid}.{ext}`, and
 *       inserts a row into `images`.
 *     - Authorization: workspace-scoped (editor+) — same gate the
 *       documents/upload endpoint uses for "the user is mutating
 *       a workspace artifact."
 *     - Returns `{ imageId, gcsPath, mimeType, sizeBytes, widthPx,
 *       heightPx }` for the client to embed in an `image` canvas
 *       block's `data` shape.
 *
 *   GET /api/images/:imageId
 *     - Streams bytes from GCS with `Content-Type` (echoed from the
 *       row) + a one-day immutable cache header. Image bytes never
 *       change for a given `imageId` — analyst edits create a new
 *       row, so caching forever-immutable is safe.
 *     - Authorization: workspace-scoped. The handler reads the
 *       image's workspace_id and runs the standard
 *       requireWorkspaceAccess check; non-members see 404 to avoid
 *       leaking image-id existence.
 *
 * Why a parallel surface to /documents (instead of folding into it):
 * see the schema.ts header on `images`. Canvas-resident images have
 * none of the doc-tree machinery (soft-delete, recovery, OnlyOffice,
 * sidebar position). Folding them in would force every doc query to
 * filter them out and would leak canvas rows into the documents API.
 *
 * Out of scope for 37A:
 *   - Migrating Sprint-15 PDF-extract images to this proxy. Legacy
 *     blocks keep their signed-URL render path; only NEW blocks use
 *     this route.
 *   - GCS retention TTL for orphaned images (block deleted but row
 *     stays). Filed as a Sprint 36 follow-up cleanup ticket.
 */

// Sprint 37A — 10MB cap per locked spec. Mirrors the Sprint 36C
// per-attachment cap on multimodal Moe input, so analyst-mental-
// model is "10 MB is the image-attachment ceiling everywhere."
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

const ALLOWED_IMAGE_MIMES = new Set<ImageMimeType>(["image/png", "image/jpeg", "image/webp"]);

export default async function imageRoutes(fastify: FastifyInstance) {
  // Encapsulated within this plugin's scope: documentRoutes registers
  // its own multipart instance under its scope, and the two don't
  // collide because @fastify/multipart's decoration is scoped to the
  // sub-plugin, not the global instance.
  await fastify.register(multipart, {
    limits: { fileSize: MAX_IMAGE_BYTES },
  });

  const auth = { onRequest: [fastify.authenticate] };

  // POST /workspaces/:workspaceId/images/upload — multipart upload,
  // validate, GCS-write, insert row, return metadata.
  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/images/upload",
    auth,
    async (request, reply) => {
      const { workspaceId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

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

      // @fastify/multipart enforces the per-file ceiling via
      // limits.fileSize; this is a defense-in-depth check in case
      // someone bypasses the multipart layer with a bare buffer.
      if (buffer.length > MAX_IMAGE_BYTES) {
        return reply.status(400).send({ error: "image_exceeds_10mb_limit" });
      }
      if (buffer.length === 0) {
        return reply.status(400).send({ error: "image_is_empty" });
      }

      // Probe dimensions from magic bytes. If the bytes don't parse
      // as the claimed MIME we reject with 400 — better than storing
      // a malformed object that breaks render later.
      const probed = probeImageDimensions(buffer, mimetype as ImageMimeType);
      if (!probed) {
        return reply.status(400).send({ error: "image_dimension_probe_failed" });
      }

      const imageId = crypto.randomUUID();
      // GCS path uses the imageId as the object name so the row PK
      // and the GCS object are 1:1. Workspace-id segment scopes the
      // path so a misconfigured bucket lifecycle rule can be applied
      // per workspace if needed.
      const gcsPath = imageGcsPath(workspaceId, imageId, mimetype as ImageMimeType);

      await uploadImageBytesToGCS({ gcsPath, buffer, mimeType: mimetype });

      const created = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        // editor+ — uploading is a workspace mutation. viewers can
        // see images via the GET proxy but can't add new ones.
        const access = await requireWorkspaceAccess(tx, reply, workspaceId, userId, {
          minRole: "editor",
        });
        if (!access) return null;

        const [inserted] = await tx
          .insert(images)
          .values({
            id: imageId,
            workspaceId,
            gcsPath,
            mimeType: mimetype,
            sizeBytes: buffer.length,
            widthPx: probed.widthPx,
            heightPx: probed.heightPx,
            uploadedByUserId: userId,
          })
          .returning();

        return {
          imageId: inserted.id,
          gcsPath: inserted.gcsPath,
          mimeType: inserted.mimeType,
          sizeBytes: inserted.sizeBytes,
          widthPx: inserted.widthPx,
          heightPx: inserted.heightPx,
        };
      });
      if (!created) return;
      return reply.status(201).send(created);
    }
  );

  // GET /api/images/:imageId — proxy bytes from GCS with the row's
  // mime type. Authorization: workspace-scoped via the row's
  // `workspace_id`. The handler intentionally uses a single shared
  // path for "you don't have access" (404) to avoid leaking image-
  // id existence to outsiders.
  fastify.get<{ Params: { imageId: string } }>(
    "/api/images/:imageId",
    auth,
    async (request, reply) => {
      const { imageId } = request.params;
      const userId = request.authUser!.id;
      const orgId = request.authUser!.activeOrgId;

      // Lightweight UUID format check before hitting the DB. drizzle
      // would error on a malformed uuid; turning that into a clean
      // 400 is friendlier than the generic 500 the unhandled cast
      // throws produce.
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(imageId)) {
        return reply.status(400).send({ error: "invalid_image_id" });
      }

      const row = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
        // Pull the row first — RLS already filters by workspace
        // membership, so a non-member sees zero rows here.
        const [r] = await tx.select().from(images).where(eq(images.id, imageId)).limit(1);
        if (!r) return null;

        // Belt-and-braces: also run the explicit authz check so the
        // 404/403 split is consistent with the rest of the codebase
        // (RLS would have already filtered, but a future schema
        // change that breaks the policy would otherwise silently
        // open the route).
        const access = await requireWorkspaceAccess(tx, reply, r.workspaceId, userId);
        if (!access) return null;

        return r;
      });

      if (!row) {
        // requireWorkspaceAccess already sent the response on the
        // unauth path. If we got here with null and reply hasn't
        // been sent yet, the row truly doesn't exist.
        if (!reply.sent) reply.status(404).send({ error: "image_not_found" });
        return;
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
      // Image bytes for a given imageId never change (mutations
      // create a new row), so we can safely tell browsers + any
      // upstream cache to hold for a day with `immutable`.
      reply.header("Cache-Control", "public, max-age=86400, immutable");

      const stream = gcsFile.createReadStream();
      return reply.send(stream);
    }
  );

  // Keep the unused-import linter quiet for `and` if a future check
  // needs combined predicates — it's idiomatic in this file's siblings
  // and removing it now would cause re-add churn on the next iteration.
  void and;
}
