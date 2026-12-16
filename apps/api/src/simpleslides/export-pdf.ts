/**
 * A deck's PDF download (GET /documents/:id/simpleslides/pdf): every slide, in order, as one vector PDF page that looks
 * exactly like the viewer's frame.
 *
 * The slide renderer (apps/slide-render, POST /pdf) prints each page from the same simpleSlideDoc the viewer shows
 * (its CSP allows no script and no network; the renderer's browser context has JavaScript off and is offline) at
 * 1280x720 px, which is 960x540 pt: PowerPoint's 16:9. The deck's faces travel inside its stylesheet as data: URLs, so
 * Chromium embeds them (subset) in each page. This module joins the pages into one document with pdf-lib and names it.
 *
 * All or nothing: when the renderer is not configured, down, busy past its retries or answers anything malformed, there
 * is no PDF (null) and the route says so in the analyst's words. A partial deck is never handed out.
 */
import { PDFDocument } from "pdf-lib";
import { shownDeck, type SimpleDeck } from "@simplesurface/shared";
import { printSlides, type RenderOptions } from "../lib/slide-render.js";

/** What the PDF says made it (its Creator and Producer). */
const MADE_BY = "Simplesurface";

/** The one-page PDFs, in order, joined into one document titled `title`. Throws when a page is not a PDF. */
export async function joinPdfPages(pages: readonly Buffer[], title: string): Promise<Buffer> {
  const out = await PDFDocument.create();
  for (const bytes of pages) {
    const one = await PDFDocument.load(bytes);
    const copied = await out.copyPages(one, one.getPageIndices());
    for (const p of copied) out.addPage(p);
  }
  out.setTitle(title, { showInWindowTitleBar: true });
  out.setCreator(MADE_BY);
  out.setProducer(MADE_BY);
  const now = new Date();
  out.setCreationDate(now);
  out.setModificationDate(now);
  return Buffer.from(await out.save());
}

export type DeckPdfOptions = RenderOptions & {
  /** The renderer call (tests pass a stub). */
  print?: typeof printSlides;
};

/**
 * The deck as one PDF, a page per slide (the cover, every page and its Sources pages, as the viewer lists them); or null
 * when the renderer cannot print it now, or a page it sent back is not one PDF page. A slide hidden by hand is left out
 * (shared shownDeck).
 */
export async function deckPdf(
  stored: Pick<SimpleDeck, "css" | "slides" | "title">,
  opts: DeckPdfOptions = {}
): Promise<Buffer | null> {
  const deck = shownDeck(stored);
  if (!deck.slides.length) return null;
  const { print = printSlides, ...renderOpts } = opts;
  const pages = await print(
    { css: deck.css, slides: deck.slides.map((s) => ({ html: s.html })) },
    renderOpts
  );
  if (!pages || pages.length !== deck.slides.length) return null;
  try {
    for (const p of pages) {
      const one = await PDFDocument.load(p);
      if (one.getPageCount() !== 1) return null;
    }
    return await joinPdfPages(pages, deck.title);
  } catch (e) {
    renderOpts.log?.("deck pdf could not be joined", { error: (e as Error).message });
    return null;
  }
}

/**
 * The file name a download is saved as: the deck's name, with the characters no OS takes in a name (and control
 * characters) dropped, then the extension. "Deck" when nothing is left.
 */
export function exportFileName(name: string, ext: "pdf" | "pptx"): string {
  const base =
    name
      .replace(/\.(simpleslides|pptx|pdf)$/i, "")
      // eslint-disable-next-line no-control-regex -- control characters are exactly what goes
      .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120)
      .trim() || "Deck";
  return `${base}.${ext}`;
}

/**
 * A Content-Disposition for `fileName`: an ASCII fallback (`filename`) and the exact name, UTF-8 (`filename*`, RFC 6266),
 * so "Q3 outlook – Europe.pdf" keeps its dash where the browser reads it.
 */
export function attachmentHeader(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}
