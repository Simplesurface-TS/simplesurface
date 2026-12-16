/**
 * Staging, 12 Nov (threads 0cc7bc20 and 5599a288): Together sent no reply in 75 s, the OpenRouter backup spent its
 * whole allowance thinking (finish "length", no text), the answer's write on Together did the same (62k to 67k
 * characters of reasoning, no text), and the turn failed with "The model did not produce an answer." after five
 * minutes. The backup also wrote its calculate call as DSML text. Now a call that spends its allowance thinking makes
 * the rest of the turn think less (low effort, thinking off), and DSML in text runs as the tool call it names. The
 * model is scripted; no paid call.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CallOpts, CallResult } from "../llm.js";

type Scripted = {
  content: string | null;
  finish?: string;
  calls?: { name: string; arguments: string }[];
};
const asked: CallOpts[] = [];
let replies: Scripted[] = [];
const result = (r: Scripted | undefined, model: CallOpts["model"], n: number): CallResult => ({
  message: {
    role: "assistant",
    content: r ? r.content : "Fallback answer.",
    ...(r?.calls?.length
      ? {
          tool_calls: r.calls.map((c, i) => ({
            id: `c${n}-${i}`,
            type: "function" as const,
            function: c,
          })),
        }
      : {}),
  },
  finish: r?.finish ?? (r?.calls?.length ? "tool_calls" : "stop"),
  host: "together",
  model,
  ms: 1,
  inTok: 10,
  cachedTok: 0,
  outTok: 16_000,
  thinkTok: 0,
  usd: 0.01,
});

vi.mock("../llm.js", () => ({
  chat: vi.fn(async (o: CallOpts) => {
    asked.push({ ...o, messages: [...o.messages] });
    return result(replies.shift(), o.model, asked.length);
  }),
  chatJSON: vi.fn(async (o: CallOpts) => ({
    data: { results: [], replacements: [] },
    calls: [result({ content: "{}" }, o.model, 0)],
  })),
}));

import { runAgentTurn } from "../run.js";
import { MOE } from "../agent.js";
import { modelFor } from "../models.js";

const calc = {
  name: "calculate",
  arguments: JSON.stringify({ expression: "2 + 2", label: "four" }),
};
const run = (rounds: number) =>
  runAgentTurn({
    agent: { ...MOE, model: modelFor("casual", "research") },
    tier: "casual",
    question: "Now put a short summary of it in a new part called Key numbers.",
    depth: "quick",
    today: "2026-11-12",
    budget: { rounds, searches: 2, reads: 2, minutes: 2 },
  });
const lastUser = (o: CallOpts) =>
  String([...o.messages].reverse().find((m) => m.role === "user")?.content ?? "");
const thinksLess = (o: CallOpts) =>
  o.effort === "low" &&
  (o.hostBody?.together as { reasoning?: { enabled?: boolean } } | undefined)?.reasoning
    ?.enabled === false &&
  (o.hostBody?.openrouter as { reasoning?: { enabled?: boolean } } | undefined)?.reasoning
    ?.enabled === false;

describe("a call that spends its whole allowance thinking", () => {
  beforeEach(() => {
    asked.length = 0;
    replies = [];
  });

  it("in the write: asked again once, thinking less, and the turn answers instead of failing (79450186)", async () => {
    replies = [
      { content: null, calls: [calc] },
      { content: null, finish: "length" },
      { content: "Key numbers: four, from the calculation." },
    ];
    const out = await run(1);
    expect(out.answer).toBe("Key numbers: four, from the calculation.");
    expect(out.stats.forcedWrite).toBe(true);
    // The first write thought as usual; the second thinks less and hears why.
    expect(thinksLess(asked[1]!)).toBe(false);
    expect(thinksLess(asked[2]!)).toBe(true);
    expect(lastUser(asked[2]!)).toMatch(
      /^Your thinking used the whole allowance and you wrote nothing/
    );
  });

  it("in a research round: the rest of the turn thinks less, and Moe is told why", async () => {
    replies = [{ content: null, finish: "length" }, { content: "The answer." }];
    const out = await run(3);
    expect(out.answer).toBe("The answer.");
    expect(thinksLess(asked[0]!)).toBe(false);
    expect(thinksLess(asked[1]!)).toBe(true);
    expect(lastUser(asked[1]!)).toMatch(/^Your thinking used the whole allowance/);
  });

  it("a reply that writes text keeps thinking as it was", async () => {
    replies = [{ content: "The answer." }];
    await run(3);
    expect(thinksLess(asked[0]!)).toBe(false);
    expect(asked).toHaveLength(1);
  });
});

describe("a tool call written as DSML text (eaea45b0: the backup's calculate)", () => {
  beforeEach(() => {
    asked.length = 0;
    replies = [];
  });

  it("runs as the tool call it names, and the markup never reaches the answer", async () => {
    replies = [
      {
        content:
          '<｜DSML｜tool_calls>\n<｜DSML｜invoke name="calculate">\n<｜DSML｜parameter name="expression" string="true">110000 * 3680</｜DSML｜parameter>\n<｜DSML｜parameter name="label" string="true">installed value</｜DSML｜parameter>\n</｜DSML｜invoke>\n</｜DSML｜tool_calls>',
      },
      { content: "Installed value: 404,800,000 [C1]." },
    ];
    const out = await run(3);
    expect(
      out.evidence.sources.some((s) => s.kind === "calc" && s.label === "installed value")
    ).toBe(true);
    expect(out.answer).not.toMatch(/DSML/);
    // The call went back to the model as a tool call with its result, not as text.
    const tool = asked[1]!.messages.find((m) => m.role === "tool");
    expect(String(tool?.content)).toMatch(/110000 \* 3680/);
  });
});
