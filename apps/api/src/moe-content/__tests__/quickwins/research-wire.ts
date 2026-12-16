/**
 * A fake wire for the research probes: `fetch` answers Exa and the model hosts from a script, and every request body is
 * kept, so the probes see what the sites send (a search's result count, a round's max_tokens, the image reader's
 * prompt) with no paid call. Only the Exa and Together keys are set while it runs, so a model call goes to Together.
 */
export type WireRequest = { url: string; body: Record<string, unknown> };
export type WireReply = { status?: number; json: unknown };

const KEYS = [
  "EXA_API_KEY",
  "TOGETHER_API_KEY",
  "FIREWORKS_API_KEY",
  "OPENROUTER_API_KEY",
  "OPENAI_API_KEY",
  "GROQ_API_KEY",
  "ANTHROPIC_API_KEY",
];

export async function onWire<T>(
  answer: (req: WireRequest) => WireReply,
  fn: () => Promise<T>
): Promise<{ out: T | { error: string }; requests: WireRequest[] }> {
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  const savedFetch = globalThis.fetch;
  const savedWire = globalThis.__SIMPLESURFACE_EXA_TEST_WIRE__;
  const requests: WireRequest[] = [];
  for (const k of KEYS) delete process.env[k];
  process.env.EXA_API_KEY = "test-exa";
  process.env.TOGETHER_API_KEY = "test-together";
  globalThis.__SIMPLESURFACE_EXA_TEST_WIRE__ = undefined;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    const req = { url, body };
    requests.push(req);
    const r = answer(req);
    return new Response(JSON.stringify(r.json), {
      status: r.status ?? 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  try {
    let out: T | { error: string };
    try {
      out = await fn();
    } catch (err) {
      out = { error: (err as Error).message };
    }
    return { out, requests };
  } finally {
    globalThis.fetch = savedFetch;
    globalThis.__SIMPLESURFACE_EXA_TEST_WIRE__ = savedWire;
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

/** A chat-completions reply. */
export const reply = (
  content: string | null,
  calls: { name: string; args: Record<string, unknown> }[] = []
): WireReply => ({
  json: {
    choices: [
      {
        message: {
          role: "assistant",
          content,
          ...(calls.length
            ? {
                tool_calls: calls.map((c, i) => ({
                  id: `call_${i + 1}`,
                  type: "function",
                  function: { name: c.name, arguments: JSON.stringify(c.args) },
                })),
              }
            : {}),
        },
        finish_reason: calls.length ? "tool_calls" : "stop",
      },
    ],
    usage: { prompt_tokens: 0, completion_tokens: 0 },
  },
});
