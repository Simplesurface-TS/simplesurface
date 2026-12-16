/**
 * The $4 report budget (moe-next/models.ts REPORT_BUDGET_USD), a soft stop: what the report's earlier turns and files
 * cost, added to this turn's spend, stops new research rounds and the answer says the report is at its budget. The
 * model and the search are scripted; no paid call.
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

import { REPORT_BUDGET_NOTE, runAgentTurn, type TurnStep } from "../run.js";
import { MOE } from "../agent.js";
import { REPORT_BUDGET_USD, modelFor } from "../models.js";
import type { Activity } from "../tools.js";

const turn = (spent: number | undefined) => {
  const steps: Activity[] = [];
  const trace: TurnStep[] = [];
  const run = runAgentTurn({
    agent: { ...MOE, model: modelFor("serious", "research") },
    tier: "serious",
    question: "How big were capsule sales in Germany in 2024?",
    depth: "deep",
    today: "2026-10-19",
    trace,
    onActivity: (a) => steps.push(a),
    ...(spent === undefined ? {} : { reportSpentUsd: spent }),
  });
  return { run, steps, trace };
};

describe("runAgentTurn: the report budget", () => {
  beforeEach(() => {
    callUsd = 0.05;
    researchCalls.length = 0;
    checkerModels.length = 0;
  });

  it("is $4", () => {
    expect(REPORT_BUDGET_USD).toBe(4);
  });

  it("a report already at its budget starts no round, answers from what it has and says so in one plain line", async () => {
    const { run, steps } = turn(REPORT_BUDGET_USD);
    const done = await run;
    const research = researchCalls.filter((c) => !/Stop researching/.test(c.user));
    expect(research).toHaveLength(0);
    expect(done.stats.rounds).toBe(0);
    expect(done.answer).not.toBe("");
    const notes = steps.filter((s) => s.kind === "note").map((s) => s.text);
    expect(notes).toContain(REPORT_BUDGET_NOTE);
    // The writer is told to say the report is at its budget, with no amounts.
    const forced = researchCalls.find((c) => /Stop researching/.test(c.user));
    expect(forced?.user).toMatch(/used its budget/);
    expect(forced?.user).toMatch(/no amounts/);
    expect(REPORT_BUDGET_NOTE).not.toMatch(/\$|\d/);
  });

  it("a report near its budget finishes the round in flight, then stops", async () => {
    // 3.9 spent before; each round costs 0.05 + the search: the second round's start is past 4.
    const { run, steps } = turn(3.9);
    const done = await run;
    expect(done.stats.rounds).toBeGreaterThanOrEqual(1);
    expect(done.stats.rounds).toBeLessThan(5);
    expect(steps.map((s) => s.text)).toContain(REPORT_BUDGET_NOTE);
  });

  it("a report well under its budget is not stopped by it", async () => {
    const { run, steps } = turn(0.2);
    await run;
    expect(steps.map((s) => s.text)).not.toContain(REPORT_BUDGET_NOTE);
  });

  it("a turn with no earlier spend is as before", async () => {
    const { run, steps } = turn(undefined);
    await run;
    expect(steps.map((s) => s.text)).not.toContain(REPORT_BUDGET_NOTE);
  });
});
