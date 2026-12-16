/**
 * The HTTP surface and the request bounds, with a stub renderer: these run everywhere, browser or not. A refused
 * request never reaches the renderer.
 */
import type { AddressInfo } from "node:net";
import type http from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../app.js";
import { Busy, type Renderer } from "../render.js";
import {
  MAX_BODY_BYTES,
  MAX_CSS_CHARS,
  MAX_SLIDES,
  MAX_SLIDE_HTML_CHARS,
  parseRenderRequest,
} from "../request.js";

describe("parseRenderRequest", () => {
  const slide = { html: "<p>hi</p>" };

  it("keeps css and each page's html, dropping anything else", () => {
    const r = parseRenderRequest({ css: "p{}", slides: [{ ...slide, id: "p1", refs: [] }], x: 1 });
    expect(r).toEqual({ ok: true, req: { css: "p{}", slides: [slide] } });
  });

  it("keeps icons: true (POST /layout, W2-B), and nothing else under that name", () => {
    expect(parseRenderRequest({ css: "", slides: [slide], icons: true })).toEqual({
      ok: true,
      req: { css: "", slides: [slide], icons: true },
    });
    expect(parseRenderRequest({ css: "", slides: [slide], icons: "yes" })).toEqual({
      ok: true,
      req: { css: "", slides: [slide] },
    });
  });

  it(`refuses more than ${MAX_SLIDES} slides as too large`, () => {
    const r = parseRenderRequest({ css: "", slides: Array(MAX_SLIDES + 1).fill(slide) });
    expect(r).toMatchObject({ ok: false, tooLarge: true });
    expect(parseRenderRequest({ css: "", slides: Array(MAX_SLIDES).fill(slide) }).ok).toBe(true);
  });

  it("refuses an oversized stylesheet or page as too large", () => {
    expect(
      parseRenderRequest({ css: "a".repeat(MAX_CSS_CHARS + 1), slides: [slide] })
    ).toMatchObject({ ok: false, tooLarge: true });
    expect(
      parseRenderRequest({
        css: "",
        slides: [slide, { html: "a".repeat(MAX_SLIDE_HTML_CHARS + 1) }],
      })
    ).toMatchObject({ ok: false, tooLarge: true, error: expect.stringContaining("slide 2") });
  });

  it("refuses malformed bodies", () => {
    for (const body of [
      null,
      [],
      "x",
      { slides: [slide] },
      { css: "", slides: "x" },
      { css: "", slides: [] },
      { css: "", slides: [{ html: 3 }] },
      { css: "", slides: [null] },
    ]) {
      expect(parseRenderRequest(body)).toMatchObject({ ok: false, tooLarge: false });
    }
  });
});

