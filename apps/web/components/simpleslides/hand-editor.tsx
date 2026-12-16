"use client";

/**
 * simpleslides editing: words typed by hand (PLAN.md 2.3). The slide stays a fully sandboxed picture; nothing typed is
 * HTML: every box is a plain input, and the server takes words only and runs them through the guard again before the
 * picture is drawn again.
 *
 *   - `useHandWords`: the slide's runs of words, what has been typed into them, and the saves: as the analyst pauses
 *     (one save at a time, each at the version the last one returned), and before a check-in, on Done and on leaving. A
 *     refusal keeps every typed word and says why in one calm line. One per slide; the list and the editor on the
 *     slide (slide-words.tsx) share it, so switching between them never loses or doubles a save.
 *   - `HandList`: the words as a list (phase 1, fallback (b) of 5.1): one box per stretch of words in reading order (the
 *     title's, then the body's), each figure between them a locked chip, each chart a locked row. The way to edit when
 *     the slide's boxes can't be measured, and the accessible alternative to editing on the slide.
 *   - `HandEditor`: the two together, on their own.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BarChart3, Lock } from "lucide-react";
import type { SimpleDeck, SimpleSlide, SimpleSlidesChangeReply } from "@simplesurface/shared";
import { apiSlideWords } from "@/lib/api-simpleslides";
import type { SlidesT } from "@/lib/api-simpleslides";
import { onBeforeCheckIn } from "@/lib/collab/checkout-kind";
import { chartCount, wordRuns } from "./words";

/** Whether a box can size itself to its words (field-sizing: Chromium today); else a width by characters. */
const FITS =
  typeof CSS !== "undefined" &&
  typeof CSS.supports === "function" &&
  CSS.supports("field-sizing", "content");

/**
 * Whether a drawn stretch reads as another: the same words, spaces and case evened out. Both are drawn by the same code,
 * so a figure's unit reads the same on both; the server's "one inside the other" (hand.ts readsAs) is for the written
 * form, and here would move a cut line's words onto a longer line that holds them (review-1379-r2 S2).
 */
const readsAs = (a: string, b: string) =>
  a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();
const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((w, i) => w === b[i]);

/** A run typed into: its index when typed, the words it was typed over, and as typed now. */
type Piece = { k: number; was: string[]; now: string[] };

/** How long a pause is before the words save, in ms. */
export const SAVE_PAUSE_MS = 900;

export type HandEditorHandle = {
  flush: () => Promise<void>;
  /**
   * Deck latency PR 2: the deck is about to be read again with a version saved by someone else (the job's polish), and
   * the words typed and not yet saved stay. Called with the new deck just before it is shown: each run typed into keeps
   * the words it was typed over as its `was`, and moves to the new slide's run that reads as them (the polish can cut
   * or add a line), so the next save, at the new version, still says what it changed. A save refused or refusing as
   * stale meanwhile goes again.
   */
  rebase: (deck: SimpleDeck) => void;
};

type Status =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved"; long: boolean }
  | { kind: "refused"; text: string; stale: boolean; words?: string };

type WordsProps = {
  documentId: string;
  slide: SimpleSlide;
  /** The deck's version now (what the next save sends). */
  version: () => number;
  onSaved: (reply: SimpleSlidesChangeReply) => void;
  /** A refusal's line for the analyst, and whether it means the deck changed since it was opened. */
  refusalText: (err: unknown) => { text: string; stale: boolean };
  /** Filled with flush() (for Done) and rebase(). */
  handle?: React.MutableRefObject<HandEditorHandle | null>;
};

export type HandWords = ReturnType<typeof useHandWords>;

