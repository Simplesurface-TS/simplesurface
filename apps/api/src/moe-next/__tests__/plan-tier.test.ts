/**
 * The planner on each tier: casual sizes the question as it always did; serious also sets the research plan (rounds,
 * searches, reads) within the tier's budget, and code holds it there. The model is scripted; no paid call.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CallOpts, CallResult } from "../llm.js";

const calls: CallOpts[] = [];
let reply: unknown = {};

vi.mock("../llm.js", () => ({
  chatJSON: vi.fn(async (o: CallOpts) => {
    calls.push({ ...o, messages: [...o.messages] });
    const r: CallResult = {
      message: { role: "assistant", content: "{}" },
      finish: "stop",
      host: "openrouter",
      model: o.model,
      ms: 7,
      inTok: 600,
      cachedTok: 0,
      outTok: 120,
      thinkTok: 0,
      usd: 0.01,
    };
    return { data: reply, calls: [r] };
  }),
}));

import { planTurn, sizingFor } from "../plan.js";
import { TIERS } from "../models.js";
import type { TurnStep } from "../run.js";

const system = () => calls[0]!.messages[0]!.content as string;

describe("planTurn on a tier", () => {
  beforeEach(() => {
    calls.length = 0;
    reply = {};
  });

  it("casual: the sizing prompt and the plan are what they always were", async () => {
    reply = {
      depth: "deep",
      why: "many players",
      angles: ["a"],
      rounds: 99,
      searches: 99,
      reads: 99,
    };
    const plan = await planTurn({ question: "Q", tier: "casual" });
    expect(calls[0]!.model).toBe("glm-5.3-flash");
    expect(system()).toBe(sizingFor("casual"));
    expect(system()).toMatch(
      /Return JSON: \{"depth":"quick\|standard\|deep","why":"<under 15 words>","angles":\["\.\.\."\]\}$/
    );
    expect(system()).not.toMatch(/maximums/);
    // Whatever the model sent beyond the sizing, a casual plan sets no limits.
    expect(plan).toEqual({ depth: "deep", why: "many players", angles: ["a"] });
  });

  it("serious: runs on the tier's planner model and tells it the maximums per depth", async () => {
    await planTurn({ question: "Q", tier: "serious" });
    expect(calls[0]!.model).toBe("gpt-6.1-sol");
    expect(system()).toContain("You set the research plan; these are the maximums you may use");
    const b = TIERS.serious.budgets;
    expect(system()).toContain(
      `- deep: at most ${b.deep.rounds} rounds, ${b.deep.searches} searches, ${b.deep.reads} page reads`
    );
    expect(system()).toContain(`- quick: at most ${b.quick.rounds} rounds`);
    expect(system()).toContain('"rounds":0,"searches":0,"reads":0');
  });

  it("serious: takes the limits the planner asked for, inside the budget", async () => {
    reply = { depth: "standard", why: "x", angles: [], rounds: 7, searches: 6, reads: 9 };
    const plan = await planTurn({ question: "Q", tier: "serious" });
    expect(plan.asked).toEqual({ rounds: 7, searches: 6, reads: 9 });
    // Minutes are the tier's own for the depth: the planner does not set them.
    expect(plan.budget).toEqual({
      rounds: 7,
      searches: 6,
      reads: 9,
      minutes: TIERS.serious.budgets.standard.minutes,
    });
  });

  it("serious: code clamps what the planner asked for to the tier's budget for the depth", async () => {
    reply = { depth: "quick", why: "x", angles: [], rounds: 40, searches: "30", reads: 1000 };
    const plan = await planTurn({ question: "Q", tier: "serious" });
    const quick = TIERS.serious.budgets.quick;
    // What it asked and what code allowed are both kept, for the plan step's trace.
    expect(plan.asked).toEqual({ rounds: 40, searches: 30, reads: 1000 });
    expect(plan.budget).toEqual(quick);
  });

  it("serious: a limit the planner leaves out or gets wrong is the tier's own for the depth", async () => {
    reply = { depth: "deep", why: "x", angles: [], rounds: "many", searches: 0, reads: -2.5 };
    const plan = await planTurn({ question: "Q", tier: "serious" });
    expect(plan.asked).toEqual({});
    expect(plan.budget).toEqual(TIERS.serious.budgets.deep);
  });

  it("serious: a planner that fails costs the turn nothing but a default, with no limits set", async () => {
    const { chatJSON } = await import("../llm.js");
    vi.mocked(chatJSON).mockRejectedValueOnce(new Error("openrouter is down"));
    const plan = await planTurn({ question: "Q", tier: "serious" });
    expect(plan).toEqual({ depth: "standard", why: "", angles: [] });
  });

  it("records the tier on the sizing step", async () => {
    reply = { depth: "quick" };
    const trace: TurnStep[] = [];
    await planTurn({ question: "Q", tier: "serious", trace });
    expect(trace[0]).toMatchObject({ step: "plan", modelKey: "gpt-6.1-sol", tier: "serious" });
  });
});
