/**
 * runAgentTurn sends one prompt-cache key on every model call of the turn: the caller's (the chat passes llm.ts
 * promptCacheKey, stable per conversation and tier), else a key for this turn alone. The model is scripted.
 */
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
    calls.push(o);
    return result("Infosys was founded in 1981 in Pune.", o.model);
  }),
  chatJSON: vi.fn(async (o: CallOpts) => ({
    data: { results: [], replacements: [] },
    calls: [result("{}", o.model)],
  })),
}));

import { runAgentTurn } from "../run.js";
import { MOE } from "../agent.js";

const research = () => calls.filter((c) => c.tools?.length);

describe("runAgentTurn: the prompt-cache key", () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it("sends the caller's key on the turn's research calls, the same on the next turn", async () => {
    for (let turn = 0; turn < 2; turn++)
      await runAgentTurn({
        agent: MOE,
        question: "When was Infosys founded?",
        depth: "quick",
        cacheKey: "moe-0123456789abcdef0123456789abcdef",
      });
    expect(research().length).toBeGreaterThanOrEqual(2);
    for (const c of research()) expect(c.affinity).toBe("moe-0123456789abcdef0123456789abcdef");
  });

  it("without one (a review, a workflow helper): one key per turn, the same on all its calls", async () => {
    await runAgentTurn({ agent: MOE, question: "When was Infosys founded?", depth: "quick" });
    await runAgentTurn({ agent: MOE, question: "When was Infosys founded?", depth: "quick" });
    const keys = research().map((c) => c.affinity);
    expect(keys.every(Boolean)).toBe(true);
    expect(keys[0]).not.toBe(keys.at(-1));
  });
});
