/**
 * POST /landing/request-access — soft beta-gate email capture.
 *
 * Public: no auth, no admin gate. During limited beta the marketing
 * apex routes visitors here (via `/request-access`) instead of direct
 * Clerk sign-up; this endpoint records the lead.
 *
 * Write boundary: `access_requests` is RLS deny-by-default (no policy),
 * so the runtime role (`fastify.db`) cannot insert. There is no user
 * context on this request — it's anonymous — so withRLS is not
 * applicable. We write via `fastify.adminDb` (BYPASSRLS), matching how
 * every other unauthenticated write in this codebase reaches a
 * deny-by-default table.
 *
 * Dedupe is soft: a repeated email returns success without inserting a
 * second row (onConflictDoNothing on a partial unique index, plus a
 * defensive pre-check), so the response never leaks whether an address
 * already requested access.
 *
 * Rate limiting is the existing global limiter — no per-route limiter
 * is added. This is a soft gate, not a hardened form.
 */

import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import { accessRequests } from "../../db/schema.js";

// Basic email shape — intentionally permissive (a soft gate, not an
// RFC-5322 validator). Trim + cap the optional name at 200 chars.
const bodySchema = z.object({
  email: z
    .string()
    .trim()
    .min(3)
    .max(320)
    .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/),
  name: z.string().trim().max(200).optional(),
  source: z.string().trim().max(64).optional(),
});

export default async function landingRequestAccessRoutes(fastify: FastifyInstance) {
  fastify.post("/landing/request-access", async (request, reply) => {
    const parsed = bodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: "invalid_request" });
    }

    const email = parsed.data.email.toLowerCase();
    const name = parsed.data.name && parsed.data.name.length > 0 ? parsed.data.name : null;
    const source = parsed.data.source && parsed.data.source.length > 0 ? parsed.data.source : null;

    // All DB access uses the BYPASSRLS admin handle: `access_requests`
    // is deny-by-default and this request is anonymous (no user
    // context for withRLS).

    // Soft dedupe pre-check: if the address already requested access,
    // return success without inserting — never leak existence.
    const [existing] = await fastify.adminDb
      .select({ id: accessRequests.id })
      .from(accessRequests)
      .where(eq(sql`lower(${accessRequests.email})`, email))
      .limit(1);

    if (!existing) {
      // onConflictDoNothing (no target → catches any unique violation,
      // i.e. the case-insensitive email index) is the race backstop if
      // two requests for the same address arrive concurrently.
      await fastify.adminDb
        .insert(accessRequests)
        .values({ email, name, source })
        .onConflictDoNothing();
    }

    return reply.status(201).send({ ok: true });
  });
}
