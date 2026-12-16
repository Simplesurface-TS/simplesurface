"use client";

/**
 * 3.5.7: a new deck watched being built, in the document panel beside the chat that made it.
 *
 *   running   the slides as Moe makes them, one by one (the job's pages, read again each time another is finished),
 *             the newest one large, with a place held for each slide still to come. Above them the card's running
 *             line: the stage and the time left, which only ever goes down (card-words expectedDoneAt; "Taking longer
 *             than usual" only while the job has stalled, never a count up), and Stop.
 *   stopped   the slides made before the Stop, "You stopped it." and what was charged, if anything.
 *   failed    the same, with the failure's line.
 *   made      the deck opens on its own (F1, file-jobs-store openWhenMade) and a bar above it says what it cost; when
 *             it could not open there, the view says it is made, with Open.
 *
 * The store decides when it shows (file-jobs-store watchBuild): a new simpleslides deck, first seen running in the
 * chat on screen, the analyst not working in a document. It goes the moment the analyst opens another document, or
 * closes it; the job runs on and the card in the chat still follows it. Code only: every word here is the card's.
 */

import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { SIMPLESLIDES_PAGE, type SimpleDeck } from "@simplesurface/shared";
import { apiGetSimplePages } from "@/lib/api-files";
import { useDocumentStore } from "@/lib/document-store";
import { useFileJobsStore } from "@/lib/file-jobs-store";
import { useSessionsStore } from "@/lib/sessions-store";
import { useWorkspaceStore } from "@/lib/workspace-store";
import {
  buildingLine,
  expectedDoneAt,
  stoppedText,
  type DoneAt,
} from "@/components/moe/files/card-words";
import { endedText, useNow } from "@/components/moe/files/file-offer";
import { fileWords } from "@/components/moe/files/file-words";
import { LINK } from "@/components/moe/lead/styles";
import { SlideFrame } from "./slide-frame";

const THUMB_W = 132;

/** The view's own words (the stage, the time left and the cost are the card's). */
export const BUILD_VIEW_WORDS = {
  made: "The deck is made.",
  stoppedNote: "Nothing was saved. These are the slides made before it stopped.",
  failedNote: "Nothing was saved. These are the slides made before it failed.",
  toCome: "Slide {{n}}",
  close: "Close",
  open: "Open the deck",
} as const;

/** The panel's width for the large slide, as it is now (it follows the resize handle). */
function useWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [w, setW] = useState(640);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setW(Math.max(240, Math.floor(el.clientWidth)));
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

/**
 * Which of the two the panel shows now, from the store: the view over the panel, the bar over the made deck, none.
 * Only in the workspace the deck was started in. The view lies over the document that was beside the chat; started
 * with none, over the chat that made it while no document is open (no document is never a match by itself).
 */
function useShown(): { jobId: string; as: "view" | "bar" } | null {
  const building = useFileJobsStore((s) => s.building);
  const job = useFileJobsStore((s) => (building ? s.jobs[building.jobId]?.job : undefined));
  const workspace = useDocumentStore((s) => s.workspaceId);
  const active = useDocumentStore((s) => s.activeDocumentId);
  const chat = useSessionsStore((s) => s.currentRunIdIn(workspace));
  if (!building || !job || workspace !== building.workspace) return null;
  if (job.status === "done" && job.documentId && active === job.documentId)
    return { jobId: building.jobId, as: "bar" };
  const over =
    building.doc !== null ? active === building.doc : active === null && chat === building.thread;
  return over ? { jobId: building.jobId, as: "view" } : null;
}

/**
 * The bar above the made deck: it is made, and what it cost ("The deck is made · 38¢", "· 38¢ · not charged" on an
 * unmetered account). Mounted above the panel's content, in its flow.
 */
