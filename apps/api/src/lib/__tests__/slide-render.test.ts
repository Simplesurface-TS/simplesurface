/**
 * The slide renderer client: off without SLIDE_RENDER_URL, null whenever the renderer is down or refuses (the caller
 * then skips look-and-fix), pages joined in order across calls, an ID token on Cloud Run. Fake fetch: no network.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  DOWN_TTL_MS,
  OK_TTL_MS,
  SLIDES_PER_CALL,
  noteSlideRenderHealth,
  printSlides,
  probeSlideRender,
  renderSlides,
  resetSlideRenderHealth,
  slideRenderAvailable,
} from "../slide-render.js";

const URL_ = "https://blitz-v3-slide-render-preview-123456789012.asia-south1.run.app";
const CLOUD = { SLIDE_RENDER_URL: URL_, K_SERVICE: "blitz-v3-api-preview" } as NodeJS.ProcessEnv;
const LOCAL = { SLIDE_RENDER_URL: "http://localhost:8090" } as NodeJS.ProcessEnv;

type Call = { url: string; init?: RequestInit };

/** The metadata server hands out a token; /render echoes one PNG per page sent ("png<i>"); /health answers 200. */
function fakeFetch(
  opts: {
    render?: (body: { slides: unknown[] }) => Response | Promise<Response>;
    health?: number | null;
  } = {}
) {
  const calls: Call[] = [];
  const impl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.includes("metadata")) return new Response("id-token\n", { status: 200 });
    if (url.endsWith("/health")) {
      if (opts.health === null) throw new Error("ECONNREFUSED");
      return new Response("{}", { status: opts.health ?? 200 });
    }
    const body = JSON.parse(String(init?.body)) as { slides: unknown[] };
    if (opts.render) return opts.render(body);
    return Response.json({
      slides: body.slides.map((_, i) => ({
        n: i + 1,
        png: Buffer.from(`png${i + 1}`).toString("base64"),
      })),
    });
  }) as typeof fetch;
  return { impl, calls, renders: () => calls.filter((c) => c.url.endsWith("/render")) };
}

/** What Node's fetch throws when the server closed the connection under it: "fetch failed", the socket's code on its cause. */
const socketClosed = (code: string) =>
  new TypeError("fetch failed", {
    cause: Object.assign(new Error("other side closed"), { name: "SocketError", code }),
  });

const deck = (count: number) => ({
  css: "body{}",
  slides: Array.from({ length: count }, (_, i) => ({ html: `<p>${i + 1}</p>`, id: `p${i + 1}` })),
});

afterEach(() => resetSlideRenderHealth());

