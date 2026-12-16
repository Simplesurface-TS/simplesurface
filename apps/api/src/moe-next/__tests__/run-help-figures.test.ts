/**
 * Moe reads our help pages (13 Nov): an answer that quotes a figure a help page read this turn states (a deck card's
 * "Up to $1.20 for 8 slides") is the page's, not an uncited figure, so no repair round rewrites it; a figure no page
 * states still goes to the repair. The model is scripted; no paid call.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CallOpts, CallResult, ReplyMsg } from "../llm.js";

let replies: ReplyMsg[] = [];
const fixes: unknown[] = [];
const result = (message: ReplyMsg, model: CallOpts["model"]): CallResult => ({
  message,
  finish: message.tool_calls?.length ? "tool_calls" : "stop",
  host: "fireworks",
  model,
  ms: 1,
  inTok: 10,
  cachedTok: 0,
  outTok: 5,
  thinkTok: 0,
  usd: 0.001,
});

vi.mock("../llm.js", () => ({
  chat: vi.fn(async (o: CallOpts) =>
    result(replies.shift() ?? { role: "assistant", content: "Fallback answer." }, o.model)
  ),
  chatJSON: vi.fn(async (o: CallOpts) => {
    fixes.push(o.messages);
    return {
      data: { results: [], replacements: [] },
      calls: [result({ role: "assistant", content: "{}" }, o.model)],
    };
  }),
}));

import { runAgentTurn } from "../run.js";
import { MOE } from "../agent.js";
import { modelFor } from "../models.js";

const readHelp: ReplyMsg = {
  role: "assistant",
  content: null,
  tool_calls: [
    {
      id: "h1",
      type: "function",
      function: { name: "read_help", arguments: '{"page":"files-made-from-the-simpledoc"}' },
    },
  ],
};
const say = (content: string): ReplyMsg => ({ role: "assistant", content });

const run = () =>
  runAgentTurn({
    agent: { ...MOE, model: modelFor("casual", "research") },
    tier: "casual",
    question: "Roughly what does a deck cost?",
    depth: "quick",
    today: "2026-11-13",
    budget: { rounds: 4, searches: 4, reads: 3, minutes: 2 },
  });

describe("a figure from a help page read this turn", () => {
  beforeEach(() => {
    replies = [];
    fixes.length = 0;
  });

  it("stands without a citation, and no repair round runs", async () => {
    const answer =
      "The card tells you the most it can cost before anything starts, for example up to $1.20 for 8 slides. See [Files made from the simpledoc](/help/files-made-from-the-simpledoc).";
    replies = [readHelp, say(answer)];
    const out = await run();
    expect(out.answer).toBe(answer);
    expect(out.claims.every((c) => c.uncitedNumbers.length === 0)).toBe(true);
    expect(fixes).toHaveLength(0);
  });

  it("a figure no page states still goes to the repair", async () => {
    replies = [readHelp, say("A 10-slide deck costs $3.40.")];
    const out = await run();
    expect(fixes.length).toBeGreaterThan(0);
    expect(out.claims.some((c) => c.uncitedNumbers.length > 0)).toBe(true);
  });
});
