/**
 * The API's side of the slide renderer (apps/slide-render, deploy/slide-render/cloudbuild-slide-render.yaml): a
 * private Cloud Run service that draws simpleslides pages as 1280x720 PNGs, exactly as the viewer's frame shows them,
 * so the look-and-fix step can review a deck by eye, the editor can place its boxes on a slide (/measure), and the
 * analyst can download the deck as a PDF (/pdf: one vector page per slide, joined here by simpleslides/export.ts).
 *
 * SLIDE_RENDER_URL names the service. Without it, or while the service does not answer, every call here returns null
 * and the caller ships the deck without the look-and-fix step (the caller logs that for us; nothing reaches the
 * analyst). Calls carry a Google-signed ID token for the service, the same scheme as the file box (boxAuthHeaders).
 *
 * Health is checked like the file box's (file-maker/box-health.ts): `GET /health` (not `/healthz`, which Cloud Run's
 * front end answers itself), cached, refreshed in the background, so no request waits on it.
 */
import type { DrawnPage, SlideBoxes } from "@simplesurface/shared";
import { boxAuthHeaders } from "../file-maker/box.js";
import { readSlideBoxes } from "./slide-boxes.js";
import { readDrawnPage } from "./slide-layout.js";

export type RenderedSlide = { n: number; png: Buffer };

/** The service refuses more than 60 pages a request; the client sends at most this many and joins the answers. */
export const SLIDES_PER_CALL = 20;
/** One call (up to SLIDES_PER_CALL pages) may take this long before it is given up. */
const RENDER_TIMEOUT_MS = 120_000;

export const OK_TTL_MS = 120_000;
export const DOWN_TTL_MS = 30_000;
const PROBE_TIMEOUT_MS = 8_000;
/**
 * A busy renderer (429: every instance at its concurrency; 503: one starting) is asked again after these waits before
 * the deck goes without the look: two more tries, about two seconds in all.
 */
const BUSY_RETRY_MS = [500, 1_500] as const;
const BUSY = new Set([429, 503]);
/**
 * A request whose connection closed under it fails with one of these codes: most often one sent on a pooled socket
 * the renderer had already closed (its keep-alive is about 5 s, so a slow step between two calls finds it dead), else
 * an instance that went away mid-request. Every POST here only draws, so it is sent once more per chunk, on a fresh
 * connection, after the first busy wait (with its own timeout: at worst a chunk takes twice RENDER_TIMEOUT_MS).
 */
const RESET_CODES = new Set(["UND_ERR_SOCKET", "ECONNRESET", "EPIPE"]);

/**
 * A failure's code: its own, else its cause's (undici's "fetch failed" carries the socket's on its cause, and says
 * nothing alone). Undefined when none is a string (a stop or a timeout has none).
 */
function codeOf(e: unknown): string | undefined {
  for (let at: unknown = e, depth = 0; at && depth < 3; depth++) {
    const code = (at as { code?: unknown }).code;
    if (typeof code === "string") return code;
    at = (at as { cause?: unknown }).cause;
  }
  return undefined;
}

const slideRenderUrl = (env: NodeJS.ProcessEnv = process.env): string =>
  (env.SLIDE_RENDER_URL ?? "").trim();

type Log = (msg: string, fields?: Record<string, unknown>) => void;
const quiet: Log = () => undefined;

export type RenderOptions = {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  /** The job's own stop. */
  signal?: AbortSignal;
  timeoutMs?: number;
  /** For our logs only. */
  log?: Log;
  /** The waits before asking a busy renderer again (tests pass zeros). */
  retryMs?: readonly number[];
};

/** Waits `ms`, or throws when the job is stopped meanwhile. */
const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(signal.reason);
      },
      { once: true }
    );
  });

/**
 * One POST to the renderer for every SLIDES_PER_CALL pages, each page's answer read by `readPage` (null: malformed),
 * joined in order. Null when there is no renderer, it is down, it refuses or times out, it answers malformed or the
 * wrong number of pages, or the job was stopped. A busy answer (429, 503) is asked again twice, after a short wait
 * (BUSY_RETRY_MS), before it counts as down; a request lost on a closed connection (RESET_CODES) is sent once more.
 * All or nothing.
 */
