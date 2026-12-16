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
    // Copy: the engine keeps appending to the same message list after the call.
    calls.push({ ...o, messages: [...o.messages] });
    return result("Data Center revenue was $193.7 billion in fiscal 2026 [S1.1].", o.model);
  }),
  chatJSON: vi.fn(async (o: CallOpts) => {
    calls.push(o);
    return {
      data: { results: [{ i: 0, verdict: "supported" }], replacements: [] },
      calls: [result("{}", o.model)],
    };
  }),
}));

import { sourceFiguresOf } from "@simplesurface/shared/figures";
import { runAgentTurn } from "../run.js";
import { MOE } from "../agent.js";

describe("runAgentTurn — sources from earlier in the conversation", () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it("hands earlier pages to the model as citable ids and checks claims against them", async () => {
    const turn = await runAgentTurn({
      agent: MOE,
      question: "What was data center revenue in fiscal 2026?",
      depth: "quick",
      today: "2026-09-17",
      history: [
        { role: "user", text: "Nvidia revenue?" },
        { role: "assistant", text: "Revenue was $215.9B." },
      ],
      earlierSources: [
        {
          url: "https://www.sec.gov/r25.htm",
          title: "Segment information",
          published: "2026-02-25",
          passages: ["Data Center revenue was $193.7 billion in fiscal 2026."],
        },
      ],
    });

    const first = calls[0]!;
    // History comes before the question; the question carries the earlier pages with their ids.
    expect(first.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    const question = first.messages.at(-1)!.content ?? "";
    expect(question).toContain("[S1] Segment information — sec.gov");
    expect(question).toContain("[S1.1] Data Center revenue was $193.7 billion in fiscal 2026.");

    expect(turn.evidence.sources[0]).toMatchObject({
      id: "S1",
      url: "https://www.sec.gov/r25.htm",
    });
    expect(turn.claims[0]).toMatchObject({ cites: ["S1.1"], verdict: "supported" });
    expect(turn.answer).toContain("[S1.1]");
  });

  it("reloads an earlier source's stored figures under this turn's id, and the preamble reads as it did (wave 1 batch 1, C4)", async () => {
    const stored = sourceFiguresOf(
      [
        "# Segment information",
        "Data Center revenue was $193.7 billion in fiscal 2026, up 114%.",
        "Gaming revenue was $12.5 billion.",
      ].join("\n\n"),
      { sourceId: "s7", how: "read", state: "full" }
    );
    const base = {
      url: "https://www.sec.gov/r25.htm",
      title: "Segment information",
      published: "2026-02-25",
      passages: ["Data Center revenue was $193.7 billion in fiscal 2026."],
    };
    const ask = (earlier: object) =>
      runAgentTurn({
        agent: MOE,
        question: "What was data center revenue in fiscal 2026?",
        depth: "quick",
        today: "2026-09-17",
        earlierSources: [earlier as typeof base],
      });
    calls.length = 0;
    await ask(base);
    const without = calls[0]!.messages.at(-1)!.content;
    calls.length = 0;
    const turn = await ask({ ...base, figures: stored });
    expect(calls[0]!.messages.at(-1)!.content).toBe(without);
    // The stored ledger is this turn's S1: ids, source ids and offsets, no passage-level duplicates.
    const ids = turn.evidence.figures.map((f) => f.id);
    expect(ids).toEqual(stored.figures.map((f) => `S1${f.id.slice(2)}`));
    expect(turn.evidence.figures.every((f) => f.sourceId === "S1")).toBe(true);
    expect(turn.evidence.figures.map((f) => f.value)).toEqual([193.7e9, 114, 12.5e9]);
    expect(turn.evidence.index.find(12.5e9, 1e6)).toHaveLength(1);
    expect(turn.evidence.ledger("S1")).toMatchObject({ state: "full", chars: stored.chars });
  });

  it("stops before calling the model when the run was cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      runAgentTurn({ agent: MOE, question: "Anything", depth: "quick", signal: controller.signal })
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toHaveLength(0);
  });
});
