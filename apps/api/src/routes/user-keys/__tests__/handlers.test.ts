/**
 * Moe Studio v1 — /api/user/api-keys route integration tests (Phase B4).
 *
 * Mocks the validator + db at the fastify-decoration boundary so the
 * route runs end-to-end without hitting any real provider or DB.
 *
 * What this guards:
 *   - GET returns metadata only (never decrypted bytes, never the
 *     encryptedKey JSONB)
 *   - POST happy path: validate → encrypt → upsert → return
 *     validatedAt; calls into the validator with the right args
 *   - POST validation-failed path: 400 with the message, no DB
 *     write
 *   - POST schema-invalid body: 400 from zod, no validator call
 *   - DELETE happy path: 204
 *   - DELETE missing row: 404
 *   - DELETE bad provider: 400
 *   - Every route 401s without an auth header
 *
 * RLS and Clerk are stubbed out — the harness mirrors the
 * routes/images test pattern (x-test-user-id header → authUser
 * decoration) so we don't pull the real Clerk plugin or any DB
 * connection into unit tests.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance, type FastifyRequest, type FastifyReply } from "fastify";
import { randomBytes } from "node:crypto";

// Master key for the route's encryptKey() call. Set BEFORE we import
// the route module so the key is captured for the lifetime of the
// test process.
process.env.MOE_STUDIO_DEK_MASTER_KEY = randomBytes(32).toString("hex");

// Mock the validator. The route doesn't care what fetch does in
// these tests — only what the validator returns.
const validatorMock = vi.fn();
vi.mock("../../../lib/byok-validators.js", () => ({
  validateProviderKey: (...args: unknown[]) => validatorMock(...args),
}));

/* ── DB stub ──────────────────────────────────────────────────── */

interface DbStubState {
  rows: Array<{
    provider: string;
    validatedAt: Date | null;
    validationError: string | null;
    createdAt: Date;
    updatedAt: Date;
  }>;
  lastInsert: Record<string, unknown> | null;
  lastConflictSet: Record<string, unknown> | null;
  lastDeleteWhere: unknown;
  deleteReturnsRows: number; // 1 = success, 0 = not-found
}

function makeStubDb(state: DbStubState): unknown {
  const stubDb = {
    select(_shape?: Record<string, unknown>) {
      // Only one SELECT shape exists in the routes — the metadata
      // projection on user_api_keys. Always return state.rows.
      const chain = {
        from: () => chain,
        where: () => chain,
        then: <U>(cb: (r: typeof state.rows) => U) => Promise.resolve(cb(state.rows)),
      };
      return chain;
    },
    insert() {
      const chain = {
        _values: null as Record<string, unknown> | null,
        values(v: Record<string, unknown>) {
          chain._values = v;
          return chain;
        },
        onConflictDoUpdate(opts: { set: Record<string, unknown> }) {
          state.lastInsert = chain._values;
          state.lastConflictSet = opts.set;
          return Promise.resolve();
        },
      };
      return chain;
    },
    delete() {
      const chain = {
        _where: null as unknown,
        where(w: unknown) {
          chain._where = w;
          return chain;
        },
        returning() {
          state.lastDeleteWhere = chain._where;
          const rows = state.deleteReturnsRows > 0 ? [{ id: "deleted-id-1" }] : [];
          return Promise.resolve(rows);
        },
      };
      return chain;
    },
    execute() {
      // withRLS set_config calls land here.
      return Promise.resolve([]);
    },
    transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(stubDb),
  };
  return stubDb;
}

/* ── Harness ──────────────────────────────────────────────────── */

async function buildHarness(
  state: DbStubState,
  opts: { studio?: boolean } = { studio: true }
): Promise<FastifyInstance> {
  const fastify = Fastify({ logger: false });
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
    (request as unknown as { authUser: unknown }).authUser = {
      id: userId,
      activeOrgId: "org-test",
    };
  });

  const { default: userKeysRoutes } = await import("../index.js");
  await fastify.register(userKeysRoutes, opts);
  return fastify;
}

const NOW = new Date("2026-05-12T10:00:00.000Z");

function makeState(rows: DbStubState["rows"] = []): DbStubState {
  return {
    rows,
    lastInsert: null,
    lastConflictSet: null,
    lastDeleteWhere: null,
    deleteReturnsRows: 1,
  };
}

beforeEach(() => {
  validatorMock.mockReset();
});

/* ── GET ──────────────────────────────────────────────────────── */

// Launch B-1 (22 Oct 2026; ruling b, no BYOK for now): Studio is paused and its unlock flags are off, so the server
// does not register saving a key; reading and deleting a saved key stay. The routes register as the server does.
describe("POST /api/user/api-keys (unregistered while Studio is paused)", () => {
  it("is not a route; GET stays", async () => {
    const fastify = await buildHarness(makeState([]), {});
    try {
      const res = await fastify.inject({
        method: "POST",
        url: "/api/user/api-keys",
        headers: { "x-test-user-id": "user-1" },
        payload: { provider: "anthropic", apiKey: "test-key" },
      });
      expect(res.statusCode).toBe(404);
      const list = await fastify.inject({
        method: "GET",
        url: "/api/user/api-keys",
        headers: { "x-test-user-id": "user-1" },
      });
      expect(list.statusCode).toBe(200);
    } finally {
      await fastify.close();
    }
  });
});

