/**
 * Sprint 7 — Clerk auth plugin tests.
 *
 * Covers the three contracts the sprint spec calls out:
 *   1. Lazy-upsert — first authenticated request creates the users
 *      row; the second request reads the existing row without a
 *      second insert.
 *   2. Prod bypass rejection — `x-test-user-id` header is silently
 *      ignored when NODE_ENV === "production".
 *   3. verifyToken is called with the Bearer token (behavioural
 *      proof that the plugin hits Clerk in the prod path).
 *
 * Unit-scoped: no Fastify listen(). We register the plugin on a
 * throwaway Fastify instance, call `request` via `fastify.inject`,
 * and assert the resulting `request.authUser` via a tiny test
 * route.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import clerkAuthPlugin, {
  upsertUserFromClerk,
  resolveActiveOrgId,
  type ClerkUserLookupResult,
} from "../clerk-auth.js";
import { CURRENT_LEGAL_VERSION } from "../../lib/legal-consent.js";

/**
 * In-memory DB stub with per-test isolation. Tracks:
 *   - users rows by clerkUserId
 *   - orgs rows by clerkOrgId
 *   - insert-call count per table (for lazy-upsert assertion)
 *
 * Enough surface for the plugin's query shapes: select(...).from(users).where(...).limit
 * (returns a single matching row); insert(users).values(...).onConflictDoNothing().returning()
 * (inserts then returns inserted row, or empty array on conflict).
 */
function makeTestDb() {
  const usersByClerkId = new Map<
    string,
    { id: string; clerkUserId: string; email: string; name: string }
  >();
  const orgsByClerkId = new Map<string, { id: string; clerkOrgId: string }>();
  let userInsertCount = 0;
  let orgInsertCount = 0;
  // Every UPDATE ... SET payload, in order (sign-up consent writes).
  const updateSets: Array<Record<string, unknown>> = [];

  // Identifiers drizzle's internal metadata; we look at the table
  // object's Symbol for a name. But since we control call sites,
  // we just discriminate on the values the caller passes by
  // tracking which select shape was used.
  const db = {
    update() {
      return {
        set(values: Record<string, unknown>) {
          updateSets.push(values);
          return { where: async () => undefined };
        },
      };
    },
    // Each scenario uses a single user + optional single org, so
    // rather than decode drizzle's opaque `eq()` chunks we just
    // return the first row of the right kind. Adding multi-row
    // scenarios later = upgrade this stub, not the tests.
    select(shape?: Record<string, unknown>) {
      const keys = shape ? Object.keys(shape) : [];
      const isOrgSelect = keys.length === 1 && keys[0] === "id";
      const chain = {
        from() {
          return chain;
        },
        where() {
          return chain;
        },
        limit() {
          return chain;
        },
        then<T>(cb: (rows: unknown[]) => T) {
          if (isOrgSelect) {
            const row = Array.from(orgsByClerkId.values())[0];
            return Promise.resolve(cb(row ? [{ id: row.id }] : []));
          }
          const row = Array.from(usersByClerkId.values())[0];
          return Promise.resolve(cb(row ? [row] : []));
        },
      };
      return chain;
    },
    insert() {
      // Discriminate users vs orgs on the values shape (users
      // passes clerkUserId, orgs passes clerkOrgId). Avoids a
      // fragile introspection of drizzle's table metadata.
      const chain = {
        _values: null as Record<string, unknown> | null,
        values(v: Record<string, unknown>) {
          chain._values = v;
          return chain;
        },
        onConflictDoNothing() {
          return chain;
        },
        async returning() {
          const v = chain._values;
          if (!v) return [];
          if ("clerkUserId" in v) {
            const clerkId = v.clerkUserId as string;
            if (usersByClerkId.has(clerkId)) return [];
            userInsertCount += 1;
            const row = {
              id: `uid-${userInsertCount}`,
              clerkUserId: clerkId,
              email: v.email as string,
              name: v.name as string,
            };
            usersByClerkId.set(clerkId, row);
            return [row];
          } else {
            const clerkId = v.clerkOrgId as string;
            if (orgsByClerkId.has(clerkId)) return [];
            orgInsertCount += 1;
            const row = { id: `oid-${orgInsertCount}`, clerkOrgId: clerkId };
            orgsByClerkId.set(clerkId, row);
            return [{ id: row.id }];
          }
        },
        then(cb: (rows: unknown[]) => unknown) {
          return chain.returning().then(cb);
        },
      };
      return chain;
    },
  };

  return {
    db,
    counts: {
      get users() {
        return userInsertCount;
      },
      get orgs() {
        return orgInsertCount;
      },
    },
    updateSets,
    seedUser(row: { id: string; clerkUserId: string; email: string; name: string }) {
      usersByClerkId.set(row.clerkUserId, row);
    },
  };
}

