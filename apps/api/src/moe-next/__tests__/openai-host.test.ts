import { afterEach, describe, expect, it, vi } from "vitest";
import { callHosts, chat, chatJSON, toResponsesInput, type Msg, type ToolSpec } from "../llm.js";
import { MODELS, costUsd } from "../models.js";

type Sent = { url: string; headers: Record<string, string>; body: Record<string, unknown> };

/** Stubs fetch with one scripted reply per call; every request is recorded. */
function stubFetch(...replies: unknown[]): Sent[] {
  const sent: Sent[] = [];
  let i = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      sent.push({
        url,
        headers: init.headers as Record<string, string>,
        body: JSON.parse(String(init.body)) as Record<string, unknown>,
      });
      return new Response(JSON.stringify(replies[Math.min(i++, replies.length - 1)]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    })
  );
  return sent;
}

const chatReply = (content: string, usage: Record<string, unknown> = {}) => ({
  choices: [{ finish_reason: "stop", message: { content } }],
  usage: { prompt_tokens: 25, completion_tokens: 15, ...usage },
});

const TOOLS: ToolSpec[] = [
  {
    type: "function",
    function: {
      name: "calc",
      description: "Multiply two numbers",
      parameters: { type: "object", properties: { a: { type: "number" } } },
    },
  },
];

