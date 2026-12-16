/**
 * Sprint 7 — Clerk webhook route tests.
 *
 * Covers:
 *   - valid Svix signature → 200 + DB write.
 *   - invalid signature → 401.
 *   - replayed event → idempotent (no duplicate rows / no
 *     timestamp bumps on soft-deleted rows).
 *
 * The Svix `Webhook` constructor accepts a plaintext secret; we
 * use the SAME secret in the test to sign a fixture payload, then
 * drive the route with the resulting headers. No network to Clerk
 * is required.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { Webhook } from "svix";
import { getTableName } from "drizzle-orm";
import clerkWebhookRoutes, { handleClerkEvent } from "../clerk.js";
import type { EraseUserResult, EraseOrgResult } from "../../../lib/erase-user.js";
import { CURRENT_LEGAL_VERSION } from "../../../lib/legal-consent.js";

/* ── Test DB stub ───────────────────────────────────────────── */

function makeWebhookDb() {
  const orgRows = new Map<
    string,
    { name: string; plan: string; isPersonal: boolean; deletedAt: Date | null; updateCount: number }
  >();
  const userDeletes = new Map<string, { deletedAt: Date; applyCount: number }>();
  // Captures each user.updated profile-sync `set` payload (single-user
  // scenarios); lets tests assert email/name/avatar propagation.
  const userProfileUpdates: Array<Record<string, unknown>> = [];
  // Sign-up consent writes (legal_accepted_at / legal_version).
  const userConsentUpdates: Array<Record<string, unknown>> = [];
  // Rows the `user.deleted` clerk-id → internal-id lookup resolves to.
  // Default = one matching user; tests set it to [] to drive the
  // "already erased / unknown" no-op path.
  const userLookup: { rows: Array<{ id: string }> } = { rows: [{ id: "internal-user-id" }] };

  function makeUpdateChain(tableName: string) {
    const chain = {
      _set: null as Record<string, unknown> | null,
      set(s: Record<string, unknown>) {
        chain._set = s;
        return chain;
      },
      where() {
        return chain;
      },
      then(cb: (rows: unknown[]) => unknown) {
        const s = chain._set;
        if (!s) return Promise.resolve(cb([]));
        if (tableName === "orgs") {
          if ("name" in s) {
            // organization.updated — rewrite every row (single row in tests).
            for (const [key, row] of orgRows) {
              orgRows.set(key, {
                ...row,
                name: s.name as string,
                plan: (s.plan as string) ?? row.plan,
                isPersonal: Boolean(s.isPersonal ?? row.isPersonal),
                updateCount: row.updateCount + 1,
              });
            }
          } else if ("deletedAt" in s) {
            // organization.deleted — only touches rows where
            // deletedAt IS NULL (matches the real route's guard).
            for (const [key, row] of orgRows) {
              if (row.deletedAt === null) {
                orgRows.set(key, {
                  ...row,
                  deletedAt: s.deletedAt as Date,
                  updateCount: row.updateCount + 1,
                });
              }
            }
          }
        } else if (tableName === "users") {
          if ("legalAcceptedAt" in s) {
            userConsentUpdates.push({ ...s });
          } else if ("email" in s || "name" in s || "avatarUrl" in s) {
            // user.updated — profile sync. Capture the set payload.
            userProfileUpdates.push({ ...s });
          } else if ("deletedAt" in s) {
            // user.deleted — single-user scenarios. First apply
            // records the delete, replays are no-ops.
            const key = "only-user";
            if (!userDeletes.has(key)) {
              userDeletes.set(key, { deletedAt: s.deletedAt as Date, applyCount: 1 });
            }
          }
        }
        return Promise.resolve(cb([]));
      },
    };
    return chain;
  }

  const db = {
    // user.deleted resolves clerk_user_id → internal id via
    // select().from().where().limit(). The chain is thenable AND has a
    // terminal limit() so `await db.select(...).from(...).where(...).limit(1)`
    // resolves to the configured rows.
    select() {
      const chain = {
        from() {
          return chain;
        },
        where() {
          return chain;
        },
        limit() {
          return Promise.resolve(userLookup.rows);
        },
        then(cb: (rows: unknown[]) => unknown) {
          return Promise.resolve(cb(userLookup.rows));
        },
      };
      return chain;
    },
    update(table: unknown) {
      // Drizzle tags every table with its SQL name; `getTableName`
      // is the stable public accessor. Lets the stub route
      // user.deleted vs org.deleted without parsing where-clauses.
      let tableName = "";
      try {
        tableName = getTableName(table as never);
      } catch {
        tableName = "";
      }
      return makeUpdateChain(tableName);
    },
    insert() {
      const chain = {
        _values: null as Record<string, unknown> | null,
        values(v: Record<string, unknown>) {
          chain._values = v;
          return chain;
        },
        onConflictDoNothing() {
          const v = chain._values;
          if (v && "clerkOrgId" in v) {
            const key = v.clerkOrgId as string;
            if (!orgRows.has(key)) {
              orgRows.set(key, {
                name: v.name as string,
                plan: v.plan as string,
                isPersonal: Boolean(v.isPersonal),
                deletedAt: null,
                updateCount: 0,
              });
            }
          }
          return chain;
        },
        // organization.created: insert, or fill in the auth plugin's placeholder row (name = the Clerk id) — the
        // handler's `setWhere` — and never touch a real row.
        onConflictDoUpdate(opts: { set: Record<string, unknown> }) {
          const v = chain._values;
          if (v && "clerkOrgId" in v) {
            const key = v.clerkOrgId as string;
            const existing = orgRows.get(key);
            if (!existing) {
              chain.onConflictDoNothing();
            } else if (existing.name === key) {
              orgRows.set(key, {
                ...existing,
                name: opts.set.name as string,
                plan: opts.set.plan as string,
                isPersonal: Boolean(opts.set.isPersonal),
              });
            }
          }
          return chain;
        },
        then(cb: (rows: unknown[]) => unknown) {
          return Promise.resolve(cb([]));
        },
      };
      return chain;
    },
    // replaced by makeUpdateChain below
  };

  return { db, orgRows, userDeletes, userLookup, userProfileUpdates, userConsentUpdates };
}

