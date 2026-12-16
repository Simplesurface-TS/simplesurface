"use client";

/**
 * Click any figure to see the passage it comes from (PRD 3.5.14): on the deck, in Present and on a share link.
 *
 * The slide stays a fully sandboxed picture (`sandbox=""`, slide-frame.tsx): nothing here reaches into it. The server
 * measured where its page draws each figure (GET …/simpleslides/boxes, the renderer's /measure: the same boxes the
 * words editor lays its targets on); a button goes over each, in the app's own DOM, at the picture's scale. Clicked, it
 * opens a card with the figure as the slide prints it, the passage it was read from, its period and its sources: all
 * worked out by code from the deck's kit (API simpleslides/figure-passages.ts), no model call. On a share link a passage
 * from the sharer's own material is withheld, its source still named.
 *
 * When the page can't be measured now (no renderer, or boxes that don't match the page's words), no button is drawn and
 * the slide reads as before. The card is drawn where the figure is, inside the screen; a click outside it or Esc closes
 * it, and none of its clicks or keys reach the page under it (Present's own clicks and keys move the deck).
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ExternalLink, X } from "lucide-react";
import type { SlideBoxes, SlideFigure } from "@simplesurface/shared";
import { SLIDES_CHANGE_LINES_DEFAULT } from "@simplesurface/shared";
import type { SlidesT } from "@/lib/api-simpleslides";
import { boxesMatch, placeRect } from "./overlay";
import { figureRefs, wordRuns } from "./words";

/** Where a deck's figures come from, for one reader (the workspace, or a share link). */
export type FigureSource = {
  /** Every figure's card, by ref; null until read (or when it can't be). */
  figures: Record<string, SlideFigure> | null;
  /** A page's boxes as the server measured its stored page; null when it can't be measured now. */
  boxes: (slide: { id: string; html: string }) => Promise<SlideBoxes | null>;
};

/** The deck's lines with no Bench to read them from (a share link is read without an account). */
export const defaultSlidesT: SlidesT = (id, vars = {}) =>
  SLIDES_CHANGE_LINES_DEFAULT[id].replace(/\{\{([A-Za-z0-9_]+)\}\}/g, (m, n: string) =>
    Object.prototype.hasOwnProperty.call(vars, n) ? String(vars[n]) : m
  );

/** Boxes asked for already, per source's `boxes` and page (an id and its HTML): Present moves back and forth. */
const asked = new WeakMap<FigureSource["boxes"], Map<string, Promise<SlideBoxes | null>>>();
const KEEP = 60;

function boxesOnce(
  load: FigureSource["boxes"],
  slide: { id: string; html: string }
): Promise<SlideBoxes | null> {
  let m = asked.get(load);
  if (!m) asked.set(load, (m = new Map()));
  const key = `${slide.id}\0${slide.html}`;
  let p = m.get(key);
  if (!p) {
    p = Promise.resolve()
      .then(() => load(slide))
      .catch(() => null);
    // A null (the renderer down) is asked again next time.
    void p.then((b) => {
      if (!b) m!.delete(key);
    });
    m.set(key, p);
    while (m.size > KEEP) m.delete(m.keys().next().value!);
  }
  return p;
}

/** The page's measured boxes when they belong to its words (overlay.ts boxesMatch), else null. */
function useFigureBoxes(
  source: FigureSource | null | undefined,
  slide: { id: string; html: string } | null | undefined
): SlideBoxes | null {
  const [got, setGot] = useState<{ key: string; boxes: SlideBoxes | null } | null>(null);
  // Asked only once the deck's figures are read and the page shows one: no figure, nothing to measure.
  const load = source?.figures ? source.boxes : undefined;
  const id = slide?.id ?? "";
  const html = slide?.html ?? "";
  const key = `${id}\0${html}`;
  useEffect(() => {
    if (!load || !id || !html.includes("data-fig=")) return;
    let live = true;
    void boxesOnce(load, { id, html }).then((boxes) => {
      if (!live) return;
      const ok = boxes && boxes.figs.length && boxesMatch(boxes, wordRuns(html)) ? boxes : null;
      setGot({ key, boxes: ok });
    });
    return () => {
      live = false;
    };
  }, [load, id, html, key]);
  return got?.key === key ? got.boxes : null;
}

/** One figure on the page where it is drawn: its ref, the value it prints and the lines it takes (page px). */
type Spot = { ref: string; text: string; lines: SlideBoxes["figs"][number]["lines"] };

/** The measured figures that have a card, in reading order. */
export function spotsOf(
  boxes: SlideBoxes,
  html: string,
  figures: Record<string, SlideFigure>
): Spot[] {
  const refs = figureRefs(html);
  const out: Spot[] = [];
  for (const f of boxes.figs) {
    const ref = refs[f.k]?.[f.i];
    if (ref && figures[ref] && f.lines.length) out.push({ ref, text: f.text, lines: f.lines });
  }
  return out;
}

