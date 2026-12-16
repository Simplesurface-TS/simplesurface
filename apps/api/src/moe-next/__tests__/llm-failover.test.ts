import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetHostTimeouts,
  callHosts,
  chat,
  firstByteMs,
  FIRST_BYTE_MS,
  NETWORK_RETRY_MS,
  servesNotModel,
} from "../llm.js";
import { MODELS } from "../models.js";
import { setOpsLogSink } from "../../lib/ops-log.js";
import { recordCalls } from "../call-capture.js";
import { memoryTraceStore, startTurnRecord } from "../trace.js";

const ok = (content: string) =>
  new Response(
    JSON.stringify({
      choices: [{ finish_reason: "stop", message: { content } }],
      usage: { prompt_tokens: 100, completion_tokens: 10 },
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );

/**
 * Follows a call without awaiting it, so a test can ask "has it ended, and how?" at a point in fake time. "Ends at
 * once" is then counted in the code's own timers, never in the runner's wall clock.
 */
function track(call: Promise<{ host: string }>) {
  const t = { outcome: "pending" };
  call.then(
    (r) => (t.outcome = `answered by ${r.host}`),
    (e: Error) => (t.outcome = e.message)
  );
  return t;
}

describe("moe-next chat — host failover", () => {
  // A host that failed is asked last for a minute (B-4): each case starts with none timed out.
  beforeEach(() => __resetHostTimeouts());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("calls DeepSeek V4 on Together, then OpenRouter: Fireworks withdrew both (404, 2026-09-26), its entry kept for the registry", () => {
    for (const m of ["deepseek-v4-pro", "deepseek-v4-flash"] as const) {
      expect(Object.keys(MODELS[m].hosts)).toEqual(["together", "fireworks", "openrouter"]);
      expect(callHosts(m)).toEqual(["together", "openrouter"]);
    }
    expect(callHosts("glm-5.3-flash")).toEqual(["fireworks", "together", "openrouter"]);
  });

  it("keeps OpenRouter last on every model it serves", () => {
    for (const [key, info] of Object.entries(MODELS)) {
      const hosts = Object.keys(info.hosts);
      if (hosts.includes("openrouter")) expect(hosts[hosts.length - 1], key).toBe("openrouter");
    }
  });

  it("answers from the fallback when the primary is down, and prices the call at the fallback's rates", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "fw");
    vi.stubEnv("TOGETHER_API_KEY", "tg");
    const hosts: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        hosts.push(new URL(url).hostname);
        return url.includes("fireworks")
          ? new Response("overloaded", { status: 503 })
          : ok("hello");
      })
    );
    const res = await chat({
      model: "glm-5.3-flash",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(res.host).toBe("together");
    expect(res.message.content).toBe("hello");
    // The primary is retried once on a 5xx before failing over.
    expect(hosts).toEqual(["api.fireworks.ai", "api.fireworks.ai", "api.together.xyz"]);
    expect(res.usd).toBeCloseTo((100 * 0.15 + 10 * 0.5) / 1e6, 10);
  });

  it("fails over when a host no longer serves the model (404), with no retry on the first host", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "fw");
    vi.stubEnv("TOGETHER_API_KEY", "tg");
    const hosts: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        hosts.push(new URL(url).hostname);
        return url.includes("fireworks")
          ? new Response(
              JSON.stringify({
                error: {
                  message: "Model not found, inaccessible, and/or not deployed",
                  code: "NOT_FOUND",
                },
              }),
              { status: 404 }
            )
          : ok("hello");
      })
    );
    const res = await chat({
      model: "glm-5.3-flash",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(res.host).toBe("together");
    expect(hosts).toEqual(["api.fireworks.ai", "api.together.xyz"]);
  });

  it("a network blip on the primary is retried on the same host and the run goes on", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "fw");
    vi.stubEnv("TOGETHER_API_KEY", "tg");
    const hosts: string[] = [];
    let n = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        hosts.push(new URL(url).hostname);
        if (n++ === 0) throw new TypeError("fetch failed");
        return ok("still here");
      })
    );
    const t0 = Date.now();
    const res = await chat({
      model: "deepseek-v4-pro",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(res.host).toBe("together");
    expect(res.message.content).toBe("still here");
    expect(hosts).toEqual(["api.together.xyz", "api.together.xyz"]);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(NETWORK_RETRY_MS - 50);
  }, 10_000);

  it("with no fallback host, says what really happened: the primary's own network error", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "fw");
    vi.stubEnv("TOGETHER_API_KEY", "tg");
    vi.stubEnv("OPENROUTER_API_KEY", "");
    const hosts: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        hosts.push(new URL(url).hostname);
        throw new TypeError("fetch failed");
      })
    );
    const err = await chat({
      model: "deepseek-v4-pro",
      messages: [{ role: "user", content: "hi" }],
    }).catch((e: Error) => e);
    expect((err as Error).message).toBe("together did not answer: fetch failed");
    // One try and two retries on Together; Fireworks (withdrawn) is never asked.
    expect(hosts).toEqual(["api.together.xyz", "api.together.xyz", "api.together.xyz"]);
  }, 15_000);

  it("a stop during the wait ends the call at once, with no second try", async () => {
    vi.stubEnv("TOGETHER_API_KEY", "tg");
    const fetchMock = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.useFakeTimers();
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(new Error("stopped")), 50);
    const call = track(
      chat({
        model: "deepseek-v4-pro",
        messages: [{ role: "user", content: "hi" }],
        signal: ctl.signal,
      })
    );
    // The stop lands 50 ms into the 1.5 s retry wait; with the clock run only that far, the call has ended.
    await vi.advanceTimersByTimeAsync(50);
    expect(NETWORK_RETRY_MS).toBeGreaterThan(50);
    expect(call.outcome).toBe("stopped");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not fail over on a bad request", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "fw");
    vi.stubEnv("TOGETHER_API_KEY", "tg");
    const fetchMock = vi.fn(async () => new Response("bad", { status: 400 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      chat({ model: "deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] })
    ).rejects.toThrow(/together 400/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("fails over on a 400 that says the host has no deployment of the model (Together, 12 Nov), as on a 404", async () => {
    vi.stubEnv("TOGETHER_API_KEY", "tg");
    vi.stubEnv("OPENROUTER_API_KEY", "or");
    const hosts: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        hosts.push(new URL(url).hostname);
        return url.includes("together")
          ? new Response(
              JSON.stringify({
                error: {
                  message:
                    "Endpoint has no deployments configured for routing. Assign a weight to a deployment to enable traffic.",
                  type: "invalid_request_error",
                  code: "endpoint_not_configured",
                },
              }),
              { status: 400 }
            )
          : ok("hello");
      })
    );
    const res = await chat({
      model: "deepseek-v4-pro",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(res.host).toBe("openrouter");
    expect(hosts).toEqual(["api.together.xyz", "openrouter.ai"]);
    expect(servesNotModel(400, '{"error":{"code":"endpoint_not_configured"}}')).toBe(true);
    // Remembered for this model only: the next V4 Pro call asks OpenRouter first; another model still asks Together.
    hosts.length = 0;
    await chat({ model: "deepseek-v4-pro", messages: [{ role: "user", content: "again" }] });
    expect(hosts).toEqual(["openrouter.ai"]);
    hosts.length = 0;
    await chat({ model: "deepseek-v4-flash", messages: [{ role: "user", content: "other" }] });
    expect(hosts).toEqual(["api.together.xyz", "openrouter.ai"]);
    expect(servesNotModel(400, "bad")).toBe(false);
    expect(servesNotModel(404, "endpoint_not_configured")).toBe(false);
  });

  it("fails over when a host's key is refused (401, 403), at once and with no retry on that host", async () => {
    for (const status of [401, 403]) {
      vi.stubEnv("TOGETHER_API_KEY", "tg");
      vi.stubEnv("OPENROUTER_API_KEY", "or");
      const hosts: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          hosts.push(new URL(url).hostname);
          return url.includes("together") ? new Response("bad key", { status }) : ok("from or");
        })
      );
      const res = await chat({
        model: "deepseek-v4-pro",
        messages: [{ role: "user", content: "hi" }],
      });
      expect(res.host).toBe("openrouter");
      expect(hosts).toEqual(["api.together.xyz", "openrouter.ai"]);
    }
  });

  it("a refused key with no other host still fails the call, with the host's own words", async () => {
    vi.stubEnv("TOGETHER_API_KEY", "tg");
    vi.stubEnv("OPENROUTER_API_KEY", "");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("bad key", { status: 401 }))
    );
    await expect(
      chat({ model: "deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] })
    ).rejects.toThrow(/^together 401/);
  });

  describe("a host that never starts answering", () => {
    /** A fetch that says nothing until it is cancelled, like a host that accepted the call and hung. */
    const hangs = (url: string, init: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init.signal?.addEventListener("abort", () => reject(new TypeError("aborted")));
        void url;
      });

    it("goes to the next host after the first-byte wait, not after the whole call's time", async () => {
      vi.stubEnv("TOGETHER_API_KEY", "tg");
      vi.stubEnv("OPENROUTER_API_KEY", "or");
      const hosts: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init: RequestInit) => {
          hosts.push(new URL(url).hostname);
          return url.includes("together") ? hangs(url, init) : ok("from or");
        })
      );
      vi.useFakeTimers();
      const call = track(
        chat({
          model: "deepseek-v4-pro",
          messages: [{ role: "user", content: "hi" }],
          firstByteMs: 80,
        })
      );
      // The clock run just past the 80 ms first-byte wait, well short of a same-host retry (1.5 s): answered.
      await vi.advanceTimersByTimeAsync(100);
      expect(call.outcome).toBe("answered by openrouter");
      // One try on the silent host (no same-host retry while another host waits), then the next host.
      expect(hosts).toEqual(["api.together.xyz", "openrouter.ai"]);
    });

    it("with no other host, asks the same host again (a blip) and then says the host sent no reply", async () => {
      vi.stubEnv("TOGETHER_API_KEY", "tg");
      vi.stubEnv("OPENROUTER_API_KEY", "");
      const fetchMock = vi.fn(async (url: string, init: RequestInit) => hangs(url, init));
      vi.stubGlobal("fetch", fetchMock);
      const err = await chat({
        model: "deepseek-v4-pro",
        messages: [{ role: "user", content: "hi" }],
        firstByteMs: 30,
      }).catch((e: Error) => e);
      expect((err as Error).message).toMatch(/^together sent no reply/);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    }, 15_000);

    it("does not cut a reply that has started: the wait ends when the first byte arrives", async () => {
      vi.stubEnv("TOGETHER_API_KEY", "tg");
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          await new Promise((r) => setTimeout(r, 20));
          return ok("slow but here");
        })
      );
      const res = await chat({
        model: "deepseek-v4-pro",
        messages: [{ role: "user", content: "hi" }],
        firstByteMs: 500,
      });
      expect(res.message.content).toBe("slow but here");
    });

    it("waits longer for a call that allows a long reply, and never past the call's own time", () => {
      expect(firstByteMs({})).toBe(FIRST_BYTE_MS);
      expect(firstByteMs({ maxTokens: 1500 })).toBe(FIRST_BYTE_MS);
      expect(firstByteMs({ maxTokens: 16_000 })).toBe(FIRST_BYTE_MS + 80_000);
      expect(firstByteMs({ maxTokens: 32_000 })).toBe(240_000);
      expect(firstByteMs({ maxTokens: 32_000, timeoutMs: 100_000 })).toBe(100_000);
      expect(firstByteMs({ firstByteMs: 5_000, maxTokens: 32_000 })).toBe(5_000);
      // Every host's wait stays under the old 240 s a hang used to cost.
      expect(FIRST_BYTE_MS).toBeLessThanOrEqual(90_000);
    });

    it("R1: a research round's flat wait leaves a host at 75 s, not at the 155 s its allowance would grow to", async () => {
      vi.stubEnv("TOGETHER_API_KEY", "tg");
      vi.stubEnv("OPENROUTER_API_KEY", "or");
      const hosts: string[] = [];
      let hang = true;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init: RequestInit) => {
          hosts.push(new URL(url).hostname);
          return url.includes("together") && hang ? hangs(url, init) : ok("answered");
        })
      );
      vi.useFakeTimers();
      const askedAt = Date.now();
      let res: Awaited<ReturnType<typeof chat>> | undefined;
      // A research round: 16,000 tokens allowed (the grown wait would be 155 s), the round's 75 s passed.
      void chat({
        model: "deepseek-v4-pro",
        messages: [{ role: "user", content: "hi" }],
        maxTokens: 16_000,
        failoverFirstByteMs: 75_000,
        // The first-token deadline past the round's wait, so the round's own wait is what is tested (as on a host
        // read whole); llm-stream-failover.test covers the deadline.
        firstTokenMs: 200_000,
      }).then((r) => (res = r));
      await vi.advanceTimersByTimeAsync(74_000);
      expect(res).toBeUndefined();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(res?.host).toBe("openrouter");
      // The host given up on rides on the result: who, when, how long and why. Cut at the shorter wait, it was
      // "slow", not proven silent.
      expect(res?.attempts).toEqual([
        {
          host: "together",
          startedAt: askedAt,
          ms: 75_000,
          why: "slow",
          error: "together sent no reply in 75 s",
          kind: "run",
        },
      ]);
      // A slow host is not timed out: the next call asks it first again.
      hang = false;
      hosts.length = 0;
      const next = await chat({
        model: "deepseek-v4-pro",
        messages: [{ role: "user", content: "hi" }],
      });
      expect(next.host).toBe("together");
      expect(hosts).toEqual(["api.together.xyz"]);
      // The long write, with no wait of its own, keeps the grown one.
      expect(firstByteMs({ maxTokens: 16_000 })).toBe(155_000);
    });

    it("R1: a host silent through its full wait is still timed out: the next call asks the backup first", async () => {
      vi.stubEnv("TOGETHER_API_KEY", "tg");
      vi.stubEnv("OPENROUTER_API_KEY", "or");
      const hosts: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init: RequestInit) => {
          hosts.push(new URL(url).hostname);
          return url.includes("together") ? hangs(url, init) : ok("from or");
        })
      );
      vi.useFakeTimers();
      let res: Awaited<ReturnType<typeof chat>> | undefined;
      void chat({
        model: "deepseek-v4-pro",
        messages: [{ role: "user", content: "hi" }],
        firstByteMs: 80,
      }).then((r) => (res = r));
      await vi.advanceTimersByTimeAsync(100);
      expect(res?.attempts?.map((a) => a.why)).toEqual(["silent"]);
      hosts.length = 0;
      const next = await chat({
        model: "deepseek-v4-pro",
        messages: [{ role: "user", content: "hi" }],
      });
      expect(next.host).toBe("openrouter");
      expect(hosts).toEqual(["openrouter.ai"]);
    });

    /** A host that answers after `ms`, unless the call gives up on it first. */
    const answersAfter = (ms: number, content: string) => (_url: string, init: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        const t = setTimeout(() => resolve(ok(content)), ms);
        init.signal?.addEventListener("abort", () => {
          clearTimeout(t);
          reject(new TypeError("aborted"));
        });
      });

    it("R1: two hosts both slower than 75 s: the first is left at 75 s, the last gets the full wait and answers", async () => {
      vi.stubEnv("TOGETHER_API_KEY", "tg");
      vi.stubEnv("OPENROUTER_API_KEY", "or");
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init: RequestInit) =>
          url.includes("together")
            ? answersAfter(90_000, "from tg")(url, init)
            : answersAfter(100_000, "from or")(url, init)
        )
      );
      vi.useFakeTimers();
      let res: Awaited<ReturnType<typeof chat>> | undefined;
      let err: Error | undefined;
      void chat({
        model: "deepseek-v4-pro",
        messages: [{ role: "user", content: "hi" }],
        maxTokens: 16_000,
        failoverFirstByteMs: 75_000,
        // The first-token deadline past the round's wait, so the round's own wait is what is tested (as on a host
        // read whole); llm-stream-failover.test covers the deadline.
        firstTokenMs: 200_000,
      }).then(
        (r) => (res = r),
        (e: Error) => (err = e)
      );
      // Together is cut at 75 s; OpenRouter, the last host, is not cut at 75 s and answers after its 100 s.
      await vi.advanceTimersByTimeAsync(75_000 + 99_000);
      expect(res).toBeUndefined();
      expect(err).toBeUndefined();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(err).toBeUndefined();
      expect(res?.host).toBe("openrouter");
      expect(res?.message.content).toBe("from or");
      expect(res?.attempts?.map((a) => [a.host, a.why, a.ms])).toEqual([
        ["together", "slow", 75_000],
      ]);
    });

    it("R1: with one host the failover wait is not used: it gets the full wait", async () => {
      vi.stubEnv("TOGETHER_API_KEY", "tg");
      vi.stubEnv("OPENROUTER_API_KEY", "");
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init: RequestInit) =>
          answersAfter(90_000, "late but here")(url, init)
        )
      );
      vi.useFakeTimers();
      let res: Awaited<ReturnType<typeof chat>> | undefined;
      void chat({
        model: "deepseek-v4-pro",
        messages: [{ role: "user", content: "hi" }],
        maxTokens: 16_000,
        failoverFirstByteMs: 75_000,
        // The first-token deadline past the round's wait, so the round's own wait is what is tested (as on a host
        // read whole); llm-stream-failover.test covers the deadline.
        firstTokenMs: 200_000,
      }).then((r) => (res = r));
      await vi.advanceTimersByTimeAsync(91_000);
      expect(res?.host).toBe("together");
      expect(res?.attempts).toBeUndefined();
    });

    it("R1: a call that the first host answered carries no attempts", async () => {
      vi.stubEnv("TOGETHER_API_KEY", "tg");
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => ok("hi"))
      );
      const res = await chat({
        model: "deepseek-v4-pro",
        messages: [{ role: "user", content: "hi" }],
      });
      expect(res.attempts).toBeUndefined();
    });
  });

  it("R1: a record outside the turn writes a row for the host given up on, then the call's own row", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "fw");
    vi.stubEnv("TOGETHER_API_KEY", "tg");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.includes("fireworks") ? new Response("overloaded", { status: 503 }) : ok("hello")
      )
    );
    const store = memoryTraceStore();
    const rec = startTurnRecord({
      runId: "11111111-1111-4111-8111-111111111111",
      roundId: "22222222-2222-4222-8222-222222222222",
      workspaceId: "33333333-3333-4333-8333-333333333333",
      store,
      env: { MOE_TRACE: "1", K_SERVICE: "blitz-v3-api-preview" },
    });
    await recordCalls(rec, "job", () =>
      chat({ model: "glm-5.3-flash", messages: [{ role: "user", content: "hi" }] })
    );
    await rec.finish({ ok: true });
    const rows = store.rows.filter((r) => r.kind === "model");
    expect(rows.map((r) => [r.label, r.host])).toEqual([
      ["job", "fireworks"],
      ["job", "together"],
    ]);
    expect(rows[0]!.usd).toBe(0);
    expect(rows[0]!.output).toMatchObject({ finish: "error", hostFailed: { why: 503 } });
    expect(rows[1]!.output).toMatchObject({ finish: "stop" });
  }, 15_000);

  describe("lanes", () => {
    it("a busy files lane does not hold up a narration line, and the run's own lane is free too", async () => {
      vi.stubEnv("TOGETHER_API_KEY", "tg");
      vi.stubEnv("MOE_FILES_CONCURRENCY", "1");
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const started: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: string, init: RequestInit) => {
          const body = JSON.parse(String(init.body)) as { messages: { content: string }[] };
          const who = body.messages[0]!.content;
          started.push(who);
          if (who.startsWith("file")) await gate;
          return ok(who);
        })
      );
      const call = (who: string, lane?: "files" | "narration" | "run") =>
        chat({
          model: "deepseek-v4-pro",
          messages: [{ role: "user", content: who }],
          ...(lane ? { lane } : {}),
        });
      const f1 = call("file-1", "files");
      const f2 = call("file-2", "files");
      const n = await call("narration", "narration");
      const r = await call("run");
      expect(n.message.content).toBe("narration");
      expect(r.message.content).toBe("run");
      // The second file call is still waiting its turn in its own lane.
      expect(started).not.toContain("file-2");
      release();
      await Promise.all([f1, f2]);
      expect(started).toContain("file-2");
    });
  });

  describe("OpenRouter, the last host", () => {
    const stubOrFallthrough = (status: number, primary = "together") => {
      const calls: {
        url: string;
        headers: Record<string, string>;
        body: Record<string, unknown>;
      }[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init: RequestInit) => {
          calls.push({
            url,
            headers: init.headers as Record<string, string>,
            body: JSON.parse(String(init.body)) as Record<string, unknown>,
          });
          return url.includes(primary)
            ? new Response("no", { status, headers: { "retry-after": "0.001" } })
            : new Response(
                JSON.stringify({
                  choices: [{ finish_reason: "stop", message: { content: "from or" } }],
                  usage: { prompt_tokens: 1000, completion_tokens: 100 },
                }),
                { status: 200 }
              );
        })
      );
      return calls;
    };

    it("takes over from Together on a 429", async () => {
      vi.stubEnv("TOGETHER_API_KEY", "tg");
      vi.stubEnv("OPENROUTER_API_KEY", "or");
      const calls = stubOrFallthrough(429);
      const res = await chat({
        model: "deepseek-v4-pro",
        messages: [{ role: "user", content: "hi" }],
      });
      expect(res.host).toBe("openrouter");
      expect(res.message.content).toBe("from or");
      expect(calls.at(-1)!.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    });

    it("takes over on a 402 (out of credit) at once, with no retry on the empty host", async () => {
      vi.stubEnv("TOGETHER_API_KEY", "tg");
      vi.stubEnv("OPENROUTER_API_KEY", "or");
      const calls = stubOrFallthrough(402);
      const res = await chat({
        model: "deepseek-v4-pro",
        messages: [{ role: "user", content: "hi" }],
      });
      expect(res.host).toBe("openrouter");
      expect(calls.map((c) => new URL(c.url).hostname)).toEqual([
        "api.together.xyz",
        "openrouter.ai",
      ]);
    });

    it("remembers an empty host for a minute: the next call asks OpenRouter first, and the failover is logged (B-4)", async () => {
      vi.stubEnv("TOGETHER_API_KEY", "tg");
      vi.stubEnv("OPENROUTER_API_KEY", "or");
      const lines: Record<string, unknown>[] = [];
      const restore = setOpsLogSink((l) => lines.push(JSON.parse(l) as Record<string, unknown>));
      try {
        const calls = stubOrFallthrough(402);
        const ask = () =>
          chat({ model: "deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] });
        expect((await ask()).host).toBe("openrouter");
        expect((await ask()).host).toBe("openrouter");
        expect(calls.map((c) => new URL(c.url).hostname)).toEqual([
          "api.together.xyz",
          "openrouter.ai",
          "openrouter.ai",
        ]);
        expect(lines).toEqual([
          expect.objectContaining({
            msg: "moe.host.failover",
            from: "together",
            to: "openrouter",
            why: 402,
          }),
        ]);
      } finally {
        restore();
      }
    });

    it("a reply that is not JSON fails over to the next host (B-4)", async () => {
      vi.stubEnv("TOGETHER_API_KEY", "tg");
      vi.stubEnv("OPENROUTER_API_KEY", "or");
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) =>
          url.includes("openrouter")
            ? ok("from openrouter")
            : new Response("<html>bad gateway</html>", { status: 200 })
        )
      );
      const res = await chat({
        model: "deepseek-v4-pro",
        messages: [{ role: "user", content: "hi" }],
      });
      expect(res.host).toBe("openrouter");
    });

    it("tries every host in order: Fireworks, Together, then OpenRouter", async () => {
      vi.stubEnv("FIREWORKS_API_KEY", "fw");
      vi.stubEnv("TOGETHER_API_KEY", "tg");
      vi.stubEnv("OPENROUTER_API_KEY", "or");
      const hosts: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          hosts.push(new URL(url).hostname);
          return url.includes("openrouter")
            ? ok("last resort")
            : new Response("x", { status: 402 });
        })
      );
      const res = await chat({
        model: "glm-5.3-flash",
        messages: [{ role: "user", content: "hi" }],
      });
      expect(res.host).toBe("openrouter");
      expect(hosts).toEqual(["api.fireworks.ai", "api.together.xyz", "openrouter.ai"]);
    });

    it("sends OpenRouter its app headers, the zero-retention provider preference and the effort as `reasoning`", async () => {
      vi.stubEnv("TOGETHER_API_KEY", "tg");
      vi.stubEnv("OPENROUTER_API_KEY", "or");
      const calls = stubOrFallthrough(402);
      await chat({
        model: "deepseek-v4-pro",
        effort: "low",
        messages: [{ role: "user", content: "hi" }],
      });
      const [first, second] = calls;
      expect(second!.body).toMatchObject({
        model: "deepseek/deepseek-v4-pro-0813",
        provider: { data_collection: "deny", allow_fallbacks: true },
        reasoning: { effort: "low" },
      });
      expect(second!.body).not.toHaveProperty("reasoning_effort");
      expect(second!.headers).toMatchObject({
        Authorization: "Bearer or",
        "HTTP-Referer": "https://simplesurface.ai",
        "X-Title": "Simplesurface",
      });
      // The other hosts get none of it.
      expect(first!.body).not.toHaveProperty("provider");
      expect(first!.body).toMatchObject({ reasoning_effort: "low" });
      expect(first!.headers).not.toHaveProperty("X-Title");
    });

    it("prices a call from the table when OpenRouter reports no cost, and at its reported charge when it does", async () => {
      vi.stubEnv("OPENROUTER_API_KEY", "or");
      const reply = (usage: Record<string, number>) =>
        vi.fn(
          async () =>
            new Response(
              JSON.stringify({
                choices: [{ finish_reason: "stop", message: { content: "ok" } }],
                usage,
              }),
              { status: 200 }
            )
        );
      vi.stubGlobal("fetch", reply({ prompt_tokens: 10_000, completion_tokens: 1_000 }));
      const table = await chat({
        model: "minimax-m3",
        messages: [{ role: "user", content: "hi" }],
      });
      expect(table.host).toBe("openrouter");
      expect(table.usd).toBeCloseTo((10_000 * 0.3 + 1_000 * 1.2) / 1e6, 10);
      vi.stubGlobal(
        "fetch",
        reply({ prompt_tokens: 10_000, completion_tokens: 1_000, cost: 0.1234 })
      );
      const charged = await chat({
        model: "minimax-m3",
        messages: [{ role: "user", content: "hi" }],
      });
      expect(charged.usd).toBe(0.1234);
    });

    it("is skipped when its key is not set, so the primary's own error comes back unchanged", async () => {
      vi.stubEnv("TOGETHER_API_KEY", "tg");
      vi.stubEnv("OPENROUTER_API_KEY", "");
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response("down", { status: 503 }))
      );
      await expect(
        chat({ model: "deepseek-v4-pro", messages: [{ role: "user", content: "hi" }] })
      ).rejects.toThrow(/^together 503/);
    }, 15_000);
  });
});