/* ── Harness ─────────────────────────────────────────────────── */

// Svix expects `whsec_<base64>`. The body after `whsec_` is a
// base64-encoded 32-byte secret; we generate one deterministically
// from a known input so replays across test runs are stable.
const TEST_SECRET = "whsec_MfKQ9r8J3vLxP2wN5tYuC7bR6sA4zHjEDgVhBnXmKpLq";

async function buildFastify() {
  const { db, orgRows, userDeletes, userLookup, userProfileUpdates, userConsentUpdates } =
    makeWebhookDb();
  const fastify = Fastify({ logger: false });
  fastify.decorate("db", db as unknown as FastifyInstance["db"]);
  // user.deleted / organization.deleted erasure runs on adminDb
  // (BYPASSRLS). The real engines are injected per-test as spies; this
  // decorator just needs to exist so the handler can pass it through.
  fastify.decorate("adminDb", db as unknown as FastifyInstance["adminDb"]);
  await fastify.register(clerkWebhookRoutes);
  return { fastify, orgRows, userDeletes, userLookup, userProfileUpdates, userConsentUpdates };
}

/** A no-op erase result for spying on the user.deleted dispatch. */
function makeEraseResult(userId: string): EraseUserResult {
  return {
    userId,
    found: true,
    isProtected: false,
    alreadyErased: false,
    workspacesDeleted: 0,
    deletedWorkspaceIds: [],
    workspacesReassigned: 0,
    personalOrgsDeleted: 0,
    tombstoned: true,
    originalClerkUserId: "user_d",
  };
}

/** A no-op erase result for spying on the organization.deleted dispatch. */
function makeEraseOrgResult(clerkOrgId: string): EraseOrgResult {
  return {
    clerkOrgId,
    orgId: "internal-org-id",
    found: true,
    workspacesDeleted: 2,
    deletedWorkspaceIds: ["ws-1", "ws-2"],
    tombstoned: true,
  };
}

/**
 * Sign a payload with the test secret and return the headers Clerk
 * would send.
 *
 * Sprint 14 (C1) — closes 13.X.12 flake. Pre-14 the helper called
 * `new Date()` inline for the signing input AND `Date.now()` again
 * when building the `svix-timestamp` header. svix signs over
 * `${msgId}.${secondPrecisionTimestamp}.${body}`, and the verifier
 * recomputes the signature using the timestamp it reads from the
 * header. If the two `Date.now()` calls land in different seconds
 * (subsecond drift across the JSON.stringify + Math.floor work
 * between them — easy on a busy CI worker), the signed timestamp
 * and the header timestamp diverge by 1 second. The verifier
 * recomputes against the header value, gets a different MAC, and
 * the route returns 401 invalid_signature. Build #1 of the
 * Sprint 13 D3 gate hit this exactly: same SHA passed on resubmit.
 *
 * Fix: capture ONE `signedAt` Date and use it for both the sign
 * call and the header. Both reduce to the same second-precision
 * value deterministically.
 */
