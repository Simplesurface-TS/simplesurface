"use client";

/**
 * Editing on the slide (phase 1b): the overlay laid over the slide's sandboxed picture (slide-words.tsx says how it is
 * used). Everything here is the app's own DOM, in the layer beside the frame (slide-frame.tsx), never inside it:
 * invisible click targets over each line of words, the plain-text editor opened over the words clicked, each figure a
 * locked chip in place and each chart a locked outline. It reads and types the words through `words` (useHandWords),
 * so it holds no saves of its own, and it imports nothing that talks to the server.
 */

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { BarChart3, Lock } from "lucide-react";
import type { SlideBoxes, SlideRunBox } from "@simplesurface/shared";
import type { SlidesT } from "@/lib/api-simpleslides";
import type { HandWords } from "./hand-editor";
import {
  editorFamily,
  editorPlace,
  mapMarks,
  markPieces,
  marksFromTags,
  markStyle,
  placeRect,
  targetsOf,
  type DrawnMark,
} from "./overlay";
import { typedOverEnd } from "./words";
import type { SlidePartAsk } from "./ask-moe";

/** Every part of the overlay is placed inline and takes the pointer itself (the layer under it takes none). */
const AT: React.CSSProperties = { position: "absolute", pointerEvents: "auto" };

/** What the overlay reads and types the words through: useHandWords' own (its runs carry the page's own tags). */
type OverlayWords = Pick<HandWords, "wordsOf" | "type" | "setRun"> & {
  runs?: HandWords["runs"];
  stayed?: HandWords["stayed"];
};

/**
 * Each stretch of a run's marks as drawn, and the words they were measured on: the renderer's (exact, as the browser
 * drew them), else the page's own tags (words.ts), else none.
 */
function drawnMarksOf(
  run: SlideRunBox,
  words: OverlayWords
): { was: string; marks: DrawnMark[] }[] {
  if (run.marks)
    return run.segs.map((was, i) => ({
      was,
      marks: run.marks![i] ?? [],
    }));
  const own = words.runs?.find((r) => r.k === run.k);
  return run.segs.map((was, i) => ({
    was: own?.segs[i] ?? was,
    marks: own ? marksFromTags(own.tags[i] ?? [], run.font, run.title) : [],
  }));
}

