/**
 * Draws simpleslides pages as PNGs (and, for the deck's PDF download, as one-page PDFs), exactly as the viewer's frame
 * shows them: each page is the shared simpleSlideDoc
 * (its CSP allows no script, no network and no form) at 1280x720, drawn once the page and its fonts have loaded.
 * Lifted from the loop prototype's renderDeck.
 *
 * One browser per process, launched on first use and reused; a fresh context for every request, so nothing (cache,
 * storage) passes from one deck to the next. Page JavaScript is off in the context, on top of the page's own CSP, and
 * the context is offline. Nothing here bypasses the CSP or adds a script to the page.
 */
import fs from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import {
  SIMPLESLIDES_PAGE,
  simpleSlideDoc,
  type SlideBoxes,
  type DrawnPage,
} from "@simplesurface/shared";
import { DUMP_PAGE, boxesOf, type PageDump } from "./measure.js";
import { LAYOUT_PAGE, LAYOUT_PAGE_ICONS, layoutOf, type RawLayout } from "./layout.js";
import type { RenderRequest } from "./request.js";

/** Where a page may take this long to load before the request fails. */
const PAGE_TIMEOUT_MS = 20_000;

/**
 * The Chromium to drive: CHROMIUM_PATH, else Debian's /usr/bin/chromium (the image), else a local Chrome or a
 * Playwright download for development. Null when there is none (the drawing tests then skip).
 */
export function findChromium(env: NodeJS.ProcessEnv = process.env): string | null {
  const local = env.LOCALAPPDATA ?? "";
  const candidates = [
    env.CHROMIUM_PATH,
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    local && `${local}/ms-playwright`,
    `${local}/Google/Chrome/Application/chrome.exe`,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
  ];
  for (const c of candidates) {
    if (!c) continue;
    if (c.endsWith("ms-playwright")) {
      const found = playwrightDownload(c);
      if (found) return found;
      continue;
    }
    if (fs.existsSync(c)) return c;
  }
  return null;
}

