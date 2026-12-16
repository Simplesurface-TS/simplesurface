/**
 * The editing spike's frame, in a real browser (headless Chromium, Firefox or WebKit): what `sandbox="allow-same-origin"`
 * with no `allow-scripts` lets a page do, and whether the app can edit it from outside. A local check, run on demand
 * (SIMPLESLIDES_CHROMIUM=1, with Playwright's browser installed; SIMPLESLIDES_ENGINE=firefox or webkit for the others,
 * phase 1; SIMPLESLIDES_CHROME=<path> for a local Chrome): CI has no browser for unit tests. The findings are written up
 * in SECURITY-FRAME.md in the plan's folder.
 *
 * The page is hostile on purpose and never sanitised: every way HTML can run script, reach the network, navigate,
 * submit or pop a window. The app's page is served from a real http origin with a cookie and a storage sentinel, and
 * every request any frame makes is recorded.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Page } from "@playwright/test";
import { simpleSlideDoc } from "@simplesurface/shared";
import { wireEditFrame } from "../frame-edit";

const ON = process.env.SIMPLESLIDES_CHROMIUM === "1";
/** The engine: Chromium unless SIMPLESLIDES_ENGINE names Firefox or WebKit. */
const ENGINE =
  (["firefox", "webkit"] as const).find((e) => e === process.env.SIMPLESLIDES_ENGINE) ?? "chromium";
const LAUNCH = process.env.SIMPLESLIDES_CHROME
  ? { executablePath: process.env.SIMPLESLIDES_CHROME }
  : {};

