"use client";

/**
 * What a finished file job made, for the bench: slides as a grid of page thumbnails (click one for a larger view),
 * the job's own plain summary for Word and Excel (the pipeline makes no page images for them), and Download.
 * Slide pages are the preview route's laid-out pages, drawn with the same renderer the chat card uses.
 */

import { useEffect, useState } from "react";
import { SLIDE_W } from "@simplesurface/shared/design";

import { apiGetSlidesPreview, type FileJob, type SlidePreviewPage } from "@/lib/api-files";
import { DownloadButton, SlidePage } from "@/lib/moe-bench/job-output";

const THUMB_W = 176;

function SlidePages({ jobId }: { jobId: string }) {
  const [pages, setPages] = useState<SlidePreviewPage[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<number | null>(null);

  useEffect(() => {
    let live = true;
    apiGetSlidesPreview(jobId)
      .then((p) => live && setPages(p))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [jobId]);

  useEffect(() => {
    if (open === null) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  if (failed)
    return <p className="text-xs text-gray-500">The slide previews could not be loaded.</p>;
  if (!pages) return <p className="text-xs text-gray-500">Loading previews…</p>;
  const big = open !== null ? pages.find((p) => p.page === open) : null;
  return (
    <>
      <ul
        data-testid="job-preview-grid"
        aria-label="Slides"
        className="grid gap-2"
        style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${THUMB_W}px, 1fr))` }}
      >
        {pages.map((p) => (
          <li key={p.page}>
            <button
              type="button"
              aria-label={`Slide ${p.page}`}
              data-testid="job-preview-page"
              className="block rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400"
              onClick={() => setOpen(p.page)}
            >
              <SlidePage page={p} width={THUMB_W} />
            </button>
          </li>
        ))}
      </ul>
      {big ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Slide ${big.page}`}
          data-testid="job-preview-overlay"
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <button
            type="button"
            aria-label="Close"
            className="absolute inset-0 cursor-default bg-black/70"
            onClick={() => setOpen(null)}
          />
          <div className="relative max-w-full">
            <SlidePage page={big} width={Math.min(960, SLIDE_W)} />
            <div className="mt-2 flex items-center justify-between text-xs text-white">
              <span>
                Slide {big.page} of {pages.length}
              </span>
              <button type="button" className="underline" onClick={() => setOpen(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

export function JobOutput({ workspaceId, job }: { workspaceId: string; job: FileJob }) {
  if (job.status !== "done") return null;
  return (
    <div data-testid="job-output" className="mt-2 grid gap-2">
      {job.format === "pptx" && job.preview !== false ? <SlidePages jobId={job.id} /> : null}
      {job.format !== "pptx" ? (
        <p className="text-xs text-gray-600">
          {[job.units, ...job.flags].filter(Boolean).join(" · ") ||
            "No page previews for this format."}
        </p>
      ) : null}
      {job.documentId ? (
        <div>
          <DownloadButton
            workspaceId={workspaceId}
            documentId={job.documentId}
            fileName={job.fileName ?? `${job.id}.${job.format}`}
          />
        </div>
      ) : null}
    </div>
  );
}
