/**
 * Regression set, 13 Nov (after #1121): a coverage step sent Moe's answer back while rounds remained, for a part its
 * term matching called "not found" (R2a: the counts were in the turn's sources) or an action it called "not done"
 * (R3: the outline card was up and waiting on the analyst's sign-off; Moe went on researching to the spend limit).
 * The step is gone: an answer Moe writes ends the turn, with rounds left, and is never sent back. The model is
 * scripted; no paid call.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CallOpts, CallResult, Msg, ReplyMsg } from "../llm.js";

const asked: Msg[][] = [];
let replies: ReplyMsg[] = [];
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
  chat: vi.fn(async (o: CallOpts) => {
    asked.push([...o.messages]);
    return result(replies.shift() ?? { role: "assistant", content: "Fallback answer." }, o.model);
  }),
  chatJSON: vi.fn(async (o: CallOpts) => ({
    data: { results: [], replacements: [] },
    calls: [result({ role: "assistant", content: "{}" }, o.model)],
  })),
}));

import { runAgentTurn } from "../run.js";
import { MOE } from "../agent.js";
import { modelFor } from "../models.js";

const say = (content: string): ReplyMsg => ({ role: "assistant", content });
const calculate: ReplyMsg = {
  role: "assistant",
  content: null,
  tool_calls: [
    {
      id: "c1",
      type: "function",
      function: { name: "calculate", arguments: '{"expression":"2 + 2","label":"sum"}' },
    },
  ],
};

const run = (question: string) =>
  runAgentTurn({
    agent: { ...MOE, model: modelFor("casual", "research") },
    tier: "casual",
    question,
    depth: "standard",
    today: "2026-11-13",
    budget: { rounds: 6, searches: 4, reads: 4, minutes: 5 },
  });

const userLines = (msgs: Msg[]) =>
  msgs.filter((m) => m.role === "user").map((m) => String(m.content ?? ""));

describe("an answer Moe writes stands", () => {
  beforeEach(() => {
    asked.length = 0;
    replies = [];
  });

  it("R3: the outline card awaiting sign-off ends the turn, with rounds left", async () => {
    const card = "The outline card is up. Sign it off and I'll make the deck from it.";
    replies = [calculate, say(card)];
    const out = await run("Make me a 6-slide deck on the UK heat pump market.");
    expect(out.answer).toBe(card);
    expect(asked).toHaveLength(2);
    expect(out.stats.rounds).toBe(2);
    expect(out.stats.forcedWrite).toBe(false);
  });

  it("R2a: an answer is never sent back for a part code thinks is missing; nothing is said after it", async () => {
    const answer =
      "Installations rose 7% to 51,886 in 2025. The 2028 target is 600,000 a year. I could not find a 2026 count.";
    replies = [say(answer), say("A rewrite that should never be asked for.")];
    const out = await run("What were installations in 2025, the 2028 target, and the 2026 count?");
    expect(out.answer).toBe(answer);
    expect(asked).toHaveLength(1);
    expect(userLines(asked[0]!).join("\n")).not.toMatch(/not found|not done|parts of the ask/i);
  });
});