function signPayload(payload: unknown): {
  body: string;
  headers: Record<string, string>;
} {
  const wh = new Webhook(TEST_SECRET);
  const body = JSON.stringify(payload);
  const msgId = `msg_${Math.random().toString(36).slice(2)}`;
  // Single timestamp source. svix's `wh.sign` truncates to
  // seconds internally (it calls Math.floor(date.getTime() / 1000)),
  // and we mirror that for the header below — guaranteed match.
  const signedAt = new Date();
  const signature = wh.sign(msgId, signedAt, body);
  return {
    body,
    headers: {
      "svix-id": msgId,
      "svix-timestamp": Math.floor(signedAt.getTime() / 1000).toString(),
      "svix-signature": signature,
      "content-type": "application/json",
    },
  };
}

beforeEach(() => {
  process.env.CLERK_WEBHOOK_SECRET = TEST_SECRET;
});

afterEach(() => {
  delete process.env.CLERK_WEBHOOK_SECRET;
});

/* ── Tests ──────────────────────────────────────────────────── */

describe("clerk webhook — signature verification", () => {
  it("returns 401 when signature headers are missing", async () => {
    const { fastify } = await buildFastify();
    const response = await fastify.inject({
      method: "POST",
      url: "/webhooks/clerk",
      payload: { type: "organization.created", data: {} },
      headers: { "content-type": "application/json" },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: "missing_signature_headers" });
    await fastify.close();
  });

  it("returns 401 when the signature is invalid", async () => {
    const { fastify } = await buildFastify();
    const response = await fastify.inject({
      method: "POST",
      url: "/webhooks/clerk",
      payload: { type: "organization.created", data: { id: "org_x", name: "x" } },
      headers: {
        "content-type": "application/json",
        "svix-id": "msg_bad",
        "svix-timestamp": "1",
        "svix-signature": "v1,INVALIDSIGNATUREBLOB",
      },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: "invalid_signature" });
    await fastify.close();
  });

  it("returns 503 when CLERK_WEBHOOK_SECRET is unset (fail-closed)", async () => {
    const { fastify } = await buildFastify();
    delete process.env.CLERK_WEBHOOK_SECRET;
    const response = await fastify.inject({
      method: "POST",
      url: "/webhooks/clerk",
      payload: { type: "organization.created", data: { id: "org_x", name: "x" } },
      headers: { "content-type": "application/json" },
    });
    expect(response.statusCode).toBe(503);
    await fastify.close();
  });
});

