/**
 * Editing on the slide (phase 1b), in a real browser: SECURITY-FRAME.md's hostile page with the overlay editor active.
 * A local check, run on demand like frame-edit.chromium.test.ts (SIMPLESLIDES_CHROMIUM=1; SIMPLESLIDES_ENGINE=firefox or
 * webkit for the others); CI has no browser for unit tests. The findings are written up in SECURITY-FRAME.md.
 *
 * The app's page is served from a real http origin with a cookie and a storage sentinel. It mounts the real components
 * (SlideFrame and SlideOverlay, bundled for the browser with esbuild): the slide in its fully sandboxed frame, the
 * page hostile on purpose and never sanitised, and the overlay laid over it with a click target over every link, the
 * form's button, the figure and the chart. A user's clicks, typing and paste then go where a user's would.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SlideBoxes, SlideRect } from "@simplesurface/shared";

const ON = process.env.SIMPLESLIDES_CHROMIUM === "1";
const ENGINE =
  (["firefox", "webkit"] as const).find((e) => e === process.env.SIMPLESLIDES_ENGINE) ?? "chromium";

/** The same hostile page as frame-edit.chromium.test.ts: every way HTML could act, each leaving a trace if it did. */
const hostile = (port: number) =>
  [
    `<script>parent.document.title="pwned-script";fetch("/x-script?"+document.cookie)</script>`,
    `<img src="/x-img" onerror="parent.document.title='pwned-onerror'">`,
    `<svg onload="parent.document.title='pwned-svg'"><circle r="1"/></svg>`,
    `<h1 class="ss-title">Prices fell <span class="fig" data-fig="A1:n2">40%</span></h1>`,
    `<p id="p" data-part="b1">Costs fell <span class="fig" data-fig="A1:n3">12%</span> a year.</p>`,
    `<div data-chart="c1" id="chart" style="width:300px;height:80px"><svg><text>2024</text></svg></div>`,
    `<a id="top" href="/x-top" target="_top">top</a>`,
    `<a id="self" href="/x-self">self</a>`,
    `<a id="js" href="javascript:parent.document.title='pwned-js'">js</a>`,
    `<a id="win" href="/x-popup" target="_blank">popup</a>`,
    `<form id="f" action="/x-form" method="post"><input name="q" value="1"><button id="btn" type="submit">go</button></form>`,
    `<meta http-equiv="refresh" content="1;url=/x-refresh">`,
    `<iframe src="/x-iframe"></iframe>`,
    `<object data="/x-object"></object>`,
    `<embed src="/x-embed">`,
    `<link rel="stylesheet" href="/x-link">`,
    `<style>@import url(/x-import); .bg{background:url(/x-bg)} @font-face{font-family:z;src:url(/x-font)}</style>`,
    `<div class="bg" style="font-family:z">bg</div>`,
    `<base href="http://127.0.0.1:${port}/x-base/">`,
    `<video src="/x-video" autoplay></video><audio src="/x-audio" autoplay></audio>`,
    `<input id="auto" autofocus onfocus="parent.document.title='pwned-focus'">`,
  ].join("\n");

/** The browser bundle: the real SlideFrame and SlideOverlay, and a stand-in for useHandWords that records typing. */
const ENTRY = `
import { createElement as h, useState } from "react";
import { createRoot } from "react-dom/client";
import { createPortal } from "react-dom";
import { SlideFrame } from "./slide-frame";
import { SlideOverlay } from "./slide-overlay";
window.__typed = [];
function App({ html, boxes }) {
  const [layer, setLayer] = useState(null);
  const [drafts, setDrafts] = useState({});
  const segs = (k) => drafts[k] ?? boxes.runs.find((r) => r.k === k)?.segs ?? null;
  const words = {
    wordsOf: segs,
    type: (k, i, v) => {
      const now = [...segs(k)];
      now[i] = v;
      window.__typed.push(v);
      setDrafts((d) => ({ ...d, [k]: now }));
    },
    setRun: (k, now) => setDrafts((d) => ({ ...d, [k]: now })),
  };
  return h("div", { style: { padding: "24px" } },
    h(SlideFrame, { deck: { css: "body{margin:0;font:20px/1.4 sans-serif}" }, slide: { html }, width: 1280, title: "Slide", layer: setLayer }),
    layer ? createPortal(h(SlideOverlay, { boxes, words, typed: [], width: 1280, t: (id) => id }), layer) : null);
}
let root;
window.__mount = (html, boxes) => {
  root ??= createRoot(document.getElementById("host"));
  root.render(h(App, { html, boxes }));
};
`;

