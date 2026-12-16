/**
 * The Styles picker's pictures (W1-E): each Style drawn on three real slides of a sample deck (the battery deck in
 * bench/sample-decks.ts: its cover, a chart page and a table page), so a person sees what a Style does to a slide before
 * they make a deck in it.
 *
 * A Style's summary carries `pictures`, the URLs of its three pictures (lookPictureUrls), when a slide renderer is
 * configured; with none, it carries none and the web shows the Style's colour strip. The pictures are drawn lazily, on
 * the first request for one of them (routes/documents/look-pictures.ts), through the slide renderer, made small, and
 * cached in the file store under the Style's id and the version of its record (lookPictureVersion), so a Style is
 * drawn once per record and per release. One render per key at a time (single flight, as evals/bench/thumbnails.ts):
 * the three requests a card makes at once wait for the same render. A render that fails, or takes longer than
 * PICTURE_RENDER_TIMEOUT_MS, pauses every Style's renders for FAILED_RETRY_MS (the renderer is shared, so one failure
 * says it is down for all): meanwhile a request that would draw answers at once with no pictures, so an open picker
 * never queues renders against a renderer that is down or hung.
 *
 * A Bench Style is drawn from its Bench record; a workspace Style (a user's template) from its own row's record and
 * logo. Nothing here changes a deck: the sample deck is redrawn in memory, never saved.
 */
import type { SlideLookRecord } from "@simplesurface/shared";
import { deleteFilesByPrefix, getFile, putFile } from "../lib/file-store.js";
import { renderSlides } from "../lib/slide-render.js";
import { sampleDecks } from "./bench/sample-decks.js";
import { rebuildDeck } from "./deck.js";
import { LOOK_PICTURES, lookPictureVersion, lookPicturesOn } from "./look-picture-urls.js";

/**
 * The size a picture is kept at: three quarters of the renderer's 1280x720, sharp on a card at twice its CSS size and
 * at the larger view's 720 CSS pixels, at a third of the full size's bytes.
 */
const LOOK_PICTURE_WIDTH = 960;
const LOOK_PICTURE_HEIGHT = 540;
/**
 * At most this many Styles drawn at once (per process): the renderer also draws the analysts' exports, so a gallery
 * opened just after a release (every Style's pictures drawn again) queues its renders rather than flooding it.
 */
export const RENDERS_AT_ONCE = 2;
/** After a failed render, no Style is drawn again for this long. */
export const FAILED_RETRY_MS = 60_000;
/**
 * One Style's three pages may take this long to draw before the render counts as failed (a Style draws in about one to
 * two seconds; the renderer's own default, for whole decks, is two minutes).
 */
export const PICTURE_RENDER_TIMEOUT_MS = 25_000;

type Deck = { css: string; slides: { html: string }[] };

export type LookPictureDeps = {
  /** A slide renderer is configured on this server. */
  canRender: () => boolean;
  /**
   * The pages drawn, in order, at LOOK_PICTURE_WIDTH x LOOK_PICTURE_HEIGHT; null when the renderer could not draw them.
   * `signal` aborts once the render is given up (PICTURE_RENDER_TIMEOUT_MS).
   */
  render: (deck: Deck, signal: AbortSignal) => Promise<Buffer[] | null>;
  getFile: (path: string) => Promise<Buffer | null>;
  putFile: (path: string, bytes: Buffer, mime: string) => Promise<void>;
  /** Removes a cache folder (a Style's older versions, before a new one is written). */
  deletePrefix: (prefix: string) => Promise<void>;
  now?: () => number;
};

type Log = { warn(obj: Record<string, unknown>, msg: string): void };

/**
 * The three pages a Style is shown on, drawn in it: the battery sample's cover, its first page with a chart and its
 * first page with a table (else key figures), as the deck's own CSS and HTML. In memory only.
 */
export function lookPictureDeck(id: string, rec: SlideLookRecord, logo?: string | null): Deck {
  const sample = sampleDecks()[0]!;
  const r = rebuildDeck(sample.deck, {
    ...sample.kit,
    look: id,
    lookRecord: rec,
    ...(logo ? { lookLogo: logo } : {}),
  });
  const slides = r.deck.slides;
  const pages = slides.filter((s) => !s.cover && !s.end);
  const cover = slides.find((s) => s.cover);
  const chart = pages.find((s) => s.charts.length > 0 && !s.html.includes("ss-tile"));
  const table =
    pages.find((s) => s.html.includes("ss-table")) ??
    pages.find((s) => s.html.includes("ss-tile") && s !== chart);
  const picked = [cover, chart, table].filter((s) => s !== undefined);
  if (picked.length !== LOOK_PICTURES) throw new Error("the sample deck lacks a page to show");
  return { css: r.deck.css, slides: picked.map((s) => ({ html: s.html })) };
}

/** The cache folder of every version of a Style's pictures (with its trailing slash). */
const lookPicturesRoot = (id: string) => `simpleslides/look-pictures/${id}/`;
/** The cache folder of one version of a Style's pictures (with its trailing slash). */
export const lookPicturesDir = (id: string, version: string) =>
  `${lookPicturesRoot(id)}${version}/`;

const inFlight = new Map<string, Promise<Buffer[] | null>>();
let drawing = 0;
const waiting: (() => void)[] = [];

