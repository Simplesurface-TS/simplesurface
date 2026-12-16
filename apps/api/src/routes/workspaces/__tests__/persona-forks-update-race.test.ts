// @vitest-environment node

/**
 * PUT /workspaces/:workspaceId/persona-forks/:personaName — the
 * concurrent-delete race between the existence SELECT and the UPDATE
 * (FIXES-AUDIT-2026-07-10 §Round 2 register, PR 7).
 *
 * `persona-forks.ts` had zero test coverage before this file. Rather than
 * stand up a full Clerk + real-Postgres harness for one guard, this mocks
 * `db.transaction` directly (the same shape `withRLS` reduces to — see
 * `db/with-rls.ts`: `withRLS(db, ctx, fn) === db.transaction(fn)`) and
 * `requireWorkspaceAccess` (its own DB round-trip, irrelevant to the race
 * under test). Mirrors the `makeMockDb` approach in
 * `registry-tools/__tests__/read_document.test.ts`.
 *
 * The file transitively imports the drizzle DB layer (via persona-forks.ts
 * → db/schema.js), so — same as read_document.test.ts — this suite is
 * CI-only: the Windows box's require(esm) cycle fails to even LOAD the
 * module locally (not just run the tests), so this file's revert-catching
 * behavior could not be hand-verified pre-merge the way the other PRs in
 * this queue's tests were. CI is the sole arbiter here.
 */
import { describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import type { AuthUser } from "../../../plugins/clerk-auth.js";

vi.mock("../../../lib/authz.js", () => ({
  requireWorkspaceAccess: vi.fn().mockResolvedValue({ role: "editor" }),
}));

import personaForksRoutes from "../persona-forks.js";

const authUser: AuthUser = {
  id: "00000000-0000-0000-0000-00000000aaaa",
  clerkUserId: "clerk_test",
  email: "u@rls.test",
  displayName: "Test",
  activeOrgId: "00000000-0000-0000-0000-00000000bbbb",
  activeClerkOrgId: "clerk_org_test",
};

/**
 * A `db.transaction`-shaped stub exercising exactly the PUT handler's
 * query chain: `tx.select().from().where().limit()` (existence check),
 * then EITHER `tx.update()...returning()` (existing row) or
 * `tx.insert()...returning()` (new row). `updateReturns` scripts the
 * update's `.returning()` result — `[]` simulates the race (another
 * session deleted the row between the SELECT and this UPDATE).
 */
function makeMockDb(opts: { existingRow: unknown; updateReturns: unknown[] }) {
  const tx = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => (opts.existingRow ? [opts.existingRow] : []),
        }),
      }),
    }),
    update: () => ({
      set: () => ({
        where: () => ({
          returning: async () => opts.updateReturns,
        }),
      }),
    }),
    insert: () => ({
      values: () => ({
        returning: async () => [],
      }),
    }),
    execute: async () => undefined,
  };
  return {
    transaction: async (fn: (tx: unknown) => unknown) => fn(tx),
  } as never;
}

async function buildApp(db: unknown) {
  const fastify = Fastify({ logger: false });
  fastify.decorate("db", db as never);
  fastify.decorate("authenticate", async (request: { authUser?: AuthUser }) => {
    request.authUser = authUser;
  });
  await fastify.register(personaForksRoutes);
  await fastify.ready();
  return fastify;
}

describe("PUT /workspaces/:workspaceId/persona-forks/:personaName — update race (FIXES-AUDIT-2026-07-10 §Round 2)", () => {
  it("404s instead of throwing when the fork is deleted between the SELECT and the UPDATE", async () => {
    const db = makeMockDb({
      existingRow: { id: "fork-1", workspaceId: "ws-1", personaName: "moe-analyst" },
      updateReturns: [], // the race: 0 rows matched
    });
    const fastify = await buildApp(db);
    try {
      const resp = await fastify.inject({
        method: "PUT",
        url: "/workspaces/ws-1/persona-forks/moe-analyst",
        payload: { promptBody: "New body", baseVersion: "v1" },
      });
      expect(resp.statusCode).toBe(404);
      expect(resp.json()).toEqual({ error: "persona_fork_not_found" });
    } finally {
      await fastify.close();
    }
  });

  it("200s normally when the UPDATE actually matches a row (no race)", async () => {
    const updatedRow = {
      id: "fork-1",
      workspaceId: "ws-1",
      personaName: "moe-analyst",
      promptBody: "New body",
      baseVersion: "v1",
      createdBy: authUser.id,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const db = makeMockDb({
      existingRow: { id: "fork-1", workspaceId: "ws-1", personaName: "moe-analyst" },
      updateReturns: [updatedRow],
    });
    const fastify = await buildApp(db);
    try {
      const resp = await fastify.inject({
        method: "PUT",
        url: "/workspaces/ws-1/persona-forks/moe-analyst",
        payload: { promptBody: "New body", baseVersion: "v1" },
      });
      expect(resp.statusCode).toBe(200);
      expect(resp.json().prompt_body).toBe("New body");
    } finally {
      await fastify.close();
    }
  });
});
