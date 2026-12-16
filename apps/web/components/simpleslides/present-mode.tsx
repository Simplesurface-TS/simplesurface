"use client";

/**
 * Present: the deck full screen, a page at a time, for showing to a room. It asks the browser for full screen (the
 * Fullscreen API); refused or not there (an iPhone, a test's DOM), it is a full-window overlay instead. Each page is the
 * viewer's own SlideFrame (sandbox="", the same srcdoc and CSP), the widest 16:9 that fits, letterboxed in black.
 *
 * Next: → ↓ PageDown, space, Enter, a click on the right half, a swipe left. Previous: ← ↑ PageUp, Backspace, a click on
 * the left half, a swipe right. Home / End. Esc or the X ends it on the page shown (`onExit`). The page counter and the
 * X fade after 2 s without movement. The pages either side of the current one are mounted, hidden, so a move is instant.
 * Nothing here edits the deck.
 *
 * A click on a figure (3.5.14, figure-spots.tsx) opens its card, with the passage it comes from, instead of moving on;
 * the card is drawn inside the element shown full screen, and its clicks and keys stay with it.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import type { SimpleDeck } from "@simplesurface/shared";
import type { useSlidesLines } from "@/lib/api-simpleslides";
import { SlideFrame } from "./slide-frame";
import { PageFigures, type FigureSource } from "./figure-spots";

/** How long the counter and the X stay without movement, in ms. */
export const PRESENT_IDLE_MS = 2000;
/** How far a finger moves sideways to count as a swipe, in px. */
const SWIPE_PX = 40;

type FsEl = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };
type FsDoc = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};
const fsElement = () =>
  document.fullscreenElement ?? (document as FsDoc).webkitFullscreenElement ?? null;

/** The widest 16:9 page that fits a screen this size. */
export function presentWidth(w: number, h: number): number {
  return Math.max(0, Math.floor(Math.min(w, (h * 16) / 9)));
}

/** The counter pill's height with the gap kept around it (px): the band under the slide must hold it. */
export const COUNTER_ROOM = 36;

/**
 * The band under the slide, in px: the screen's height less the slide's (16:9 at `presentWidth`), halved. The counter sits
 * in it, never over the slide (live 23 Nov: the pill sat on the slide's footer, over its sources line); with less than
 * COUNTER_ROOM it is not shown, and the slide's own page mark says where the deck is.
 */
export function counterBand(w: number, h: number): number {
  return Math.max(0, (h - (presentWidth(w, h) * 9) / 16) / 2);
}

