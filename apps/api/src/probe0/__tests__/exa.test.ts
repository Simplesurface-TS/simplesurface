// Step 4 tests (PROBE-0-BRIEF-2026-09-24.md §12 step 4, §7 P2/P3).
import { afterEach, describe, expect, it, vi } from "vitest";
import { exaSearch, exaReadBatch, RateLimiter, EXCLUDED_DOMAINS } from "../exa.js";
import { installDryWire, uninstallDryWire, DRY_ALWAYS_FAILS_URL } from "../dry/wire.js";

const ok = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// exaSearch() defaults to a module-level 5-a-second limiter shared across a whole run, so tests
// that are not about the limiter itself pass a fast one -- otherwise every exaSearch() call in
// this file would really wait ~200ms apart (the limiter's own behaviour is tested separately,
// with an injected clock, below).
const fastLimiter = () => new RateLimiter(1_000_000);

describe("probe0 exa: P2 lap-1 search", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it("sends the exact request body §7 P2 specifies", async () => {
    vi.stubEnv("EXA_API_KEY", "k");
    let seenUrl = "";
    let seenBody: Record<string, unknown> = {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        seenUrl = url;
        seenBody = JSON.parse(init.body as string);
        return ok({ results: [], costDollars: { total: 0.007 } });
      })
    );
    await exaSearch(
      { query: "global containerboard demand", highlightQuery: "demand Mt 2025" },
      { limiter: fastLimiter() }
    );
    expect(seenUrl).toBe("https://api.exa.ai/search");
    expect(seenBody).toEqual({
      query: "global containerboard demand",
      type: "auto",
      numResults: 10,
      excludeDomains: EXCLUDED_DOMAINS,
      contents: { highlights: { query: "demand Mt 2025", maxCharacters: 900 } },
    });
  });

  it("retries once on a 5xx, then fails on the second", async () => {
    vi.useFakeTimers();
    vi.stubEnv("EXA_API_KEY", "k");
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls++;
        return new Response("overloaded", { status: 503 });
      })
    );
    const p = exaSearch({ query: "q", highlightQuery: "h" }, { limiter: fastLimiter() });
    const assertion = expect(p).rejects.toThrow(/Exa 503/); // attach the handler before advancing time
    await vi.advanceTimersByTimeAsync(2000); // the backoff sleep between the try and the retry
    await assertion;
    expect(calls).toBe(2); // one try, one retry, then it gives up
  });

  it("succeeds on the retry after one 429", async () => {
    vi.useFakeTimers();
    vi.stubEnv("EXA_API_KEY", "k");
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls++;
        if (calls === 1) return new Response("rate limited", { status: 429 });
        return ok({
          results: [{ url: "https://a.example/1", title: "A" }],
          costDollars: { total: 0.007 },
        });
      })
    );
    const p = exaSearch({ query: "q", highlightQuery: "h" }, { limiter: fastLimiter() });
    await vi.advanceTimersByTimeAsync(2000);
    const r = await p;
    expect(calls).toBe(2);
    expect(r.results).toHaveLength(1);
  });

  it("drops a proxy URL and an Exa library page, and assigns rank in result order", async () => {
    vi.stubEnv("EXA_API_KEY", "k");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        ok({
          results: [
            { url: "https://a.example/1", title: "A" },
            { url: "https://libproxy.university.edu/x", title: "Proxy" },
            { url: "https://exa.ai/library/publication/x", title: "Exa library page" },
            { url: "https://b.example/2", title: "B" },
          ],
          costDollars: { total: 0.007 },
        })
      )
    );
    const r = await exaSearch({ query: "q", highlightQuery: "h" }, { limiter: fastLimiter() });
    expect(r.results.map((x) => x.url)).toEqual(["https://a.example/1", "https://b.example/2"]);
    expect(r.results.map((x) => x.rank)).toEqual([1, 2]);
  });

  it("records a funnel entry: the query and every result URL with its rank", async () => {
    vi.stubEnv("EXA_API_KEY", "k");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        ok({
          results: [
            { url: "https://a.example/1", title: "A" },
            { url: "https://b.example/2", title: "B" },
          ],
          costDollars: { total: 0.007 },
        })
      )
    );
    const r = await exaSearch(
      { query: "global containerboard demand", highlightQuery: "h" },
      { limiter: fastLimiter() }
    );
    expect(r.funnel).toEqual({
      query: "global containerboard demand",
      results: [
        { url: "https://a.example/1", rank: 1 },
        { url: "https://b.example/2", rank: 2 },
      ],
    });
  });

  it("costs from costDollars.total", async () => {
    vi.stubEnv("EXA_API_KEY", "k");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ok({ results: [], costDollars: { total: 0.0071 } }))
    );
    const r = await exaSearch({ query: "q", highlightQuery: "h" }, { limiter: fastLimiter() });
    expect(r.costUsd).toBeCloseTo(0.0071, 6);
  });
});