/* ── Setup helper ───────────────────────────────────────────── */

async function buildFastify(opts: {
  verify?: (token: string) => Promise<Record<string, unknown>>;
  seedUser?: { id: string; clerkUserId: string; email: string; name: string };
  userLookup?: (clerkUserId: string) => Promise<ClerkUserLookupResult>;
}) {
  const { db, counts, seedUser, updateSets } = makeTestDb();
  if (opts.seedUser) seedUser({ ...opts.seedUser });
  const fastify = Fastify({ logger: false });
  fastify.decorate("db", db as unknown as FastifyInstance["db"]);
  // The lazy org-upsert runs on the BYPASSRLS handle since migration
  // 0084 (`orgs` is FORCE-RLS'd); in this harness both handles are the
  // same in-memory stub.
  fastify.decorate("adminDb", db as unknown as FastifyInstance["adminDb"]);
  await fastify.register(clerkAuthPlugin, {
    verifyTokenOverride: opts.verify,
    userLookupOverride: opts.userLookup,
  });

  // Tiny protected route that echoes the decoded auth user.
  fastify.get("/whoami", { onRequest: [fastify.authenticate] }, async (request) => {
    return request.authUser;
  });

  return { fastify, counts, updateSets };
}

afterEach(() => {
  // Leave NODE_ENV in a sane state so subsequent tests in the file
  // don't inherit "production".
  process.env.NODE_ENV = "test";
  // Sprint 17.x — test-bypass second gate is opt-in even in non-prod.
  delete process.env.ENABLE_TEST_AUTH;
});

/* ── Tests ──────────────────────────────────────────────────── */

describe("clerk-auth plugin — test bypass", () => {
  beforeEach(() => {
    process.env.NODE_ENV = "test";
    // Sprint 17.x — bypass requires BOTH NODE_ENV !== "production"
    // AND ENABLE_TEST_AUTH === "1". Set the second gate explicitly
    // for tests that exercise the bypass; tests that exercise the
    // bypass-off path (below) delete or override it per-case.
    process.env.ENABLE_TEST_AUTH = "1";
  });

  it("accepts x-test-user-id in non-production and resolves the user row", async () => {
    const { fastify } = await buildFastify({
      seedUser: {
        id: "dev-user-1",
        clerkUserId: "dev_seed_001",
        email: "dev@localhost.test",
        name: "Dev User",
      },
    });

    const response = await fastify.inject({
      method: "GET",
      url: "/whoami",
      headers: { "x-test-user-id": "dev-user-1" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      id: "dev-user-1",
      clerkUserId: "dev_seed_001",
      email: "dev@localhost.test",
    });
    await fastify.close();
  });

  it("returns 401 when the x-test-user-id doesn't map to a row", async () => {
    const { fastify } = await buildFastify({});
    const response = await fastify.inject({
      method: "GET",
      url: "/whoami",
      headers: { "x-test-user-id": "does-not-exist" },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: "test_user_not_found" });
    await fastify.close();
  });

  it("IGNORES x-test-user-id when NODE_ENV === production and falls through to JWT path", async () => {
    process.env.NODE_ENV = "production";
    const verify = vi.fn(async () => {
      throw new Error("should not be called — no Bearer token present");
    });
    const { fastify } = await buildFastify({ verify });
    const response = await fastify.inject({
      method: "GET",
      url: "/whoami",
      headers: { "x-test-user-id": "dev-user-1" },
    });
    // Bypass ignored → no Bearer token → 401 unauthorized (not test_user_not_found).
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: "unauthorized" });
    // verifyToken wasn't called because there was no Bearer token.
    expect(verify).not.toHaveBeenCalled();
    await fastify.close();
  });

  // Sprint 17.x (CTPO backend audit §9) — second gate. The bypass
  // requires BOTH non-prod NODE_ENV AND ENABLE_TEST_AUTH=1. The
  // pair-condition exists so a staging-as-prod deploy that
  // accidentally has NODE_ENV unset (falls through the `!== "production"`
  // check) STILL doesn't expose the bypass — because ENABLE_TEST_AUTH
  // is not bound in any deployed Cloud Run revision.
  it("IGNORES x-test-user-id when ENABLE_TEST_AUTH is unset (even in non-prod)", async () => {
    process.env.NODE_ENV = "test";
    delete process.env.ENABLE_TEST_AUTH;
    const verify = vi.fn(async () => {
      throw new Error("should not be called — no Bearer token present");
    });
    const { fastify } = await buildFastify({ verify });
    const response = await fastify.inject({
      method: "GET",
      url: "/whoami",
      headers: { "x-test-user-id": "dev-user-1" },
    });
    // Bypass disabled → no Bearer token → 401 unauthorized.
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: "unauthorized" });
    expect(verify).not.toHaveBeenCalled();
    await fastify.close();
  });

  it("IGNORES x-test-user-id when ENABLE_TEST_AUTH is any value other than the literal '1'", async () => {
    // Strict equality on "1" — "true", "yes", "on", "0" all disable.
    process.env.NODE_ENV = "test";
    process.env.ENABLE_TEST_AUTH = "true";
    const verify = vi.fn(async () => {
      throw new Error("should not be called — no Bearer token present");
    });
    const { fastify } = await buildFastify({ verify });
    const response = await fastify.inject({
      method: "GET",
      url: "/whoami",
      headers: { "x-test-user-id": "dev-user-1" },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: "unauthorized" });
    await fastify.close();
  });
});

