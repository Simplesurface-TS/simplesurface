/**
 * Staging, 10 Nov (the OpenRouter backup): a host wrote Moe's tool call as DSML text, and the run saved the markup as
 * the analyst's answer (threads e27c037f, 572caf60); another reply was 56,370 characters of working notes (60eb5e41).
 * Now a reply that is only markup or notes is no answer: Moe is told why and asked again, and a notes lead or the
 * loop's own words never reach the answer. The model is scripted; no paid call.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CallOpts, CallResult, Msg } from "../llm.js";

const asked: Msg[][] = [];
let replies: string[] = [];
const result = (content: string, model: CallOpts["model"]): CallResult => ({
  message: { role: "assistant", content },
  finish: "stop",
  host: "openrouter",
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
    return result(replies.shift() ?? "Fallback answer.", o.model);
  }),
  chatJSON: vi.fn(async (o: CallOpts) => ({
    data: { results: [], replacements: [] },
    calls: [result("{}", o.model)],
  })),
}));

import { runAgentTurn } from "../run.js";
import { MOE } from "../agent.js";
import { modelFor } from "../models.js";

/** A wrapper the loop cannot read as a call (DSML runs as the call it names: run-think-less.test.ts). */
const MARKUP = '<tool_call>{"name":"search"}</tool_call>';

const run = () =>
  runAgentTurn({
    agent: { ...MOE, model: modelFor("casual", "research") },
    tier: "casual",
    question: "Draw a cover image and say what it shows.",
    depth: "quick",
    today: "2026-11-12",
  });

const nudges = (msgs: Msg[]) =>
  msgs.filter((m) => m.role === "user").map((m) => String(m.content ?? ""));

describe("a reply that is not an answer", () => {
  beforeEach(() => {
    asked.length = 0;
    replies = [];
  });

  it("tool-call markup alone is no answer: Moe hears why, and the next reply is the answer", async () => {
    replies = [`\n\n${MARKUP}`, "The cover shows flowing navy lines."];
    const out = await run();
    expect(out.answer).toBe("The cover shows flowing navy lines.");
    expect(out.answer).not.toMatch(/tool_call/);
    expect(nudges(asked[1]!).at(-1)).toMatch(/a tool call written as text does not run/);
  });

  it("working notes alone are no answer; a notes lead and the loop's words never reach the answer", async () => {
    replies = [
      "Let me pull the figures. Let me verify them. Let me check the third source.",
      "I have what I need. The cover shows navy lines; I ran out of tool budget before placing it.",
    ];
    const out = await run();
    expect(out.answer).toBe("The cover shows navy lines; I ran out of time before placing it.");
    expect(nudges(asked[1]!).at(-1)).toMatch(/working notes are not an answer/);
  });
});
