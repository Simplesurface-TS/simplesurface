/**
 * Clerk auth — Sprint 7 replacement for the @fastify/jwt email/password plugin.
 *
 * Request lifecycle:
 *
 *   1. (dev only) If `NODE_ENV !== "production"` AND the request carries
 *      an `x-test-user-id` header, look up the user row and synthesize an
 *      AuthUser without touching Clerk. Used by the route-test harness.
 *      In production the header is silently ignored — the NODE_ENV gate
 *      is checked on every request, not at plugin-load time, so a future
 *      config change can't accidentally leave the bypass open.
 *
 *   2. (production) Verify the `Authorization: Bearer <jwt>` via
 *      `@clerk/backend`'s `verifyToken`. On success, lazy-upsert the
 *      users row keyed by the JWT's `sub`. Lazy-upsert uses a single
 *      `INSERT … ON CONFLICT (clerk_user_id) DO NOTHING RETURNING …`
 *      round-trip in the new-user case. The existing-user path needs
 *      one extra SELECT — acceptable at our scale.
 *
 *   3. If the JWT carries an `org_id` claim, resolve it to our
 *      `orgs.id`. If we don't have a row for it (the org.created
 *      webhook hasn't fired yet, or we're in a dev scenario), lazily
 *      create a placeholder row — the webhook will overwrite `name`
 *      and `plan` later. This removes a first-login race where a
 *      freshly-created org can't access its own workspaces.
 *
 *   4. Populate `request.authUser` with the resolved user + active
 *      org ids. Every route consumer reads from this shape:
 *
 *         request.authUser.id                — our users.id
 *         request.authUser.clerkUserId       — sub from Clerk JWT
 *         request.authUser.email
 *         request.authUser.displayName
 *         request.authUser.activeOrgId       — our orgs.id (or null)
 *         request.authUser.activeClerkOrgId  — sub-org id from JWT (or null)
 *         request.authUser.activeOrgRole     — org role from JWT, normalised (or null)
 *
 * The decorator name stays `fastify.authenticate` so route handlers
 * don't need to learn a new hook name; only the shape of the
 * request field changes.
 */

import fp from "fastify-plugin";
import { verifyToken, createClerkClient } from "@clerk/backend";
import { and, eq, gt, isNull, like, not } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { adminImpersonationSessions, orgs, users } from "../db/schema.js";
import type { Database } from "../db/index.js";
import { isUniqueViolation } from "../db/pg-error.js";
import { clerkLegalAcceptedAtToDate, recordLegalConsent } from "../lib/legal-consent.js";
import { alertFounder } from "../lib/founder-alerts.js";

/**
 * Sprint 10.1 addition — Clerk session tokens by default carry only
 * `sub`, `sid`, `iss`, `exp`, `iat` (see Clerk session-token spec).
 * They do NOT include `email` or `name` unless the instance has a
 * custom JWT template configured and the frontend calls
 * `getToken({ template: "…" })`. Our auth plugin historically
 * required `email` on the claim payload and hard-rejected with
 * `missing_email_claim` otherwise — which happens to be the shape
 * of every default Clerk session token.
 *
 * The fallback below fetches the user record from Clerk's backend
 * API on first request per user (keyed by `sub`), caches the email
 * / name for ten minutes, and feeds them into the lazy-upsert the
 * same way a JWT claim would. It only runs when (a) the secret key
 * is configured AND (b) the JWT itself lacks the email claims —
 * callers that configure a JWT template never pay the extra
 * round-trip.
 */
interface CachedClerkUser {
  email: string;
  name: string | null;
  /** When the person ticked Clerk's sign-up consent box (null when off). */
  legalAcceptedAt: Date | null;
  signUpMethod: string | null;
  emailVerified: boolean | null;
  fetchedAt: number;
}

/** What a Clerk user lookup gives the plugin (real or test override). */
export interface ClerkUserLookupResult {
  email: string;
  name: string | null;
  legalAcceptedAt?: Date | null;
  /** How the account signed up, for the founder's sign-up email: the first external account's provider, else "email". */
  signUpMethod?: string | null;
  /** Clerk's verification status of the primary email (migration 0151, the cohort export); null = unknown. */
  emailVerified?: boolean | null;
}
const CLERK_USER_CACHE_TTL_MS = 10 * 60_000;
const clerkUserCache = new Map<string, CachedClerkUser>();