describe("clerk-auth plugin — production JWT path", () => {
  beforeEach(() => {
    process.env.NODE_ENV = "production";
  });

  it("calls verifyToken with the Bearer token and populates authUser on success", async () => {
    const verify = vi.fn(async () => ({
      sub: "user_abc123",
      email: "real@user.example",
      name: "Real User",
    }));
    const { fastify, counts } = await buildFastify({ verify });

    const response = await fastify.inject({
      method: "GET",
      url: "/whoami",
      headers: { authorization: "Bearer the-jwt" },
    });

    expect(verify).toHaveBeenCalledWith("the-jwt");
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      clerkUserId: "user_abc123",
      email: "real@user.example",
    });
    // First-authenticated-request created the users row.
    expect(counts.users).toBe(1);
    await fastify.close();
  });

  it("returns 401 when the Bearer token is missing entirely", async () => {
    const { fastify } = await buildFastify({});
    const response = await fastify.inject({ method: "GET", url: "/whoami" });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: "unauthorized" });
    await fastify.close();
  });

  it("returns 401 when verifyToken throws (invalid / expired JWT)", async () => {
    const verify = vi.fn(async () => {
      throw new Error("jwt expired");
    });
    const { fastify } = await buildFastify({ verify });
    const response = await fastify.inject({
      method: "GET",
      url: "/whoami",
      headers: { authorization: "Bearer bad-token" },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: "invalid_token" });
    await fastify.close();
  });

  it("returns 401 when the verified payload is missing sub or email AND no user lookup is configured", async () => {
    const verify = vi.fn(async () => ({ sub: "user_abc" })); // no email
    const { fastify } = await buildFastify({ verify });
    const response = await fastify.inject({
      method: "GET",
      url: "/whoami",
      headers: { authorization: "Bearer ok-token" },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: "missing_email_claim" });
    await fastify.close();
  });

  // Sprint 10.1 — default Clerk session tokens carry only `sub` (no
  // email). The plugin now falls back to the Clerk backend API
  // (stubbed here via userLookupOverride) and succeeds.
  it("falls back to the Clerk backend user lookup when the JWT lacks email", async () => {
    const verify = vi.fn(async () => ({ sub: "user_abc" }));
    const userLookup = vi.fn(async () => ({
      email: "looked-up@example.test",
      name: "Looked Up",
    }));
    const { fastify, counts } = await buildFastify({ verify, userLookup });

    const response = await fastify.inject({
      method: "GET",
      url: "/whoami",
      headers: { authorization: "Bearer ok-token" },
    });

    expect(response.statusCode).toBe(200);
    expect(userLookup).toHaveBeenCalledWith("user_abc");
    expect(response.json()).toMatchObject({
      clerkUserId: "user_abc",
      email: "looked-up@example.test",
      displayName: "Looked Up",
    });
    expect(counts.users).toBe(1);
    await fastify.close();
  });

  // Sprint 10.1 — Clerk v2 session tokens nest org claims under `o`
  // instead of emitting a flat `org_id`. Our instance
  // (<instance>.clerk.accounts.dev) issues v2 by default; the
  // plugin must read `o.id` too.
  it("reads activeClerkOrgId from `o.id` when the token is Clerk v2 shape", async () => {
    const verify = vi.fn(async () => ({
      sub: "user_v2",
      email: "v2@example.test",
      v: 2,
      o: { id: "org_v2_123", rol: "admin", slg: "my-org" },
    }));
    const { fastify } = await buildFastify({ verify });

    const response = await fastify.inject({
      method: "GET",
      url: "/whoami",
      headers: { authorization: "Bearer v2-token" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      clerkUserId: "user_v2",
      activeClerkOrgId: "org_v2_123",
    });
    await fastify.close();
  });

  it("returns 401 when the lookup fallback itself throws", async () => {
    const verify = vi.fn(async () => ({ sub: "user_abc" }));
    const userLookup = vi.fn(async () => {
      throw new Error("clerk api down");
    });
    const { fastify } = await buildFastify({ verify, userLookup });

    const response = await fastify.inject({
      method: "GET",
      url: "/whoami",
      headers: { authorization: "Bearer ok-token" },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: "missing_email_claim" });
    await fastify.close();
  });
});

