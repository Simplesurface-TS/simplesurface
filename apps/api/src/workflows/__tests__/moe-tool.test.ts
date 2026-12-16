/**
 * Moe calls a published workflow as a tool, through its own loop (runAgentTurn): the spec comes from the definition,
 * the workflow runs inside the call, its helper's steps land on the turn's trace (so the turn's meter charges them),
 * and a helper is never offered the workflow. With none published, Moe's tool list is today's.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Call = {
  messages: { role: string; content: unknown }[];
  tools?: { function: { name: string } }[];
  model: string;
};
const calls = vi.hoisted(() => [] as Call[]);

vi.mock("../../moe-next/llm.js", async (orig) => {
  const real = (await orig()) as object;
  const reply = (c: Call, message: Record<string, unknown>) => ({
    message: { role: "assistant", content: null, ...message },
    finish: "stop",
    host: "together",
    model: c.model,
    ms: 1,
    inTok: 5,
    cachedTok: 0,
    outTok: 5,
    thinkTok: 0,
    usd: 0.01,
  });
  return {
    ...real,
    chat: vi.fn(async (c: Call) => {
      calls.push(c);
      const system = String(c.messages[0]?.content ?? "");
      if (system.includes("ANSWER HELPER")) return reply(c, { content: "Helper found 42." });
      const toolResult = c.messages.find((m) => m.role === "tool");
      if (toolResult) return reply(c, { content: `Moe says: ${String(toolResult.content)}` });
      return reply(c, {
        tool_calls: [
          {
            id: "t1",
            type: "function",
            function: {
              name: "two_steps",
              arguments: JSON.stringify({ text: "How big?", items: ["a", "b"] }),
            },
          },
        ],
      });
    }),
    chatJSON: vi.fn(async () => ({ data: {}, calls: [] })),
  };
});

import { runAgentTurn, type TurnStep } from "../../moe-next/run.js";
import { MOE } from "../../moe-next/agent.js";
import { EMPTY_SNAPSHOT, setSnapshot, withContentScope } from "../../moe-content/store.js";
import { workflowTools, offeredWorkflows } from "../moe-tool.js";

const TWO_STEP = {
  title: "Two steps",
  tool: { name: "two_steps", description: "Answers a sizing question in two steps." },
  input: "question",
  mode: "turn",
  steps: [
    { id: "answer", block: "helper", helper: { brief: "ANSWER HELPER" } },
    { id: "back", block: "handoff", to: "moe", from: "$answer" },
  ],
};
const draft = <T>(drafts: Record<string, unknown>, fn: () => Promise<T>) =>
  withContentScope(
    { snap: EMPTY_SNAPSHOT, drafts: new Map(Object.entries(drafts)), draftOf: "admin" },
    fn
  );
const turn = (trace: TurnStep[]) =>
  runAgentTurn({
    agent: { ...MOE, tools: ["search", "read", "calculate"] },
    question: "How big is it?",
    depth: "quick",
    rewrite: false,
    trace,
    workflows: workflowTools({ tier: "casual" }),
  });

beforeEach(() => {
  calls.length = 0;
  setSnapshot(EMPTY_SNAPSHOT);
});

describe("Moe calls a published workflow as a tool", () => {
  it("offers it by its definition, runs it in the call, meters its steps on the turn", async () => {
    const trace: TurnStep[] = [];
    const res = await draft({ "workflow:two-steps": TWO_STEP }, () => turn(trace));
    expect(calls[0]!.tools!.map((t) => t.function.name)).toEqual([
      "search",
      "read",
      "calculate",
      "two_steps",
    ]);
    expect(res.answer).toBe("Moe says: Helper found 42.");
    // Moe's two calls and the helper's one, all on the turn's trace.
    expect(trace).toHaveLength(3);
    // The helper was offered no workflow (and no tool at all: its step asked for none).
    const helper = calls.find((c) => String(c.messages[0]?.content).includes("ANSWER HELPER"))!;
    expect((helper.tools ?? []).map((t) => t.function.name)).toEqual([]);
  });

  it("with none published, Moe's tools are today's", async () => {
    await turn([]);
    expect(calls[0]!.tools!.map((t) => t.function.name)).toEqual(["search", "read", "calculate"]);
  });

  it("is not offered when off for the tier, unreadable, or named like one of Moe's tools", async () => {
    await draft(
      {
        "workflow:two-steps": TWO_STEP,
        "workflow:broken": { title: "x" },
        "workflow:clash": { ...TWO_STEP, tool: { name: "search", description: "x" } },
        "workflow:serious-only": {
          ...TWO_STEP,
          tool: { name: "deep_one", description: "x" },
          tiers: ["serious"],
        },
      },
      async () => {
        expect(offeredWorkflows("casual").map((w) => w.id)).toEqual(["two-steps"]);
        expect(
          offeredWorkflows("serious")
            .map((w) => w.id)
            .sort()
        ).toEqual(["serious-only", "two-steps"]);
      }
    );
    await draft({ "workflow:two-steps": TWO_STEP, "setting:wf.casual.enabled": 0 }, async () =>
      expect(offeredWorkflows("casual")).toEqual([])
    );
  });
});

describe("a job-mode workflow", () => {
  const JOB = {
    ...TWO_STEP,
    input: "list",
    mode: "job",
    steps: [
      { id: "answer", block: "helper", helper: { brief: "ANSWER HELPER" } },
      { id: "start", block: "gate", shows: "$answer", items: "$input.items", per_item_cents: 10 },
    ],
  };

  it("runs the steps above its Gate on the turn's meter, then offers its Start card; nothing else runs", async () => {
    const offered: unknown[] = [];
    const trace: TurnStep[] = [];
    const res = await draft({ "workflow:two-steps": JOB }, () =>
      runAgentTurn({
        agent: { ...MOE, tools: ["search"] },
        question: "How big is it?",
        depth: "quick",
        rewrite: false,
        trace,
        workflows: workflowTools({
          tier: "casual",
          offerJob: async (o) => {
            offered.push(o.outcome.status);
            return { jobId: "j1" };
          },
        }),
      })
    );
    expect(offered).toEqual(["waiting"]);
    expect(res.answer).toMatch(
      /^Moe says: Two steps is ready: its Start card is under your answer/
    );
    expect(trace).toHaveLength(3);
  });

  it("with no place to show a card, Moe is told so and nothing runs", async () => {
    const res = await draft({ "workflow:two-steps": JOB }, () =>
      runAgentTurn({
        agent: { ...MOE, tools: ["search"] },
        question: "How big is it?",
        depth: "quick",
        rewrite: false,
        trace: [],
        workflows: workflowTools({ tier: "casual" }),
      })
    );
    expect(res.answer).toMatch(/cannot be shown here/);
    expect(calls.some((c) => String(c.messages[0]?.content).includes("ANSWER HELPER"))).toBe(false);
  });
});
