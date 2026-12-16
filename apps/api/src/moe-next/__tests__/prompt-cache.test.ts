// Prompt caching (CTO, 10 Dec: fit-first's per-slide look calls share one system message and one whole-deck prefix).
// A caller marks the end of a prefix it repeats (ContentPart.cacheEnd). Claude, on OpenRouter, is told to cache there
// (`cache_control`); every other host caches a repeated prefix on its own and is sent the call as if unmarked. A call
// that marks nothing is sent exactly as before. The hosts are fakes: no call leaves the test.
import "../../moe-content/all-sites.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetHostTimeouts, chat, chatJSON, type Msg, type ToolSpec } from "../llm.js";
import { MODELS, type ModelKey } from "../models.js";

const KEYS = [
  "FIREWORKS_API_KEY",
  "TOGETHER_API_KEY",
  "OPENAI_API_KEY",
  "GROQ_API_KEY",
  "OPENROUTER_API_KEY",
];
const EPHEMERAL = { type: "ephemeral" };
const PNG = "data:image/png;base64,iVBORw0KGgo=";
const SYSTEM = "You review a drawn deck, slide by slide.";
const DECK =
  "THE BRIEF:\nHeat pumps in the UK.\n\nTHE WHOLE DECK, AS TEXT:\nSlide 2: Installs doubled";
const SHOWN = "IN THIS CALL you are shown slides 3, as pictures in this order.";

/** A per-slide look call: the shared prefix (system, the deck as text), then this call's own line and picture. */
const look = (mark: boolean): Msg[] => [
  { role: "system", content: SYSTEM },
  {
    role: "user",
    content: [
      { type: "text", text: DECK, ...(mark ? { cacheEnd: true as const } : {}) },
      { type: "text", text: SHOWN },
      { type: "text", text: "Slide 3:" },
      { type: "image_url", image_url: { url: PNG } },
    ],
  },
];

type Sent = { url: string; body: Record<string, unknown> };
/** Every request is recorded and answered with one reply (a Responses reply on OpenAI's Responses URL). */
function fakeHosts(usage: Record<string, unknown> = { prompt_tokens: 10, completion_tokens: 2 }) {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      sent.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
      const reply = url.endsWith("/responses")
        ? {
            status: "completed",
            output: [{ type: "message", content: [{ type: "output_text", text: "{}" }] }],
            usage: { input_tokens: 10, output_tokens: 2 },
          }
        : { choices: [{ finish_reason: "stop", message: { content: '{"slides":[]}' } }], usage };
      return new Response(JSON.stringify(reply), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    })
  );
  return sent;
}

/** The one request a call sends. */
async function bodyOf(model: ModelKey, messages: Msg[], tools?: ToolSpec[]): Promise<Sent> {
  const sent = fakeHosts();
  await chat({ model, messages, json: true, effort: "low", maxTokens: 2_667, tools });
  expect(sent).toHaveLength(1);
  return sent[0]!;
}