/**
 * Runs `fn` when fewer than RENDERS_AT_ONCE renders are running. A finished render hands its slot straight to the next
 * waiter (`drawing` stays as it is), so a caller arriving in between never finds a free slot that is already promised.
 */
async function oneOfFew<T>(fn: () => Promise<T>): Promise<T> {
  if (drawing >= RENDERS_AT_ONCE) await new Promise<void>((go) => waiting.push(go));
  else drawing += 1;
  try {
    return await fn();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else drawing -= 1;
  }
}

/** When a render last failed (any Style's): renders pause for FAILED_RETRY_MS after it. */
let failedAt: number | undefined;
const paused = (now: number) => failedAt !== undefined && now - failedAt < FAILED_RETRY_MS;

/** `deps.render`, given up (aborted, and null) after PICTURE_RENDER_TIMEOUT_MS. */
async function renderInTime(deck: Deck, deps: LookPictureDeps): Promise<Buffer[] | null> {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((done) => {
    timer = setTimeout(() => {
      stop.abort(new Error("look pictures: render timed out"));
      done(null);
    }, PICTURE_RENDER_TIMEOUT_MS);
  });
  try {
    return await Promise.race([deps.render(deck, stop.signal), late]);
  } finally {
    clearTimeout(timer);
  }
}

type Look = { id: string; rec: SlideLookRecord; logo?: string | null };

/**
 * Picture `n` (1-based, up to LOOK_PICTURES) of a Style: read alone from the cache when it was drawn for this version,
 * else all three drawn now (one render per key at a time) and cached. Null when there is no renderer, the render failed
 * (or renders are paused after a failure), or the Style cannot be drawn: the web then shows the colour strip.
 */
export async function lookPicture(
  look: Look,
  n: number,
  deps: LookPictureDeps,
  log?: Log
): Promise<Buffer | null> {
  const version = lookPictureVersion(look.rec);
  const cached = await deps.getFile(lookPictureName(look.id, version, n)).catch(() => null);
  if (cached) return cached;
  const key = `${look.id}@${version}`;
  let running = inFlight.get(key);
  if (!running) {
    running = drawPictures(look, version, deps, log).finally(() => inFlight.delete(key));
    inFlight.set(key, running);
  }
  return (await running)?.[n - 1] ?? null;
}

const lookPictureName = (id: string, version: string, n: number) =>
  `${lookPicturesDir(id, version)}${n}.png`;

async function drawPictures(
  look: Look,
  version: string,
  deps: LookPictureDeps,
  log?: Log
): Promise<Buffer[] | null> {
  const now = deps.now ?? Date.now;
  if (!deps.canRender() || paused(now())) return null;
  let deck: Deck;
  try {
    deck = lookPictureDeck(look.id, look.rec, look.logo);
  } catch (err) {
    // This Style's record, not the renderer: the others still draw.
    log?.warn({ err, look: look.id }, "simpleslides.look_pictures: sample deck not built");
    return null;
  }

  // The failure is noted before the slot is handed on, so a Style waiting for it sees the pause and draws nothing.
  const pngs = await oneOfFew(async () => {
    if (paused(now())) return null;
    let drawn: Buffer[] | null;
    try {
      drawn = await renderInTime(deck, deps);
    } catch (err) {
      log?.warn({ err, look: look.id }, "simpleslides.look_pictures: render failed");
      drawn = null;
    }
    if (drawn?.length === LOOK_PICTURES) return drawn;
    failedAt = now();
    return null;
  });
  if (!pngs) return null;
  try {
    // The Style's older versions go first (an edited record, a past release): one set is kept per Style.
    await deps.deletePrefix(lookPicturesRoot(look.id));
    await Promise.all(
      pngs.map((png, i) => deps.putFile(lookPictureName(look.id, version, i + 1), png, "image/png"))
    );
  } catch (err) {
    // Served anyway; the next ask draws them again.
    log?.warn({ err, look: look.id }, "simpleslides.look_pictures: cache not written");
  }
  return pngs;
}

/** The server's deps: the slide renderer, each page made small, and the file store. */
export const lookPictureDeps: LookPictureDeps = {
  canRender: lookPicturesOn,
  render: async (deck, signal) => {
    // A busy renderer (429, 503) is asked again as for any render; the retries stop on `signal`.
    const drawn = await renderSlides(deck, { signal, timeoutMs: PICTURE_RENDER_TIMEOUT_MS });
    if (!drawn) return null;
    const { default: sharp } = await import("sharp");
    return Promise.all(
      drawn.map((d) =>
        sharp(d.png)
          .resize(LOOK_PICTURE_WIDTH, LOOK_PICTURE_HEIGHT, { fit: "fill" })
          .png({ compressionLevel: 9 })
          .toBuffer()
      )
    );
  },
  getFile,
  putFile,
  deletePrefix: deleteFilesByPrefix,
};

/** A workspace Style deleted: every version of its pictures goes from the file store. */
export const forgetLookPictures = (id: string): Promise<void> =>
  deleteFilesByPrefix(lookPicturesRoot(id));

/** Tests: forget every render in flight and every failure noted. */
export function resetLookPictures(): void {
  inFlight.clear();
  failedAt = undefined;
}
