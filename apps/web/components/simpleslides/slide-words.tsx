"use client";

/**
 * Editing on the slide (phase 1b, PLAN.md 2.3 and the mockup's "Hand edit"): click a word on the slide and type there.
 *
 * Built safely, as fallback (b) of PLAN.md 5.1 (SECURITY-FRAME.md): the slide is never loosened. It stays a fully
 * sandboxed picture (`sandbox=""`, no pointer events), and everything here lives in the app's own DOM, in a layer laid
 * over the picture (slide-frame.tsx), never inside the frame:
 *   - an invisible click target over each line of each stretch of words, where the server measured the page draws it
 *     (use-slide-boxes.ts, overlay.ts);
 *   - a plain-text editor opened exactly over the words clicked, in their font, size and colour as near as the app can
 *     draw them; what is typed goes through phase 1's saves (useHandWords: the words op, the server's checks), and the
 *     picture is drawn again after each pause, its boxes measured again;
 *   - each figure a locked chip in place ("Ask Moe to change figures, or pick another sourced figure": clicking it opens
 *     figure-picker.tsx, the slide's own sources' figures; 3.5.13), each chart a locked outline.
 * Tab goes to the next run of words, Shift+Tab back, Enter closes the editor, Esc puts back the words it opened on.
 *
 * Editing on the slide is the default (founder, 25 Nov): whenever the slide's boxes are measured, the words open on the
 * slide. The list (hand-editor.tsx, phase 1) is shown only when they can't be (use-slide-boxes.ts "none": no renderer,
 * the renderer down, or boxes that don't match the page's words), and behind a small "Edit as a list" link: the
 * keyboard and screen-reader way. Both use one useHandWords, so switching never loses or doubles a save.
 */

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { SlidesT } from "@/lib/api-simpleslides";
import { FigurePicker, type PickedFigure } from "./figure-picker";
import { HandList, WordsStatus, useHandWords } from "./hand-editor";
import { SlideOverlay } from "./slide-overlay";
import type { SlidePartAsk } from "./ask-moe";
import { useSlideBoxes } from "./use-slide-boxes";
import { figurePlaces } from "./words";

export type WordsMode = "slide" | "list";

type Props = Parameters<typeof useHandWords>[0] & {
  t: SlidesT;
  onOpenLatest: () => void;
  /** The layer over the large slide's picture (slide-frame.tsx), where the overlay is drawn. */
  layer: HTMLElement | null;
  /** The picture's width on screen, in px (its scale is this over 1280). */
  width: number;
  mode: WordsMode;
  onMode: (m: WordsMode) => void;
  /** 3.5.12: a part of the slide was clicked (its title, words, a figure, a chart): Moe is pointed at it. */
  onPart?: (part: SlidePartAsk) => void;
};

export function SlideWords({
  t,
  onOpenLatest,
  layer,
  width,
  mode,
  onMode,
  onPart,
  ...props
}: Props) {
  const words = useHandWords(props);
  const boxes = useSlideBoxes(props.documentId, props.slide, words.runs.length > 0);
  // 3.5.13: the figure picked to swap for another sourced one (its ref and place, as the page draws it).
  const [picking, setPicking] = useState<PickedFigure | null>(null);
  // What the last swap said (code's line: the slide, the figure and its source).
  const [figureLine, setFigureLine] = useState<string | null>(null);
  const places = useMemo(() => figurePlaces(props.slide.html), [props.slide.html]);
  useEffect(() => setPicking(null), [props.slide.id]);
  const onFigure = (f: { k: number; i: number; text: string }) => {
    const at = places.find((p) => p.k === f.k && p.i === f.i);
    if (at) setPicking({ ref: at.ref, nth: at.nth, text: f.text });
  };
  if (!words.runs.length) return null;
  // Measured runs that are the editor's own (use-slide-boxes.ts): every run, or the first ones (overlay.ts boxesMatch).
  const ready =
    boxes.status === "ready" &&
    boxes.boxes.runs.length > 0 &&
    boxes.boxes.runs.length <= words.runs.length;
  const onSlide = mode === "slide" && ready;
  // The list only when the analyst asked for it, or when the slide can't be edited on (its boxes can't be measured).
  const listShown = mode === "list" || boxes.status === "none";
  return (
    <section
      data-testid={listShown ? "simpleslides-hand-editor" : "simpleslides-words-bar"}
      aria-label={t("edit")}
      className="flex min-h-0 flex-col gap-2 border-t border-paper-parchment bg-paper-white px-4 py-2 text-[13px] text-ink-dark"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-ink-medium">
        <span className="min-w-0 flex-1">
          {onSlide ? t("editing_on_slide") : t("editing_hint")}
        </span>
        <WordsStatus words={words} slide={props.slide} t={t} onOpenLatest={onOpenLatest} />
        {ready ? (
          // A small secondary link: editing on the slide is the way; the list is there for the keyboard and readers.
          <button
            type="button"
            data-testid="simpleslides-words-mode"
            aria-pressed={mode === "list"}
            onClick={() => onMode(mode === "list" ? "slide" : "list")}
            className="text-[12px] text-ink-medium underline underline-offset-2 hover:text-ink-black focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent-amber"
          >
            {mode === "list" ? t("edit_on_slide") : t("edit_as_list")}
          </button>
        ) : null}
      </div>
      {figureLine && !picking ? (
        <p
          role="status"
          data-testid="simpleslides-figure-line"
          className="text-[12.5px] text-ink-dark"
        >
          {figureLine}
        </p>
      ) : null}
      {picking ? (
        <FigurePicker
          key={`${picking.ref}-${picking.nth}`}
          documentId={props.documentId}
          slide={props.slide.id}
          fig={picking}
          version={props.version}
          beforePick={words.flush}
          onSaved={(reply) => {
            props.onSaved(reply);
            setFigureLine(reply.line ?? null);
          }}
          refusalText={props.refusalText}
          onClose={() => setPicking(null)}
          t={t}
        />
      ) : null}
      {listShown ? <HandList words={words} t={t} onFigure={onFigure} /> : null}
      {onSlide && layer && boxes.status === "ready"
        ? createPortal(
            <SlideOverlay
              boxes={boxes.boxes}
              words={words}
              typed={props.slide.typed ?? []}
              width={width}
              t={t}
              onFigure={onFigure}
              {...(onPart ? { onPart } : {})}
            />,
            layer
          )
        : null}
    </section>
  );
}
