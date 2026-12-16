/**
 * Public request-access (soft beta-gate) route tests.
 *
 * The endpoint is unauthenticated by design and writes through
 * `fastify.adminDb` (the BYPASSRLS handle) because `access_requests`
 * is RLS deny-by-default and the request carries no user context. The
 * suite stubs `adminDb` so it pins the contract the marketing page
 * depends on (validation + soft-dedupe + `{ ok: true }`), not the SQL:
 *
 *   1. Missing / malformed email → 400.
 *   2. Valid payload → 201 `{ ok: true }` and one insert.
 *   3. Over-long name → 400 (length cap).
 *   4. Duplicate email (pre-check finds a row) → 201 `{ ok: true }`
 *      with NO insert (soft dedupe, no existence leak).
 *
 * SQL behaviour (the case-insensitive unique index, RLS) is covered by
 * integration tests against a real Postgres — out of scope here.
 */

import { describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import landingRequestAccessRoutes from "../request-access.js";

/**
 * Stub the BYPASSRLS adminDb handle. `select()` resolves to
 * `existingRows` (the dedupe pre-check); `insert()` records the values
 * it was asked to write so the suite can assert insert/no-insert.
 */
function makeAdminDbStub(existingRows: unknown[], inserted: unknown[]): FastifyInstance["adminDb"] {
  const selectChain: Record<string, unknown> = {
    from: () => selectChain,
    where: () => selectChain,
    limit: () => Promise.resolve(existingRows),
  };
  return {
    select: () => selectChain,
    insert: () => ({
      values: (v: unknown) => {
        inserted.push(v);
        return { onConflictDoNothing: () => Promise.resolve(undefined) };
      },
    }),
  } as unknown as FastifyInstance["adminDb"];
}

async function build(existingRows: unknown[], inserted: unknown[]) {
  const fastify = Fastify({ logger: false });
  fastify.decorate("adminDb", makeAdminDbStub(existingRows, inserted));
  await fastify.register(landingRequestAccessRoutes);
  return fastify;
}

describe("POST /landing/request-access", () => {
  it("400s when email is missing", async () => {
    const fastify = await build([], []);
    const res = await fastify.inject({
      method: "POST",
      url: "/landing/request-access",
      payload: { name: "Ada" },
    });
    expect(res.statusCode).toBe(400);
    await fastify.close();
  });

  it("400s for a malformed email", async () => {
    const fastify = await build([], []);
    const res = await fastify.inject({
      method: "POST",
      url: "/landing/request-access",
      payload: { email: "not-an-email" },
    });
    expect(res.statusCode).toBe(400);
    await fastify.close();
  });

  it("201 { ok: true } and inserts on a valid payload", async () => {
    const inserted: unknown[] = [];
    const fastify = await build([], inserted);
    const res = await fastify.inject({
      method: "POST",
      url: "/landing/request-access",
      payload: { email: "Ada@Example.com", name: "  Ada Lovelace  ", source: "landing" },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ ok: true });
    expect(inserted).toHaveLength(1);
    // Email lower-cased; name trimmed; source carried through.
    expect(inserted[0]).toMatchObject({
      email: "ada@example.com",
      name: "Ada Lovelace",
      source: "landing",
    });
    await fastify.close();
  });

  it("400s when name exceeds the length cap", async () => {
    const fastify = await build([], []);
    const res = await fastify.inject({
      method: "POST",
      url: "/landing/request-access",
      payload: { email: "ada@example.com", name: "x".repeat(201) },
    });
    expect(res.statusCode).toBe(400);
    await fastify.close();
  });

  it("201 { ok: true } WITHOUT inserting when the email already exists", async () => {
    const inserted: unknown[] = [];
    const fastify = await build([{ id: "11111111-1111-1111-1111-111111111111" }], inserted);
    const res = await fastify.inject({
      method: "POST",
      url: "/landing/request-access",
      payload: { email: "ada@example.com" },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ ok: true });
    expect(inserted).toHaveLength(0);
    await fastify.close();
  });
});
