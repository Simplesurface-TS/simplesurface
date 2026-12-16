/**
 * On Groq, a voice moment asks Groq first and the default host (DeepSeek V4 Flash) too: at once when Groq fails, or
 * when Groq has not answered by fallbackAfterMs (40% of the moment's limit). Groq is not cut: both run to the limit,
 * the first reply is the line and the other call is cancelled.
 *
 * Before 24 Nov Groq was cut at 60% of the limit and the fallback had only the 40% left (600 ms of a round line's
 * 1.5 s), too little for V4 Flash, so each Groq timeout lost the line (45% of lines dropped, study of 23 Nov). Fake
 * hosts with fake timers; no paid call.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CallOpts, CallResult } from "../llm.js";
import { FALLBACK_AFTER_SHARE, VOICE_TIMEOUT_MS, fallbackAfterMs, voiceRound } from "../voice.js";

const reply = (content: string, model: CallOpts["model"]): CallResult => ({
  message: { role: "assistant", content },
  finish: "stop",
  host: model === "deepseek-v4-flash" ? "openrouter" : "groq",
  model,
  ms: 1,
  inTok: 100,
  cachedTok: 0,
  outTok: 10,
  thinkTok: 0,
  usd: 0.00001,
});

type Behaviour = { after: number; fails?: boolean; content?: string };

/** A fake pair of hosts: each answers (or fails) after its own time, unless it is cancelled first. */
function hosts(groq: Behaviour, fallback: Behaviour) {
  const asked: { model: string; at: number; aborted: boolean }[] = [];
  const started = Date.now();
  const call = (o: CallOpts) =>
    new Promise<CallResult>((resolve, reject) => {
      const entry = { model: o.model, at: Date.now() - started, aborted: false };
      asked.push(entry);
      const b = o.model === "voice-groq" ? groq : fallback;
      const timer = setTimeout(() => {
        if (b.fails) reject(new Error(`${o.model} 400: json_validate_failed`));
        else resolve(reply(b.content ?? `Line from ${o.model}`, o.model));
      }, b.after);
      o.signal?.addEventListener("abort", () => {
        entry.aborted = true;
        clearTimeout(timer);
        reject(new Error("aborted"));
      });
    });
  return { asked, call };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const onGroq = () => {
  vi.stubEnv("VOICE_PROVIDER", "groq");
  vi.stubEnv("GROQ_API_KEY", "test-key");
  vi.stubEnv("MOE_VOICE", "");
};

const LIMIT = VOICE_TIMEOUT_MS.round; // 1.5 s
const AFTER = fallbackAfterMs(LIMIT);

async function round(call: (o: CallOpts) => Promise<CallResult>) {
  const pending = voiceRound({
    question: "What do the RFI responses say about MOQs?",
    calls: [{ name: "read", args: { source: "F1" } }],
    titles: ["Supplier RFI responses"],
    recent: [],
    call,
  });
  await vi.advanceTimersByTimeAsync(LIMIT + 1);
  return pending;
}

describe("Groq first, the default host asked early and in parallel", () => {
  it("the fallback is asked at 40% of the limit", () => {
    expect(FALLBACK_AFTER_SHARE).toBe(0.4);
    expect(AFTER).toBe(600);
    expect(fallbackAfterMs(3_000)).toBe(1_200);
  });

  it("Groq silent (the timeout seen about once per run): the fallback's line lands within the limit", async () => {
    onGroq();
    vi.useFakeTimers();
    const h = hosts(
      { after: LIMIT * 10 },
      { after: 800, content: "Reading the RFI file for minimum order quantities" }
    );
    const out = await round(h.call);
    expect(h.asked.map((a) => a.model)).toEqual(["voice-groq", "deepseek-v4-flash"]);
    expect(h.asked[1]!.at).toBe(AFTER);
    // 600 ms + 800 ms: under the old 60/40 cut the fallback had only 600 ms and this line was dropped.
    expect(out.line).toBe("Reading the RFI file for minimum order quantities");
    expect(h.asked[0]!.aborted).toBe(true);
  });

  it("a fast Groq failure: the fallback is asked at once, not at the 40% mark", async () => {
    onGroq();
    vi.useFakeTimers();
    const h = hosts(
      { after: 200, fails: true },
      { after: 900, content: "Reading the RFI file for minimum order quantities" }
    );
    const out = await round(h.call);
    expect(h.asked[1]!.at).toBe(200);
    expect(out.line).toBe("Reading the RFI file for minimum order quantities");
  });

  it("Groq answers after the fallback was asked but before it answered: Groq's line, the fallback cancelled", async () => {
    onGroq();
    vi.useFakeTimers();
    const h = hosts(
      { after: 900, content: "Reading the RFI file for minimum order quantities" },
      { after: 800, content: "Checking the supplier RFI responses" }
    );
    const out = await round(h.call);
    expect(h.asked).toHaveLength(2);
    expect(out.line).toBe("Reading the RFI file for minimum order quantities");
    expect(out.call?.model).toBe("voice-groq");
    expect(h.asked[1]!.aborted).toBe(true);
  });

  it("Groq answers in time: the fallback is never asked", async () => {
    onGroq();
    vi.useFakeTimers();
    const h = hosts(
      { after: 300, content: "Reading the RFI file for minimum order quantities" },
      { after: 100 }
    );
    const out = await round(h.call);
    expect(h.asked.map((a) => a.model)).toEqual(["voice-groq"]);
    expect(out.line).toBe("Reading the RFI file for minimum order quantities");
  });

  it("both too slow: no line, and both calls are cancelled at the limit", async () => {
    onGroq();
    vi.useFakeTimers();
    const h = hosts({ after: LIMIT * 2 }, { after: LIMIT * 2 });
    const out = await round(h.call);
    expect(out.line).toBeNull();
    expect(h.asked.every((a) => a.aborted)).toBe(true);
  });

  it("both fail: no line, without waiting for the limit", async () => {
    onGroq();
    vi.useFakeTimers();
    const h = hosts({ after: 100, fails: true }, { after: 100, fails: true });
    const pending = voiceRound({
      question: "q",
      calls: [{ name: "read", args: { source: "F1" } }],
      titles: [],
      recent: [],
      call: h.call,
    });
    await vi.advanceTimersByTimeAsync(250);
    expect((await pending).line).toBeNull();
  });
});