/** A slide's runs of words, what is typed into them, and their saves (see the file's note). */
export function useHandWords({
  documentId,
  slide,
  version,
  onSaved,
  refusalText,
  handle,
}: WordsProps) {
  const runs = useMemo(() => wordRuns(slide.html), [slide.html]);
  const charts = useMemo(() => chartCount(slide.html), [slide.html]);
  const [drafts, setDrafts] = useState<Record<number, string[]>>({});
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  // After a rebase: the runs whose line is still at their place (the rest moved, or are gone).
  const [stayed, setStayed] = useState<ReadonlySet<number> | null>(null);
  const statusRef = useRef(status);
  statusRef.current = status;
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  const runsRef = useRef(runs);
  runsRef.current = runs;
  // The props a save reads, through a ref: save and flush keep one identity for the editor's life (an effect that
  // depends on them must not run, and save, on every render).
  const props = useRef({ documentId, slideId: slide.id, version, onSaved, refusalText });
  props.current = { documentId, slideId: slide.id, version, onSaved, refusalText };
  const inflight = useRef<Promise<void> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // rebase(): the words each run was typed over, by run, until it saves; and how many times the deck was re-read so.
  const basis = useRef<Record<number, string[]>>({});
  const rebased = useRef(0);
  // rebase(): typed runs whose words no run of the slide read as now. Kept, never dropped: sent on their own with the
  // index and words they were typed over, so the server refuses them (words_unmatched) and the analyst is told.
  const unplaced = useRef<Piece[]>([]);
  // Those already refused: sent again only when the analyst asks (Try again, Done, leaving), never on every pause.
  const told = useRef(new Set<Piece>());
  // Their refusal's line: it stays up, with Try again, while they are left, even as other words save.
  const toldText = useRef("");
  // Whether this editor is still mounted: a viewer's handle can outlive it, and a rebase then does nothing.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** The words typed into the cut lines still left, as the refusal line shows them (to copy). */
  const toldWords = () =>
    unplaced.current
      .filter((u) => told.current.has(u))
      .map((u) =>
        u.now
          .map((w) => w.trim())
          .filter(Boolean)
          .join(" … ")
      )
      .filter(Boolean)
      .join(" / ");

  /** The words run `k` was typed over: as drawn, or as it was before the deck was read again (rebase). */
  const wasOf = (r: { k: number; segs: string[] }) => basis.current[r.k] ?? r.segs;

  /**
   * The runs typed into and not saved: their words as drawn and as typed now. Those the slide no longer has go after
   * the rest, on their own, so their refusal never holds back words that can be placed; one already refused goes again
   * only with `all` (a flush).
   */
  const pending = (all = false): Piece[] => {
    const placed = runsRef.current.flatMap((r) => {
      const now = draftsRef.current[r.k];
      const was = wasOf(r);
      return now && now.length === was.length && !same(now, was) ? [{ k: r.k, was, now }] : [];
    });
    return placed.length ? placed : unplaced.current.filter((u) => all || !told.current.has(u));
  };

  const save = useCallback(async (all = false): Promise<void> => {
    // Every save out first, even one that started while this waited (a stale one goes again): never two at one version.
    while (inflight.current) await inflight.current;
    const pieces = pending(all);
    if (!pieces.length) return;
    setStatus({ kind: "saving" });
    let refused = false;
    let again = false;
    const rebasedAt = rebased.current;
    const done: { k: number; now: string[] }[] = [];
    const run = (async () => {
      try {
        const p = props.current;
        const reply = await apiSlideWords(p.documentId, {
          slide: p.slideId,
          pieces,
          version: p.version(),
        });
        unplaced.current = unplaced.current.filter(
          (u) => !pieces.some((p) => same(u.was, p.was) && same(u.now, p.now))
        );
        // A rebase while it was out may have moved a piece to another run: found again by the words it was typed over.
        const moved = rebased.current !== rebasedAt;
        for (const p of pieces) {
          const k = moved ? runsRef.current.find((r) => same(wasOf(r), p.was))?.k : p.k;
          if (k === undefined) continue;
          delete basis.current[k];
          done.push({ k, now: p.now });
        }
        // The boxes keep only what was typed after this save left; the rest now reads as saved. The ref too, at once:
        // a save that follows before the next render (a flush) must not send these words again (review-1379-r2 B1).
        const drop = (d: Record<number, string[]>) => {
          const next = { ...d };
          for (const p of done) if (next[p.k] && same(next[p.k]!, p.now)) delete next[p.k];
          return next;
        };
        draftsRef.current = drop(draftsRef.current);
        setDrafts(drop);
        // The slide as this save drew it, at once: a save that follows before the next render (a flush, or an editor
        // that has gone) sends what is still typed over these words, not over the words drawn before (review-1379-r3 S1).
        const drawn = moved ? undefined : reply.deck?.slides.find((s) => s.id === p.slideId)?.html;
        if (drawn !== undefined) runsRef.current = wordRuns(drawn);
        props.current.onSaved(reply);
        const left = unplaced.current.some((u) => told.current.has(u));
        setStatus(
          left
            ? {
                kind: "refused",
                text: toldText.current,
                stale: false,
                words: toldWords() || undefined,
              }
            : { kind: "saved", long: !!reply.long }
        );
      } catch (err) {
        const r = props.current.refusalText(err);
        // Stale only because the deck was read again (rebase) while it was out: it goes again, at the new version.
        if (r.stale && rebased.current !== rebasedAt) {
          again = true;
          return;
        }
        refused = true;
        for (const p of pieces)
          if (unplaced.current.includes(p)) {
            told.current.add(p);
            toldText.current = r.text;
          }
        setStatus({
          kind: "refused",
          text: r.text,
          stale: r.stale,
          words: toldWords() || undefined,
        });
      }
    })();
    inflight.current = run;
    await run;
    inflight.current = null;
    if (again) {
      if (pending(all).length) return save(all);
      setStatus({ kind: "idle" });
      return;
    }
    if (refused) return;
    // A flush sends the words a rebase could not place too, now, not after a pause the editor may not live to see. Not
    // once the editor is gone: no one is left to read their refusal.
    if (!mounted.current) return;
    const placedLeft = runsRef.current.some((r) => {
      const now = draftsRef.current[r.k];
      return !!now && !done.some((d) => d.k === r.k && same(d.now, now));
    });
    if (all && unplaced.current.length && !placedLeft) return save(true);
    // Typed while that save was out: save again.
    if (pending().length) schedule();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- everything it reads is a ref
  }, []);

  const schedule = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), SAVE_PAUSE_MS);
  };

  const flush = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    await save(true);
  }, [save]);

  const rebase = useCallback((deck: SimpleDeck) => {
    if (!mounted.current) return;
    // Every typed run, by the words it was typed over (the slide as it was; this runs before the new one is shown).
    const typed: Piece[] = [
      ...runsRef.current.flatMap((r) => {
        const now = draftsRef.current[r.k];
        return now ? [{ k: r.k, was: wasOf(r), now }] : [];
      }),
      ...unplaced.current,
    ];
    const fresh = wordRuns(deck.slides.find((s) => s.id === props.current.slideId)?.html ?? "");
    const reads = (r: (typeof fresh)[number], was: string[]) =>
      r.segs.length === was.length && r.segs.every((w, i) => readsAs(w, was[i]!));
    // The runs whose line is still at their place: an editor open on the slide stays open only on one of these.
    setStayed(
      new Set(
        runsRef.current.flatMap((r) => {
          const own = fresh.find((x) => x.k === r.k);
          return own && reads(own, wasOf(r)) ? [r.k] : [];
        })
      )
    );
    if (typed.length) {
      // Each to the run of the new slide that reads as its words, by the server's rule (hand.ts putRuns): its own place
      // if that still reads the same, else the one run that does. No such run, or one already taken: kept unplaced.
      const drafts: Record<number, string[]> = {};
      const bases: Record<number, string[]> = {};
      const left: Piece[] = [];
      for (const p of typed) {
        const own = fresh.find((r) => r.k === p.k);
        let to = own && reads(own, p.was) ? own.k : -1;
        if (to < 0) {
          const hits = fresh.filter((r) => reads(r, p.was));
          to = hits.length === 1 ? hits[0]!.k : -1;
        }
        if (to < 0 || to in drafts) {
          if (!same(p.now, p.was)) left.push(p);
          continue;
        }
        drafts[to] = p.now;
        bases[to] = p.was;
      }
      basis.current = bases;
      unplaced.current = left;
      draftsRef.current = drafts;
      setDrafts(drafts);
    }
    // The runs as the new slide reads them (until its render): a second re-read before then starts from these.
    runsRef.current = fresh;
    rebased.current += 1;
    // A save refused as stale before this re-read goes again (its words are still pending), at the new version. Any
    // other refusal still waits for Try again.
    const was = statusRef.current;
    if (was.kind === "refused" && !was.stale) return;
    if (was.kind === "refused") setStatus({ kind: "idle" });
    // A save still out goes again itself once it is back (refused as stale, or with words left).
    if (pending().length && !inflight.current) schedule();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- everything it reads is a ref
  }, []);

  useEffect(() => {
    if (handle) handle.current = { flush, rebase };
  }, [handle, flush, rebase]);
  // A check-in (the bar's) saves the words first; so does leaving the slide or the page.
  useEffect(() => onBeforeCheckIn(documentId, flush), [documentId, flush]);
  useEffect(() => {
    const hide = () => void flush();
    window.addEventListener("pagehide", hide);
    return () => {
      window.removeEventListener("pagehide", hide);
      void flush();
    };
  }, [flush]);

  /** Run `k` as it reads now: what was typed, else as drawn. */
  const wordsOf = (k: number): string[] | null =>
    draftsRef.current[k] ?? runsRef.current.find((r) => r.k === k)?.segs ?? null;

  /** Run `k` set to `now` whole (Esc puts back the words the editor opened on), and saved as the analyst pauses. */
  const setRun = (k: number, now: string[]) => {
    const run = runsRef.current.find((r) => r.k === k);
    if (!run || now.length !== wasOf(run).length) return;
    // Words only, on one line: a pasted line break is a space.
    const clean = now.map((w) => w.replace(/[\r\n]+/g, " "));
    draftsRef.current = { ...draftsRef.current, [k]: clean };
    setDrafts((d) => ({ ...d, [k]: clean }));
    setStatus((s) => (s.kind === "refused" && s.stale ? s : { kind: "idle" }));
    schedule();
  };

  /** One stretch of run `k` typed. */
  const type = (k: number, i: number, value: string) => {
    const now = wordsOf(k);
    if (!now) return;
    const next = [...now];
    next[i] = value;
    setRun(k, next);
  };

  return { runs, charts, drafts, status, stayed, type, setRun, wordsOf, flush };
}

