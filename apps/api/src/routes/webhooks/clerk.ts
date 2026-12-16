/**
 * Clerk webhook handler — Sprint 7.
 *
 * POST /webhooks/clerk — one endpoint for every Clerk event we
 * care about. Current handlers:
 *
 *   organization.created            — INSERT into orgs
 *   organization.updated            — UPDATE orgs row name + plan
 *   organization.deleted            — soft-delete orgs row (set deleted_at)
 *
 * The organization.* handlers write via `fastify.adminDb` (BYPASSRLS):
 * webhooks carry no user session to scope RLS from, and `orgs` is
 * FORCE-RLS'd (migration 0084) with no write policy for the runtime
 * role.
 *   organizationMembership.created  — upsert the org_memberships mirror row
 *   organizationMembership.updated  — role change (e.g. promote to org
 *                                     admin); routed through the same
 *                                     upsert as .created so it's idempotent
 *   organizationMembership.deleted  — remove the mirror row, and (K3) take
 *                                     the person out of every workspace of
 *                                     that company they don't own
 *   user.created                    — (K3, collaboration on) claim the
 *                                     places held for the new account's
 *                                     verified primary email
 *   user.deleted                    — mark + IMMEDIATELY erase the
 *                                     account (all personal data +
 *                                     content destroyed, row anonymised
 *                                     to a PII-free tombstone). See
 *                                     lib/erase-user.ts. DPDP-driven.
 *
 *   NOTE: `org_memberships` is an enumeration mirror only (list members +
 *   roles in a table). Console authorization keys off the verified Clerk
 *   JWT org-role claim, never off this mirror — so drift here was never a
 *   privilege-escalation hole. Do not gate authz on this table.
 *
 * User create/update events are NOT handled here. The Clerk JWT
 * itself drives user upsert via the `plugins/clerk-auth.ts` hot-
 * path (see the "no webhook for user creation" decision in the
 * Sprint-7 spec).
 *
 * Signature verification: every request carries three headers
 * Clerk / Svix use to sign webhook bodies:
 *   svix-id, svix-timestamp, svix-signature
 * We verify via the `svix` package using `CLERK_WEBHOOK_SECRET`.
 *
 * Idempotency: Clerk retries events on non-2xx. All handlers use
 * `ON CONFLICT DO NOTHING` / `ON CONFLICT DO UPDATE` so replays are
 * no-ops past the first successful apply. `organization.deleted`
 * and `user.deleted` are idempotent via `WHERE deleted_at IS NULL`.
 *
 * Routing note: the webhook endpoint must sit OUTSIDE the
 * `authenticate` hook because it's the remote Clerk service
 * POSTing, not a browser-held JWT. Signature verification is the
 * auth on this path.
 */

import { eq, and, isNull, sql } from "drizzle-orm";
import { Webhook } from "svix";
import type { FastifyInstance } from "fastify";
import { orgs, users, userLoginEvents, orgMemberships } from "../../db/schema.js";
import { eraseUser, eraseOrg } from "../../lib/erase-user.js";
import { isUniqueViolation } from "../../db/pg-error.js";
import { clerkLegalAcceptedAtToDate, recordLegalConsent } from "../../lib/legal-consent.js";
import { claimInvites, removeFromCompanyWorkspaces } from "../../lib/collab/people.js";
import { verifiedPrimaryFromWebhook } from "../../lib/collab/clerk-email.js";
import { publishRoomChange } from "../../lib/collab/canvas-live.js";
import { collabEnabled } from "../../moe-content/collab.js";

/**
 * Injectable dependencies for `handleClerkEvent`. The real erasure
 * engines are wired by default; unit tests pass spies so they can assert
 * the dispatch without a live database behind the multi-table teardown.
 */
export interface ClerkEventDeps {
  eraseUser: typeof eraseUser;
  eraseOrg: typeof eraseOrg;
}

const defaultDeps: ClerkEventDeps = { eraseUser, eraseOrg };

/* ── Event shape ─────────────────────────────────────────────── */

/**
 * Narrow type for the Clerk events we touch. Kept lightweight —
 * `@clerk/backend` ships full types but they're heavyweight and
 * change between SDK releases; pinning to what we actually read
 * avoids churn.
 */