/**
 * The shape every authenticated route handler sees on the request.
 * Intentionally minimal — org / workspace role resolution lives in
 * `lib/authz.ts` and is called explicitly where needed.
 */
export interface AuthUser {
  id: string;
  clerkUserId: string;
  email: string;
  displayName: string | null;
  activeOrgId: string | null;
  activeClerkOrgId: string | null;
  /**
   * The caller's role in the active org, normalised (the `org:` prefix
   * stripped) from the verified Clerk JWT — e.g. "admin" | "member".
   * Null/absent when there's no active org. Optional (rather than
   * required) so the ~20 test fixtures across the codebase that build
   * an `AuthUser` object literal without this field keep compiling —
   * every real request path sets it. Org-console authorization (PR2)
   * gates on THIS, never on the `org_memberships` mirror table.
   */
  activeOrgRole?: string | null;
}

/**
 * Sprint 19 PR 3 — when an admin is acting in impersonation mode,
 * `request.authUser` is the IMPERSONATED user (so every downstream
 * authz / RLS / workspace lookup runs in their identity) and
 * `request.impersonator` is the admin who opened the session. The
 * write-block below uses `impersonator` to gate non-GET requests.
 *
 * `sessionId` lets observers (skill-run completed handler, audit
 * surfaces) attribute work back to the specific impersonation row
 * — useful when an admin opens a session, does several reads, then
 * we want to render those reads grouped in the audit log.
 */
export interface ImpersonationContext {
  sessionId: string;
  impersonator: {
    id: string;
    email: string;
    displayName: string | null;
  };
}