/** How far a spot reaches past its figure on each side (screen px): an easy target, even on a phone. */
const SPOT_PAD = 3;
/** A spot is never smaller than this (screen px), so a figure on a phone-width slide can still be tapped. */
export const SPOT_MIN = 24;

/** A figure's line on screen as its button covers it: padded, and grown about its centre to SPOT_MIN. */
export function spotRect(r: { left: number; top: number; width: number; height: number }) {
  const w = Math.max(r.width + 2 * SPOT_PAD, SPOT_MIN);
  const h = Math.max(r.height + 2 * SPOT_PAD, SPOT_MIN);
  return {
    left: r.left + r.width / 2 - w / 2,
    top: r.top + r.height / 2 - h / 2,
    width: w,
    height: h,
  };
}

/** The card's widest, and the gap kept to the screen's edge (px). */
const CARD_W = 340;
const EDGE = 8;

/**
 * The buttons over a page's figures, laid over its picture: the layer is placed by the caller over the picture's page
 * (inside its 1px border), `width` the picture's width on screen.
 */
function FigureSpots({
  boxes,
  html,
  figures,
  width,
  t,
  note,
  portal,
}: {
  boxes: SlideBoxes;
  html: string;
  figures: Record<string, SlideFigure>;
  width: number;
  t: SlidesT;
  /** A line the card adds at its foot (the editor's "Ask Moe to change figures"). */
  note?: string;
  /** Where the card is drawn; by default the element shown full screen (Present's box), else the page's body. */
  portal?: HTMLElement | null;
}) {
  const scale = width / 1280;
  const spots = useMemo(() => spotsOf(boxes, html, figures), [boxes, html, figures]);
  const [open, setOpen] = useState<{ ref: string; at: DOMRect; from: HTMLElement } | null>(null);
  if (!spots.length) return null;
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <div
      data-testid="simpleslides-figure-spots"
      style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 11 }}
    >
      {spots.flatMap((s, n) =>
        s.lines.map((line, j) => {
          const r = spotRect(placeRect(line, scale));
          return (
            <button
              key={`${s.ref}-${n}-${j}`}
              type="button"
              data-testid="simpleslides-figure-spot"
              data-ref={s.ref}
              aria-label={t("figure_open", { figure: s.text })}
              aria-haspopup="dialog"
              aria-expanded={open?.ref === s.ref}
              // One stop per figure in the tab order (its first line); the rest are for the pointer.
              tabIndex={j === 0 ? 0 : -1}
              aria-hidden={j > 0 ? true : undefined}
              onClick={(e) => {
                e.stopPropagation();
                const el = e.currentTarget;
                setOpen((o) =>
                  o?.ref === s.ref ? null : { ref: s.ref, at: el.getBoundingClientRect(), from: el }
                );
              }}
              // Present moves on Enter and space, and on a tap: on a figure they open its card only.
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") e.stopPropagation();
              }}
              onTouchEnd={stop}
              className="cursor-pointer rounded-[3px] border-0 bg-transparent p-0 outline-none hover:bg-accent-amber/15 hover:outline hover:outline-1 hover:outline-accent-amber focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-amber"
              style={{ position: "absolute", pointerEvents: "auto", ...r }}
            />
          );
        })
      )}
      {open && figures[open.ref] ? (
        <FigureCard
          figure={figures[open.ref]!}
          at={open.at}
          t={t}
          note={note}
          portal={portal}
          onClose={() => {
            const from = open.from;
            setOpen(null);
            from.focus?.();
          }}
        />
      ) : null}
    </div>
  );
}

/** Where the card goes: under the figure when it fits, else over it; always inside the screen. */
export function cardPlace(
  at: { left: number; top: number; bottom: number },
  card: { w: number; h: number },
  screen: { w: number; h: number }
): { left: number; top: number } {
  const left = Math.max(EDGE, Math.min(at.left, screen.w - card.w - EDGE));
  const below = at.bottom + 6;
  const above = at.top - 6 - card.h;
  const top =
    below + card.h <= screen.h - EDGE
      ? below
      : above >= EDGE
        ? above
        : Math.max(EDGE, screen.h - card.h - EDGE);
  return { left, top };
}

