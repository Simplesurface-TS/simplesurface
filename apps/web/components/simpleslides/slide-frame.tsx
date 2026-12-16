"use client";

/**
 * One simpleslides page on screen (slice 1): the server's HTML in a sandboxed frame with no permissions at all (no
 * script, no same origin, no forms, no navigation) and a CSP inside it that allows no network, drawn at 1280 × 720
 * and scaled to `width`. The frame takes no pointer events: clicks and keys stay with the page around it. Page HTML is
 * never put in the app's own DOM.
 *
 * Editing spike (phase 0, behind NEXT_PUBLIC_SIMPLESLIDES_EDIT_FRAME=1: on in the staging build, off on live): with `edit` given, the
 * frame is loosened to `sandbox="allow-same-origin"` only (scripts, forms, pop-ups and navigation stay off) and takes
 * pointer events, so the app can wire the page for editing from outside (frame-edit.ts). Only the large slide ever
 * passes `edit`; thumbnails and readers stay fully sandboxed. See SECURITY-FRAME.md in the plan's folder.
 *
 * A page drawn again (a save of typed words, a look switch, a change by Moe) keeps its picture until the new one has
 * loaded (staging walk, 26 Nov: slides stood blank for 20–60 s after every edit while their frames loaded again on a
 * busy page): the new page loads in a second frame laid over the first, hidden, and takes its place once its `load`
 * fires (or after FRAME_SWAP_MS at the most, so a frame that never says it loaded is still shown). Each frame swaps on
 * its own, so every page on screen is shown as soon as it is ready, never waiting for the others.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  SIMPLESLIDES_PAGE,
  simpleSlideDoc,
  type SimpleDeck,
  type SimpleSlide,
} from "@simplesurface/shared";
import { editFrameSpikeOn, wireEditFrame, type EditFrameEvents } from "./frame-edit";

/**
 * The longest a page drawn again waits for its frame's `load` before it is shown anyway, in ms: a last resort only. A
 * srcdoc frame always fires `load`, and on a busy page that takes 15–40 s (staging walk, 26 Nov: after a hand edit,
 * slides went blank at 4 s, the frame shown before its page had loaded, until each load came). The old picture stays
 * until then.
 */
export const FRAME_SWAP_MS = 90_000;

/** The pages a frame box holds: the one shown, and the one loading over it (when a page is drawn again). */
type Layer = { n: number; doc: string };

/**
 * The page documents a frame box shows: the last one loaded first, the newest last. A new `doc` is added on top; it
 * becomes the only one once it has loaded (`loaded(n)`), or after FRAME_SWAP_MS.
 */
export function useBufferedDoc(doc: string): { layers: Layer[]; loaded: (n: number) => void } {
  const [layers, setLayers] = useState<Layer[]>(() => [{ n: 0, doc }]);
  const shown = layers[0]!;
  const top = layers[layers.length - 1]!;
  // Drawn again while the render runs (React's state from props): back to the page shown, or a newer page on top (one
  // still loading is dropped for it). Set during render, so the frame box never commits with the page it no longer has.
  if (top.doc !== doc) setLayers(shown.doc === doc ? [shown] : [shown, { n: top.n + 1, doc }]);
  const loaded = useCallback(
    (n: number) =>
      setLayers((ls) => {
        const at = ls.findIndex((l) => l.n === n);
        return at > 0 ? ls.slice(at) : ls;
      }),
    []
  );
  const pending = layers.length > 1 ? top.n : null;
  useEffect(() => {
    if (pending === null) return;
    const t = setTimeout(() => loaded(pending), FRAME_SWAP_MS);
    return () => clearTimeout(t);
  }, [pending, loaded]);
  return { layers, loaded };
}