declare module "fastify" {
  interface FastifyRequest {
    authUser?: AuthUser;
    impersonation?: ImpersonationContext;
  }
  interface FastifyInstance {
    authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

/* ── JWT claim shape we read from Clerk ──────────────────────── */

interface ClerkJwtClaims {
  sub: string;
  email?: string;
  email_address?: string;
  primary_email_address?: string;
  name?: string;
  given_name?: string;
  family_name?: string;
  /**
   * Clerk v1 session token shape: flat `org_id` claim.
   * Populated when the user has an active org selected in Clerk UI.
   */
  org_id?: string;
  /**
   * Clerk v1 session token shape: flat `org_role` claim, e.g.
   * "org:admin" / "org:member". Org-console authorization (PR2) keys
   * off this verified JWT claim — never off the `org_memberships`
   * mirror, which is enumeration-only.
   */
  org_role?: string;
  /**
   * Clerk v2 session token shape (`"v": 2`) — Sprint 10.1 discovery:
   * org claims are nested under `o` with short keys:
   *   o.id  — org id (equivalent to v1's `org_id`)
   *   o.rol — org role
   *   o.slg — org slug
   * Our `<instance>.clerk.accounts.dev` instance issues v2
   * tokens by default. The flat fallback above is kept for forward
   * compatibility with instances still on v1.
   */
  o?: { id?: string; rol?: string; slg?: string };
  /** Clerk-specific flags (unused here but documented for future work). */
  v?: number;
  [k: string]: unknown;
}

/* ── Lazy-upsert helpers ─────────────────────────────────────── */

/**
 * Sprint 33 (Clerk Prod cutover, take 2) — feature-detect the
 * postgres-js error shape for the `users_email_unique` constraint
 * violation. `isUniqueViolation` (db/pg-error) walks the `.cause`
 * chain so it matches whether the error is raw or wrapped by
 * drizzle-orm's `DrizzleQueryError` — the `.insert()` call below goes
 * through the query builder, which wraps, so a direct `err.code` read
 * would silently miss the 23505 and skip the re-link.
 */
function isEmailUniqueViolation(err: unknown): boolean {
  return isUniqueViolation(err, "users_email_unique");
}

/**
 * Create-or-fetch a `users` row keyed by clerk_user_id. Single
 * round-trip on the create path: the INSERT … ON CONFLICT DO NOTHING
 * RETURNING returns exactly one row if the row was newly inserted,
 * or zero rows if the row already existed. On zero rows we issue a
 * follow-up SELECT. Steady-state is therefore one extra round-trip
 * per authenticated request; a request-scoped cache could remove
 * even that if perf becomes an issue (not expected at our scale).
 */
export async function upsertUserFromClerk(
  db: Database,
  input: { clerkUserId: string; email: string; displayName: string | null }
): Promise<{ id: string; clerkUserId: string; email: string; name: string; created: boolean }> {
  // `name` in the users table is NOT NULL; fall back to the email
  // local-part so first-login succeeds even when the JWT lacks a
  // `name` claim. The webhook-driven update path can refine this
  // later via `users.updated` (not wired in Sprint 7).
  const nameValue = input.displayName ?? input.email.split("@")[0];

  // Sprint 33 (Clerk Prod cutover, take 2) — wrap the INSERT in
  // try/catch. The previous fix (PR #122) added a fall-through
  // SELECT-by-email + UPDATE block AFTER this insert, but it was
  // structurally unreachable: when the INSERT trips the
  // `users_email_unique` constraint, postgres-js throws synchronously
  // and the throw escapes `upsertUserFromClerk` before any of the
  // fall-through code can run. The Path A direct-DB SQL fix unblocked
  // production today; this try/catch is the durable fix for any
  // future cutover that re-issues clerk_user_id values for existing
  // emails.
  //
  // Security: Clerk verifies email ownership at sign-up before
  // emitting a JWT, so an attacker cannot reach this path with an
  // email they don't control. The re-link is therefore safe — it is
  // semantically the SAME user authenticating from a new identity
  // provider.
  let inserted: Array<{ id: string; clerkUserId: string; email: string; name: string }>;
  try {
    inserted = await db
      .insert(users)
      .values({
        email: input.email,
        name: nameValue,
        clerkUserId: input.clerkUserId,
      })
      .onConflictDoNothing({ target: users.clerkUserId })
      .returning({
        id: users.id,
        clerkUserId: users.clerkUserId,
        email: users.email,
        name: users.name,
      });
  } catch (err) {
    if (!isEmailUniqueViolation(err)) throw err;
    // Email is already taken by a row with a different
    // clerk_user_id. This is the Clerk Dev → Prod cutover shape
    // (same human, fresh identity provider). Re-link the existing
    // row to the new clerk_user_id.
    const relinked = await db
      .update(users)
      .set({ clerkUserId: input.clerkUserId, name: nameValue })
      // Never re-link a seeded system row (clerk_user_id "system..."): those
      // are admins nobody signs in as, and their emails are in the migrations.
      .where(and(eq(users.email, input.email), not(like(users.clerkUserId, "system%"))))
      .returning({
        id: users.id,
        clerkUserId: users.clerkUserId,
        email: users.email,
        name: users.name,
      });
    if (relinked.length > 0) return { ...relinked[0], created: false };
    // UPDATE returned 0 rows: the row we collided with vanished
    // between INSERT and UPDATE. Rethrow the original violation so
    // operators see the real error rather than a fabricated row.
    throw err;
  }

  // `created` tells the auth hook this request made the account, so it
  // records sign-up consent exactly once (lib/legal-consent.ts).
  if (inserted.length > 0) return { ...inserted[0], created: true };

  // Row already existed by clerk_user_id — fetch it.
  const rows = await db
    .select({
      id: users.id,
      clerkUserId: users.clerkUserId,
      email: users.email,
      name: users.name,
    })
    .from(users)
    .where(eq(users.clerkUserId, input.clerkUserId))
    .limit(1);
  if (rows.length > 0) return { ...rows[0], created: false };

  // Racy INSERT that returned nothing AND nothing exists by
  // clerk_user_id — should be unreachable (transactions are
  // isolated), but we fail loud rather than return a fabricated row.
  throw new Error(`users row for clerk_user_id=${input.clerkUserId} vanished mid-request`);
}

/**
 * Resolve the active Clerk org id to our `orgs.id`. If the org
 * hasn't been materialised locally yet (the `organization.created`
 * webhook races with the user's first-login request), upsert a
 * placeholder row — the webhook updates name + plan later.
 *
 * MUST be called with the BYPASSRLS handle (`fastify.adminDb`).
 * Migration 0084 put `orgs` behind FORCE row-level security, and
 * this runs inside the auth hook — before any user RLS context
 * exists — so on the runtime role the SELECT would see nothing and
 * the placeholder INSERT would be rejected outright. The input is
 * the org id from the *verified* Clerk JWT (never client-typed), so
 * the elevated handle is not reachable with an attacker-chosen id.
 */
export async function resolveActiveOrgId(
  adminDb: Database,
  activeClerkOrgId: string | null
): Promise<string | null> {
  if (!activeClerkOrgId) return null;

  const existing = await adminDb
    .select({ id: orgs.id })
    .from(orgs)
    .where(eq(orgs.clerkOrgId, activeClerkOrgId))
    .limit(1);
  if (existing.length > 0) return existing[0].id;

  // Placeholder: name defaults to the clerk id itself; webhook
  // rewrites on arrival. `plan` defaults per schema.
  const inserted = await adminDb
    .insert(orgs)
    .values({
      clerkOrgId: activeClerkOrgId,
      name: activeClerkOrgId,
    })
    .onConflictDoNothing({ target: orgs.clerkOrgId })
    .returning({ id: orgs.id });
  if (inserted.length > 0) return inserted[0].id;

  // Lost the race to another concurrent lazy-upsert — re-read.
  const reread = await adminDb
    .select({ id: orgs.id })
    .from(orgs)
    .where(eq(orgs.clerkOrgId, activeClerkOrgId))
    .limit(1);
  return reread[0]?.id ?? null;
}

/**
 * Normalise a raw Clerk org-role claim ("org:admin" / "org:member" / a
 * custom role) to our stripped form, mirroring the webhook's
 * normalisation (`routes/webhooks/clerk.ts`) so the two never drift.
 * Null input (no active org) stays null.
 */
export function normalizeOrgRole(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const stripped = raw.replace(/^org:/, "");
  return stripped.length > 0 ? stripped : null;
}

/* ── The plugin ──────────────────────────────────────────────── */

export interface ClerkAuthPluginOptions {
  /**
   * Override the Clerk JWT verifier. Tests can swap in a stub that
   * returns a fixed payload without talking to Clerk's JWKS endpoint.
   * Production leaves this unset and the real `verifyToken` runs.
   *
   * Returns an arbitrary record — the plugin narrows to its
   * expected claim shape at use time, so tests don't have to
   * duplicate `ClerkJwtClaims`' optional fields.
   */
  verifyTokenOverride?: (token: string) => Promise<Record<string, unknown>>;

