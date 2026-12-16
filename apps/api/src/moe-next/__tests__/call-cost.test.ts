/**
 * What one call is metered at (call-cost.ts): the host's reported cost when it has one, a BYOK call's upstream bill
 * included; else the list price. A paid call that used tokens is never metered at $0 (26 Nov: Claude Sonnet 5.5's look
 * and edit calls were, because OpenRouter's `cost` on a BYOK call is only its fee). And no model is listed unpriced.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const logged = vi.hoisted(() => [] as { level: string; msg: string; fields: unknown }[]);
vi.mock("../../lib/ops-log.js", () => ({
  opsLog: (level: string, msg: string, fields: unknown) => void logged.push({ level, msg, fields }),
}));

import { callCostUsd, reportedCostUsd } from "../call-cost.js";
import { chat } from "../llm.js";
import { MODELS, costUsd, type Host, type ModelInfo, type ModelKey } from "../models.js";

const SONNET = MODELS["claude-sonnet-5.5"].hosts.openrouter.price;
const base = {
  host: "openrouter" as Host,
  model: "claude-sonnet-5.5" as ModelKey,
  price: SONNET,
  inTok: 12_000,
  cachedTok: 0,
  outTok: 800,
};
const LISTED = costUsd(SONNET, 12_000, 0, 800);

afterEach(() => {
  logged.length = 0;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("reportedCostUsd", () => {
  it("OpenRouter's charge on an ordinary call", () => {
    expect(reportedCostUsd("openrouter", { cost: 0.031 })).toBe(0.031);
    expect(
      reportedCostUsd("openrouter", { cost: 0.031, cost_details: { upstream_inference_cost: 0 } })
    ).toBe(0.031);
  });
  it("a BYOK call: OpenRouter's fee plus the provider's upstream bill", () => {
    expect(
      reportedCostUsd("openrouter", {
        cost: 0,
        is_byok: true,
        cost_details: { upstream_inference_cost: 0.032 },
      })
    ).toBeCloseTo(0.032, 9);
    expect(
      reportedCostUsd("openrouter", {
        cost: 0.0016,
        is_byok: true,
        cost_details: { upstream_inference_cost: 0.032 },
      })
    ).toBeCloseTo(0.0336, 9);
    // is_byok left out, but an upstream bill and no charge of OpenRouter's own: the same case.
    expect(
      reportedCostUsd("openrouter", { cost: 0, cost_details: { upstream_inference_cost: 0.032 } })
    ).toBeCloseTo(0.032, 9);
  });
  it("no report: other hosts, no usage, nothing numeric", () => {
    expect(reportedCostUsd("openai", { cost: 0.5 })).toBeNull();
    expect(reportedCostUsd("openrouter", undefined)).toBeNull();
    expect(reportedCostUsd("openrouter", {})).toBeNull();
    expect(reportedCostUsd("openrouter", { cost: -1 })).toBeNull();
  });
});

describe("callCostUsd", () => {
  it("the host's report wins when it is positive", () => {
    expect(callCostUsd({ ...base, usage: { cost: 0.05 } })).toBe(0.05);
    expect(logged).toEqual([]);
  });
  it("a BYOK call is metered at its upstream bill, not $0", () => {
    const usd = callCostUsd({
      ...base,
      usage: { cost: 0, is_byok: true, cost_details: { upstream_inference_cost: 0.032 } },
    });
    expect(usd).toBeCloseTo(0.032, 9);
    expect(logged).toEqual([]);
  });
  it("a reported $0 on a paid call that used tokens: the list price, and a warning", () => {
    expect(callCostUsd({ ...base, usage: { cost: 0 } })).toBeCloseTo(LISTED, 12);
    expect(LISTED).toBeGreaterThan(0);
    expect(logged).toEqual([
      {
        level: "warn",
        msg: "moe.cost.zero",
        fields: expect.objectContaining({ provider: "openrouter", model: "claude-sonnet-5.5" }),
      },
    ]);
  });
  it("no report: the list price (no warning)", () => {
    expect(callCostUsd({ ...base, host: "openai", usage: { cost: 0 } })).toBeCloseTo(LISTED, 12);
    expect(logged).toEqual([]);
  });
  it("a model with no list price that used tokens warns (the guard behind the test below)", () => {
    expect(callCostUsd({ ...base, price: { in: 0, cached: 0, out: 0 }, usage: undefined })).toBe(0);
    expect(logged[0]).toMatchObject({ msg: "moe.cost.zero", fields: { what: "unpriced" } });
  });
});

describe("every known model is priced", () => {
  const rows = (Object.entries(MODELS) as [ModelKey, ModelInfo][]).flatMap(([key, m]) =>
    Object.entries(m.hosts).map(([host, cfg]) => [key, host, cfg!.price] as const)
  );
  it.each(rows)("%s on %s has an input and an output price", (_key, _host, price) => {
    expect(price.in).toBeGreaterThan(0);
    expect(price.out).toBeGreaterThan(0);
    expect(price.cached).toBeGreaterThan(0);
    expect(price.cached).toBeLessThanOrEqual(price.in);
  });
  it("covers every model", () => {
    expect(new Set(rows.map((r) => r[0]))).toEqual(new Set(Object.keys(MODELS)));
  });
});

describe("chat on OpenRouter: what the CallResult carries", () => {
  const reply = (usage: Record<string, unknown>) =>
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            choices: [{ finish_reason: "stop", message: { content: "ok" } }],
            usage,
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
    );
  it("a BYOK Claude Sonnet 5.5 reply is metered at the upstream bill", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "or");
    vi.stubGlobal(
      "fetch",
      reply({
        prompt_tokens: 12_000,
        completion_tokens: 800,
        cost: 0,
        is_byok: true,
        cost_details: { upstream_inference_cost: 0.032 },
      })
    );
    const r = await chat({
      model: "claude-sonnet-5.5",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(r.host).toBe("openrouter");
    expect(r.usd).toBeCloseTo(0.032, 9);
  });
});
