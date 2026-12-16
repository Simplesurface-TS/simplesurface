/**
 * runToolCall runs only the tools offered this turn (final-fixes R3 later 8): a call to any other tool name, such as
 * the helper-only `gather` or a tool dropped for this turn, comes back as "no such tool" and runs nothing.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CallOpts, CallResult } from "../llm.js";
import { content, fill } from "../../moe-content/store.js";

const calls: CallOpts[] = [];

const result = (message: CallResult["message"], model: CallOpts["model"]): CallResult => ({
  message,
  finish: message.tool_calls?.length ? "tool_calls" : "stop",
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
    if (calls.length > 1)
      return result({ role: "assistant", content: "Nothing to add here." }, o.model);
    return result(
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "c1",
            type: "function",
            function: { name: "gather", arguments: JSON.stringify({ query: "pet food India" }) },
          },
          {
            id: "c2",
            type: "function",
            function: {
              name: "calculate",
              arguments: JSON.stringify({ expression: "2 + 2", unit: "tonnes" }),
            },
          },
        ],
      },
      o.model
    );
  }),
  chatJSON: vi.fn(async (o: CallOpts) => ({
    data: { results: [], replacements: [] },
    calls: [result({ role: "assistant", content: "{}" }, o.model)],
  })),
}));

import { runAgentTurn } from "../run.js";
import { newTurnLedger } from "../ledger.js";
import { doneThisTurn } from "../history-did.js";
import type { Activity } from "../tools.js";
import { MOE } from "../agent.js";

const toolReplies = () =>
  Object.fromEntries(
    (calls[1]?.messages ?? [])
      .filter((m) => m.role === "tool")
      .map((m) => [(m as { tool_call_id: string }).tool_call_id, m.content as string])
  );

describe("runAgentTurn: only the tools offered this turn run", () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it("refuses gather (helper-only) and a tool left out of this turn's list, and runs neither", async () => {
    const ledger = newTurnLedger();
    const lines: Activity[] = [];
    await runAgentTurn({
      agent: { ...MOE, tools: ["search", "read"] },
      question: "How big is the Indian pet food market?",
      depth: "standard",
      ledger,
      onActivity: (a) => lines.push(a),
    });
    const offered = (calls[0]!.tools ?? []).map((t) => t.function.name);
    expect(offered).not.toContain("gather");
    expect(offered).not.toContain("calculate");
    // A name Moe has no tool for is "no such tool"; one of Moe's own tools withheld this turn is "not offered on this
    // turn", never "no such tool" (H3 follow-up).
    expect(toolReplies().c1).toBe('There is no tool called "gather".');
    expect(toolReplies().c2).toBe(
      fill(content.get("prompt:tools.NOT_OFFERED") as string, { name: "calculate" })
    );
    expect(toolReplies().c2).not.toMatch(/There is no tool called/);
    // Each refused call is on the ledger, refused, and on the strip with its line.
    expect(ledger.entries.map((e) => [e.tool, e.outcome, e.landed])).toEqual([
      ["gather", "refused", false],
      ["calculate", "refused", false],
    ]);
    // The turn's one ledger (H2 stores it as the moe_ledger record): the refusals are on it, and the next turn's
    // "[Moe did: ...]" line lists nothing, since nothing was done.
    expect(doneThisTurn(ledger.entries)).toEqual([]);
    expect(lines.filter((a) => a.line === "tool.refused").map((a) => a.text)).toEqual([
      "A step isn't available this turn",
      "A calculation isn't available this turn",
    ]);
  });

  it("still runs a tool that was offered", async () => {
    await runAgentTurn({
      agent: { ...MOE, tools: ["calculate"] },
      question: "What is 2 + 2 tonnes?",
      depth: "standard",
    });
    const replies = toolReplies();
    expect(replies.c1).toBe('There is no tool called "gather".');
    expect(replies.c2).not.toMatch(/There is no tool called/);
    expect(replies.c1).toBe(
      fill(content.get("prompt:tools.UNKNOWN") as string, { name: "gather" })
    );
  });
});