function FigureCard({
  figure,
  at,
  t,
  note,
  portal,
  onClose,
}: {
  figure: SlideFigure;
  at: DOMRect;
  t: SlidesT;
  note?: string;
  portal?: HTMLElement | null;
  onClose: () => void;
}) {
  const card = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const screenW = typeof window === "undefined" ? 1280 : window.innerWidth;
  const w = Math.min(CARD_W, screenW - 2 * EDGE);

  useLayoutEffect(() => {
    const h = card.current?.offsetHeight ?? 0;
    setPlace(
      cardPlace(at, { w, h }, { w: window.innerWidth || 1280, h: window.innerHeight || 720 })
    );
    close.current?.focus();
  }, [at, w]);

  const swallow = (e: React.SyntheticEvent) => e.stopPropagation();
  const body = (
    // Nothing done on the card or the shade under it reaches the page (Present moves on clicks, taps and keys). Not a
    // control: it only keeps the card's events to itself; the card is a dialog, and its close button is the control.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div
      onClick={swallow}
      onTouchStart={swallow}
      onTouchEnd={swallow}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          onClose();
        }
      }}
      onMouseMove={swallow}
    >
      <div
        data-testid="simpleslides-figure-shade"
        aria-hidden
        className="fixed inset-0 z-[1100]"
        onClick={onClose}
      />
      <div
        ref={card}
        role="dialog"
        aria-label={t("figure_from")}
        data-testid="simpleslides-figure-card"
        className="fixed z-[1101] max-h-[70vh] overflow-y-auto rounded-lg border border-paper-parchment bg-paper-white p-3 text-left text-[13px] leading-[1.5] text-ink-dark shadow-lg"
        style={{
          width: w,
          left: place?.left ?? -9999,
          top: place?.top ?? 0,
          visibility: place ? "visible" : "hidden",
        }}
      >
        <div className="flex items-start justify-between gap-2">
          <span className="text-[11px] font-medium uppercase tracking-wide text-ink-medium">
            {t("figure_from")}
          </span>
          <button
            ref={close}
            type="button"
            aria-label={t("figure_close")}
            data-testid="simpleslides-figure-close"
            onClick={onClose}
            className="-m-1 rounded p-1 text-ink-medium hover:bg-paper-sand hover:text-ink-black focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-amber"
          >
            <X size={14} aria-hidden />
          </button>
        </div>
        <p
          data-testid="simpleslides-figure-value"
          className="mt-1 font-mono text-[18px] font-medium tabular-nums text-ink-black"
        >
          {figure.value}
        </p>
        {figure.passage ? (
          <blockquote
            data-testid="simpleslides-figure-passage"
            className="mt-2 border-l-2 border-accent-amber pl-3 text-ink-dark"
          >
            {figure.passage}
          </blockquote>
        ) : (
          <p data-testid="simpleslides-figure-no-passage" className="mt-2 text-ink-medium">
            {figure.withheld ? t("figure_withheld") : t("figure_no_passage")}
          </p>
        )}
        {figure.period ? (
          <p className="mt-1.5 text-[12px] text-ink-medium">
            {t("figure_period", { period: figure.period })}
          </p>
        ) : null}
        {figure.sources.length ? (
          <ul className="mt-2 space-y-1" data-testid="simpleslides-figure-sources">
            {figure.sources.map((s) => (
              <li key={`${s.name}${s.url ?? ""}`} className="text-[12px] text-ink-medium">
                {s.url ? (
                  <a
                    href={s.url}
                    target="_blank"
                    rel="noopener noreferrer nofollow"
                    className="inline-flex items-center gap-1 break-all text-ink-black underline decoration-paper-parchment underline-offset-2 hover:decoration-accent-amber"
                  >
                    {s.name}
                    <ExternalLink size={11} aria-hidden className="shrink-0" />
                  </a>
                ) : (
                  <span className="text-ink-black">{s.name}</span>
                )}
                {[s.publisher, s.year].filter(Boolean).length ? (
                  <span> · {[s.publisher, s.year].filter(Boolean).join(", ")}</span>
                ) : null}
              </li>
            ))}
          </ul>
        ) : figure.passage ? (
          <p className="mt-2 text-[12px] text-ink-medium">{t("figure_no_source")}</p>
        ) : null}
        {note ? <p className="mt-2 text-[12px] text-ink-medium">{note}</p> : null}
      </div>
    </div>
  );
  if (typeof document === "undefined") return null;
  // In full screen only the element shown full screen is drawn (Present's box): the card goes in it.
  return createPortal(
    body,
    portal ?? (document.fullscreenElement as HTMLElement | null) ?? document.body
  );
}

/**
 * The figure buttons over one page, when its boxes are measured and its figures read: placed over the picture's page
 * inside its 1px border, as the words editor's layer is (slide-frame.tsx).
 */
export function PageFigures({
  source,
  slide,
  width,
  t,
  note,
  portal,
}: {
  source: FigureSource | null | undefined;
  slide: { id: string; html: string };
  width: number;
  t: SlidesT;
  note?: string;
  portal?: HTMLElement | null;
}) {
  const boxes = useFigureBoxes(source, slide);
  const figures = source?.figures;
  if (!boxes || !figures || width <= 0) return null;
  return (
    <div
      style={{
        position: "absolute",
        left: 1,
        top: 1,
        width: width - 2,
        height: (width * 9) / 16 - 2,
        pointerEvents: "none",
      }}
    >
      <FigureSpots
        boxes={boxes}
        html={slide.html}
        figures={figures}
        width={width}
        t={t}
        note={note}
        portal={portal}
      />
    </div>
  );
}
