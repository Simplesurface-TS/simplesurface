import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CallOpts, CallResult } from "../llm.js";

const calls: CallOpts[] = [];

const result = (content: string, model: CallOpts["model"]): CallResult => ({
  message: { role: "assistant", content },
  finish: "stop",
  host: "fireworks",
  model,
  ms: 1,
  inTok: 10,
  cachedTok: 0,
  outTok: 5,
  thinkTok: 0,
  usd: 0.0001,
});

vi.mock("../llm.js", () => ({
  chat: vi.fn(async (o: CallOpts) => {
    calls.push({ ...o, messages: [...o.messages] });
    return result("Infosys was founded in 1981.", o.model);
  }),
  chatJSON: vi.fn(async (o: CallOpts) => ({
    data: { results: [], replacements: [] },
    calls: [result("{}", o.model)],
  })),
}));

import { runAgentTurn } from "../run.js";
import { MOE } from "../agent.js";

const firstUserMessage = () => calls[0].messages.find((m) => m.role === "user")?.content as string;

describe("runAgentTurn — the planner's angles", () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it("hands the angles to the research model with the question", async () => {
    await runAgentTurn({
      agent: MOE,
      question: "How big is the Indian pet food market?",
      depth: "standard",
      angles: ["annual reports of the top 3 players", " ", "regulator statistics"],
    });
    expect(firstUserMessage()).toContain(
      "Angles code suggests, not the analyst's words: annual reports of the top 3 players; regulator statistics."
    );
  });

  it("3.5.3 · the line says they are never the analyst's: never 'your five angles', in an outline or its sentence", async () => {
    await runAgentTurn({
      agent: MOE,
      question: "Make me a market assessment deck on UK heat pumps",
      depth: "standard",
      angles: ["installer surveys", "MCS register", "grant uptake", "OEM reports", "price lists"],
    });
    const line = firstUserMessage()
      .split("\n")
      .find((l) => l.startsWith("Angles code suggests"))!;
    expect(line).toContain("never credit them to the analyst");
    expect(line).toContain('never "your five angles"');
    expect(line).toContain("an outline or its one sentence");
  });

  it("says nothing about angles when the planner gave none", async () => {
    await runAgentTurn({
      agent: MOE,
      question: "When was Infosys founded?",
      depth: "quick",
      angles: [],
    });
    expect(firstUserMessage()).not.toContain("Angles code suggests");
  });
});