/** The overlay over the picture: click targets, the open editor, locked figures and charts. */
export function SlideOverlay({
  boxes,
  words,
  typed,
  width,
  t,
  onFigure,
  onPart,
}: {
  boxes: SlideBoxes;
  words: OverlayWords;
  typed: string[];
  width: number;
  t: SlidesT;
  /** 3.5.13: a figure clicked (run `k`'s figure `i`), to pick another sourced figure for it. Absent: figures only say so. */
  onFigure?: (f: { k: number; i: number; text: string }) => void;
  /** 3.5.12: a part clicked (the title, words, a figure, a chart), so Moe can be pointed at it. */
  onPart?: (part: SlidePartAsk) => void;
}) {
  const scale = width / 1280;
  const [open, setOpen] = useState<{ k: number; i: number } | null>(null);
  // The deck read again (Moe's polish) moved the open run's line: its typed words moved with it (useHandWords rebase),
  // but this box, by place, would now type on (and Esc put its words back into) another line. It closes.
  const stayed = words.stayed;
  useEffect(() => {
    if (stayed) setOpen((o) => (o && stayed.has(o.k) ? o : null));
  }, [stayed]);
  const layer = useRef<HTMLDivElement>(null);
  const targets = targetsOf(boxes, scale);
  /** Runs that have somewhere on the slide to click, in reading order (Tab's order). */
  const reachable = boxes.runs.filter((r) => r.segLines.some((l) => l.length));

  const focusTarget = (k: number) =>
    requestAnimationFrame(() =>
      layer.current?.querySelector<HTMLElement>(`[data-target-run="${k}"]`)?.focus()
    );
  const step = (k: number, by: 1 | -1) => {
    const at = reachable.findIndex((r) => r.k === k);
    const next = reachable[at + by];
    if (next) setOpen({ k: next.k, i: by === 1 ? 0 : next.segs.length - 1 });
    else {
      setOpen(null);
      focusTarget(k);
    }
  };

  const run = open ? boxes.runs.find((r) => r.k === open.k) : undefined;
  /** The part a click landed on, by the marks its target carries, for Moe (3.5.12). */
  const partClicked = (el: HTMLElement) => {
    if (!onPart) return;
    const fig = el.closest<HTMLElement>("[data-fig-k]");
    if (fig) {
      const f = boxes.figs.find(
        (x) => String(x.k) === fig.dataset.figK && String(x.i) === fig.dataset.figI
      );
      if (f) onPart({ part: { kind: "figure", ref: f.text.slice(0, 80) }, text: f.text });
      return;
    }
    if (el.closest("[data-chart-lock]")) return onPart({ part: { kind: "chart" } });
    const at = el.closest<HTMLElement>("[data-target-run]");
    const r = at ? boxes.runs.find((x) => String(x.k) === at.dataset.targetRun) : undefined;
    if (r)
      onPart({
        part: { kind: r.title ? "title" : "words" },
        // Its words with its figures where they fall, as the slide reads.
        text: (words.wordsOf(r.k) ?? r.segs).map((w, i) => w + (r.figs[i] ?? "")).join(""),
      });
  };
  return (
    // The layer takes no pointer itself; a click on one of its parts bubbles here (the part is named for Moe).
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
    <div
      ref={layer}
      onClick={(e) => partClicked(e.target as HTMLElement)}
      data-testid="simpleslides-overlay"
      // Placed inline, not by class: where a target sits never depends on a stylesheet having loaded.
      style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
    >
      {boxes.charts.map((c, n) => {
        const r = placeRect(c.box, scale);
        return (
          <div
            key={`c${n}`}
            data-testid="simpleslides-chart-lock"
            data-chart-lock={n}
            title={t("chart_locked")}
            className="group rounded-[2px] outline outline-1 outline-dashed outline-transparent hover:outline-accent-amber"
            style={{ ...AT, left: r.left, top: r.top, width: r.width, height: r.height }}
          >
            <span className="absolute right-1 top-1 hidden items-center gap-1 rounded-full bg-paper-white/95 px-2 py-0.5 text-[11px] text-ink-dark shadow-sm group-hover:inline-flex">
              <BarChart3 size={11} aria-hidden />
              {t("chart_locked")}
            </span>
          </div>
        );
      })}
      {targets
        .filter((g) => g.k !== open?.k)
        .map((g, n) => (
          <button
            key={`t${g.k}-${g.i}-${n}`}
            type="button"
            data-testid="simpleslides-target"
            data-target-run={g.k}
            aria-label={t("edit_words", {
              words: (words.wordsOf(g.k) ?? []).join(" … ").trim().slice(0, 80),
            })}
            // One stop per run in the tab order (its first line); the rest are for the pointer.
            tabIndex={targets.findIndex((x) => x.k === g.k) === n ? 0 : -1}
            onClick={() => setOpen({ k: g.k, i: g.i })}
            className="cursor-text rounded-[2px] border-0 bg-transparent p-0 outline-none hover:outline hover:outline-1 hover:outline-dashed hover:outline-ink-light focus-visible:outline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent-amber"
            style={{
              ...AT,
              left: g.rect.left,
              top: g.rect.top,
              width: g.rect.width,
              height: g.rect.height,
            }}
          />
        ))}
      {boxes.figs.flatMap((f) =>
        f.lines.map((line, n) => {
          const r = placeRect(line, scale);
          // 3.5.13: with a picker, a figure is a button that offers the slide's other sourced figures (never typing).
          const pick = onFigure ? () => onFigure({ k: f.k, i: f.i, text: f.text }) : null;
          const hint = t(pick ? "figure_hint" : "figure_ask");
          const place: React.CSSProperties = {
            ...AT,
            zIndex: 10,
            left: r.left - 1,
            top: r.top - 1,
            width: r.width + 2,
            height: r.height + 2,
          };
          const marks = (
            <>
              {n === 0 ? (
                <Lock
                  size={9}
                  aria-hidden
                  // On the slide's own white in both themes, as the slide is.
                  className="absolute -right-1 -top-1 rounded-full p-[1px] shadow-sm"
                  style={{ background: "#ffffff", color: "#5f5a52" }}
                />
              ) : null}
              <span
                role="tooltip"
                className="absolute left-0 top-full z-20 mt-1 hidden whitespace-nowrap rounded-md border border-paper-parchment bg-paper-white px-2 py-1 text-left text-[11.5px] font-normal text-ink-dark shadow-md group-hover:block"
              >
                {hint}
              </span>
            </>
          );
          const look =
            "group rounded-[2px] outline outline-1 outline-transparent hover:bg-accent-amber/10 hover:outline-accent-amber";
          return pick ? (
            <button
              key={`f${f.k}-${f.i}-${n}`}
              type="button"
              data-testid="simpleslides-fig-lock"
              data-fig-k={f.k}
              data-fig-i={f.i}
              aria-label={`${f.text}: ${hint}`}
              aria-hidden={n > 0 ? true : undefined}
              // One stop per figure in the tab order (its first line); the rest are for the pointer.
              tabIndex={n === 0 ? 0 : -1}
              onClick={pick}
              className={`${look} cursor-pointer border-0 bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-accent-amber`}
              style={place}
            >
              {marks}
            </button>
          ) : (
            <span
              key={`f${f.k}-${f.i}-${n}`}
              data-testid="simpleslides-fig-lock"
              data-fig-k={f.k}
              data-fig-i={f.i}
              role="img"
              aria-label={`${f.text}: ${hint}`}
              aria-hidden={n > 0 ? true : undefined}
              className={`${look} cursor-not-allowed`}
              style={place}
            >
              {marks}
            </span>
          );
        })
      )}
      {run && open ? (
        <RunEditor
          key={run.k}
          run={run}
          focusAt={open.i}
          words={words}
          typed={typed}
          scale={scale}
          width={width}
          t={t}
          onClose={(how) => {
            // Only this run's editor: a blur as Tab opens the next one leaves that one open.
            setOpen((o) => (o?.k === run.k ? null : o));
            if (how !== "blur") focusTarget(run.k);
          }}
          onStep={(by) => step(run.k, by)}
        />
      ) : null}
    </div>
  );
}

