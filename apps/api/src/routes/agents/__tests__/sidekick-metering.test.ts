/**
 * Repo-review C4 (2026-07-02) — the Sidekick draft call must land on the
 * billing spine.
 *
 * The draft route makes one real LLM call (forced emit_agent_draft tool)
 * and previously discarded `resp.usage` — unmetered inference. This suite
 * mocks the provider client (scripted usage) and the standalone metering
 * helper, then asserts a successful draft records a NON-ZERO metered
 * event attributed to the caller, priced from the real cost calculator.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";

const generateMock = vi.fn();
vi.mock("../../../providers/failover-client.js", () => ({
  createFailoverClient: () => ({ generate: generateMock }),
}));

const meterMock = vi.fn(async () => ({
  ledgerId: "ledger-1",
  creditsCharged: 1,
  providerCostUsd: 0.01,
  customerCostUsd: 0.012,
  alreadySettled: false,
}));
// Launch A-N5, review B1: the route asks the shared credit gate up front. Passing by default; one test refuses.
const gateMock = vi.hoisted(() => ({ refusal: null as Record<string, unknown> | null }));
vi.mock("../../../lib/credits/standalone-gate.js", () => ({
  standaloneCreditGate: async (
    _f: unknown,
    reply: { status: (n: number) => { send: (b: unknown) => void } }
  ) => {
    if (!gateMock.refusal) return true;
    reply.status(402).send(gateMock.refusal);
    return false;
  },
}));

vi.mock("../../../lib/credits/metered-usage.js", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    recordAndSettleStandaloneUsage: (...a: unknown[]) => meterMock(...(a as [])),
  };
});

/** Minimal drizzle-shaped stub — the sidekick route only reads connectors. */
function makeStubDb(): unknown {
  const stubDb = {
    select() {
      const chain: Record<string, unknown> = {};
      const ret = () => chain;
      chain.from = ret;
      chain.where = ret;
      chain.orderBy = ret;
      chain.limit = ret;
      (chain as { then: unknown }).then = <U>(cb: (r: unknown[]) => U) => Promise.resolve(cb([]));
      return chain;
    },
    execute() {
      return Promise.resolve([]);
    },
    transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(stubDb),
  };
  return stubDb;
}

async function buildHarness(): Promise<FastifyInstance> {
  const fastify = Fastify({ logger: !!process.env.DEBUG_LOG });
  fastify.decorate("db", makeStubDb() as unknown as FastifyInstance["db"]);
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
  // The route is off in the server while Studio is paused (launch B-1); its own tests turn it on.
  await fastify.register(agentsRoutes, { studio: true });
  return fastify;
}

const AUTH = { "x-test-user-id": "user-1" };

beforeEach(() => {
  generateMock.mockReset();
  meterMock.mockClear();
  gateMock.refusal = null;
});

describe("POST /api/agents/sidekick — metering (C4)", () => {
  it("a successful draft records a non-zero standalone metered event", async () => {
    generateMock.mockResolvedValue({
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      stopReason: "tool_use",
      content: [
        {
          type: "tool_use",
          id: "tu-1",
          name: "emit_agent_draft",
          input: { name: "KPO Researcher", instructions: "Research India's KPO sector." },
        },
      ],
      usage: {
        inputTokens: 1200,
        outputTokens: 300,
        cachedInputTokens: 0,
        cacheCreationInputTokens: 0,
      },
    });

    const fastify = await buildHarness();
    const res = await fastify.inject({
      method: "POST",
      url: "/api/agents/sidekick",
      headers: AUTH,
      payload: { prompt: "an agent that researches India's KPO sector" },
    });

    expect(res.statusCode).toBe(200);
    expect((res.json() as { draft: { name: string } }).draft.name).toBe("KPO Researcher");

    expect(meterMock).toHaveBeenCalledTimes(1);
    const call = meterMock.mock.calls[0] as unknown[];
    const args = call[1] as {
      operation: string;
      provider: string;
      model: string;
      userId: string;
      providerCostUsd: number;
      action: string;
    };
    expect(args.operation).toBe("llm.sidekick_draft");
    expect(args.provider).toBe("anthropic");
    expect(args.model).toBe("claude-sonnet-4-6");
    expect(args.userId).toBe("user-1");
    expect(args.action).toBe("sidekick_draft");
    // Priced from the real cost calculator over the scripted usage —
    // 1200 in + 300 out tokens is real, non-zero spend.
    expect(args.providerCostUsd).toBeGreaterThan(0);

    await fastify.close();
  });

  it("a metering failure is logged but never eats the draft (fail-soft)", async () => {
    generateMock.mockResolvedValue({
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      stopReason: "tool_use",
      content: [{ type: "tool_use", id: "tu-1", name: "emit_agent_draft", input: { name: "A" } }],
      usage: { inputTokens: 10, outputTokens: 5, cachedInputTokens: 0 },
    });
    meterMock.mockRejectedValueOnce(new Error("db hiccup"));

    const fastify = await buildHarness();
    const res = await fastify.inject({
      method: "POST",
      url: "/api/agents/sidekick",
      headers: AUTH,
      payload: { prompt: "an agent" },
    });

    expect(res.statusCode).toBe(200);
    expect((res.json() as { draft: unknown }).draft).toBeTruthy();
    await fastify.close();
  });

  it("a failed generate meters nothing", async () => {
    generateMock.mockRejectedValue(new Error("provider down"));

    const fastify = await buildHarness();
    const res = await fastify.inject({
      method: "POST",
      url: "/api/agents/sidekick",
      headers: AUTH,
      payload: { prompt: "an agent" },
    });

    expect(res.statusCode).toBe(502);
    expect(meterMock).not.toHaveBeenCalled();
    await fastify.close();
  });
});

describe("POST /api/agents/sidekick — credit gate up front (launch A-N5, review B1)", () => {
  it("a refused gate answers 402 with its body, and no model call is made or metered", async () => {
    gateMock.refusal = {
      error: "org_balance_not_set_up",
      scope: "org",
      role: "member",
      admins: ["Joshua Soans"],
    };
    const fastify = await buildHarness();
    const res = await fastify.inject({
      method: "POST",
      url: "/api/agents/sidekick",
      headers: AUTH,
      payload: { prompt: "an agent that researches India's KPO sector" },
    });
    expect(res.statusCode).toBe(402);
    expect(res.json()).toMatchObject({ error: "org_balance_not_set_up", admins: ["Joshua Soans"] });
    expect(generateMock).not.toHaveBeenCalled();
    expect(meterMock).not.toHaveBeenCalled();
  });
});
