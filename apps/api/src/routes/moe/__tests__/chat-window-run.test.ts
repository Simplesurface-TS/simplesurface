/**
 * The chat window's server side (LEAD-CONTRACT.md §8.1, §8.3, §8.4) on a real database, with a scripted turn and a
 * scripted narrator: steps with ids and kinds, the round line and its phrasing, sources with their publisher, and
 * the run's summary — sent before run:completed, priced, and back with the answer after a reload.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collectSse, createHarness, type Harness } from "../../../test-utils/inject-sse.js";
import { fakeTurn } from "../../../test-utils/fake-turn.js";
import { chatVoice, type ChatVoice } from "../../../moe-next/voice.js";
import type { CallResult } from "../../../moe-next/llm.js";
import { getBillingPolicy } from "../../../lib/credits/metered-usage.js";
import { estimateCreditsForCost } from "../../../lib/credits/metered-usage-math.js";
import sourcesRoutes from "../../workspaces/sources.js";

const RUN =
  typeof process.env.DATABASE_URL === "string" &&
  process.env.DATABASE_URL.length > 0 &&
  process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("Moe run — the chat window's steps and summary", () => {
  const orgId = "00000000-0000-0000-0000-0000000008f1";
  const userId = "00000000-0000-0000-0000-0000000008f2";
  const clerkOrgId = "clerk_8f1";
  const clerkUserId = "clerk_u_8f2";
  const wsId = "00000000-0000-0000-0000-0000000008f3";

  let harness: Harness;
  // Provider cost of the scripted turn: 0.4¢ of model, 0.7¢ of search.
  const turn = fakeTurn({ modelUsd: 0.004, searchUsd: 0.007 });
  let narratorLine: string | null = "Looking up 2024 EV shares to answer the question";
  const narrated: Parameters<ChatVoice["round"]>[0][] = [];
  const narrate: ChatVoice["round"] = async (input) => {
    narrated.push(input);
    return { line: narratorLine, call: null };
  };
  // Money M1 (D3): a paid re-flow after the answer, so the done line is re-priced on the way out.
  let lateReflow: CallResult | null = null;
  const reflow: ChatVoice["answer"] = async (input) =>
    lateReflow ? { text: null, call: lateReflow, reason: "same" } : chatVoice.answer(input);

  beforeAll(async () => {
    harness = await createHarness({
      useRealDb: true,
      fixtures: { userId, clerkUserId, orgId, clerkOrgId, workspaceId: wsId },
      orchestrator: { runTurn: turn, voice: { round: narrate, answer: reflow } },
      routes: async (f) => {
        await f.register(sourcesRoutes);
      },
    });
    const m = harness.migratorClient!;
    await m`
      INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES (${orgId}, ${clerkOrgId}, 'Org 8F', true)
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userId}, 'u8f2@rls.test', 'U 8F2', ${clerkUserId})
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id)
        VALUES (${wsId}, 'WS 8F', ${userId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO workspace_members (workspace_id, user_id, role)
        VALUES (${wsId}, ${userId}, 'owner')
      ON CONFLICT DO NOTHING`;
  });

  afterAll(async () => {
    if (!harness) return;
    const m = harness.migratorClient!;
    await m`DELETE FROM moe_runs WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspaces WHERE id = ${wsId}`;
    await m`DELETE FROM credit_ledger WHERE spent_by_user_id = ${userId}`;
    await m`DELETE FROM credit_accounts WHERE owner_type = 'user' AND owner_id = ${userId}`;
    await m`DELETE FROM users WHERE id = ${userId}`;
    await m`DELETE FROM orgs WHERE id = ${orgId}`;
    await harness.close();
  });

  const ask = (prompt: string) =>
    collectSse(harness.injectSseStream(`/workspaces/${wsId}/moe/run`, { prompt }));

  const transcript = async (runId: string) => {
    const res = await harness.fastify.inject({
      method: "GET",
      url: `/workspaces/${wsId}/moe/runs/${runId}`,
      headers: { "x-test-user-id": userId, "x-test-clerk-org-id": clerkOrgId },
    });
    expect(res.statusCode).toBe(200);
    return res.json() as {
      messages: { role: string; segments: { type: string }[]; summary: unknown }[];
    };
  };

  it("streams steps with ids and kinds, the round line and its phrasing, then the summary before completing", async () => {
    narratorLine = "Looking up 2024 EV shares to answer the question";
    const events = await ask("What was EV market share in 2024?");
    const runId = (events.find((e) => e.type === "run:started") as unknown as { runId: string })
      .runId;

    const steps = events.filter((e) => e.type === "activity") as unknown as {
      stepId: string;
      kind: string;
      label: string;
      count?: number;
    }[];
    // Every step has its own id, but the check's done line, which takes its step's id so the strip replaces it.
    const checks = steps.filter((s) => s.kind === "check");
    expect(checks.map((s) => s.label)).toEqual([
      "Checking 1 claim against their sources",
      "Checked 1 claim against their sources",
    ]);
    expect(checks[1]!.stepId).toBe(checks[0]!.stepId);
    expect(new Set(steps.map((s) => s.stepId)).size).toBe(steps.length - 1);
    const round = steps.find((s) => s.kind === "round");
    expect(round).toMatchObject({ stepId: "r1", label: "Searching EV market share", count: 1 });
    expect(steps.find((s) => s.kind === "search")).toMatchObject({
      label: "Searched EV market share · 1 result",
      count: 1,
    });
    expect(steps.find((s) => s.kind === "check")).toMatchObject({
      label: "Checking 1 claim against their sources",
      count: 1,
    });

    // The voice got the round's calls and pages; its line points back at the round.
    expect(narrated.at(-1)).toMatchObject({
      question: "What was EV market share in 2024?",
      calls: [{ name: "search", args: { query: "EV market share" } }],
      titles: [],
    });
    expect(events.find((e) => e.type === "activity:phrased")).toMatchObject({
      runId,
      stepId: "r1",
      text: "Looking up 2024 EV shares to answer the question",
    });

    // Sources carry their publisher.
    const sources = events.find((e) => e.type === "tool_call:completed" && e.name === "web_search")
      ?.output as { sources: { site: string | null }[] };
    expect(sources.sources[0]!.site).toBe("example.com");

    // The summary comes right before run:completed, metered: the charged amount at our prices.
    const types = events.map((e) => e.type);
    expect(types.indexOf("run:summary")).toBe(types.indexOf("run:completed") - 1);
    const summary = events.find((e) => e.type === "run:summary") as unknown as Record<
      string,
      unknown
    > & { steps: { kind: string; text: string }[] };
    const policy = await getBillingPolicy(harness.fastify.db);
    expect(summary).toMatchObject({
      runId,
      searches: 1,
      reads: 0,
      sources: 1,
      claims: 1,
      charged: true,
      priceUsd: estimateCreditsForCost(0.011, policy).customerCostUsd,
    });
    expect(summary.elapsedMs).toBeGreaterThanOrEqual(0);
    // Facts only: no round line, no start or done marker, no depth label.
    expect(summary.steps.map((s) => s.kind)).toEqual(["search", "check"]);
    // The done line says the check is over: after a reload the strip reads "Checked", never "Checking".
    expect(summary.steps.at(-1)).toEqual({
      kind: "check",
      text: "Checked 1 claim against their sources",
    });
    expect(summary.steps.map((s) => s.text)).not.toContain("Starting research");
    expect(summary.steps[0]).toEqual({
      kind: "search",
      text: "Searched EV market share · 1 result",
    });

    // After a reload the answer comes back with its summary, and its segments are the answer's own.
    const { messages } = await transcript(runId);
    const answer = messages.find((m) => m.role === "assistant")!;
    const { type: _t, runId: _r, roundId: _round, ...persisted } = summary;
    expect(answer.summary).toEqual(persisted);
    expect(answer.segments.map((s) => s.type)).not.toContain("run_summary");
    expect(messages.find((m) => m.role === "user")!.summary).toBeNull();

    // The conversation's sources, as the sources panel reloads them, name their publisher too.
    const res = await harness.fastify.inject({
      method: "GET",
      url: `/workspaces/${wsId}/sessions/${runId}/sources`,
      headers: { "x-test-user-id": userId, "x-test-clerk-org-id": clerkOrgId },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { site: string | null }[])[0]!.site).toBe("example.com");
  });

  it("an unmetered account sees the provider cost at our prices, not charged", async () => {
    const m = harness.migratorClient!;
    await m`UPDATE users SET is_admin = true WHERE id = ${userId}`;
    try {
      const events = await ask("And in 2023?");
      const summary = events.find((e) => e.type === "run:summary") as unknown as {
        priceUsd: number;
        charged: boolean;
      };
      const policy = await getBillingPolicy(harness.fastify.db);
      expect(summary.charged).toBe(false);
      expect(summary.priceUsd).toBe(estimateCreditsForCost(0.011, policy).customerCostUsd);
    } finally {
      await m`UPDATE users SET is_admin = false WHERE id = ${userId}`;
    }
  });

  it("12 Nov: the re-flow is paid before the answer shows: one done line with it in, live and after a reload", async () => {
    lateReflow = {
      message: { role: "assistant", content: "" },
      finish: "stop",
      host: "together",
      model: "deepseek-v4-pro",
      ms: 1,
      inTok: 10,
      cachedTok: 0,
      outTok: 10,
      thinkTok: 0,
      usd: 0.01,
    } as unknown as CallResult;
    try {
      const events = await ask("And in 2020?");
      const runId = (events.find((e) => e.type === "run:started") as unknown as { runId: string })
        .runId;
      const summaries = events.filter((e) => e.type === "run:summary") as unknown as {
        priceUsd: number;
      }[];
      const policy = await getBillingPolicy(harness.fastify.db);
      // One done line, the re-flow in it: it never moves after the analyst has read it.
      expect(summaries).toHaveLength(1);
      const types = events.map((e) => e.type);
      expect(types.indexOf("run:summary")).toBeLessThan(types.indexOf("run:completed"));
      const line = summaries[0]!.priceUsd;
      // The research steps and the re-flow, settled as one (0.004 + 0.007 + 0.01).
      expect(line).toBeCloseTo(estimateCreditsForCost(0.021, policy).customerCostUsd, 6);
      const { messages } = await transcript(runId);
      const answer = messages.find((m) => m.role === "assistant")!;
      expect((answer.summary as { priceUsd: number }).priceUsd).toBe(line);
    } finally {
      lateReflow = null;
    }
  });

  it("12 Nov: nothing is charged after the answer: the balance frame comes with it, none after run:completed", async () => {
    lateReflow = {
      message: { role: "assistant", content: "" },
      finish: "stop",
      host: "together",
      model: "deepseek-v4-pro",
      ms: 1,
      inTok: 10,
      cachedTok: 0,
      outTok: 10,
      thinkTok: 0,
      usd: 0.01,
    } as unknown as CallResult;
    try {
      const events = await ask("And in 2019?");
      type Spend = { type: string; balanceUsd?: number | null };
      const done = events.findIndex((e) => e.type === "run:completed");
      const first = events
        .slice(0, done)
        .find((e) => e.type === "spend:settled") as unknown as Spend;
      expect(typeof first.balanceUsd).toBe("number");
      const late = events.slice(done + 1);
      expect(late.some((e) => e.type === "run:summary")).toBe(false);
      expect(late.some((e) => e.type === "spend:settled")).toBe(false);
    } finally {
      lateReflow = null;
    }
  });

  it("money M1: a free-domain account (not an admin) reads the amount and not charged, like an admin", async () => {
    const m = harness.migratorClient!;
    const policy = await getBillingPolicy(harness.fastify.db);
    const freeDomain = policy.freeDomains[0] ?? "simplesurface.ai";
    await m`UPDATE users SET email = ${`u8f2@${freeDomain}`} WHERE id = ${userId}`;
    try {
      const events = await ask("And in 2021?");
      const summary = events.find((e) => e.type === "run:summary") as unknown as {
        priceUsd: number;
        charged: boolean;
      };
      expect(summary.charged).toBe(false);
      expect(summary.priceUsd).toBeGreaterThan(0);
      expect(summary.priceUsd).toBe(estimateCreditsForCost(0.011, policy).customerCostUsd);
    } finally {
      await m`UPDATE users SET email = 'u8f2@rls.test' WHERE id = ${userId}`;
    }
  });

  it("sends nothing when the narrator has no line; the raw round line stands", async () => {
    narratorLine = null;
    const events = await ask("What was EV market share in 2022?");
    expect(events.map((e) => e.type)).not.toContain("activity:phrased");
    expect(events.find((e) => e.type === "activity" && e.kind === "round")).toMatchObject({
      label: "Searching EV market share",
    });
  });
});
