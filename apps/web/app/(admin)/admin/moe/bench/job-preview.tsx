"use client";

/**
 * The deck preview in the job panel (the FilePreview board), under Plan versus result: one thumbnail per slide the job
 * made, labelled with the plan item it answers; a slide past the plan is flagged "not in plan". Open and Download.
 *
 * Thumbnails come from the file the job produced (GET /admin/moe/bench/jobs/:jobId/thumbnails). When the server can't
 * draw them (`available: false`) and the job kept the slide maker's laid-out pages (`layoutPreview`), those pages are
 * drawn instead with the chat card's renderer (GET /moe/files/jobs/:jobId/preview, design/render.tsx); otherwise the
 * server's line says why.
 */

import { useEffect, useState } from "react";
import type { BenchJobThumbnailsResponse } from "@simplesurface/shared";

import { apiGetSlidesPreview, type SlidePreviewPage } from "@/lib/api-files";

import { errorLine } from "@/lib/moe-bench/bench-api";
import { Banner, Mono, Panel, Pill, btnClass } from "./bench-ui";
import { getBenchJobThumbnails, unavailableMode } from "@/lib/moe-bench/docs-api";
import { DownloadButton, SlidePage } from "@/lib/moe-bench/job-output";

export const PREVIEW_COPY = {
  title: "Slides",
  caption: "Preview from the file the job produced",
  layoutCaption:
    "Preview from the job's laid-out pages (no slide picture from the file on this server)",
  unavailable: "Preview unavailable.",
  notInPlan: "not in plan",
  notInPlanCount: (n: number) => `${n} ${n === 1 ? "slide" : "slides"} not in plan`,
  plan: (n: number, item: string | null) => `Plan ${n}${item ? ` · ${item}` : ""}`,
  open: "Open",
  loading: "Loading the slides…",
  missing: "No thumbnails for this job (no job row of that id).",
  busy: "Preview busy",
  tryAgain: "Try again",
  trying: "Trying…",
  deleted: "This deck was deleted",
} as const;

/** Thumbnail width on the panel (the server draws 320 × 180). */
export const PREVIEW_THUMB_W = 200;

/** One slide's labels: its plan item (null past the plan) and its own headline as made. */
export type SlideLabel = { planned: string | null; made: string | null };

type Loaded =
  | { kind: "loading" }
  | { kind: "thumbs"; res: BenchJobThumbnailsResponse }
  | { kind: "layout"; res: BenchJobThumbnailsResponse; pages: SlidePreviewPage[] }
  | { kind: "unavailable"; res: BenchJobThumbnailsResponse }
  | { kind: "missing" }
  | { kind: "error"; message: string };

function useDeck(jobId: string, attempt: number): Loaded {
  const [state, setState] = useState<{ id: string; v: Loaded } | null>(null);
  useEffect(() => {
    let alive = true;
    const key = `${jobId}:${attempt}`;
    const set = (v: Loaded) => alive && setState({ id: key, v });
    getBenchJobThumbnails(jobId)
      .then(async (res) => {
        if (res.available && res.slides.length) return set({ kind: "thumbs", res });
        if (unavailableMode(res) === "layout") {
          try {
            return set({ kind: "layout", res, pages: await apiGetSlidesPreview(jobId) });
          } catch {
            return set({ kind: "unavailable", res });
          }
        }
        set({ kind: "unavailable", res });
      })
      .catch((err: unknown) =>
        (err as { status?: number } | null)?.status === 404
          ? set({ kind: "missing" })
          : set({ kind: "error", message: errorLine(err, "Could not load the slides.") })
      );
    return () => {
      alive = false;
    };
  }, [jobId, attempt]);
  // A retry reads as loading until it answers: the busy line (and its button) is gone meanwhile, so it is one
  // request at a time.
  return state?.id === `${jobId}:${attempt}` ? state.v : { kind: "loading" };
}

function Caption({ n, label }: { n: number; label: SlideLabel | undefined }) {
  const planned = label?.planned ?? null;
  return planned !== null ? (
    <span data-testid="slide-label" className="block truncate text-xs" title={planned}>
      {PREVIEW_COPY.plan(n, planned)}
    </span>
  ) : (
    <span
      data-testid="slide-label"
      data-extra="true"
      className="flex min-w-0 items-center gap-1 text-xs"
    >
      <Pill tone="red">{PREVIEW_COPY.notInPlan}</Pill>
      <span className="truncate" title={label?.made ?? undefined}>
        {label?.made ?? ""}
      </span>
    </span>
  );
}

/** Which page numbers the plan names, so a slide past them reads "not in plan". */
const labelOf = (labels: ReadonlyMap<number, SlideLabel>, n: number): SlideLabel | undefined =>
  labels.get(n) ?? { planned: null, made: null };

