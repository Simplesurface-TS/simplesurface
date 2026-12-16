/**
 * Connector CRUD + Test route integration tests (Phase 2).
 *
 * Mirrors the user-keys harness: a real Fastify instance with a stub
 * `db` decoration + an x-test-user-id auth bypass, so the routes run
 * end-to-end without a real DB or Clerk. The generic HTTP executor is
 * mocked so the Test endpoint never touches the network.
 *
 * What this guards:
 *   - every route 401s without auth
 *   - POST encrypts the secret (the insert carries an envelope blob, NOT
 *     the plaintext) and the response redacts it to `hasSecret`
 *   - POST enforces the external-data ack + auth cross-field rules
 *   - GET/list NEVER leak the secret
 *   - DELETE soft-deletes (404 when absent)
 *   - Test returns a structured result and maps an egress block to ok:false
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { randomBytes } from "node:crypto";

// Master key for encryptKey(). Set BEFORE importing the route module.
process.env.MOE_STUDIO_DEK_MASTER_KEY = randomBytes(32).toString("hex");

// Mock the generic executor so the Test endpoint stays offline.
const executeMock = vi.fn();
vi.mock("../../../lib/connectors/execute.js", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, executeConnector: (...a: unknown[]) => executeMock(...a) };
});

/* ── DB stub ──────────────────────────────────────────────────── */

interface DbStubState {
  selectRows: Record<string, unknown>[];
  lastInsertValues: Record<string, unknown> | null;
  lastUpdateSet: Record<string, unknown> | null;
  updateReturns: Record<string, unknown>[];
}

const NOW = new Date("2026-06-07T00:00:00.000Z");

function synthRow(values: Record<string, unknown>): Record<string, unknown> {
  return {
    id: "gen-id-1",
    orgId: null,
    description: "",
    headersTemplate: {},
    bodyTemplate: null,
    authConfig: null,
    authSecretRef: null,
    inputSchema: [],
    outputMapping: { kind: "raw" },
    sendsDataExternallyAck: false,
    enabled: true,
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
        _set: null as Record<string, unknown> | null,
        set(s: Record<string, unknown>) {
          chain._set = s;
          state.lastUpdateSet = s;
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
  const { default: connectorsRoutes } = await import("../index.js");
  await fastify.register(connectorsRoutes, opts);
  return fastify;
}

function makeState(overrides: Partial<DbStubState> = {}): DbStubState {
  return {
    selectRows: [],
    lastInsertValues: null,
    lastUpdateSet: null,
    updateReturns: [{ id: "gen-id-1" }],
    ...overrides,
  };
}

const AUTH = { "x-test-user-id": "user-1" };

beforeEach(() => {
  executeMock.mockReset();
});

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
      { method: "GET" as const, url: "/api/connectors" },
      { method: "POST" as const, url: "/api/connectors" },
      { method: "GET" as const, url: "/api/connectors/x" },
      { method: "PATCH" as const, url: "/api/connectors/x" },
      { method: "DELETE" as const, url: "/api/connectors/x" },
      { method: "POST" as const, url: "/api/connectors/x/test" },
    ];
    for (const c of calls) {
      const res = await fastify.inject(c);
      expect(res.statusCode).toBe(401);
    }
  });
});

// Launch B-1 (22 Oct 2026): Studio is paused and its unlock flags are off, so the server registers no route that sets
// up or calls a connector; reading and deleting stay. The routes register as the server does.
describe("connector set-up routes (unregistered while Studio is paused)", () => {
  it("POST, PATCH and the test call 404; GET stays", async () => {
    const fastify = await buildHarness(makeState(), {});
    try {
      for (const [method, url] of [
        ["POST", "/api/connectors"],
        ["PATCH", "/api/connectors/c1"],
        ["POST", "/api/connectors/c1/test"],
      ] as const) {
        const res = await fastify.inject({ method, url, headers: AUTH, payload: {} });
        expect(res.statusCode, `${method} ${url}`).toBe(404);
      }
      const list = await fastify.inject({ method: "GET", url: "/api/connectors", headers: AUTH });
      expect(list.statusCode).toBe(200);
    } finally {
      await fastify.close();
    }
  });
});

