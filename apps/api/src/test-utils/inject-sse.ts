/**
 * Route-level test harness for SSE endpoints — Sprint 7 shape.
 *
 * The three backfilled tests in
 * `routes/moe/__tests__/run-{happy,failover,abort}.test.ts` consume
 * `POST /workspaces/:id/moe/run`, which streams an indefinite
 * sequence of `data: {...}` frames. `fastify.inject()` buffers the
 * full response before returning, so it can't observe intermediate
 * events; the harness instead binds Fastify to a random port and
 * lets tests use `fetch` with an async iterator.
 *
 * Auth path (Sprint 7 change):
 *   - The Clerk auth plugin's `NODE_ENV !== "production"` bypass is
 *     the harness's only entry point. We mint no JWT; tests just
 *     send an `x-test-user-id: <uuid>` header on every request.
 *   - The plugin does real DB lookups for user / org, so the
 *     harness decorates `fastify.db` with a stub that returns the
 *     fixture rows. Workspace access + authz reads go through the
 *     same stub.
 *
 * The harness still:
 *   - loads the real `@simplesurface/registry` (skill + tool behaviour is
 *     part of what the Moe tests verify),
 *   - exposes `injectSseStream(path, body) => AsyncIterable<SseEvent>`.
 */

import Fastify, { type FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import clerkAuthPlugin from "../plugins/clerk-auth.js";
import registryPlugin from "../plugins/registry.js";
import { createCostCap } from "../lib/cost-caps.js";
import { listOrgAdminNames } from "../lib/credits/org-billing.js";
import { provisionAccount } from "../lib/credits/provisioning.js";
import { isUniqueViolation } from "../db/pg-error.js";
import { registerOrchestratorRoute } from "../routes/moe/orchestrator.js";
import moeRunsRoutes from "../routes/workspaces/moe-runs.js";
import type { OrchestratorRouteOptions } from "../routes/moe/orchestrator.js";

/* ── SSE event shape ─────────────────────────────────────────── */

/**
 * Parsed `data: ...\n\n` frame. The orchestrator always emits JSON
 * objects with a `type` field, so the harness normalises to that.
 */
export interface SseEvent {
  type: string;
  [key: string]: unknown;
}

/* ── Fixtures + mock DB ──────────────────────────────────────── */

export interface HarnessFixtures {
  userId: string;
  clerkUserId: string;
  email: string;
  orgId: string;
  clerkOrgId: string;
  workspaceId: string;
  /** Role the mock DB reports for this user in this workspace. */
  role: "owner" | "editor" | "viewer";
  /** The caller's Clerk org role (e.g. "org:admin"), sent as `x-test-org-role` when set. */
  orgRole?: string;
}

const DEFAULT_FIXTURES: HarnessFixtures = {
  userId: "00000000-0000-0000-0000-00000000e001",
  clerkUserId: "test_user_001",
  email: "harness@localhost.test",
  orgId: "00000000-0000-0000-0000-00000000e003",
  clerkOrgId: "test_org_001",
  workspaceId: "00000000-0000-0000-0000-00000000e002",
  role: "owner",
};

/**
 * Drizzle-shaped stub that returns the fixture row whenever the
 * Clerk auth plugin or authz helper selects from `users`, `orgs`,
 * or `workspace_members`. The shape is intentionally narrow: a
 * single row, well-formed for the fields these paths read. If a
 * future test needs additional coverage (cross-org, multi-user),
 * extend this with a table-aware dispatcher rather than reaching
 * for `vi.mock`.
 *
 * The stub supports both direct `.from(table).where(...).limit(N)`
 * chains AND a `.then(cb)` tail for code that awaits the query
 * builder without calling `.execute()`. Insert chains are a no-op
 * (return empty rows); the Clerk plugin's lazy-upsert then falls
 * through to the SELECT branch which returns the fixture row.
 */
function makeStubDb(fixtures: HarnessFixtures): unknown {
  const stubRow = {
    id: fixtures.userId,
    email: fixtures.email,
    name: "Harness User",
    clerkUserId: fixtures.clerkUserId,
    role: fixtures.role,
  };
  const orgRow = { id: fixtures.orgId, clerkOrgId: fixtures.clerkOrgId };

  function makeThenable<T>(rows: T[]) {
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
      innerJoin() {
        return chain;
      },
      leftJoin() {
        return chain;
      },
      orderBy() {
        return chain;
      },
      groupBy() {
        return chain;
      },
      offset() {
        return chain;
      },
      // `.for("update")` — row-lock clause used by settleUsageForRun's
      // event claim (fix A1). A no-op in stub mode (no real rows to lock).
      for() {
        return chain;
      },
      then<U>(cb: (r: T[]) => U) {
        return Promise.resolve(cb(rows));
      },
    };
    return chain;
  }

  // Sprint 7.2: withRLS calls `tx.execute(sql\`SELECT set_config…\`)`
  // before invoking the user callback and `requireWorkspaceAccess`
  // runs `tx.select().from(workspace_members)…` inside. The stub
  // `tx` therefore needs both a no-op `execute` AND the same
  // `select` / `insert` surface as the outer db handle.
  //
  // Sprint 8 extends this with `update`, a smarter `select`
  // discriminator (so moe_runs lookups fall through to "no such
  // run → fresh start"), and an `execute` that recognises the
  // COUNT / next-seq shape from the persistence module.
  const stubDb = {
    select(shape?: Record<string, unknown>) {
      const keys = shape ? Object.keys(shape) : [];
      // Org resolver: `{ id }` keyed against orgs.
      if (keys.length === 1 && keys[0] === "id") {
        return makeThenable([orgRow]);
      }
      // User-visible model catalog (`moe_models`, GET /models).
      if (keys.includes("modelId") && keys.includes("isDefault") && keys.includes("sortOrder")) {
        return makeThenable([
          {
            modelId: "claude-sonnet-4-6",
            isDefault: true,
            sortOrder: 0,
          },
        ]);
      }
      // moe_runs existence check in persistence.startOrContinueRun
      // uses `{ id, workspaceId }`. Under the stub we always report
      // "not found" so every call takes the fresh-start path —
      // stub-mode tests don't exercise continuation semantics (those
      // use `useRealDb: true`).
      if (keys.length === 2 && keys.includes("id") && keys.includes("workspaceId")) {
        return makeThenable<unknown>([]);
      }
      return makeThenable([stubRow]);
    },
    insert() {
      const chain = {
        values() {
          return chain;
        },
        onConflictDoNothing() {
          return chain;
        },
        returning() {
          // Some orchestrator writes destructure `[row] = …` and
          // read row.id. Synthesise a stable id so those reads
          // don't throw under stub mode.
          return Promise.resolve([{ id: randomUUID() }]);
        },
        then<U>(cb: (r: unknown[]) => U) {
          return Promise.resolve(cb([]));
        },
      };
      return chain;
    },
    update() {
      // finalizeRun / appendMessage's last_message_at bump / run
      // status updates all reach this branch. Chain .set().where()
      // and optionally .returning().
      const chain = {
        set() {
          return chain;
        },
        where() {
          return chain;
        },
        returning() {
          return Promise.resolve([{ id: randomUUID() }]);
        },
        then<U>(cb: (r: unknown[]) => U) {
          return Promise.resolve(cb([]));
        },
      };
      return chain;
    },
    execute(query?: { queryChunks?: Array<{ value?: string[] } | string> }) {
      // Sprint 8: pattern-match the two SQL shapes the orchestrator
      // runs through `tx.execute`:
      //   - `SET LOCAL …`: no rows expected.
      //   - `SELECT COUNT(*)::int AS count …`: the continuation
      //     prior-message-count query. Return 0 so stub mode always
      //     reports "no prior history".
      //   - `SELECT COALESCE(MAX(sequence_num), 0) + 1 AS next_seq …`:
      //     appendMessage's next-sequence computation. Return 1.
      const chunks = Array.isArray(query?.queryChunks) ? query!.queryChunks! : [];
      const rawSql = chunks
        .map((c) => (typeof c === "string" ? c : Array.isArray(c?.value) ? c.value.join(" ") : ""))
        .join(" ");
      if (rawSql.includes("next_seq")) {
        return Promise.resolve([{ next_seq: 1 }]);
      }
      if (rawSql.includes("AS count")) {
        return Promise.resolve([{ count: 0 }]);
      }
      return Promise.resolve([]);
    },
    transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(stubDb),
  };
  return stubDb;
}