describe("GET /api/user/api-keys", () => {
  let fastify: FastifyInstance;
  let state: DbStubState;

  beforeEach(async () => {
    state = makeState([
      {
        provider: "anthropic",
        validatedAt: NOW,
        validationError: null,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ]);
    fastify = await buildHarness(state);
  });

  afterEach(async () => {
    await fastify.close();
  });

  it("returns provider metadata with ISO-string dates", async () => {
    const res = await fastify.inject({
      method: "GET",
      url: "/api/user/api-keys",
      headers: { "x-test-user-id": "user-1" },
    });
    expect(res.statusCode).toBe(200);
    const json = res.json() as Array<Record<string, unknown>>;
    expect(json).toHaveLength(1);
    expect(json[0]).toMatchObject({
      provider: "anthropic",
      validatedAt: NOW.toISOString(),
      validationError: null,
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
    });
    // Critical: NEVER include the encrypted blob in the response.
    expect(json[0]).not.toHaveProperty("encryptedKey");
    expect(json[0]).not.toHaveProperty("encrypted_key");
  });

  it("401s without auth header", async () => {
    const res = await fastify.inject({ method: "GET", url: "/api/user/api-keys" });
    expect(res.statusCode).toBe(401);
  });

  it("returns empty array when user has no keys", async () => {
    state.rows = [];
    const res = await fastify.inject({
      method: "GET",
      url: "/api/user/api-keys",
      headers: { "x-test-user-id": "user-1" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([]);
  });
});

/* ── POST ─────────────────────────────────────────────────────── */

describe("POST /api/user/api-keys", () => {
  let fastify: FastifyInstance;
  let state: DbStubState;

  beforeEach(async () => {
    state = makeState();
    fastify = await buildHarness(state);
  });

  afterEach(async () => {
    await fastify.close();
  });

  it("happy path: validates, encrypts, upserts, returns validatedAt", async () => {
    validatorMock.mockResolvedValue({ ok: true, validatedAt: NOW.toISOString() });

    const res = await fastify.inject({
      method: "POST",
      url: "/api/user/api-keys",
      headers: {
        "x-test-user-id": "user-1",
        "content-type": "application/json",
      },
      payload: { provider: "anthropic", key: { apiKey: "sk-ant-test-12345" } },
    });

    expect(res.statusCode).toBe(200);
    const json = res.json() as { provider: string; validatedAt: string };
    expect(json.provider).toBe("anthropic");
    expect(typeof json.validatedAt).toBe("string");

    // Validator got the right args.
    expect(validatorMock).toHaveBeenCalledWith("anthropic", {
      apiKey: "sk-ant-test-12345",
    });

    // DB insert carried the encrypted blob, not the plaintext.
    expect(state.lastInsert).toBeTruthy();
    expect(state.lastInsert).toMatchObject({
      userId: "user-1",
      provider: "anthropic",
      validationError: null,
    });
    const blob = state.lastInsert!.encryptedKey as {
      v: number;
      iv: string;
      tag: string;
      ciphertext: string;
    };
    expect(blob.v).toBe(1);
    expect(typeof blob.iv).toBe("string");
    expect(typeof blob.tag).toBe("string");
    expect(typeof blob.ciphertext).toBe("string");
    // Critical: plaintext key bytes MUST NOT appear in the wire
    // shape we persist.
    expect(JSON.stringify(blob)).not.toContain("sk-ant-test-12345");
  });

  it("fails-soft to 400 when the validator rejects the key", async () => {
    validatorMock.mockResolvedValue({
      ok: false,
      error: "The OpenAI API rejected the supplied key (HTTP 401).",
    });

    const res = await fastify.inject({
      method: "POST",
      url: "/api/user/api-keys",
      headers: {
        "x-test-user-id": "user-1",
        "content-type": "application/json",
      },
      payload: { provider: "openai", key: { apiKey: "sk-bad-key-9999" } },
    });

    expect(res.statusCode).toBe(400);
    const json = res.json() as { provider: string; validationError: string };
    expect(json.provider).toBe("openai");
    expect(json.validationError).toMatch(/rejected/i);
    // No DB insert on validation failure.
    expect(state.lastInsert).toBeNull();
  });

  it("400s on a schema-invalid body without calling the validator", async () => {
    const res = await fastify.inject({
      method: "POST",
      url: "/api/user/api-keys",
      headers: {
        "x-test-user-id": "user-1",
        "content-type": "application/json",
      },
      payload: { provider: "anthropic", key: { apiKey: "short" } }, // too short
    });

    expect(res.statusCode).toBe(400);
    expect(validatorMock).not.toHaveBeenCalled();
    expect(state.lastInsert).toBeNull();
  });

  it("400s when provider is not in the enum", async () => {
    const res = await fastify.inject({
      method: "POST",
      url: "/api/user/api-keys",
      headers: {
        "x-test-user-id": "user-1",
        "content-type": "application/json",
      },
      payload: { provider: "cohere", key: { apiKey: "anything-long-enough" } },
    });
    expect(res.statusCode).toBe(400);
    expect(validatorMock).not.toHaveBeenCalled();
  });

  it("accepts a Gemini serviceAccount payload", async () => {
    validatorMock.mockResolvedValue({ ok: true, validatedAt: NOW.toISOString() });

    const sa = {
      type: "service_account",
      project_id: "test-proj",
      private_key_id: "kid",
      private_key: "-----BEGIN PRIVATE KEY-----\nMIIEvAIB\n-----END PRIVATE KEY-----",
      client_email: "v@p.iam.gserviceaccount.com",
      token_uri: "https://oauth2.googleapis.com/token",
    };

    const res = await fastify.inject({
      method: "POST",
      url: "/api/user/api-keys",
      headers: {
        "x-test-user-id": "user-1",
        "content-type": "application/json",
      },
      payload: { provider: "gemini", key: { serviceAccount: sa } },
    });

    expect(res.statusCode).toBe(200);
    expect(validatorMock).toHaveBeenCalledWith("gemini", { serviceAccount: sa });
  });

  it("401s without auth header", async () => {
    const res = await fastify.inject({
      method: "POST",
      url: "/api/user/api-keys",
      headers: { "content-type": "application/json" },
      payload: { provider: "anthropic", key: { apiKey: "sk-ant-test-12345" } },
    });
    expect(res.statusCode).toBe(401);
  });

  // Sprint 39 Issue #7 follow-up — when the master key env var is
  // missing or malformed, encryptKey() throws. The route MUST surface
  // this as a structured 503 (`encryption_unavailable`) — never the
  // raw 500 that an unhandled throw would produce. Joshua's Sprint-38
  // bug report ("keys not getting added — internal server error") was
  // a symptom of staging missing MOE_STUDIO_DEK_MASTER_KEY in its
  // Cloud Run env binding.
  it("503s with structured encryption_unavailable when master key env is missing", async () => {
    validatorMock.mockResolvedValue({ ok: true, validatedAt: NOW.toISOString() });

    // Temporarily clear the env var around this one request. The
    // top-of-file assignment is restored in `finally` so subsequent
    // tests in the same describe-block keep working.
    const saved = process.env.MOE_STUDIO_DEK_MASTER_KEY;
    delete process.env.MOE_STUDIO_DEK_MASTER_KEY;
    try {
      const res = await fastify.inject({
        method: "POST",
        url: "/api/user/api-keys",
        headers: {
          "x-test-user-id": "user-1",
          "content-type": "application/json",
        },
        payload: { provider: "anthropic", key: { apiKey: "sk-ant-test-12345" } },
      });

      expect(res.statusCode).toBe(503);
      const json = res.json() as { error: string; message: string };
      expect(json.error).toBe("encryption_unavailable");
      expect(json.message).toMatch(/temporarily unavailable|try again/i);
      // No DB write on encryption failure.
      expect(state.lastInsert).toBeNull();
    } finally {
      if (saved !== undefined) {
        process.env.MOE_STUDIO_DEK_MASTER_KEY = saved;
      }
    }
  });
});

/* ── DELETE ───────────────────────────────────────────────────── */

describe("DELETE /api/user/api-keys/:provider", () => {
  let fastify: FastifyInstance;
  let state: DbStubState;

  beforeEach(async () => {
    state = makeState();
    fastify = await buildHarness(state);
  });

  afterEach(async () => {
    await fastify.close();
  });

  it("returns 204 on successful delete", async () => {
    state.deleteReturnsRows = 1;
    const res = await fastify.inject({
      method: "DELETE",
      url: "/api/user/api-keys/anthropic",
      headers: { "x-test-user-id": "user-1" },
    });
    expect(res.statusCode).toBe(204);
    expect(state.lastDeleteWhere).toBeTruthy();
  });

  it("returns 404 when no row matches (userId, provider)", async () => {
    state.deleteReturnsRows = 0;
    const res = await fastify.inject({
      method: "DELETE",
      url: "/api/user/api-keys/openai",
      headers: { "x-test-user-id": "user-1" },
    });
    expect(res.statusCode).toBe(404);
    const json = res.json() as { error: string };
    expect(json.error).toBe("key_not_found");
  });

  it("returns 400 on an unsupported provider", async () => {
    const res = await fastify.inject({
      method: "DELETE",
      url: "/api/user/api-keys/cohere",
      headers: { "x-test-user-id": "user-1" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("401s without auth header", async () => {
    const res = await fastify.inject({
      method: "DELETE",
      url: "/api/user/api-keys/anthropic",
    });
    expect(res.statusCode).toBe(401);
  });
});
