/**
 * Enterprise-readiness Phase 0.4 — org membership persistence.
 *
 * `organizationMembership.created/deleted` used to only log; they now
 * mirror Clerk membership into `org_memberships` (migration 0104) via
 * adminDb. These tests drive `handleClerkEvent` directly with a
 * membership-aware db stub (the shared `makeWebhookDb` in clerk.test.ts
 * models only the org/user paths).
 *
 * The stub distinguishes the two lookups by table name (getTableName),
 * models `insert().values().onConflictDoUpdate()` and `delete().where()`,
 * and keeps one membership per (org, user) — mirroring the real unique
 * index. Tests use a single membership, so the delete stub clears the
 * store rather than parsing the (opaque) drizzle where-clause.
 */

import { describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { getTableName } from "drizzle-orm";
import clerkWebhookRoutes, { handleClerkEvent } from "../clerk.js";

interface MembershipRow {
  orgId: string;
  userId: string;
  role: string;
  clerkMembershipId: string | null;
  updateCount: number;
}

/**
 * `orgId: null` / `userId: null` simulate the org or user not being
 * materialised yet (the skip-with-log race path).
 */
function makeMembershipDb(opts: { orgId?: string | null; userId?: string | null } = {}) {
  const orgId = opts.orgId === undefined ? "org-internal-1" : opts.orgId;
  const userId = opts.userId === undefined ? "user-internal-1" : opts.userId;
  const memberships = new Map<string, MembershipRow>();
  /** K3: the raw statements run (leaving the company's workspaces on membership.deleted). */
  const executed: unknown[] = [];
  const key = (o: string, u: string) => `${o}:${u}`;

  const adminDb = {
    select() {
      let tableName = "";
      const chain = {
        from(table: unknown) {
          try {
            tableName = getTableName(table as never);
          } catch {
            tableName = "";
          }
          return chain;
        },
        where() {
          return chain;
        },
        limit() {
          if (tableName === "orgs") return Promise.resolve(orgId ? [{ id: orgId }] : []);
          if (tableName === "users") return Promise.resolve(userId ? [{ id: userId }] : []);
          return Promise.resolve([]);
        },
      };
      return chain;
    },
    insert(table: unknown) {
      let tableName = "";
      try {
        tableName = getTableName(table as never);
      } catch {
        tableName = "";
      }
      const chain = {
        _values: null as Record<string, unknown> | null,
        values(v: Record<string, unknown>) {
          chain._values = v;
          return chain;
        },
        onConflictDoUpdate(args: { set: Record<string, unknown> }) {
          if (tableName === "org_memberships" && chain._values) {
            const v = chain._values;
            const k = key(v.orgId as string, v.userId as string);
            const existing = memberships.get(k);
            if (existing) {
              memberships.set(k, {
                ...existing,
                role: (args.set.role as string) ?? existing.role,
                clerkMembershipId:
                  (args.set.clerkMembershipId as string) ?? existing.clerkMembershipId,
                updateCount: existing.updateCount + 1,
              });
            } else {
              memberships.set(k, {
                orgId: v.orgId as string,
                userId: v.userId as string,
                role: v.role as string,
                clerkMembershipId: (v.clerkMembershipId as string) ?? null,
                updateCount: 0,
              });
            }
          }
          return Promise.resolve();
        },
      };
      return chain;
    },
    execute(q: unknown) {
      executed.push(q);
      return Promise.resolve([]);
    },
    delete(table: unknown) {
      let tableName = "";
      try {
        tableName = getTableName(table as never);
      } catch {
        tableName = "";
      }
      const chain = {
        where() {
          if (tableName === "org_memberships") memberships.clear();
          return Promise.resolve();
        },
      };
      return chain;
    },
  };

  return { adminDb, memberships, executed };
}

async function buildFastify(opts: { orgId?: string | null; userId?: string | null } = {}) {
  const { adminDb, memberships, executed } = makeMembershipDb(opts);
  const fastify = Fastify({ logger: false });
  fastify.decorate("db", adminDb as unknown as FastifyInstance["db"]);
  fastify.decorate("adminDb", adminDb as unknown as FastifyInstance["adminDb"]);
  await fastify.register(clerkWebhookRoutes);
  return { fastify, memberships, executed };
}

function membershipEvent(
  type:
    | "organizationMembership.created"
    | "organizationMembership.updated"
    | "organizationMembership.deleted",
  over: { id?: string; clerkOrgId?: string; clerkUserId?: string; role?: string | null } = {}
) {
  return {
    type,
    data: {
      id: over.id ?? "omem_1",
      organization: { id: over.clerkOrgId ?? "org_a" },
      public_user_data: { user_id: over.clerkUserId ?? "user_a" },
      ...(over.role !== undefined ? { role: over.role } : {}),
    },
  } as never;
}

describe("clerk webhook — org membership persistence (0.4)", () => {
  it("organizationMembership.created upserts a row and normalises the role", async () => {
    const { fastify, memberships } = await buildFastify();
    await handleClerkEvent(
      fastify,
      membershipEvent("organizationMembership.created", { role: "org:admin" })
    );
    expect(memberships.size).toBe(1);
    expect([...memberships.values()][0]).toMatchObject({
      orgId: "org-internal-1",
      userId: "user-internal-1",
      role: "admin", // "org:" prefix stripped
      clerkMembershipId: "omem_1",
    });
    await fastify.close();
  });

  it("defaults the role to 'member' when the event carries none", async () => {
    const { fastify, memberships } = await buildFastify();
    await handleClerkEvent(fastify, membershipEvent("organizationMembership.created"));
    expect([...memberships.values()][0].role).toBe("member");
    await fastify.close();
  });

  it("replay is idempotent — upserts in place, no duplicate row", async () => {
    const { fastify, memberships } = await buildFastify();
    await handleClerkEvent(
      fastify,
      membershipEvent("organizationMembership.created", { role: "org:member" })
    );
    await handleClerkEvent(
      fastify,
      membershipEvent("organizationMembership.created", { role: "org:admin" })
    );
    expect(memberships.size).toBe(1);
    const row = [...memberships.values()][0];
    expect(row.updateCount).toBe(1); // second apply was an UPDATE
    expect(row.role).toBe("admin"); // role change refreshed in place
    await fastify.close();
  });

  it("organizationMembership.updated upserts the role change on an existing membership", async () => {
    const { fastify, memberships } = await buildFastify();
    await handleClerkEvent(
      fastify,
      membershipEvent("organizationMembership.created", { role: "org:member" })
    );
    await handleClerkEvent(
      fastify,
      membershipEvent("organizationMembership.updated", { role: "org:admin" })
    );
    expect(memberships.size).toBe(1);
    const row = [...memberships.values()][0];
    expect(row.role).toBe("admin");
    expect(row.updateCount).toBe(1); // the .updated event applied an UPDATE, not an INSERT
    await fastify.close();
  });

  it("replaying the same organizationMembership.updated event is a no-op (same end state)", async () => {
    const { fastify, memberships } = await buildFastify();
    await handleClerkEvent(
      fastify,
      membershipEvent("organizationMembership.created", { role: "org:member" })
    );
    await handleClerkEvent(
      fastify,
      membershipEvent("organizationMembership.updated", { role: "org:admin" })
    );
    await handleClerkEvent(
      fastify,
      membershipEvent("organizationMembership.updated", { role: "org:admin" })
    );
    expect(memberships.size).toBe(1);
    expect([...memberships.values()][0].role).toBe("admin");
    await fastify.close();
  });

  it("organizationMembership.deleted removes the mirror row", async () => {
    const { fastify, memberships, executed } = await buildFastify();
    await handleClerkEvent(fastify, membershipEvent("organizationMembership.created"));
    expect(memberships.size).toBe(1);
    expect(executed).toHaveLength(0);
    await handleClerkEvent(fastify, membershipEvent("organizationMembership.deleted"));
    expect(memberships.size).toBe(0);
    // K3: and the person leaves the company's workspaces they don't own (DB-tested in people-db.test.ts).
    expect(executed).toHaveLength(1);
    await fastify.close();
  });

  it("skips the mirror write when the user is not materialised yet (race)", async () => {
    const { fastify, memberships } = await buildFastify({ userId: null });
    await handleClerkEvent(fastify, membershipEvent("organizationMembership.created"));
    expect(memberships.size).toBe(0);
    await fastify.close();
  });

  it("skips the mirror write when the org is not materialised yet (race)", async () => {
    const { fastify, memberships } = await buildFastify({ orgId: null });
    await handleClerkEvent(fastify, membershipEvent("organizationMembership.created"));
    expect(memberships.size).toBe(0);
    await fastify.close();
  });
});