/* ── Harness construction ────────────────────────────────────── */

export interface HarnessOptions {
  fixtures?: Partial<HarnessFixtures>;
  orchestrator?: OrchestratorRouteOptions;
  /**
   * Sprint 8: when set, swap the in-memory stub DB for a real
   * Postgres connection backed by `DATABASE_URL` (runtime role)
   * + `MIGRATIONS_DATABASE_URL` (migrator). Also mounts the
   * `moe-runs` CRUD endpoints. Tests that need genuine persistence
   * (multi-turn rehydration, run-row writes) flip this on; pure
   * SSE-shape tests leave it off to stay hermetic.
   */
  useRealDb?: boolean;
  /**
   * Stand-in for `fastify.redis`. Left out, the harness decorates it
   * `null` — exactly like a deployment without `REDIS_URL` — so resume,
   * grace keep-alive and the explicit cancel are all inert. Tests that
   * need those paths pass a fake client (see run-cancel-stop-reason).
   */
  redis?: FastifyInstance["redis"];
  /** More routes to mount before the server starts listening (e.g. the /moe/update routes with fakes). */
  routes?: (fastify: FastifyInstance) => Promise<void>;
}

export interface Harness {
  fastify: FastifyInstance;
  baseUrl: string;
  fixtures: HarnessFixtures;
  /**
   * Open an SSE stream and yield parsed events. Sends the Sprint-7
   * `x-test-user-id` header on every request so the Clerk auth
   * plugin's dev bypass activates. Passes `x-test-clerk-org-id` so
   * the plugin resolves `activeOrgId` + `activeClerkOrgId` to the
   * harness fixture's values.
   */
  injectSseStream(path: string, body: unknown, signal?: AbortSignal): AsyncGenerator<SseEvent>;
  close(): Promise<void>;
  /** Real-DB migrator handle for test-side fixture seeding. Null unless useRealDb=true. */
  migratorClient: ReturnType<typeof postgres> | null;
}