export function SlideFrame({
  deck,
  slide,
  width,
  title,
  edit,
  layer,
}: {
  /** The deck's stylesheet, and its pictures (their data: URIs fill the page's picture slots). */
  deck: Pick<SimpleDeck, "css"> & Partial<Pick<SimpleDeck, "pictures">>;
  slide: Pick<SimpleSlide, "html">;
  width: number;
  title: string;
  /** The editing spike's events: the large slide only, and only with the spike's flag on. */
  edit?: EditFrameEvents;
  /**
   * Editing on the slide (phase 1b): a layer laid over the picture, in the app's own DOM, for the overlay editor
   * (slide-words.tsx). The frame itself is unchanged by it: still `sandbox=""`, still no pointer events.
   */
  layer?: (el: HTMLDivElement | null) => void;
}) {
  const scale = width / SIMPLESLIDES_PAGE.w;
  const editing = !!edit && editFrameSpikeOn();
  const frame = useRef<HTMLIFrameElement>(null);
  const events = useRef(edit);
  events.current = edit;
  const doc = simpleSlideDoc(deck, slide);
  const { layers, loaded } = useBufferedDoc(doc);

  useEffect(() => {
    const el = frame.current;
    if (!editing || !el) return;
    let undo: (() => void) | null = null;
    const wire = () => {
      undo?.();
      const d = el.contentDocument;
      undo = d
        ? wireEditFrame(d, {
            select: (p) => events.current?.select?.(p),
            words: (p) => events.current?.words?.(p),
          })
        : null;
    };
    // A srcdoc frame may already be loaded by the time this runs; it loads again for every new page.
    if (el.contentDocument?.readyState === "complete" && el.contentDocument.body?.childElementCount)
      wire();
    el.addEventListener("load", wire);
    return () => {
      el.removeEventListener("load", wire);
      undo?.();
    };
  }, [editing, doc]);

  const height = SIMPLESLIDES_PAGE.h * scale;
  const frameStyle = (shown: boolean): React.CSSProperties => ({
    width: SIMPLESLIDES_PAGE.w,
    height: SIMPLESLIDES_PAGE.h,
    border: 0,
    transform: `scale(${scale})`,
    transformOrigin: "top left",
    pointerEvents: editing && shown ? "auto" : "none",
    display: "block",
    ...(shown ? {} : { position: "absolute", left: 0, top: 0, visibility: "hidden" }),
  });
  const frameBox = (
    <div
      className="relative overflow-hidden rounded-[2px] border border-paper-parchment bg-white"
      // A double-click on the picture never selects the app's page around it (the frame takes no pointer events).
      style={{ width, height, userSelect: "none" }}
    >
      {editing ? (
        <iframe
          ref={frame}
          title={title}
          // The spike's one loosening: the app may reach in. Never allow-scripts (with it, the page could lift its own
          // sandbox), never forms, pop-ups or top navigation.
          sandbox="allow-same-origin"
          srcDoc={doc}
          // Out of the tab order either way: a click into the page focuses its words while editing.
          tabIndex={-1}
          style={frameStyle(true)}
        />
      ) : (
        layers.map((l, k) => {
          const shown = k === 0;
          return (
            <iframe
              key={l.n}
              title={shown ? title : `${title} (drawing)`}
              sandbox=""
              srcDoc={l.doc}
              tabIndex={-1}
              aria-hidden
              data-frame-loading={shown ? undefined : "true"}
              onLoad={shown ? undefined : () => loaded(l.n)}
              style={frameStyle(shown)}
            />
          );
        })
      )}
    </div>
  );
  if (!layer) return frameBox;
  return (
    <div style={{ position: "relative", width, height }}>
      {frameBox}
      {/* Inside the 1px border, where the frame's page starts: the page's px times `scale` land on its words. */}
      <div
        ref={layer}
        data-testid="simpleslides-overlay-layer"
        style={{
          position: "absolute",
          left: 1,
          top: 1,
          width: width - 2,
          height: height - 2,
          pointerEvents: "none",
        }}
      />
    </div>
  );
}
