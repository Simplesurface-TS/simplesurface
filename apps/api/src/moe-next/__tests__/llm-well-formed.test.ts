/**
 * Every request reaches a host as well-formed JSON (live, 3 Nov, file job 4c9e6bae): text cut in the middle of an emoji
 * leaves a lone UTF-16 surrogate, JSON.stringify keeps it as an escape, and Together refused the whole request with
 * 400 json_syntax_error ("unpaired UTF-16 surrogate escape"). callHost sends every body through wellFormedJson.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetHostTimeouts, chat, wellFormedJson } from "../llm.js";

const ok = () =>
  new Response(
    JSON.stringify({
      choices: [{ finish_reason: "stop", message: { content: "fine" } }],
      usage: { prompt_tokens: 10, completion_tokens: 1 },
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );

/** A lone high or low surrogate, as JSON.stringify writes it, in a request body. */
const LONE_ESCAPE =
  /\\ud[89ab][0-9a-f]{2}(?!\\ud[c-f])|(?<!\\ud[89ab][0-9a-f]{2})\\ud[c-f][0-9a-f]{2}/i;

describe("requests to a model host are well-formed", () => {
  beforeEach(() => __resetHostTimeouts());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("drops a lone surrogate and keeps a whole emoji", () => {
    const half = "Fees to confirm 📋".slice(0, -1); // the cut leaves the high half of the emoji
    expect(JSON.stringify(half)).toMatch(LONE_ESCAPE);
    const body = wellFormedJson({ messages: [{ role: "user", content: `${half} and 🎒 too` }] });
    expect(body).not.toMatch(LONE_ESCAPE);
    expect(JSON.parse(body)).toEqual({
      messages: [{ role: "user", content: "Fees to confirm  and 🎒 too" }],
    });
    // A lone low half, at the start of a cut, too.
    expect(wellFormedJson("📋".slice(1) + "x")).toBe('"x"');
  });

  it("a message holding a lone high surrogate reaches the host as well-formed JSON", async () => {
    vi.stubEnv("TOGETHER_API_KEY", "tg");
    vi.stubEnv("OPENROUTER_API_KEY", "");
    const bodies: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(String(init.body));
        return ok();
      })
    );
    const res = await chat({
      model: "deepseek-v4-pro",
      messages: [
        { role: "system", content: "You make files." },
        { role: "user", content: `Grade 2 visits: ${"📋".charAt(0)} confirm the fees` },
      ],
    });
    expect(res.message.content).toBe("fine");
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).not.toMatch(LONE_ESCAPE);
    // A strict UTF-8 round trip: what the host decodes is what we meant to send.
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(
      new TextEncoder().encode(bodies[0])
    );
    const sent = JSON.parse(decoded) as { messages: { content: string }[] };
    expect(sent.messages[1]!.content).toBe("Grade 2 visits:  confirm the fees");
  });
});