async function bundle(): Promise<string> {
  // esbuild as vitest's own vite carries it: a local, on-demand check adds no dependency.
  const here = createRequire(import.meta.url);
  const fromVite = createRequire(
    createRequire(here.resolve("vitest/package.json")).resolve("vite/package.json")
  );
  const esbuild = (await import(pathToFileURL(fromVite.resolve("esbuild")).href)) as {
    build: (o: Record<string, unknown>) => Promise<{ outputFiles: { text: string }[] }>;
  };
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const out = await esbuild.build({
    stdin: { contents: ENTRY, resolveDir: dir, loader: "jsx" },
    bundle: true,
    write: false,
    format: "iife",
    jsx: "automatic",
    alias: { "@": path.resolve(dir, "../..") },
    banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "silent",
  });
  return out.outputFiles[0]!.text;
}

describe.runIf(ON)(`editing on the slide: the overlay over the hostile page in ${ENGINE}`, () => {
  let server: Server;
  let base: string;
  let js: string;
  const hits: string[] = [];

  beforeAll(async () => {
    js = await bundle();
    server = createServer((req, res) => {
      hits.push(req.url ?? "");
      if (req.url === "/")
        res
          .writeHead(200, {
            "content-type": "text/html",
            "set-cookie": "sentinel=app-secret; Path=/",
          })
          .end(
            `<!doctype html><title>app</title><body style="margin:0"><script>localStorage.setItem("sentinel","app-secret")</script><div id="host"></div><script src="/app.js"></script></body>`
          );
      else if (req.url === "/app.js")
        res.writeHead(200, { "content-type": "text/javascript" }).end(js);
      else res.writeHead(200, { "content-type": "text/html" }).end(`<p>${req.url}</p>`);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 120_000);
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const arrived = () => hits.filter((h) => h.includes("/x-")).map((h) => h.split("?")[0]!);

  it('clicks, typing and paste stay in the app\'s overlay: nothing in the slide runs, loads, submits, pops up or navigates; the frame stays sandbox=""', async () => {
    const engines = await import("@playwright/test");
    const browser = await engines[ENGINE].launch();
    try {
      const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
      const page = await context.newPage();
      const popups: string[] = [];
      context.on("page", (p) => popups.push(p.url()));
      await page.goto(`${base}/`);
      await page.waitForFunction(() => typeof (window as never)["__mount"] === "function");
      const port = Number(new URL(base).port);
      const html = hostile(port);
      const empty: SlideBoxes = { runs: [], figs: [], charts: [] };
      await page.evaluate(
        ([h, b]) =>
          (window as unknown as { __mount: (h: string, b: unknown) => void }).__mount(h!, b),
        [html, empty] as const
      );
      const layerEl = page.getByTestId("simpleslides-overlay-layer");
      await layerEl.waitFor();
      await page.waitForTimeout(800);
      hits.length = 0;

      // Where the page draws what a user might click: read by Playwright, as slide-render would measure it.
      const frame = page.frames().find((f) => f !== page.mainFrame())!;
      const layer = (await layerEl.boundingBox())!;
      const rectOf = async (sel: string): Promise<SlideRect> => {
        const b = (await frame.locator(sel).boundingBox())!;
        return { x: b.x - layer.x, y: b.y - layer.y, w: b.width, h: b.height };
      };
      const links = await Promise.all(["#top", "#js", "#win", "#btn", "#self"].map(rectOf));
      const fig = await rectOf("[data-fig='A1:n2']");
      const chart = await rectOf("#chart");
      const boxes: SlideBoxes = {
        runs: [
          {
            k: 0,
            title: true,
            segs: ["Prices fell ", ""],
            figs: ["40%"],
            box: { x: 0, y: 0, w: 420, h: 40 },
            lines: links,
            segLines: [links, []],
            font: {
              size: 20,
              lineHeight: 28,
              align: "left",
              color: "rgb(0, 0, 0)",
              bg: null,
              family: "sans-serif",
              weight: 400,
              italic: false,
              letterSpacing: 0,
              transform: "none",
            },
          },
        ],
        figs: [{ k: 0, i: 0, text: "40%", box: fig, lines: [fig] }],
        charts: [{ box: chart }],
      };
      await page.evaluate(
        ([h, b]) =>
          (window as unknown as { __mount: (h: string, b: unknown) => void }).__mount(h!, b),
        [html, boxes] as const
      );
      await page.getByTestId("simpleslides-overlay").waitFor();
      expect(await page.getByTestId("simpleslides-target").count()).toBe(5);

      // Playwright's own click aimed at the link inside the slide: its pointer lands where the link is drawn, which is
      // the overlay's (the frame takes no pointer events). Whether it reached the link is told by the server below.
      await frame
        .locator("#self")
        .click({ timeout: 1500 })
        .catch(() => undefined);

      // A user's clicks where every link, the button, the figure and the chart are drawn.
      const centre = (r: SlideRect) => [layer.x + r.x + r.w / 2, layer.y + r.y + r.h / 2] as const;
      for (const r of [...links, fig, chart]) await page.mouse.click(...centre(r));
      // The first opens the editor; type markup into it, then paste markup.
      await page.mouse.click(...centre(links[4]!));
      await page.getByTestId("simpleslides-run-editor").waitFor();
      await page.keyboard.type(`<img src="/x-typed" onerror="document.title='pwned-typed'">`);
      await page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        const dt = new DataTransfer();
        dt.setData("text/html", `<img src="/x-paste" onerror="document.title='pwned-paste'">`);
        dt.setData("text/plain", " pasted ");
        el.dispatchEvent(
          new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true })
        );
      });
      await page.waitForTimeout(1800);

      const typed = await page.evaluate(() => (window as unknown as { __typed: string[] }).__typed);
      // Typed markup is words in a plain-text box: no element, nothing loaded, nothing run.
      expect(typed.at(-1)).toContain(`<img src="/x-typed"`);
      const app = await page.evaluate(() => ({
        title: document.title,
        imgs: document.querySelectorAll("img").length,
        frames: [...document.querySelectorAll("iframe")].map((f) => ({
          sandbox: f.getAttribute("sandbox"),
          pe: f.style.pointerEvents,
          reach: (() => {
            try {
              return f.contentDocument === null ? "opaque" : "reachable";
            } catch {
              return "opaque";
            }
          })(),
        })),
        overlayInFrame: !!document
          .querySelector("iframe")
          ?.contains(document.querySelector("[data-testid=simpleslides-overlay]")),
      }));
      expect(app.title).toBe("app");
      expect(app.imgs).toBe(0);
      expect(app.frames).toEqual([{ sandbox: "", pe: "none", reach: "opaque" }]);
      expect(app.overlayInFrame).toBe(false);
      expect(page.url()).toBe(`${base}/`);
      expect(popups).toEqual([]);
      // Nothing reached the server: not even the frame navigating itself, which a click inside today's frame can do.
      expect(arrived()).toEqual([]);
      expect(hits.filter((h) => h.includes("app-secret"))).toEqual([]);
      console.log(
        `overlay (${ENGINE}):`,
        JSON.stringify({ arrived: arrived(), typed: typed.length })
      );
    } finally {
      await browser.close();
    }
  }, 120_000);

  it("control: the same click reaches the slide's link when the frame is made to take the pointer and no overlay covers it, so the check above can see a navigation", async () => {
    const engines = await import("@playwright/test");
    const browser = await engines[ENGINE].launch();
    try {
      const page = await (
        await browser.newContext({ viewport: { width: 1400, height: 900 } })
      ).newPage();
      await page.goto(`${base}/`);
      await page.waitForFunction(() => typeof (window as never)["__mount"] === "function");
      await page.evaluate(
        ([h]) =>
          (window as unknown as { __mount: (h: string, b: unknown) => void }).__mount(h!, {
            runs: [],
            figs: [],
            charts: [],
          }),
        [hostile(Number(new URL(base).port))] as const
      );
      await page.getByTestId("simpleslides-overlay-layer").waitFor();
      await page.waitForTimeout(800);
      // Not the product: the frame loosened by hand, for this control only.
      await page.evaluate(() => (document.querySelector("iframe")!.style.pointerEvents = "auto"));
      hits.length = 0;
      const frame = page.frames().find((f) => f !== page.mainFrame())!;
      const b = (await frame.locator("#self").boundingBox())!;
      await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
      await page.waitForTimeout(1500);
      expect(arrived()).toContain("/x-self");
    } finally {
      await browser.close();
    }
  }, 120_000);
});
