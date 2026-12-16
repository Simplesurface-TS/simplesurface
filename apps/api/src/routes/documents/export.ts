/**
 * Word file and PDF from a simple.doc.
 *
 *   POST /documents/:docId/export/docx   make a Word file from this simple.doc. An editor or owner gets it saved as a
 *                                        new document in the same workspace: { documentId, fileName, note? }. A
 *                                        viewer gets the file itself as a download, and nothing is added to the
 *                                        workspace (K2: a viewer can't add files).
 *   GET  /documents/:docId/download/docx the simpledoc's Download (its row menu, its editor's toolbar): the same Word
 *                                        file, as an attachment, nothing saved. Any member, as a deck's download.
 *   GET  /documents/:docId/download/pdf  that Word file printed as a PDF by the Document Server (lib/simpledoc-pdf.ts);
 *                                        503 { error: "export_unavailable", message } when it can't be made now,
 *                                        never a broken file.
 *
 * The simple.doc is read as Markdown (with its block ids, so a chart finds its table), written by the Word writer
 * (moe-next/writers/docx.ts) and stored through the file store (GCS when deployed, a local folder in local dev) the
 * same way the slide maker stores its PowerPoint. Pictures in the report are read from the workspace's own images
 * (lib/report-images.ts) and embedded. It costs no credits: no model is called. Anyone who can read the
 * document can make the file; only someone who can edit the workspace gets it saved there.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, eq, isNull } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { docToMarkdown, printableSources, type SimpleDocJSON } from "@simplesurface/simpledoc";
import { documents, simpleDocs } from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";
import { requireWorkspaceAccess } from "../../lib/authz.js";
import { putFile } from "../../lib/file-store.js";
import { imageWidthsOf, reportImageReader, withDisplayWidths } from "../../lib/report-images.js";
import { docxToPdf } from "../../lib/simpledoc-pdf.js";
import { writerFor } from "../../moe-next/writers/index.js";
import { attachmentHeader } from "../../simpleslides/export-pdf.js";
import { noteUserFirst } from "../../lib/user-firsts.js";

type DocParams = { Params: { docId: string } };

/** A download makes a file (the PDF through the Document Server): a few a minute per person is plenty, as for a deck. */
const DOWNLOAD_LIMIT = { max: 10, timeWindow: "1 minute" } as const;
const PDF_UNAVAILABLE = "The PDF couldn't be made just now. Try again in a minute.";