beforeEach(() => {
  __resetHostTimeouts();
  for (const k of KEYS) vi.stubEnv(k, "key");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("a Claude call that marks the prefix it repeats", () => {
  it("Sonnet 5.5 (the look's default): OpenRouter is told to cache up to the deck's text; nothing else changes", async () => {
    const before = await bodyOf("claude-sonnet-5.5", look(false));
    const after = await bodyOf("claude-sonnet-5.5", look(true));
    expect(after.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(after.body.messages).toEqual([
      { role: "system", content: SYSTEM },
      {
        role: "user",
        content: [
          { type: "text", text: DECK, cache_control: EPHEMERAL },
          { type: "text", text: SHOWN },
          { type: "text", text: "Slide 3:" },
          { type: "image_url", image_url: { url: PNG } },
        ],
      },
    ]);
    // The same request as the unmarked call's, but for that one field.
    expect(before.body.messages).toEqual(look(false));
    expect({ ...after.body, messages: null }).toEqual({ ...before.body, messages: null });
    expect(after.url).toBe(before.url);
  });

  it("Haiku 5.5, routed to the fastest provider: the same mark, and the routing kept", async () => {
    const { body } = await bodyOf("claude-haiku-5.5", look(true));
    const [, user] = body.messages as { content: Record<string, unknown>[] }[];
    expect(user!.content[0]).toEqual({ type: "text", text: DECK, cache_control: EPHEMERAL });
    expect(user!.content.slice(1).some((p) => "cache_control" in p)).toBe(false);
    expect(body.provider).toEqual({
      data_collection: "deny",
      allow_fallbacks: true,
      sort: "throughput",
    });
  });

  it("a marked system part is told too", async () => {
    const { body } = await bodyOf("claude-sonnet-5.5", [
      { role: "system", content: [{ type: "text", text: SYSTEM, cacheEnd: true }] },
      ...look(true).slice(1),
    ]);
    const [system, user] = body.messages as { content: Record<string, unknown>[] }[];
    expect(system!.content).toEqual([{ type: "text", text: SYSTEM, cache_control: EPHEMERAL }]);
    expect(user!.content[0]).toEqual({ type: "text", text: DECK, cache_control: EPHEMERAL });
  });

  it("past four marks only the last four are told (Anthropic's limit), counting a part used twice twice", async () => {
    const part = (text: string) => ({ type: "text" as const, text, cacheEnd: true as const });
    const shared = part("rules");
    const { body } = await bodyOf("claude-sonnet-5.5", [
      { role: "system", content: [shared] },
      { role: "user", content: [part("a"), part("b"), part("c"), shared] },
    ]);
    const [system, user] = body.messages as { content: Record<string, unknown>[] }[];
    expect(system!.content).toEqual([{ type: "text", text: "rules" }]);
    expect(user!.content).toEqual(
      ["a", "b", "c", "rules"].map((text) => ({ type: "text", text, cache_control: EPHEMERAL }))
    );
  });

  it("a mark that is not true is never sent, to Claude or any other host", async () => {
    const off = [
      { role: "user", content: [{ type: "text", text: DECK, cacheEnd: false }] },
    ] as unknown as Msg[];
    for (const model of ["claude-sonnet-5.5", "kimi-k3.1-pro"] as const) {
      const { body } = await bodyOf(model, off);
      expect(body.messages, model).toEqual([
        { role: "user", content: [{ type: "text", text: DECK }] },
      ]);
    }
  });

  it("the caller's messages are not changed, so the next call is marked the same", async () => {
    const messages = look(true);
    await bodyOf("claude-sonnet-5.5", messages);
    expect(messages).toEqual(look(true));
  });

  it("a cache hit is read off OpenRouter's usage, and the call metered at what OpenRouter charged", async () => {
    const sent = fakeHosts({
      prompt_tokens: 12_000,
      completion_tokens: 900,
      prompt_tokens_details: { cached_tokens: 10_000, cache_write_tokens: 0 },
      cost: 0.0154,
    });
    const r = await chatJSON({
      model: "claude-sonnet-5.5",
      messages: look(true),
      maxTokens: 2_667,
    });
    expect(sent).toHaveLength(1);
    expect(r.calls[0]!.cachedTok).toBe(10_000);
    expect(r.calls[0]!.usd).toBeCloseTo(0.0154, 9);
  });
});

describe("every other model is sent a marked call exactly as an unmarked one", () => {
  const TOOLS: ToolSpec[] = [
    {
      type: "function",
      function: { name: "search", description: "the web", parameters: { type: "object" } },
    },
  ];
  const others = (Object.keys(MODELS) as ModelKey[]).filter(
    (k) => !Object.values(MODELS[k].hosts).some((h) => h.id.startsWith("anthropic/"))
  );

  it("on each one's primary host, with and without tools (OpenAI's two wires)", async () => {
    expect(others.length).toBe(Object.keys(MODELS).length - 2);
    for (const model of others)
      for (const tools of [undefined, TOOLS]) {
        const before = await bodyOf(model, look(false), tools);
        const after = await bodyOf(model, look(true), tools);
        expect(after, `${model}${tools ? " with tools" : ""}`).toEqual(before);
        expect(JSON.stringify(after.body), model).not.toMatch(/cache_control|cacheEnd/);
      }
  });

  it("and on OpenRouter, their host of last resort", async () => {
    for (const k of KEYS) vi.stubEnv(k, k === "OPENROUTER_API_KEY" ? "key" : "");
    for (const model of others.filter((k) => "openrouter" in MODELS[k].hosts)) {
      const before = await bodyOf(model, look(false));
      const after = await bodyOf(model, look(true));
      expect(after.url, model).toBe("https://openrouter.ai/api/v1/chat/completions");
      expect(after, model).toEqual(before);
    }
  });
});

describe("a call that marks nothing", () => {
  it("is sent to Claude as before: the messages as given, no cache_control anywhere", async () => {
    const { body } = await bodyOf("claude-sonnet-5.5", look(false));
    expect(body).toEqual({
      model: "anthropic/claude-sonnet-5.5",
      messages: look(false),
      temperature: 1,
      max_tokens: 2_667,
      response_format: { type: "json_object" },
      reasoning: { effort: "low" },
      provider: { data_collection: "deny", allow_fallbacks: true },
      stream: true,
      stream_options: { include_usage: true },
    });
  });
});
