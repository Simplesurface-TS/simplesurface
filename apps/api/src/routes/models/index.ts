/**
 * Fastify plugin - GET /api/models.
 *
 * Model governance (2026-08-13 CEO ruling) — Moe's own model is admin-set,
 * not user-chosen, so this is no longer a "chat model selector" source. It
 * returns the admin-approved catalog (enabled + user-visible in
 * moe_models) for the ONE thing users still pick a model for: assigning a
 * model to a Studio Agent. The public landing model list uses the same
 * catalog helper and response shape, so the two surfaces cannot drift.
 */

import type { FastifyInstance } from "fastify";
import { listUserVisibleModels } from "../../lib/public-catalog.js";

export default async function modelsRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get("/api/models", async (_request, reply) => {
    return reply.send({ models: await listUserVisibleModels(fastify) });
  });
}