export function JobPreview({
  jobId,
  workspaceId,
  labels,
}: {
  /** The job (not the offer) whose file is previewed. */
  jobId: string;
  workspaceId: string | null;
  /** Per slide number: its plan item and headline (job-panel's plan versus result). */
  labels: ReadonlyMap<number, SlideLabel>;
}) {
  const [attempt, setAttempt] = useState(0);
  const deck = useDeck(jobId, attempt);
  const deleted = deck.kind === "unavailable" && deck.res.reason === "deleted";
  const res =
    deck.kind === "thumbs" || deck.kind === "layout" || deck.kind === "unavailable"
      ? deck.res
      : null;
  const numbers =
    deck.kind === "thumbs"
      ? deck.res.slides.map((s) => s.n)
      : deck.kind === "layout"
        ? deck.pages.map((p) => p.page)
        : [];
  const extra = numbers.filter((n) => labelOf(labels, n)?.planned === null).length;
  const thumbH = Math.round((PREVIEW_THUMB_W * 9) / 16);
  return (
    <Panel data-testid="job-preview" className="flex flex-col gap-2.5 px-4 py-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="m-0 text-[15px] font-semibold">{PREVIEW_COPY.title}</h3>
        {extra > 0 ? <Pill tone="red">{PREVIEW_COPY.notInPlanCount(extra)}</Pill> : null}
        <span className="flex-1" />
        {res?.documentId && workspaceId && !deleted ? (
          <>
            <a
              data-testid="preview-open"
              href={`/workspace/${encodeURIComponent(workspaceId)}?doc=${encodeURIComponent(res.documentId)}`}
              target="_blank"
              rel="noreferrer"
              className="text-xs font-medium text-[var(--bench-accent-ink)] underline"
            >
              {PREVIEW_COPY.open}
            </a>
            <DownloadButton
              workspaceId={workspaceId}
              documentId={res.documentId}
              fileName={res.fileName ?? `${jobId}.pptx`}
            />
            {res.fileName ? <Mono>{res.fileName}</Mono> : null}
          </>
        ) : null}
      </div>
      {deck.kind === "loading" ? (
        <p data-testid="preview-loading" className="m-0 text-xs text-[var(--bench-ink-3)]">
          {attempt > 0 ? PREVIEW_COPY.trying : PREVIEW_COPY.loading}
        </p>
      ) : deck.kind === "missing" ? (
        <p data-testid="preview-missing" className="m-0 text-xs text-[var(--bench-ink-3)]">
          {PREVIEW_COPY.missing}
        </p>
      ) : deck.kind === "error" ? (
        <Banner tone="red">{deck.message}</Banner>
      ) : deck.kind === "unavailable" && deck.res.reason === "busy" ? (
        <p
          data-testid="preview-busy"
          className="m-0 flex items-center gap-2 text-xs text-[var(--bench-ink-2)]"
        >
          <span>{PREVIEW_COPY.busy}</span>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            data-testid="preview-retry"
            onClick={() => setAttempt((n) => n + 1)}
            className={btnClass("secondary", true)}
          >
            {PREVIEW_COPY.tryAgain}
          </button>
        </p>
      ) : deck.kind === "unavailable" ? (
        <p data-testid="preview-unavailable" className="m-0 text-xs text-[var(--bench-ink-3)]">
          {deleted ? PREVIEW_COPY.deleted : (deck.res.message ?? PREVIEW_COPY.unavailable)}
        </p>
      ) : (
        <>
          <ul
            aria-label="Slides"
            className="m-0 grid list-none gap-3 p-0"
            style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${PREVIEW_THUMB_W}px, 1fr))` }}
          >
            {deck.kind === "thumbs"
              ? deck.res.slides.map((s) => (
                  <li key={s.n} data-testid="preview-slide" className="flex min-w-0 flex-col gap-1">
                    {/* A data: URL from the API: next/image has nothing to optimise. */}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={s.png}
                      alt={`Slide ${s.n}`}
                      width={PREVIEW_THUMB_W}
                      height={thumbH}
                      className="rounded-sm border border-[var(--bench-line)] bg-white"
                    />
                    <Caption n={s.n} label={labelOf(labels, s.n)} />
                  </li>
                ))
              : deck.pages.map((p) => (
                  <li
                    key={p.page}
                    data-testid="preview-slide"
                    className="flex min-w-0 flex-col gap-1"
                  >
                    <SlidePage page={p} width={PREVIEW_THUMB_W} />
                    <Caption n={p.page} label={labelOf(labels, p.page)} />
                  </li>
                ))}
          </ul>
          <span className="text-xs text-[var(--bench-ink-3)]">
            {deck.kind === "thumbs" ? PREVIEW_COPY.caption : PREVIEW_COPY.layoutCaption}
          </span>
        </>
      )}
    </Panel>
  );
}
