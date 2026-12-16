"use client";

/**
 * Move and resize on a slide (3.5.13): while editing, "Move and resize" under the large slide turns the slide into its
 * parts (the title and each body block), each outlined where the server measured it. Drag a part to move it, or its
 * corner handle to make it wider or narrower; it snaps to the grid, the page's margins and centre lines and the other
 * parts' edges and centres (arrange.ts), with the guide it took drawn while dragging; Alt places it freely. With a part
 * selected the arrow keys nudge it (Shift: by the grid), saved once the keys pause. "Put back" returns a part to where
 * the slide lays it. Each placement is one change saved as a version (PATCH op "place"); its words and figures are
 * unchanged, and the server draws it (a style code writes on the part), so Present and the downloads show it too.
 *
 * Built like the words overlay (slide-words.tsx): the slide is never loosened. It stays a fully sandboxed picture, and
 * the handles live in the app's own DOM, in the layer laid over it (slide-frame.tsx). While arranging, the handles take
 * the slide's clicks, so words are typed again once it is Done.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Move } from "lucide-react";
import { Button } from "@simplesurface/ui";
import {
  SIMPLESLIDES_PAGE,
  type SimplePartPlace,
  type SimpleSlide,
  type SimpleSlidesChangeReply,
  type SlideRect,
} from "@simplesurface/shared";
import { apiSlidesOp, type SlidesT } from "@/lib/api-simpleslides";
import {
  GRID_PX,
  columnOf,
  guidesFor,
  partBoxes,
  placeAfter,
  snapMove,
  snapResize,
  type Snapped,
} from "./arrange";
import { useSlideBoxes } from "./use-slide-boxes";

/** How long the arrow keys pause before a nudge is saved. */
const NUDGE_SAVE_MS = 500;

type Drag = {
  key: string;
  mode: "move" | "resize";
  x: number;
  y: number;
  from: SlideRect;
  moved: boolean;
  /** Where the drag has the part now, snapped. */
  to?: SlideRect;
};
type Ghost = { key: string; mode: "move" | "resize"; snapped: Snapped; from: SlideRect };

