// A second workflow written only as data, from the same blocks, catalogues and checks: "compare these N on these
// criteria". A TEST FIXTURE, never shipped content (CEO, 22 Oct: we sell report software, not report types). It proves
// a workflow composes with no code: one fan-out over the analyst's list, the citation and number checks per item, a
// merge in the list's order, and back to Moe.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseWorkflowDefinition } from "@simplesurface/shared";

type Call = { model: string; messages: { role: string; content: unknown }[] };
const calls = vi.hoisted(() => [] as Call[]);

vi.mock("../../moe-next/llm.js", async (orig) => {
  const real = (await orig()) as object;
  const reply = (c: Call, content: string) => ({
    message: { role: "assistant", content },
    finish: "stop",
    host: "together",
    model: c.model,
    ms: 1,
    inTok: 50,
    cachedTok: 0,
    outTok: 50,
    thinkTok: 0,
    usd: 0.005,
  });
  return {
    ...real,
    chat: vi.fn(async (c: Call) => {
      calls.push(c);
      const item = String(c.messages[1]?.content ?? "");
      const name = /Item \d+ of \d+:\n(.+)/.exec(item)?.[1] ?? "?";
      return reply(c, JSON.stringify({ text: `${name}: revenue was $12 million in 2024 [S1.1].` }));
    }),
    chatJSON: vi.fn(async (c: Call) => ({ data: { skills: [] }, calls: [reply(c, "{}")] })),
  };
});

import { runWorkflow } from "../../workflows/runner.js";
import { addPassage, newEvidence, webSource } from "../../moe-next/evidence.js";
import "../../workflows/keys.js";
import "../index.js";

const COMPARE = {
  title: "Compare side by side",
  tool: {
    name: "compare_side_by_side",
    description:
      "Finds the same facts for each of several entities, cited, so they can be set side by side.",
  },
  input: "list",
  mode: "turn",
  units: { one: "entity", many: "entities" },
  steps: [
    {
      id: "each",
      block: "fanout",
      over: "$input.items",
      with: ["$input.about"],
      concurrency: 3,
      helper: {
        brief: "Find each criterion for this one entity, and cite every value with its passage id.",
        tools: ["gather", "read", "calculate"],
        model: "research",
        output: "note",
        budget: { rounds: 3, searches: 4, reads: 3, cents: 20 },
      },
    },
    { id: "cite", block: "check", check: "citation", on: "$each", mode: "flag" },
    { id: "grade", block: "check", check: "number_grade", on: "$cite", mode: "flag" },
    {
      id: "grid",
      block: "merge",
      from: "$grade",
      order_by: "$input.items",
      totals: ["numbers", "found"],
    },
    { id: "back", block: "handoff", to: "moe", from: "$grid" },
  ],
};

beforeEach(() => {
  calls.length = 0;
});

describe("compare-N, a workflow written as data only (test fixture)", () => {
  it("parses and runs end to end with no new code", async () => {
    expect(parseWorkflowDefinition(COMPARE)).toMatchObject({ ok: true });
    const ev = newEvidence();
    const s = webSource(ev, { url: "https://a.example/r", title: "Results" });
    const page = "Revenue was $12 million in 2024.";
    ev.setPage(s.id, page, { state: "full", how: "search" });
    addPassage(ev, s, page, { how: "search" });
    const out = await runWorkflow({
      workflowId: "compare-fixture",
      definition: COMPARE,
      input: { items: ["Ather", "Ola", "TVS"], about: ["revenue, 2024"] },
      tier: "casual",
      capUsd: 2,
      signal: new AbortController().signal,
      evidence: ev,
    });
    expect(out.status).toBe("done");
    const grid = out.state.steps.grid!.output as {
      items: { key: string; value: { text: string } }[];
      totals: Record<string, number>;
    };
    expect(grid.items.map((i) => i.key)).toEqual(["Ather", "Ola", "TVS"]);
    expect(grid.totals).toEqual({ numbers: 3, found: 3 });
    expect(calls).toHaveLength(3);
  });
});