  /**
   * Override the Clerk user lookup (Sprint 10.1). Tests stub this so
   * the plugin can exercise the "JWT missing email → fallback to
   * Clerk backend" path without a real network call. Production
   * leaves this unset; the plugin calls `createClerkClient(...).users.getUser(...)`.
   */
  userLookupOverride?: (clerkUserId: string) => Promise<ClerkUserLookupResult>;
}

/**
 * Sprint 10.1 — fetch a user's email + display name from Clerk's
 * backend API. Callers use this as a fallback when the JWT payload
 * lacks the email claim (the default session-token shape). Cached
 * in-memory per Clerk user id so steady-state traffic doesn't pay
 * the extra round-trip.
 */
async function fetchClerkUser(
  secretKey: string,
  clerkUserId: string
): Promise<ClerkUserLookupResult> {
  const cached = clerkUserCache.get(clerkUserId);
  if (cached && Date.now() - cached.fetchedAt < CLERK_USER_CACHE_TTL_MS) {
    return {
      email: cached.email,
      name: cached.name,
      legalAcceptedAt: cached.legalAcceptedAt,
      signUpMethod: cached.signUpMethod,
      emailVerified: cached.emailVerified,
    };
  }
  const client = createClerkClient({ secretKey });
  const user = await client.users.getUser(clerkUserId);

  // Clerk returns an array of email_addresses; primaryEmailAddressId
  // points at the one the user confirmed as their primary. Fall back
  // to the first address if the primary id is unexpectedly missing.
  const primary =
    user.emailAddresses.find((e) => e.id === user.primaryEmailAddressId)?.emailAddress ??
    user.emailAddresses[0]?.emailAddress;
  if (!primary) {
    throw new Error(`Clerk user ${clerkUserId} has no email addresses on record`);
  }
  const nameParts = [user.firstName, user.lastName].filter(
    (x): x is string => typeof x === "string" && x.length > 0
  );
  const name = nameParts.length > 0 ? nameParts.join(" ") : (user.username ?? null);
  const legalAcceptedAt = clerkLegalAcceptedAtToDate(user.legalAcceptedAt);
  const signUpMethod = user.externalAccounts?.[0]?.provider ?? "email";
  const primaryAddress =
    user.emailAddresses.find((e) => e.id === user.primaryEmailAddressId) ?? user.emailAddresses[0];
  const emailVerified = primaryAddress?.verification?.status
    ? primaryAddress.verification.status === "verified"
    : null;
  const entry: CachedClerkUser = {
    email: primary,
    name,
    legalAcceptedAt,
    signUpMethod,
    emailVerified,
    fetchedAt: Date.now(),
  };
  clerkUserCache.set(clerkUserId, entry);
  return { email: primary, name, legalAcceptedAt, signUpMethod, emailVerified };
}

function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  return match ? match[1] : null;
}

/**
 * Sprint 19 PR 3 — methods allowed under impersonation.
 *
 * "Read-only impersonation" admits the four safe-by-spec HTTP
 * methods. Anything else (POST/PUT/PATCH/DELETE) is rejected with
 * 403 `impersonation_read_only` by the auth decorator below. This
 * is the load-bearing gate: route authors don't have to opt in.
 *
 * Note: GET on a route that has a side effect (no such route in
 * Blitz today, but as a forward-looking note) would slip through
 * this gate — the gate is HTTP-method-shaped, not behavior-shaped.
 * If a future GET route mutates state, it should add its own
 * impersonation check inside the handler.
 */
const IMPERSONATION_READ_ONLY_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Routes whose path means "manage my own impersonation state".
 * The auth plugin must NOT swap request.authUser to the
 * impersonated user for these — if it did, the admin couldn't
 * stop or inspect their own session (they'd be acting as the
 * target, who doesn't have impersonation rights). The token IS
 * still sent by the frontend on these calls (the apiFetch
 * attaches it unconditionally), but we ignore it here.
 */
function isImpersonationManagementRoute(url: string): boolean {
  // Match `/admin/impersonate` and any subpath. Query-string is
  // stripped before comparison because `url.pathname` would
  // require URL parsing; this string check is good enough for the
  // narrow prefix.
  const path = url.split("?", 1)[0];
  return path === "/admin/impersonate" || path.startsWith("/admin/impersonate/");
}

/**
 * Look up an active impersonation session by token. Returns the
 * session + target user if and only if the session is active
 * (stopped_at IS NULL AND expires_at > NOW()). Anything else
 * resolves to null and the caller continues as the admin (not
 * impersonated) — the conservative shape if a token is stale,
 * stopped, or stolen.
 *
 * Uses `adminDb` (BYPASSRLS) because:
 *   - The session lookup happens BEFORE we know who the caller is
 *     (we're trying to determine that), so RLS scoped to the
 *     caller's id has nothing to bind to.
 *   - The `admin_impersonation_sessions` table is admin-only
 *     readable via its RLS policy; under runtime role this lookup
 *     would always return zero rows.
 */
async function resolveImpersonation(
  db: Database,
  token: string
): Promise<{
  sessionId: string;
  target: { id: string; clerkUserId: string; email: string; displayName: string | null };
  impersonatorId: string;
} | null> {
  const now = new Date();
  const rows = await db
    .select({
      id: adminImpersonationSessions.id,
      impersonatorUserId: adminImpersonationSessions.impersonatorUserId,
      targetUserId: adminImpersonationSessions.targetUserId,
      targetClerkUserId: users.clerkUserId,
      targetEmail: users.email,
      targetName: users.name,
    })
    .from(adminImpersonationSessions)
    .innerJoin(users, eq(users.id, adminImpersonationSessions.targetUserId))
    .where(
      and(
        eq(adminImpersonationSessions.token, token),
        isNull(adminImpersonationSessions.stoppedAt),
        gt(adminImpersonationSessions.expiresAt, now)
      )
    )
    .limit(1);
  if (rows.length === 0) return null;
  const r = rows[0];
  return {
    sessionId: r.id,
    impersonatorId: r.impersonatorUserId,
    target: {
      id: r.targetUserId,
      clerkUserId: r.targetClerkUserId,
      email: r.targetEmail,
      displayName: r.targetName,
    },
  };
}

async function clerkAuthPlugin(
  fastify: FastifyInstance,
  opts: ClerkAuthPluginOptions
): Promise<void> {
  const secretKey = process.env.CLERK_SECRET_KEY;

  const doVerify: (token: string) => Promise<ClerkJwtClaims> = opts.verifyTokenOverride
    ? async (token: string) => (await opts.verifyTokenOverride!(token)) as ClerkJwtClaims
    : async (token: string) => {
        if (!secretKey) {
          // Fail closed: we never want a silent bypass if the env
          // var is missing in production. `authenticate` surfaces
          // this as a 401 so operators see a loud error in logs.
          throw new Error("CLERK_SECRET_KEY is not set");
        }
        return (await verifyToken(token, { secretKey })) as unknown as ClerkJwtClaims;
      };

  fastify.decorate(
    "authenticate",
    async function (request: FastifyRequest, reply: FastifyReply): Promise<void> {
      // 1. Dev-only test bypass.
      //
      // Sprint 17.x (CTPO backend audit §9) — gated on TWO conditions:
      //   (a) NODE_ENV !== "production"  ← rules out the prod runtime
      //   (b) ENABLE_TEST_AUTH === "1"   ← rules out the staging-as-prod
      //                                    misconfigured deploy (e.g.
      //                                    NODE_ENV accidentally
      //                                    unset → falls through to
      //                                    the bypass)
      // Either alone is insufficient. The bypass is a developer-loop
      // affordance; in any deployed environment the bypass must be
      // physically unreachable, not merely "should be off".
      if (process.env.NODE_ENV !== "production" && process.env.ENABLE_TEST_AUTH === "1") {
        const testUserId = request.headers["x-test-user-id"];
        if (typeof testUserId === "string" && testUserId.length > 0) {
          const rows = await fastify.db
            .select({
              id: users.id,
              clerkUserId: users.clerkUserId,
              email: users.email,
              name: users.name,
            })
            .from(users)
            .where(eq(users.id, testUserId))
            .limit(1);
          if (rows.length === 0) {
            return reply.status(401).send({ error: "test_user_not_found" });
          }
          const user = rows[0];
          // Harness may also supply an active clerk org (+ role) via
          // headers so cross-org / org-console tests can drive the auth
          // path deterministically.
          const headerOrgId = request.headers["x-test-clerk-org-id"];
          const activeClerkOrgId = typeof headerOrgId === "string" ? headerOrgId : null;
          const headerOrgRole = request.headers["x-test-org-role"];
          request.authUser = {
            id: user.id,
            clerkUserId: user.clerkUserId,
            email: user.email,
            displayName: user.name,
            activeClerkOrgId,
            activeOrgId: await resolveActiveOrgId(fastify.adminDb, activeClerkOrgId),
            activeOrgRole: normalizeOrgRole(
              typeof headerOrgRole === "string" ? headerOrgRole : null
            ),
          };
          return;
        }
      }

      // 2. Production: extract Bearer token + verify via Clerk.
      const token = extractBearerToken(request.headers.authorization);
      if (!token) {
        return reply.status(401).send({ error: "unauthorized" });
      }

      let payload: ClerkJwtClaims;
      try {
        payload = await doVerify(token);
      } catch (err) {
        fastify.log.warn({ err }, "clerk token verification failed");
        return reply.status(401).send({ error: "invalid_token" });
      }

      if (!payload.sub) {
        return reply.status(401).send({ error: "missing_sub_claim" });
      }

      // Clerk JWTs have historically used multiple field names for the
      // primary email — accept any of the common shapes.
      let email: string | null =
        (payload.primary_email_address as string | undefined) ??
        (payload.email_address as string | undefined) ??
        (payload.email as string | undefined) ??
        null;
      const fallbackName =
        [payload.given_name, payload.family_name].filter(Boolean).join(" ").trim() || null;
      let displayName: string | null = (payload.name as string | undefined) ?? fallbackName;

      // Sprint 10.1 — Clerk's default session token doesn't carry
      // email/name. If the JWT lacks email, fall back to Clerk's
      // backend API (cached per user). Callers that configure a
      // JWT template never reach this path.
      const lookup = opts.userLookupOverride
        ? opts.userLookupOverride
        : secretKey
          ? (id: string) => fetchClerkUser(secretKey, id)
          : null;
      let clerkUser: ClerkUserLookupResult | null = null;
      if (!email) {
        if (!lookup) {
          return reply.status(401).send({ error: "missing_email_claim" });
        }
        try {
          clerkUser = await lookup(payload.sub);
          email = clerkUser.email;
          if (!displayName) displayName = clerkUser.name;
        } catch (err) {
          fastify.log.warn({ err, sub: payload.sub }, "clerk user fetch failed (email fallback)");
          return reply.status(401).send({ error: "missing_email_claim" });
        }
      }

      const user = await upsertUserFromClerk(fastify.db, {
        clerkUserId: payload.sub,
        email,
        displayName,
      });

      // Launch blocker 3: this request created the account, so copy the
      // sign-up consent timestamp from Clerk (the consent tick box). One
      // extra Clerk read per new account when the JWT already carried the
      // email. Never fails the request.
      let signUpMethod: string | null = null;
      if (user.created && lookup) {
        try {
          const source = clerkUser ?? (await lookup(payload.sub));
          signUpMethod = source.signUpMethod ?? null;
          // Cohort email_confirmed (migration 0151): Clerk's status of the primary email at sign-up.
          if (typeof source.emailVerified === "boolean")
            await fastify.db
              .update(users)
              .set({ emailVerified: source.emailVerified })
              .where(eq(users.id, user.id));
          const recorded = await recordLegalConsent(
            fastify.db,
            { userId: user.id },
            source.legalAcceptedAt ?? null
          );
          if (recorded) {
            fastify.log.info(
              { event: "legal_consent_recorded", userId: user.id },
              "sign-up consent recorded"
            );
          } else {
            fastify.log.warn(
              { event: "legal_consent_missing", userId: user.id },
              "new account has no Clerk legal_accepted_at: is the Clerk consent toggle on?"
            );
          }
        } catch (err) {
          fastify.log.warn({ err, userId: user.id }, "sign-up consent read failed");
        }
      }
      // Founder alerts: a new account. Returns at once; the email is built and sent after this request moves on.
      if (user.created) alertFounder("signup", { userId: user.id, signUpMethod });

      // Sprint 10.1 — read org id from both the v1 (`org_id`) and v2
      // (`o.id`) session-token shapes. Our Clerk instance issues v2
      // by default; some older instances + custom templates still
      // emit v1. Fall back to null when neither is set.
      const activeClerkOrgId: string | null =
        (payload.org_id as string | undefined) ?? payload.o?.id ?? null;
      // Org-console (PR2) authorization — same v1/v2 fallback shape as
      // the org id above. Normalised here (not just in the webhook) so
      // every authenticated request carries the same "admin" | "member"
      // shape regardless of which token version issued it.
      const activeOrgRole = normalizeOrgRole(
        (payload.org_role as string | undefined) ?? payload.o?.rol ?? null
      );
      request.authUser = {
        id: user.id,
        clerkUserId: user.clerkUserId,
        email: user.email,
        displayName: user.name,
        activeClerkOrgId,
        activeOrgId: await resolveActiveOrgId(fastify.adminDb, activeClerkOrgId),
        activeOrgRole,
      };

      // ── Sprint 19 PR 3 — read-only impersonation binding ──
      //
      // If the caller carried an `x-impersonate-token` header AND
      // we're not on an `/admin/impersonate/*` management route, look
      // up the session and swap `request.authUser` to the impersonated
      // target. The admin identity is kept on `request.impersonation`
      // so audit + write-block paths can refer to it.
      //
      // Skipping the management routes is load-bearing — if the
      // frontend strips the header reliably, this whitelist is
      // belt-and-braces. Without it, an admin holding an active
      // session who hits POST /admin/impersonate/stop would be
      // treated as the target user, fail `requirePlatformAdmin`
      // (target isn't an admin), and have no way to exit the
      // session. The whitelist makes the stop-path resilient to
      // frontend bugs.
      const impersonateToken = request.headers["x-impersonate-token"];
      const tokenStr =
        typeof impersonateToken === "string" && impersonateToken.length > 0
          ? impersonateToken
          : null;
      if (tokenStr && !isImpersonationManagementRoute(request.url)) {
        const resolved = await resolveImpersonation(fastify.adminDb, tokenStr);
        if (resolved) {
          // Defence-in-depth: confirm the impersonator id matches the
          // current authUser. If somebody else's token got into this
          // session, refuse — the binding would otherwise let token
          // theft escalate from "admin A's session" to "admin B can
          // act as admin A's target". Highly unlikely (random 32-byte
          // tokens), but the check is one indexed lookup.
          if (resolved.impersonatorId !== request.authUser.id) {
            return reply.status(403).send({ error: "impersonate_token_mismatch" });
          }
          const adminAuthUser = request.authUser;
          // Bind target → authUser. The target user does NOT have an
          // active Clerk org context — we deliberately drop the
          // admin's org so subsequent RLS lookups run in the
          // target's own scope.
          request.authUser = {
            id: resolved.target.id,
            clerkUserId: resolved.target.clerkUserId,
            email: resolved.target.email,
            displayName: resolved.target.displayName,
            activeClerkOrgId: null,
            activeOrgId: null,
            activeOrgRole: null,
          };
          request.impersonation = {
            sessionId: resolved.sessionId,
            impersonator: {
              id: adminAuthUser.id,
              email: adminAuthUser.email,
              displayName: adminAuthUser.displayName,
            },
          };
        }
        // If `resolved` is null (token stale, stopped, or expired) we
        // silently continue as the admin. The frontend will discover
        // the missing session via GET /admin/impersonate/current and
        // clear its stored token. Hard-failing here would block the
        // admin from any read while we wait for the frontend to
        // re-sync — worse UX.
      }

      // Read-only write-block — applies to every authenticated path,
      // not just the routes admins know about. If the request is in
      // impersonated state AND the method isn't a safe-by-spec read,
      // 403 before the route body runs. The stable error key lets
      // the frontend differentiate "you can't do that while
      // impersonating" from "you can't do that, full stop".
      if (
        request.impersonation &&
        !IMPERSONATION_READ_ONLY_METHODS.has(request.method.toUpperCase())
      ) {
        return reply.status(403).send({
          error: "impersonation_read_only",
          message:
            "Writes are disabled while impersonating. Stop impersonation to act as yourself.",
        });
      }
    }
  );
}

export default fp(clerkAuthPlugin, { name: "clerk-auth" });

/* ── Test helper ─────────────────────────────────────────────── */

/**
 * Convenience reader for route handlers that need to assert auth ran.
 * Throws a clearly-labelled error rather than returning undefined so a
 * missing `authenticate` hook produces a stack trace pointing at the
 * exact route.
 */
export function requireAuthUser(request: FastifyRequest): AuthUser {
  if (!request.authUser) {
    throw new Error(
      "requireAuthUser: request.authUser is not populated — missing authenticate hook?"
    );
  }
  return request.authUser;
}