type ClerkWebhookEvent =
  | {
      type: "organization.created" | "organization.updated";
      data: {
        id: string;
        name: string;
        slug?: string | null;
        created_by?: string | null;
        public_metadata?: Record<string, unknown> | null;
      };
    }
  | {
      type: "organization.deleted";
      data: { id: string; deleted?: boolean };
    }
  | {
      type:
        | "organizationMembership.created"
        | "organizationMembership.updated"
        | "organizationMembership.deleted";
      data: {
        id: string;
        organization: { id: string };
        public_user_data: { user_id: string };
        // Clerk org role, e.g. "org:admin" / "org:member" (or a custom
        // role). Present on membership.created/updated; we normalise it.
        role?: string | null;
      };
    }
  | {
      // Launch blocker 3: only `legal_accepted_at` (epoch millis, null
      // when the Clerk consent box is off) is read; the users row itself
      // is still made by the auth plugin's lazy upsert.
      type: "user.created";
      data: {
        id: string;
        legal_accepted_at?: number | null;
        email_addresses?: Array<{
          id: string;
          email_address: string;
          verification?: { status?: string | null } | null;
        }> | null;
        primary_email_address_id?: string | null;
      };
    }
  | {
      type: "user.updated";
      data: {
        id: string;
        legal_accepted_at?: number | null;
        email_addresses?: Array<{
          id: string;
          email_address: string;
          verification?: { status?: string | null } | null;
        }> | null;
        primary_email_address_id?: string | null;
        first_name?: string | null;
        last_name?: string | null;
        image_url?: string | null;
        profile_image_url?: string | null;
      };
    }
  | {
      type: "user.deleted";
      data: { id: string; deleted?: boolean };
    }
  | {
      type: "session.created";
      // Clerk Session resource — `id` is the session id (idempotency key),
      // `user_id` the Clerk subject, `created_at` epoch millis.
      data: { id: string; user_id: string; created_at?: number };
    }
  | { type: string; data: Record<string, unknown> };

/* ── Plan / personal heuristic ───────────────────────────────── */

/**
 * Decide whether a Clerk org is the user's personal account.
 * Clerk's dashboard lets us tag orgs with metadata; the convention
 * we've adopted is `public_metadata.is_personal === true`. Slug-
 * prefix fallback (`personal_`) covers orgs created before the
 * metadata convention was wired.
 */
function inferIsPersonal(data: {
  slug?: string | null;
  public_metadata?: Record<string, unknown> | null;
}): boolean {
  const meta = data.public_metadata ?? {};
  if (meta["is_personal"] === true) return true;
  if (typeof data.slug === "string" && data.slug.startsWith("personal_")) return true;
  return false;
}

/**
 * Read a plan string off the org's public metadata. Defaults to
 * "individual" for personal orgs and "team" for shared orgs.
 */
function inferPlan(data: {
  slug?: string | null;
  public_metadata?: Record<string, unknown> | null;
}): string {
  const meta = data.public_metadata ?? {};
  const metaPlan = meta["plan"];
  if (typeof metaPlan === "string" && metaPlan.length > 0) return metaPlan;
  return inferIsPersonal(data) ? "individual" : "team";
}

/* ── Route registration ──────────────────────────────────────── */

/**
 * Cohort email_confirmed (migration 0150): copy Clerk's verification status of the primary email onto the users row.
 * A payload without addresses changes nothing; a row not made yet is a no-op (the auth plugin records it on the
 * account's first request).
 */
async function syncEmailVerified(
  fastify: FastifyInstance,
  data: {
    id: string;
    email_addresses?: Array<{
      id: string;
      email_address: string;
      verification?: { status?: string | null } | null;
    }> | null;
    primary_email_address_id?: string | null;
  }
): Promise<void> {
  if (!data.email_addresses?.length || !data.primary_email_address_id) return;
  await fastify.db
    .update(users)
    .set({ emailVerified: verifiedPrimaryFromWebhook(data) !== null })
    .where(and(eq(users.clerkUserId, data.id), isNull(users.deletedAt)));
}