describe("clerk webhook — organization handlers", () => {
  it("organization.created → inserts an orgs row on 200", async () => {
    const { fastify, orgRows } = await buildFastify();
    const payload = {
      type: "organization.created",
      data: {
        id: "org_new",
        name: "New Org",
        slug: "new-org",
        public_metadata: { plan: "team" },
      },
    };
    const { body, headers } = signPayload(payload);
    const response = await fastify.inject({
      method: "POST",
      url: "/webhooks/clerk",
      payload: body,
      headers,
    });
    expect(response.statusCode).toBe(200);
    expect(orgRows.get("org_new")).toMatchObject({
      name: "New Org",
      plan: "team",
      isPersonal: false,
    });
    await fastify.close();
  });

  it("organization.created marks personal=true when slug starts with personal_", async () => {
    const { fastify, orgRows } = await buildFastify();
    const payload = {
      type: "organization.created",
      data: { id: "org_p", name: "Personal", slug: "personal_alice", public_metadata: {} },
    };
    const { body, headers } = signPayload(payload);
    await fastify.inject({
      method: "POST",
      url: "/webhooks/clerk",
      payload: body,
      headers,
    });
    expect(orgRows.get("org_p")?.isPersonal).toBe(true);
    expect(orgRows.get("org_p")?.plan).toBe("individual");
    await fastify.close();
  });

  // Launch A-N5: the auth plugin's first request usually makes a placeholder row (name = the Clerk id, not personal)
  // before this webhook lands. The created event must fill it in, or a personal workspace stays "a company".
  it("organization.created fills in the auth plugin's placeholder row (personal workspace stays personal)", async () => {
    const { fastify, orgRows } = await buildFastify();
    orgRows.set("org_placeholder", {
      name: "org_placeholder",
      plan: "individual",
      isPersonal: false,
      deletedAt: null,
      updateCount: 0,
    });
    const payload = {
      type: "organization.created",
      data: {
        id: "org_placeholder",
        name: "Joshua's workspace",
        slug: "joshuas-workspace",
        public_metadata: { is_personal: true },
      },
    };
    const { body, headers } = signPayload(payload);
    const response = await fastify.inject({
      method: "POST",
      url: "/webhooks/clerk",
      payload: body,
      headers,
    });
    expect(response.statusCode).toBe(200);
    expect(orgRows.get("org_placeholder")).toMatchObject({
      name: "Joshua's workspace",
      plan: "individual",
      isPersonal: true,
    });
    await fastify.close();
  });

  it("organization.created never overwrites a real (non-placeholder) row", async () => {
    const { fastify, orgRows } = await buildFastify();
    orgRows.set("org_real", {
      name: "Acme Research",
      plan: "team",
      isPersonal: false,
      deletedAt: null,
      updateCount: 0,
    });
    const payload = {
      type: "organization.created",
      data: { id: "org_real", name: "Renamed", slug: null, public_metadata: { is_personal: true } },
    };
    const { body, headers } = signPayload(payload);
    await fastify.inject({ method: "POST", url: "/webhooks/clerk", payload: body, headers });
    expect(orgRows.get("org_real")).toMatchObject({
      name: "Acme Research",
      plan: "team",
      isPersonal: false,
    });
    await fastify.close();
  });

  it("organization.created replay is idempotent (no duplicate rows, no double-inserts)", async () => {
    const { fastify, orgRows } = await buildFastify();
    const payload = {
      type: "organization.created",
      data: { id: "org_replay", name: "First Name", slug: null, public_metadata: {} },
    };
    // Sign twice with different msgIds (Clerk retries use fresh svix-ids
    // but the event content is identical).
    const first = signPayload(payload);
    const second = signPayload(payload);
    const r1 = await fastify.inject({
      method: "POST",
      url: "/webhooks/clerk",
      payload: first.body,
      headers: first.headers,
    });
    const r2 = await fastify.inject({
      method: "POST",
      url: "/webhooks/clerk",
      payload: second.body,
      headers: second.headers,
    });
    expect(r1.statusCode).toBe(200);
    expect(r2.statusCode).toBe(200);
    expect(orgRows.size).toBe(1);
    // ON CONFLICT DO NOTHING never bumped the row — name stays as
    // the first insert's value even if the replay had a different
    // name field (which it didn't here, but this proves the guard).
    expect(orgRows.get("org_replay")?.name).toBe("First Name");
    await fastify.close();
  });

  it("organization.updated → rewrites name and plan", async () => {
    const { fastify, orgRows } = await buildFastify();
    // Seed a created row.
    const created = signPayload({
      type: "organization.created",
      data: { id: "org_u", name: "Old", slug: null, public_metadata: { plan: "individual" } },
    });
    await fastify.inject({
      method: "POST",
      url: "/webhooks/clerk",
      payload: created.body,
      headers: created.headers,
    });
    const updated = signPayload({
      type: "organization.updated",
      data: { id: "org_u", name: "New", slug: null, public_metadata: { plan: "team" } },
    });
    const r = await fastify.inject({
      method: "POST",
      url: "/webhooks/clerk",
      payload: updated.body,
      headers: updated.headers,
    });
    expect(r.statusCode).toBe(200);
    expect(orgRows.get("org_u")).toMatchObject({ name: "New", plan: "team" });
    await fastify.close();
  });

  // 11 Nov: a personal (sign-up) org is never turned back into a company by an update without `is_personal`.
  it("organization.updated never demotes a personal org (sign-up org stays personal)", async () => {
    const { fastify, orgRows } = await buildFastify();
    orgRows.set("org_signup", {
      name: "Solo's workspace",
      plan: "individual",
      isPersonal: true,
      deletedAt: null,
      updateCount: 0,
    });
    const updated = signPayload({
      type: "organization.updated",
      data: { id: "org_signup", name: "Renamed", slug: null, public_metadata: {} },
    });
    const r = await fastify.inject({
      method: "POST",
      url: "/webhooks/clerk",
      payload: updated.body,
      headers: updated.headers,
    });
    expect(r.statusCode).toBe(200);
    expect(orgRows.get("org_signup")).toMatchObject({ name: "Renamed", isPersonal: true });
    await fastify.close();
  });

  it("organization.updated still marks an org personal when Clerk says so", async () => {
    const { fastify, orgRows } = await buildFastify();
    orgRows.set("org_flip", {
      name: "My workspace",
      plan: "team",
      isPersonal: false,
      deletedAt: null,
      updateCount: 0,
    });
    const updated = signPayload({
      type: "organization.updated",
      data: {
        id: "org_flip",
        name: "My workspace",
        slug: null,
        public_metadata: { is_personal: true },
      },
    });
    await fastify.inject({
      method: "POST",
      url: "/webhooks/clerk",
      payload: updated.body,
      headers: updated.headers,
    });
    expect(orgRows.get("org_flip")).toMatchObject({ isPersonal: true, plan: "individual" });
    await fastify.close();
  });

  it("organization.deleted → dispatches org erasure with the Clerk org id", async () => {
    // Driven via direct dispatch with an injected spy: the real eraseOrg
    // runs a multi-table transaction the lightweight stub can't model.
    // The engine's own behaviour is covered by its integration test.
    const { fastify } = await buildFastify();
    const eraseOrg = vi.fn(async (_db: unknown, clerkOrgId: string) =>
      makeEraseOrgResult(clerkOrgId)
    );
    await handleClerkEvent(
      fastify,
      { type: "organization.deleted", data: { id: "org_d" } } as never,
      {
        eraseOrg: eraseOrg as never,
      }
    );
    expect(eraseOrg).toHaveBeenCalledTimes(1);
    // adminDb handle + the CLERK org id (engine resolves the internal id).
    expect(eraseOrg).toHaveBeenCalledWith(expect.anything(), "org_d");
    await fastify.close();
  });
});