/** The editor over one run: a plain-text box per stretch of its words, its figures locked between them. */
function RunEditor({
  run,
  focusAt,
  words,
  typed,
  scale,
  width,
  t,
  onClose,
  onStep,
}: {
  run: SlideRunBox;
  focusAt: number;
  words: OverlayWords;
  typed: string[];
  scale: number;
  width: number;
  t: SlidesT;
  onClose: (how: "enter" | "esc" | "blur") => void;
  onStep: (by: 1 | -1) => void;
}) {
  const place = editorPlace(run, scale, width);
  const box = useRef<HTMLDivElement>(null);
  // The words as they were when the editor opened: Esc puts them back (saved again if a pause saved them meanwhile).
  const opened = useRef(words.wordsOf(run.k) ?? run.segs);
  const now = words.wordsOf(run.k) ?? run.segs;
  const single = run.segs.length === 1;

  useEffect(() => {
    const el = box.current?.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>("[data-seg]")[
      focusAt
    ];
    if (!el) return;
    el.focus();
    const end = el.value.length;
    el.setSelectionRange?.(end, end);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as the editor opens
  }, []);
  // Each box grows down with its words (a one-stretch run's never shorter than the words it covers).
  useLayoutEffect(() => {
    for (const ta of box.current?.querySelectorAll<HTMLTextAreaElement>("textarea") ?? []) {
      ta.style.height = "auto";
      ta.style.height = `${Math.max(single ? place.minHeight : 0, ta.scrollHeight)}px`;
    }
  });

  const keys = (e: React.KeyboardEvent, i: number) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      words.setRun(run.k, opened.current);
      onClose("esc");
    } else if (e.key === "Enter") {
      e.preventDefault();
      onClose("enter");
    } else if (e.key === "Tab") {
      const last = i === run.segs.length - 1;
      const first = i === 0;
      if (e.shiftKey ? first : last) {
        e.preventDefault();
        onStep(e.shiftKey ? -1 : 1);
      }
    } else if (e.key.length === 1 && /\S/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // A word typed over keeps the space after it, even when the selection took it (a double-click on Windows).
      const el = e.currentTarget as HTMLTextAreaElement;
      const end = typedOverEnd(el.value, el.selectionStart, el.selectionEnd);
      if (end !== el.selectionEnd) el.setSelectionRange(el.selectionStart, end);
    }
  };

  // The run's bold and emphasised words stay drawn so while they are typed (staging walk, 26 Nov: the plain box over
  // the title showed every mark gone): a mirror under each box draws them, carried through what has been typed.
  const drawn = drawnMarksOf(run, words);
  const mirror = (i: number, value: string) => {
    const d = drawn[i];
    const marks = d ? mapMarks(d.marks, d.was, value) : [];
    if (!marks.length) return null;
    return (
      <span
        aria-hidden
        data-testid="simpleslides-run-mirror"
        className="pointer-events-none absolute inset-0 block overflow-hidden"
        style={{ ...style, whiteSpace: "pre-wrap", overflowWrap: "break-word" }}
      >
        {markPieces(value, marks).map((p, n) =>
          p.mark ? (
            <span key={n} data-mark="" style={markStyle(p.mark, run.font)}>
              {p.text}
            </span>
          ) : (
            <span key={n}>{p.text}</span>
          )
        )}
      </span>
    );
  };
  /** A box's own style: with a mirror under it, its words are drawn by the mirror and only its caret shows. */
  const boxStyle = (i: number, value: string): React.CSSProperties => {
    const d = drawn[i];
    return d && mapMarks(d.marks, d.was, value).length
      ? { ...style, color: "transparent", caretColor: run.font.color, position: "relative" }
      : style;
  };
  const shown = typed.filter((f) => now.some((w) => w.includes(f)));
  const style: React.CSSProperties = {
    fontFamily: editorFamily(run.font.family),
    fontSize: place.fontSize,
    lineHeight: `${place.lineHeight}px`,
    fontWeight: run.font.weight,
    fontStyle: run.font.italic ? "italic" : "normal",
    letterSpacing: place.letterSpacing,
    textTransform: run.font.transform,
    textAlign: run.font.align,
    color: run.font.color,
  };
  return (
    // Focus leaving the editor's own boxes closes it; the keys are the boxes' own.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div
      ref={box}
      data-testid="simpleslides-run-editor"
      data-run={run.k}
      role="group"
      aria-label={t("edit")}
      className="rounded-[2px] shadow-md ring-2 ring-accent-amber"
      style={{
        ...AT,
        zIndex: 30,
        left: place.left,
        top: place.top,
        width: place.width,
        minHeight: place.minHeight,
        background: run.font.bg ?? "#ffffff",
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onClose("blur");
      }}
    >
      {single ? (
        <span className="relative block">
          {mirror(0, now[0] ?? "")}
          <textarea
            data-seg={0}
            value={now[0] ?? ""}
            rows={1}
            spellCheck
            aria-label={t("edit_words", { words: run.segs[0]!.trim().slice(0, 80) })}
            onChange={(e) => words.type(run.k, 0, e.target.value)}
            onKeyDown={(e) => keys(e, 0)}
            className="block w-full resize-none overflow-hidden border-0 bg-transparent p-0 focus:outline-none"
            style={boxStyle(0, now[0] ?? "")}
          />
        </span>
      ) : (
        // Words on the slide, then each figure locked where it falls between them: one box per stretch, each as wide
        // as the editor and as tall as its words.
        <div style={style}>
          {now.map((w, i) => (
            <span key={i} className="contents">
              <span className="relative block">
                {mirror(i, w)}
                <textarea
                  data-seg={i}
                  value={w}
                  rows={1}
                  spellCheck
                  aria-label={t("edit_words", { words: run.segs[i]!.trim().slice(0, 80) })}
                  onChange={(e) => words.type(run.k, i, e.target.value)}
                  onKeyDown={(e) => keys(e, i)}
                  className="block w-full resize-none overflow-hidden border-0 bg-transparent p-0 focus:outline-none"
                  style={boxStyle(i, w)}
                />
              </span>
              {i < run.figs.length ? (
                <span
                  data-testid="simpleslides-figure-chip"
                  title={t("figure_ask")}
                  className="inline-flex items-center gap-0.5 rounded-sm bg-accent-amber/20 px-1"
                >
                  {run.figs[i]}
                  <Lock size={Math.max(8, place.fontSize * 0.55)} aria-hidden />
                </span>
              ) : null}
            </span>
          ))}
        </div>
      )}
      {shown.length ? (
        <p
          data-testid="simpleslides-run-typed"
          className="absolute left-0 top-full mt-1 whitespace-nowrap rounded-sm bg-paper-white px-1.5 py-0.5 text-[11px] text-ink-medium shadow-sm"
        >
          {t("typed_mark", { figures: shown.join(", ") })}
        </p>
      ) : null}
    </div>
  );
}