describe("POST /api/connectors", () => {
  let fastify: FastifyInstance;
  let state: DbStubState;
  beforeEach(async () => {
    state = makeState();
    fastify = await buildHarness(state);
  });
  afterEach(async () => {
    await fastify.close();
  });

  it("encrypts the secret and redacts it in the response", async () => {
    const res = await fastify.inject({
      method: "POST",
      url: "/api/connectors",
      headers: AUTH,
      payload: {
        name: "Weather",
        method: "GET",
        urlTemplate: "https://api.example.com/w?city={{city}}",
        authType: "bearer",
        authSecret: "sk-super-secret",
        inputSchema: [{ name: "city", label: "City", required: true }],
        sendsDataExternallyAck: true,
      },
    });
    expect(res.statusCode).toBe(201);
    const json = res.json() as Record<string, unknown>;
    // Response redacts the secret.
    expect(json.hasSecret).toBe(true);
    expect(json).not.toHaveProperty("authSecretRef");
    expect(JSON.stringify(json)).not.toContain("sk-super-secret");

    // The DB write stored an ENCRYPTED envelope, never the plaintext.
    const stored = state.lastInsertValues?.authSecretRef as { v: number; ciphertext: string };
    expect(stored).toBeTruthy();
    expect(stored.v).toBe(1);
    expect(JSON.stringify(state.lastInsertValues)).not.toContain("sk-super-secret");
  });

  it("400s when the external-data ack is missing", async () => {
    const res = await fastify.inject({
      method: "POST",
      url: "/api/connectors",
      headers: AUTH,
      payload: {
        name: "X",
        method: "GET",
        urlTemplate: "https://api.example.com/",
        authType: "none",
        sendsDataExternallyAck: false,
      },
    });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { message: string }).message).toContain("acknowledge");
  });

  it("400s for header_key auth without a paramName", async () => {
    const res = await fastify.inject({
      method: "POST",
      url: "/api/connectors",
      headers: AUTH,
      payload: {
        name: "X",
        method: "GET",
        urlTemplate: "https://api.example.com/",
        authType: "header_key",
        authSecret: "k",
        sendsDataExternallyAck: true,
      },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe("GET /api/connectors", () => {
  it("lists connectors and never leaks the secret", async () => {
    const state = makeState({
      selectRows: [
        synthRow({
          id: "c1",
          ownerUserId: "user-1",
          name: "Weather",
          method: "GET",
          urlTemplate: "https://api.example.com/",
          authType: "bearer",
          authSecretRef: { v: 1, iv: "a", tag: "b", ciphertext: "SECRETBYTES" },
          sendsDataExternallyAck: true,
        }),
      ],
    });
    const fastify = await buildHarness(state);
    const res = await fastify.inject({ method: "GET", url: "/api/connectors", headers: AUTH });
    expect(res.statusCode).toBe(200);
    const json = res.json() as { connectors: Record<string, unknown>[] };
    expect(json.connectors).toHaveLength(1);
    expect(json.connectors[0].hasSecret).toBe(true);
    expect(JSON.stringify(json)).not.toContain("SECRETBYTES");
    await fastify.close();
  });
});

describe("DELETE /api/connectors/:id", () => {
  it("204s on soft-delete; 404 when absent", async () => {
    const ok = await buildHarness(makeState({ updateReturns: [{ id: "c1" }] }));
    const res1 = await ok.inject({ method: "DELETE", url: "/api/connectors/c1", headers: AUTH });
    expect(res1.statusCode).toBe(204);
    await ok.close();

    const missing = await buildHarness(makeState({ updateReturns: [] }));
    const res2 = await missing.inject({
      method: "DELETE",
      url: "/api/connectors/c1",
      headers: AUTH,
    });
    expect(res2.statusCode).toBe(404);
    await missing.close();
  });
});

describe("POST /api/connectors/:id/test", () => {
  const connectorRow = synthRow({
    id: "c1",
    ownerUserId: "user-1",
    name: "Weather",
    method: "GET",
    urlTemplate: "https://api.example.com/w?city={{city}}",
    authType: "none",
    sendsDataExternallyAck: true,
  });

  it("returns a structured ok result with both the wrapped output and clean mappedText", async () => {
    executeMock.mockResolvedValue({
      // `output` is the UNTRUSTED-WRAPPED text (what an LLM would see);
      // `mappedText` is the CLEAN pre-wrap text the direct-run card shows.
      output: "<web_content>SUNNY 21C</web_content>",
      mappedText: "SUNNY 21C",
      status: 200,
      renderedUrl: "https://api.example.com/w?city=Paris",
      costUsd: 0,
    });
    const fastify = await buildHarness(makeState({ selectRows: [connectorRow] }));
    const res = await fastify.inject({
      method: "POST",
      url: "/api/connectors/c1/test",
      headers: AUTH,
      payload: { inputs: { city: "Paris" } },
    });
    expect(res.statusCode).toBe(200);
    const json = res.json() as Record<string, unknown>;
    expect(json.ok).toBe(true);
    expect(json.status).toBe(200);
    // Both fields are returned: the wrapped output AND the clean mappedText.
    expect(json.output).toContain("SUNNY");
    expect(json.mappedText).toBe("SUNNY 21C");
    await fastify.close();
  });

  it("maps an egress block to ok:false with the error code", async () => {
    const { EgressGuardError } = await import("../../../lib/connectors/egress-guard.js");
    executeMock.mockRejectedValue(new EgressGuardError("egress_blocked", "blocked host"));
    const fastify = await buildHarness(makeState({ selectRows: [connectorRow] }));
    const res = await fastify.inject({
      method: "POST",
      url: "/api/connectors/c1/test",
      headers: AUTH,
      payload: { inputs: { city: "Paris" } },
    });
    expect(res.statusCode).toBe(200);
    const json = res.json() as Record<string, unknown>;
    expect(json.ok).toBe(false);
    expect(json.error).toBe("egress_blocked");
    await fastify.close();
  });

  it("404s when the connector does not exist", async () => {
    const fastify = await buildHarness(makeState({ selectRows: [] }));
    const res = await fastify.inject({
      method: "POST",
      url: "/api/connectors/missing/test",
      headers: AUTH,
      payload: { inputs: {} },
    });
    expect(res.statusCode).toBe(404);
    await fastify.close();
  });
});
