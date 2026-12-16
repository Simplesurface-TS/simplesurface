"use client";

/**
 * A thumbnail drawn only while it is near the strip's view (staging walk, 17 Nov: ~155 slide frames mounted across the
 * open deck tabs, and every switch between decks blocked the page for about 10 s). Out of view it is a plain box of the
 * same size, so the strip's height and scroll stay as they are. With no IntersectionObserver (a test's DOM) every
 * thumbnail is drawn.
 */

import { useEffect, useRef, useState } from "react";
import { SIMPLESLIDES_PAGE, type SimpleDeck, type SimpleSlide } from "@simplesurface/shared";
import { SlideFrame } from "./slide-frame";

/** How far beyond the strip's view a thumbnail is drawn, in px. */
const NEAR_PX = 400;

export function LazyThumb({
  deck,
  slide,
  width,
  title,
  root,
}: {
  deck: Pick<SimpleDeck, "css">;
  slide: Pick<SimpleSlide, "html">;
  width: number;
  title: string;
  /** The scrolling strip the thumbnail sits in. */
  root: React.RefObject<HTMLElement | null>;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const el = box.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => setNear(entries.some((e) => e.isIntersecting)),
      {
        root: root.current,
        rootMargin: `${NEAR_PX}px 0px`,
      }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [root]);
  return (
    <div ref={box} data-testid="simpleslides-thumb-box" data-drawn={near ? "true" : "false"}>
      {near ? (
        <SlideFrame deck={deck} slide={slide} width={width} title={title} />
      ) : (
        <div
          aria-hidden
          className="rounded-[2px] border border-paper-parchment bg-white"
          style={{ width, height: (SIMPLESLIDES_PAGE.h * width) / SIMPLESLIDES_PAGE.w }}
        />
      )}
    </div>
  );
}
