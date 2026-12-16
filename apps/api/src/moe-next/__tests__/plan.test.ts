import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CallOpts, CallResult } from "../llm.js";

const calls: CallOpts[] = [];
let reply: unknown = {};
let fail: Error | null = null;

const result = (model: CallOpts["model"]): CallResult => ({
  message: { role: "assistant", content: "{}" },
  finish: "stop",
  host: "fireworks",
  model,
  ms: 7,
  inTok: 600,
  cachedTok: 100,
  outTok: 120,
  thinkTok: 0,
  usd: 0.00017,
});

vi.mock("../llm.js", () => ({
  chatJSON: vi.fn(async (o: CallOpts) => {
    calls.push({ ...o, messages: [...o.messages] });
    if (fail) throw fail;
    return { data: reply, calls: [result(o.model)] };
  }),
}));

import { planTurn } from "../plan.js";
import type { TurnStep } from "../run.js";

describe("planTurn", () => {
  beforeEach(() => {
    calls.length = 0;
    reply = {};
    fail = null;
  });

  it("takes the depth and angles the sizing model picked", async () => {
    reply = {
      depth: "deep",
      why: "market sizing across many players",
      angles: ["annual reports of the top 3 players", "regulator statistics"],
    };
    const plan = await planTurn({ question: "How big is the Indian pet food market?" });
    expect(plan.depth).toBe("deep");
    expect(plan.why).toBe("market sizing across many players");
    expect(plan.angles).toEqual(["annual reports of the top 3 players", "regulator statistics"]);
  });

  it("asks a cheap helper model, not the research model", async () => {
    await planTurn({ question: "When was Infosys founded?" });
    expect(calls[0].model).toBe("glm-5.3-flash");
  });

  it("hands the sizing model the earlier questions and the attached document", async () => {
    await planTurn({
      question: "And in FY25?",
      priorQuestions: ["What was Infosys revenue in FY24?", "   "],
      contextName: "Q3 board pack.docx",
    });
    const user = calls[0].messages.at(-1)?.content as string;
    expect(user).toContain("What was Infosys revenue in FY24?");
    expect(user).toContain("Q3 board pack.docx");
    expect(user).toContain("And in FY25?");
  });

  it("records the sizing call on the turn's trace so it is metered with the rest", async () => {
    reply = { depth: "quick", why: "one date", angles: [] };
    const trace: TurnStep[] = [];
    await planTurn({ question: "When was Infosys founded?", trace });
    expect(trace).toHaveLength(1);
    expect(trace[0]).toMatchObject({
      step: "plan",
      modelKey: "glm-5.3-flash",
      host: "fireworks",
      usd: 0.00017,
      tokens: { in: 600, cached: 100, out: 120 },
    });
  });

  it("falls back to standard depth when the model returns something else", async () => {
    reply = { depth: "exhaustive", why: "x", angles: "not a list" };
    const plan = await planTurn({ question: "Anything" });
    expect(plan.depth).toBe("standard");
    expect(plan.angles).toEqual([]);
  });

  it("never picks review depth, which only the caller sets", async () => {
    reply = { depth: "review", angles: [] };
    expect((await planTurn({ question: "Anything" })).depth).toBe("standard");
  });

  it("keeps at most six angles and drops blank ones", async () => {
    reply = { depth: "deep", angles: ["a", " ", "b", "c", "d", "e", "f", "g"] };
    expect((await planTurn({ question: "Anything" })).angles).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
      "f",
    ]);
  });

  it("researches at standard depth when the sizing step fails", async () => {
    fail = new Error("fireworks is down");
    const trace: TurnStep[] = [];
    const plan = await planTurn({ question: "Anything", trace });
    expect(plan).toEqual({ depth: "standard", why: "", angles: [] });
    expect(trace).toEqual([]);
  });

  it("still stops when the run was stopped", async () => {
    const stopped = new Error("The run was stopped.");
    stopped.name = "AbortError";
    fail = stopped;
    await expect(planTurn({ question: "Anything" })).rejects.toThrow("The run was stopped.");
  });
});