describe("the HTTP surface", () => {
  const render = vi.fn(async (req: { slides: unknown[] }) =>
    req.slides.map((_, i) => ({ n: i + 1, png: Buffer.from(`png${i + 1}`) }))
  );
  const measure = vi.fn(async (req: { slides: unknown[] }) =>
    req.slides.map((_, i) => ({ n: i + 1, boxes: { runs: [], figs: [], charts: [{ box: i }] } }))
  );
  const pdf = vi.fn(async (req: { slides: unknown[] }) =>
    req.slides.map((_, i) => ({ n: i + 1, pdf: Buffer.from(`%PDF page ${i + 1}`) }))
  );
  const stub = {
    render,
    measure,
    pdf,
    load: () => ({ active: 0, waiting: 0 }),
  } as unknown as Renderer;
  let server: http.Server;
  let base: string;

  beforeAll(async () => {
    server = createApp(stub, () => undefined);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const post = (body: string) =>
    fetch(`${base}/render`, {
      method: "POST",
      body,
      headers: { "content-type": "application/json" },
    });

  it("answers the health check on /health and /healthz", async () => {
    for (const p of ["/health", "/healthz"]) {
      const res = await fetch(base + p);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ ok: true });
    }
  });

  it("draws every page and returns them in order as base64 PNGs", async () => {
    const res = await post(JSON.stringify({ css: "", slides: [{ html: "a" }, { html: "b" }] }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { slides: { n: number; png: string }[] };
    expect(body.slides.map((s) => s.n)).toEqual([1, 2]);
    expect(Buffer.from(body.slides[1]!.png, "base64").toString()).toBe("png2");
  });

  it("refuses too many slides with 413, before drawing anything", async () => {
    render.mockClear();
    const res = await post(
      JSON.stringify({ css: "", slides: Array(MAX_SLIDES + 1).fill({ html: "a" }) })
    );
    expect(res.status).toBe(413);
    expect(render).not.toHaveBeenCalled();
  });

  it("refuses a body over the byte bound with 413", async () => {
    render.mockClear();
    const res = await post("x".repeat(MAX_BODY_BYTES + 1));
    expect(res.status).toBe(413);
    expect(render).not.toHaveBeenCalled();
  });

  it("refuses non-JSON with 400, other methods with 405 and other paths with 404", async () => {
    expect((await post("{nope")).status).toBe(400);
    expect((await fetch(`${base}/render`)).status).toBe(405);
    expect((await fetch(`${base}/other`)).status).toBe(404);
  });

  it("answers 429 when the renderer is busy and 500 when drawing fails", async () => {
    render.mockRejectedValueOnce(new Busy("busy"));
    expect((await post(JSON.stringify({ css: "", slides: [{ html: "a" }] }))).status).toBe(429);
    render.mockRejectedValueOnce(new Error("browser crashed"));
    const res = await post(JSON.stringify({ css: "", slides: [{ html: "a" }] }));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("crashed");
  });

  it("measures every page on POST /measure, with the same bounds as /render", async () => {
    const at = (body: string) =>
      fetch(`${base}/measure`, {
        method: "POST",
        body,
        headers: { "content-type": "application/json" },
      });
    const res = await at(JSON.stringify({ css: "", slides: [{ html: "a" }, { html: "b" }] }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { slides: { n: number; boxes: unknown }[] };
    expect(body.slides).toEqual([
      { n: 1, boxes: { runs: [], figs: [], charts: [{ box: 0 }] } },
      { n: 2, boxes: { runs: [], figs: [], charts: [{ box: 1 }] } },
    ]);
    measure.mockClear();
    const big = await at(
      JSON.stringify({ css: "", slides: Array(MAX_SLIDES + 1).fill({ html: "a" }) })
    );
    expect(big.status).toBe(413);
    expect((await fetch(`${base}/measure`)).status).toBe(405);
    measure.mockRejectedValueOnce(new Busy("busy"));
    expect((await at(JSON.stringify({ css: "", slides: [{ html: "a" }] }))).status).toBe(429);
    expect(measure).toHaveBeenCalledTimes(1);
  });

  it("prints every page on POST /pdf as base64 one-page PDFs, with the same bounds as /render", async () => {
    const at = (body: string) =>
      fetch(`${base}/pdf`, {
        method: "POST",
        body,
        headers: { "content-type": "application/json" },
      });
    const res = await at(JSON.stringify({ css: "", slides: [{ html: "a" }, { html: "b" }] }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { slides: { n: number; pdf: string }[] };
    expect(body.slides.map((s) => s.n)).toEqual([1, 2]);
    expect(Buffer.from(body.slides[1]!.pdf, "base64").toString()).toBe("%PDF page 2");
    pdf.mockClear();
    const big = await at(
      JSON.stringify({ css: "", slides: Array(MAX_SLIDES + 1).fill({ html: "a" }) })
    );
    expect(big.status).toBe(413);
    expect(pdf).not.toHaveBeenCalled();
    expect((await fetch(`${base}/pdf`)).status).toBe(405);
    pdf.mockRejectedValueOnce(new Busy("busy"));
    expect((await at(JSON.stringify({ css: "", slides: [{ html: "a" }] }))).status).toBe(429);
    pdf.mockRejectedValueOnce(new Error("printing crashed"));
    const failed = await at(JSON.stringify({ css: "", slides: [{ html: "a" }] }));
    expect(failed.status).toBe(500);
    expect(JSON.stringify(await failed.json())).not.toContain("crashed");
  });
});