describe("clerk webhook — user.updated profile sync", () => {
  it("syncs primary email, full name, and avatar into the users row", async () => {
    const { fastify, userProfileUpdates } = await buildFastify();
    const payload = {
      type: "user.updated",
      data: {
        id: "user_x",
        email_addresses: [
          { id: "idA", email_address: "old@x.com" },
          { id: "idB", email_address: "new@x.com" },
        ],
        primary_email_address_id: "idB",
        first_name: "Ada",
        last_name: "Lovelace",
        image_url: "https://img/ada.png",
      },
    };
    const { body, headers } = signPayload(payload);
    const r = await fastify.inject({
      method: "POST",
      url: "/webhooks/clerk",
      payload: body,
      headers,
    });
    expect(r.statusCode).toBe(200);
    expect(userProfileUpdates).toHaveLength(1);
    expect(userProfileUpdates[0]).toMatchObject({
      email: "new@x.com", // the PRIMARY email, not the first
      name: "Ada Lovelace",
      avatarUrl: "https://img/ada.png",
    });
    await fastify.close();
  });

  it("falls back to the first email when no primary id matches", async () => {
    const { fastify, userProfileUpdates } = await buildFastify();
    const payload = {
      type: "user.updated",
      data: {
        id: "user_y",
        email_addresses: [{ id: "idA", email_address: "only@y.com" }],
        primary_email_address_id: "missing",
        first_name: "Grace",
      },
    };
    const { body, headers } = signPayload(payload);
    await fastify.inject({ method: "POST", url: "/webhooks/clerk", payload: body, headers });
    expect(userProfileUpdates[0]).toMatchObject({ email: "only@y.com", name: "Grace" });
    // no avatar in the payload → not written
    expect("avatarUrl" in userProfileUpdates[0]).toBe(false);
    await fastify.close();
  });

  it("is a no-op write when the payload carries no email / name / avatar", async () => {
    const { fastify, userProfileUpdates } = await buildFastify();
    const payload = {
      type: "user.updated",
      data: { id: "user_z", email_addresses: [], first_name: null, last_name: "   " },
    };
    const { body, headers } = signPayload(payload);
    const r = await fastify.inject({
      method: "POST",
      url: "/webhooks/clerk",
      payload: body,
      headers,
    });
    expect(r.statusCode).toBe(200);
    expect(userProfileUpdates).toHaveLength(0);
    await fastify.close();
  });
});

