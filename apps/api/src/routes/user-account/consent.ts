/**
 * Consent before first use (review M4, launch blocker 3).
 *
 *   GET  /user/account/consent         is there a stored consent record?
 *   POST /user/account/consent/accept  record consent from our own step.
 *
 * GET, when nothing is stored yet, re-reads Clerk (the sign-up tick box
 * may have been recorded there after our first read failed, or before the
 * row existed) and stores what it finds. The web app shows its own
 * consent step whenever GET answers `accepted: false`, and nothing else
 * works until it is ticked.
 *
 * A Clerk outage must never lock anyone out: if Clerk can't be read the
 * answer is `accepted: true, degraded: true` with a logged warning, and
 * the next GET (the next app load) tries again and records on success.
 *
 * A record for an older edition (LEG1, 30 Oct 2026) answers
 * `accepted: false, updated: true` without asking Clerk (Clerk's tick is
 * for the edition of the person's sign-up), and the web shows the step as
 * an updated agreement. Ticking it replaces the record with the current
 * edition, so the next GET answers accepted.
 */
import { createClerkClient } from "@clerk/backend";
import { and, eq, isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { users } from "../../db/schema.js";
import {
  CURRENT_LEGAL_VERSION,
  clerkLegalAcceptedAtToDate,
  isCurrentLegalVersion,
  recordLegalConsent,
} from "../../lib/legal-consent.js";

export interface ConsentStatus {
  accepted: boolean;
  acceptedAt: string | null;
  version: string | null;
  /** True when Clerk could not be read and we failed open. */
  degraded?: boolean;
  /** True when the stored record is for an older edition: the step asks again, as an updated agreement. */
  updated?: boolean;
}

export interface ConsentRouteOptions {
  /**
   * Reads Clerk's `legal_accepted_at` for a Clerk user (null = no tick
   * recorded). Throws when Clerk can't be reached. Tests inject it.
   */
  clerkLegalLookup?: (clerkUserId: string) => Promise<Date | null>;
}

function defaultClerkLegalLookup(): ((clerkUserId: string) => Promise<Date | null>) | null {
  const secretKey = process.env.CLERK_SECRET_KEY;
  if (!secretKey) return null;
  return async (clerkUserId: string) => {
    const user = await createClerkClient({ secretKey }).users.getUser(clerkUserId);
    return clerkLegalAcceptedAtToDate(user.legalAcceptedAt);
  };
}

export default async function userConsentRoutes(
  fastify: FastifyInstance,
  opts: ConsentRouteOptions = {}
): Promise<void> {
  fastify.addHook("onRequest", fastify.authenticate);

  const lookup = opts.clerkLegalLookup ?? defaultClerkLegalLookup();

  const readStored = async (userId: string) => {
    const [row] = await fastify.db
      .select({ acceptedAt: users.legalAcceptedAt, version: users.legalVersion })
      .from(users)
      .where(and(eq(users.id, userId), isNull(users.deletedAt)))
      .limit(1);
    return row ?? null;
  };

  const accepted = (acceptedAt: Date, version: string | null): ConsentStatus => ({
    accepted: true,
    acceptedAt: acceptedAt.toISOString(),
    version,
  });

  fastify.get("/user/account/consent", async (request, reply) => {
    const { id: userId, clerkUserId } = request.authUser!;
    const stored = await readStored(userId);
    if (!stored) return reply.status(404).send({ error: "user_not_found" });
    if (stored.acceptedAt) {
      if (isCurrentLegalVersion(stored.version))
        return reply.send(accepted(stored.acceptedAt, stored.version));
      const body: ConsentStatus = {
        accepted: false,
        acceptedAt: stored.acceptedAt.toISOString(),
        version: stored.version,
        updated: true,
      };
      return reply.send(body);
    }

    // Nothing stored: retry the Clerk read and record what it holds.
    if (lookup) {
      let fromClerk: Date | null;
      try {
        fromClerk = await lookup(clerkUserId);
      } catch (err) {
        request.log.warn(
          { err, event: "legal_consent_check_degraded", userId },
          "consent check: Clerk unreachable; failing open, will retry on the next load"
        );
        const body: ConsentStatus = {
          accepted: true,
          acceptedAt: null,
          version: null,
          degraded: true,
        };
        return reply.send(body);
      }
      if (fromClerk) {
        await recordLegalConsent(fastify.db, { userId }, fromClerk);
        request.log.info(
          { event: "legal_consent_recorded", userId, source: "clerk_retry" },
          "sign-up consent recorded on retry"
        );
        return reply.send(accepted(fromClerk, CURRENT_LEGAL_VERSION));
      }
    }
    const body: ConsentStatus = { accepted: false, acceptedAt: null, version: null };
    return reply.send(body);
  });

  fastify.post("/user/account/consent/accept", async (request, reply) => {
    const userId = request.authUser!.id;
    await recordLegalConsent(fastify.db, { userId }, new Date(), { replaceOutdated: true });
    const stored = await readStored(userId);
    if (!stored?.acceptedAt) return reply.status(404).send({ error: "user_not_found" });
    // The write could not land (it never should): say not accepted, so the step stays up and says so.
    if (!isCurrentLegalVersion(stored.version)) {
      const body: ConsentStatus = {
        accepted: false,
        acceptedAt: stored.acceptedAt.toISOString(),
        version: stored.version,
        updated: true,
      };
      return reply.send(body);
    }
    request.log.info(
      { event: "legal_consent_recorded", userId, source: "consent_step" },
      "consent recorded from the consent step"
    );
    return reply.send(accepted(stored.acceptedAt, stored.version));
  });
}