describe("upsertUserFromClerk — lazy-upsert SQL contract", () => {
  it("creates the users row on first call; second call reads it without an extra insert", async () => {
    const { db, counts } = makeTestDb();
    // Calls use the same clerkUserId; the second hit must NOT
    // insert a second row. The returning() chain returns [] on
    // conflict, which makes the helper fall through to SELECT.
    const first = await upsertUserFromClerk(db as never, {
      clerkUserId: "user_abc",
      email: "x@y.test",
      displayName: "X Y",
    });
    const second = await upsertUserFromClerk(db as never, {
      clerkUserId: "user_abc",
      email: "x@y.test",
      displayName: "X Y",
    });
    expect(first.id).toBe(second.id);
    expect(counts.users).toBe(1);
  });

  // Sprint 33 (Clerk Prod cutover, take 2) — guard regression of the
  // unreachable-fall-through bug shipped in PR #122. The previous fix
  // placed its SELECT-by-email + UPDATE block AFTER the INSERT, which
  // never ran because the unique-violation throw escaped the function.
  // The integration test in clerk-auth-rls.test.ts exercises the same
  // path against a real Postgres but only runs when DATABASE_URL is
  // set — it was silently skipped pre-cutover, so the bug shipped
  // unobserved. This mocked test catches the class of regression
  // without needing a live database.
  it("re-links via UPDATE when INSERT throws an email-unique violation (Prod cutover shape)", async () => {
    const insertCalls: Array<Record<string, unknown>> = [];
    const updateCalls: Array<{ set: Record<string, unknown> }> = [];

    // Driver-shaped error: postgres-js exposes `code` + `constraint_name`
    // on its PostgresError. The helper feature-detects on this shape.
    const violation = Object.assign(new Error("duplicate key value violates unique constraint"), {
      code: "23505",
      constraint_name: "users_email_unique",
    });

    const db = {
      insert() {
        const chain = {
          _values: null as Record<string, unknown> | null,
          values(v: Record<string, unknown>) {
            chain._values = v;
            return chain;
          },
          onConflictDoNothing() {
            return chain;
          },
          async returning() {
            insertCalls.push(chain._values!);
            // Emulate postgres-js: a synchronous throw at the await point.
            throw violation;
          },
          then(cb: (rows: unknown[]) => unknown, errCb?: (err: unknown) => unknown) {
            return chain.returning().then(cb, errCb);
          },
        };
        return chain;
      },
      update() {
        const chain = {
          _set: null as Record<string, unknown> | null,
          set(v: Record<string, unknown>) {
            chain._set = v;
            return chain;
          },
          where() {
            return chain;
          },
          async returning() {
            updateCalls.push({ set: chain._set! });
            return [
              {
                id: "uid-existing",
                clerkUserId: "user_new_clerk_id",
                email: "shared@example.test",
                name: "Existing User",
              },
            ];
          },
          then(cb: (rows: unknown[]) => unknown, errCb?: (err: unknown) => unknown) {
            return chain.returning().then(cb, errCb);
          },
        };
        return chain;
      },
    };

    const result = await upsertUserFromClerk(db as never, {
      clerkUserId: "user_new_clerk_id",
      email: "shared@example.test",
      displayName: "Existing User",
    });

    // Function caught the violation, ran the relink UPDATE, returned
    // the relinked row.
    expect(insertCalls).toHaveLength(1);
    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0].set).toMatchObject({ clerkUserId: "user_new_clerk_id" });
    expect(result).toMatchObject({
      id: "uid-existing",
      clerkUserId: "user_new_clerk_id",
      email: "shared@example.test",
    });
  });

  it("rethrows when the INSERT error is NOT an email-unique violation", async () => {
    // A different sqlstate (e.g. 23503 foreign-key violation) must
    // NOT be silently re-linked — it indicates a real bug elsewhere.
    const otherViolation = Object.assign(new Error("foreign key violation"), {
      code: "23503",
      constraint_name: "some_other_fk",
    });
    const db = {
      insert() {
        const chain = {
          values() {
            return chain;
          },
          onConflictDoNothing() {
            return chain;
          },
          async returning() {
            throw otherViolation;
          },
          then(cb: (rows: unknown[]) => unknown, errCb?: (err: unknown) => unknown) {
            return chain.returning().then(cb, errCb);
          },
        };
        return chain;
      },
      update() {
        throw new Error("update should not be called for non-email-unique violations");
      },
    };

    await expect(
      upsertUserFromClerk(db as never, {
        clerkUserId: "user_x",
        email: "x@y.test",
        displayName: "X",
      })
    ).rejects.toBe(otherViolation);
  });
});