describe("handleClerkEvent direct dispatch (no signature round-trip)", () => {
  it("user.deleted resolves the user, marks deletedAt, and erases via the engine", async () => {
    const { fastify, userDeletes } = await buildFastify();
    const eraseUser = vi.fn(async (_db: unknown, userId: string) => makeEraseResult(userId));
    await handleClerkEvent(fastify, { type: "user.deleted", data: { id: "user_d" } } as never, {
      eraseUser: eraseUser as never,
    });
    // Marked for erasure...
    expect(userDeletes.get("only-user")?.applyCount).toBe(1);
    // ...then erased with the resolved INTERNAL id (not the Clerk id).
    expect(eraseUser).toHaveBeenCalledTimes(1);
    expect(eraseUser).toHaveBeenCalledWith(expect.anything(), "internal-user-id");
    await fastify.close();
  });

  it("user.deleted is a no-op when no user matches (already erased / unknown)", async () => {
    const { fastify, userDeletes, userLookup } = await buildFastify();
    userLookup.rows = []; // lookup finds nothing — the idempotent path
    const eraseUser = vi.fn(async (_db: unknown, userId: string) => makeEraseResult(userId));
    await handleClerkEvent(fastify, { type: "user.deleted", data: { id: "user_gone" } } as never, {
      eraseUser: eraseUser as never,
    });
    expect(eraseUser).not.toHaveBeenCalled();
    expect(userDeletes.size).toBe(0);
    await fastify.close();
  });

  // organizationMembership.created/deleted now PERSIST to org_memberships
  // (migration 0104) — the old "no DB write" assertion is obsolete. That
  // behaviour is covered in clerk-org-membership.test.ts with a
  // membership-aware db stub.

  it("unknown event types are accepted (200) and logged, not errored", async () => {
    const { fastify } = await buildFastify();
    const payload = {
      type: "session.created", // not handled
      data: { id: "sess_1" },
    };
    const { body, headers } = signPayload(payload);
    const r = await fastify.inject({
      method: "POST",
      url: "/webhooks/clerk",
      payload: body,
      headers,
    });
    expect(r.statusCode).toBe(200);
    await fastify.close();
  });
});

describe("clerk webhook — sign-up consent (launch blocker 3)", () => {
  it("user.created copies legal_accepted_at and the document edition", async () => {
    const { fastify, userConsentUpdates } = await buildFastify();
    const at = Date.parse("2026-10-21T09:00:00Z");
    const { body, headers } = signPayload({
      type: "user.created",
      data: { id: "user_new", legal_accepted_at: at },
    });
    const r = await fastify.inject({
      method: "POST",
      url: "/webhooks/clerk",
      payload: body,
      headers,
    });
    expect(r.statusCode).toBe(200);
    expect(userConsentUpdates).toEqual([
      { legalAcceptedAt: new Date(at), legalVersion: CURRENT_LEGAL_VERSION },
    ]);
    await fastify.close();
  });

  it("user.created without a consent timestamp (Clerk toggle off) writes nothing", async () => {
    const { fastify, userConsentUpdates } = await buildFastify();
    const { body, headers } = signPayload({
      type: "user.created",
      data: { id: "user_new", legal_accepted_at: null },
    });
    const r = await fastify.inject({
      method: "POST",
      url: "/webhooks/clerk",
      payload: body,
      headers,
    });
    expect(r.statusCode).toBe(200);
    expect(userConsentUpdates).toEqual([]);
    await fastify.close();
  });

  it("user.updated backfills consent alongside the profile sync", async () => {
    const { fastify, userConsentUpdates, userProfileUpdates } = await buildFastify();
    const at = Date.parse("2026-10-21T10:00:00Z");
    const { body, headers } = signPayload({
      type: "user.updated",
      data: { id: "user_x", first_name: "Ada", legal_accepted_at: at },
    });
    const r = await fastify.inject({
      method: "POST",
      url: "/webhooks/clerk",
      payload: body,
      headers,
    });
    expect(r.statusCode).toBe(200);
    expect(userConsentUpdates).toHaveLength(1);
    expect(userConsentUpdates[0]).toMatchObject({ legalAcceptedAt: new Date(at) });
    expect(userProfileUpdates[0]).toMatchObject({ name: "Ada" });
    await fastify.close();
  });
});
