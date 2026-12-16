/**
 * Editing on the slide, the API's side: the renderer's boxes read as an answer from outside (readSlideBoxes), kept per
 * page content (boxesFor), and asked for with the renderer's auth and retry (measureSlides). A renderer that is down,
 * busy past its retries, or from before /measure (404) gives null, so the editor falls back to its list. Fake fetch.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SlideBoxes } from "@simplesurface/shared";
import { boxesFor, pageKey, readSlideBoxes, resetSlideBoxes } from "../slide-boxes.js";
import { measureSlides } from "../slide-render.js";

const rect = { x: 64, y: 80, w: 500, h: 40 };
const font = {
  size: 40,
  lineHeight: 48,
  align: "left",
  color: "rgb(20, 30, 40)",
  bg: null,
  family: '"Geist", Arial, sans-serif',
  weight: 600,
  italic: false,
  letterSpacing: 0,
  transform: "none",
};
const good = (): SlideBoxes =>
  structuredClone({
    runs: [
      {
        k: 0,
        title: true,
        segs: ["Costs fell ", ""],
        figs: ["40%"],
        box: rect,
        lines: [rect],
        segLines: [[rect], []],
        font,
      },
    ],
    figs: [
      {
        k: 0,
        i: 0,
        text: "40%",
        box: { x: 400, y: 80, w: 60, h: 40 },
        lines: [{ x: 400, y: 80, w: 60, h: 40 }],
      },
    ],
    charts: [{ box: { x: 64, y: 300, w: 600, h: 300 } }],
  }) as unknown as SlideBoxes;

describe("readSlideBoxes: the renderer's answer, checked", () => {
  it("keeps a well-formed answer as it is", () => {
    expect(readSlideBoxes(good())).toEqual(good());
  });

  it("refuses anything else: a colour that is not rgb(), a number off the page, a run out of place, a figure that is not the run's", () => {
    const bad: ((b: SlideBoxes) => unknown)[] = [
      (b) => ((b.runs[0]!.font.color = "url(x)"), b),
      (b) => ((b.runs[0]!.font.bg = "red;background:url(x)"), b),
      (b) => ((b.runs[0]!.box.x = Number.POSITIVE_INFINITY), b),
      (b) => ((b.runs[0]!.box.y = 99_999), b),
      (b) => ((b.runs[0]!.k = 3), b),
      (b) => ((b.runs[0]!.font.align = "evil" as never), b),
      (b) => ((b.runs[0]!.segLines = [[rect]]), b),
      (b) => ((b.figs[0]!.text = "41%"), b),
      (b) => ((b.figs[0]!.k = 5), b),
      (b) => ((b.figs[0]!.lines = [{ x: "1" } as never]), b),
      (b) => ({ ...b, charts: [{ box: "x" }] }),
      () => null,
      () => ({ runs: "x" }),
    ];
    for (const f of bad) expect(readSlideBoxes(f(good()))).toBeNull();
  });

  it("keeps each stretch's marks (a bold or emphasised range, as drawn) and refuses marks that are not the renderer's", () => {
    const withMarks = () => {
      const b = good();
      b.runs[0]!.marks = [
        [{ from: 0, to: 5, weight: 700, italic: false, color: "rgb(200, 80, 0)" }],
        [],
      ];
      return b;
    };
    expect(readSlideBoxes(withMarks())).toEqual(withMarks());
    // A renderer from before marks: none, and the answer still stands.
    expect(readSlideBoxes(good())!.runs[0]!.marks).toBeUndefined();
    const bad: ((b: SlideBoxes) => unknown)[] = [
      (b) => ((b.runs[0]!.marks![0]![0]!.color = "red;x:url(y)"), b),
      (b) => ((b.runs[0]!.marks![0]![0]!.to = 99), b),
      (b) => ((b.runs[0]!.marks![0]![0]!.from = 5), b),
      (b) => ((b.runs[0]!.marks = [[]]), b),
      (b) => ((b.runs[0]!.marks![0]![0]!.weight = 5000), b),
      (b) => (
        b.runs[0]!.marks![0]!.push({
          from: 2,
          to: 4,
          weight: 700,
          italic: false,
          color: "rgb(1, 2, 3)",
        }),
        b
      ),
    ];
    for (const f of bad) expect(readSlideBoxes(f(withMarks()))).toBeNull();
  });

  it("does not copy a font family that is not plain names", () => {
    const b = good();
    b.runs[0]!.font.family = "x; } body { background: url(evil)";
    expect(readSlideBoxes(b)!.runs[0]!.font.family).toBe("sans-serif");
  });
});

describe("boxesFor: kept per page content", () => {
  afterEach(() => resetSlideBoxes());

  it("measures a page once; the same page again, or at the same time, asks nothing more", async () => {
    const measure = vi.fn(async () => [good()]);
    const [a, b] = await Promise.all([
      boxesFor("css", "<p>1</p>", measure),
      boxesFor("css", "<p>1</p>", measure),
    ]);
    expect(a).toEqual(good());
    expect(b).toEqual(good());
    expect(await boxesFor("css", "<p>1</p>", measure)).toEqual(good());
    expect(measure).toHaveBeenCalledTimes(1);
    // Other words are another page.
    await boxesFor("css", "<p>2</p>", measure);
    expect(measure).toHaveBeenCalledTimes(2);
    expect(pageKey("a", "b")).not.toBe(pageKey("ab", ""));
  });

  it("keeps nothing when the renderer gives nothing, so the next open asks again", async () => {
    const measure = vi.fn(async () => null);
    expect(await boxesFor("css", "<p>1</p>", measure)).toBeNull();
    expect(await boxesFor("css", "<p>1</p>", measure)).toBeNull();
    expect(measure).toHaveBeenCalledTimes(2);
    const throws = vi.fn(async () => {
      throw new Error("down");
    });
    expect(await boxesFor("css", "<p>3</p>", throws)).toBeNull();
  });
});

describe("measureSlides: the renderer's POST /measure", () => {
  const CLOUD = {
    SLIDE_RENDER_URL: "https://slide-render.example.run.app",
    K_SERVICE: "api",
  } as NodeJS.ProcessEnv;
  const deck = { css: "body{}", slides: [{ html: "<p>1</p>" }] };

  function fake(answer: (n: number) => Response) {
    const calls: { url: string; auth?: string }[] = [];
    let n = 0;
    const impl = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("metadata")) return new Response("tok\n", { status: 200 });
      calls.push({ url, auth: (init?.headers as Record<string, string>)?.Authorization });
      return answer(n++);
    }) as typeof fetch;
    return { impl, calls };
  }

  it("is off (null) without SLIDE_RENDER_URL", async () => {
    expect(await measureSlides(deck, { env: {} as NodeJS.ProcessEnv })).toBeNull();
  });

  it("asks /measure with the service's ID token and returns each page's boxes", async () => {
    const f = fake(() => Response.json({ slides: [{ n: 1, boxes: good() }] }));
    expect(await measureSlides(deck, { env: CLOUD, fetchImpl: f.impl })).toEqual([good()]);
    expect(f.calls).toEqual([
      { url: "https://slide-render.example.run.app/measure", auth: "Bearer tok" },
    ]);
  });

  it("asks a busy renderer again, then counts it as down", async () => {
    const f = fake((n) =>
      n < 2
        ? new Response("", { status: 429 })
        : Response.json({ slides: [{ n: 1, boxes: good() }] })
    );
    expect(await measureSlides(deck, { env: CLOUD, fetchImpl: f.impl, retryMs: [0, 0] })).toEqual([
      good(),
    ]);
    const busy = fake(() => new Response("", { status: 503 }));
    expect(
      await measureSlides(deck, { env: CLOUD, fetchImpl: busy.impl, retryMs: [0, 0] })
    ).toBeNull();
    expect(busy.calls).toHaveLength(3);
  });

  it("a renderer from before /measure (404), a malformed answer, or no answer at all is null", async () => {
    for (const answer of [
      () => new Response("not found", { status: 404 }),
      () =>
        Response.json({ slides: [{ n: 1, boxes: { runs: [{ k: 9 }], figs: [], charts: [] } }] }),
      () => Response.json({ slides: [{ n: 2, boxes: good() }] }),
      () => Response.json({ slides: [] }),
    ]) {
      expect(await measureSlides(deck, { env: CLOUD, fetchImpl: fake(answer).impl })).toBeNull();
    }
    const down = (async (input: string | URL) => {
      if (String(input).includes("metadata")) return new Response("tok", { status: 200 });
      throw new Error("ECONNREFUSED");
    }) as typeof fetch;
    expect(await measureSlides(deck, { env: CLOUD, fetchImpl: down })).toBeNull();
  });
});