export function SlideArrange({
  documentId,
  slide,
  layer,
  width,
  version,
  t,
  onSaved,
  onLine,
  refusalText,
  beforeChange,
}: {
  documentId: string;
  slide: SimpleSlide;
  /** The layer over the large slide's picture (slide-frame.tsx), where the handles are drawn. */
  layer: HTMLElement | null;
  /** The picture's width on screen, in px (its scale is this over 1280). */
  width: number;
  version: () => number;
  t: SlidesT;
  onSaved: (reply: SimpleSlidesChangeReply) => void;
  onLine: (line: string | null) => void;
  refusalText: (err: unknown) => { text: string };
  /** Typed words saved first (a placement is a version of its own). */
  beforeChange?: () => Promise<unknown> | void;
}) {
  const [on, setOn] = useState(false);
  const [sel, setSel] = useState<string | null>(null);
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const [busy, setBusy] = useState(false);
  const drag = useRef<Drag | null>(null);
  const nudge = useRef<{ key: string; dx: number; dy: number; from: SlideRect } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const boxes = useSlideBoxes(documentId, slide, on);
  const parts = useMemo(
    () => (boxes.status === "ready" ? partBoxes(boxes.html, boxes.boxes) : []),
    [boxes]
  );
  const scale = width / SIMPLESLIDES_PAGE.w;
  const placed = slide.place?.parts ?? {};

  // The slide drawn again (a placement saved, words typed): the ghost gives way to where the part is drawn now.
  useEffect(() => {
    if (!drag.current && !nudge.current) setGhost(null);
  }, [boxes]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );

  const save = async (key: string, place: SimplePartPlace | null) => {
    setBusy(true);
    onLine(null);
    try {
      await beforeChange?.();
      const reply = await apiSlidesOp(documentId, {
        op: "place",
        slide: slide.id,
        part: key,
        place,
        version: version(),
      });
      onSaved(reply);
      onLine(reply.line);
    } catch (err) {
      setGhost(null);
      onLine(refusalText(err).text);
    } finally {
      setBusy(false);
    }
  };

  const others = (key: string) => parts.filter((p) => p.key !== key).map((p) => p.box);
  // W2-A: the page's own column (a Style's rail or panel moves it) is what a part snaps to.
  const column = useMemo(() => columnOf(slide.html), [slide.html]);
  const nameOf = (key: string) =>
    key === "t" ? t("arrange_title") : t("arrange_block", { n: key.slice(1) });

  const start = (e: React.PointerEvent, key: string, mode: Drag["mode"], from: SlideRect) => {
    if (busy || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    setSel(key);
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    drag.current = { key, mode, x: e.clientX, y: e.clientY, from, moved: false };
  };
  const moveTo = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = (e.clientX - d.x) / scale;
    const dy = (e.clientY - d.y) / scale;
    if (!d.moved && Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    d.moved = true;
    const g = guidesFor(others(d.key), column);
    const snapped =
      d.mode === "move"
        ? snapMove({ ...d.from, x: d.from.x + dx, y: d.from.y + dy }, g, e.altKey)
        : snapResize(d.from, d.from.w + dx, g, e.altKey);
    d.to = snapped.rect;
    setGhost({ key: d.key, mode: d.mode, snapped, from: d.from });
  };
  const end = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    (e.currentTarget as Element).releasePointerCapture?.(e.pointerId);
    const to = d.to;
    const same = (a: number, b: number) => Math.round(a) === Math.round(b);
    if (!d.moved || !to || (same(to.x, d.from.x) && same(to.y, d.from.y) && same(to.w, d.from.w)))
      return setGhost(null);
    void save(d.key, placeAfter(placed[d.key], d.from, to, d.mode === "resize"));
  };

  const onKey = (e: React.KeyboardEvent, key: string, from: SlideRect) => {
    const step = e.shiftKey ? GRID_PX : 1;
    const by: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    if (e.key === "Escape") {
      e.stopPropagation();
      setSel(null);
      return;
    }
    const d = by[e.key];
    if (!d || busy) return;
    // The viewer's own arrow keys move between slides: these are the part's.
    e.preventDefault();
    e.stopPropagation();
    const n =
      nudge.current && nudge.current.key === key ? nudge.current : { key, dx: 0, dy: 0, from };
    n.dx += d[0];
    n.dy += d[1];
    nudge.current = n;
    const rect = snapMove(
      { ...from, x: from.x + n.dx, y: from.y + n.dy },
      guidesFor([], column),
      true
    ).rect;
    setGhost({ key, mode: "move", snapped: { rect, lines: { x: [], y: [] } }, from });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const done = nudge.current;
      nudge.current = null;
      if (!done) return;
      const to = snapMove(
        { ...done.from, x: done.from.x + done.dx, y: done.from.y + done.dy },
        guidesFor([], column),
        true
      ).rect;
      void save(done.key, placeAfter(placed[done.key], done.from, to, false));
    }, NUDGE_SAVE_MS);
  };

  const px = (r: SlideRect): React.CSSProperties => ({
    position: "absolute",
    left: r.x * scale,
    top: r.y * scale,
    width: r.w * scale,
    height: r.h * scale,
  });

  const overlay =
    on && layer && boxes.status === "ready"
      ? createPortal(
          // While arranging, the parts take the slide's clicks; a click on no part lets the selection go.
          <div
            data-testid="simpleslides-arrange-layer"
            style={{ position: "absolute", inset: 0, pointerEvents: "auto", zIndex: 40 }}
            onPointerDown={(e) => {
              if (e.target === e.currentTarget) setSel(null);
            }}
          >
            {parts.map((p) => {
              const shown = ghost?.key === p.key ? ghost.snapped.rect : p.box;
              const isSel = sel === p.key;
              return (
                <div
                  key={p.key}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSel}
                  aria-label={t("arrange_part", { part: nameOf(p.key) })}
                  data-testid="simpleslides-arrange-part"
                  data-part={p.key}
                  className={`cursor-move rounded-[2px] outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-amber ${
                    isSel
                      ? "ring-2 ring-accent-amber"
                      : "ring-1 ring-dashed ring-ink-light/60 hover:ring-accent-amber"
                  }`}
                  style={{ ...px(shown), touchAction: "none" }}
                  onFocus={() => setSel(p.key)}
                  onPointerDown={(e) => start(e, p.key, "move", p.box)}
                  onPointerMove={moveTo}
                  onPointerUp={end}
                  onPointerCancel={() => {
                    drag.current = null;
                    setGhost(null);
                  }}
                  onKeyDown={(e) => onKey(e, p.key, p.box)}
                >
                  {isSel ? (
                    <span
                      data-testid="simpleslides-arrange-resize"
                      aria-hidden
                      className="absolute -bottom-1.5 -right-1.5 h-3 w-3 cursor-ew-resize rounded-[2px] border border-paper-white bg-accent-amber"
                      style={{ touchAction: "none" }}
                      onPointerDown={(e) => start(e, p.key, "resize", p.box)}
                      onPointerMove={moveTo}
                      onPointerUp={end}
                    />
                  ) : null}
                </div>
              );
            })}
            {ghost
              ? [
                  ...ghost.snapped.lines.x.map((x) => (
                    <span
                      key={`x${x}`}
                      data-testid="simpleslides-arrange-guide"
                      aria-hidden
                      className="pointer-events-none absolute top-0 h-full bg-accent-amber"
                      style={{ left: x * scale, width: 1 }}
                    />
                  )),
                  ...ghost.snapped.lines.y.map((y) => (
                    <span
                      key={`y${y}`}
                      data-testid="simpleslides-arrange-guide"
                      aria-hidden
                      className="pointer-events-none absolute left-0 w-full bg-accent-amber"
                      style={{ top: y * scale, height: 1 }}
                    />
                  )),
                ]
              : null}
          </div>,
          layer
        )
      : null;

  return (
    <div
      data-testid="simpleslides-arrange-bar"
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-paper-parchment bg-paper-white px-4 py-1.5 text-[12px] text-ink-medium"
    >
      <Button
        type="button"
        size="xs"
        variant="secondary"
        data-testid="simpleslides-arrange-toggle"
        aria-pressed={on}
        onClick={() => {
          setOn((o) => !o);
          setSel(null);
          setGhost(null);
        }}
      >
        <Move size={12} aria-hidden className="mr-1" />
        {on ? t("arrange_done") : t("arrange")}
      </Button>
      {on ? (
        <span className="min-w-0 flex-1">{busy ? t("arrange_saving") : t("arrange_hint")}</span>
      ) : null}
      {on && sel && placed[sel] ? (
        <button
          type="button"
          data-testid="simpleslides-arrange-reset"
          disabled={busy}
          className="text-[12px] text-ink-medium underline underline-offset-2 hover:text-ink-black"
          onClick={() => void save(sel, null)}
        >
          {t("arrange_reset")}
        </button>
      ) : null}
      {overlay}
    </div>
  );
}
