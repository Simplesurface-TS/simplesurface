/**
 * Shared adminDb stub for Sprint 19 PR 2 admin-route unit tests.
 *
 * Why a separate stub helper instead of inline-per-file: every new
 * admin route hits two distinct DB-call shapes during a single
 * request:
 *
 *   1. The `requirePlatformAdmin` preHandler's user-role lookup —
 *      `select({ role, isAdmin }).from(users).where(eq(users.id, X)).limit(1)`.
 *      The stub must return the seeded users row here so the
 *      admin-success branch is exercised.
 *
 *   2. The route body's own queries — anywhere from one simple
 *      `.from(orgs).where().limit(1)` to a multi-join GROUP BY. The
 *      stub returns an empty array for all of these so the route's
 *      "no rows" branches fire (e.g. 404 user_not_found) and we can
 *      assert the audit shape without seeding a real DB.
 *
 * Fingerprinting the auth-check: it's the only call whose select
 * shape contains exactly the keys { role, isAdmin } (two keys, no
 * more, no less). Every route-body select has a different shape.
 * Branching off that signature lets one stub handle both cases
 * cleanly without per-call ordering tricks.
 */

import type { FastifyInstance } from "fastify";

export interface UserRow {
  id: string;
  role: string | null;
  isAdmin: boolean | null;
}

export interface AdminDbStubResult {
  db: FastifyInstance["adminDb"];
  audits: Array<Record<string, unknown>>;
}

const AUTH_CHECK_KEYS = ["role", "isAdmin"];

function isAuthCheckSelect(shape: unknown): boolean {
  if (!shape || typeof shape !== "object") return false;
  const keys = Object.keys(shape as Record<string, unknown>);
  if (keys.length !== AUTH_CHECK_KEYS.length) return false;
  return AUTH_CHECK_KEYS.every((k) => keys.includes(k));
}

/**
 * Build an adminDb stub that:
 *   - Returns the seeded users row for the `requirePlatformAdmin`
 *     auth-check select.
 *   - Returns an empty array for every other read shape.
 *   - Captures every insert(...).values(...) call into the `audits`
 *     array (the audit helper writes there).
 */
export function makeAdminDbStub(
  seedUsers: UserRow[],
  adminAuthUserId: string | null
): AdminDbStubResult {
  const byId = new Map<string, UserRow>(seedUsers.map((u) => [u.id, u]));
  const audits: Array<Record<string, unknown>> = [];

  /** A chain that resolves to the given array at every await point. */
  function makeRouteBodyChain<T>(rows: T[]) {
    const chain: Record<string, unknown> = {
      from: () => chain,
      leftJoin: () => chain,
      innerJoin: () => chain,
      where: () => chain,
      groupBy: () => chain,
      orderBy: () => chain,
      limit: () => chain,
      offset: () => chain,
      // Make every node `await`-able. Resolves to the canned rows.
      then(onFulfilled: (value: T[]) => unknown) {
        return Promise.resolve(rows).then(onFulfilled);
      },
    };
    return chain;
  }

  /** A chain that returns the seeded admin row from .limit(1). */
  function makeAuthCheckChain(): Record<string, unknown> {
    const chain: Record<string, unknown> = {
      from: () => chain,
      where: () => chain,
      async limit() {
        if (!adminAuthUserId) return [];
        const row = byId.get(adminAuthUserId);
        return row ? [{ role: row.role, isAdmin: row.isAdmin }] : [];
      },
    };
    return chain;
  }

  const db = {
    select(shape: unknown) {
      return isAuthCheckSelect(shape) ? makeAuthCheckChain() : makeRouteBodyChain([]);
    },
    insert() {
      return {
        async values(values: Record<string, unknown>) {
          audits.push(values);
        },
      };
    },
    // Used by the /admin/users list endpoint's raw SQL path.
    async execute() {
      return [];
    },
  };

  return { db: db as unknown as FastifyInstance["adminDb"], audits };
}