export async function createHarness(options: HarnessOptions = {}): Promise<Harness> {
  const fixtures: HarnessFixtures = { ...DEFAULT_FIXTURES, ...(options.fixtures ?? {}) };

  // Explicit NODE_ENV so the Clerk auth plugin's bypass check
  // passes even if the vitest run env is odd.
  process.env.NODE_ENV =
    process.env.NODE_ENV === "production" ? "test" : (process.env.NODE_ENV ?? "test");

  // pluginTimeout: Fastify defaults to 10s for each plugin's boot. The
  // registry plugin walks `<api-root>/personas/` + `registry-tools/`,
  // parses ~50 markdown/JSON files, and validates them through zod. In
  // isolation that's ~1-2s; under vitest's 3-fork parallelism + turbo's
  // concurrent apps/api + apps/web runs, disk I/O contention pushes it
  // past 10s in a non-trivial fraction of runs. Bumping to 40s matches
  // the vitest `hookTimeout` we already use — same envelope, same
  // rationale: the harness boots a real production-shape app, so its
  // plugin-boot budget must reflect the test-time I/O reality. Don't
  // confuse this with a band-aid testTimeout bump — the registry-load
  // cost is real, measured, and bounded; we're sizing the budget to
  // fit the work, not papering over an unbounded slowdown.
  const fastify = Fastify({ logger: false, pluginTimeout: 40_000 });

  // Real-DB mode retains its own connection handles so the test
  // can both (a) seed fixtures via the elevated migrator
  // connection and (b) let the production-shape code use the
  // runtime (least-privilege) connection via fastify.db.
  let runtimeClient: ReturnType<typeof postgres> | null = null;
  let migratorClient: ReturnType<typeof postgres> | null = null;
  if (options.useRealDb) {
    const runtimeUrl = process.env.DATABASE_URL;
    const migratorUrl = process.env.MIGRATIONS_DATABASE_URL || runtimeUrl;
    if (!runtimeUrl) {
      throw new Error("createHarness({ useRealDb: true }) requires DATABASE_URL to be set");
    }
    runtimeClient = postgres(runtimeUrl, { max: 4, idle_timeout: 5 });
    migratorClient = postgres(migratorUrl!, { max: 2, idle_timeout: 5 });
    fastify.decorate("db", drizzle(runtimeClient) as unknown as FastifyInstance["db"]);
    fastify.decorate("adminDb", drizzle(migratorClient) as unknown as FastifyInstance["adminDb"]);
    // A minimum model registry (moe_models) for the routes that list it (GET /models). The orchestrator no longer
    // reads it (A4: Moe's models are the Bench's). Seeded once per harness; idempotent (unique on model_id) and never
    // cleaned up, so concurrent suites sharing the DB can't race it.
    await migratorClient`
      INSERT INTO moe_models (model_id, enabled, user_visible, is_default, sort_order)
      VALUES ('claude-sonnet-4-6', true, true, true, 0)
      ON CONFLICT (model_id) DO NOTHING`;
  } else {
    const stubDb = makeStubDb(fixtures);
    fastify.decorate("db", stubDb as unknown as FastifyInstance["db"]);
    // The auth plugin's lazy org-upsert runs on the BYPASSRLS handle
    // since migration 0084 (`orgs` is FORCE-RLS'd). In the stub
    // harness both handles are the same in-memory fake.
    fastify.decorate("adminDb", stubDb as unknown as FastifyInstance["adminDb"]);
  }
  fastify.decorate("redis", options.redis ?? null);
  fastify.decorate("costCap", createCostCap(undefined));
  // Mirror plugins/db.ts — the moe run-gate lazily provisions a missing
  // billing account through this decorator (never `fastify.adminDb`
  // directly). Best-effort + unique-violation-safe, exactly like prod.
  fastify.decorate("orgAdminNames", async (orgId: string): Promise<string[]> => {
    try {
      return await listOrgAdminNames(fastify.adminDb, orgId);
    } catch {
      return [];
    }
  });
  fastify.decorate("ensureUserBillingAccount", async (userId: string): Promise<void> => {
    try {
      await provisionAccount(fastify.adminDb, { ownerType: "user", ownerId: userId });
    } catch (err) {
      if (!isUniqueViolation(err)) {
        fastify.log.error({ err, userId }, "lazy credit-account provision failed (test harness)");
      }
    }
  });

  await fastify.register(clerkAuthPlugin, {
    // No Clerk verification in tests — the header bypass owns the
    // auth path. If a test later wants to exercise the production
    // Clerk path, pass `verifyTokenOverride` in the harness options.
  });
  await fastify.register(registryPlugin);

  await registerOrchestratorRoute(fastify, {
    skipApiKeyCheck: true,
    // The sizing step is a real model call, so route tests get a fixed plan unless they ask for their own.
    planTurn: async () => ({ depth: "standard" as const, why: "", angles: [] }),
    ...options.orchestrator,
  });

  if (options.useRealDb) {
    // Only mount the CRUD endpoints when a real DB is attached —
    // they'd crash on the stub (which doesn't implement the full
    // `.from().where().orderBy()` chain).
    await fastify.register(moeRunsRoutes);
  }

  if (options.routes) await options.routes(fastify);

  await fastify.listen({ port: 0, host: "127.0.0.1" });
  const address = fastify.server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  async function* injectSseStream(
    path: string,
    body: unknown,
    signal?: AbortSignal
  ): AsyncGenerator<SseEvent> {
    const response = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        // Sprint 7: dev bypass — the plugin pulls the fixture row
        // from `fastify.db` and synthesizes an AuthUser. Paired
        // with the active org header so the Moe orchestrator can
        // pass a non-null orgId into `withRLS`.
        "x-test-user-id": fixtures.userId,
        "x-test-clerk-org-id": fixtures.clerkOrgId,
        ...(fixtures.orgRole ? { "x-test-org-role": fixtures.orgRole } : {}),
      },
      body: JSON.stringify(body),
      signal,
    });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(
        `SSE request failed: ${response.status} ${response.statusText} — ${text.slice(0, 500)}`
      );
    }
    if (!response.body) {
      throw new Error("SSE response had no body");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let sep = buffer.indexOf("\n\n");
        while (sep !== -1) {
          const frame = buffer.slice(0, sep).trim();
          buffer = buffer.slice(sep + 2);
          // Inc 8.6a — frames now carry a leading `id: N` line before the
          // `data:` line, so find the data line WITHIN the frame (mirrors
          // the web client's parser). Comment frames (`: ping`) and the
          // id-only line are ignored.
          const dataLine = frame.split("\n").find((l) => l.startsWith("data:"));
          if (dataLine) {
            const payload = dataLine.slice(5).trim();
            yield JSON.parse(payload) as SseEvent;
          }
          sep = buffer.indexOf("\n\n");
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  return {
    fastify,
    baseUrl,
    fixtures,
    injectSseStream,
    async close() {
      await fastify.close();
      if (runtimeClient) await runtimeClient.end();
      if (migratorClient) await migratorClient.end();
    },
    // Sprint 8: only defined when useRealDb=true. Lets tests seed
    // fixture rows via the elevated migrator connection before
    // making requests. Read once per harness; tests that want
    // multiple queries can capture the handle.
    migratorClient,
  };
}

/* ── Tiny helpers for tests ─────────────────────────────────── */

export async function collectSse(stream: AsyncGenerator<SseEvent>): Promise<SseEvent[]> {
  const out: SseEvent[] = [];
  for await (const event of stream) out.push(event);
  return out;
}

export function newSessionId(): string {
  return randomUUID();
}
