/**
 * A simpleslides deck behind a share link: what of it leaves the server, what a copy keeps, and its first page as a
 * picture for link previews.
 *
 * A shared deck is read live (the link shows the deck as it is stored now). The reader gets the deck's title, its
 * stylesheet and each page's HTML, in order, and nothing else: no written forms, rows, plan, kit name, Moe's marks or
 * typed-by-hand marks. The HTML is the server's own (sanitised when it was drawn) and the reader shows it only inside
 * the same sandboxed frame and CSP as the signed-in viewer (shared `simpleSlideDoc`).
 *
 * The picture: the renderer draws the deck's first page (PNG, 1280x720). It is cached in this process by the deck's
 * storage path (a new object on every save, so an edit draws a new picture), and requests for one picture while it is
 * being drawn wait on the same call, so a crawler storm draws each page once. The PDF is cached the same way, by the
 * share and the stored copy. Both caches are capped by total bytes (DrawnCache). The routes check the link is live on
 * every request before they read a cache.
 */
import { fillPictures, shownDeck, type SimpleDeck } from "@simplesurface/shared";
import { renderSlides, slideRenderAvailable } from "../slide-render.js";

/** What a shared deck's reader receives. */
export type PublicDeck = {
  title: string;
  css: string;
  slides: { id: string; html: string }[];
};

/** The deck as the public reader receives it: title, stylesheet and pages' HTML, in order; no slide hidden by hand. */
export function publicDeck(title: string, deck: SimpleDeck): PublicDeck {
  return {
    title,
    css: deck.css,
    // The deck as shown (hidden slides left out, 3.5.12). A page's pictures go in its slots, as data: URIs, when the
    // deck was read with them (pictures.ts): nothing else of a picture (its id's record, who added it) leaves.
    slides: shownDeck(deck).slides.map((s) => ({
      id: s.id,
      html: fillPictures(s.html, deck.pictures),
    })),
  };
}

/**
 * The deck a share copy starts from: its pages, written forms and plan, without Moe's changes that wait for Keep or
 * Undo (they point at the sharer's filing and version history, which the copy does not have). The kit it names is then
 * cut down, or dropped, by simpleslides/share-kit.ts. A slide hidden by hand is not in it: the link never showed it, and
 * the deck without it draws every other page the same (deck.ts rebuildDeck), so the kit still cuts.
 */
export function deckForCopy(deck: SimpleDeck): SimpleDeck {
  return {
    ...deck,
    slides: shownDeck(deck).slides.map((s) => {
      const { mark: _mark, ...rest } = s;
      return rest;
    }),
  };
}

/** One first page waits at most this long: a crawler is waiting. */
const COVER_TIMEOUT_MS = 15_000;
/** Each cache holds at most this many bytes in this process (a page heavy with photos is about 1 MB as a PNG). */
export const SHARE_CACHE_BYTES = 32 * 1024 * 1024;

/**
 * Files drawn by the renderer, by key, capped by their total size: the least recently used go first. Asks for one key
 * while it is being drawn wait on the same call, so a storm draws each file once. A null (renderer down, deck unreadable)
 * is not kept.
 */
export class DrawnCache {
  private readonly kept = new Map<string, Buffer>();
  private readonly drawing = new Map<string, Promise<Buffer | null>>();
  private bytes = 0;
  constructor(private readonly maxBytes: number = SHARE_CACHE_BYTES) {}

  /** The kept file, or the one being drawn, or `draw()`'s (kept when it is a file that fits). */
  get(key: string, draw: () => Promise<Buffer | null>): Promise<Buffer | null> {
    const hit = this.kept.get(key);
    if (hit) {
      // Most recently used goes last, so the oldest goes first when the cache is full.
      this.kept.delete(key);
      this.kept.set(key, hit);
      return Promise.resolve(hit);
    }
    const inFlight = this.drawing.get(key);
    if (inFlight) return inFlight;
    const job = draw()
      .then((file) => {
        if (file) this.keep(key, file);
        return file;
      })
      .catch(() => null)
      .finally(() => this.drawing.delete(key));
    this.drawing.set(key, job);
    return job;
  }

  /** Whether a file is kept for `key` (no drawing). */
  has(key: string): boolean {
    return this.kept.has(key);
  }

  /** The bytes kept now. */
  get size(): number {
    return this.bytes;
  }

  private keep(key: string, file: Buffer): void {
    if (file.length > this.maxBytes) return;
    const had = this.kept.get(key);
    if (had) this.bytes -= had.length;
    this.kept.delete(key);
    this.kept.set(key, file);
    this.bytes += file.length;
    while (this.bytes > this.maxBytes) {
      const [oldest, f] = this.kept.entries().next().value!;
      this.kept.delete(oldest);
      this.bytes -= f.length;
    }
  }

  clear(): void {
    this.kept.clear();
    this.drawing.clear();
    this.bytes = 0;
  }
}

const covers = new DrawnCache();
const pdfs = new DrawnCache();

/**
 * The deck's first page as a PNG, drawn by the slide renderer; null when the renderer is not configured, down, the
 * deck can't be read, or the renderer answers anything but one page. Cached by `key` (the deck's storage path); the
 * deck is read (`readDeck`) only on a miss. A null is not cached.
 */
export async function deckCoverPng(
  key: string,
  readDeck: () => Promise<Pick<SimpleDeck, "css" | "slides"> | null>,
  opts: { render?: typeof renderSlides; available?: () => boolean } = {}
): Promise<Buffer | null> {
  if (!covers.has(key) && !(opts.available ?? slideRenderAvailable)()) return null;
  const render = opts.render ?? renderSlides;
  return covers.get(key, async () => {
    const deck = await readDeck();
    const first = deck?.slides[0];
    if (!deck || !first) return null;
    const pages = await render(
      { css: deck.css, slides: [{ html: first.html }] },
      { timeoutMs: COVER_TIMEOUT_MS, retryMs: [] }
    );
    return pages?.length === 1 ? pages[0]!.png : null;
  });
}

/**
 * A shared deck's PDF, printed once per `key` (the share and the deck's stored copy: a new object on every save, so an
 * edit prints again) and kept, byte-capped like the pictures; asks while it prints wait on the same call. The route
 * checks the link is live, and counts the download, on every request before it reads this.
 */
export function sharedDeckPdf(
  key: string,
  print: () => Promise<Buffer | null>
): Promise<Buffer | null> {
  return pdfs.get(key, print);
}

/** Tests: forget every cached picture and PDF. */
export function resetDeckCovers(): void {
  covers.clear();
  pdfs.clear();
}
