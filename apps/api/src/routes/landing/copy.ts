/**
 * GET /landing/copy — public marketing copy overrides.
 *
 * Returns the slug → body map for every published override on the
 * landing_copy table. The marketing landing's `<Copy>` component
 * reads from this endpoint at render time and falls back to a
 * hardcoded default for any slug not present in the response.
 *
 * Public: no auth, no admin gate. The landing surface is itself
 * public, so the copy that renders on it is too. The migration's
 * RLS policy (`USING (true)`) lets the runtime role read every
 * row without needing adminDb — no BYPASSRLS handle is used here,
 * which is the point of the policy split.
 *
 * Caching: the response carries a `cache-control` header that lets
 * Next.js's data-cache treat it as a one-minute resource. The
 * admin write path calls `revalidateTag('landing-copy')` on save
 * so edits land before the timer expires.
 */

import type { FastifyInstance } from "fastify";
import { landingCopy } from "../../db/schema.js";

export default async function landingCopyPublicRoutes(fastify: FastifyInstance) {
  fastify.get("/landing/copy", async (_request, reply) => {
    // Public-RLS SELECT — runtime role can read every row via the
    // landing_copy_public_read policy. No withRLS wrapper needed
    // because the policy is `USING (true)`.
    const rows = await fastify.db
      .select({ slug: landingCopy.slug, body: landingCopy.body })
      .from(landingCopy);

    const map: Record<string, string> = {};
    for (const r of rows) map[r.slug] = r.body;

    // Allow CDNs / Next data-cache to hold this for a minute; the
    // admin write path also calls revalidateTag('landing-copy') on
    // save so the staleness window is closed end-to-end.
    reply.header("cache-control", "public, max-age=60, stale-while-revalidate=300");
    return { copy: map };
  });
}