/** A Chromium that `playwright install` put under dir (newest first), for local runs on Windows. */
function playwrightDownload(dir: string): string | null {
  if (!fs.existsSync(dir)) return null;
  const builds = fs
    .readdirSync(dir)
    .filter((d) => /^chromium-\d+$/.test(d))
    .sort()
    .reverse();
  for (const b of builds) {
    for (const sub of ["chrome-win64/chrome.exe", "chrome-win/chrome.exe", "chrome-linux/chrome"]) {
      const p = `${dir}/${b}/${sub}`;
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

/** Too many requests at once: the server answers 429 and the caller retries later. */
export class Busy extends Error {}

type RenderedPage = { n: number; png: Buffer };
type MeasuredPage = { n: number; boxes: SlideBoxes };
type PrintedPage = { n: number; pdf: Buffer };
type LaidOutPage = { n: number; layout: DrawnPage };

/**
 * A printed page's size: the drawn page's, in CSS pixels (1280x720 px = 13.333 x 7.5 in, PowerPoint's 16:9), so each
 * slide is exactly one PDF page laid out at the viewer's width.
 */
const PDF_PAGE = { width: `${SIMPLESLIDES_PAGE.w}px`, height: `${SIMPLESLIDES_PAGE.h}px` } as const;

type RendererOptions = {
  executablePath: string;
  /** Requests drawn at the same time; the rest wait. */
  maxActive?: number;
  /** Requests that may wait; past this a request is refused as Busy. */
  maxWaiting?: number;
  /**
   * Chromium's own sandbox off. The image runs as a non-root user on Cloud Run's gVisor, where Chromium cannot set up
   * its sandbox. What stands in for it: page JavaScript off, a CSP with no script and no network, an offline
   * context, and a service with no outbound network and a service account with no roles.
   */
  noSandbox?: boolean;
};

export class Renderer {
  private browser: Promise<Browser> | null = null;
  private active = 0;
  private readonly waiting: (() => void)[] = [];
  private readonly maxActive: number;
  private readonly maxWaiting: number;

  constructor(private readonly opts: RendererOptions) {
    this.maxActive = opts.maxActive ?? 2;
    this.maxWaiting = opts.maxWaiting ?? 8;
  }

  /** The shared browser, launched (again, if it went away) on demand. */
  private getBrowser(): Promise<Browser> {
    if (!this.browser) {
      const launching = chromium
        .launch({
          executablePath: this.opts.executablePath,
          headless: true,
          chromiumSandbox: !this.opts.noSandbox,
          args: ["--disable-dev-shm-usage", "--disable-gpu", "--hide-scrollbars"],
        })
        .then((b) => {
          b.on("disconnected", () => {
            if (this.browser === launching) this.browser = null;
          });
          return b;
        });
      launching.catch(() => {
        if (this.browser === launching) this.browser = null;
      });
      this.browser = launching;
    }
    return this.browser;
  }

  private async slot(): Promise<void> {
    if (this.active < this.maxActive) {
      this.active++;
      return;
    }
    if (this.waiting.length >= this.maxWaiting) throw new Busy("the renderer is busy");
    // The slot passes straight from the request that frees it, so `active` never dips.
    await new Promise<void>((resolve) => this.waiting.push(resolve));
  }

  private release(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.active--;
  }

  /**
   * Each page of the request drawn in turn, exactly as the viewer's frame draws it, and `each` called on it once its
   * fonts have loaded. One slot, one fresh context (JavaScript off, offline, no service workers) for the request.
   */
  private async eachPage<T>(
    req: RenderRequest,
    each: (page: Page, n: number) => Promise<T>
  ): Promise<T[]> {
    await this.slot();
    try {
      const browser = await this.getBrowser();
      const context = await browser.newContext({
        viewport: { width: SIMPLESLIDES_PAGE.w, height: SIMPLESLIDES_PAGE.h },
        deviceScaleFactor: 1,
        javaScriptEnabled: false,
        offline: true,
        serviceWorkers: "block",
      });
      try {
        const page = await context.newPage();
        // The screen's styles, never print's: a printed page (pdf) looks exactly like the drawn one.
        await page.emulateMedia({ media: "screen" });
        const out: T[] = [];
        for (let i = 0; i < req.slides.length; i++) {
          await page.setContent(simpleSlideDoc({ css: req.css }, req.slides[i]!), {
            waitUntil: "load",
            timeout: PAGE_TIMEOUT_MS,
          });
          // Runs in Playwright's own evaluation, not as a page script: the page's JavaScript stays off.
          await page.evaluate(() => document.fonts.ready.then(() => undefined));
          out.push(await each(page, i + 1));
        }
        return out;
      } finally {
        await context.close().catch(() => undefined);
      }
    } finally {
      this.release();
    }
  }

  /** Every page of the request, in order, as { n (1-based), png }. */
  render(req: RenderRequest): Promise<RenderedPage[]> {
    return this.eachPage(req, async (page, n) => ({
      n,
      png: await page.screenshot({ type: "png" }),
    }));
  }

  /**
   * Every page of the request, in order, as { n (1-based), pdf }: one vector page each (its words stay words, the
   * deck's embedded faces are embedded in the PDF), the page's backgrounds included. Chromium's own printing over the
   * same protocol as the screenshot; the page's JavaScript stays off. The API joins the pages into the deck's PDF.
   */
  pdf(req: RenderRequest): Promise<PrintedPage[]> {
    return this.eachPage(req, async (page, n) => ({
      n,
      pdf: await page.pdf({
        ...PDF_PAGE,
        printBackground: true,
        margin: { top: "0", right: "0", bottom: "0", left: "0" },
        pageRanges: "1",
        preferCSSPageSize: false,
      }),
    }));
  }

  /**
   * Every page's runs of words, figures and charts with their boxes (measure.ts), in order. The page is read from
   * outside: `dumpPage` goes to the browser over Playwright's protocol (DUMP_PAGE) and runs there with the page's own
   * JavaScript off. It is never put into the page as a script, and it changes nothing in the page.
   */
  measure(req: RenderRequest): Promise<MeasuredPage[]> {
    return this.eachPage(req, async (page, n) => ({
      n,
      boxes: boxesOf((await page.evaluate(DUMP_PAGE)) as PageDump),
    }));
  }

  /**
   * Every page's parts where the browser draws them (layout.ts), in order, for the deck's PowerPoint download. Read from
   * outside as measure: `layoutPage` goes over Playwright's protocol (LAYOUT_PAGE), the page's JavaScript stays off,
   * and nothing in the page changes.
   */
  layout(req: RenderRequest): Promise<LaidOutPage[]> {
    return this.eachPage(req, async (page, n) => ({
      n,
      layout: layoutOf(
        (await page.evaluate(req.icons ? LAYOUT_PAGE_ICONS : LAYOUT_PAGE)) as RawLayout
      ),
    }));
  }

  /** Requests drawing now and waiting (for /health). */
  load(): { active: number; waiting: number } {
    return { active: this.active, waiting: this.waiting.length };
  }

  async close(): Promise<void> {
    const b = this.browser;
    this.browser = null;
    if (b) await (await b.catch(() => null))?.close().catch(() => undefined);
  }
}
