/**
 * POST /user/attribution — where a sign-up came from (23 Nov 2026).
 *
 * The browser keeps the campaign tags, the referring site's host and the landing path of a visitor's first page in
 * sessionStorage (apps/web/lib/signup-attribution.ts) and sends them here once, after the person has signed up.
 * Stored on their own users row (`signup_attribution`, migration 0145). Nothing reaches the server for a visitor who
 * never signs up.
 *
 * Stored once, for a new account only: the write lands only while the column is empty and the row is at most a day
 * old, so a later request can never replace the record, and someone signing back in with an old account is never
 * given one. Every value is cleaned by the shared cleaner (short plain strings, a bare host, a bare path).
 *
 * The same write sets `came_from` (share / library / direct) from the landing path, once (lib/user-firsts.ts).
 *
 * Answers `{ stored }`: true when this request wrote the record.
 */
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { cleanSignupAttribution } from "@simplesurface/shared";
import { users } from "../../db/schema.js";
import { cameFromLandingPath, markCameFrom } from "../../lib/user-firsts.js";

/** How long after the users row was made a record is still accepted. */
const SIGNUP_ATTRIBUTION_WINDOW_HOURS = 24;

export default async function userAttributionRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.post(
    "/user/attribution",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const body = request.body;
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return reply.status(400).send({ error: "invalid_request" });
      }
      const record = cleanSignupAttribution(body);
      if (!record) return reply.send({ stored: false });

      const userId = request.authUser!.id;
      const written = await fastify.db
        .update(users)
        .set({ signupAttribution: record })
        .where(
          and(
            eq(users.id, userId),
            isNull(users.signupAttribution),
            isNull(users.deletedAt),
            gt(
              users.createdAt,
              sql`now() - make_interval(hours => ${SIGNUP_ATTRIBUTION_WINDOW_HOURS})`
            )
          )
        )
        .returning({ id: users.id });

      const stored = written.length > 0;
      // Migration 0150: the cohort export's came_from, read from the same landing path (set once; a share copy may
      // have set it first).
      if (stored) await markCameFrom(fastify.db, userId, cameFromLandingPath(record.landingPath));
      if (stored) {
        request.log.info({ event: "signup_attribution_stored", userId }, "sign-up source stored");
      }
      return reply.send({ stored });
    }
  );
}