export function DeckBuildBar() {
  const shown = useShown();
  const job = useFileJobsStore((s) => (shown ? s.jobs[shown.jobId]?.job : undefined));
  const close = useFileJobsStore((s) => s.closeBuilding);
  if (!shown || shown.as !== "bar" || !job) return null;
  return (
    <div
      data-deck-build
      data-testid="deck-build-bar"
      role="status"
      className="flex items-center gap-2 border-b border-paper-parchment bg-paper-cream px-4 py-1.5 text-[12.5px] text-ink-dark"
    >
      <span data-testid="deck-build-cost" className="min-w-0 flex-1 truncate">
        {endedText(BUILD_VIEW_WORDS.made, job)}
      </span>
      <button
        type="button"
        aria-label={BUILD_VIEW_WORDS.close}
        data-testid="deck-build-close"
        className="rounded p-0.5 text-ink-medium hover:text-ink-dark"
        onClick={close}
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

/** The view over the panel's content while the deck is built (and after it ended there). */
export function DeckBuildView() {
  const shown = useShown();
  if (!shown || shown.as !== "view") return null;
  return <BuildView key={shown.jobId} jobId={shown.jobId} />;
}

function BuildView({ jobId }: { jobId: string }) {
  const entry = useFileJobsStore((s) => s.jobs[jobId]);
  const watchJob = useFileJobsStore((s) => s.watchJob);
  const stop = useFileJobsStore((s) => s.stop);
  const close = useFileJobsStore((s) => s.closeBuilding);
  const job = entry?.job ?? null;
  const running = job?.status === "running";
  const now = useNow(running);
  // The moment the line expects the deck done: it only ever moves earlier, so the time left never rises.
  const doneAt = useRef<DoneAt | undefined>(undefined);
  const [deck, setDeck] = useState<SimpleDeck | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const width = useWidth(body);

  useEffect(() => {
    watchJob(jobId);
  }, [jobId, watchJob]);

  // Read the pages again each time another is finished, at each new step (the editor and the look change pages), and
  // once more when the job ends: the slides appear one by one.
  const done = job?.progress?.done ?? -1;
  const step = job?.stepIndex ?? -1;
  const status = job?.status ?? "";
  useEffect(() => {
    if (!status) return;
    let live = true;
    apiGetSimplePages(jobId)
      .then((d) => {
        if (live && d) setDeck(d);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [jobId, done, step, status]);

  if (!job) return null;
  const w = fileWords(job.format);
  const slides = deck?.slides ?? [];
  // While the slides are written, the count says how many there will be: a place is held for each still to come.
  const total = running && job.progress ? job.progress.total : slides.length;
  const toCome = Math.max(0, total - slides.length);
  const bigAt = picked !== null && picked < slides.length ? picked : slides.length - 1;
  const big = bigAt >= 0 ? slides[bigAt] : undefined;
  const bigW = Math.min(width - 32, 960);

  let line: string;
  let note: string | null = null;
  if (running) {
    doneAt.current = expectedDoneAt(job, doneAt.current);
    line = buildingLine(job, now, doneAt.current);
  } else if (job.status === "done") line = endedText(BUILD_VIEW_WORDS.made, job);
  else {
    line =
      job.status === "failed"
        ? endedText(w.failed, job)
        : job.deck === "simpleslides"
          ? stoppedText(job)
          : endedText(w.stopped, job);
    note = job.status === "failed" ? BUILD_VIEW_WORDS.failedNote : BUILD_VIEW_WORDS.stoppedNote;
  }
  const documentId = job.status === "done" ? job.documentId : null;

  return (
    <div
      data-deck-build
      data-testid="deck-build"
      data-status={job.status}
      className="absolute inset-0 z-20 flex flex-col bg-white"
    >
      <div className="flex items-center gap-2 border-b border-paper-parchment px-4 py-2 text-[13px] text-ink-dark">
        <div className="min-w-0 flex-1" role="status">
          <span data-testid="deck-build-line">{line}</span>
          {running && !job.saving ? (
            <>
              <span className="px-1.5 text-ink-medium">·</span>
              <button
                type="button"
                data-testid="deck-build-stop"
                className={LINK}
                disabled={entry?.stopping}
                onClick={() => void stop(jobId)}
              >
                Stop
              </button>
            </>
          ) : null}
          {documentId ? (
            <>
              <span className="px-1.5 text-ink-medium">·</span>
              <button
                type="button"
                data-testid="deck-build-open"
                className={LINK}
                onClick={() => {
                  void useDocumentStore
                    .getState()
                    .openCreatedDocument(documentId)
                    .then((opened) => {
                      if (opened) useWorkspaceStore.getState().setDocPanelOpen(true);
                    });
                }}
              >
                {BUILD_VIEW_WORDS.open}
              </button>
            </>
          ) : null}
          {note ? (
            <p data-testid="deck-build-note" className="mt-0.5 text-[12.5px] text-ink-medium">
              {note}
            </p>
          ) : null}
          {entry?.stopError ? (
            <p data-testid="deck-build-stop-error" className="mt-0.5 text-[12.5px] text-ink-medium">
              {entry.stopError}
            </p>
          ) : null}
        </div>
        <button
          type="button"
          aria-label={BUILD_VIEW_WORDS.close}
          data-testid="deck-build-close"
          className="rounded p-1 text-ink-medium hover:text-ink-dark"
          onClick={close}
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <div ref={body} className="min-h-0 flex-1 overflow-auto p-4">
        {big && deck ? (
          <div data-testid="deck-build-current" className="mb-3">
            <SlideFrame
              key={`${big.id}:${bigAt}`}
              deck={deck}
              slide={big}
              width={bigW}
              title={`Slide ${bigAt + 1}`}
            />
          </div>
        ) : null}
        <ul className="flex flex-wrap gap-2" aria-label="Slides">
          {deck
            ? slides.map((s, i) => (
                <li key={s.id}>
                  <button
                    type="button"
                    aria-label={`Slide ${i + 1}`}
                    aria-pressed={i === bigAt}
                    data-testid="deck-build-page"
                    className={`rounded-sm ${i === bigAt ? "ring-2 ring-accent-amber/50" : ""}`}
                    onClick={() => setPicked(i)}
                  >
                    <SlideFrame deck={deck} slide={s} width={THUMB_W} title={`Slide ${i + 1}`} />
                  </button>
                </li>
              ))
            : null}
          {Array.from({ length: toCome }, (_, k) => (
            <li
              key={`to-come-${k}`}
              data-testid="deck-build-to-come"
              className="flex items-center justify-center rounded-[2px] border border-dashed border-paper-parchment text-[11px] text-ink-medium"
              style={{
                width: THUMB_W,
                height: (THUMB_W * SIMPLESLIDES_PAGE.h) / SIMPLESLIDES_PAGE.w,
              }}
            >
              {BUILD_VIEW_WORDS.toCome.replace("{{n}}", String(slides.length + k + 1))}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
