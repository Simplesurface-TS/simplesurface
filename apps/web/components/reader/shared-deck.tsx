"use client";

/**
 * A shared deck, read only (`/r/[token]`): one page at a time, as large as the screen allows, drawn exactly as the
 * signed-in viewer draws it (components/simpleslides/slide-frame.tsx: the server's HTML in a frame sandboxed with no
 * permissions, and the shared CSP inside it). No editing, no versions, no workspace calls. Previous / Next under the
 * page, and the arrow keys (Page Up / Down, Home / End) anywhere on the page, move between pages. With `figures` (the
 * share link, 3.5.14), a click on a figure shows the passage it comes from (components/simpleslides/figure-spots.tsx).
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { SIMPLESLIDES_PAGE } from "@simplesurface/shared";
import { SlideFrame } from "@/components/simpleslides/slide-frame";
import {
  PageFigures,
  defaultSlidesT,
  type FigureSource,
} from "@/components/simpleslides/figure-spots";
import type { PublicDeck } from "@/lib/api";

/** Space kept around the page (px): the side gutter, and the room below it for the page controls. */
const GUTTER = 16;
const CONTROLS = 56;

/** The width a page is drawn at to fit a box of `w` × `h`: the whole page on screen, never wider than it is drawn. */
function fitWidth(w: number, h: number): number {
  const byWidth = w - GUTTER * 2;
  const byHeight = ((h - CONTROLS - GUTTER) * SIMPLESLIDES_PAGE.w) / SIMPLESLIDES_PAGE.h;
  return Math.max(0, Math.floor(Math.min(byWidth, byHeight, SIMPLESLIDES_PAGE.w)));
}

/** The page a key moves to from `at` of `count`, or null when the key is not one of the reader's. */
function pageForKey(key: string, at: number, count: number): number | null {
  const last = count - 1;
  if (key === "ArrowRight" || key === "ArrowDown" || key === "PageDown")
    return Math.min(at + 1, last);
  if (key === "ArrowLeft" || key === "ArrowUp" || key === "PageUp") return Math.max(at - 1, 0);
  if (key === "Home") return 0;
  if (key === "End") return last;
  return null;
}

export function SharedDeck({
  deck,
  onPage,
  keyboard = true,
  figures,
}: {
  deck: PublicDeck;
  /** Told the page the reader moved to (not the first page on mount): the Library's funnel and figure list. */
  onPage?: (at: number) => void;
  /**
   * Whether the arrow keys anywhere on the page move between pages (the share reader, where the deck is the page).
   * False where the deck sits inside a longer page that the keys must keep scrolling (the Library, the landing).
   */
  keyboard?: boolean;
  /** The deck's figures and its pages' boxes (the share link): figures can be clicked for their passage. */
  figures?: FigureSource;
}) {
  const count = deck.slides.length;
  const [at, setAt] = useState(0);
  const onPageRef = useRef(onPage);
  onPageRef.current = onPage;
  const moved = useRef(false);
  useEffect(() => {
    if (!moved.current) {
      moved.current = true;
      return;
    }
    onPageRef.current?.(at);
  }, [at]);
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const read = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const go = useCallback((n: number) => setAt(Math.max(0, Math.min(n, count - 1))), [count]);

  useEffect(() => {
    if (!keyboard) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      const next = pageForKey(e.key, at, count);
      if (next === null) return;
      e.preventDefault();
      go(next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [at, count, go, keyboard]);

  const slide = deck.slides[at];
  const width = fitWidth(size.w, size.h);
  const button =
    "flex min-h-10 min-w-10 items-center justify-center rounded-md border border-paper-parchment bg-paper-white text-ink-medium hover:bg-paper-sand disabled:opacity-40 disabled:hover:bg-paper-white";

  return (
    <div
      ref={box}
      data-testid="shared-deck"
      className="flex h-full w-full flex-col items-center justify-center"
    >
      {slide && width > 0 && (
        <div className="relative" data-testid="shared-deck-page">
          <SlideFrame
            // Another slide is shown at once; only the same slide drawn again keeps its picture while it loads.
            key={at}
            deck={deck}
            slide={slide}
            width={width}
            title={`Slide ${at + 1} of ${count}`}
          />
          {figures ? (
            <PageFigures
              key={`fig-${at}`}
              source={figures}
              slide={slide}
              width={width}
              t={defaultSlidesT}
            />
          ) : null}
        </div>
      )}
      <nav aria-label="Slides" className="mt-3 flex items-center gap-3">
        <button
          type="button"
          onClick={() => go(at - 1)}
          disabled={at === 0}
          aria-label="Previous slide"
          data-testid="shared-deck-prev"
          className={button}
        >
          <ChevronLeft size={16} />
        </button>
        <span
          className="min-w-14 text-center text-[12px] tabular-nums text-ink-medium"
          aria-live="polite"
          data-testid="shared-deck-place"
        >
          {at + 1} / {count}
        </span>
        <button
          type="button"
          onClick={() => go(at + 1)}
          disabled={at >= count - 1}
          aria-label="Next slide"
          data-testid="shared-deck-next"
          className={button}
        >
          <ChevronRight size={16} />
        </button>
      </nav>
    </div>
  );
}