export default async function clerkWebhookRoutes(fastify: FastifyInstance) {
  fastify.post(
    "/webhooks/clerk",
    {
      // Disable the rate limiter on this path — Clerk retries on
      // 429 which would amplify transient failures. The signature
      // check is the real access control.
      config: { rateLimit: false },
    },
    async (request, reply) => {
      const secret = process.env.CLERK_WEBHOOK_SECRET;
      if (!secret) {
        fastify.log.error("CLERK_WEBHOOK_SECRET not set — rejecting webhook");
        return reply.status(503).send({ error: "webhook_not_configured" });
      }

      const svixId = request.headers["svix-id"];
      const svixTimestamp = request.headers["svix-timestamp"];
      const svixSignature = request.headers["svix-signature"];
      if (
        typeof svixId !== "string" ||
        typeof svixTimestamp !== "string" ||
        typeof svixSignature !== "string"
      ) {
        return reply.status(401).send({ error: "missing_signature_headers" });
      }

      // `request.body` is already a parsed object by the time we
      // get here (Fastify auto-parses JSON). Svix requires the raw
      // bytes the sender signed, so we re-serialise. This is safe
      // because JSON.stringify is a deterministic round-trip for
      // Clerk's emitted payloads (they don't carry signed numbers
      // or key-order sensitivity).
      const rawBody = JSON.stringify(request.body);
      const wh = new Webhook(secret);

      let event: ClerkWebhookEvent;
      try {
        event = wh.verify(rawBody, {
          "svix-id": svixId,
          "svix-timestamp": svixTimestamp,
          "svix-signature": svixSignature,
        }) as ClerkWebhookEvent;
      } catch (err) {
        fastify.log.warn({ err, svixId }, "clerk webhook signature invalid");
        return reply.status(401).send({ error: "invalid_signature" });
      }

      try {
        await handleClerkEvent(fastify, event);
      } catch (err) {
        fastify.log.error({ err, type: event.type }, "clerk webhook handler failed");
        // Return 500 so Clerk retries; transient DB errors recover.
        return reply.status(500).send({ error: "handler_failed" });
      }

      return reply.send({ ok: true });
    }
  );
}

/**
 * Dispatch a verified event to its handler. Extracted so unit
 * tests can drive handlers directly without going through the
 * Svix verify path.
 */
