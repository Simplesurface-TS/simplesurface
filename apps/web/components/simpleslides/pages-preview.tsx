"use client";

/**
 * A simpleslides deck's pages on its card in Moe's panel (slice 1): read again each time another page is finished
 * (`made` grows while the job runs), so the slides appear one by one. Small pages in a row; a click shows one larger.
 */

import { useEffect, useRef, useState, type RefObject } from "react";
import { SIMPLESLIDES_PAGE, shownDeck, type SimpleDeck } from "@simplesurface/shared";
import { apiGetSimplePages } from "@/lib/api-files";
import { apiReadDeck } from "@/lib/api-simpleslides";
import { LINK } from "@/components/moe/lead/styles";
import { SlideFrame } from "./slide-frame";

const THUMB_W = 176;
const BIG_W = 560;

/**
 * A small page that mounts its frame only when it comes near the visible part of the row (`root`): each frame embeds
 * the deck's faces, so a long deck mounted whole parsed every page's fonts before anyone scrolled to them. Until then a
 * box of the same size holds its place. Without IntersectionObserver (an old browser, the tests) it mounts at once.
 */
function NearFrame({
  root,
  ...frame
}: Parameters<typeof SlideFrame>[0] & { root: RefObject<HTMLElement | null> }) {
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const el = box.current;
    if (near || !el) return;
    const io = new IntersectionObserver(
      (seen) => {
        if (seen.some((e) => e.isIntersecting)) {
          setNear(true);
          io.disconnect();
        }
      },
      { root: root.current, rootMargin: `0px ${THUMB_W * 2}px` }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [near, root]);
  if (near) return <SlideFrame {...frame} />;
  return (
    <div
      ref={box}
      data-testid="moe-simpleslides-preview-later"
      className="rounded-[2px] border border-paper-parchment bg-white"
      style={{
        width: frame.width,
        height: (SIMPLESLIDES_PAGE.h * frame.width) / SIMPLESLIDES_PAGE.w,
      }}
    />
  );
}

export function SimplePagesPreview({
  jobId,
  made,
  changed,
}: {
  jobId: string;
  made: number;
  /**
   * The deck changed from its card (its look, 27 Nov walk): `n` grows with each change, and the pages are then the
   * deck's as it is now (its pages as a reader is shown them), not the job's as it made them.
   */
  changed?: { documentId: string; n: number };
}) {
  const [deck, setDeck] = useState<SimpleDeck | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const row = useRef<HTMLUListElement>(null);
  const changedDoc = changed && changed.n > 0 ? changed.documentId : null;
  const changedN = changed?.n ?? 0;

  useEffect(() => {
    let live = true;
    const read = changedDoc
      ? apiReadDeck(changedDoc).then((r) => (r ? shownDeck(r.deck) : null))
      : apiGetSimplePages(jobId);
    read.then((d) => live && d && setDeck(d)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [jobId, made, changedDoc, changedN]);

  if (!deck || !deck.slides.length) return null;
  const big = open !== null ? deck.slides[open] : null;
  return (
    <div data-testid="moe-simpleslides-preview" className="grid gap-2">
      {big ? (
        <div className="grid gap-1">
          <SlideFrame
            key={open}
            deck={deck}
            slide={big}
            width={BIG_W}
            title={`Slide ${open! + 1}`}
          />
          <button
            type="button"
            className={`${LINK} justify-self-start`}
            onClick={() => setOpen(null)}
          >
            {/* Every slide shown counts, the Sources pages too: the cover's count and the page marks' total. */}
            Back to all {deck.slides.length} slides
          </button>
        </div>
      ) : (
        <ul ref={row} className="flex gap-2 overflow-x-auto pb-1" aria-label="Slides">
          {deck.slides.map((s, i) => (
            <li key={s.id} className="flex-shrink-0">
              <button
                type="button"
                aria-label={`Slide ${i + 1}`}
                data-testid="moe-simpleslides-preview-page"
                className="rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30"
                onClick={() => setOpen(i)}
              >
                <NearFrame
                  root={row}
                  deck={deck}
                  slide={s}
                  width={THUMB_W}
                  title={`Slide ${i + 1}`}
                />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