/** What the words' saves say: saving, saved, a refusal with its way out, a slide drawn smaller, figures typed by hand. */
export function WordsStatus({
  words,
  slide,
  t,
  onOpenLatest,
}: {
  words: HandWords;
  slide: SimpleSlide;
  t: SlidesT;
  onOpenLatest: () => void;
}) {
  const { status } = words;
  const typed = slide.typed ?? [];
  return (
    <>
      <span data-testid="simpleslides-save-status" role="status">
        {status.kind === "saving" ? t("saving") : status.kind === "saved" ? t("saved") : ""}
      </span>
      {status.kind === "refused" ? (
        <p role="alert" data-testid="simpleslides-save-refused" className="w-full text-[12.5px]">
          {status.text}{" "}
          {status.words ? (
            <span data-testid="simpleslides-typed-words" className="select-text">
              {t("typed_words", { words: `“${status.words}”` })}{" "}
            </span>
          ) : null}
          {status.stale ? (
            <button type="button" className="underline hover:text-ink-black" onClick={onOpenLatest}>
              {t("open_latest")}
            </button>
          ) : (
            <button
              type="button"
              className="underline hover:text-ink-black"
              onClick={() => void words.flush()}
            >
              {t("try_again")}
            </button>
          )}
        </p>
      ) : null}
      {status.kind === "saved" && status.long ? (
        <p data-testid="simpleslides-long" className="w-full text-[12.5px] text-ink-medium">
          {t("long")}
        </p>
      ) : null}
      {typed.length ? (
        <p data-testid="simpleslides-typed" className="w-full text-[12.5px] text-ink-medium">
          {t("typed_mark", { figures: typed.join(", ") })}
        </p>
      ) : null}
    </>
  );
}

