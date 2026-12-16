/**
 * What a tier changes inside one research turn (moe-next/models.ts TIERS): the budget the agent is told, the checker's
 * model, the tier on every paid step, and code's spend boundary that stops new research rounds. The model and the
 * search are scripted; no paid call.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as ExaModule from "../../lib/search-providers/exa.js";
import type { CallOpts, CallResult } from "../llm.js";

/** What each scripted model call costs: large, so the boundary is what ends the research. */
let callUsd = 0.2;
const researchCalls: { model: string; user: string }[] = [];
const checkerModels: string[] = [];
const result = (content: string | null, model: CallOpts["model"], tool = false): CallResult => ({
  message: {
    role: "assistant",
    content,
    ...(tool
      ? {
          tool_calls: [
            {
              id: `c${researchCalls.length}`,
              type: "function" as const,
              function: {
                name: "search",
                arguments: JSON.stringify({ query: `pods ${researchCalls.length}` }),
              },
            },
          ],
        }
      : {}),
  },
  finish: "stop",
  host: "together",
  model,
  ms: 1,
  inTok: 10,
  cachedTok: 0,
  outTok: 5,
  thinkTok: 0,
  usd: callUsd,
});

vi.mock("../llm.js", () => ({
  chat: vi.fn(async (o: CallOpts) => {
    const last = o.messages.at(-1);
    researchCalls.push({
      model: o.model,
      user: typeof o.messages.at(-1)?.content === "string" ? (last!.content as string) : "",
    });
    // Tools off = the forced write; otherwise the model keeps searching until code stops it.
    if (o.toolChoice === "none")
      return result("Capsule sales in Germany were €1.3 billion in 2024 [S1.1].", o.model);
    return result(null, o.model, true);
  }),
  chatJSON: vi.fn(async (o: CallOpts) => {
    checkerModels.push(o.model);
    return {
      data: { results: [{ i: 0, verdict: "supported" }], replacements: [] },
      calls: [result("{}", o.model)],
    };
  }),
}));

vi.mock("../../lib/search-providers/exa.js", async (importOriginal) => ({
  ...(await importOriginal<typeof ExaModule>()),
  exaSearch: async () => ({
    hits: [
      {
        url: "https://www.statista.com/capsules",
        title: "Capsule sales Germany",
        highlights: ["Capsule sales in Germany were €1.3 billion in 2024."],
      },
    ],
    usd: 0.001,
  }),
}));

import { BOUNDARY_NOTE, clampBudget, runAgentTurn, type TurnStep } from "../run.js";
import { MOE } from "../agent.js";
import { TIERS, modelFor, turnBoundaryUsd } from "../models.js";
import type { Activity } from "../tools.js";

const turn = (
  tier: "casual" | "serious",
  extra: Partial<Parameters<typeof runAgentTurn>[0]> = {}
) => {
  const steps: Activity[] = [];
  const trace: TurnStep[] = [];
  const run = runAgentTurn({
    agent: { ...MOE, model: modelFor(tier, "research") },
    tier,
    question: "How big were capsule sales in Germany in 2024?",
    depth: "deep",
    today: "2026-10-16",
    trace,
    onActivity: (a) => steps.push(a),
    ...extra,
  });
  return { run, steps, trace };
};