describe("resolveActiveOrgId", () => {
  it("returns null when activeClerkOrgId is null", async () => {
    const { db } = makeTestDb();
    const id = await resolveActiveOrgId(db as never, null);
    expect(id).toBeNull();
  });

  it("upserts a placeholder org row when the id is new and returns it", async () => {
    const { db, counts } = makeTestDb();
    const id = await resolveActiveOrgId(db as never, "org_freshly_created");
    expect(typeof id).toBe("string");
    expect(counts.orgs).toBe(1);
    // Second resolve with the same clerk id: no new insert.
    const again = await resolveActiveOrgId(db as never, "org_freshly_created");
    expect(again).toBe(id);
    expect(counts.orgs).toBe(1);
  });
});

describe("clerk-auth plugin — sign-up consent (launch blocker 3)", () => {
  it("copies Clerk's legal_accepted_at onto the users row the request creates", async () => {
    const acceptedAt = new Date("2026-10-21T09:00:00Z");
    const verify = vi.fn(async () => ({ sub: "user_new", email: "new@example.test" }));
    const userLookup = vi.fn(async () => ({
      email: "new@example.test",
      name: "New Person",
      legalAcceptedAt: acceptedAt,
    }));
    const { fastify, counts, updateSets } = await buildFastify({ verify, userLookup });

    const response = await fastify.inject({
      method: "GET",
      url: "/whoami",
      headers: { authorization: "Bearer ok-token" },
    });

    expect(response.statusCode).toBe(200);
    expect(counts.users).toBe(1);
    // The JWT carried the email, so the lookup ran only for consent.
    expect(userLookup).toHaveBeenCalledTimes(1);
    expect(updateSets).toEqual([
      { legalAcceptedAt: acceptedAt, legalVersion: CURRENT_LEGAL_VERSION },
    ]);
    await fastify.close();
  });

  it("writes nothing when Clerk has no consent timestamp (toggle off), and still signs in", async () => {
    const verify = vi.fn(async () => ({ sub: "user_new2", email: "n2@example.test" }));
    const userLookup = vi.fn(async () => ({ email: "n2@example.test", name: null }));
    const { fastify, updateSets } = await buildFastify({ verify, userLookup });

    const response = await fastify.inject({
      method: "GET",
      url: "/whoami",
      headers: { authorization: "Bearer ok-token" },
    });

    expect(response.statusCode).toBe(200);
    expect(updateSets).toEqual([]);
    await fastify.close();
  });

  it("does not look consent up again for an account that already exists", async () => {
    const verify = vi.fn(async () => ({ sub: "user_old", email: "old@example.test" }));
    const userLookup = vi.fn(async () => ({
      email: "old@example.test",
      name: null,
      legalAcceptedAt: new Date(),
    }));
    const { fastify, updateSets } = await buildFastify({
      verify,
      userLookup,
      seedUser: { id: "uid-old", clerkUserId: "user_old", email: "old@example.test", name: "Old" },
    });

    const response = await fastify.inject({
      method: "GET",
      url: "/whoami",
      headers: { authorization: "Bearer ok-token" },
    });

    expect(response.statusCode).toBe(200);
    expect(userLookup).not.toHaveBeenCalled();
    expect(updateSets).toEqual([]);
    await fastify.close();
  });

  it("a failing consent lookup never fails the sign-in", async () => {
    const verify = vi.fn(async () => ({ sub: "user_new3", email: "n3@example.test" }));
    const userLookup = vi.fn(async () => {
      throw new Error("clerk api down");
    });
    const { fastify, counts } = await buildFastify({ verify, userLookup });

    const response = await fastify.inject({
      method: "GET",
      url: "/whoami",
      headers: { authorization: "Bearer ok-token" },
    });

    expect(response.statusCode).toBe(200);
    expect(counts.users).toBe(1);
    await fastify.close();
  });
});