/** The words as a list: one plain box per stretch, figures as locked chips, charts as locked rows. */
export function HandList({
  words,
  t,
  onFigure,
}: {
  words: HandWords;
  t: SlidesT;
  /** 3.5.13: a figure chip clicked, to pick another sourced figure for it. Absent: the chip only says it is locked. */
  onFigure?: (f: { k: number; i: number; text: string }) => void;
}) {
  const { runs, charts, drafts } = words;
  return (
    <ol className="flex min-h-0 flex-col gap-1.5 overflow-y-auto">
      {runs.map((r) => {
        const now = drafts[r.k] ?? r.segs;
        return (
          <li
            key={r.k}
            data-testid="simpleslides-run"
            data-run={r.k}
            className={`flex flex-wrap items-center gap-1 ${r.title ? "font-semibold text-ink-black" : ""}`}
          >
            {now.map((w, i) => (
              <span key={i} className="contents">
                <input
                  type="text"
                  value={w}
                  aria-label={r.title ? `${t("edit")}: ${r.segs.join(" ").trim()}` : undefined}
                  spellCheck
                  onChange={(e) => words.type(r.k, i, e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
                  className="min-w-[3ch] max-w-full rounded-sm border border-transparent bg-transparent px-1 py-0.5 hover:border-paper-parchment focus:border-accent-amber focus:outline-none"
                  style={
                    FITS
                      ? ({ fieldSizing: "content" } as React.CSSProperties)
                      : { width: `${Math.max(3, Math.ceil(w.length * 0.85) + 1)}ch` }
                  }
                />
                {i < r.figs.length && onFigure ? (
                  // 3.5.13: a figure is picked from the slide's sources, never typed.
                  <button
                    type="button"
                    data-testid="simpleslides-figure-chip"
                    title={t("figure_hint")}
                    aria-label={`${r.figs[i]}: ${t("figure_pick")}`}
                    onClick={() => onFigure({ k: r.k, i, text: r.figs[i]! })}
                    className="inline-flex items-center gap-1 rounded-sm bg-accent-amber/15 px-1.5 py-0.5 text-ink-black hover:bg-accent-amber/25 focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent-amber"
                  >
                    {r.figs[i]}
                    <Lock size={10} aria-hidden />
                  </button>
                ) : i < r.figs.length ? (
                  <span
                    data-testid="simpleslides-figure-chip"
                    title={t("figure_locked")}
                    className="inline-flex items-center gap-1 rounded-sm bg-accent-amber/15 px-1.5 py-0.5 text-ink-black"
                  >
                    {r.figs[i]}
                    <Lock size={10} aria-hidden />
                  </span>
                ) : null}
              </span>
            ))}
          </li>
        );
      })}
      {Array.from({ length: charts }, (_, i) => (
        <li
          key={`chart-${i}`}
          data-testid="simpleslides-chart-locked"
          title={t("chart_locked")}
          className="flex items-center gap-1.5 text-ink-medium"
        >
          <BarChart3 size={12} aria-hidden />
          {t("chart_locked")}
        </li>
      ))}
    </ol>
  );
}

/** The list editor on its own (phase 1): the hint and the saves' status above the words as a list. */
export function HandEditor({
  t,
  onOpenLatest,
  ...props
}: WordsProps & { t: SlidesT; onOpenLatest: () => void }) {
  const words = useHandWords(props);
  if (!words.runs.length) return null;
  return (
    <section
      data-testid="simpleslides-hand-editor"
      aria-label={t("edit")}
      className="flex min-h-0 flex-col gap-2 border-t border-paper-parchment bg-paper-white px-4 py-3 text-[13px] text-ink-dark"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-ink-medium">
        <span className="min-w-0 flex-1">{t("editing_hint")}</span>
        <WordsStatus words={words} slide={props.slide} t={t} onOpenLatest={onOpenLatest} />
      </div>
      <HandList words={words} t={t} />
    </section>
  );
}
