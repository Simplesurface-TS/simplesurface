/**
 * Report review routes — see lib/report-review.ts for how a review runs.
 *
 *   GET  /documents/:docId/review/estimate  slides, how many get researched, credits and minutes
 *   POST /documents/:docId/review           start (or continue) a review; 202 with the state
 *   GET  /documents/:docId/review           the review's state and findings so far (the browser polls this)
 *   POST /documents/:docId/review/reply     the analyst replied to one of Moe's comments
 *
 * PowerPoint documents only. Reading a review needs workspace membership; starting one or replying (both spend
 * credits and change the deck) needs editor rights. Credits are gated like a Moe run: an enforced account out of
 * credits, or on an expired trial, is refused before anything is spent.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import crypto from "node:crypto";
import { z } from "zod";
import { and, eq, isNull } from "drizzle-orm";
import { documents } from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";
import { requireWorkspaceAccess } from "../../lib/authz.js";
import { standaloneCreditGate } from "../../lib/credits/standalone-gate.js";
import { resolvePayer } from "../../lib/credits/payer.js";
import {
  estimateCreditsForCost,
  getBillingPolicy,
  recordAndSettleStandaloneUsage,
} from "../../lib/credits/metered-usage.js";
import {
  downloadDeck,
  estimateReview,
  loadReview,
  markFindingsPosted,
  newReviewState,
  replyToComment,
  reviewConfigured,
  reviewableSlides,
  runReview,
} from "../../lib/report-review.js";
import { REVIEWER } from "../../moe-next/review.js";

const replyBody = z.object({
  slide: z.number().int().min(1).max(2000),
  comment: z.string().min(1).max(8000),
  reply: z.string().min(1).max(2000),
});

const markPostedBody = z.object({
  ids: z.array(z.string().min(1)).min(1).max(500),
});

type DocParams = { Params: { docId: string } };

/**
 * The slide review is retired and parked (Joshua, 22 Oct 2026), like its button (web doc-tabs.tsx SLIDE_REVIEW_ON).
 * While this is false none of these routes is mounted, so a direct call gets a 404 and can never start a billed
 * review. The code stays; set this (and the web's flag) to true to bring the review back.
 */
export const SLIDE_REVIEW_ON = false;