async function callRenderer<T>(
  path: "/render" | "/measure" | "/pdf" | "/layout",
  deck: { css: string; slides: { html: string }[] },
  opts: RenderOptions,
  readPage: (p: Record<string, unknown>, n: number) => T | null,
  /** More of the request, beside its css and pages (POST /layout's `icons`). */
  extra: Record<string, unknown> = {}
): Promise<T[] | null> {
  const env = opts.env ?? process.env;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const log = opts.log ?? quiet;
  const url = slideRenderUrl(env);
  if (!url) return null;
  if (deck.slides.length === 0) return [];
  const what = `slide ${path === "/render" ? "render" : path.slice(1)}`;
  const out: T[] = [];
  try {
    const headers = await boxAuthHeaders(url, env, fetchImpl);
    for (let start = 0; start < deck.slides.length; start += SLIDES_PER_CALL) {
      opts.signal?.throwIfAborted();
      const chunk = deck.slides
        .slice(start, start + SLIDES_PER_CALL)
        .map((s) => ({ html: s.html }));
      const post = () => {
        const timeout = AbortSignal.timeout(opts.timeoutMs ?? RENDER_TIMEOUT_MS);
        return fetchImpl(`${new URL(url).origin}${path}`, {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ css: deck.css, slides: chunk, ...extra }),
          signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
        });
      };
      // A closed connection (RESET_CODES) is sent again once per chunk; any other failure, a stop or a timeout is not.
      let resent = false;
      const send = async (): Promise<Response> => {
        try {
          return await post();
        } catch (e) {
          const code = codeOf(e);
          if (resent || opts.signal?.aborted || !code || !RESET_CODES.has(code)) throw e;
          resent = true;
          const ms = (opts.retryMs ?? BUSY_RETRY_MS)[0] ?? 0;
          log(`${what} connection closed; sending again`, { code, from: start + 1, waitMs: ms });
          await wait(ms, opts.signal);
          return post();
        }
      };
      let res = await send();
      for (const ms of opts.retryMs ?? BUSY_RETRY_MS) {
        if (!BUSY.has(res.status)) break;
        log(`${what} busy; asking again`, { status: res.status, from: start + 1, waitMs: ms });
        await wait(ms, opts.signal);
        res = await send();
      }
      if (!res.ok) {
        log(`${what} refused`, { status: res.status, from: start + 1, count: chunk.length });
        return null;
      }
      const body = (await res.json()) as { slides?: unknown[] };
      const pages = Array.isArray(body.slides) ? body.slides : [];
      if (pages.length !== chunk.length) {
        log(`${what} answered the wrong number of pages`, {
          sent: chunk.length,
          got: pages.length,
        });
        return null;
      }
      for (let i = 0; i < pages.length; i++) {
        const p = pages[i];
        const read =
          p && typeof p === "object" && (p as { n?: unknown }).n === i + 1
            ? readPage(p as Record<string, unknown>, start + i + 1)
            : null;
        if (read === null) {
          log(`${what} answered a malformed page`, { at: start + i + 1 });
          return null;
        }
        out.push(read);
      }
    }
  } catch (e) {
    const code = codeOf(e);
    log(`${what} unavailable`, { error: (e as Error).message, ...(code ? { code } : {}) });
    return null;
  }
  return out;
}

/**
 * Every page drawn, in order, as { n (1-based across the whole deck), png }; or null when there is no renderer, it is
 * down, it refuses or times out, or the job was stopped (callRenderer).
 */
export function renderSlides(
  deck: { css: string; slides: { html: string }[] },
  opts: RenderOptions = {}
): Promise<RenderedSlide[] | null> {
  return callRenderer("/render", deck, opts, (p, n) =>
    typeof p.png === "string" ? { n, png: Buffer.from(p.png, "base64") } : null
  );
}

/**
 * The deck's PDF download: every page printed as a one-page PDF, in order (the API joins them); or null as
 * renderSlides. A renderer from before /pdf answers 404, which counts as down: the analyst is told the PDF could not
 * be made, never handed a broken file.
 */
export function printSlides(
  deck: { css: string; slides: { html: string }[] },
  opts: RenderOptions = {}
): Promise<Buffer[] | null> {
  return callRenderer("/pdf", deck, opts, (p) =>
    typeof p.pdf === "string" && p.pdf ? Buffer.from(p.pdf, "base64") : null
  );
}