/** Every way a page could act, none of it sanitised. Each would leave a trace: a request to /x-…, or the app's title. */
const hostile = (port: number) =>
  [
    `<script>parent.document.title="pwned-script";fetch("/x-script?"+document.cookie)</script>`,
    `<img src="/x-img" onerror="parent.document.title='pwned-onerror'">`,
    `<svg onload="parent.document.title='pwned-svg'"><circle r="1"/></svg>`,
    `<h1 class="ss-title">Prices fell <span class="fig" data-fig="A1:n2">40%</span></h1>`,
    `<p id="p" data-part="b1">Costs fell <span class="fig" data-fig="A1:n3">12%</span> a year.</p>`,
    `<div data-chart="c1" id="chart"><svg><text>2024</text></svg></div>`,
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

describe.runIf(ON)(
  `the editing spike's frame in ${ENGINE} (local, SIMPLESLIDES_CHROMIUM=1)`,
  () => {
    let server: Server;
    let base: string;
    const hits: string[] = [];

    beforeAll(async () => {
      server = createServer((req, res) => {
        hits.push(req.url ?? "");
        if (req.url === "/")
          res
            .writeHead(200, {
              "content-type": "text/html",
              "set-cookie": "sentinel=app-secret; Path=/",
            })
            .end(
              `<!doctype html><title>app</title><body><script>localStorage.setItem("sentinel","app-secret")</script><div id="host"></div></body>`
            );
        else res.writeHead(200, { "content-type": "text/html" }).end(`<p>${req.url}</p>`);
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(() => new Promise<void>((r) => server.close(() => r())));

    /** The app's page with the slide in a frame sandboxed as `sandbox`, wired for editing when asked. */
    async function open(sandbox: string, wired: boolean) {
      const engines = await import("@playwright/test");
      const browser = await engines[ENGINE].launch(ENGINE === "chromium" ? LAUNCH : {});
      const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
      const page = await context.newPage();
      const requests: string[] = [];
      const popups: string[] = [];
      context.on("request", (r) => requests.push(r.url()));
      context.on("page", (p) => popups.push(p.url()));
      hits.length = 0;
      await page.goto(`${base}/`);
      const port = Number(new URL(base).port);
      await page.evaluate(
        ([doc, sb]) =>
          new Promise<void>((resolve) => {
            const f = document.createElement("iframe");
            f.setAttribute("sandbox", sb!);
            f.style.width = "1280px";
            f.style.height = "720px";
            f.addEventListener("load", () => resolve(), { once: true });
            f.srcdoc = doc!;
            document.getElementById("host")!.appendChild(f);
          }),
        [simpleSlideDoc({ css: "body{margin:0}" }, { html: hostile(port) }), sandbox]
      );
      if (wired) {
        // Through evaluate, not a script tag: Firefox reports the frame's CSP blocks (the hostile page's media) as an
        // error on the next script tag it adds.
        await page.evaluate((src) => {
          (window as unknown as { __wire: unknown }).__wire = (0, eval)(`(${src})`);
        }, wireEditFrame.toString());
        await page.evaluate(() => {
          const w = window as unknown as {
            __wire: typeof wireEditFrame;
            __selected: string[];
            __words: string[];
          };
          w.__selected = [];
          w.__words = [];
          const d = document.querySelector("iframe")!.contentDocument!;
          w.__wire(d, {
            select: (p) => w.__selected.push(`${p.kind}:${p.key}`),
            words: (p) => w.__words.push(`${p.key}=${p.text}`),
          });
        });
      }
      return { browser, page, requests, popups };
    }

    /** Every link and the form's button pressed, then time for any navigation, refresh or load to happen. */
    async function pressEverything(page: Page) {
      const frame = page.frameLocator("iframe");
      for (const id of ["#top", "#js", "#win", "#btn", "#self"])
        await frame
          .locator(id)
          .click({ timeout: 2000 })
          .catch(() => undefined);
      await page.waitForTimeout(1800);
    }

    /**
     * What reached the app's server: the only proof a request left the page. (The browser's own request log also lists
     * requests its CSP blocked before they left, so it is recorded for the write-up, never asserted on.)
     */
    const arrived = () => hits.filter((h) => h.includes("/x-")).map((h) => h.split("?")[0]!);
    const tried = (requests: readonly string[]) =>
      requests.filter((u) => u.includes("/x-")).map((u) => new URL(u).pathname);

    it("fully sandboxed (today's frame): nothing runs and nothing loads; a same-frame link click is the one navigation", async () => {
      const { browser, page, requests, popups } = await open("", false);
      try {
        await pressEverything(page);
        expect(await page.title()).toBe("app");
        expect(page.url()).toBe(`${base}/`);
        expect(popups).toEqual([]);
        // The one thing that left: the frame navigating itself to a plain link (no sandbox flag stops that). The
        // sanitiser keeps no link, and the wired frame stops every click (the third test).
        expect(arrived()).toEqual(["/x-self"]);
        // Recorded for the write-up: what a hostile page managed with no sanitiser in front of it.
        console.log("sandbox='':", JSON.stringify({ arrived: arrived(), tried: tried(requests) }));
      } finally {
        await browser.close();
      }
    }, 60_000);

    it("allow-same-origin, no scripts, not wired: no script runs, nothing reaches the app's origin, no form, pop-up or top navigation", async () => {
      const { browser, page, requests, popups } = await open("allow-same-origin", false);
      try {
        await pressEverything(page);
        // No script ran: the app's title, its cookie and its storage are as they were; nothing was fetched with them.
        expect(await page.title()).toBe("app");
        expect(page.url()).toBe(`${base}/`);
        expect(popups).toEqual([]);
        const t = arrived();
        // As fully sandboxed: a plain link navigates the frame itself, and nothing else leaves.
        expect(t).toEqual(["/x-self"]);
        expect(t.filter((p) => /x-(script|top|form|popup|refresh)/.test(p))).toEqual([]);
        // CSP: no subresource of any kind.
        expect(
          t.filter((p) => /x-(img|iframe|object|embed|link|import|bg|font|video|audio)/.test(p))
        ).toEqual([]);
        expect(hits.filter((h) => h.includes("sentinel") || h.includes("app-secret"))).toEqual([]);
        console.log("allow-same-origin:", JSON.stringify({ arrived: t, tried: tried(requests) }));
      } finally {
        await browser.close();
      }
    }, 60_000);

    it("allow-same-origin, wired: the app's listeners run, clicks select and never navigate, words type, figures stay locked, paste is plain text", async () => {
      const { browser, page, requests, popups } = await open("allow-same-origin", true);
      try {
        await pressEverything(page);
        expect(arrived()).toEqual([]);
        expect(popups).toEqual([]);
        expect(await page.title()).toBe("app");
        const frame = page.frameLocator("iframe");
        await frame.locator("[data-fig='A1:n3']").click();
        await frame.locator("#chart").click({ force: true });
        await frame.locator("h1.ss-title").click();
        const selected = await page.evaluate(
          () => (window as unknown as { __selected: string[] }).__selected
        );
        expect(selected).toContain("figure:fig:A1:n3");
        expect(selected).toContain("chart:chart:c1");
        expect(selected).toContain("title:t");

        // Typing: into the sentence's words, never into its figure.
        await frame.locator("#p").click({ position: { x: 4, y: 8 } });
        await page.keyboard.press("Home");
        await page.keyboard.type("Unit ");
        await page.keyboard.press("Enter");
        const p = await frame.locator("#p").evaluate((el) => ({
          text: el.textContent,
          fig: el.querySelector("[data-fig]")!.textContent,
          tags: el.innerHTML.match(/<[a-z]+/g),
        }));
        expect(p.text!.startsWith("Unit Costs fell")).toBe(true);
        expect(p.fig).toBe("12%");
        expect(p.tags).toEqual(["<span"]);
        const words = await page.evaluate(
          () => (window as unknown as { __words: string[] }).__words
        );
        expect(words.at(-1)).toBe("b1=Unit Costs fell 12% a year.");

        // A paste of markup from the clipboard: plain text only, nothing loads.
        await frame.locator("#p").evaluate((el) => {
          const dt = new DataTransfer();
          dt.setData(
            "text/html",
            `<img src="/x-paste" onerror="parent.document.title='pwned-paste'">`
          );
          dt.setData("text/plain", " pasted ");
          el.dispatchEvent(
            new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true })
          );
        });
        await page.waitForTimeout(300);
        const after = await frame.locator("#p").evaluate((el) => el.innerHTML);
        expect(after).not.toContain("<img");
        expect(after).toContain("pasted");
        expect(arrived()).toEqual([]);
        expect(await page.title()).toBe("app");
        console.log("wired:", JSON.stringify({ tried: tried(requests) }));
      } finally {
        await browser.close();
      }
    }, 60_000);
  }
);
