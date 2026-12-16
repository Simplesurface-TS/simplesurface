/**
 * Thinking never leaves the chat (LEAD-CONTRACT.md §8.5): a reply's `<think>` text, closed or not, goes to the
 * reasoning (replayed to the host only), never into the content. The host is a stubbed fetch; no paid call.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { chat, splitThinking } from "../llm.js";

describe("splitThinking", () => {
  it("takes out every closed pair", () => {
    expect(splitThinking("<think>a</think>Answer <think>b</think>here.")).toEqual({
      content: "Answer here.",
      thinking: "ab",
    });
  });

  it("takes out an unclosed <think> and everything after it", () => {
    expect(splitThinking("The share was 18%.\n<think>Wait, check 2023 too")).toEqual({
      content: "The share was 18%.",
      thinking: "Wait, check 2023 too",
    });
  });

  it("takes out a lone </think> and everything before it", () => {
    expect(splitThinking("Let me think about the share.</think>The share was 18%.")).toEqual({
      content: "The share was 18%.",
      thinking: "Let me think about the share.",
    });
  });

  it("leaves content without thinking alone", () => {
    expect(splitThinking("Plain answer.")).toEqual({ content: "Plain answer.", thinking: "" });
    expect(splitThinking(null)).toEqual({ content: null, thinking: "" });
  });
});

describe("chat — the reply's content", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("never carries an unclosed thought; the thought goes to the reasoning", async () => {
    vi.stubEnv("TOGETHER_API_KEY", "tg");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              choices: [
                {
                  finish_reason: "length",
                  message: { content: "BEVs were 18% [S1.1].<think>Now the 2023 figure" },
                },
              ],
              usage: { prompt_tokens: 10, completion_tokens: 10 },
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
      )
    );
    const res = await chat({
      model: "deepseek-v4-pro",
      messages: [{ role: "user", content: "q" }],
    });
    expect(res.message.content).toBe("BEVs were 18% [S1.1].");
    expect(res.message.reasoning_content).toBe("Now the 2023 figure");
  });
});