/** One measure of a page waits at most this long: the analyst is waiting to edit. */
const MEASURE_TIMEOUT_MS = 20_000;

/**
 * Editing on the slide: every page's runs of words, figures and charts where the renderer draws them (its POST
 * /measure), in order, each checked as an answer from outside (readSlideBoxes); or null as renderSlides. A renderer
 * from before /measure answers 404, which counts as down: the editor falls back to its list.
 */
export function measureSlides(
  deck: { css: string; slides: { html: string }[] },
  opts: RenderOptions = {}
): Promise<SlideBoxes[] | null> {
  return callRenderer(
    "/measure",
    deck,
    { timeoutMs: MEASURE_TIMEOUT_MS, retryMs: [300, 900], ...opts },
    (p) => readSlideBoxes(p.boxes)
  );
}

/**
 * The deck's PowerPoint download: every page's parts where the renderer's browser draws them (its POST /layout), in
 * order, each checked as an answer from outside (readDrawnPage); or null as renderSlides. A renderer from before
 * /layout answers 404, which counts as down: the .pptx then lays its pages out from their HTML. Every page of the deck
 * is laid out, so it has the render's time, not the editor's.
 */
export function layoutSlides(
  deck: { css: string; slides: { html: string }[] },
  opts: RenderOptions = {}
): Promise<DrawnPage[] | null> {
  // A deck with icons (W2-B) asks for them: a renderer from before them leaves the field out and reports none, and one
  // after them reports none unless asked, so neither side ever meets an item kind it does not know.
  const icons = deck.slides.some((s) => s.html.includes("ss-icon"));
  return callRenderer(
    "/layout",
    deck,
    { retryMs: [300, 900], ...opts },
    (p) => readDrawnPage(p.layout),
    icons ? { icons: true } : {}
  );
}

/* ── Health ───────────────────────────────────────────────────────── */

type Health = { url: string; ok: boolean; at: number };
let health: Health | null = null;
let probing: Promise<boolean> | null = null;

/** Records what a check found (tests set it directly). */
export function noteSlideRenderHealth(url: string, ok: boolean, at: number = Date.now()): void {
  health = { url, ok, at };
}

/**
 * One check: `GET <renderer>/health` with the API's ID token. True when it answers 2xx in time. A check lost on a
 * closed connection (RESET_CODES: most often a pooled socket the renderer had already closed) is sent once more, at
 * once (the closed socket has left the pool), so one stale socket does not mark the renderer down for DOWN_TTL_MS.
 */
export async function probeSlideRender(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
  now: () => number = Date.now
): Promise<boolean> {
  const url = slideRenderUrl(env);
  if (!url) return false;
  let ok = false;
  try {
    const headers = await boxAuthHeaders(url, env, fetchImpl);
    const get = () =>
      fetchImpl(`${new URL(url).origin}/health`, {
        headers,
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
    const res = await get().catch((e: unknown) => {
      const code = codeOf(e);
      if (!code || !RESET_CODES.has(code)) throw e;
      return get();
    });
    ok = res.ok;
  } catch {
    ok = false;
  }
  noteSlideRenderHealth(url, ok, now());
  return ok;
}

/**
 * Whether the look-and-fix step can draw pages now: no URL, no; else what the last check said (false until one has
 * said yes). A stale answer starts a background check and is used meanwhile.
 */
export function slideRenderAvailable(
  env: NodeJS.ProcessEnv = process.env,
  opts: { fetchImpl?: typeof fetch; now?: () => number } = {}
): boolean {
  const url = slideRenderUrl(env);
  if (!url) return false;
  const now = opts.now ?? Date.now;
  const known = health && health.url === url ? health : null;
  const fresh = known && now() - known.at < (known.ok ? OK_TTL_MS : DOWN_TTL_MS);
  if (!fresh && !probing) {
    probing = probeSlideRender(env, opts.fetchImpl ?? fetch, now).finally(() => {
      probing = null;
    });
  }
  return !!known?.ok;
}

/** The first check at boot, so the first deck after a deploy finds an answer. No-op without SLIDE_RENDER_URL. */
export function startSlideRenderHealth(env: NodeJS.ProcessEnv = process.env): void {
  if (slideRenderUrl(env)) slideRenderAvailable(env);
}

/** Tests: forget every answer and any check in flight. */
export function resetSlideRenderHealth(): void {
  health = null;
  probing = null;
}