export default async function documentExportRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  async function loadSimpleDoc(request: FastifyRequest<DocParams>, reply: FastifyReply) {
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;
    return withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const [doc] = await tx
        .select({
          id: documents.id,
          workspaceId: documents.workspaceId,
          title: documents.title,
          format: documents.format,
        })
        .from(documents)
        .where(and(eq(documents.id, request.params.docId), isNull(documents.deletedAt)))
        .limit(1);
      if (!doc) {
        reply.status(404).send({ error: "document_not_found" });
        return null;
      }
      const access = await requireWorkspaceAccess(tx, reply, doc.workspaceId, userId, {
        minRole: "viewer",
      });
      if (!access) return null;
      if (doc.format !== "simpledoc") {
        reply.status(400).send({
          error: "not_a_simple_doc",
          message: "DOCX files are made from simpledocs.",
        });
        return null;
      }
      const [body] = await tx
        .select({ contentJson: simpleDocs.contentJson })
        .from(simpleDocs)
        .where(eq(simpleDocs.documentId, doc.id))
        .limit(1);
      return {
        ...doc,
        role: access.role,
        contentJson: (body?.contentJson ?? null) as SimpleDocJSON | null,
      };
    });
  }

  /** The simpledoc's Word file (its citations and its Sources list as written), or null with the refusal sent. */
  async function wordFile(
    request: FastifyRequest<DocParams>,
    reply: FastifyReply,
    doc: NonNullable<Awaited<ReturnType<typeof loadSimpleDoc>>>
  ) {
    const markdown = doc.contentJson
      ? docToMarkdown(printableSources(doc.contentJson), { ids: true }).trim()
      : "";
    if (!markdown) {
      reply.status(422).send({
        error: "document_empty",
        message: "This simpledoc is empty, so there is nothing to put in a DOCX file.",
      });
      return null;
    }
    // Pictures are read under the person's own access; one that cannot be read gets a line in its place.
    const readImage = withDisplayWidths(
      reportImageReader(fastify.db, {
        userId: request.authUser!.id,
        orgId: request.authUser!.activeOrgId,
      }),
      doc.contentJson ? imageWidthsOf(doc.contentJson) : new Map()
    );
    const made = await writerFor("docx")({ title: doc.title, markdown, readImage });
    if (!made.ok) {
      reply.status(422).send({ error: "export_failed", message: made.reason });
      return null;
    }
    return made;
  }

  fastify.get<DocParams>(
    "/documents/:docId/download/docx",
    { config: { rateLimit: DOWNLOAD_LIMIT } },
    async (request, reply) => {
      const doc = await loadSimpleDoc(request, reply);
      if (!doc) return;
      const made = await wordFile(request, reply, doc);
      if (!made) return;
      noteUserFirst(fastify.db, request.log, request.authUser!.id, "export");
      return reply
        .header("content-type", made.mimeType)
        .header("content-disposition", attachmentHeader(made.fileName))
        .header("cache-control", "private, no-store")
        .send(Buffer.from(made.bytes));
    }
  );

  fastify.get<DocParams>(
    "/documents/:docId/download/pdf",
    { config: { rateLimit: DOWNLOAD_LIMIT } },
    async (request, reply) => {
      const doc = await loadSimpleDoc(request, reply);
      if (!doc) return;
      const made = await wordFile(request, reply, doc);
      if (!made) return;
      let pdf: Buffer;
      try {
        pdf = await docxToPdf(doc.workspaceId, Buffer.from(made.bytes), made.fileName);
      } catch (err) {
        request.log.warn({ err, docId: doc.id }, "simpledoc pdf could not be made");
        return reply.status(503).send({ error: "export_unavailable", message: PDF_UNAVAILABLE });
      }
      noteUserFirst(fastify.db, request.log, request.authUser!.id, "export");
      return reply
        .header("content-type", "application/pdf")
        .header(
          "content-disposition",
          attachmentHeader(made.fileName.replace(/\.docx$/i, "") + ".pdf")
        )
        .header("cache-control", "private, no-store")
        .send(pdf);
    }
  );

  fastify.post<DocParams>("/documents/:docId/export/docx", async (request, reply) => {
    const doc = await loadSimpleDoc(request, reply);
    if (!doc) return;
    const made = await wordFile(request, reply, doc);
    if (!made) return;

    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;
    const bytes = Buffer.from(made.bytes);
    // Saved to the workspace or handed over as a download, it is the person's DOCX export (cohort first_export_at).
    noteUserFirst(fastify.db, request.log, userId, "export");
    // A viewer gets the download only: no stored copy, no new document in the workspace.
    if (doc.role === "viewer") {
      return reply
        .header("content-type", made.mimeType)
        .header(
          "content-disposition",
          `attachment; filename*=UTF-8''${encodeURIComponent(made.fileName)}`
        )
        .send(bytes);
    }
    const storagePath = `workspaces/${doc.workspaceId}/${Date.now()}-${made.fileName}`;
    try {
      await putFile(storagePath, bytes, made.mimeType);
    } catch (err) {
      fastify.log.error({ err, docId: doc.id }, "word export: saving the file failed");
      return reply.status(502).send({
        error: "export_save_failed",
        message: "The DOCX file was made but couldn't be saved. Try again.",
      });
    }
    const created = await withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const existing = await tx
        .select({ position: documents.position })
        .from(documents)
        .where(eq(documents.workspaceId, doc.workspaceId));
      const position = existing.length ? Math.max(...existing.map((e) => e.position)) + 1 : 0;
      const [row] = await tx
        .insert(documents)
        .values({
          workspaceId: doc.workspaceId,
          title: made.fileName,
          format: "docx",
          mimeType: made.mimeType,
          sizeBytes: bytes.length,
          storagePath,
          fileId: randomUUID(),
          uploadedBy: userId,
          position,
          version: 1,
          updatedBy: userId,
        })
        .returning({ id: documents.id });
      return row!;
    });
    return {
      documentId: created.id,
      fileName: made.fileName,
      ...(made.note ? { note: made.note } : {}),
    };
  });
}
