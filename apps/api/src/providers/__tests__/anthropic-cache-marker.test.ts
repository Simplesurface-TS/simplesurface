/**
 * Sprint 8 — Anthropic provider cache_control breakpoints.
 *
 * The multi-turn optimisation adds an ephemeral cache breakpoint
 * on the LAST assistant message in the prior history so turns 2+
 * pay near-zero input cost for the replayed conversation. The
 * existing system + last-tool breakpoints remain. This test
 * captures the raw SDK request shape to prove all three markers
 * land in the right places.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { AnthropicProvider, type AnthropicLikeClient } from "../anthropic.js";
import type { GenerateParams, ProviderContext } from "../types.js";

function makeClient(capturedRef: {
  params: Anthropic.MessageCreateParamsNonStreaming | null;
}): AnthropicLikeClient {
  return {
    messages: {
      create: async (params) => {
        capturedRef.params = params;
        return {
          id: "msg_test",
          type: "message",
          role: "assistant",
          model: params.model as string,
          content: [{ type: "text" as const, text: "ack" }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: {
            input_tokens: 1,
            output_tokens: 1,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
          },
        } as unknown as Anthropic.Message;
      },
      // This suite only exercises generate() (the non-streaming cache
      // breakpoint placement); stream() is part of the client contract
      // but never invoked here.
      stream: () => {
        throw new Error("stream() not used in the cache-marker suite");
      },
    },
  };
}

const baseCtx: ProviderContext = {
  orgId: "org-x",
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  resolveApiKey: async () => "test-key",
};

describe("AnthropicProvider cache breakpoints", () => {
  it("turn 1 (no assistant history): no cache_control on any message content block", async () => {
    const captured: { params: Anthropic.MessageCreateParamsNonStreaming | null } = { params: null };
    const provider = new AnthropicProvider({ clientFactory: () => makeClient(captured) });
    const params: GenerateParams = {
      model: "m",
      system: "S",
      messages: [{ role: "user", content: [{ type: "text", text: "q1" }] }],
      tools: [{ name: "t", description: "d", input_schema: {} }],
      maxTokens: 16,
      cacheSystemAndTools: true,
      cacheLastAssistantMessage: true,
    };
    await provider.generate(params, baseCtx);
    const sent = captured.params!;

    // System + last tool: cache_control present (Sprint 4 behavior).
    const sys = sent.system as Array<Anthropic.TextBlockParam>;
    expect(sys[0].cache_control).toEqual({ type: "ephemeral" });
    const tools = sent.tools as Anthropic.Tool[];
    expect(tools[0].cache_control).toEqual({ type: "ephemeral" });

    // No assistant messages → no per-message cache_control.
    const msgs = sent.messages as Anthropic.MessageParam[];
    expect(msgs).toHaveLength(1);
    expect(msgs[0].role).toBe("user");
    const blocks = msgs[0].content as Array<{ cache_control?: unknown }>;
    expect(blocks[0].cache_control).toBeUndefined();
  });

  it("turn 2 (user → assistant → user): cache_control lands on the LAST block of the assistant message", async () => {
    const captured: { params: Anthropic.MessageCreateParamsNonStreaming | null } = { params: null };
    const provider = new AnthropicProvider({ clientFactory: () => makeClient(captured) });
    const params: GenerateParams = {
      model: "m",
      system: "S",
      messages: [
        { role: "user", content: [{ type: "text", text: "q1" }] },
        {
          role: "assistant",
          content: [
            { type: "text", text: "intro " },
            { type: "text", text: "body of answer" },
          ],
        },
        { role: "user", content: [{ type: "text", text: "follow up" }] },
      ],
      tools: [{ name: "t", description: "d", input_schema: {} }],
      maxTokens: 16,
      cacheSystemAndTools: true,
      cacheLastAssistantMessage: true,
    };
    await provider.generate(params, baseCtx);
    const sent = captured.params!;
    const msgs = sent.messages as Anthropic.MessageParam[];
    expect(msgs).toHaveLength(3);

    const assistantBlocks = msgs[1].content as Array<{ cache_control?: unknown }>;
    // Only the LAST block of the assistant message is marked.
    expect(assistantBlocks[0].cache_control).toBeUndefined();
    expect(assistantBlocks[1].cache_control).toEqual({ type: "ephemeral" });
    // The trailing user message (the new turn's prompt) is NOT cached.
    const finalUser = msgs[2].content as Array<{ cache_control?: unknown }>;
    expect(finalUser[0].cache_control).toBeUndefined();
  });

  it("cacheLastAssistantMessage=false leaves all per-message cache markers off", async () => {
    const captured: { params: Anthropic.MessageCreateParamsNonStreaming | null } = { params: null };
    const provider = new AnthropicProvider({ clientFactory: () => makeClient(captured) });
    const params: GenerateParams = {
      model: "m",
      system: "S",
      messages: [
        { role: "user", content: [{ type: "text", text: "q1" }] },
        { role: "assistant", content: [{ type: "text", text: "a1" }] },
        { role: "user", content: [{ type: "text", text: "q2" }] },
      ],
      tools: [],
      maxTokens: 16,
      cacheSystemAndTools: true,
      cacheLastAssistantMessage: false,
    };
    await provider.generate(params, baseCtx);
    const msgs = captured.params!.messages as Anthropic.MessageParam[];
    for (const m of msgs) {
      for (const b of m.content as Array<{ cache_control?: unknown }>) {
        expect(b.cache_control).toBeUndefined();
      }
    }
  });
});