describe("renderSlides", () => {
  it("is off (null, no call) without SLIDE_RENDER_URL", async () => {
    const f = fakeFetch();
    expect(await renderSlides(deck(2), { env: {}, fetchImpl: f.impl })).toBeNull();
    expect(
      await renderSlides(deck(2), { env: { SLIDE_RENDER_URL: "  " }, fetchImpl: f.impl })
    ).toBeNull();
    expect(f.calls).toEqual([]);
  });

  it("on Cloud Run, sends the metadata server's ID token for the renderer's origin, and only css + html", async () => {
    const f = fakeFetch();
    const pages = await renderSlides(deck(2), { env: CLOUD, fetchImpl: f.impl });
    expect(pages?.map((p) => [p.n, p.png.toString()])).toEqual([
      [1, "png1"],
      [2, "png2"],
    ]);
    expect(f.calls[0]!.url).toContain(`audience=${encodeURIComponent(URL_)}`);
    const render = f.renders()[0]!;
    expect(render.url).toBe(`${URL_}/render`);
    expect((render.init?.headers as Record<string, string>).Authorization).toBe("Bearer id-token");
    expect(JSON.parse(String(render.init?.body))).toEqual({
      css: "body{}",
      slides: [{ html: "<p>1</p>" }, { html: "<p>2</p>" }],
    });
  });

  it("locally sends no token", async () => {
    const f = fakeFetch();
    await renderSlides(deck(1), { env: LOCAL, fetchImpl: f.impl });
    expect(f.calls.some((c) => c.url.includes("metadata"))).toBe(false);
    expect((f.renders()[0]!.init?.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it(`splits a long deck into calls of ${SLIDES_PER_CALL} and numbers pages across the whole deck`, async () => {
    const f = fakeFetch();
    const count = SLIDES_PER_CALL * 2 + 3;
    const pages = await renderSlides(deck(count), { env: LOCAL, fetchImpl: f.impl });
    expect(f.renders().length).toBe(3);
    expect(pages?.map((p) => p.n)).toEqual(Array.from({ length: count }, (_, i) => i + 1));
    expect(pages?.[SLIDES_PER_CALL]!.png.toString()).toBe("png1");
  });

  it("is null when the renderer is down, refuses, or answers the wrong pages: never a partial set", async () => {
    const down = fakeFetch({
      render: () => {
        throw new Error("ECONNREFUSED");
      },
    });
    expect(await renderSlides(deck(2), { env: LOCAL, fetchImpl: down.impl })).toBeNull();
    for (const status of [413, 429, 500, 503]) {
      const f = fakeFetch({ render: () => new Response("{}", { status }) });
      expect(
        await renderSlides(deck(2), { env: LOCAL, fetchImpl: f.impl, retryMs: [0, 0] })
      ).toBeNull();
      // Busy (429, 503) is asked three times in all; any other refusal once.
      expect(f.renders().length).toBe(status === 429 || status === 503 ? 3 : 1);
    }
    const short = fakeFetch({ render: () => Response.json({ slides: [{ n: 1, png: "eA==" }] }) });
    expect(await renderSlides(deck(2), { env: LOCAL, fetchImpl: short.impl })).toBeNull();
    let call = 0;
    const secondFails = fakeFetch({
      render: (b) =>
        ++call === 2
          ? new Response("{}", { status: 500 })
          : Response.json({ slides: b.slides.map((_, i) => ({ n: i + 1, png: "eA==" })) }),
    });
    expect(
      await renderSlides(deck(SLIDES_PER_CALL + 1), { env: LOCAL, fetchImpl: secondFails.impl })
    ).toBeNull();
  });

  it("asks a busy renderer (429, 503) again after a short wait, and takes the pages when it answers", async () => {
    for (const status of [429, 503]) {
      let call = 0;
      const f = fakeFetch({
        render: (b) =>
          ++call < 3
            ? new Response("{}", { status })
            : Response.json({ slides: b.slides.map((_, i) => ({ n: i + 1, png: "eA==" })) }),
      });
      const pages = await renderSlides(deck(2), { env: LOCAL, fetchImpl: f.impl, retryMs: [0, 0] });
      expect(pages?.map((p) => p.n)).toEqual([1, 2]);
      expect(f.renders().length).toBe(3);
    }
  });

  it("sends again once a request lost on a closed connection (the renderer's keep-alive ran out), and only that", async () => {
    for (const code of ["UND_ERR_SOCKET", "ECONNRESET"]) {
      let call = 0;
      const lines: [string, Record<string, unknown> | undefined][] = [];
      const f = fakeFetch({
        render: (b) => {
          if (++call === 1) throw socketClosed(code);
          return Response.json({ slides: b.slides.map((_, i) => ({ n: i + 1, png: "eA==" })) });
        },
      });
      const pages = await renderSlides(deck(2), {
        env: LOCAL,
        fetchImpl: f.impl,
        retryMs: [0, 0],
        log: (msg, fields) => lines.push([msg, fields]),
      });
      expect(pages?.map((p) => p.n)).toEqual([1, 2]);
      expect(f.renders().length).toBe(2);
      expect(lines).toEqual([
        ["slide render connection closed; sending again", { code, from: 1, waitMs: 0 }],
      ]);
    }
    // Twice is down, with the socket's code in the line (not just "fetch failed").
    const lines: [string, Record<string, unknown> | undefined][] = [];
    const twice = fakeFetch({
      render: () => {
        throw socketClosed("UND_ERR_SOCKET");
      },
    });
    expect(
      await renderSlides(deck(2), {
        env: LOCAL,
        fetchImpl: twice.impl,
        retryMs: [],
        log: (msg, fields) => lines.push([msg, fields]),
      })
    ).toBeNull();
    expect(twice.renders().length).toBe(2);
    expect(lines.at(-1)).toEqual([
      "slide render unavailable",
      { error: "fetch failed", code: "UND_ERR_SOCKET" },
    ]);
    // Any other failure is not sent again: a refused connection, or a socket error that is not a close.
    for (const e of [new Error("ECONNREFUSED"), socketClosed("ECONNREFUSED")]) {
      const f = fakeFetch({
        render: () => {
          throw e;
        },
      });
      expect(
        await renderSlides(deck(2), { env: LOCAL, fetchImpl: f.impl, retryMs: [0, 0] })
      ).toBeNull();
      expect(f.renders().length).toBe(1);
    }
    // Nor a timeout or the job's stop.
    const timedOut = fakeFetch({
      render: () => {
        throw new DOMException("The operation timed out.", "TimeoutError");
      },
    });
    expect(
      await renderSlides(deck(2), { env: LOCAL, fetchImpl: timedOut.impl, retryMs: [0, 0] })
    ).toBeNull();
    expect(timedOut.renders().length).toBe(1);
    const stop = new AbortController();
    const stopped = fakeFetch({
      render: () => {
        stop.abort();
        throw socketClosed("ECONNRESET");
      },
    });
    expect(
      await renderSlides(deck(2), {
        env: LOCAL,
        fetchImpl: stopped.impl,
        retryMs: [0, 0],
        signal: stop.signal,
      })
    ).toBeNull();
    expect(stopped.renders().length).toBe(1);
  });

  it("is null when the metadata server gives no token", async () => {
    const impl = (async (input: string | URL) =>
      String(input).includes("metadata")
        ? new Response("", { status: 500 })
        : Response.json({ slides: [] })) as typeof fetch;
    expect(await renderSlides(deck(1), { env: CLOUD, fetchImpl: impl })).toBeNull();
  });

  it("gives up at the timeout, and on the job's stop", async () => {
    const hang = ((_: string | URL, init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
      })) as typeof fetch;
    const logged: string[] = [];
    expect(
      await renderSlides(deck(1), {
        env: LOCAL,
        fetchImpl: hang,
        timeoutMs: 20,
        log: (m) => logged.push(m),
      })
    ).toBeNull();
    expect(logged).toEqual(["slide render unavailable"]);
    const stop = new AbortController();
    const pending = renderSlides(deck(1), { env: LOCAL, fetchImpl: hang, signal: stop.signal });
    stop.abort();
    expect(await pending).toBeNull();
    const stopped = new AbortController();
    stopped.abort();
    const f = fakeFetch();
    expect(
      await renderSlides(deck(1), { env: LOCAL, fetchImpl: f.impl, signal: stopped.signal })
    ).toBeNull();
    expect(f.renders()).toEqual([]);
  });
});

describe("printSlides (the deck's PDF download)", () => {
  /** /pdf echoes one "PDF" per page sent ("%PDF <i>"). */
  const printing = (status = 200) =>
    fakeFetch({
      render: (body) =>
        status !== 200
          ? new Response("{}", { status })
          : Response.json({
              slides: body.slides.map((_, i) => ({
                n: i + 1,
                pdf: Buffer.from(`%PDF ${i + 1}`).toString("base64"),
              })),
            }),
    });

  it("posts only css + html to /pdf and returns each page's PDF in order, across calls", async () => {
    const f = printing();
    const pages = await printSlides(deck(SLIDES_PER_CALL + 2), { env: LOCAL, fetchImpl: f.impl });
    expect(pages?.map((p) => p.toString())).toEqual(
      Array.from({ length: SLIDES_PER_CALL + 2 }, (_, i) => `%PDF ${(i % SLIDES_PER_CALL) + 1}`)
    );
    const posts = f.calls.filter((c) => c.url.endsWith("/pdf"));
    expect(posts).toHaveLength(2);
    expect(JSON.parse(String(posts[0]!.init?.body))).toEqual({
      css: "body{}",
      slides: deck(SLIDES_PER_CALL).slides.map((s) => ({ html: s.html })),
    });
  });

  it("is off without SLIDE_RENDER_URL, and null for a renderer from before /pdf (404) or a page with no PDF", async () => {
    const f = printing();
    expect(await printSlides(deck(1), { env: {}, fetchImpl: f.impl })).toBeNull();
    expect(f.calls).toHaveLength(0);
    expect(
      await printSlides(deck(2), { env: LOCAL, fetchImpl: printing(404).impl, retryMs: [] })
    ).toBeNull();
    const empty = fakeFetch({
      render: () => Response.json({ slides: [{ n: 1, pdf: "" }] }),
    });
    expect(await printSlides(deck(1), { env: LOCAL, fetchImpl: empty.impl })).toBeNull();
  });
});

describe("slide renderer health", () => {
  it("is never available without SLIDE_RENDER_URL, and makes no check", async () => {
    const f = fakeFetch();
    expect(slideRenderAvailable({}, { fetchImpl: f.impl })).toBe(false);
    expect(await probeSlideRender({}, f.impl)).toBe(false);
    expect(f.calls).toEqual([]);
  });

  it("probes GET /health (not /healthz) with the ID token", async () => {
    const f = fakeFetch();
    expect(await probeSlideRender(CLOUD, f.impl)).toBe(true);
    const health = f.calls.find((c) => c.url.endsWith("/health"))!;
    expect(health.url).toBe(`${URL_}/health`);
    expect((health.init?.headers as Record<string, string>).Authorization).toBe("Bearer id-token");
    expect(await probeSlideRender(CLOUD, fakeFetch({ health: 503 }).impl)).toBe(false);
    expect(await probeSlideRender(CLOUD, fakeFetch({ health: null }).impl)).toBe(false);
  });

  it("checks once more on a fresh connection when the first is lost on a closed one, and only then", async () => {
    // A health check that throws each of `fails` in turn, then answers 200.
    const checking = (fails: unknown[]) => {
      let call = 0;
      const impl = (async (input: string | URL) => {
        if (!String(input).endsWith("/health")) throw new Error("no metadata off Cloud Run");
        const e = fails[call++];
        if (e) throw e;
        return new Response("{}", { status: 200 });
      }) as typeof fetch;
      return { impl, checks: () => call };
    };
    for (const code of ["UND_ERR_SOCKET", "ECONNRESET", "EPIPE"]) {
      const f = checking([socketClosed(code)]);
      expect(await probeSlideRender(LOCAL, f.impl)).toBe(true);
      expect(f.checks()).toBe(2);
      expect(slideRenderAvailable(LOCAL, { fetchImpl: f.impl })).toBe(true);
    }
    // Closed twice: down, after two checks.
    const twice = checking([socketClosed("UND_ERR_SOCKET"), socketClosed("UND_ERR_SOCKET")]);
    expect(await probeSlideRender(LOCAL, twice.impl)).toBe(false);
    expect(twice.checks()).toBe(2);
    // Any other failure is not checked again: a refused connection, or a socket error that is not a close.
    for (const e of [new Error("ECONNREFUSED"), socketClosed("ECONNREFUSED")]) {
      const f = checking([e]);
      expect(await probeSlideRender(LOCAL, f.impl)).toBe(false);
      expect(f.checks()).toBe(1);
    }
  });

  it("answers from the last check, false until one says yes, and refreshes a stale answer in the background", async () => {
    let t = 1_000_000;
    const now = () => t;
    const f = fakeFetch();
    expect(slideRenderAvailable(LOCAL, { fetchImpl: f.impl, now })).toBe(false);
    await new Promise((r) => setTimeout(r, 0));
    expect(slideRenderAvailable(LOCAL, { fetchImpl: f.impl, now })).toBe(true);
    const checks = () => f.calls.filter((c) => c.url.endsWith("/health")).length;
    expect(checks()).toBe(1);
    t += OK_TTL_MS - 1;
    slideRenderAvailable(LOCAL, { fetchImpl: f.impl, now });
    expect(checks()).toBe(1);
    t += 2;
    expect(slideRenderAvailable(LOCAL, { fetchImpl: f.impl, now })).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(checks()).toBe(2);
  });

  it("a down answer lasts DOWN_TTL_MS", () => {
    const f = fakeFetch();
    noteSlideRenderHealth(LOCAL.SLIDE_RENDER_URL!, false, 0);
    expect(slideRenderAvailable(LOCAL, { fetchImpl: f.impl, now: () => DOWN_TTL_MS - 1 })).toBe(
      false
    );
    expect(f.calls).toEqual([]);
  });
});