describe("moe-next chat: the openai host (gpt-6 models, called on api.openai.com)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("lists gpt-6.1-sol, gpt-6-sol and gpt-6-luna on the openai host only, at the pricing page's rates", () => {
    expect(MODELS["gpt-6.1-sol"].hosts).toEqual({
      openai: { id: "gpt-6.1-sol", price: { in: 2, cached: 0.1, out: 10 } },
    });
    expect(MODELS["gpt-6-sol"].hosts).toEqual({
      openai: { id: "gpt-6-sol", price: { in: 2, cached: 0.2, out: 10 } },
    });
    expect(MODELS["gpt-6-luna"].hosts).toEqual({
      openai: { id: "gpt-6-luna", price: { in: 0.1, cached: 0.01, out: 0.5 } },
    });
    for (const m of ["gpt-6.1-sol", "gpt-6-sol", "gpt-6-luna"] as const) {
      expect(MODELS[m].lab).toBe("openai");
      expect(callHosts(m)).toEqual(["openai"]);
    }
    expect("claude-sonnet-5" in MODELS).toBe(false);
    expect("claude-opus-5-5" in MODELS).toBe(false);
  });

  it("a call without tools is chat completions: max_completion_tokens, no temperature, the key as a bearer token", async () => {
    vi.stubEnv("OPENAI_API_KEY", "oa");
    const sent = stubFetch(
      chatReply("hi", {
        prompt_tokens_details: { cached_tokens: 10 },
        completion_tokens_details: { reasoning_tokens: 4 },
      })
    );
    const res = await chat({
      model: "gpt-6.1-sol",
      messages: [{ role: "user", content: "hi" }],
      maxTokens: 200,
      affinity: "run-1",
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(sent[0]!.headers.Authorization).toBe("Bearer oa");
    expect(sent[0]!.body).toEqual({
      model: "gpt-6.1-sol",
      messages: [{ role: "user", content: "hi" }],
      max_completion_tokens: 200,
      user: "run-1",
    });
    expect(res.host).toBe("openai");
    expect(res.inTok).toBe(25);
    expect(res.cachedTok).toBe(10);
    expect(res.outTok).toBe(15);
    expect(res.thinkTok).toBe(4);
    expect(res.usd).toBeCloseTo(costUsd({ in: 2, cached: 0.1, out: 10 }, 25, 10, 15), 12);
  });

  it("sends the step's effort as reasoning_effort, and JSON mode as response_format; no effort, nothing sent", async () => {
    vi.stubEnv("OPENAI_API_KEY", "oa");
    const sent = stubFetch(chatReply('{"ok":true}'));
    const out = await chatJSON<{ ok: boolean }>({
      model: "gpt-6-luna",
      effort: "low",
      messages: [{ role: "user", content: "json please" }],
    });
    expect(out.data.ok).toBe(true);
    expect(sent[0]!.body).toMatchObject({
      reasoning_effort: "low",
      response_format: { type: "json_object" },
    });
    expect(sent[0]!.body).not.toHaveProperty("temperature");
    await chat({ model: "gpt-6-luna", messages: [{ role: "user", content: "hi" }] });
    expect(sent[1]!.body).not.toHaveProperty("reasoning_effort");
    expect(sent[1]!.body).not.toHaveProperty("max_tokens");
    expect(sent[1]!.body.max_completion_tokens).toBe(8000);
  });

  it("keeps an earlier tool turn's reasoning items out of a chat-completions body", async () => {
    vi.stubEnv("OPENAI_API_KEY", "oa");
    const sent = stubFetch(chatReply("done"));
    await chat({
      model: "gpt-6.1-sol",
      messages: [
        { role: "user", content: "q" },
        { role: "assistant", content: "a", reasoning_content: "openai-reasoning-items:[]" },
      ],
    });
    expect(sent[0]!.body.messages).toEqual([
      { role: "user", content: "q" },
      { role: "assistant", content: "a" },
    ]);
  });

  it("reports a reply cut off by the output allowance as finish 'length'", async () => {
    vi.stubEnv("OPENAI_API_KEY", "oa");
    stubFetch({
      choices: [{ finish_reason: "length", message: { content: null } }],
      usage: {
        prompt_tokens: 10,
        completion_tokens: 200,
        completion_tokens_details: { reasoning_tokens: 200 },
      },
    });
    const res = await chat({ model: "gpt-6.1-sol", messages: [{ role: "user", content: "x" }] });
    expect(res.finish).toBe("length");
    expect(res.thinkTok).toBe(200);
  });

  it("with no key, says which one is missing", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    stubFetch(chatReply("never"));
    await expect(
      chat({ model: "gpt-6.1-sol", messages: [{ role: "user", content: "x" }] })
    ).rejects.toThrow(/OPENAI_API_KEY/);
  });

  describe("calls with tools go to the Responses API (chat completions refuses them on gpt-6)", () => {
    const callReply = {
      status: "completed",
      output: [
        { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "enc" },
        {
          type: "function_call",
          id: "fc_1",
          call_id: "call_1",
          name: "calc",
          arguments: '{"a":17}',
        },
      ],
      usage: {
        input_tokens: 56,
        output_tokens: 21,
        input_tokens_details: { cached_tokens: 16 },
        output_tokens_details: { reasoning_tokens: 6 },
      },
    };

    it("sends the Responses request shape: stateless, flat non-strict tools, effort as reasoning.effort", async () => {
      vi.stubEnv("OPENAI_API_KEY", "oa");
      const sent = stubFetch(callReply);
      const res = await chat({
        model: "gpt-6.1-sol",
        messages: [
          { role: "system", content: "be brief" },
          { role: "user", content: "17 x 23? Use calc." },
        ],
        tools: TOOLS,
        toolChoice: "auto",
        effort: "medium",
        maxTokens: 400,
        affinity: "run-9",
      });
      expect(sent[0]!.url).toBe("https://api.openai.com/v1/responses");
      expect(sent[0]!.body).toEqual({
        model: "gpt-6.1-sol",
        input: [
          { role: "system", content: "be brief" },
          { role: "user", content: "17 x 23? Use calc." },
        ],
        max_output_tokens: 400,
        store: false,
        include: ["reasoning.encrypted_content"],
        tools: [
          {
            type: "function",
            name: "calc",
            description: "Multiply two numbers",
            parameters: { type: "object", properties: { a: { type: "number" } } },
            strict: false,
          },
        ],
        tool_choice: "auto",
        reasoning: { effort: "medium" },
        prompt_cache_key: "run-9",
      });
      expect(res.finish).toBe("tool_calls");
      expect(res.message.tool_calls).toEqual([
        { id: "call_1", type: "function", function: { name: "calc", arguments: '{"a":17}' } },
      ]);
      expect(res.inTok).toBe(56);
      expect(res.cachedTok).toBe(16);
      expect(res.outTok).toBe(21);
      expect(res.thinkTok).toBe(6);
      expect(res.usd).toBeCloseTo(costUsd({ in: 2, cached: 0.1, out: 10 }, 56, 16, 21), 12);
    });

    it("sends no reasoning when the step sets no effort", async () => {
      vi.stubEnv("OPENAI_API_KEY", "oa");
      const sent = stubFetch(callReply);
      await chat({
        model: "gpt-6.1-sol",
        messages: [{ role: "user", content: "x" }],
        tools: TOOLS,
      });
      expect(sent[0]!.body).not.toHaveProperty("reasoning");
      expect(sent[0]!.body).not.toHaveProperty("temperature");
      expect(sent[0]!.body.tool_choice).toBe("auto");
    });

    it("hands the reasoning items back with the tool result on the next turn, and reads the final answer", async () => {
      vi.stubEnv("OPENAI_API_KEY", "oa");
      const final = {
        status: "completed",
        output: [
          {
            type: "message",
            content: [{ type: "output_text", text: "17 x 23 = 391." }],
          },
        ],
        usage: { input_tokens: 88, output_tokens: 12 },
      };
      const sent = stubFetch(callReply, final);
      const first = await chat({
        model: "gpt-6.1-sol",
        messages: [{ role: "user", content: "17 x 23?" }],
        tools: TOOLS,
      });
      const next = await chat({
        model: "gpt-6.1-sol",
        messages: [
          { role: "user", content: "17 x 23?" },
          first.message,
          { role: "tool", tool_call_id: "call_1", content: "391" },
        ],
        tools: TOOLS,
      });
      expect(sent[1]!.body.input).toEqual([
        { role: "user", content: "17 x 23?" },
        { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "enc" },
        { type: "function_call", call_id: "call_1", name: "calc", arguments: '{"a":17}' },
        { type: "function_call_output", call_id: "call_1", output: "391" },
      ]);
      expect(next.finish).toBe("stop");
      expect(next.message.content).toBe("17 x 23 = 391.");
    });

    it("maps JSON mode to text.format, pictures to input_image, and an unfinished reply to 'length'", async () => {
      vi.stubEnv("OPENAI_API_KEY", "oa");
      const sent = stubFetch({
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
        output: [],
        usage: { input_tokens: 5, output_tokens: 400 },
      });
      const res = await chat({
        model: "gpt-6.1-sol",
        json: true,
        tools: TOOLS,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "look" },
              { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
            ],
          },
        ],
      });
      expect(sent[0]!.body.text).toEqual({ format: { type: "json_object" } });
      expect((sent[0]!.body.input as unknown[])[0]).toEqual({
        role: "user",
        content: [
          { type: "input_text", text: "look" },
          { type: "input_image", image_url: "data:image/png;base64,AAAA" },
        ],
      });
      expect(res.finish).toBe("length");
      expect(res.message.content).toBeNull();
    });

    it("a failed response is a host error that is not retried elsewhere", async () => {
      vi.stubEnv("OPENAI_API_KEY", "oa");
      stubFetch({ status: "failed", error: { message: "boom" }, output: [] });
      await expect(
        chat({
          model: "gpt-6.1-sol",
          messages: [{ role: "user", content: "x" }],
          tools: TOOLS,
        })
      ).rejects.toThrow(/boom/);
    });
  });

  it("toResponsesInput leaves a tool-less assistant turn as plain text and skips a malformed reasoning blob", () => {
    const msgs: Msg[] = [
      {
        role: "assistant",
        content: "hello",
        reasoning_content: "openai-reasoning-items:{not json",
      },
    ];
    expect(toResponsesInput(msgs)).toEqual([{ role: "assistant", content: "hello" }]);
  });
});
