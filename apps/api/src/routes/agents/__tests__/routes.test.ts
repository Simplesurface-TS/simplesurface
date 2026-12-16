/**
 * Agent CRUD route integration tests (PR-A).
 *
 * Mirrors the connectors harness: a real Fastify instance with a stub `db`
 * decoration, a stub `skillRegistry`, and an x-test-user-id auth bypass, so
 * the routes run end-to-end without a real DB or Clerk.
 *
 * What this guards:
 *   - every route 401s without auth
 *   - POST persists the instructions/skills/tools and 201s
 *   - POST 400s on an unknown skill (validated against the skill registry)
 *   - GET lists the caller's agents
 *   - PATCH merges + 200s
 *   - DELETE soft-deletes (204; 404 when absent)
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";

interface DbStubState {
  selectRows: Record<string, unknown>[];
  lastInsertValues: Record<string, unknown> | null;
  lastUpdateValues: Record<string, unknown> | null;
  updateReturns: Record<string, unknown>[];
}

const NOW = new Date("2026-06-08T00:00:00.000Z");

function synthRow(values: Record<string, unknown>): Record<string, unknown> {
  return {
    id: "gen-id-1",
    ownerUserId: "user-1",
    orgId: null,
    name: "Agent",
    description: "",
    instructions: "",
    model: "claude-sonnet-4-6",
    allowedSkills: [],
    allowedTools: [],
    enabled: true,
    status: "published",
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    ...values,
  };
}

function makeStubDb(state: DbStubState): unknown {
  const stubDb = {
    select() {
      const chain: Record<string, unknown> = {};
      const ret = () => chain;
      chain.from = ret;
      chain.where = ret;
      chain.orderBy = ret;
      chain.limit = ret;
      chain.for = ret; // .for("update") row-lock — no-op in the stub
      (chain as { then: unknown }).then = <U>(cb: (r: unknown) => U) =>
        Promise.resolve(cb(state.selectRows));
      return chain;
    },
    insert() {
      const chain = {
        values(v: Record<string, unknown>) {
          state.lastInsertValues = v;
          return chain;
        },
        returning() {
          return Promise.resolve([synthRow(state.lastInsertValues ?? {})]);
        },
      };
      return chain;
    },
    update() {
      const chain = {
        set(v: Record<string, unknown>) {
          state.lastUpdateValues = v;
          return chain;
        },
        where() {
          return chain;
        },
        returning() {
          return Promise.resolve(state.updateReturns);
        },
      };
      return chain;
    },
    execute() {
      return Promise.resolve([]);
    },
    transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(stubDb),
  };
  return stubDb;
}

async function buildHarness(
  state: DbStubState,
  opts: { studio?: boolean } = { studio: true }
): Promise<FastifyInstance> {
  const fastify = Fastify({ logger: !!process.env.DEBUG_LOG });
  fastify.decorate("db", makeStubDb(state) as unknown as FastifyInstance["db"]);
  (fastify as unknown as { decorateRequest: (k: string, v: unknown) => void }).decorateRequest(
    "authUser",
    null
  );
  fastify.decorate("authenticate", async (request: FastifyRequest, reply: FastifyReply) => {
    const userId = request.headers["x-test-user-id"];
    if (!userId || typeof userId !== "string") {
      return reply.status(401).send({ error: "test_auth_required" });
    }
    (request as unknown as { authUser: unknown }).authUser = { id: userId, activeOrgId: null };
  });
  const { default: agentsRoutes } = await import("../index.js");
  await fastify.register(agentsRoutes, opts);
  return fastify;
}

function makeState(overrides: Partial<DbStubState> = {}): DbStubState {
  return {
    selectRows: [],
    lastInsertValues: null,
    lastUpdateValues: null,
    updateReturns: [{ id: "gen-id-1" }],
    ...overrides,
  };
}

const AUTH = { "x-test-user-id": "user-1" };

describe("auth", () => {
  let fastify: FastifyInstance;
  beforeEach(async () => {
    fastify = await buildHarness(makeState());
  });
  afterEach(async () => {
    await fastify.close();
  });

  it("401s every route without an auth header", async () => {
    const calls = [
      { method: "GET" as const, url: "/api/agents" },
      { method: "POST" as const, url: "/api/agents" },
      { method: "GET" as const, url: "/api/agents/x" },
      { method: "PATCH" as const, url: "/api/agents/x" },
      { method: "DELETE" as const, url: "/api/agents/x" },
    ];
    for (const c of calls) {
      const res = await fastify.inject(c);
      expect(res.statusCode).toBe(401);
    }
  });
});

// Launch B-1 (22 Oct 2026): Studio is paused and its unlock flags are off, so the server registers neither creating an
// agent nor the sidekick (a paid call that drafted agents nobody can run). The routes register as the server does.
describe("POST /api/agents and /api/agents/sidekick (unregistered while Studio is paused)", () => {
  it("are not routes; reading what you have stays", async () => {
    const fastify = await buildHarness(makeState(), {});
    try {
      for (const url of ["/api/agents/sidekick", "/api/agents"]) {
        const res = await fastify.inject({
          method: "POST",
          url,
          headers: AUTH,
          payload: { prompt: "an agent for KPO research", name: "KPO" },
        });
        expect(res.statusCode, url).toBe(404);
      }
      const list = await fastify.inject({ method: "GET", url: "/api/agents", headers: AUTH });
      expect(list.statusCode).toBe(200);
    } finally {
      await fastify.close();
    }
  });
});

describe("POST /api/agents", () => {
  let fastify: FastifyInstance;
  let state: DbStubState;
  beforeEach(async () => {
    state = makeState();
    fastify = await buildHarness(state);
  });
  afterEach(async () => {
    await fastify.close();
  });

  it("persists instructions/tools and 201s (skills normalized to [] post-PR-DEL)", async () => {
    const res = await fastify.inject({
      method: "POST",
      url: "/api/agents",
      headers: AUTH,
      payload: {
        name: "KPO Researcher",
        description: "Researches India's captive KPOs.",
        instructions: "You are an expert on India's KPO sector. Always cite sources.",
        allowedSkills: ["research"],
        allowedTools: ["web_search"],
      },
    });
    expect(res.statusCode).toBe(201);
    const json = res.json() as Record<string, unknown>;
    expect(json.name).toBe("KPO Researcher");
    // Skills are vestigial — the route drops any requested skill to [].
    expect(json.allowedSkills).toEqual([]);
    expect(json.allowedTools).toEqual(["web_search"]);
    expect(json.status).toBe("published");
    // The insert carried the chosen fields + the status.
    expect(state.lastInsertValues?.ownerUserId).toBe("user-1");
    expect(state.lastInsertValues?.allowedSkills).toEqual([]);
    expect(state.lastInsertValues?.instructions).toContain("KPO sector");
    expect(state.lastInsertValues?.status).toBe("published");
  });

  it("ignores requested skills (vestigial post-PR-DEL) — 201 with allowedSkills []", async () => {
    const res = await fastify.inject({
      method: "POST",
      url: "/api/agents",
      headers: AUTH,
      payload: { name: "X", instructions: "Be helpful.", allowedSkills: ["bogus-skill"] },
    });
    expect(res.statusCode).toBe(201);
    expect((res.json() as { allowedSkills: string[] }).allowedSkills).toEqual([]);
  });

  it("400s on a malformed payload (empty name)", async () => {
    const res = await fastify.inject({
      method: "POST",
      url: "/api/agents",
      headers: AUTH,
      payload: { name: "" },
    });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: string }).error).toBe("invalid_request");
  });
});

describe("GET /api/agents", () => {
  it("lists the caller's agents", async () => {
    const state = makeState({
      selectRows: [synthRow({ id: "a1", name: "KPO Researcher", allowedSkills: ["research"] })],
    });
    const fastify = await buildHarness(state);
    const res = await fastify.inject({ method: "GET", url: "/api/agents", headers: AUTH });
    expect(res.statusCode).toBe(200);
    const json = res.json() as { agents: Record<string, unknown>[] };
    expect(json.agents).toHaveLength(1);
    expect(json.agents[0].name).toBe("KPO Researcher");
    await fastify.close();
  });
});

describe("PATCH /api/agents/:id", () => {
  it("merges changes, snapshots the prior version, and bumps version (Inc 7.2f)", async () => {
    const existing = synthRow({
      id: "a1",
      name: "Old Name",
      instructions: "old",
      version: 1,
      status: "published",
    });
    const state = makeState({
      selectRows: [existing],
      updateReturns: [synthRow({ id: "a1", name: "New Name", instructions: "old", version: 2 })],
    });
    const fastify = await buildHarness(state);
    const res = await fastify.inject({
      method: "PATCH",
      url: "/api/agents/a1",
      headers: AUTH,
      payload: { name: "New Name" },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { name: string }).name).toBe("New Name");
    // The PRIOR state was snapshotted into agents_history (the only insert on
    // the PATCH path) at its current version.
    expect(state.lastInsertValues?.agentId).toBe("a1");
    expect(state.lastInsertValues?.name).toBe("Old Name");
    expect(state.lastInsertValues?.version).toBe(1);
    // And the live row's version was bumped.
    expect(state.lastUpdateValues?.version).toBe(2);
    await fastify.close();
  });

  it("does NOT snapshot or bump when nothing changed (no-op PATCH)", async () => {
    const existing = synthRow({ id: "a1", name: "Same", instructions: "same", version: 3 });
    const state = makeState({
      selectRows: [existing],
      updateReturns: [synthRow({ id: "a1", name: "Same", instructions: "same", version: 3 })],
    });
    const fastify = await buildHarness(state);
    const res = await fastify.inject({
      method: "PATCH",
      url: "/api/agents/a1",
      headers: AUTH,
      payload: { name: "Same" }, // identical → no version change
    });
    expect(res.statusCode).toBe(200);
    expect(state.lastInsertValues).toBeNull(); // no history snapshot written
    expect(state.lastUpdateValues?.version).toBe(3); // version unchanged
    await fastify.close();
  });

  it("404s when the agent does not exist", async () => {
    const fastify = await buildHarness(makeState({ selectRows: [] }));
    const res = await fastify.inject({
      method: "PATCH",
      url: "/api/agents/missing",
      headers: AUTH,
      payload: { name: "X" },
    });
    expect(res.statusCode).toBe(404);
    await fastify.close();
  });
});

describe("DELETE /api/agents/:id", () => {
  it("204s on soft-delete; 404 when absent", async () => {
    const ok = await buildHarness(makeState({ updateReturns: [{ id: "a1" }] }));
    const res1 = await ok.inject({ method: "DELETE", url: "/api/agents/a1", headers: AUTH });
    expect(res1.statusCode).toBe(204);
    await ok.close();

    const missing = await buildHarness(makeState({ updateReturns: [] }));
    const res2 = await missing.inject({ method: "DELETE", url: "/api/agents/a1", headers: AUTH });
    expect(res2.statusCode).toBe(404);
    await missing.close();
  });
});

describe("versions + restore (Inc 7.2f)", () => {
  it("GET /:id/versions lists prior snapshots", async () => {
    // The generic stub returns selectRows for loadOwned AND the history query;
    // a synthRow doubles as both the agent and a (version-shaped) history row.
    const row = synthRow({ id: "a1", name: "v-row", version: 2, status: "published" });
    const fastify = await buildHarness(makeState({ selectRows: [row] }));
    const res = await fastify.inject({
      method: "GET",
      url: "/api/agents/a1/versions",
      headers: AUTH,
    });
    expect(res.statusCode).toBe(200);
    const json = res.json() as { versions: { version: number; name: string; status: string }[] };
    expect(json.versions).toHaveLength(1);
    expect(json.versions[0].version).toBe(2);
    expect(json.versions[0].status).toBe("published");
    await fastify.close();
  });

  it("GET /:id/versions 404s when the agent is absent", async () => {
    const fastify = await buildHarness(makeState({ selectRows: [] }));
    const res = await fastify.inject({
      method: "GET",
      url: "/api/agents/missing/versions",
      headers: AUTH,
    });
    expect(res.statusCode).toBe(404);
    await fastify.close();
  });

  it("restore 400s on a non-integer version (before any DB work)", async () => {
    const fastify = await buildHarness(makeState());
    const res = await fastify.inject({
      method: "POST",
      url: "/api/agents/a1/versions/not-a-number/restore",
      headers: AUTH,
    });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: string }).error).toBe("invalid_version");
    await fastify.close();
  });

  it("restore 401s without auth", async () => {
    const fastify = await buildHarness(makeState());
    const res = await fastify.inject({ method: "POST", url: "/api/agents/a1/versions/1/restore" });
    expect(res.statusCode).toBe(401);
    await fastify.close();
  });

  it("restore drops a snapshot's vestigial skills (skills removed in PR-DEL)", async () => {
    // A snapshot may carry an `allowed_skills` value from before PR-DEL; the
    // restore normalizes the (now-vestigial) column to [] rather than 400ing.
    const row = synthRow({ id: "a1", version: 1, allowedSkills: ["bogus-skill"] });
    const state = makeState({
      selectRows: [row],
      // applyAgentUpdate's UPDATE ... RETURNING must yield a full row —
      // serializeAgent reads createdAt/updatedAt on it (the sparse default
      // would throw → 500). allowedSkills [] reflects the post-PR-DEL norm.
      updateReturns: [synthRow({ id: "a1", version: 2, allowedSkills: [] })],
    });
    const fastify = await buildHarness(state);
    const res = await fastify.inject({
      method: "POST",
      url: "/api/agents/a1/versions/1/restore",
      headers: AUTH,
    });
    expect(res.statusCode).toBe(200);
    expect(state.lastUpdateValues?.allowedSkills).toEqual([]);
    await fastify.close();
  });
});

describe("enabled-only toggle is not versioned (Inc 7.2f)", () => {
  it("PATCH { enabled:false } on an otherwise-unchanged agent neither snapshots nor bumps", async () => {
    const existing = synthRow({ id: "a1", name: "Same", instructions: "same", version: 4 });
    const state = makeState({
      selectRows: [existing],
      updateReturns: [synthRow({ id: "a1", name: "Same", instructions: "same", version: 4 })],
    });
    const fastify = await buildHarness(state);
    const res = await fastify.inject({
      method: "PATCH",
      url: "/api/agents/a1",
      headers: AUTH,
      payload: { enabled: false },
    });
    expect(res.statusCode).toBe(200);
    expect(state.lastInsertValues).toBeNull(); // no history snapshot
    expect(state.lastUpdateValues?.version).toBe(4); // version unchanged
    expect(state.lastUpdateValues?.enabled).toBe(false); // but enabled was applied
    await fastify.close();
  });
});

describe("readiness check (Inc 7.2g)", () => {
  it("runs static checks (no skills → no LLM), scores, and persists", async () => {
    // No skills → the route skips the LLM review entirely (deterministic).
    const row = synthRow({
      id: "a1",
      status: "published",
      instructions: "",
      allowedSkills: [],
      allowedTools: [],
    });
    const state = makeState({ selectRows: [row] });
    const fastify = await buildHarness(state);
    const res = await fastify.inject({
      method: "POST",
      url: "/api/agents/a1/readiness",
      headers: AUTH,
    });
    expect(res.statusCode).toBe(200);
    const json = res.json() as {
      score: string;
      checks: unknown[];
      skillAssessments: unknown[];
      regressions: unknown[];
    };
    expect(json.checks).toHaveLength(4);
    // Empty instructions + no capability → two warns → amber; config valid + published.
    expect(json.score).toBe("amber");
    expect(json.skillAssessments).toEqual([]);
    // Persisted into agent_eval_runs.
    expect(state.lastInsertValues?.agentId).toBe("a1");
    expect(state.lastInsertValues?.score).toBe("amber");
    await fastify.close();
  });

  it("404s when the agent is absent", async () => {
    const fastify = await buildHarness(makeState({ selectRows: [] }));
    const res = await fastify.inject({
      method: "POST",
      url: "/api/agents/missing/readiness",
      headers: AUTH,
    });
    expect(res.statusCode).toBe(404);
    await fastify.close();
  });

  it("401s without auth", async () => {
    const fastify = await buildHarness(makeState());
    const res = await fastify.inject({ method: "POST", url: "/api/agents/a1/readiness" });
    expect(res.statusCode).toBe(401);
    await fastify.close();
  });
});