export async function handleClerkEvent(
  fastify: FastifyInstance,
  event: ClerkWebhookEvent,
  deps: Partial<ClerkEventDeps> = {}
): Promise<void> {
  const { eraseUser, eraseOrg } = { ...defaultDeps, ...deps };
  switch (event.type) {
    case "organization.created": {
      const data = event.data as {
        id: string;
        name: string;
        slug?: string | null;
        public_metadata?: Record<string, unknown> | null;
      };
      // adminDb (BYPASSRLS): webhooks are signature-authenticated with
      // no user session, and `orgs` is FORCE-RLS'd (0084) with no write
      // policy for the runtime role.
      await fastify.adminDb
        .insert(orgs)
        .values({
          clerkOrgId: data.id,
          name: data.name,
          plan: inferPlan(data),
          isPersonal: inferIsPersonal(data),
        })
        // Idempotent on replay — the unique index on clerk_org_id
        // catches duplicate inserts. A real row is never overwritten on
        // create (update is a separate event), but the auth plugin's
        // first-request PLACEHOLDER (`resolveActiveOrgId`: name = the
        // Clerk id, schema-default plan and is_personal=false) is filled
        // in here. It usually wins the race with this webhook, and
        // leaving it meant a personal workspace stayed "a company"
        // forever (launch A-N5) and orgs kept their raw `org_…` names.
        .onConflictDoUpdate({
          target: orgs.clerkOrgId,
          set: {
            name: data.name,
            plan: inferPlan(data),
            isPersonal: inferIsPersonal(data),
            updatedAt: new Date(),
          },
          setWhere: sql`${orgs.name} = ${orgs.clerkOrgId}`,
        });
      return;
    }

    case "organization.updated": {
      const data = event.data as {
        id: string;
        name: string;
        slug?: string | null;
        public_metadata?: Record<string, unknown> | null;
      };
      // A personal org is never turned back into a company here (11 Nov). Clerk's metadata is what marks an org
      // personal, and an update without it (a rename of an org we marked personal in our own rows, before its
      // metadata was written) used to make a solo analyst "a company" again: offered a company balance, and given a
      // second one. Only `is_personal: true` is written; a real company is made on purpose, never by this event.
      await fastify.adminDb
        .update(orgs)
        .set({
          name: data.name,
          plan: inferPlan(data),
          ...(inferIsPersonal(data) ? { isPersonal: true } : {}),
          updatedAt: new Date(),
        })
        .where(eq(orgs.clerkOrgId, data.id));
      return;
    }

    case "organization.deleted": {
      const data = event.data as { id: string };
      // Full org erasure: tear down every workspace under the org (any
      // member) + content + stored files, and scrub the orgs row to a
      // PII-free soft-deleted shell (retained so historical financial
      // FKs stay valid). Runs on adminDb (BYPASSRLS) — orgs + workspaces
      // + knowledge tables are FORCE-RLS'd and there's no user session.
      // A throw bubbles to a 500 → Clerk retries; eraseOrg is idempotent.
      const result = await eraseOrg(fastify.adminDb, data.id);
      fastify.log.info(
        {
          event: "org_erased",
          source: "webhook",
          clerkOrgId: data.id,
          orgId: result.orgId,
          found: result.found,
          workspacesDeleted: result.workspacesDeleted,
          tombstoned: result.tombstoned,
        },
        "org_erasure_completed"
      );
      return;
    }

    case "organizationMembership.created":
    case "organizationMembership.updated":
    case "organizationMembership.deleted": {
      const data = event.data as {
        id: string;
        organization: { id: string };
        public_user_data: { user_id: string };
        role?: string | null;
      };
      // Persist the membership mirror (migration 0104). Resolve the Clerk
      // org + user ids to our internal ids first; writes run on adminDb
      // (BYPASSRLS) because org_memberships is FORCE-RLS'd and the webhook
      // carries no user session.
      const [orgRow] = await fastify.adminDb
        .select({ id: orgs.id })
        .from(orgs)
        .where(eq(orgs.clerkOrgId, data.organization.id))
        .limit(1);
      const [userRow] = await fastify.adminDb
        .select({ id: users.id })
        .from(users)
        .where(eq(users.clerkUserId, data.public_user_data.user_id))
        .limit(1);

      // The org (organization.created webhook) or the user (first-login
      // lazy upsert) may not be materialised yet when this lands —
      // membership events can race ahead of both. Skip-with-log rather
      // than 500-looping Clerk's retries: the mirror is reconciled by the
      // out-of-band Clerk backfill, and a later membership event
      // re-materialises the row. Same posture as session.created below.
      if (!orgRow || !userRow) {
        fastify.log.info(
          {
            event: event.type,
            clerkOrgId: data.organization.id,
            clerkUserId: data.public_user_data.user_id,
            orgFound: Boolean(orgRow),
            userFound: Boolean(userRow),
          },
          "clerk org membership: org or user not materialised yet — skipping mirror write"
        );
        return;
      }

      if (event.type === "organizationMembership.deleted") {
        // Remove the mirror row. Idempotent: a replay (or a delete for a
        // membership we never recorded) simply deletes nothing.
        await fastify.adminDb
          .delete(orgMemberships)
          .where(and(eq(orgMemberships.orgId, orgRow.id), eq(orgMemberships.userId, userRow.id)));
        fastify.log.info(
          { event: event.type, orgId: orgRow.id, userId: userRow.id },
          "org_membership_removed"
        );
        // K3 — leaving the company: out of its workspaces they don't own. Runs whatever the collaboration switch,
        // since it only ever takes access away. Idempotent: a replay finds nothing left to remove.
        const removed = await removeFromCompanyWorkspaces(fastify.adminDb, {
          orgId: orgRow.id,
          userId: userRow.id,
        });
        if (removed)
          fastify.log.info(
            { event: event.type, orgId: orgRow.id, userId: userRow.id, workspaces: removed },
            "people: removed from the company's workspaces"
          );
        return;
      }

      // created / updated — upsert on the (org, user) natural key so a
      // Clerk retry (fresh svix-id, same membership) is a no-op past the
      // first apply, and a role change (.updated) refreshes the mirrored
      // role in place. Clerk roles arrive as "org:admin" / "org:member";
      // strip the prefix, default "member".
      const role = (data.role ?? "").replace(/^org:/, "") || "member";
      await fastify.adminDb
        .insert(orgMemberships)
        .values({
          orgId: orgRow.id,
          userId: userRow.id,
          role,
          clerkMembershipId: data.id,
        })
        .onConflictDoUpdate({
          target: [orgMemberships.orgId, orgMemberships.userId],
          set: { role, clerkMembershipId: data.id, updatedAt: new Date() },
        });
      fastify.log.info(
        { event: event.type, orgId: orgRow.id, userId: userRow.id, role },
        "org_membership_upserted"
      );
      return;
    }

    case "user.created": {
      // Sign-up consent (launch blocker 3). Fills legal_accepted_at on a
      // users row that already exists and has none. If the row is not
      // there yet, the auth plugin reads the same value from Clerk on the
      // account's first request, so skipping is safe. Idempotent.
      const data = event.data as Extract<ClerkWebhookEvent, { type: "user.created" }>["data"];
      await recordLegalConsent(
        fastify.db,
        { clerkUserId: data.id },
        clerkLegalAcceptedAtToDate(data.legal_accepted_at)
      );
      await syncEmailVerified(fastify, data);
      // K3 — claim the places held for this account's verified primary email. The users row usually doesn't exist
      // yet (the auth plugin makes it on the first request); then the first workspace-list load claims instead.
      if (collabEnabled() === 1) {
        const verifiedEmail = verifiedPrimaryFromWebhook(data);
        const [userRow] = verifiedEmail
          ? await fastify.adminDb
              .select({ id: users.id })
              .from(users)
              .where(eq(users.clerkUserId, data.id))
              .limit(1)
          : [];
        if (verifiedEmail && userRow) {
          const joined = await claimInvites(fastify.adminDb, { userId: userRow.id, verifiedEmail });
          if (joined.length)
            fastify.log.info(
              { event: event.type, userId: userRow.id, workspaceIds: joined },
              "people: invites claimed"
            );
          // S3: everyone in those workspaces reads People again.
          for (const workspaceId of joined)
            publishRoomChange(fastify, workspaceId, userRow.id, "people");
        }
      }
      return;
    }

    case "user.updated": {
      const data = event.data as {
        id: string;
        legal_accepted_at?: number | null;
        email_addresses?: Array<{
          id: string;
          email_address: string;
          verification?: { status?: string | null } | null;
        }> | null;
        primary_email_address_id?: string | null;
        first_name?: string | null;
        last_name?: string | null;
        image_url?: string | null;
        profile_image_url?: string | null;
      };
      // Sync Clerk-side profile edits (name / primary email / avatar)
      // into our users row. Clerk is the system of record for identity;
      // our row is a cache that would otherwise freeze at first-login
      // values — the login lazy-upsert only writes on INSERT, and there
      // was previously no user.updated handler at all. Guard on
      // deleted_at IS NULL so we never write PII back onto a tombstoned
      // or pending-erasure account.
      const emails = data.email_addresses ?? [];
      const primaryEmail =
        emails.find((e) => e.id === data.primary_email_address_id)?.email_address ??
        emails[0]?.email_address;
      const derivedName = [data.first_name, data.last_name]
        .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
        .join(" ")
        .trim();
      const avatar = data.image_url ?? data.profile_image_url ?? null;

      // Sign-up consent backstop (launch blocker 3): fills only an empty
      // record, never overwrites one.
      await recordLegalConsent(
        fastify.db,
        { clerkUserId: data.id },
        clerkLegalAcceptedAtToDate(data.legal_accepted_at)
      );
      await syncEmailVerified(fastify, data);

      const set: Partial<{ email: string; name: string; avatarUrl: string; updatedAt: Date }> = {
        updatedAt: new Date(),
      };
      if (primaryEmail) set.email = primaryEmail;
      if (derivedName) set.name = derivedName;
      if (avatar) set.avatarUrl = avatar;
      // Nothing syncable in this payload → skip (an updatedAt-only bump
      // is not worth a write).
      if (set.email === undefined && set.name === undefined && set.avatarUrl === undefined) {
        return;
      }

      try {
        await fastify.db
          .update(users)
          .set(set)
          .where(and(eq(users.clerkUserId, data.id), isNull(users.deletedAt)));
      } catch (err) {
        // A primary-email change can collide with another row's email
        // (e.g. a stale pre-Clerk record). Clerk enforces email
        // uniqueness on its side, so this is rare; log-and-skip rather
        // than 500-looping Clerk's retries forever — a stale local email
        // is a data-freshness nuisance, not a correctness failure.
        if (isUniqueViolation(err, "users_email_unique")) {
          fastify.log.warn(
            { event: "user.updated", clerkUserId: data.id },
            "user.updated email collides with an existing row — skipping profile sync"
          );
          return;
        }
        throw err;
      }
      return;
    }

    case "user.deleted": {
      const data = event.data as { id: string };
      // Resolve the Clerk subject to our internal user id. After a
      // successful erasure the row's clerk_user_id is rewritten to a
      // `deleted_<id>` tombstone value, so a replayed event no longer
      // matches here → this lookup returning empty IS the idempotent
      // no-op for "already erased."
      const rows = await fastify.db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.clerkUserId, data.id))
        .limit(1);
      if (rows.length === 0) {
        fastify.log.info(
          { event: "user.deleted", clerkUserId: data.id },
          "clerk user.deleted: no matching user (already erased or never provisioned)"
        );
        return;
      }
      const userId = rows[0].id;

      // Mark for erasure + revoke access immediately. Committed on its
      // own so that even if the erasure below fails mid-flight, the row
      // stays flagged for the daily reconciliation cron to finish.
      await fastify.db
        .update(users)
        .set({ deletedAt: new Date() })
        .where(and(eq(users.id, userId), isNull(users.deletedAt)));

      // Immediate, synchronous erasure (Joshua's choice over a grace
      // window). Runs on adminDb (BYPASSRLS) because it deletes across
      // every tenant + the RLS-FORCED knowledge tables. A throw here
      // bubbles to the route's 500 → Clerk retries; eraseUser is
      // idempotent so the retry is safe.
      const result = await eraseUser(fastify.adminDb, userId);
      fastify.log.info(
        {
          event: "user_erased",
          source: "webhook",
          userId,
          workspacesDeleted: result.workspacesDeleted,
          workspacesReassigned: result.workspacesReassigned,
          personalOrgsDeleted: result.personalOrgsDeleted,
          tombstoned: result.tombstoned,
          alreadyErased: result.alreadyErased,
        },
        "user_erasure_completed"
      );
      return;
    }

    case "session.created": {
      const data = event.data as { id: string; user_id: string; created_at?: number };
      // Sprint 4 / item C — the admin Users-health "logins" signal.
      // Resolve the Clerk subject to our internal user id; a miss (not
      // yet provisioned, or erased) is a silent no-op rather than an
      // error — session.created can arrive before the auth-plugin lazy
      // upsert has run for a brand-new signup.
      const rows = await fastify.adminDb
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.clerkUserId, data.user_id), isNull(users.deletedAt)))
        .limit(1);
      if (rows.length === 0) {
        fastify.log.info(
          { event: "session.created", clerkUserId: data.user_id },
          "clerk session.created: no matching user yet — skipping"
        );
        return;
      }
      await fastify.adminDb
        .insert(userLoginEvents)
        .values({
          userId: rows[0].id,
          clerkSessionId: data.id,
          occurredAt: data.created_at ? new Date(data.created_at) : new Date(),
        })
        // Idempotent on replay — clerk_session_id is unique.
        .onConflictDoNothing({ target: userLoginEvents.clerkSessionId });
      return;
    }

    default:
      fastify.log.info({ type: event.type }, "clerk webhook: ignored event type");
  }
}