export default async function documentReviewRoutes(fastify: FastifyInstance) {
  if (!SLIDE_REVIEW_ON) return;
  fastify.addHook("onRequest", fastify.authenticate);

  /** The document, if the caller may use it and it is a saved PowerPoint; otherwise the reply is already sent. */
  async function loadDeckDocument(
    request: FastifyRequest<DocParams>,
    reply: FastifyReply,
    minRole: "viewer" | "editor"
  ) {
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;
    return withRLS(fastify.db, { userId, orgId }, async (tx) => {
      const [doc] = await tx
        .select({
          id: documents.id,
          workspaceId: documents.workspaceId,
          title: documents.title,
          format: documents.format,
          storagePath: documents.storagePath,
        })
        .from(documents)
        .where(and(eq(documents.id, request.params.docId), isNull(documents.deletedAt)))
        .limit(1);
      if (!doc) {
        reply.status(404).send({ error: "document_not_found" });
        return null;
      }
      const access = await requireWorkspaceAccess(tx, reply, doc.workspaceId, userId, { minRole });
      if (!access) return null;
      if (doc.format !== "pptx" || !doc.storagePath) {
        reply.status(400).send({
          error: "not_a_saved_presentation",
          message: "Slide review works on PPTX files that have been saved.",
        });
        return null;
      }
      return { ...doc, storagePath: doc.storagePath };
    });
  }

  fastify.get<DocParams>("/documents/:docId/review/estimate", async (request, reply) => {
    const doc = await loadDeckDocument(request, reply, "viewer");
    if (!doc) return;
    const slides = await downloadDeck(doc.storagePath);
    const toResearch = reviewableSlides(slides).length;
    const { usd, minutes } = estimateReview(toResearch);
    const policy = await getBillingPolicy(fastify.db);
    return {
      slides: slides.length,
      slidesToResearch: toResearch,
      credits: estimateCreditsForCost(usd, policy).credits,
      minutes,
      available: reviewConfigured(),
    };
  });

  fastify.get<DocParams>("/documents/:docId/review", async (request, reply) => {
    const doc = await loadDeckDocument(request, reply, "viewer");
    if (!doc) return;
    return { review: await loadReview(doc.workspaceId, doc.id) };
  });

  // The analyst's browser calls this right after it puts findings on the deck as comments, so a reload (or a second
  // tab) never re-posts one they deleted — see lib/report-review.ts markFindingsPosted for the concurrency handling.
  fastify.post<DocParams>("/documents/:docId/review/mark-posted", async (request, reply) => {
    const parsed = markPostedBody.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: "invalid_body" });
    const doc = await loadDeckDocument(request, reply, "editor");
    if (!doc) return;
    return { posted: await markFindingsPosted(doc.workspaceId, doc.id, parsed.data.ids) };
  });

  fastify.post<DocParams>("/documents/:docId/review", async (request, reply) => {
    const doc = await loadDeckDocument(request, reply, "editor");
    if (!doc) return;
    if (!reviewConfigured()) {
      return reply.status(503).send({
        error: "review_unavailable",
        message: "Slide review is not set up on this server yet.",
      });
    }
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;
    const previous = await loadReview(doc.workspaceId, doc.id);
    if (previous?.status === "running") {
      return reply.status(409).send({ error: "review_running", review: previous });
    }
    const slides = await downloadDeck(doc.storagePath);
    const state = newReviewState({
      documentId: doc.id,
      workspaceId: doc.workspaceId,
      userId,
      title: doc.title,
      slides,
      previous,
    });
    const remaining = state.toReview.filter((n) => !state.reviewed.includes(n)).length;
    const policy = await getBillingPolicy(fastify.db);
    const required = estimateCreditsForCost(estimateReview(remaining).usd, policy).credits;
    if (
      !(await standaloneCreditGate(
        fastify,
        reply,
        userId,
        orgId,
        required,
        request.authUser!.activeOrgRole,
        doc.workspaceId
      ))
    )
      return;

    // Not awaited: the review outlives this request and reports through its saved state.
    void runReview(fastify, { userId, orgId, slides, state });
    return reply.status(202).send({ review: state });
  });

  fastify.post<DocParams>("/documents/:docId/review/reply", async (request, reply) => {
    const parsed = replyBody.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: "invalid_body" });
    const doc = await loadDeckDocument(request, reply, "editor");
    if (!doc) return;
    if (!reviewConfigured()) return reply.status(503).send({ error: "review_unavailable" });
    const userId = request.authUser!.id;
    const orgId = request.authUser!.activeOrgId;
    if (
      !(await standaloneCreditGate(
        fastify,
        reply,
        userId,
        orgId,
        1,
        request.authUser!.activeOrgRole,
        doc.workspaceId
      ))
    )
      return;
    const slides = await downloadDeck(doc.storagePath);
    const result = await replyToComment({ slides, ...parsed.data });
    if (result.usd > 0) {
      try {
        // K6: the deck's workspace decides who pays (lib/credits/payer.ts).
        const payer = await resolvePayer(fastify, { userId, orgId }, doc.workspaceId);
        await payer.run((tx) =>
          recordAndSettleStandaloneUsage(
            tx,
            {
              idempotencyKey: `report_review_reply:${doc.id}:${crypto.randomUUID()}`,
              userId,
              orgId,
              workspaceId: doc.workspaceId,
              provider: "fireworks+exa",
              model: REVIEWER.model,
              tool: "report_review",
              operation: "moe_next.report_review_reply",
              units: { slide: parsed.data.slide, action: result.action },
              providerCostUsd: result.usd,
              action: "report_review_reply",
              description: `Slide review reply: ${doc.title}`,
              metadata: { documentId: doc.id },
            },
            { ensureAccount: fastify.ensureUserBillingAccount, payer }
          )
        );
      } catch (err) {
        request.log.error({ err, usd: result.usd }, "report review reply: settlement failed");
      }
    }
    return { action: result.action, reply: result.reply, edits: result.edits };
  });
}
