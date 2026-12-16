"use client";

/**
 * 3.5.13: a figure on a slide changed by hand by picking another sourced figure, never by typing over it, so every
 * number keeps its source. Clicking a figure while editing (the slide's locked figure, or its chip in the list) opens
 * this picker: the figures of the slide's own sources the deck was made from (GET …/simpleslides/figure-choices; the same kind
 * first), each with what it is and its source. Picking one sends the swap (PATCH op "figure"); the server checks it is
 * one of those, draws the deck again through its checks and saves it as a version. Our own dialog: focus moves into it,
 * Esc or Close shuts it and gives focus back. Words typed and not saved are saved first.
 */

import { useEffect, useRef, useState } from "react";
import type { SimpleSlidesChangeReply, SimpleSlidesFigureChoice } from "@simplesurface/shared";
import { apiSlideFigure, apiSlideFigureChoices, type SlidesT } from "@/lib/api-simpleslides";

/** A figure placed by its own ref ("S2:n7"), the only kind swapped by hand (the API's hand-figure.ts SIMPLE_REF). */
const SIMPLE_REF = /^[A-Za-z]\d+:n\d+$/;

/** The figure picked: its ref and place on the slide, and how it reads. */
export type PickedFigure = { ref: string; nth: number; text: string };

type Load =
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "ready"; choices: SimpleSlidesFigureChoice[] };

export function FigurePicker({
  documentId,
  slide,
  fig,
  version,
  beforePick,
  onSaved,
  refusalText,
  onClose,
  t,
}: {
  documentId: string;
  slide: string;
  fig: PickedFigure;
  /** The deck's version now (what the swap sends). */
  version: () => number;
  /** Awaited before the swap: words typed and not yet saved are saved. */
  beforePick?: () => Promise<unknown>;
  onSaved: (reply: SimpleSlidesChangeReply) => void;
  refusalText: (err: unknown) => { text: string; stale: boolean };
  onClose: () => void;
  t: SlidesT;
}) {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const back = useRef<Element | null>(null);

  // A worked-out figure ("{cagr …}") is drawn from others: it is Moe's to change, so nothing is listed for it.
  const worked = !SIMPLE_REF.test(fig.ref);
  useEffect(() => {
    if (worked) return;
    let live = true;
    setLoad({ kind: "loading" });
    apiSlideFigureChoices(documentId, slide, fig.ref)
      .then((r) => live && setLoad({ kind: "ready", choices: r.choices ?? [] }))
      .catch(() => live && setLoad({ kind: "failed" }));
    return () => {
      live = false;
    };
  }, [documentId, slide, fig.ref, worked]);

  // Focus moves into the dialog, and back to where it was when it closes.
  useEffect(() => {
    back.current = document.activeElement;
    box.current?.focus();
    return () => {
      const el = back.current as HTMLElement | null;
      if (el && typeof el.focus === "function" && el.isConnected) el.focus();
    };
  }, []);

  const pick = async (c: SimpleSlidesFigureChoice) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await beforePick?.();
      const reply = await apiSlideFigure(documentId, {
        slide,
        from: fig.ref,
        nth: fig.nth,
        to: c.ref,
        version: version(),
      });
      onSaved(reply);
      onClose();
    } catch (err) {
      setError(refusalText(err).text);
    } finally {
      setBusy(false);
    }
  };

  return (
    // Esc closes our own dialog, from anywhere inside it.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div
      ref={box}
      role="dialog"
      aria-modal="false"
      aria-label={t("figure_picker")}
      tabIndex={-1}
      data-testid="simpleslides-figure-picker"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          e.preventDefault();
          onClose();
        }
      }}
      className="flex max-h-72 w-full flex-col gap-1.5 rounded-md border border-paper-parchment bg-paper-white p-2 text-[12.5px] text-ink-dark shadow-md focus:outline-none"
    >
      <div className="flex items-baseline gap-2">
        <span className="font-medium text-ink-black">{t("figure_picker")}</span>
        <span className="min-w-0 flex-1 truncate text-ink-medium">
          {t("figure_picker_for", { fig: fig.text })}
        </span>
        <button
          type="button"
          data-testid="simpleslides-figure-picker-close"
          onClick={onClose}
          className="text-ink-medium underline underline-offset-2 hover:text-ink-black focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent-amber"
        >
          {t("figure_close")}
        </button>
      </div>
      {worked ? (
        <p data-testid="simpleslides-figure-worked" className="text-ink-medium">
          {t("figure_worked")}
        </p>
      ) : load.kind === "loading" ? (
        <p role="status" className="text-ink-medium">
          {t("figure_loading")}
        </p>
      ) : load.kind === "failed" ? (
        <p role="alert" className="text-ink-medium">
          {t("figure_failed")}
        </p>
      ) : !load.choices.length ? (
        <p data-testid="simpleslides-figure-none" className="text-ink-medium">
          {t("figure_none")}
        </p>
      ) : (
        <ul className="flex min-h-0 flex-col gap-0.5 overflow-y-auto">
          {load.choices.map((c) => (
            <li key={c.ref}>
              <button
                type="button"
                data-testid="simpleslides-figure-choice"
                data-ref={c.ref}
                disabled={busy}
                onClick={() => void pick(c)}
                className="grid w-full gap-0.5 rounded-sm px-1.5 py-1 text-left hover:bg-accent-amber/10 focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent-amber disabled:opacity-60"
              >
                <span className="text-ink-black">
                  <span className="font-medium">{c.written}</span>
                  {c.period ? <span className="text-ink-medium"> · {c.period}</span> : null}
                </span>
                <span className="line-clamp-2 text-[11.5px] text-ink-medium">{c.what}</span>
                {c.source ? (
                  <span className="truncate text-[11.5px] text-ink-medium">{c.source}</span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      )}
      {error ? (
        <p role="alert" data-testid="simpleslides-figure-refused" className="text-ink-dark">
          {error}
        </p>
      ) : null}
    </div>
  );
}