describe("runAgentTurn — tiers", () => {
  beforeEach(() => {
    callUsd = 0.2;
    researchCalls.length = 0;
    checkerModels.length = 0;
  });

  it("stops starting research rounds once the turn's spend passes the boundary, with one plain line and no price", async () => {
    const { run, steps } = turn("casual");
    const done = await run;
    // Casual: boundary = 2 x (1.00 / 8) = 0.25. Round 1 spends 0.2 + a search, round 2 passes it; no round 3.
    expect(turnBoundaryUsd("casual")).toBeCloseTo(0.25, 10);
    const research = researchCalls.filter((c) => !/Stop researching/.test(c.user));
    expect(research).toHaveLength(2);
    expect(done.stats.rounds).toBe(2);
    const notes = steps.filter((s) => s.kind === "note").map((s) => s.text);
    expect(notes).toContain(BOUNDARY_NOTE);
    expect(notes).not.toContain("Research budget reached — writing the answer");
    expect(BOUNDARY_NOTE).toBe("Stopping here: this answer reached its spend limit");
    expect(BOUNDARY_NOTE).not.toMatch(/\$|¢|usd|cost/i);
    // The answer is still written, from what was found.
    expect(done.answer).toContain("€1.3 billion");
    expect(done.stats.forcedWrite).toBe(true);
  });

  it("tells the write the answer will be filed, when code will file it (staging 12 Nov, seq 15)", async () => {
    const note = "This answer goes into the simpledoc as soon as you finish it.";
    const { run } = turn("casual", { forcedWriteNote: () => note });
    await run;
    const write = researchCalls.filter((c) => c.user.includes(note));
    expect(write.length).toBeGreaterThan(0);
    researchCalls.length = 0;
    // Nothing to file: the write is told nothing of the simpledoc.
    await turn("casual", { forcedWriteNote: () => null }).run;
    expect(researchCalls.some((c) => c.user.includes(note))).toBe(false);
  });

  it("gives a serious turn its larger boundary: 2 x (4.00 / 12)", async () => {
    expect(turnBoundaryUsd("serious")).toBeCloseTo(2 * (4 / 12), 10);
    const { run } = turn("serious");
    const done = await run;
    // 0.2 per call + 0.001 per search: three rounds stay under 0.667, the fourth passes it.
    expect(done.stats.rounds).toBe(4);
  });

  it("counts the steps already on the shared trace (the sizing step) toward the boundary", async () => {
    const { run } = turn("casual", {
      trace: [{ step: "plan", ms: 1, usd: 0.3 }],
    });
    const done = await run;
    expect(done.stats.rounds).toBe(0);
    expect(done.stats.forcedWrite).toBe(true);
  });

  it("tells the agent its tier's budget and keeps to it", async () => {
    callUsd = 0;
    const casual = turn("casual", { depth: "quick" });
    await casual.run;
    expect(researchCalls[0]!.user).toContain("up to 4 tool rounds, 4 searches and 3 page reads");
    researchCalls.length = 0;
    const serious = turn("serious", { depth: "quick" });
    await serious.run;
    expect(researchCalls[0]!.user).toContain("up to 6 tool rounds, 6 searches and 5 page reads");
  });

  it("checks claims with the tier's checker, from another lab than the research model", async () => {
    callUsd = 0;
    await turn("casual", { depth: "quick" }).run;
    await turn("serious", { depth: "quick" }).run;
    expect(checkerModels).toContain("glm-5.3-flash");
    expect(checkerModels).toContain("deepseek-v4-pro");
    expect(checkerModels).not.toContain("gpt-6.1-sol");
  });

  it("stamps the tier on every paid step of the turn", async () => {
    callUsd = 0.001;
    const { run, trace } = turn("serious", { depth: "quick" });
    await run;
    expect(trace.length).toBeGreaterThan(2);
    expect(trace.every((s) => s.tier === "serious")).toBe(true);
  });

  it("clamps the planner's limits to the tier's budget, never below one", () => {
    const allowed = TIERS.serious.budgets.deep;
    expect(clampBudget({ rounds: 99, searches: 99, reads: 99, minutes: 99 }, allowed)).toEqual(
      allowed
    );
    expect(clampBudget({ rounds: 0, searches: -3, reads: 2.4, minutes: 1 }, allowed)).toEqual({
      rounds: 1,
      searches: 1,
      reads: 2,
      minutes: 1,
    });
  });

  it("a planner budget can only shrink the run", async () => {
    callUsd = 0;
    const small = turn("serious", {
      depth: "deep",
      budget: { rounds: 2, searches: 2, reads: 1, minutes: 1 },
    });
    const done = await small.run;
    expect(done.stats.rounds).toBe(2);
    expect(researchCalls[0]!.user).toContain("up to 2 tool rounds, 2 searches and 1 page reads");
  });
});