export function PresentMode({
  deck,
  start,
  onExit,
  t,
  figures,
}: {
  deck: Pick<SimpleDeck, "css" | "slides">;
  start: number;
  /** Present ends on page `at` (0-based). */
  onExit: (at: number) => void;
  /** The deck's lines (useSlidesLines): "Presenting", "End presenting". */
  t: ReturnType<typeof useSlidesLines>;
  /** The deck's figures and its pages' boxes, for a click on a figure; none: figures are not clickable. */
  figures?: FigureSource;
}) {
  const count = deck.slides.length;
  const [at, setAt] = useState(() => Math.max(0, Math.min(count - 1, start)));
  const [mode, setMode] = useState<"starting" | "fullscreen" | "overlay">("starting");
  const [shown, setShown] = useState(true);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const box = useRef<HTMLDivElement>(null);
  const atRef = useRef(at);
  atRef.current = at;
  const done = useRef(false);
  const idle = useRef<ReturnType<typeof setTimeout> | null>(null);

  const exit = useCallback(() => {
    if (done.current) return;
    done.current = true;
    if (fsElement()) {
      const d = document as FsDoc;
      void Promise.resolve((d.exitFullscreen ?? d.webkitExitFullscreen)?.call(d)).catch(
        () => undefined
      );
    }
    onExit(atRef.current);
  }, [onExit]);

  const go = useCallback((i: number) => setAt(Math.max(0, Math.min(count - 1, i))), [count]);

  const wake = useCallback(() => {
    setShown(true);
    if (idle.current) clearTimeout(idle.current);
    idle.current = setTimeout(() => setShown(false), PRESENT_IDLE_MS);
  }, []);

  // Full screen if the browser allows it; a full-window overlay otherwise.
  useEffect(() => {
    const el = box.current as FsEl | null;
    el?.focus();
    wake();
    const req = el?.requestFullscreen ?? el?.webkitRequestFullscreen;
    if (!el || !req) {
      setMode("overlay");
      return;
    }
    let live = true;
    Promise.resolve()
      .then(() => req.call(el))
      .then(
        () => live && setMode(fsElement() ? "fullscreen" : "overlay"),
        () => live && setMode("overlay")
      );
    return () => {
      live = false;
    };
  }, [wake]);

  // Esc in full screen is the browser's: it leaves full screen, and Present ends with it.
  useEffect(() => {
    if (mode !== "fullscreen") return;
    const change = () => {
      if (!fsElement()) exit();
    };
    document.addEventListener("fullscreenchange", change);
    document.addEventListener("webkitfullscreenchange", change);
    return () => {
      document.removeEventListener("fullscreenchange", change);
      document.removeEventListener("webkitfullscreenchange", change);
    };
  }, [mode, exit]);

  // The screen's size (a phone turned to landscape too).
  useLayoutEffect(() => {
    const read = () => setSize({ w: window.innerWidth, h: window.innerHeight });
    read();
    window.addEventListener("resize", read);
    window.addEventListener("orientationchange", read);
    return () => {
      window.removeEventListener("resize", read);
      window.removeEventListener("orientationchange", read);
    };
  }, []);

  // Leaving the page (closing the tab): no timer, no full screen left behind.
  useEffect(
    () => () => {
      if (idle.current) clearTimeout(idle.current);
      if (!done.current && fsElement()) void document.exitFullscreen?.().catch(() => undefined);
    },
    []
  );

  const touch = useRef<{ x: number; y: number } | null>(null);
  const width = presentWidth(size.w || 1280, size.h || 720);
  const band = counterBand(size.w || 1280, size.h || 720);
  // The current page and its neighbours, keyed by slide so a move only shows another frame already drawn.
  const near = [at - 1, at, at + 1].filter((k) => k >= 0 && k < count);

  return createPortal(
    // A dialog that takes the keys, clicks and swipes of a presenter; the X is its button for leaving.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div
      ref={box}
      data-testid="simpleslides-present"
      data-mode={mode}
      role="dialog"
      aria-modal="true"
      aria-label={t("presenting")}
      tabIndex={-1}
      className="fixed inset-0 z-[1000] flex select-none items-center justify-center overflow-hidden bg-black focus:outline-none"
      style={{ touchAction: "none", cursor: shown ? "default" : "none" }}
      onKeyDown={(e) => {
        // The viewer's own arrow keys are not also moved by these.
        e.stopPropagation();
        const k = e.key;
        if (k === "Escape") exit();
        else if (["ArrowRight", "ArrowDown", "PageDown", " ", "Enter"].includes(k)) go(at + 1);
        else if (["ArrowLeft", "ArrowUp", "PageUp", "Backspace"].includes(k)) go(at - 1);
        else if (k === "Home") go(0);
        else if (k === "End") go(count - 1);
        else return;
        e.preventDefault();
        wake();
      }}
      onMouseMove={wake}
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        const mid = r.left + (r.width || window.innerWidth) / 2;
        go(e.clientX >= mid ? at + 1 : at - 1);
        wake();
      }}
      onTouchStart={(e) => {
        const t = e.touches[0];
        if (t) touch.current = { x: t.clientX, y: t.clientY };
      }}
      onTouchEnd={(e) => {
        const s = touch.current;
        const t = e.changedTouches[0];
        touch.current = null;
        wake();
        if (!s || !t) return;
        const dx = t.clientX - s.x;
        if (Math.abs(dx) < SWIPE_PX || Math.abs(dx) < Math.abs(t.clientY - s.y)) return;
        // A swipe is not also a tap on a half.
        e.preventDefault();
        go(dx < 0 ? at + 1 : at - 1);
      }}
    >
      {near.map((k) => {
        const s = deck.slides[k]!;
        return (
          <div
            key={s.id}
            data-testid={k === at ? "simpleslides-present-current" : "simpleslides-present-next"}
            data-page={k + 1}
            aria-hidden={k !== at}
            className="absolute"
            style={{ visibility: k === at ? "visible" : "hidden" }}
          >
            <SlideFrame deck={deck} slide={s} width={width} title={`Slide ${k + 1}`} />
            {k === at ? <PageFigures source={figures} slide={s} width={width} t={t} /> : null}
          </div>
        );
      })}
      {band >= COUNTER_ROOM ? (
        // In the band under the slide, centred in it: never over the slide's foot.
        <div
          data-testid="simpleslides-present-counter-band"
          className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-center transition-opacity duration-500"
          style={{ opacity: shown ? 1 : 0, height: band }}
        >
          <span
            data-testid="simpleslides-present-counter"
            data-shown={shown ? "true" : "false"}
            className="rounded-full bg-black/60 px-2.5 py-0.5 text-[12px] tabular-nums text-white/90"
          >
            {at + 1} / {count}
          </span>
        </div>
      ) : null}
      <button
        type="button"
        aria-label={t("end_presenting")}
        data-testid="simpleslides-present-exit"
        className="absolute right-3 top-3 rounded-full bg-black/60 p-2 text-white/90 transition-opacity duration-500 hover:text-white focus-visible:opacity-100"
        style={{ opacity: shown ? 1 : 0 }}
        onClick={(e) => {
          e.stopPropagation();
          exit();
        }}
      >
        <X size={18} aria-hidden />
      </button>
    </div>,
    document.body
  );
}