describe("probe0 exa: the 5-a-second limiter", () => {
  it("spaces calls at ~200ms using an injectable clock and sleep, never a real wait", async () => {
    let clock = 0;
    const waits: number[] = [];
    const limiter = new RateLimiter(
      5,
      () => clock,
      async (ms) => {
        waits.push(ms);
        clock += ms;
      }
    );
    await limiter.acquire(); // clock=0, no wait
    await limiter.acquire(); // must wait to 200
    await limiter.acquire(); // must wait to 400
    expect(waits).toEqual([200, 200]);
    expect(clock).toBe(400);
  });

  it("does not wait when calls are already spaced out enough", async () => {
    let clock = 0;
    const waits: number[] = [];
    const limiter = new RateLimiter(
      5,
      () => clock,
      async (ms) => {
        waits.push(ms);
      }
    );
    await limiter.acquire();
    clock = 1000; // a full second later
    await limiter.acquire();
    expect(waits).toEqual([]);
  });
});

describe("probe0 exa: P3 batched reads", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("sends the exact batch body §7 P3 specifies", async () => {
    vi.stubEnv("EXA_API_KEY", "k");
    let seenBody: Record<string, unknown> = {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        seenBody = JSON.parse(init.body as string);
        return ok({ results: [], statuses: [], costDollars: { total: 0 } });
      })
    );
    await exaReadBatch(["https://a.example/1", "https://b.example/2"]);
    expect(seenBody).toEqual({
      urls: ["https://a.example/1", "https://b.example/2"],
      text: { maxCharacters: 30_000 },
      livecrawlTimeout: 10_000,
    });
  });

  it("records a per-URL statuses error as a failed read, without throwing", async () => {
    vi.stubEnv("EXA_API_KEY", "k");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        ok({
          results: [{ url: "https://a.example/1", title: "A", text: "hello" }],
          statuses: [{ status: "success" }, { status: "error", error: { tag: "TIMEOUT" } }],
          costDollars: { total: 0.002 },
        })
      )
    );
    const r = await exaReadBatch(["https://a.example/1", "https://b.example/2"]);
    expect(r.results[0]).toMatchObject({ url: "https://a.example/1", ok: true, text: "hello" });
    expect(r.results[1]).toEqual({ url: "https://b.example/2", ok: false, error: "TIMEOUT" });
  });
});

describe("probe0 exa: dry wire integration", () => {
  afterEach(() => {
    uninstallDryWire();
  });

  it("exaSearch returns corpus pages through the dry Exa handler, at $0.007", async () => {
    installDryWire();
    const r = await exaSearch(
      { query: "TTF natural gas price quarterly average 2025 2026", highlightQuery: "gas" },
      { limiter: fastLimiter() }
    );
    expect(r.results.length).toBeGreaterThan(0);
    expect(r.results.some((x) => x.url.includes("s5-1-natural-gas-prices"))).toBe(true);
    expect(r.costUsd).toBeCloseTo(0.007, 6);
  });

  it("exaReadBatch reads a real corpus URL and fails DRY_ALWAYS_FAILS_URL, at $0.001/URL", async () => {
    installDryWire();
    const search = await exaSearch(
      { query: "TTF natural gas price quarterly", highlightQuery: "gas" },
      { limiter: fastLimiter() }
    );
    const url = search.results[0]!.url;
    const r = await exaReadBatch([url, DRY_ALWAYS_FAILS_URL]);
    expect(r.results[0]).toMatchObject({ url, ok: true });
    expect(r.results[1]).toEqual({ url: DRY_ALWAYS_FAILS_URL, ok: false, error: "NOT_READ" });
    expect(r.costUsd).toBeCloseTo(0.002, 6);
  });
});
